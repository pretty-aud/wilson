-- =============================================================================
-- 0141_clients.sql — the assistant, clients and Pipeline, step C: clients, their links, and a project's client and
-- sales stage.
-- (Her answers of 2026-12-09: Q1 "Today's budget rule"; Q3 two statuses; Q4 "Stage"; Q5 one button, once; Q8 no stage
--  to start with; Q10 a project's manager sees the records of their projects' clients; Q14 no two live clients share a
--  name; Q16 the stage never changes the status. The controller's amendments section A.2 and contract check row 5.)
--
-- WHAT THIS CHANGES
-- -----------------
--   §1  clients: one row per client of a company. Read and changed by the client's audience: a live admin of the
--       company, a person who holds the manager seat on a live project linked to it that they can see, or the person
--       who created it. Created by whoever may create a project (projects_insert's own test). Never deleted by a
--       client: client_trash / client_restore (live admins), purged 30 days after trashing (04:42 nightly).
--   §2  client_links: a client's links. Read and changed by the client's audience.
--   §3  The helpers: client_managed_by_me, can_access_client, can_access_client_notes (the notes tables come in 0143).
--   §4  The policies, one gate per table for all four commands, in the sub-select form.
--   §5  projects.client_id and projects.sales_stage, NULL to start with, and fn_projects_sales_fields_guard: changed
--       only by the project's money audience (can_access_project_deal), to a live client of the same company the
--       person can see; while a client is linked, projects.client_name is the client's name (also when the client is
--       renamed: fn_clients_name_sync). A personal space has neither (a CHECK). The guard binds client callers only,
--       as fn_projects_owner_guard does; the server and the migrations are not bound.
--   §6  The client Trash, its purge and the one-time button clients_from_project_names (live admins).
--   §7  Live events with ids only (fn_sales_thin_broadcast) and the new topic rabbit:pipeline:{workspace}, read by
--       can_open_pipeline() for the caller's own company.
--   History records clients and client_links (0140 admits both). Nothing existing changes but projects gains two
--   columns, two CHECKs, a foreign key, an index and one trigger.
--
-- One transaction, re-runnable, no enum. Suite 143_clients.sql; RLS_TABLES gains clients and client_links.
-- =============================================================================

SET LOCAL lock_timeout = '4s';

-- §0 Pre-flight -----------------------------------------------------------------
DO $$
DECLARE
  v_def  text;
  v_name text;
BEGIN
  IF NOT (SELECT rolbypassrls FROM pg_roles WHERE rolname = current_user) THEN
    RAISE EXCEPTION '0141 refused: % does not bypass row security', current_user;
  END IF;
  IF to_regprocedure('public.my_turn_changes(uuid)') IS NULL OR to_regprocedure('public.can_open_pipeline()') IS NULL THEN
    RAISE EXCEPTION '0141 refused: 0139 and 0140 must be applied first';
  END IF;
  SELECT pg_get_constraintdef(oid) INTO v_def FROM pg_constraint
   WHERE conrelid = 'public.edit_history'::regclass AND conname = 'edit_history_entity_type_check';
  IF v_def IS NULL OR position('''clients''::text' IN v_def) = 0 OR position('''client_links''::text' IN v_def) = 0 THEN
    RAISE EXCEPTION '0141 refused: the history kinds check does not admit clients and client_links';
  END IF;
  IF to_regclass('public.clients') IS NOT NULL
     AND NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = to_regclass('public.clients') AND conname = 'clients_name_chk') THEN
    RAISE EXCEPTION '0141 refused: a table public.clients exists that this file did not make';
  END IF;
  IF to_regclass('public.client_links') IS NOT NULL
     AND NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = to_regclass('public.client_links') AND conname = 'client_links_url_chk') THEN
    RAISE EXCEPTION '0141 refused: a table public.client_links exists that this file did not make';
  END IF;
  IF EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'projects'
              AND column_name IN ('client_id', 'sales_stage'))
     AND NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = 'public.projects'::regclass AND conname = 'projects_sales_stage_chk') THEN
    RAISE EXCEPTION '0141 refused: projects has a client_id or sales_stage this file did not make';
  END IF;
  FOREACH v_name IN ARRAY ARRAY['client_managed_by_me(uuid)', 'can_access_client(uuid)', 'can_access_client_notes(uuid,text)',
      'fn_projects_sales_fields_guard()', 'fn_clients_name_sync()', 'client_trash(uuid)', 'client_restore(uuid)',
      'client_trash_list()', 'purge_trashed_clients(interval)', 'clients_from_project_names()', 'fn_sales_thin_broadcast()'] LOOP
    IF to_regprocedure('public.' || v_name) IS NOT NULL
       AND COALESCE(obj_description(to_regprocedure('public.' || v_name), 'pg_proc'), '') NOT LIKE '0141:%' THEN
      RAISE EXCEPTION '0141 refused: public.% exists and this file did not make it', v_name;
    END IF;
  END LOOP;
  IF to_regclass('cron.job') IS NOT NULL
     AND EXISTS (SELECT 1 FROM cron.job WHERE schedule = '42 4 * * *' AND jobname <> 'wilson-purge-clients') THEN
    RAISE EXCEPTION '0141 refused: 04:42 is taken in cron.job';
  END IF;
END $$;

