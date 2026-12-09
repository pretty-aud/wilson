-- =============================================================================
-- 0144_notes_pages.sql — the assistant, clients and Pipeline, step E: a project's and a client's Notes page and AI
-- memory, and the company notes, written only through two functions that never lose a writer's text.
-- (Her answers of 2026-12-09: Q7 reviewers never read the shared notes or the AI memory; Q9 company notes are changed
--  by managers too. Amendments A.2: a client's Notes page for admins and the managers of its projects, its AI memory
--  for admins only; a project's pages follow the money rule.)
--
-- WHAT THIS CHANGES
-- -----------------
--   §1  project_notes (kinds shared and memory; can_access_project_notes, the money rule), client_notes (the same two
--       kinds; can_access_client_notes) and company_notes (one page per company; live admins and company managers).
--       Plain markdown, at most 100,000 characters; a revision that only the database sets.
--   §2  fn_note_write_guard: no INSERT or UPDATE of a page except inside note_save / note_append (a transaction-local
--       pass they hold for their own statements), for the server's role too. Pages are never deleted by a client.
--   §3  note_save(page, id, kind, base revision, body): saves only if the page is still at the revision the writer
--       started from (0 for a page not made yet), else hands back the newer text. note_append(page, id, kind, text):
--       adds at the end in one step. Both SECURITY INVOKER: the page's own policy decides who may write.
--   History records the three tables (a project's pages are money there); ids-only live events.
--
-- One transaction, re-runnable, no enum. Suite 146_project_notes.sql (client_notes and company_notes COVERED_BY it);
-- RLS_TABLES gains project_notes.
-- =============================================================================

SET LOCAL lock_timeout = '4s';

-- §0 Pre-flight -----------------------------------------------------------------
DO $$
DECLARE
  v_def  text;
  v_name text;
BEGIN
  IF NOT (SELECT rolbypassrls FROM pg_roles WHERE rolname = current_user) THEN
    RAISE EXCEPTION '0144 refused: % does not bypass row security', current_user;
  END IF;
  IF to_regprocedure('public.can_access_client_notes(uuid,text)') IS NULL OR to_regprocedure('public.fn_sales_thin_broadcast()') IS NULL THEN
    RAISE EXCEPTION '0144 refused: 0141 must be applied first';
  END IF;
  SELECT pg_get_constraintdef(oid) INTO v_def FROM pg_constraint
   WHERE conrelid = 'public.edit_history'::regclass AND conname = 'edit_history_entity_type_check';
  IF position('''project_notes''::text' IN v_def) = 0 OR position('''client_notes''::text' IN v_def) = 0
     OR position('''company_notes''::text' IN v_def) = 0 THEN
    RAISE EXCEPTION '0144 refused: the history kinds check does not admit the three pages';
  END IF;
  FOREACH v_name IN ARRAY ARRAY['project_notes', 'client_notes', 'company_notes'] LOOP
    IF to_regclass('public.' || v_name) IS NOT NULL
       AND NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = to_regclass('public.' || v_name)
                        AND conname = v_name || '_body_chk') THEN
      RAISE EXCEPTION '0144 refused: a table public.% exists that this file did not make', v_name;
    END IF;
  END LOOP;
  FOREACH v_name IN ARRAY ARRAY['fn_note_write_guard()', 'note_save(text,uuid,text,bigint,text)', 'note_append(text,uuid,text,text)',
                                 'fn_note_page_open(text,uuid,text)', 'fn_note_page_row(text,uuid,text)',
                                 'fn_client_notes_populate_workspace()'] LOOP
    IF to_regprocedure('public.' || v_name) IS NOT NULL
       AND COALESCE(obj_description(to_regprocedure('public.' || v_name), 'pg_proc'), '') NOT LIKE '0144:%' THEN
      RAISE EXCEPTION '0144 refused: public.% exists and this file did not make it', v_name;
    END IF;
  END LOOP;
END $$;

-- §1 The three pages -------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.project_notes (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  project_id   uuid NOT NULL,
  workspace_id uuid NOT NULL REFERENCES public.workspaces(id) ON DELETE CASCADE,
  kind         text NOT NULL,
  body         text NOT NULL DEFAULT '',
  revision     bigint NOT NULL DEFAULT 0,
  created_at   timestamptz NOT NULL DEFAULT now(),
  created_by   uuid,
  updated_at   timestamptz NOT NULL DEFAULT now(),
  updated_by   uuid,
  CONSTRAINT project_notes_page_key UNIQUE (project_id, kind),
  CONSTRAINT project_notes_project_fk FOREIGN KEY (project_id, workspace_id)
    REFERENCES public.projects (id, workspace_id) ON DELETE CASCADE,
  CONSTRAINT project_notes_kind_chk CHECK (kind IN ('shared', 'memory')),
  CONSTRAINT project_notes_body_chk CHECK (char_length(body) <= 100000)
);

CREATE TABLE IF NOT EXISTS public.client_notes (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  client_id    uuid NOT NULL,
  workspace_id uuid NOT NULL REFERENCES public.workspaces(id) ON DELETE CASCADE,
  kind         text NOT NULL,
  body         text NOT NULL DEFAULT '',
  revision     bigint NOT NULL DEFAULT 0,
  created_at   timestamptz NOT NULL DEFAULT now(),
  created_by   uuid,
  updated_at   timestamptz NOT NULL DEFAULT now(),
  updated_by   uuid,
  CONSTRAINT client_notes_page_key UNIQUE (client_id, kind),
  CONSTRAINT client_notes_client_fk FOREIGN KEY (client_id, workspace_id)
    REFERENCES public.clients (id, workspace_id) ON DELETE CASCADE,
  CONSTRAINT client_notes_kind_chk CHECK (kind IN ('shared', 'memory')),
  CONSTRAINT client_notes_body_chk CHECK (char_length(body) <= 100000)
);

CREATE TABLE IF NOT EXISTS public.company_notes (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL DEFAULT public.current_workspace_id() REFERENCES public.workspaces(id) ON DELETE CASCADE,
  body         text NOT NULL DEFAULT '',
  revision     bigint NOT NULL DEFAULT 0,
  created_at   timestamptz NOT NULL DEFAULT now(),
  created_by   uuid,
  updated_at   timestamptz NOT NULL DEFAULT now(),
  updated_by   uuid,
  CONSTRAINT company_notes_company_key UNIQUE (workspace_id),
  CONSTRAINT company_notes_body_chk CHECK (char_length(body) <= 100000)
);

-- §2 The write guard -------------------------------------------------------------------
-- The pass is a transaction-local setting that note_save and note_append set for their own statements and clear at
-- once (the house pattern for one-shot permissions, 0025's wilson.otter_cr_apply). No client can set it: a client
-- reaches the database through table calls and named functions, and no function takes a setting's name from its
-- caller. No exemption for the server's role. The guard sets the revision itself and keeps a page's keys.
CREATE OR REPLACE FUNCTION public.fn_note_write_guard()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public
AS $$
BEGIN
  IF COALESCE(current_setting('wilson.note_write', true), '') <> 'on' THEN
    RAISE EXCEPTION 'A notes page is written only through note_save or note_append.' USING ERRCODE = '42501';
  END IF;
  IF TG_OP = 'INSERT' THEN
    NEW.revision := 1;
  ELSE
    NEW.revision := OLD.revision + 1;
    NEW.workspace_id := OLD.workspace_id;
    IF TG_TABLE_NAME = 'project_notes' THEN
      NEW.project_id := OLD.project_id;
      NEW.kind := OLD.kind;
    ELSIF TG_TABLE_NAME = 'client_notes' THEN
      NEW.client_id := OLD.client_id;
      NEW.kind := OLD.kind;
    END IF;
  END IF;
  RETURN NEW;
END;
$$;
REVOKE EXECUTE ON FUNCTION public.fn_note_write_guard() FROM PUBLIC, anon, authenticated;
COMMENT ON FUNCTION public.fn_note_write_guard() IS
  '0144: BEFORE INSERT OR UPDATE on project_notes, client_notes and company_notes: refused (42501) unless inside '
  'note_save / note_append (wilson.note_write = on, set and cleared by them), the server''s role included; sets the '
  'revision (1, then one more on every save) and keeps the page''s keys.';

-- Row security, grants, triggers, for all three.
DO $$
DECLARE
  t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['project_notes', 'client_notes', 'company_notes'] LOOP
    EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE public.%I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format('REVOKE ALL ON public.%I FROM PUBLIC, anon, authenticated', t);
    EXECUTE format('GRANT SELECT ON public.%I TO authenticated', t);
    EXECUTE format('GRANT ALL ON public.%I TO service_role', t);
    EXECUTE format('DROP TRIGGER IF EXISTS trg_%I_write_guard ON public.%I', t, t);
    EXECUTE format('CREATE TRIGGER trg_%I_write_guard BEFORE INSERT OR UPDATE ON public.%I '
                   'FOR EACH ROW EXECUTE FUNCTION public.fn_note_write_guard()', t, t);
    EXECUTE format('DROP TRIGGER IF EXISTS trg_%I_audit ON public.%I', t, t);
    EXECUTE format('CREATE TRIGGER trg_%I_audit BEFORE INSERT OR UPDATE ON public.%I '
                   'FOR EACH ROW EXECUTE FUNCTION public.fn_audit_touch()', t, t);
    EXECUTE format('DROP TRIGGER IF EXISTS trg_%I_edit_history ON public.%I', t, t);
    EXECUTE format('CREATE TRIGGER trg_%I_edit_history AFTER INSERT OR UPDATE OR DELETE ON public.%I '
                   'FOR EACH ROW EXECUTE FUNCTION public.fn_edit_history_capture()', t, t);
    EXECUTE format('DROP TRIGGER IF EXISTS trg_%I_broadcast ON public.%I', t, t);
    EXECUTE format('CREATE TRIGGER trg_%I_broadcast AFTER INSERT OR UPDATE OR DELETE ON public.%I '
                   'FOR EACH ROW EXECUTE FUNCTION public.fn_sales_thin_broadcast()', t, t);
  END LOOP;
END $$;
GRANT INSERT (project_id, kind, body) ON public.project_notes TO authenticated;
GRANT UPDATE (body) ON public.project_notes TO authenticated;
GRANT INSERT (client_id, kind, body) ON public.client_notes TO authenticated;
GRANT UPDATE (body) ON public.client_notes TO authenticated;
GRANT INSERT (body) ON public.company_notes TO authenticated;
GRANT UPDATE (body) ON public.company_notes TO authenticated;
DROP TRIGGER IF EXISTS trg_project_notes_populate_workspace ON public.project_notes;
CREATE TRIGGER trg_project_notes_populate_workspace BEFORE INSERT ON public.project_notes
  FOR EACH ROW EXECUTE FUNCTION public.fn_populate_workspace_from_project();
-- A client's page takes its company from the client (a definer: the server's writes carry no company claim).
CREATE OR REPLACE FUNCTION public.fn_client_notes_populate_workspace()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  NEW.workspace_id := (SELECT c.workspace_id FROM public.clients c WHERE c.id = NEW.client_id);
  RETURN NEW;
END;
$$;
REVOKE EXECUTE ON FUNCTION public.fn_client_notes_populate_workspace() FROM PUBLIC, anon, authenticated;
COMMENT ON FUNCTION public.fn_client_notes_populate_workspace() IS
  '0144: BEFORE INSERT on client_notes: the page''s company is its client''s (the composite key and the policies check it).';
DROP TRIGGER IF EXISTS trg_client_notes_populate_workspace ON public.client_notes;
CREATE TRIGGER trg_client_notes_populate_workspace BEFORE INSERT ON public.client_notes
  FOR EACH ROW EXECUTE FUNCTION public.fn_client_notes_populate_workspace();

-- The policies: one gate per table for SELECT, INSERT and UPDATE; no DELETE (a page is emptied by saving nothing).
DROP POLICY IF EXISTS project_notes_select ON public.project_notes;
CREATE POLICY project_notes_select ON public.project_notes FOR SELECT TO authenticated USING (
      workspace_id = public.current_workspace_id()
  AND (SELECT public.has_active_membership(public.current_workspace_id()))
  AND public.can_access_project_notes(project_id)
  AND EXISTS (SELECT 1 FROM public.projects p WHERE p.id = project_notes.project_id));
DROP POLICY IF EXISTS project_notes_insert ON public.project_notes;
CREATE POLICY project_notes_insert ON public.project_notes FOR INSERT TO authenticated WITH CHECK (
      workspace_id = public.current_workspace_id()
  AND (SELECT public.has_active_membership(public.current_workspace_id()))
  AND public.can_access_project_notes(project_id)
  AND EXISTS (SELECT 1 FROM public.projects p WHERE p.id = project_notes.project_id));
DROP POLICY IF EXISTS project_notes_update ON public.project_notes;
CREATE POLICY project_notes_update ON public.project_notes FOR UPDATE TO authenticated
  USING (
      workspace_id = public.current_workspace_id()
  AND (SELECT public.has_active_membership(public.current_workspace_id()))
  AND public.can_access_project_notes(project_id)
  AND EXISTS (SELECT 1 FROM public.projects p WHERE p.id = project_notes.project_id))
  WITH CHECK (
      workspace_id = public.current_workspace_id()
  AND (SELECT public.has_active_membership(public.current_workspace_id()))
  AND public.can_access_project_notes(project_id)
  AND EXISTS (SELECT 1 FROM public.projects p WHERE p.id = project_notes.project_id));

DROP POLICY IF EXISTS client_notes_select ON public.client_notes;
CREATE POLICY client_notes_select ON public.client_notes FOR SELECT TO authenticated USING (
      workspace_id = public.current_workspace_id()
  AND (SELECT public.has_active_membership(public.current_workspace_id()))
  AND public.can_access_client_notes(client_id, kind));
DROP POLICY IF EXISTS client_notes_insert ON public.client_notes;
CREATE POLICY client_notes_insert ON public.client_notes FOR INSERT TO authenticated WITH CHECK (
      workspace_id = public.current_workspace_id()
  AND (SELECT public.has_active_membership(public.current_workspace_id()))
  AND public.can_access_client_notes(client_id, kind));
DROP POLICY IF EXISTS client_notes_update ON public.client_notes;
CREATE POLICY client_notes_update ON public.client_notes FOR UPDATE TO authenticated
  USING (
      workspace_id = public.current_workspace_id()
  AND (SELECT public.has_active_membership(public.current_workspace_id()))
  AND public.can_access_client_notes(client_id, kind))
  WITH CHECK (
      workspace_id = public.current_workspace_id()
  AND (SELECT public.has_active_membership(public.current_workspace_id()))
  AND public.can_access_client_notes(client_id, kind));

DROP POLICY IF EXISTS company_notes_select ON public.company_notes;
CREATE POLICY company_notes_select ON public.company_notes FOR SELECT TO authenticated USING (
      workspace_id = public.current_workspace_id()
  AND (SELECT public.has_active_membership(public.current_workspace_id()))
  AND (SELECT public.is_live_workspace_admin_or_manager(public.current_workspace_id())));
DROP POLICY IF EXISTS company_notes_insert ON public.company_notes;
CREATE POLICY company_notes_insert ON public.company_notes FOR INSERT TO authenticated WITH CHECK (
      workspace_id = public.current_workspace_id()
  AND (SELECT public.has_active_membership(public.current_workspace_id()))
  AND (SELECT public.is_live_workspace_admin_or_manager(public.current_workspace_id())));
DROP POLICY IF EXISTS company_notes_update ON public.company_notes;
CREATE POLICY company_notes_update ON public.company_notes FOR UPDATE TO authenticated
  USING (
      workspace_id = public.current_workspace_id()
  AND (SELECT public.has_active_membership(public.current_workspace_id()))
  AND (SELECT public.is_live_workspace_admin_or_manager(public.current_workspace_id())))
  WITH CHECK (
      workspace_id = public.current_workspace_id()
  AND (SELECT public.has_active_membership(public.current_workspace_id()))
  AND (SELECT public.is_live_workspace_admin_or_manager(public.current_workspace_id())));

COMMENT ON TABLE public.project_notes IS
  '0144: a project''s Notes page (kind shared) and AI memory (kind memory): plain markdown, at most 100,000 characters, '
  'for the project''s money audience (can_access_project_notes; reviewers never, Q7). Written only by note_save and '
  'note_append; never deleted by a client. The AI memory''s "last refreshed" is its updated_at.';
COMMENT ON TABLE public.client_notes IS
  '0144: a client''s Notes page (shared: live admins and the managers of its projects) and AI memory (memory: live '
  'admins only), by can_access_client_notes. Written only by note_save and note_append.';
COMMENT ON TABLE public.company_notes IS
  '0144: one notes page per company, for live admins and company managers (Q9, "Managers too"). Written only by '
  'note_save and note_append with p_page company and p_id the company''s id.';

-- §3 The two writers -------------------------------------------------------------------
-- Whether the caller may open a page (the same rules as the policies, asked first for a clean refusal; the policies
-- still decide the write). The server's role may open every page; it never reaches a personal page (0145).
CREATE OR REPLACE FUNCTION public.fn_note_page_open(p_page text, p_id uuid, p_kind text)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path = public
AS $$
  SELECT COALESCE(
    current_setting('role', true) = 'service_role'
    OR CASE p_page
         WHEN 'project' THEN p_kind IN ('shared', 'memory') AND public.can_access_project_notes(p_id)
         WHEN 'client'  THEN public.can_access_client_notes(p_id, p_kind)
         WHEN 'company' THEN p_kind = 'shared' AND p_id = public.current_workspace_id()
                             AND public.is_live_workspace_admin_or_manager(p_id)
         ELSE false
       END, false);
$$;
REVOKE EXECUTE ON FUNCTION public.fn_note_page_open(text, uuid, text) FROM PUBLIC, anon;
GRANT  EXECUTE ON FUNCTION public.fn_note_page_open(text, uuid, text) TO authenticated, service_role;
COMMENT ON FUNCTION public.fn_note_page_open(text, uuid, text) IS
  '0144: whether the caller may read and write a notes page: project (can_access_project_notes), client '
  '(can_access_client_notes), company (a live admin or company manager of the caller''s own company); the server''s '
  'role, every page. Asked by note_save and note_append before they write.';

CREATE OR REPLACE FUNCTION public.note_save(p_page text, p_id uuid, p_kind text, p_base_revision bigint, p_body text)
RETURNS TABLE (saved boolean, body text, revision bigint, updated_at timestamptz, updated_by uuid)
LANGUAGE plpgsql
VOLATILE
SECURITY INVOKER
SET search_path = public
AS $$
#variable_conflict use_column
DECLARE
  v_saved boolean := false;
  v_kind  text := CASE WHEN p_page = 'company' THEN 'shared' ELSE p_kind END;
BEGIN
  IF p_body IS NULL OR p_base_revision IS NULL OR p_base_revision < 0 OR p_page NOT IN ('project', 'client', 'company') THEN
    RAISE EXCEPTION 'note_save needs a page, a revision to start from, and a text.' USING ERRCODE = '22023';
  END IF;
  IF char_length(p_body) > 100000 THEN
    RAISE EXCEPTION 'This page is full: a page holds 100,000 characters at most.' USING ERRCODE = '22001';
  END IF;
  IF NOT public.fn_note_page_open(p_page, p_id, p_kind) THEN
    RAISE EXCEPTION 'not allowed' USING ERRCODE = '42501';
  END IF;
  PERFORM set_config('wilson.note_write', 'on', true);
  IF p_page = 'project' THEN
    IF p_base_revision = 0 THEN
      BEGIN
        INSERT INTO public.project_notes (project_id, kind, body) VALUES (p_id, v_kind, p_body);
        v_saved := true;
      EXCEPTION WHEN unique_violation THEN
        v_saved := false;
      END;
    ELSE
      UPDATE public.project_notes n SET body = p_body
       WHERE n.project_id = p_id AND n.kind = v_kind AND n.revision = p_base_revision;
      v_saved := FOUND;
    END IF;
  ELSIF p_page = 'client' THEN
    IF p_base_revision = 0 THEN
      BEGIN
        INSERT INTO public.client_notes (client_id, kind, body) VALUES (p_id, v_kind, p_body);
        v_saved := true;
      EXCEPTION WHEN unique_violation THEN
        v_saved := false;
      END;
    ELSE
      UPDATE public.client_notes n SET body = p_body
       WHERE n.client_id = p_id AND n.kind = v_kind AND n.revision = p_base_revision;
      v_saved := FOUND;
    END IF;
  ELSE
    IF p_base_revision = 0 THEN
      BEGIN
        IF current_setting('role', true) = 'service_role' THEN
          INSERT INTO public.company_notes (workspace_id, body) VALUES (p_id, p_body);
        ELSE
          INSERT INTO public.company_notes (body) VALUES (p_body);
        END IF;
        v_saved := true;
      EXCEPTION WHEN unique_violation THEN
        v_saved := false;
      END;
    ELSE
      UPDATE public.company_notes n SET body = p_body
       WHERE n.workspace_id = p_id AND n.revision = p_base_revision;
      v_saved := FOUND;
    END IF;
  END IF;
  PERFORM set_config('wilson.note_write', '', true);
  RETURN QUERY SELECT v_saved, x.body, x.revision, x.updated_at, x.updated_by
                 FROM public.fn_note_page_row(p_page, p_id, v_kind) x;
END;
$$;

CREATE OR REPLACE FUNCTION public.note_append(p_page text, p_id uuid, p_kind text, p_text text)
RETURNS TABLE (saved boolean, body text, revision bigint, updated_at timestamptz, updated_by uuid)
LANGUAGE plpgsql
VOLATILE
SECURITY INVOKER
SET search_path = public
AS $$
#variable_conflict use_column
DECLARE
  v_kind text := CASE WHEN p_page = 'company' THEN 'shared' ELSE p_kind END;
BEGIN
  IF p_text IS NULL OR btrim(p_text) = '' OR p_page NOT IN ('project', 'client', 'company') THEN
    RAISE EXCEPTION 'note_append needs a page and some text.' USING ERRCODE = '22023';
  END IF;
  IF NOT public.fn_note_page_open(p_page, p_id, p_kind) THEN
    RAISE EXCEPTION 'not allowed' USING ERRCODE = '42501';
  END IF;
  PERFORM set_config('wilson.note_write', 'on', true);
  BEGIN
    IF p_page = 'project' THEN
      INSERT INTO public.project_notes AS n (project_id, kind, body) VALUES (p_id, v_kind, p_text)
      ON CONFLICT (project_id, kind) DO UPDATE
        SET body = CASE WHEN n.body = '' THEN EXCLUDED.body ELSE n.body || E'\n\n' || EXCLUDED.body END;
    ELSIF p_page = 'client' THEN
      INSERT INTO public.client_notes AS n (client_id, kind, body) VALUES (p_id, v_kind, p_text)
      ON CONFLICT (client_id, kind) DO UPDATE
        SET body = CASE WHEN n.body = '' THEN EXCLUDED.body ELSE n.body || E'\n\n' || EXCLUDED.body END;
    ELSIF current_setting('role', true) = 'service_role' THEN
      INSERT INTO public.company_notes AS n (workspace_id, body) VALUES (p_id, p_text)
      ON CONFLICT (workspace_id) DO UPDATE
        SET body = CASE WHEN n.body = '' THEN EXCLUDED.body ELSE n.body || E'\n\n' || EXCLUDED.body END;
    ELSE
      INSERT INTO public.company_notes AS n (body) VALUES (p_text)
      ON CONFLICT (workspace_id) DO UPDATE
        SET body = CASE WHEN n.body = '' THEN EXCLUDED.body ELSE n.body || E'\n\n' || EXCLUDED.body END;
    END IF;
  EXCEPTION WHEN check_violation THEN
    RAISE EXCEPTION 'This page is full: a page holds 100,000 characters at most. Nothing was added.' USING ERRCODE = '22001';
  END;
  PERFORM set_config('wilson.note_write', '', true);
  RETURN QUERY SELECT true, x.body, x.revision, x.updated_at, x.updated_by
                 FROM public.fn_note_page_row(p_page, p_id, v_kind) x;
END;
$$;

-- The page as the caller reads it now, or an empty page at revision 0.
CREATE OR REPLACE FUNCTION public.fn_note_page_row(p_page text, p_id uuid, p_kind text)
RETURNS TABLE (body text, revision bigint, updated_at timestamptz, updated_by uuid)
LANGUAGE plpgsql
STABLE
SECURITY INVOKER
SET search_path = public
AS $$
#variable_conflict use_column
BEGIN
  IF p_page = 'project' THEN
    RETURN QUERY SELECT n.body, n.revision, n.updated_at, n.updated_by FROM public.project_notes n
                  WHERE n.project_id = p_id AND n.kind = p_kind;
  ELSIF p_page = 'client' THEN
    RETURN QUERY SELECT n.body, n.revision, n.updated_at, n.updated_by FROM public.client_notes n
                  WHERE n.client_id = p_id AND n.kind = p_kind;
  ELSE
    RETURN QUERY SELECT n.body, n.revision, n.updated_at, n.updated_by FROM public.company_notes n
                  WHERE n.workspace_id = p_id;
  END IF;
  IF NOT FOUND THEN
    RETURN QUERY SELECT ''::text, 0::bigint, NULL::timestamptz, NULL::uuid;
  END IF;
END;
$$;

REVOKE EXECUTE ON FUNCTION public.note_save(text, uuid, text, bigint, text) FROM PUBLIC, anon;
REVOKE EXECUTE ON FUNCTION public.note_append(text, uuid, text, text)        FROM PUBLIC, anon;
REVOKE EXECUTE ON FUNCTION public.fn_note_page_row(text, uuid, text)         FROM PUBLIC, anon;
GRANT  EXECUTE ON FUNCTION public.note_save(text, uuid, text, bigint, text) TO authenticated, service_role;
GRANT  EXECUTE ON FUNCTION public.note_append(text, uuid, text, text)        TO authenticated, service_role;
GRANT  EXECUTE ON FUNCTION public.fn_note_page_row(text, uuid, text)         TO authenticated, service_role;

COMMENT ON FUNCTION public.note_save(text, uuid, text, bigint, text) IS
  '0144: saves a notes page only if it is still at p_base_revision (0 for a page not made yet); returns (saved, the '
  'page as it is now). Pages: project (kinds shared, memory), client (the same), company (p_id = the company). '
  '42501 when the caller may not open the page; 22001 over 100,000 characters. SECURITY INVOKER.';
COMMENT ON FUNCTION public.note_append(text, uuid, text, text) IS
  '0144: adds text at the end of a notes page, after a blank line, in one statement (two appends at once both land); '
  'makes the page if there is none; returns (true, the page as it is now). 22001 when the page would pass 100,000 '
  'characters (nothing added). SECURITY INVOKER.';
COMMENT ON FUNCTION public.fn_note_page_row(text, uuid, text) IS
  '0144: a notes page as the caller reads it, or an empty page at revision 0. SECURITY INVOKER.';

-- §4 Post-conditions -------------------------------------------------------------------------
DO $$
DECLARE
  t   text;
  v_n int;
BEGIN
  FOREACH t IN ARRAY ARRAY['project_notes', 'client_notes', 'company_notes'] LOOP
    IF NOT (SELECT relrowsecurity AND relforcerowsecurity FROM pg_class WHERE oid = ('public.' || t)::regclass) THEN
      RAISE EXCEPTION '0144 post-condition failed: row security is not forced on %', t;
    END IF;
    IF (SELECT string_agg(policyname, ',' ORDER BY policyname) FROM pg_policies WHERE schemaname = 'public' AND tablename = t)
       IS DISTINCT FROM t || '_insert,' || t || '_select,' || t || '_update' THEN
      RAISE EXCEPTION '0144 post-condition failed: % does not carry exactly select, insert and update', t;
    END IF;
    IF EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'public' AND tablename = t
                AND (permissive <> 'PERMISSIVE' OR (cmd = 'UPDATE' AND qual IS DISTINCT FROM with_check))) THEN
      RAISE EXCEPTION '0144 post-condition failed: a policy on % is restrictive or its update sides differ', t;
    END IF;
    IF has_table_privilege('anon', 'public.' || t, 'SELECT') OR has_table_privilege('authenticated', 'public.' || t, 'DELETE')
       OR has_column_privilege('authenticated', 'public.' || t, 'revision', 'UPDATE')
       OR has_column_privilege('authenticated', 'public.' || t, 'revision', 'INSERT') THEN
      RAISE EXCEPTION '0144 post-condition failed: the grants on %', t;
    END IF;
    IF NOT EXISTS (SELECT 1 FROM pg_trigger WHERE tgrelid = ('public.' || t)::regclass AND tgname = 'trg_' || t || '_write_guard'
                    AND tgenabled = 'O') THEN
      RAISE EXCEPTION '0144 post-condition failed: the write guard is not on %', t;
    END IF;
  END LOOP;
  -- Each page table carries the recorder (counted per table: other files attach it to their own tables).
  SELECT count(DISTINCT tgrelid) INTO v_n FROM pg_trigger WHERE NOT tgisinternal
     AND tgfoid = 'public.fn_edit_history_capture()'::regprocedure
     AND tgrelid IN ('public.project_notes'::regclass, 'public.client_notes'::regclass, 'public.company_notes'::regclass);
  IF v_n <> 3 THEN
    RAISE EXCEPTION '0144 post-condition failed: fn_edit_history_capture is on % of the three page tables', v_n;
  END IF;
  IF (SELECT prosecdef FROM pg_proc WHERE oid = 'public.note_save(text,uuid,text,bigint,text)'::regprocedure)
     OR (SELECT prosecdef FROM pg_proc WHERE oid = 'public.note_append(text,uuid,text,text)'::regprocedure)
     OR has_function_privilege('anon', 'public.note_save(text,uuid,text,bigint,text)', 'EXECUTE') THEN
    RAISE EXCEPTION '0144 post-condition failed: note_save and note_append must be invokers, closed to anon';
  END IF;
END $$;
