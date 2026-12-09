-- =============================================================================
-- 0145_personal_notes.sql — the assistant, clients and Pipeline, step F: one private notes page per person per
-- project, its last twenty versions, and the one logged door through which an admin reads someone else's page.
-- (Her ruling of 2026-12-09: "Admins can. Nobody else." Her answer Q12: the page always says so, in one standing
--  line. The data plan's 4.7 and 5.6.)
--
-- WHAT THIS CHANGES
-- -----------------
--   §1  project_personal_notes: key (project, person). The owner alone reads it; it is written only through
--       personal_note_save / personal_note_append (a write guard, as 0144's), always the caller's own page. Hidden while
--       its project is in the Trash or once its owner can no longer open the project (the project hop); removed with
--       the project or the membership. The server's role holds NO right on it. Never in history, never sent live.
--   §2  project_personal_note_versions: the newest twenty saves of each page, written by the database, read by the
--       owner alone. The owner's own way back.
--   §3  personal_note_save, personal_note_append: SECURITY INVOKER; no "whose page" argument.
--   §4  personal_note_read_as_admin(project, person): a live admin of the project's company, for someone else's page,
--       in the app only (refused while the assistant's mark is set, and for the server's role). It writes one line to
--       the company log FIRST (WIL-4120: who opened whose page on which project, never a word of it); no line, no page.
--       personal_note_list_for_admin(project): which people keep a page there, with no text; not logged.
--
-- One transaction, re-runnable, no enum. Suite 147_project_personal_notes.sql (the versions COVERED_BY it);
-- RLS_TABLES gains project_personal_notes. The code WIL-4120 joins src/cloud/errorCodes.js in the same change.
-- =============================================================================

SET LOCAL lock_timeout = '4s';

-- §0 Pre-flight -----------------------------------------------------------------
DO $$
DECLARE
  v_name text;
BEGIN
  IF NOT (SELECT rolbypassrls FROM pg_roles WHERE rolname = current_user) THEN
    RAISE EXCEPTION '0145 refused: % does not bypass row security', current_user;
  END IF;
  IF to_regprocedure('public.is_live_workspace_admin(uuid)') IS NULL OR to_regprocedure('public.my_turn_changes(uuid)') IS NULL THEN
    RAISE EXCEPTION '0145 refused: 0093 and 0140 must be applied first';
  END IF;
  FOREACH v_name IN ARRAY ARRAY['project_personal_notes', 'project_personal_note_versions'] LOOP
    IF to_regclass('public.' || v_name) IS NOT NULL
       AND NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = to_regclass('public.' || v_name)
                        AND conname = v_name || '_project_fk') THEN
      RAISE EXCEPTION '0145 refused: a table public.% exists that this file did not make', v_name;
    END IF;
  END LOOP;
  FOREACH v_name IN ARRAY ARRAY['fn_personal_note_write_guard()', 'fn_personal_note_version()',
      'personal_note_save(uuid,bigint,text)', 'personal_note_append(uuid,text)', 'personal_note_row(uuid)',
      'personal_note_read_as_admin(uuid,uuid)', 'personal_note_list_for_admin(uuid)', 'fn_assistant_mark_set()'] LOOP
    IF to_regprocedure('public.' || v_name) IS NOT NULL
       AND COALESCE(obj_description(to_regprocedure('public.' || v_name), 'pg_proc'), '') NOT LIKE '0145:%' THEN
      RAISE EXCEPTION '0145 refused: public.% exists and this file did not make it', v_name;
    END IF;
  END LOOP;
END $$;

-- §1 The page ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.project_personal_notes (
  project_id   uuid NOT NULL,
  user_id      uuid NOT NULL DEFAULT auth.uid(),
  workspace_id uuid NOT NULL REFERENCES public.workspaces(id) ON DELETE CASCADE,
  body         text NOT NULL DEFAULT '',
  revision     bigint NOT NULL DEFAULT 0,
  updated_at   timestamptz NOT NULL DEFAULT now(),
  updated_via  text NOT NULL DEFAULT 'app',
  CONSTRAINT project_personal_notes_pkey PRIMARY KEY (project_id, user_id),
  CONSTRAINT project_personal_notes_project_fk FOREIGN KEY (project_id, workspace_id)
    REFERENCES public.projects (id, workspace_id) ON DELETE CASCADE,
  CONSTRAINT project_personal_notes_member_fk FOREIGN KEY (workspace_id, user_id)
    REFERENCES public.workspace_members (workspace_id, user_id) ON DELETE CASCADE,
  CONSTRAINT project_personal_notes_body_chk CHECK (char_length(body) <= 100000),
  CONSTRAINT project_personal_notes_via_chk CHECK (updated_via IN ('app', 'assistant', 'assistant_slack'))
);

-- §2 Its versions -------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.project_personal_note_versions (
  project_id   uuid NOT NULL,
  user_id      uuid NOT NULL,
  workspace_id uuid NOT NULL REFERENCES public.workspaces(id) ON DELETE CASCADE,
  revision     bigint NOT NULL,
  body         text NOT NULL,
  saved_at     timestamptz NOT NULL DEFAULT now(),
  saved_via    text NOT NULL,
  CONSTRAINT project_personal_note_versions_pkey PRIMARY KEY (project_id, user_id, revision),
  CONSTRAINT project_personal_note_versions_project_fk FOREIGN KEY (project_id, user_id)
    REFERENCES public.project_personal_notes (project_id, user_id) ON DELETE CASCADE
);

-- Whether the assistant's mark is set for this transaction (0140's reading: the settings, else the request headers).
CREATE OR REPLACE FUNCTION public.fn_assistant_mark_set()
RETURNS text
LANGUAGE plpgsql
STABLE
SET search_path = public
AS $$
DECLARE
  v_surface text := NULLIF(current_setting('wilson.surface', true), '');
  v_headers text;