-- §1 clients --------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.clients (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL DEFAULT public.current_workspace_id() REFERENCES public.workspaces(id) ON DELETE CASCADE,
  name         text NOT NULL,
  industry     text,
  website      text,
  poc_name     text,
  poc_email    text,
  hq_location  text,
  timezone     text,
  created_at   timestamptz NOT NULL DEFAULT now(),
  created_by   uuid,
  updated_at   timestamptz NOT NULL DEFAULT now(),
  updated_by   uuid,
  deleted_at   timestamptz,
  deleted_by   uuid,
  CONSTRAINT clients_name_chk
    CHECK (name = btrim(name) AND char_length(name) BETWEEN 1 AND 200 AND name !~ '[[:cntrl:]]'),
  CONSTRAINT clients_fields_chk
    CHECK (COALESCE(char_length(industry), 0) <= 100 AND COALESCE(char_length(website), 0) <= 2000
       AND COALESCE(char_length(poc_name), 0) <= 200 AND COALESCE(char_length(poc_email), 0) <= 320
       AND COALESCE(char_length(hq_location), 0) <= 200 AND COALESCE(char_length(timezone), 0) <= 64),
  CONSTRAINT clients_trash_chk CHECK (deleted_by IS NULL OR deleted_at IS NOT NULL),
  CONSTRAINT clients_id_ws_key UNIQUE (id, workspace_id)
);
-- No two live clients of one company share a name; capitals and outer spaces are ignored (Q14).
CREATE UNIQUE INDEX IF NOT EXISTS clients_live_name_key
  ON public.clients (workspace_id, lower(btrim(name))) WHERE deleted_at IS NULL;
CREATE INDEX IF NOT EXISTS clients_trash_idx ON public.clients (workspace_id, deleted_at) WHERE deleted_at IS NOT NULL;

ALTER TABLE public.clients ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.clients FORCE ROW LEVEL SECURITY;
REVOKE ALL ON public.clients FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.clients TO authenticated;
GRANT INSERT (id, name, industry, website, poc_name, poc_email, hq_location, timezone) ON public.clients TO authenticated;
GRANT UPDATE (name, industry, website, poc_name, poc_email, hq_location, timezone) ON public.clients TO authenticated;
GRANT ALL ON public.clients TO service_role;

DROP TRIGGER IF EXISTS trg_clients_audit ON public.clients;
CREATE TRIGGER trg_clients_audit BEFORE INSERT OR UPDATE ON public.clients
  FOR EACH ROW EXECUTE FUNCTION public.fn_audit_touch();
DROP TRIGGER IF EXISTS trg_clients_edit_history ON public.clients;
CREATE TRIGGER trg_clients_edit_history AFTER INSERT OR UPDATE OR DELETE ON public.clients
  FOR EACH ROW EXECUTE FUNCTION public.fn_edit_history_capture();

COMMENT ON TABLE public.clients IS
  '0141: a company''s clients. Read and changed by the client''s audience (can_access_client: a live admin, the manager '
  'seat of a live project linked to it that the person can see, or its creator); created by whoever may create a '
  'project; never deleted by a client (client_trash, client_restore, purged 30 days after). One live client per name.';

-- §2 client_links ----------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.client_links (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  client_id    uuid NOT NULL,
  workspace_id uuid NOT NULL DEFAULT public.current_workspace_id() REFERENCES public.workspaces(id) ON DELETE CASCADE,
  label        text NOT NULL DEFAULT '',
  url          text NOT NULL,
  sort_order   integer NOT NULL DEFAULT 0,
  created_at   timestamptz NOT NULL DEFAULT now(),
  created_by   uuid,
  updated_at   timestamptz NOT NULL DEFAULT now(),
  updated_by   uuid,
  CONSTRAINT client_links_client_fk FOREIGN KEY (client_id, workspace_id)
    REFERENCES public.clients (id, workspace_id) ON DELETE CASCADE,
  CONSTRAINT client_links_label_chk CHECK (char_length(label) <= 200 AND label !~ '[[:cntrl:]]'),
  CONSTRAINT client_links_url_chk
    CHECK (char_length(url) BETWEEN 8 AND 2000 AND url ~* '^https?://' AND url !~ '[[:space:][:cntrl:]]')
);
CREATE INDEX IF NOT EXISTS client_links_client_idx ON public.client_links (client_id, sort_order);

ALTER TABLE public.client_links ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.client_links FORCE ROW LEVEL SECURITY;
REVOKE ALL ON public.client_links FROM PUBLIC, anon, authenticated;
GRANT SELECT, DELETE ON public.client_links TO authenticated;
GRANT INSERT (id, client_id, label, url, sort_order) ON public.client_links TO authenticated;
GRANT UPDATE (label, url, sort_order) ON public.client_links TO authenticated;
GRANT ALL ON public.client_links TO service_role;

DROP TRIGGER IF EXISTS trg_client_links_audit ON public.client_links;
CREATE TRIGGER trg_client_links_audit BEFORE INSERT OR UPDATE ON public.client_links
  FOR EACH ROW EXECUTE FUNCTION public.fn_audit_touch();
DROP TRIGGER IF EXISTS trg_client_links_edit_history ON public.client_links;
CREATE TRIGGER trg_client_links_edit_history AFTER INSERT OR UPDATE OR DELETE ON public.client_links
  FOR EACH ROW EXECUTE FUNCTION public.fn_edit_history_capture();

COMMENT ON TABLE public.client_links IS
  '0141: a client''s links (http or https). Read and changed by the client''s audience (can_access_client). A removed '
  'link is an ordinary DELETE: history keeps it 90 days and Undo puts it back (Q13).';

