-- =============================================================================
-- 0148_build1_review_fixes.sql — the assistant, clients and Pipeline: review round 1's fixes to 0141, 0143, 0144, 0145
-- and 0146, every restated function restated whole.
--
-- ON NO DATABASE UNTIL THE OWNER'S WORD (the controller's ruling of 2026-12-09, 12:09 UTC): it touches projects (one
-- new trigger) and changes guards on tables that are on wilson-dev. CI proves it on its own clean database at every
-- push. The apply command, when she says so, is the house method's (PRODUCTION_RUNBOOK (b)).
--
-- WHAT THIS CHANGES
-- -----------------
--   §1  personal_note_read_as_admin (0145) returns the page as bytea, its UTF-8 bytes (supabase-js hands the client a
--       '\x...' hex string to decode). A request that casts the text result, or a path into a jsonb one (PostgREST's
--       ?select=body::int, ?select=body->>0::int), made Postgres refuse the cast with the whole page in its message,
--       and the refusal rolled the log line back: the admin had the text and the company log had nothing. Postgres
--       refuses every such cast or path on bytea while it reads the query, before the function runs. Same arguments,
--       checks, log line and grants. The door in two committed steps (a ticket, then the read) is a follow-up.
--   §2  project_notes gains 0110's fn_personal_space_write_guard, BEFORE INSERT OR UPDATE: in a personal space only its
--       owner (or the server) writes a Notes page or the AI memory, as on its money tables. An admin is refused.
--   §3  fn_slack_channel_links_guard (0146) becomes SECURITY INVOKER and guards INSERT and UPDATE: it judges only a
--       project the caller can see, so it no longer tells a person who cannot see a project that it is private, and it
--       holds for the server's update too. trg_projects_slack_links_private, AFTER UPDATE OF is_private,
--       personal_owner_id on projects: a project that becomes private or a personal space loses its Slack channel links
--       (history keeps them).
--   §4  fn_projects_sales_fields_guard (0141): a linked project's client_name is its client's name after every write,
--       also when the stage changes in the same save.
--   §5  fn_projects_stage_deal_row (0143): every change of stage (not only the first) makes the deal row a project with
--       a stage lacks, so a staged project whose deal was removed comes back to the Pipeline at its next change of
--       stage. On purpose: that deal returns EMPTY (a project with a stage is in the Pipeline, and the Pipeline is the
--       deal rows); its figures come back only through Undo (history, 90 days). A save that repeats the stage does not
--       bring it back, so a member seat's whole-row save never makes a money row (only the money audience changes a
--       stage).
--   §6  fn_next_steps_items_ok (0146): an item must carry its text (an empty object no longer passes); the whole list
--       at most 64 KB.
--   §7  assistant_pending: an expiry at most a day after the row is made (NOT VALID: a row already there stays).
--
-- One transaction under a 4 s lock_timeout, re-runnable, no enum, no new table. Short SHARE ROW EXCLUSIVE locks on
-- projects, project_notes and slack_channel_links (a trigger each) and a short ACCESS EXCLUSIVE lock on
-- assistant_pending (its CHECK, NOT VALID: no scan). §6 refuses if a next-steps row there already breaks the tighter
-- rule. Each restated function's comment still begins with its first file's number, so a replay of that file passes
-- its own pre-flight (then re-run this file: handbook 4.9). Each restated
-- body is pinned by md5 before (the earlier file's or this file's) and after. Suite 150_build1_review_fixes.sql.
-- =============================================================================

SET LOCAL lock_timeout = '4s';

-- §0 Pre-flight -----------------------------------------------------------------
DO $$
DECLARE
  r record;