BEGIN
  IF v_surface IS NULL THEN
    v_headers := NULLIF(current_setting('request.headers', true), '');
    IF v_headers IS NOT NULL THEN
      BEGIN
        v_surface := NULLIF(v_headers::jsonb ->> 'x-wilson-surface', '');
      EXCEPTION WHEN OTHERS THEN
        v_surface := 'unreadable';
      END;
    END IF;
  END IF;
  RETURN v_surface;
END;
$$;
REVOKE EXECUTE ON FUNCTION public.fn_assistant_mark_set() FROM PUBLIC, anon;
GRANT  EXECUTE ON FUNCTION public.fn_assistant_mark_set() TO authenticated, service_role;
COMMENT ON FUNCTION public.fn_assistant_mark_set() IS
  '0145: the surface mark of this transaction (wilson.surface, else the x-wilson-surface request header; ''unreadable'' '
  'when the headers cannot be read), or NULL when none is set.';

-- The write guard: only inside personal_note_save / personal_note_append; the revision, the time and where it came
-- from set here; the keys kept.
CREATE OR REPLACE FUNCTION public.fn_personal_note_write_guard()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public
AS $$
DECLARE
  v_mark text := public.fn_assistant_mark_set();
BEGIN
  IF COALESCE(current_setting('wilson.personal_note_write', true), '') <> 'on' THEN
    RAISE EXCEPTION 'A notes page of your own is written only through personal_note_save or personal_note_append.'
      USING ERRCODE = '42501';
  END IF;
  IF TG_OP = 'INSERT' THEN
    NEW.revision := 1;
  ELSE
    NEW.revision := OLD.revision + 1;
    NEW.project_id := OLD.project_id;
    NEW.user_id := OLD.user_id;
    NEW.workspace_id := OLD.workspace_id;
  END IF;
  NEW.updated_at := now();
  NEW.updated_via := CASE WHEN v_mark IN ('assistant', 'assistant_slack') THEN v_mark ELSE 'app' END;
  RETURN NEW;
END;
$$;

-- Each save keeps a version; only the newest twenty of a page stay. A definer: the versions table has no client write.
CREATE OR REPLACE FUNCTION public.fn_personal_note_version()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  INSERT INTO public.project_personal_note_versions (project_id, user_id, workspace_id, revision, body, saved_at, saved_via)
  VALUES (NEW.project_id, NEW.user_id, NEW.workspace_id, NEW.revision, NEW.body, NEW.updated_at, NEW.updated_via);
  DELETE FROM public.project_personal_note_versions v
   WHERE v.project_id = NEW.project_id AND v.user_id = NEW.user_id AND v.revision <= NEW.revision - 20;
  RETURN NULL;
END;
$$;

REVOKE EXECUTE ON FUNCTION public.fn_personal_note_write_guard() FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public.fn_personal_note_version() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS trg_project_personal_notes_populate_workspace ON public.project_personal_notes;
CREATE TRIGGER trg_project_personal_notes_populate_workspace BEFORE INSERT ON public.project_personal_notes
  FOR EACH ROW EXECUTE FUNCTION public.fn_populate_workspace_from_project();