-- §2b A project's client and sales stage: the columns (the helpers below read them) ----------------
ALTER TABLE public.projects ADD COLUMN IF NOT EXISTS client_id uuid;
ALTER TABLE public.projects ADD COLUMN IF NOT EXISTS sales_stage text;
ALTER TABLE public.projects DROP CONSTRAINT IF EXISTS projects_client_fk;
ALTER TABLE public.projects
  ADD CONSTRAINT projects_client_fk FOREIGN KEY (client_id) REFERENCES public.clients(id) ON DELETE SET NULL;
ALTER TABLE public.projects DROP CONSTRAINT IF EXISTS projects_sales_stage_chk;
ALTER TABLE public.projects
  ADD CONSTRAINT projects_sales_stage_chk CHECK (sales_stage IN ('discovery', 'bidding', 'active', 'delivered', 'cancelled'));
ALTER TABLE public.projects DROP CONSTRAINT IF EXISTS projects_personal_no_sales_chk;
ALTER TABLE public.projects
  ADD CONSTRAINT projects_personal_no_sales_chk CHECK (personal_owner_id IS NULL OR (client_id IS NULL AND sales_stage IS NULL));
CREATE INDEX IF NOT EXISTS projects_client_idx ON public.projects (client_id) WHERE client_id IS NOT NULL;

COMMENT ON COLUMN public.projects.client_id IS
  '0141: the project''s client (clients.id), NULL when none. Changed only by the project''s money audience, to a live '
  'client of the same company the person can see (fn_projects_sales_fields_guard). While set, client_name is the '
  'client''s name. Set NULL when the client is purged; the name stays as text.';
COMMENT ON COLUMN public.projects.sales_stage IS
  '0141: where the sale is (Q3: two statuses): discovery, bidding, active, delivered, cancelled; NULL = not in the '
  'pipeline. Changed only by the project''s money audience. Never changes status, nor status it (Q16).';