BEGIN
  IF NOT (SELECT rolbypassrls FROM pg_roles WHERE rolname = current_user) THEN
    RAISE EXCEPTION '0148 refused: % does not bypass row security', current_user;
  END IF;
  IF to_regprocedure('public.fn_personal_space_write_guard()') IS NULL OR to_regclass('public.project_notes') IS NULL
     OR to_regclass('public.slack_channel_links') IS NULL OR to_regclass('public.assistant_pending') IS NULL THEN
    RAISE EXCEPTION '0148 refused: 0110, 0144 and 0146 must be applied first';
  END IF;
  FOR r IN SELECT * FROM (VALUES
      ('public.fn_projects_sales_fields_guard()', 'ba40f042dadcc3bcdcc82e3d4c4ea76f', 'f8bc221351bf56b62d8ad2c8a7aebcc4'),
      ('public.fn_projects_stage_deal_row()', 'fed226fad4338a09acdf8aaf32d50ec2', '679bcad376c67a9023785b98cac834bf'),
      ('public.personal_note_read_as_admin(uuid,uuid)', 'b21682a6e10ceecf68cbd4e59fe0dd98', 'a307406b8d89d28e6e558a59a25a8c8b'),
      ('public.fn_slack_channel_links_guard()', 'ea555de0741d1e31250a3909fff69443', '90da9f979034397e8f5bf5d230e3d2a1'),
      ('public.fn_next_steps_items_ok(jsonb)', 'd969707894e4ed54daa3c3a0c6d2802a', 'dad189025241394e34821c3859bb2507')) v(fn, old_md5, new_md5) LOOP
    IF to_regprocedure(r.fn) IS NULL THEN
      RAISE EXCEPTION '0148 refused: % is missing', r.fn;
    END IF;
    IF md5(replace((SELECT prosrc FROM pg_proc WHERE oid = to_regprocedure(r.fn)), chr(13), '')) NOT IN (r.old_md5, r.new_md5) THEN
      RAISE EXCEPTION '0148 refused: % is neither its earlier file''s body nor this file''s', r.fn;
    END IF;
  END LOOP;
  IF to_regprocedure('public.fn_projects_slack_links_private()') IS NOT NULL
     AND COALESCE(obj_description(to_regprocedure('public.fn_projects_slack_links_private()'), 'pg_proc'), '') NOT LIKE '0148:%' THEN
    RAISE EXCEPTION '0148 refused: public.fn_projects_slack_links_private exists and this file did not make it';
  END IF;
END $$;

-- §1 The admin's door returns jsonb ------------------------------------------------------
DROP FUNCTION IF EXISTS public.personal_note_read_as_admin(uuid, uuid);
CREATE FUNCTION public.personal_note_read_as_admin(p_project uuid, p_user uuid)
RETURNS TABLE (body bytea, revision bigint, updated_at timestamptz)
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
  -- 0148: bytea, on which Postgres refuses any cast or path a request could add before this body runs.
  RETURN QUERY SELECT convert_to(n.body, 'UTF8'), n.revision, n.updated_at FROM public.project_personal_notes n
                WHERE n.project_id = p_project AND n.user_id = p_user AND n.workspace_id = v_ws;
END;
$$;
REVOKE EXECUTE ON FUNCTION public.personal_note_read_as_admin(uuid, uuid) FROM PUBLIC, anon, service_role;
GRANT  EXECUTE ON FUNCTION public.personal_note_read_as_admin(uuid, uuid) TO authenticated;
COMMENT ON FUNCTION public.personal_note_read_as_admin(uuid, uuid) IS
  '0145: for a live admin of the project''s company, someone else''s notes page on a live project, '
  'in the app only: refused for one''s own page, for the server''s role, and while the assistant''s mark is set. Writes '
  'app_events WIL-4120 (who, whose page, which project; ids only) BEFORE the read, with no handler: no line, no page. '
  'Restated by 0148: the page comes back as bytea (its UTF-8 bytes), on which no cast or path of a request can fail '
  'with its text. DEFINER.';

-- §2 A personal space's Notes pages are its owner's to write --------------------------------------
CREATE OR REPLACE TRIGGER trg_project_notes_personal_write BEFORE INSERT OR UPDATE ON public.project_notes
  FOR EACH ROW EXECUTE FUNCTION public.fn_personal_space_write_guard();

-- §3 Slack channel links and privacy --------------------------------------------------------
CREATE OR REPLACE FUNCTION public.fn_slack_channel_links_guard()
RETURNS trigger
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = public
AS $$
BEGIN
  -- INVOKER (0148): a project the caller cannot see is left to the policies, which refuse it without saying why.
  IF NEW.project_id IS NOT NULL AND EXISTS (SELECT 1 FROM public.projects p WHERE p.id = NEW.project_id
                                              AND (p.is_private OR p.personal_owner_id IS NOT NULL)) THEN
    RAISE EXCEPTION 'A private project or a personal space cannot have a Slack channel.' USING ERRCODE = '42501';
  END IF;
  RETURN NEW;