DROP TRIGGER IF EXISTS trg_project_personal_notes_write_guard ON public.project_personal_notes;
CREATE TRIGGER trg_project_personal_notes_write_guard BEFORE INSERT OR UPDATE ON public.project_personal_notes
  FOR EACH ROW EXECUTE FUNCTION public.fn_personal_note_write_guard();
DROP TRIGGER IF EXISTS trg_project_personal_notes_version ON public.project_personal_notes;
CREATE TRIGGER trg_project_personal_notes_version AFTER INSERT OR UPDATE ON public.project_personal_notes
  FOR EACH ROW EXECUTE FUNCTION public.fn_personal_note_version();

ALTER TABLE public.project_personal_notes ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.project_personal_notes FORCE ROW LEVEL SECURITY;
ALTER TABLE public.project_personal_note_versions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.project_personal_note_versions FORCE ROW LEVEL SECURITY;
-- No right at all for the server's role, nor for anyone but the owner through the policies (the data plan's 4.7).
REVOKE ALL ON public.project_personal_notes, public.project_personal_note_versions FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT ON public.project_personal_notes, public.project_personal_note_versions TO authenticated;
GRANT INSERT (project_id, body) ON public.project_personal_notes TO authenticated;
GRANT UPDATE (body) ON public.project_personal_notes TO authenticated;

-- The owner alone, in their company while an active member, on a project they can still open. No admin arm.
DROP POLICY IF EXISTS project_personal_notes_select ON public.project_personal_notes;
CREATE POLICY project_personal_notes_select ON public.project_personal_notes FOR SELECT TO authenticated USING (
      user_id = auth.uid()
  AND workspace_id = public.current_workspace_id()
  AND (SELECT public.has_active_membership(public.current_workspace_id()))
  AND EXISTS (SELECT 1 FROM public.projects p WHERE p.id = project_personal_notes.project_id));
DROP POLICY IF EXISTS project_personal_notes_insert ON public.project_personal_notes;
CREATE POLICY project_personal_notes_insert ON public.project_personal_notes FOR INSERT TO authenticated WITH CHECK (
      user_id = auth.uid()
  AND workspace_id = public.current_workspace_id()
  AND (SELECT public.has_active_membership(public.current_workspace_id()))
  AND EXISTS (SELECT 1 FROM public.projects p WHERE p.id = project_personal_notes.project_id));
DROP POLICY IF EXISTS project_personal_notes_update ON public.project_personal_notes;
CREATE POLICY project_personal_notes_update ON public.project_personal_notes FOR UPDATE TO authenticated
  USING (
      user_id = auth.uid()
  AND workspace_id = public.current_workspace_id()
  AND (SELECT public.has_active_membership(public.current_workspace_id()))
  AND EXISTS (SELECT 1 FROM public.projects p WHERE p.id = project_personal_notes.project_id))
  WITH CHECK (
      user_id = auth.uid()
  AND workspace_id = public.current_workspace_id()
  AND (SELECT public.has_active_membership(public.current_workspace_id()))
  AND EXISTS (SELECT 1 FROM public.projects p WHERE p.id = project_personal_notes.project_id));
DROP POLICY IF EXISTS project_personal_note_versions_select ON public.project_personal_note_versions;
CREATE POLICY project_personal_note_versions_select ON public.project_personal_note_versions FOR SELECT TO authenticated USING (
      user_id = auth.uid()
  AND workspace_id = public.current_workspace_id()
  AND (SELECT public.has_active_membership(public.current_workspace_id()))
  AND EXISTS (SELECT 1 FROM public.projects p WHERE p.id = project_personal_note_versions.project_id));

COMMENT ON TABLE public.project_personal_notes IS
  '0145: one private notes page per person per project. The owner alone reads and writes it (through '
  'personal_note_save / personal_note_append); an admin reads someone else''s only through personal_note_read_as_admin, '
  'which logs first. No right for the server''s role. Never in history, never broadcast. The page always says: "Admins '
  'of your company can read this page. Each time one does, it is logged." (Q12).';
COMMENT ON TABLE public.project_personal_note_versions IS
  '0145: the newest twenty saves of each personal page, written by fn_personal_note_version, read by the owner alone.';