-- §3 The helpers -------------------------------------------------------------------------
-- The caller holds the manager seat on a live project linked to the client, in their company, that they can see
-- (projects_select's row test: live, the company, the privacy arm). A definer: project_members and projects are read
-- whatever the caller may read; it answers only about the caller.
CREATE OR REPLACE FUNCTION public.client_managed_by_me(p_client uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT COALESCE(p_client IS NOT NULL AND auth.uid() IS NOT NULL AND EXISTS (
    SELECT 1
      FROM public.projects p
      JOIN public.project_members pm ON pm.project_id = p.id
     WHERE p.client_id = p_client
       AND p.workspace_id = public.current_workspace_id()
       AND p.deleted_at IS NULL
       AND p.personal_owner_id IS NULL
       AND pm.user_id = auth.uid()
       AND pm.project_role = 'manager'
       AND public.passes_project_privacy(p.id)), false);
$$;

-- The client's audience (amendments A.2): a live client of the caller's company, the caller an active member, and a
-- live admin, its creator, or the manager seat of one of its projects.
CREATE OR REPLACE FUNCTION public.can_access_client(p_client uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT COALESCE((
    SELECT c.deleted_at IS NULL
       AND public.has_active_membership(c.workspace_id)
       AND (public.is_live_workspace_admin(c.workspace_id)
            OR c.created_by = auth.uid()
            OR public.client_managed_by_me(c.id))
      FROM public.clients c
     WHERE c.id = p_client
       AND c.workspace_id = public.current_workspace_id()
       AND auth.uid() IS NOT NULL), false);
$$;

-- A client's Notes page (kind shared): live admins and the managers of its projects. Its AI memory (kind memory): live
-- admins only, because the scheduler writes it from all of that client's deals.
CREATE OR REPLACE FUNCTION public.can_access_client_notes(p_client uuid, p_kind text)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT COALESCE(p_kind IN ('shared', 'memory') AND (
    SELECT c.deleted_at IS NULL
       AND public.has_active_membership(c.workspace_id)
       AND (public.is_live_workspace_admin(c.workspace_id)
            OR (p_kind = 'shared' AND public.client_managed_by_me(c.id)))
      FROM public.clients c
     WHERE c.id = p_client
       AND c.workspace_id = public.current_workspace_id()
       AND auth.uid() IS NOT NULL), false);
$$;

REVOKE EXECUTE ON FUNCTION public.client_managed_by_me(uuid)          FROM PUBLIC, anon;
REVOKE EXECUTE ON FUNCTION public.can_access_client(uuid)             FROM PUBLIC, anon;
REVOKE EXECUTE ON FUNCTION public.can_access_client_notes(uuid, text) FROM PUBLIC, anon;
GRANT  EXECUTE ON FUNCTION public.client_managed_by_me(uuid)          TO authenticated, service_role;
GRANT  EXECUTE ON FUNCTION public.can_access_client(uuid)             TO authenticated, service_role;
GRANT  EXECUTE ON FUNCTION public.can_access_client_notes(uuid, text) TO authenticated, service_role;

COMMENT ON FUNCTION public.client_managed_by_me(uuid) IS
  '0141: true when the CALLER holds the manager seat on a live, non-personal project of their company linked to the '
  'client, that they can see (passes_project_privacy). DEFINER; answers only about the caller.';
COMMENT ON FUNCTION public.can_access_client(uuid) IS
  '0141: the client''s audience: a live client of the caller''s company, the caller an active member, and a live admin, '
  'the client''s creator, or client_managed_by_me. Never NULL; false for a client that does not exist or is trashed.';
COMMENT ON FUNCTION public.can_access_client_notes(uuid, text) IS
  '0141: who reads and writes a client''s notes page: kind shared, a live admin or client_managed_by_me; kind memory, '
  'a live admin only. Never NULL. Used by client_notes (0143) and my_turn_changes (0140).';

-- §4 The policies ------------------------------------------------------------------------
-- clients: the creator arm is read off the row itself, so an INSERT ... RETURNING passes for the person who made it.
DROP POLICY IF EXISTS clients_select ON public.clients;
CREATE POLICY clients_select ON public.clients FOR SELECT TO authenticated USING (
      deleted_at IS NULL
  AND workspace_id = public.current_workspace_id()
  AND (SELECT public.has_active_membership(public.current_workspace_id()))
  AND (created_by = auth.uid()
       OR (SELECT public.is_live_workspace_admin(public.current_workspace_id()))
       OR public.client_managed_by_me(id)));
DROP POLICY IF EXISTS clients_insert ON public.clients;
CREATE POLICY clients_insert ON public.clients FOR INSERT TO authenticated WITH CHECK (
      deleted_at IS NULL
  AND workspace_id = public.current_workspace_id()
  AND (SELECT public.has_active_membership(public.current_workspace_id()))
  AND public.current_app_role() = ANY (ARRAY['admin', 'manager']));
DROP POLICY IF EXISTS clients_update ON public.clients;
CREATE POLICY clients_update ON public.clients FOR UPDATE TO authenticated
  USING (
      deleted_at IS NULL
  AND workspace_id = public.current_workspace_id()
  AND (SELECT public.has_active_membership(public.current_workspace_id()))
  AND (created_by = auth.uid()
       OR (SELECT public.is_live_workspace_admin(public.current_workspace_id()))
       OR public.client_managed_by_me(id)))
  WITH CHECK (
      deleted_at IS NULL
  AND workspace_id = public.current_workspace_id()
  AND (SELECT public.has_active_membership(public.current_workspace_id()))
  AND (created_by = auth.uid()
       OR (SELECT public.is_live_workspace_admin(public.current_workspace_id()))
       OR public.client_managed_by_me(id)));
-- No DELETE policy: a client leaves through client_trash.

DROP POLICY IF EXISTS client_links_select ON public.client_links;
CREATE POLICY client_links_select ON public.client_links FOR SELECT TO authenticated USING (
      workspace_id = public.current_workspace_id()
  AND (SELECT public.has_active_membership(public.current_workspace_id()))
  AND public.can_access_client(client_id));
DROP POLICY IF EXISTS client_links_insert ON public.client_links;
CREATE POLICY client_links_insert ON public.client_links FOR INSERT TO authenticated WITH CHECK (
      workspace_id = public.current_workspace_id()
  AND (SELECT public.has_active_membership(public.current_workspace_id()))
  AND public.can_access_client(client_id));
DROP POLICY IF EXISTS client_links_update ON public.client_links;
CREATE POLICY client_links_update ON public.client_links FOR UPDATE TO authenticated
  USING (
      workspace_id = public.current_workspace_id()
  AND (SELECT public.has_active_membership(public.current_workspace_id()))
  AND public.can_access_client(client_id))
  WITH CHECK (
      workspace_id = public.current_workspace_id()
  AND (SELECT public.has_active_membership(public.current_workspace_id()))
  AND public.can_access_client(client_id));
DROP POLICY IF EXISTS client_links_delete ON public.client_links;
CREATE POLICY client_links_delete ON public.client_links FOR DELETE TO authenticated USING (
      workspace_id = public.current_workspace_id()
  AND (SELECT public.has_active_membership(public.current_workspace_id()))
  AND public.can_access_client(client_id));

-- §5 The guard on a project's client and stage --------------------------------------------------
-- A DEFINER (it reads the client whatever the caller may read). It binds client callers only (PostgREST's
-- role, which a client-called definer keeps), as fn_projects_owner_guard does: the migrations, the nightly purge (whose
-- foreign key empties client_id) and the server are not bound. It never touches another column.
CREATE OR REPLACE FUNCTION public.fn_projects_sales_fields_guard()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_bound boolean := COALESCE(current_setting('role', true), '') IN ('authenticated', 'anon');
  v_name  text;
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW.client_id IS NULL AND NEW.sales_stage IS NULL THEN
      RETURN NEW;
    END IF;
  ELSIF NEW.client_id IS NOT DISTINCT FROM OLD.client_id
        AND NEW.sales_stage IS NOT DISTINCT FROM OLD.sales_stage THEN
    -- Neither changed. A linked project's client_name stays the client's name; with no client it is free text.
    IF NEW.client_id IS NOT NULL AND NEW.client_name IS DISTINCT FROM OLD.client_name THEN
      SELECT c.name INTO v_name FROM public.clients c WHERE c.id = NEW.client_id;
      NEW.client_name := COALESCE(v_name, OLD.client_name);
    END IF;
    RETURN NEW;
  END IF;
  IF v_bound AND TG_OP = 'UPDATE' AND NOT public.can_access_project_deal(OLD.id) THEN
    RAISE EXCEPTION 'Only an admin of the company or this project''s manager may change its client or stage.'
      USING ERRCODE = '42501';
  END IF;
  IF NEW.client_id IS NOT NULL AND (TG_OP = 'INSERT' OR NEW.client_id IS DISTINCT FROM OLD.client_id) THEN
    SELECT c.name INTO v_name FROM public.clients c
     WHERE c.id = NEW.client_id AND c.workspace_id = NEW.workspace_id AND c.deleted_at IS NULL;
    IF v_name IS NULL OR (v_bound AND NOT public.can_access_client(NEW.client_id)) THEN
      RAISE EXCEPTION 'That client cannot be linked to this project.' USING ERRCODE = '42501';
    END IF;
    NEW.client_name := v_name;
  END IF;
  RETURN NEW;
END;
$$;

REVOKE EXECUTE ON FUNCTION public.fn_projects_sales_fields_guard() FROM PUBLIC, anon, authenticated;
DROP TRIGGER IF EXISTS trg_projects_sales_fields_guard ON public.projects;
CREATE TRIGGER trg_projects_sales_fields_guard BEFORE INSERT OR UPDATE ON public.projects
  FOR EACH ROW EXECUTE FUNCTION public.fn_projects_sales_fields_guard();

COMMENT ON FUNCTION public.fn_projects_sales_fields_guard() IS
  '0141: BEFORE INSERT OR UPDATE on projects, after trg_projects_populate_workspace (by name). For a client caller: '
  'client_id and sales_stage change only for the project''s money audience (can_access_project_deal), and a client is '
  'linked only if it is live, of the same company, and the caller can see it (can_access_client). For every caller: a '
  'linked project''s client_name is its client''s name. Touches no other column.';

-- A rename reaches the name on every linked project. A definer: a private project linked to the client is not left
-- with a stale name, and the person renaming learns nothing about it.
CREATE OR REPLACE FUNCTION public.fn_clients_name_sync()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF NEW.name IS DISTINCT FROM OLD.name THEN
    UPDATE public.projects p SET client_name = NEW.name
     WHERE p.client_id = NEW.id AND p.client_name IS DISTINCT FROM NEW.name;
  END IF;
  RETURN NULL;
END;
$$;

REVOKE EXECUTE ON FUNCTION public.fn_clients_name_sync() FROM PUBLIC, anon, authenticated;
DROP TRIGGER IF EXISTS trg_clients_name_sync ON public.clients;
CREATE TRIGGER trg_clients_name_sync AFTER UPDATE OF name ON public.clients
  FOR EACH ROW EXECUTE FUNCTION public.fn_clients_name_sync();

COMMENT ON FUNCTION public.fn_clients_name_sync() IS
  '0141: AFTER UPDATE OF name on clients: the new name reaches client_name on every project linked to the client. '
  'Real edits by the person renaming (history names them). DEFINER.';

-- §6 The Trash, its purge, and the one-time button --------------------------------------------
CREATE OR REPLACE FUNCTION public.client_trash(p_client uuid)
RETURNS void
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_ws uuid := public.current_workspace_id();
BEGIN
  IF v_ws IS NULL OR NOT public.is_live_workspace_admin(v_ws) THEN
    RAISE EXCEPTION 'Only an admin of the company can put a client in the Trash.' USING ERRCODE = '42501';
  END IF;
  UPDATE public.clients c SET deleted_at = now(), deleted_by = auth.uid()
   WHERE c.id = p_client AND c.workspace_id = v_ws AND c.deleted_at IS NULL;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'That client is not in the company, or is already in the Trash.' USING ERRCODE = '22023';
  END IF;
END;
$$;

CREATE OR REPLACE FUNCTION public.client_restore(p_client uuid)
RETURNS void
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_ws uuid := public.current_workspace_id();
BEGIN
  IF v_ws IS NULL OR NOT public.is_live_workspace_admin(v_ws) THEN
    RAISE EXCEPTION 'Only an admin of the company can take a client out of the Trash.' USING ERRCODE = '42501';
  END IF;
  BEGIN
    UPDATE public.clients c SET deleted_at = NULL, deleted_by = NULL
     WHERE c.id = p_client AND c.workspace_id = v_ws AND c.deleted_at IS NOT NULL;
  EXCEPTION WHEN unique_violation THEN
    RAISE EXCEPTION 'A client with that name already exists. Rename one of them first.' USING ERRCODE = '23505';
  END;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'That client is not in the company''s Trash.' USING ERRCODE = '22023';
  END IF;
END;
$$;

CREATE OR REPLACE FUNCTION public.client_trash_list()
RETURNS TABLE (id uuid, name text, deleted_at timestamptz, deleted_by uuid)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT c.id, c.name, c.deleted_at, c.deleted_by
    FROM public.clients c
   WHERE c.workspace_id = public.current_workspace_id()
     AND c.deleted_at IS NOT NULL
     AND public.is_live_workspace_admin(public.current_workspace_id())
   ORDER BY c.deleted_at DESC, c.id;
$$;

CREATE OR REPLACE FUNCTION public.purge_trashed_clients(p_retention interval DEFAULT interval '30 days')
RETURNS bigint
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_n bigint;
BEGIN
  IF p_retention IS NULL OR p_retention < interval '1 day' THEN
    RAISE EXCEPTION 'A client stays in the Trash a day at least.' USING ERRCODE = '22023';
  END IF;
  DELETE FROM public.clients WHERE deleted_at IS NOT NULL AND deleted_at < now() - p_retention;
  GET DIAGNOSTICS v_n = ROW_COUNT;
  RETURN v_n;
END;
$$;

-- The one-time button (Q5). For each name typed on the company's live, shared, non-personal projects with no client,
-- capitals and outer spaces ignored: the live client of that name, or a new one spelled the way most of those
-- projects spell it; then the projects that spell it EXACTLY that way are linked. No project's name changes by even a
-- capital letter; the other spellings are reported, to be linked by hand. Private projects are skipped on purpose (a
-- client record made from one would show its client to people who cannot open it). Safe to press again.
CREATE OR REPLACE FUNCTION public.clients_from_project_names()
RETURNS jsonb
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_ws      uuid := public.current_workspace_id();
  v_created int := 0;
  v_linked  int := 0;
  v_n       int;
  g         record;
  v_client  uuid;
  v_name    text;
  v_left    jsonb;
BEGIN
  IF v_ws IS NULL OR NOT public.is_live_workspace_admin(v_ws) THEN
    RAISE EXCEPTION 'Only an admin of the company can make client records from the projects'' names.' USING ERRCODE = '42501';
  END IF;
  FOR g IN
    SELECT s.k, s.spelling
      FROM (SELECT lower(btrim(p.client_name)) AS k, btrim(p.client_name) AS spelling,
                   row_number() OVER (PARTITION BY lower(btrim(p.client_name))
                                      ORDER BY count(*) DESC, btrim(p.client_name)) AS rn
              FROM public.projects p
             WHERE p.workspace_id = v_ws AND p.deleted_at IS NULL AND NOT p.is_private
               AND p.personal_owner_id IS NULL AND p.client_id IS NULL
               AND p.client_name IS NOT NULL AND btrim(p.client_name) <> ''
             GROUP BY lower(btrim(p.client_name)), btrim(p.client_name)) s
     WHERE s.rn = 1
     ORDER BY s.k
  LOOP
    v_client := NULL;
    v_name := NULL;
    SELECT c.id, c.name INTO v_client, v_name FROM public.clients c
     WHERE c.workspace_id = v_ws AND c.deleted_at IS NULL AND lower(btrim(c.name)) = g.k;
    IF v_client IS NULL THEN
      CONTINUE WHEN char_length(g.spelling) > 200 OR g.spelling ~ '[[:cntrl:]]';
      INSERT INTO public.clients (workspace_id, name) VALUES (v_ws, g.spelling) RETURNING id, name INTO v_client, v_name;
      v_created := v_created + 1;
    END IF;
    UPDATE public.projects p SET client_id = v_client
     WHERE p.workspace_id = v_ws AND p.deleted_at IS NULL AND NOT p.is_private AND p.personal_owner_id IS NULL
       AND p.client_id IS NULL AND p.client_name = v_name;
    GET DIAGNOSTICS v_n = ROW_COUNT;
    v_linked := v_linked + v_n;
  END LOOP;
  SELECT COALESCE(jsonb_agg(jsonb_build_object('name', t.client_name, 'projects', t.n) ORDER BY t.client_name), '[]'::jsonb)
    INTO v_left
    FROM (SELECT p.client_name, count(*)::int AS n FROM public.projects p
           WHERE p.workspace_id = v_ws AND p.deleted_at IS NULL AND NOT p.is_private AND p.personal_owner_id IS NULL
             AND p.client_id IS NULL AND p.client_name IS NOT NULL AND btrim(p.client_name) <> ''
           GROUP BY p.client_name) t;
  RETURN jsonb_build_object('created', v_created, 'linked', v_linked, 'to_link_by_hand', v_left);
END;
$$;

REVOKE EXECUTE ON FUNCTION public.client_trash(uuid)                FROM PUBLIC, anon;
REVOKE EXECUTE ON FUNCTION public.client_restore(uuid)              FROM PUBLIC, anon;
REVOKE EXECUTE ON FUNCTION public.client_trash_list()               FROM PUBLIC, anon;
REVOKE EXECUTE ON FUNCTION public.clients_from_project_names()      FROM PUBLIC, anon;
REVOKE EXECUTE ON FUNCTION public.purge_trashed_clients(interval)   FROM PUBLIC, anon, authenticated;
GRANT  EXECUTE ON FUNCTION public.client_trash(uuid)                TO authenticated, service_role;
GRANT  EXECUTE ON FUNCTION public.client_restore(uuid)              TO authenticated, service_role;
GRANT  EXECUTE ON FUNCTION public.client_trash_list()               TO authenticated, service_role;
GRANT  EXECUTE ON FUNCTION public.clients_from_project_names()      TO authenticated, service_role;
GRANT  EXECUTE ON FUNCTION public.purge_trashed_clients(interval)   TO service_role;

COMMENT ON FUNCTION public.client_trash(uuid) IS
  '0141: a live admin puts a live client of their company in the Trash (deleted_at, deleted_by). Its projects keep '
  'their link and name. 42501 for anyone else; 22023 when there is no such live client.';
COMMENT ON FUNCTION public.client_restore(uuid) IS
  '0141: a live admin takes a client out of the Trash; 23505 when a live client already has its name.';
COMMENT ON FUNCTION public.client_trash_list() IS
  '0141: the company''s trashed clients, newest first, for a live admin; empty for anyone else.';
COMMENT ON FUNCTION public.purge_trashed_clients(interval) IS
  '0141: deletes clients trashed longer than the retention (30 days); their links cascade, linked projects keep the '
  'name as text (client_id set NULL by the foreign key). The server only; nightly at 04:42 (wilson-purge-clients).';
COMMENT ON FUNCTION public.clients_from_project_names() IS
  '0141: the one-time button (Q5), live admins only, safe to run again: one client per typed name (capitals and outer '
  'spaces ignored) on live, shared, non-personal projects with no client, spelled as most of them spell it; only the '
  'exact spellings are linked, no name changes. Returns {created, linked, to_link_by_hand: [{name, projects}]}.';

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_extension WHERE extname = 'pg_cron') THEN
    PERFORM cron.schedule('wilson-purge-clients', '42 4 * * *', $cron$SELECT public.purge_trashed_clients();$cron$);
  ELSE
    RAISE NOTICE '0141: pg_cron is not here; wilson-purge-clients is not scheduled';
  END IF;
EXCEPTION WHEN OTHERS THEN
  RAISE WARNING '0141: could not schedule wilson-purge-clients: %', SQLERRM;
END $$;

-- §7 Live events: ids only, and the pipeline topic -------------------------------------------
-- The precedent: 0109's bid-version event, broadcast_changes' shape with record and old_record cut to ids. A row of a
-- project goes to the project's topic (every open window on it, Q18) and, unless the project is private or a personal
-- space, to the pipeline topic; a company-level row goes to the pipeline topic. A stack without realtime.send skips;
-- a failure never stops the write.
CREATE OR REPLACE FUNCTION public.fn_sales_thin_broadcast()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_row     jsonb;
  v_new     jsonb;
  v_old     jsonb;
  v_ws      uuid;
  v_project uuid;
  v_topic   text;
  v_hidden  boolean;
  v_payload jsonb;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
                  WHERE n.nspname = 'realtime' AND p.proname = 'send') THEN
    RETURN NULL;
  END IF;
  v_row := CASE WHEN TG_OP = 'DELETE' THEN to_jsonb(OLD) ELSE to_jsonb(NEW) END;
  IF TG_OP <> 'DELETE' THEN
    v_new := jsonb_strip_nulls(jsonb_build_object('id', to_jsonb(NEW) -> 'id', 'project_id', to_jsonb(NEW) -> 'project_id',
                                                  'client_id', to_jsonb(NEW) -> 'client_id'));
  END IF;
  IF TG_OP <> 'INSERT' THEN
    v_old := jsonb_strip_nulls(jsonb_build_object('id', to_jsonb(OLD) -> 'id', 'project_id', to_jsonb(OLD) -> 'project_id',
                                                  'client_id', to_jsonb(OLD) -> 'client_id'));
  END IF;
  v_payload := jsonb_build_object('table', TG_TABLE_NAME, 'schema', TG_TABLE_SCHEMA, 'operation', TG_OP,
                                  'record', v_new, 'old_record', v_old);
  v_ws := public.fn_try_uuid(v_row ->> 'workspace_id');
  v_project := public.fn_try_uuid(v_row ->> 'project_id');
  IF v_project IS NOT NULL THEN
    v_topic := public.project_topic(v_project);
    IF v_topic IS NOT NULL THEN
      PERFORM realtime.send(v_payload, TG_OP, v_topic, true);
    END IF;
    SELECT p.is_private OR p.personal_owner_id IS NOT NULL INTO v_hidden FROM public.projects p WHERE p.id = v_project;
    IF COALESCE(v_hidden, true) THEN
      RETURN NULL;
    END IF;
  END IF;
  IF v_ws IS NOT NULL THEN
    PERFORM realtime.send(v_payload, TG_OP, 'rabbit:pipeline:' || v_ws::text, true);
  END IF;
  RETURN NULL;
EXCEPTION WHEN OTHERS THEN
  RAISE WARNING 'sales broadcast failed for % (%): %', TG_TABLE_NAME, TG_OP, SQLERRM;
  RETURN NULL;
END;
$$;

REVOKE EXECUTE ON FUNCTION public.fn_sales_thin_broadcast() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS trg_clients_broadcast ON public.clients;
CREATE TRIGGER trg_clients_broadcast AFTER INSERT OR UPDATE OR DELETE ON public.clients
  FOR EACH ROW EXECUTE FUNCTION public.fn_sales_thin_broadcast();
DROP TRIGGER IF EXISTS trg_client_links_broadcast ON public.client_links;
CREATE TRIGGER trg_client_links_broadcast AFTER INSERT OR UPDATE OR DELETE ON public.client_links
  FOR EACH ROW EXECUTE FUNCTION public.fn_sales_thin_broadcast();

COMMENT ON FUNCTION public.fn_sales_thin_broadcast() IS
  '0141: AFTER trigger for the sales tables: broadcast_changes'' shape with record and old_record cut to id, '
  'project_id and client_id, never a value. A project''s row to its topic (project_topic) and, unless private or a '
  'personal space, to rabbit:pipeline:{workspace}; a company-level row to rabbit:pipeline:{workspace}. Skips a stack '
  'without realtime.send; never aborts the write.';

-- The pipeline topic: read by can_open_pipeline() for the caller's own company. A definer predicate, never
-- has_active_membership itself (suite 139 counts membership calls, and CI has no realtime schema).
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_tables WHERE schemaname = 'realtime' AND tablename = 'messages') THEN
    RAISE NOTICE '0141: realtime.messages absent — the pipeline topic policy is not made (expected in db-only CI stack)';
    RETURN;
  END IF;
  EXECUTE 'DROP POLICY IF EXISTS rabbit_pipeline_topic_read ON realtime.messages';
  EXECUTE $pol$
    CREATE POLICY rabbit_pipeline_topic_read ON realtime.messages
      FOR SELECT TO authenticated
      USING (
        realtime.messages.extension = 'broadcast'
        AND realtime.topic() LIKE 'rabbit:pipeline:%'
        AND public.fn_try_uuid(split_part(realtime.topic(), ':', 3)) = public.current_workspace_id()
        AND public.can_open_pipeline()
      )
  $pol$;