END;
$$;
REVOKE EXECUTE ON FUNCTION public.fn_slack_channel_links_guard() FROM PUBLIC, anon, authenticated;
COMMENT ON FUNCTION public.fn_slack_channel_links_guard() IS
  '0146: BEFORE INSERT OR UPDATE on slack_channel_links: never a private project or a personal space (part 3''s '
  'decision 6). Restated by 0148: SECURITY INVOKER, it judges a project the caller can see; the policies refuse the rest.';
CREATE OR REPLACE TRIGGER trg_slack_channel_links_guard BEFORE INSERT OR UPDATE ON public.slack_channel_links
  FOR EACH ROW EXECUTE FUNCTION public.fn_slack_channel_links_guard();

CREATE OR REPLACE FUNCTION public.fn_projects_slack_links_private()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF (COALESCE(NEW.is_private, false) OR NEW.personal_owner_id IS NOT NULL)
     AND NOT (COALESCE(OLD.is_private, false) OR OLD.personal_owner_id IS NOT NULL) THEN
    DELETE FROM public.slack_channel_links WHERE project_id = NEW.id;
  END IF;
  RETURN NULL;
END;
$$;
REVOKE EXECUTE ON FUNCTION public.fn_projects_slack_links_private() FROM PUBLIC, anon, authenticated;
COMMENT ON FUNCTION public.fn_projects_slack_links_private() IS
  '0148: AFTER UPDATE OF is_private, personal_owner_id on projects: a project that becomes private or a personal space '
  'loses its Slack channel links (history keeps them, by the person who made the change). DEFINER.';
-- CREATE OR REPLACE TRIGGER takes no ACCESS EXCLUSIVE lock on projects.
CREATE OR REPLACE TRIGGER trg_projects_slack_links_private AFTER UPDATE OF is_private, personal_owner_id ON public.projects
  FOR EACH ROW EXECUTE FUNCTION public.fn_projects_slack_links_private();

-- §4 A linked project's client name ------------------------------------------------------------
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
  ELSIF NEW.client_id IS NOT NULL AND NEW.client_name IS DISTINCT FROM OLD.client_name THEN
    -- 0148: the stage changed in the same save; the client did not: its name stays the client's.
    SELECT c.name INTO v_name FROM public.clients c WHERE c.id = NEW.client_id;
    NEW.client_name := COALESCE(v_name, OLD.client_name);
  END IF;
  RETURN NEW;
END;
$$;
COMMENT ON FUNCTION public.fn_projects_sales_fields_guard() IS
  '0141 (restated by 0148): BEFORE INSERT OR UPDATE on projects: client_id and sales_stage change only for the '
  'project''s money audience (client callers; the server and the migrations are not bound), to a live client of the '
  'same company the person can see; while a client is linked, client_name is its name after every write (0148: also '
  'when the stage changes in the same save).';

-- §5 A stage always has its deal row ----------------------------------------------------------
CREATE OR REPLACE FUNCTION public.fn_projects_stage_deal_row()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  -- 0148: every change of stage, not only the first: a staged project whose deal was removed gets its row back.
  IF NEW.sales_stage IS NOT NULL AND NEW.personal_owner_id IS NULL
     AND (TG_OP = 'INSERT' OR NEW.sales_stage IS DISTINCT FROM OLD.sales_stage) THEN
    INSERT INTO public.project_deals (project_id, workspace_id) VALUES (NEW.id, NEW.workspace_id)
    ON CONFLICT (project_id) DO NOTHING;
  END IF;
  RETURN NULL;
END;
$$;
COMMENT ON FUNCTION public.fn_projects_stage_deal_row() IS
  '0143 (restated by 0148): AFTER INSERT OR UPDATE OF sales_stage on projects: a project with a stage (not a personal '
  'space) gets its deal row, made empty if it has none, at every change of its stage.';

-- §6 Next steps carry their text -------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.fn_next_steps_items_ok(p_items jsonb)
RETURNS boolean
LANGUAGE sql
IMMUTABLE
SET search_path = public
AS $$
  SELECT CASE WHEN jsonb_typeof(p_items) IS DISTINCT FROM 'array' THEN false
              ELSE jsonb_array_length(p_items) <= 20 AND octet_length(p_items::text) <= 65536
                   AND NOT EXISTS (SELECT 1 FROM jsonb_array_elements(p_items) e
                                    WHERE jsonb_typeof(e) <> 'object'
                                       OR COALESCE(jsonb_typeof(e -> 'text'), '') <> 'string'
                                       OR char_length(e ->> 'text') NOT BETWEEN 1 AND 500) END;