COMMENT ON FUNCTION public.fn_personal_note_write_guard() IS
  '0145: BEFORE INSERT OR UPDATE on project_personal_notes: only inside personal_note_save / personal_note_append '
  '(wilson.personal_note_write); sets revision, updated_at and updated_via (the assistant''s mark), keeps the keys.';
COMMENT ON FUNCTION public.fn_personal_note_version() IS
  '0145: AFTER INSERT OR UPDATE on project_personal_notes: keeps the save as a version, and the newest twenty only. DEFINER.';

-- §3 The owner's two writers -----------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.personal_note_row(p_project uuid)
RETURNS TABLE (body text, revision bigint, updated_at timestamptz)
LANGUAGE plpgsql
STABLE
SECURITY INVOKER
SET search_path = public
AS $$
#variable_conflict use_column
BEGIN
  RETURN QUERY SELECT n.body, n.revision, n.updated_at FROM public.project_personal_notes n
                WHERE n.project_id = p_project AND n.user_id = auth.uid();
  IF NOT FOUND THEN
    RETURN QUERY SELECT ''::text, 0::bigint, NULL::timestamptz;
  END IF;
END;
$$;

CREATE OR REPLACE FUNCTION public.personal_note_save(p_project uuid, p_base_revision bigint, p_body text)
RETURNS TABLE (saved boolean, body text, revision bigint, updated_at timestamptz)
LANGUAGE plpgsql
VOLATILE
SECURITY INVOKER
SET search_path = public
AS $$
#variable_conflict use_column
DECLARE
  v_saved boolean := false;
BEGIN
  IF p_body IS NULL OR p_base_revision IS NULL OR p_base_revision < 0 OR p_project IS NULL THEN
    RAISE EXCEPTION 'personal_note_save needs a project, a revision to start from, and a text.' USING ERRCODE = '22023';
  END IF;
  IF char_length(p_body) > 100000 THEN
    RAISE EXCEPTION 'This page is full: a page holds 100,000 characters at most.' USING ERRCODE = '22001';
  END IF;
  IF auth.uid() IS NULL OR NOT EXISTS (SELECT 1 FROM public.projects p WHERE p.id = p_project) THEN
    RAISE EXCEPTION 'not allowed' USING ERRCODE = '42501';
  END IF;
  PERFORM set_config('wilson.personal_note_write', 'on', true);
  IF p_base_revision = 0 THEN
    BEGIN
      INSERT INTO public.project_personal_notes (project_id, body) VALUES (p_project, p_body);
      v_saved := true;
    EXCEPTION WHEN unique_violation THEN
      v_saved := false;
    END;
  ELSE
    UPDATE public.project_personal_notes n SET body = p_body
     WHERE n.project_id = p_project AND n.user_id = auth.uid() AND n.revision = p_base_revision;
    v_saved := FOUND;
  END IF;
  PERFORM set_config('wilson.personal_note_write', '', true);
  RETURN QUERY SELECT v_saved, x.body, x.revision, x.updated_at FROM public.personal_note_row(p_project) x;
END;
$$;

CREATE OR REPLACE FUNCTION public.personal_note_append(p_project uuid, p_text text)
RETURNS TABLE (saved boolean, body text, revision bigint, updated_at timestamptz)
LANGUAGE plpgsql
VOLATILE
SECURITY INVOKER
SET search_path = public
AS $$
#variable_conflict use_column
BEGIN
  IF p_text IS NULL OR btrim(p_text) = '' OR p_project IS NULL THEN
    RAISE EXCEPTION 'personal_note_append needs a project and some text.' USING ERRCODE = '22023';
  END IF;
  IF auth.uid() IS NULL OR NOT EXISTS (SELECT 1 FROM public.projects p WHERE p.id = p_project) THEN
    RAISE EXCEPTION 'not allowed' USING ERRCODE = '42501';
  END IF;
  PERFORM set_config('wilson.personal_note_write', 'on', true);
  BEGIN
    INSERT INTO public.project_personal_notes AS n (project_id, body) VALUES (p_project, p_text)
    ON CONFLICT (project_id, user_id) DO UPDATE
      SET body = CASE WHEN n.body = '' THEN EXCLUDED.body ELSE n.body || E'\n\n' || EXCLUDED.body END;
  EXCEPTION WHEN check_violation THEN
    RAISE EXCEPTION 'This page is full: a page holds 100,000 characters at most. Nothing was added.' USING ERRCODE = '22001';
  END;
  PERFORM set_config('wilson.personal_note_write', '', true);
  RETURN QUERY SELECT true, x.body, x.revision, x.updated_at FROM public.personal_note_row(p_project) x;