END $$;

-- §8 Post-conditions -------------------------------------------------------------------------
DO $$
DECLARE
  v_t   text;
  v_n   int;
BEGIN
  FOREACH v_t IN ARRAY ARRAY['clients', 'client_links'] LOOP
    IF NOT (SELECT relrowsecurity AND relforcerowsecurity FROM pg_class WHERE oid = ('public.' || v_t)::regclass) THEN
      RAISE EXCEPTION '0141 post-condition failed: row security is not forced on %', v_t;
    END IF;
    IF has_table_privilege('anon', 'public.' || v_t, 'SELECT') OR has_table_privilege('anon', 'public.' || v_t, 'INSERT') THEN
      RAISE EXCEPTION '0141 post-condition failed: anon holds a privilege on %', v_t;
    END IF;
  END LOOP;
  IF (SELECT string_agg(policyname, ',' ORDER BY policyname) FROM pg_policies
       WHERE schemaname = 'public' AND tablename = 'clients') IS DISTINCT FROM 'clients_insert,clients_select,clients_update' THEN
    RAISE EXCEPTION '0141 post-condition failed: clients policies are not exactly select, insert, update';
  END IF;
  IF (SELECT string_agg(policyname, ',' ORDER BY policyname) FROM pg_policies
       WHERE schemaname = 'public' AND tablename = 'client_links')
       IS DISTINCT FROM 'client_links_delete,client_links_insert,client_links_select,client_links_update' THEN
    RAISE EXCEPTION '0141 post-condition failed: client_links policies are not exactly the four';
  END IF;
  IF EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'public' AND tablename IN ('clients', 'client_links')
              AND permissive <> 'PERMISSIVE') THEN
    RAISE EXCEPTION '0141 post-condition failed: a restrictive policy on clients or client_links';
  END IF;
  -- authenticated writes only the listed columns; never the stamps, the company or the trash marks.
  IF has_column_privilege('authenticated', 'public.clients', 'created_by', 'INSERT')
     OR has_column_privilege('authenticated', 'public.clients', 'workspace_id', 'INSERT')
     OR has_column_privilege('authenticated', 'public.clients', 'deleted_at', 'UPDATE')
     OR has_column_privilege('authenticated', 'public.clients', 'created_by', 'UPDATE')
     OR has_table_privilege('authenticated', 'public.clients', 'DELETE')
     OR NOT has_column_privilege('authenticated', 'public.clients', 'name', 'UPDATE')
     OR has_column_privilege('authenticated', 'public.client_links', 'client_id', 'UPDATE')
     OR has_column_privilege('authenticated', 'public.client_links', 'workspace_id', 'INSERT') THEN
    RAISE EXCEPTION '0141 post-condition failed: the column grants on clients or client_links';
  END IF;
  -- The guard, the sync and the history are attached.
  SELECT count(*) INTO v_n FROM pg_trigger WHERE NOT tgisinternal AND tgenabled = 'O' AND tgname IN
    ('trg_projects_sales_fields_guard', 'trg_clients_name_sync', 'trg_clients_edit_history', 'trg_client_links_edit_history',
     'trg_clients_audit', 'trg_client_links_audit', 'trg_clients_broadcast', 'trg_client_links_broadcast');
  IF v_n <> 8 THEN
    RAISE EXCEPTION '0141 post-condition failed: % of the eight triggers', v_n;
  END IF;
  SELECT count(*) INTO v_n FROM pg_trigger WHERE NOT tgisinternal AND tgfoid = 'public.fn_edit_history_capture()'::regprocedure;
  IF v_n <> 22 THEN
    RAISE EXCEPTION '0141 post-condition failed: fn_edit_history_capture is on % tables, not 22', v_n;
  END IF;
  -- The definers pin search_path; no client role runs the trigger functions or the purge.
  FOREACH v_t IN ARRAY ARRAY['client_managed_by_me(uuid)', 'can_access_client(uuid)', 'can_access_client_notes(uuid,text)',
      'fn_projects_sales_fields_guard()', 'fn_clients_name_sync()', 'client_trash(uuid)', 'client_restore(uuid)',
      'client_trash_list()', 'purge_trashed_clients(interval)', 'clients_from_project_names()', 'fn_sales_thin_broadcast()'] LOOP
    IF NOT (SELECT prosecdef AND 'search_path=public' = ANY (proconfig) FROM pg_proc WHERE oid = to_regprocedure('public.' || v_t))
       OR has_function_privilege('anon', to_regprocedure('public.' || v_t), 'EXECUTE') THEN
      RAISE EXCEPTION '0141 post-condition failed: % is not a definer with search_path, or anon may run it', v_t;
    END IF;
  END LOOP;
  IF has_function_privilege('authenticated', 'public.fn_projects_sales_fields_guard()', 'EXECUTE')
     OR has_function_privilege('authenticated', 'public.fn_clients_name_sync()', 'EXECUTE')
     OR has_function_privilege('authenticated', 'public.fn_sales_thin_broadcast()', 'EXECUTE')
     OR has_function_privilege('authenticated', 'public.purge_trashed_clients(interval)', 'EXECUTE') THEN
    RAISE EXCEPTION '0141 post-condition failed: a client role may run a trigger function or the purge';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = 'public.projects'::regclass AND conname = 'projects_sales_stage_chk')
     OR NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = 'public.projects'::regclass AND conname = 'projects_personal_no_sales_chk')
     OR NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = 'public.projects'::regclass AND conname = 'projects_client_fk'
                     AND confdeltype = 'n') THEN
    RAISE EXCEPTION '0141 post-condition failed: the project checks or the client foreign key';
  END IF;
END $$;