$$;
COMMENT ON FUNCTION public.fn_next_steps_items_ok(jsonb) IS
  '0146 (restated by 0148): project_next_steps.items is an array of at most 20 objects, each with a text of 1 to 500 '
  'characters, at most 64 KB in all.';
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM public.project_next_steps WHERE NOT public.fn_next_steps_items_ok(items)) THEN
    RAISE EXCEPTION '0148 refused: % next-steps row(s) already break the tighter rule (an item with no text, or over 64 KB)',
      (SELECT count(*) FROM public.project_next_steps WHERE NOT public.fn_next_steps_items_ok(items));
  END IF;
END $$;

-- §7 A request waits a day at most -------------------------------------------------------------
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = 'public.assistant_pending'::regclass
                  AND conname = 'assistant_pending_expiry_chk') THEN
    ALTER TABLE public.assistant_pending ADD CONSTRAINT assistant_pending_expiry_chk
      CHECK (expires_at <= created_at + interval '1 day') NOT VALID;
  END IF;
END $$;

-- §8 Post-conditions -------------------------------------------------------------------------
DO $$
DECLARE
  r record;
BEGIN
  FOR r IN SELECT * FROM (VALUES
      ('public.fn_projects_sales_fields_guard()', 'f8bc221351bf56b62d8ad2c8a7aebcc4'),
      ('public.fn_projects_stage_deal_row()', '679bcad376c67a9023785b98cac834bf'),
      ('public.personal_note_read_as_admin(uuid,uuid)', 'a307406b8d89d28e6e558a59a25a8c8b'),
      ('public.fn_slack_channel_links_guard()', '90da9f979034397e8f5bf5d230e3d2a1'),
      ('public.fn_next_steps_items_ok(jsonb)', 'dad189025241394e34821c3859bb2507')) v(fn, new_md5) LOOP
    IF md5(replace((SELECT prosrc FROM pg_proc WHERE oid = to_regprocedure(r.fn)), chr(13), '')) <> r.new_md5 THEN
      RAISE EXCEPTION '0148 post-condition failed: % is not this file''s body', r.fn;
    END IF;
  END LOOP;
  IF (SELECT prosecdef FROM pg_proc WHERE oid = 'public.fn_slack_channel_links_guard()'::regprocedure) THEN
    RAISE EXCEPTION '0148 post-condition failed: the Slack link guard is still a definer';
  END IF;
  IF (SELECT format_type(t, NULL) FROM pg_proc p, unnest(p.proallargtypes) WITH ORDINALITY a(t, i)
       WHERE p.oid = 'public.personal_note_read_as_admin(uuid,uuid)'::regprocedure AND p.proargnames[i] = 'body') <> 'bytea'
     OR has_function_privilege('service_role', 'public.personal_note_read_as_admin(uuid,uuid)', 'EXECUTE')
     OR NOT has_function_privilege('authenticated', 'public.personal_note_read_as_admin(uuid,uuid)', 'EXECUTE') THEN
    RAISE EXCEPTION '0148 post-condition failed: the admin''s door does not return bytea to authenticated alone';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_trigger WHERE tgrelid = 'public.project_notes'::regclass AND tgname = 'trg_project_notes_personal_write'
                  AND tgfoid = 'public.fn_personal_space_write_guard()'::regprocedure)
     OR NOT EXISTS (SELECT 1 FROM pg_trigger WHERE tgrelid = 'public.projects'::regclass AND tgname = 'trg_projects_slack_links_private'
                     AND tgfoid = 'public.fn_projects_slack_links_private()'::regprocedure)
     OR NOT EXISTS (SELECT 1 FROM pg_trigger WHERE tgrelid = 'public.slack_channel_links'::regclass AND tgname = 'trg_slack_channel_links_guard'
                     AND tgtype & 16 = 16) THEN
    RAISE EXCEPTION '0148 post-condition failed: a trigger is missing (notes personal write, slack links private, slack guard on update)';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = 'public.assistant_pending'::regclass
                  AND conname = 'assistant_pending_expiry_chk') THEN
    RAISE EXCEPTION '0148 post-condition failed: assistant_pending_expiry_chk is missing';
  END IF;
END $$;