END;
$$;

REVOKE EXECUTE ON FUNCTION public.personal_note_row(uuid)                 FROM PUBLIC, anon;
REVOKE EXECUTE ON FUNCTION public.personal_note_save(uuid, bigint, text)  FROM PUBLIC, anon;
REVOKE EXECUTE ON FUNCTION public.personal_note_append(uuid, text)        FROM PUBLIC, anon;
GRANT  EXECUTE ON FUNCTION public.personal_note_row(uuid)                 TO authenticated;
GRANT  EXECUTE ON FUNCTION public.personal_note_save(uuid, bigint, text)  TO authenticated;
GRANT  EXECUTE ON FUNCTION public.personal_note_append(uuid, text)        TO authenticated;
COMMENT ON FUNCTION public.personal_note_save(uuid, bigint, text) IS
  '0145: saves the caller''s own page on a project only if it is still at p_base_revision (0 for a page not made '
  'yet); returns (saved, the page as it is now). No "whose" argument. SECURITY INVOKER.';
COMMENT ON FUNCTION public.personal_note_append(uuid, text) IS
  '0145: adds text at the end of the caller''s own page in one statement; 22001 past 100,000 characters. SECURITY INVOKER.';
COMMENT ON FUNCTION public.personal_note_row(uuid) IS
  '0145: the caller''s own page on a project, or an empty page at revision 0. SECURITY INVOKER.';

-- §4 The admins' one door -------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.personal_note_read_as_admin(p_project uuid, p_user uuid)
RETURNS TABLE (body text, revision bigint, updated_at timestamptz)
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = public
AS $$
#variable_conflict use_column
DECLARE
  v_me uuid := auth.uid();
  v_ws uuid := public.current_workspace_id();
BEGIN
  IF v_me IS NULL OR v_ws IS NULL OR p_user IS NULL OR p_project IS NULL
     OR p_user = v_me                                                     -- your own page is read the ordinary way
     OR current_setting('role', true) = 'service_role'                    -- never the server
     OR public.fn_assistant_mark_set() IS NOT NULL                         -- never through the assistant or Slack
     OR NOT public.is_live_workspace_admin(v_ws)                          -- the live row, not the token
     OR NOT EXISTS (SELECT 1 FROM public.projects p
                     WHERE p.id = p_project AND p.workspace_id = v_ws AND p.deleted_at IS NULL) THEN
    RAISE EXCEPTION 'not allowed' USING ERRCODE = '42501';
  END IF;
  -- The log line first, with no handler: no line, no page. Ids only, never a word of the page.
  INSERT INTO public.app_events (workspace_id, actor_user_id, event_type, code, severity, message, context)
  VALUES (v_ws, v_me, 'admin',
          'WIL-4120',
          'info', 'An admin opened someone else''s notes page on a project',
          jsonb_build_object('project_id', p_project, 'owner_user_id', p_user));
  RETURN QUERY SELECT n.body, n.revision, n.updated_at FROM public.project_personal_notes n
                WHERE n.project_id = p_project AND n.user_id = p_user AND n.workspace_id = v_ws;
END;
$$;

CREATE OR REPLACE FUNCTION public.personal_note_list_for_admin(p_project uuid)
RETURNS TABLE (user_id uuid, revision bigint, updated_at timestamptz)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
#variable_conflict use_column
DECLARE
  v_ws uuid := public.current_workspace_id();
BEGIN
  IF auth.uid() IS NULL OR v_ws IS NULL
     OR current_setting('role', true) = 'service_role'
     OR public.fn_assistant_mark_set() IS NOT NULL
     OR NOT public.is_live_workspace_admin(v_ws) THEN
    RAISE EXCEPTION 'not allowed' USING ERRCODE = '42501';
  END IF;
  RETURN QUERY SELECT n.user_id, n.revision, n.updated_at FROM public.project_personal_notes n
                WHERE n.project_id = p_project AND n.workspace_id = v_ws AND n.user_id <> auth.uid()
                ORDER BY n.updated_at DESC;
END;
$$;

REVOKE EXECUTE ON FUNCTION public.personal_note_read_as_admin(uuid, uuid) FROM PUBLIC, anon, service_role;
REVOKE EXECUTE ON FUNCTION public.personal_note_list_for_admin(uuid)      FROM PUBLIC, anon, service_role;
GRANT  EXECUTE ON FUNCTION public.personal_note_read_as_admin(uuid, uuid) TO authenticated;
GRANT  EXECUTE ON FUNCTION public.personal_note_list_for_admin(uuid)      TO authenticated;
COMMENT ON FUNCTION public.personal_note_read_as_admin(uuid, uuid) IS
  '0145: a live admin of the caller''s company reads someone else''s page on a live project of it, in the app: '
  'refused for one''s own page, for the server''s role, and while the assistant''s mark is set. Writes app_events '
  'WIL-4120 (who, whose page, which project; ids only) BEFORE the read, with no handler: no line, no page. DEFINER.';
COMMENT ON FUNCTION public.personal_note_list_for_admin(uuid) IS
  '0145: for a live admin, in the app: who keeps a page on the project (not the admin), with no text. Not logged.';

-- §5 Post-conditions -------------------------------------------------------------------------
DO $$
BEGIN
  IF NOT (SELECT bool_and(relrowsecurity AND relforcerowsecurity) FROM pg_class
           WHERE oid IN ('public.project_personal_notes'::regclass, 'public.project_personal_note_versions'::regclass)) THEN
    RAISE EXCEPTION '0145 post-condition failed: row security is not forced';
  END IF;
  -- The server's role has no right on either table; no client deletes or writes a revision.
  IF has_table_privilege('service_role', 'public.project_personal_notes', 'SELECT')
     OR has_table_privilege('service_role', 'public.project_personal_notes', 'UPDATE')
     OR has_table_privilege('service_role', 'public.project_personal_note_versions', 'SELECT')
     OR has_table_privilege('authenticated', 'public.project_personal_notes', 'DELETE')
     OR has_column_privilege('authenticated', 'public.project_personal_notes', 'user_id', 'INSERT')
     OR has_column_privilege('authenticated', 'public.project_personal_notes', 'revision', 'UPDATE')
     OR has_table_privilege('authenticated', 'public.project_personal_note_versions', 'INSERT')
     OR has_table_privilege('anon', 'public.project_personal_notes', 'SELECT') THEN
    RAISE EXCEPTION '0145 post-condition failed: the grants on the personal pages';
  END IF;
  -- Exactly the owner's policies; no policy names an admin.
  IF (SELECT string_agg(policyname, ',' ORDER BY policyname) FROM pg_policies WHERE schemaname = 'public'
       AND tablename IN ('project_personal_notes', 'project_personal_note_versions'))
     IS DISTINCT FROM 'project_personal_note_versions_select,project_personal_notes_insert,project_personal_notes_select,project_personal_notes_update' THEN
    RAISE EXCEPTION '0145 post-condition failed: the policies are not exactly the owner''s four';
  END IF;
  IF EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'public'
              AND tablename IN ('project_personal_notes', 'project_personal_note_versions')
              AND (permissive <> 'PERMISSIVE'
                   OR position('user_id = auth.uid()' IN COALESCE(qual, '') || COALESCE(with_check, '')) = 0
                   OR (COALESCE(qual, '') || COALESCE(with_check, '')) ~ '(admin|current_app_role)')) THEN
    RAISE EXCEPTION '0145 post-condition failed: a personal-page policy lacks the owner test or names an admin';
  END IF;
  -- Never in history, never broadcast.
  IF EXISTS (SELECT 1 FROM pg_trigger t JOIN pg_proc p ON p.oid = t.tgfoid
              WHERE t.tgrelid IN ('public.project_personal_notes'::regclass, 'public.project_personal_note_versions'::regclass)
                AND p.proname IN ('fn_edit_history_capture', 'fn_sales_thin_broadcast', 'fn_realtime_broadcast')) THEN
    RAISE EXCEPTION '0145 post-condition failed: a personal page is recorded or broadcast';
  END IF;
  IF NOT (SELECT prosecdef FROM pg_proc WHERE oid = 'public.personal_note_read_as_admin(uuid,uuid)'::regprocedure)
     OR has_function_privilege('anon', 'public.personal_note_read_as_admin(uuid,uuid)', 'EXECUTE')
     OR (SELECT prosecdef FROM pg_proc WHERE oid = 'public.personal_note_save(uuid,bigint,text)'::regprocedure) THEN
    RAISE EXCEPTION '0145 post-condition failed: the door is a definer closed to anon; the writers run as the caller';
  END IF;
END $$;
