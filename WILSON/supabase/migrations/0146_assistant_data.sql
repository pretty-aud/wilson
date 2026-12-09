-- =============================================================================
-- 0146_assistant_data.sql — the assistant, clients and Pipeline, step G: the data the assistant reads and writes.
-- (Her answers of 2026-12-09: Q17 quiet days 1 to 90; Q22f a channel is linked to a project by admins and its own
--  manager, to a client by admins; Q22g next steps follow their project's money rule, the brief is the admins';
--  Q23 reminders are for yourself, by direct message. Amendments A.2, A.7, D; section I: the settings table with its
--  on/off switches is build 1's.)
--
-- WHAT THIS CHANGES
-- -----------------
--   §1  workspace_assistant_settings: one row per company: the on/off and data-class switches (all off), the brief and
--       memory schedules, quiet_days 1 to 90. Read by every active member; changed by a live admin who has passed
--       two-factor when enrolled. Each change writes one line to the company log naming the fields that moved, never a
--       value (WIL-4121). assistant_on_by / assistant_on_at are stamped by the database.
--   §2  workspace_assistant_state: the last brief and the memory runs' marks, per company. Live admins read it; only the
--       server writes it.
--   §3  project_next_steps: next steps, one row per project. The project's money audience reads them; only the server
--       writes them.
--   §4  reminders: a person's own, by direct message; no channel. The owner alone; the server claims and marks them
--       sent.
--   §5  slack_channel_links: a Slack channel belongs to one project (its money audience links it) or one client
--       (admins). Not a private project, not a personal space. Recorded in history.
--   §6  assistant_pending: a person's requests waiting for a yes. The owner alone; expired ones purged nightly (04:44).
--   §7  user_settings.timezone, an IANA name or nothing.
--
-- One transaction, re-runnable, no enum. Suite 148_workspace_assistant_settings.sql covers all six tables (the other
-- five COVERED_BY it); RLS_TABLES gains workspace_assistant_settings. The code WIL-4121 joins src/cloud/errorCodes.js.
-- =============================================================================

SET LOCAL lock_timeout = '4s';

-- §0 Pre-flight -----------------------------------------------------------------
DO $$
DECLARE
  v_def  text;
  v_name text;
BEGIN
  IF NOT (SELECT rolbypassrls FROM pg_roles WHERE rolname = current_user) THEN
    RAISE EXCEPTION '0146 refused: % does not bypass row security', current_user;
  END IF;
  IF to_regprocedure('public.can_access_client(uuid)') IS NULL OR to_regprocedure('public.fn_sales_thin_broadcast()') IS NULL
     OR to_regprocedure('public.two_factor_satisfied()') IS NULL THEN
    RAISE EXCEPTION '0146 refused: 0105 and 0141 must be applied first';
  END IF;
  SELECT pg_get_constraintdef(oid) INTO v_def FROM pg_constraint
   WHERE conrelid = 'public.edit_history'::regclass AND conname = 'edit_history_entity_type_check';
  IF position('''slack_channel_links''::text' IN v_def) = 0 THEN
    RAISE EXCEPTION '0146 refused: the history kinds check does not admit slack_channel_links';
  END IF;
  FOREACH v_name IN ARRAY ARRAY['workspace_assistant_settings', 'workspace_assistant_state', 'project_next_steps',
                                 'reminders', 'slack_channel_links', 'assistant_pending'] LOOP
    IF to_regclass('public.' || v_name) IS NOT NULL
       AND COALESCE(obj_description(to_regclass('public.' || v_name), 'pg_class'), '') NOT LIKE '0146:%' THEN
      RAISE EXCEPTION '0146 refused: a table public.% exists that this file did not make', v_name;
    END IF;
  END LOOP;
  IF EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'user_settings'
              AND column_name = 'timezone')
     AND NOT EXISTS (SELECT 1 FROM pg_trigger WHERE tgrelid = 'public.user_settings'::regclass
                      AND tgname = 'trg_user_settings_timezone') THEN
    RAISE EXCEPTION '0146 refused: user_settings has a timezone this file did not make';
  END IF;
  IF to_regclass('cron.job') IS NOT NULL
     AND EXISTS (SELECT 1 FROM cron.job WHERE schedule = '44 4 * * *' AND jobname <> 'wilson-purge-assistant-pending') THEN
    RAISE EXCEPTION '0146 refused: 04:44 is taken in cron.job';
  END IF;
END $$;

-- §1 The settings and their switches ----------------------------------------------------
CREATE TABLE IF NOT EXISTS public.workspace_assistant_settings (
  workspace_id          uuid PRIMARY KEY DEFAULT public.current_workspace_id() REFERENCES public.workspaces(id) ON DELETE CASCADE,
  assistant_on          boolean NOT NULL DEFAULT false,
  assistant_on_by       uuid,
  assistant_on_at       timestamptz,
  allow_money           boolean NOT NULL DEFAULT false,
  allow_notes           boolean NOT NULL DEFAULT false,
  allow_client_records  boolean NOT NULL DEFAULT false,
  allow_files           boolean NOT NULL DEFAULT false,
  allow_slack_text      boolean NOT NULL DEFAULT false,
  brief_daily           boolean NOT NULL DEFAULT false,
  brief_weekly          boolean NOT NULL DEFAULT false,
  brief_hour            smallint NOT NULL DEFAULT 8,
  brief_weekday         smallint NOT NULL DEFAULT 1,
  brief_timezone        text,
  memory_projects       text NOT NULL DEFAULT 'off',
  memory_clients        text NOT NULL DEFAULT 'off',
  memory_read_channels  boolean NOT NULL DEFAULT false,
  quiet_days            integer NOT NULL DEFAULT 14,
  updated_at            timestamptz NOT NULL DEFAULT now(),
  updated_by            uuid,
  CONSTRAINT workspace_assistant_settings_hour_chk CHECK (brief_hour BETWEEN 0 AND 23),
  CONSTRAINT workspace_assistant_settings_weekday_chk CHECK (brief_weekday BETWEEN 0 AND 6),
  CONSTRAINT workspace_assistant_settings_memory_chk
    CHECK (memory_projects IN ('off', 'hourly', 'daily', 'every_other_day', 'weekly')
       AND memory_clients IN ('off', 'hourly', 'daily', 'every_other_day', 'weekly')),
  CONSTRAINT workspace_assistant_settings_quiet_chk CHECK (quiet_days BETWEEN 1 AND 90),
  CONSTRAINT workspace_assistant_settings_tz_chk CHECK (brief_timezone IS NULL OR char_length(brief_timezone) BETWEEN 1 AND 64)
);
COMMENT ON TABLE public.workspace_assistant_settings IS
  '0146: one row per company: the assistant''s switches (all off by default), its brief and memory schedules, and '
  'quiet_days (1 to 90, Q17). Read by every active member; changed by a live admin past two-factor when enrolled. Each '
  'change is logged (WIL-4121, the fields that moved). No row means every default.';

-- Who may write, in words; the stamps of the on/off switch; a brief time zone that exists; and the log line.
CREATE OR REPLACE FUNCTION public.fn_assistant_settings_stamp()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public
AS $$
BEGIN
  -- A person (a sign-in, or a client role): a live admin of the company, past two-factor when enrolled. The policies
  -- hold the same; these sentences let the settings screen say which (0105's pattern). A first save and the screen's
  -- INSERT after an UPDATE that changed nothing reach this trigger before the policy's check.
  IF auth.uid() IS NOT NULL OR COALESCE(current_setting('role', true), '') IN ('authenticated', 'anon') THEN
    IF NOT COALESCE(public.is_live_workspace_admin(NEW.workspace_id), false) THEN
      RAISE EXCEPTION 'Only an admin of this company can change the assistant''s settings.' USING ERRCODE = '42501';
    END IF;
    IF NOT public.two_factor_satisfied() THEN
      RAISE EXCEPTION 'Sign in with your authenticator code to change the assistant''s settings.' USING ERRCODE = '42501';
    END IF;
  END IF;
  IF TG_OP = 'INSERT' OR NEW.assistant_on IS DISTINCT FROM OLD.assistant_on THEN
    NEW.assistant_on_by := auth.uid();
    NEW.assistant_on_at := now();
  ELSE
    NEW.assistant_on_by := OLD.assistant_on_by;
    NEW.assistant_on_at := OLD.assistant_on_at;
  END IF;
  IF NEW.brief_timezone IS NOT NULL
     AND NOT EXISTS (SELECT 1 FROM pg_timezone_names WHERE name = NEW.brief_timezone) THEN
    RAISE EXCEPTION 'Unknown time zone: %', NEW.brief_timezone USING ERRCODE = '23514';
  END IF;
  NEW.updated_at := now();
  NEW.updated_by := auth.uid();
  RETURN NEW;
END;
$$;

-- The defaults as one object: a company with no row has these, so a first save moves only what differs from them.
-- §8 checks them against the columns' own defaults.
CREATE OR REPLACE FUNCTION public.fn_assistant_settings_defaults()
RETURNS jsonb
LANGUAGE sql
IMMUTABLE
SET search_path = public
AS $$
  SELECT '{"assistant_on": false, "allow_money": false, "allow_notes": false, "allow_client_records": false,
           "allow_files": false, "allow_slack_text": false, "brief_daily": false, "brief_weekly": false,
           "brief_hour": 8, "brief_weekday": 1, "brief_timezone": null, "memory_projects": "off",
           "memory_clients": "off", "memory_read_channels": false, "quiet_days": 14}'::jsonb;
$$;

CREATE OR REPLACE FUNCTION public.fn_assistant_settings_log()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_moved jsonb;
BEGIN
  SELECT COALESCE(jsonb_agg(n.key ORDER BY n.key), '[]'::jsonb) INTO v_moved
    FROM jsonb_each(to_jsonb(NEW)) n
    LEFT JOIN jsonb_each(CASE WHEN TG_OP = 'INSERT' THEN public.fn_assistant_settings_defaults() ELSE to_jsonb(OLD) END) o
           ON o.key = n.key
   WHERE n.key NOT IN ('updated_at', 'updated_by', 'assistant_on_by', 'assistant_on_at', 'workspace_id')
     AND n.value IS DISTINCT FROM o.value;
  IF jsonb_array_length(v_moved) > 0 THEN
    INSERT INTO public.app_events (workspace_id, actor_user_id, event_type, code, severity, message, context)
    VALUES (NEW.workspace_id, auth.uid(), 'admin',
            'WIL-4121',
            'info', 'An admin changed the assistant''s settings',
            jsonb_build_object('changed', v_moved, 'assistant_on', NEW.assistant_on));
  END IF;
  RETURN NULL;
END;
$$;
REVOKE EXECUTE ON FUNCTION public.fn_assistant_settings_stamp() FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public.fn_assistant_settings_log() FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public.fn_assistant_settings_defaults() FROM PUBLIC, anon, authenticated;
COMMENT ON FUNCTION public.fn_assistant_settings_stamp() IS
  '0146: BEFORE INSERT OR UPDATE on workspace_assistant_settings: a person must be a live admin of the company past '
  'two-factor when enrolled (42501, one sentence each, the settings screen reads which); who turned the assistant on '
  'or off and when; a brief time zone must exist (23514); updated_at / updated_by. The server and a migration are exempt.';
COMMENT ON FUNCTION public.fn_assistant_settings_log() IS
  '0146: AFTER INSERT OR UPDATE on workspace_assistant_settings: one company-log line (WIL-4121) naming the fields '
  'that moved (a first save: those that differ from the defaults), never a value but assistant_on''s. DEFINER (a '
  'client may not write an admin line).';
COMMENT ON FUNCTION public.fn_assistant_settings_defaults() IS
  '0146: the settings'' defaults as one object (a company with no row has these). Kept equal to the columns'' own '
  'defaults: 0146''s post-condition compares them.';

DROP TRIGGER IF EXISTS trg_workspace_assistant_settings_stamp ON public.workspace_assistant_settings;
CREATE TRIGGER trg_workspace_assistant_settings_stamp BEFORE INSERT OR UPDATE ON public.workspace_assistant_settings
  FOR EACH ROW EXECUTE FUNCTION public.fn_assistant_settings_stamp();
DROP TRIGGER IF EXISTS trg_workspace_assistant_settings_log ON public.workspace_assistant_settings;
CREATE TRIGGER trg_workspace_assistant_settings_log AFTER INSERT OR UPDATE ON public.workspace_assistant_settings
  FOR EACH ROW EXECUTE FUNCTION public.fn_assistant_settings_log();

ALTER TABLE public.workspace_assistant_settings ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.workspace_assistant_settings FORCE ROW LEVEL SECURITY;
REVOKE ALL ON public.workspace_assistant_settings FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.workspace_assistant_settings TO authenticated;
GRANT INSERT (assistant_on, allow_money, allow_notes, allow_client_records, allow_files, allow_slack_text, brief_daily,
              brief_weekly, brief_hour, brief_weekday, brief_timezone, memory_projects, memory_clients,
              memory_read_channels, quiet_days) ON public.workspace_assistant_settings TO authenticated;
GRANT UPDATE (assistant_on, allow_money, allow_notes, allow_client_records, allow_files, allow_slack_text, brief_daily,
              brief_weekly, brief_hour, brief_weekday, brief_timezone, memory_projects, memory_clients,
              memory_read_channels, quiet_days) ON public.workspace_assistant_settings TO authenticated;
GRANT ALL ON public.workspace_assistant_settings TO service_role;

DROP POLICY IF EXISTS workspace_assistant_settings_select ON public.workspace_assistant_settings;
CREATE POLICY workspace_assistant_settings_select ON public.workspace_assistant_settings FOR SELECT TO authenticated USING (
      workspace_id = public.current_workspace_id()
  AND (SELECT public.has_active_membership(public.current_workspace_id())));
DROP POLICY IF EXISTS workspace_assistant_settings_insert ON public.workspace_assistant_settings;
CREATE POLICY workspace_assistant_settings_insert ON public.workspace_assistant_settings FOR INSERT TO authenticated WITH CHECK (
      workspace_id = public.current_workspace_id()
  AND (SELECT public.has_active_membership(public.current_workspace_id()))
  AND (SELECT public.is_live_workspace_admin(public.current_workspace_id()))
  AND (SELECT public.two_factor_satisfied()));
DROP POLICY IF EXISTS workspace_assistant_settings_update ON public.workspace_assistant_settings;
CREATE POLICY workspace_assistant_settings_update ON public.workspace_assistant_settings FOR UPDATE TO authenticated
  USING (
      workspace_id = public.current_workspace_id()
  AND (SELECT public.has_active_membership(public.current_workspace_id()))
  AND (SELECT public.is_live_workspace_admin(public.current_workspace_id()))
  AND (SELECT public.two_factor_satisfied()))
  WITH CHECK (
      workspace_id = public.current_workspace_id()
  AND (SELECT public.has_active_membership(public.current_workspace_id()))
  AND (SELECT public.is_live_workspace_admin(public.current_workspace_id()))
  AND (SELECT public.two_factor_satisfied()));

-- §2 The assistant's state -------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.workspace_assistant_state (
  workspace_id          uuid PRIMARY KEY REFERENCES public.workspaces(id) ON DELETE CASCADE,
  last_brief_at         timestamptz,
  last_brief            jsonb,
  memory_runs           jsonb NOT NULL DEFAULT '{}'::jsonb,
  next_steps_run_at     timestamptz,
  next_steps_busy_since timestamptz,
  updated_at            timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT workspace_assistant_state_runs_chk
    CHECK (jsonb_typeof(memory_runs) = 'object' AND octet_length(memory_runs::text) <= 65536),
  CONSTRAINT workspace_assistant_state_brief_chk
    CHECK (last_brief IS NULL OR octet_length(last_brief::text) <= 262144)
);
ALTER TABLE public.workspace_assistant_state ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.workspace_assistant_state FORCE ROW LEVEL SECURITY;
REVOKE ALL ON public.workspace_assistant_state FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.workspace_assistant_state TO authenticated;
GRANT ALL ON public.workspace_assistant_state TO service_role;
DROP POLICY IF EXISTS workspace_assistant_state_select ON public.workspace_assistant_state;
CREATE POLICY workspace_assistant_state_select ON public.workspace_assistant_state FOR SELECT TO authenticated USING (
      workspace_id = public.current_workspace_id()
  AND (SELECT public.has_active_membership(public.current_workspace_id()))
  AND (SELECT public.is_live_workspace_admin(public.current_workspace_id())));
COMMENT ON TABLE public.workspace_assistant_state IS
  '0146: the assistant''s state per company: the last brief (it covers every deal, so live admins only read it, A.7), '
  'the memory runs'' marks, the next-steps run marks. Written by the server only.';

-- §3 Next steps, per project ----------------------------------------------------------------
-- Each item an object whose text is 1 to 500 characters; at most twenty.
CREATE OR REPLACE FUNCTION public.fn_next_steps_items_ok(p_items jsonb)
RETURNS boolean
LANGUAGE sql
IMMUTABLE
SET search_path = public
AS $$
  SELECT jsonb_typeof(p_items) = 'array' AND jsonb_array_length(p_items) <= 20
     AND NOT EXISTS (SELECT 1 FROM jsonb_array_elements(p_items) e
                      WHERE jsonb_typeof(e) <> 'object' OR jsonb_typeof(e -> 'text') <> 'string'
                         OR char_length(e ->> 'text') NOT BETWEEN 1 AND 500);
$$;

CREATE TABLE IF NOT EXISTS public.project_next_steps (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  project_id   uuid NOT NULL,
  workspace_id uuid NOT NULL REFERENCES public.workspaces(id) ON DELETE CASCADE,
  items        jsonb NOT NULL DEFAULT '[]'::jsonb,
  written_at   timestamptz,
  CONSTRAINT project_next_steps_project_key UNIQUE (project_id),
  CONSTRAINT project_next_steps_project_fk FOREIGN KEY (project_id, workspace_id)
    REFERENCES public.projects (id, workspace_id) ON DELETE CASCADE,
  CONSTRAINT project_next_steps_items_chk CHECK (public.fn_next_steps_items_ok(items))
);
DROP TRIGGER IF EXISTS trg_project_next_steps_populate_workspace ON public.project_next_steps;
CREATE TRIGGER trg_project_next_steps_populate_workspace BEFORE INSERT ON public.project_next_steps
  FOR EACH ROW EXECUTE FUNCTION public.fn_populate_workspace_from_project();
DROP TRIGGER IF EXISTS trg_project_next_steps_broadcast ON public.project_next_steps;
CREATE TRIGGER trg_project_next_steps_broadcast AFTER INSERT OR UPDATE OR DELETE ON public.project_next_steps
  FOR EACH ROW EXECUTE FUNCTION public.fn_sales_thin_broadcast();
ALTER TABLE public.project_next_steps ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.project_next_steps FORCE ROW LEVEL SECURITY;
REVOKE ALL ON public.project_next_steps FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.project_next_steps TO authenticated;
GRANT ALL ON public.project_next_steps TO service_role;
DROP POLICY IF EXISTS project_next_steps_select ON public.project_next_steps;
CREATE POLICY project_next_steps_select ON public.project_next_steps FOR SELECT TO authenticated USING (
      workspace_id = public.current_workspace_id()
  AND (SELECT public.has_active_membership(public.current_workspace_id()))
  AND public.can_access_project_deal(project_id)
  AND EXISTS (SELECT 1 FROM public.projects p WHERE p.id = project_next_steps.project_id));
COMMENT ON TABLE public.project_next_steps IS
  '0146: the assistant''s next steps for one project: items [{text}] (at most 20, 500 characters each) and when they '
  'were written. Read by the project''s money audience (Q22g); written by the server only.';

-- §4 Reminders ---------------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.reminders (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL DEFAULT public.current_workspace_id() REFERENCES public.workspaces(id) ON DELETE CASCADE,
  user_id      uuid NOT NULL DEFAULT auth.uid(),
  body         text NOT NULL,
  due_at       timestamptz NOT NULL,
  project_id   uuid,
  client_id    uuid,
  done_at      timestamptz,
  claimed_at   timestamptz,
  sent_at      timestamptz,
  created_at   timestamptz NOT NULL DEFAULT now(),
  created_by   uuid,
  updated_at   timestamptz NOT NULL DEFAULT now(),
  updated_by   uuid,
  CONSTRAINT reminders_member_fk FOREIGN KEY (workspace_id, user_id)
    REFERENCES public.workspace_members (workspace_id, user_id) ON DELETE CASCADE,
  CONSTRAINT reminders_project_fk FOREIGN KEY (project_id, workspace_id)
    REFERENCES public.projects (id, workspace_id) ON DELETE CASCADE,
  CONSTRAINT reminders_client_fk FOREIGN KEY (client_id, workspace_id)
    REFERENCES public.clients (id, workspace_id) ON DELETE CASCADE,
  CONSTRAINT reminders_body_chk CHECK (char_length(btrim(body)) BETWEEN 1 AND 500),
  CONSTRAINT reminders_one_subject_chk CHECK (project_id IS NULL OR client_id IS NULL)
);
CREATE INDEX IF NOT EXISTS reminders_due_idx ON public.reminders (due_at) WHERE done_at IS NULL AND sent_at IS NULL;
CREATE INDEX IF NOT EXISTS reminders_owner_idx ON public.reminders (workspace_id, user_id, due_at);
DROP TRIGGER IF EXISTS trg_reminders_audit ON public.reminders;
CREATE TRIGGER trg_reminders_audit BEFORE INSERT OR UPDATE ON public.reminders
  FOR EACH ROW EXECUTE FUNCTION public.fn_audit_touch();
ALTER TABLE public.reminders ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.reminders FORCE ROW LEVEL SECURITY;
REVOKE ALL ON public.reminders FROM PUBLIC, anon, authenticated;
GRANT SELECT, DELETE ON public.reminders TO authenticated;
GRANT INSERT (id, body, due_at, project_id, client_id, done_at) ON public.reminders TO authenticated;
GRANT UPDATE (body, due_at, project_id, client_id, done_at) ON public.reminders TO authenticated;
GRANT ALL ON public.reminders TO service_role;
DO $$
DECLARE
  cmd    text;
  v_gate text := 'user_id = auth.uid() '
                 'AND workspace_id = public.current_workspace_id() '
                 'AND (SELECT public.has_active_membership(public.current_workspace_id())) '
                 'AND (project_id IS NULL OR EXISTS (SELECT 1 FROM public.projects p WHERE p.id = reminders.project_id)) '
                 'AND (client_id IS NULL OR public.can_access_client(client_id))';
BEGIN
  FOREACH cmd IN ARRAY ARRAY['select', 'insert', 'update', 'delete'] LOOP
    EXECUTE format('DROP POLICY IF EXISTS %I ON public.reminders', 'reminders_' || cmd);
  END LOOP;
  EXECUTE format('CREATE POLICY reminders_select ON public.reminders FOR SELECT TO authenticated USING (%s)', v_gate);
  EXECUTE format('CREATE POLICY reminders_insert ON public.reminders FOR INSERT TO authenticated WITH CHECK (%s)', v_gate);
  EXECUTE format('CREATE POLICY reminders_update ON public.reminders FOR UPDATE TO authenticated USING (%s) WITH CHECK (%s)', v_gate, v_gate);
  EXECUTE format('CREATE POLICY reminders_delete ON public.reminders FOR DELETE TO authenticated USING (%s)', v_gate);
END $$;
COMMENT ON TABLE public.reminders IS
  '0146: a person''s own reminders (Q23: to you, by direct message; no channel). The owner alone, about a project they '
  'can open or a client they can see; claimed_at and sent_at are the server''s. Until Slack is connected for a person '
  'the app shows a due one (due_at passed, done_at empty).';

-- §5 Slack channel links ---------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.slack_channel_links (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id     uuid NOT NULL DEFAULT public.current_workspace_id() REFERENCES public.workspaces(id) ON DELETE CASCADE,
  slack_channel_id text NOT NULL,
  project_id       uuid,
  client_id        uuid,
  created_at       timestamptz NOT NULL DEFAULT now(),
  created_by       uuid,
  updated_at       timestamptz NOT NULL DEFAULT now(),
  updated_by       uuid,
  CONSTRAINT slack_channel_links_channel_key UNIQUE (workspace_id, slack_channel_id),
  CONSTRAINT slack_channel_links_channel_chk CHECK (slack_channel_id ~ '^[CG][A-Z0-9]{8,20}$'),
  CONSTRAINT slack_channel_links_one_chk CHECK ((project_id IS NULL) <> (client_id IS NULL)),
  CONSTRAINT slack_channel_links_project_fk FOREIGN KEY (project_id, workspace_id)
    REFERENCES public.projects (id, workspace_id) ON DELETE CASCADE,
  CONSTRAINT slack_channel_links_client_fk FOREIGN KEY (client_id, workspace_id)
    REFERENCES public.clients (id, workspace_id) ON DELETE CASCADE
);
CREATE OR REPLACE FUNCTION public.fn_slack_channel_links_guard()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF NEW.project_id IS NOT NULL AND EXISTS (SELECT 1 FROM public.projects p WHERE p.id = NEW.project_id
                                              AND (p.is_private OR p.personal_owner_id IS NOT NULL)) THEN
    RAISE EXCEPTION 'A private project or a personal space cannot have a Slack channel.' USING ERRCODE = '42501';
  END IF;
  RETURN NEW;
END;
$$;
REVOKE EXECUTE ON FUNCTION public.fn_slack_channel_links_guard() FROM PUBLIC, anon, authenticated;
COMMENT ON FUNCTION public.fn_slack_channel_links_guard() IS
  '0146: BEFORE INSERT on slack_channel_links: never a private project or a personal space (part 3''s decision 6).';
DROP TRIGGER IF EXISTS trg_slack_channel_links_guard ON public.slack_channel_links;
CREATE TRIGGER trg_slack_channel_links_guard BEFORE INSERT ON public.slack_channel_links
  FOR EACH ROW EXECUTE FUNCTION public.fn_slack_channel_links_guard();
DROP TRIGGER IF EXISTS trg_slack_channel_links_audit ON public.slack_channel_links;
CREATE TRIGGER trg_slack_channel_links_audit BEFORE INSERT OR UPDATE ON public.slack_channel_links
  FOR EACH ROW EXECUTE FUNCTION public.fn_audit_touch();
DROP TRIGGER IF EXISTS trg_slack_channel_links_edit_history ON public.slack_channel_links;
CREATE TRIGGER trg_slack_channel_links_edit_history AFTER INSERT OR UPDATE OR DELETE ON public.slack_channel_links
  FOR EACH ROW EXECUTE FUNCTION public.fn_edit_history_capture();
DROP TRIGGER IF EXISTS trg_slack_channel_links_broadcast ON public.slack_channel_links;
CREATE TRIGGER trg_slack_channel_links_broadcast AFTER INSERT OR UPDATE OR DELETE ON public.slack_channel_links
  FOR EACH ROW EXECUTE FUNCTION public.fn_sales_thin_broadcast();
ALTER TABLE public.slack_channel_links ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.slack_channel_links FORCE ROW LEVEL SECURITY;
REVOKE ALL ON public.slack_channel_links FROM PUBLIC, anon, authenticated;
GRANT SELECT, DELETE ON public.slack_channel_links TO authenticated;
GRANT INSERT (id, slack_channel_id, project_id, client_id) ON public.slack_channel_links TO authenticated;
GRANT ALL ON public.slack_channel_links TO service_role;
DO $$
DECLARE
  v_gate text := 'workspace_id = public.current_workspace_id() '
                 'AND (SELECT public.has_active_membership(public.current_workspace_id())) '
                 'AND (project_id IS NULL OR EXISTS (SELECT 1 FROM public.projects p WHERE p.id = slack_channel_links.project_id)) '
                 'AND CASE WHEN project_id IS NOT NULL THEN public.can_access_project_deal(project_id) '
                 'ELSE (SELECT public.is_live_workspace_admin(public.current_workspace_id())) END';
BEGIN
  EXECUTE 'DROP POLICY IF EXISTS slack_channel_links_select ON public.slack_channel_links';
  EXECUTE 'DROP POLICY IF EXISTS slack_channel_links_insert ON public.slack_channel_links';
  EXECUTE 'DROP POLICY IF EXISTS slack_channel_links_delete ON public.slack_channel_links';
  EXECUTE format('CREATE POLICY slack_channel_links_select ON public.slack_channel_links FOR SELECT TO authenticated USING (%s)', v_gate);
  EXECUTE format('CREATE POLICY slack_channel_links_insert ON public.slack_channel_links FOR INSERT TO authenticated WITH CHECK (%s)', v_gate);
  EXECUTE format('CREATE POLICY slack_channel_links_delete ON public.slack_channel_links FOR DELETE TO authenticated USING (%s)', v_gate);
END $$;
COMMENT ON TABLE public.slack_channel_links IS
  '0146: a Slack channel belongs to one project or one client of a company (UNIQUE per channel). A project''s link: its '
  'money audience reads, makes and removes it (Q22f); a client''s: live admins. Never a private project or a personal '
  'space. No update: remove and make again. Recorded in history (a project''s link as money).';

-- §6 Requests waiting for a yes -----------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.assistant_pending (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id     uuid NOT NULL DEFAULT public.current_workspace_id() REFERENCES public.workspaces(id) ON DELETE CASCADE,
  user_id          uuid NOT NULL DEFAULT auth.uid(),
  conversation_key text NOT NULL,
  turn_id          uuid,
  kind             text NOT NULL,
  target           jsonb NOT NULL DEFAULT '{}'::jsonb,
  count            integer NOT NULL DEFAULT 1,
  expires_at       timestamptz NOT NULL,
  created_at       timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT assistant_pending_member_fk FOREIGN KEY (workspace_id, user_id)
    REFERENCES public.workspace_members (workspace_id, user_id) ON DELETE CASCADE,
  CONSTRAINT assistant_pending_key_chk CHECK (char_length(conversation_key) BETWEEN 1 AND 200),
  CONSTRAINT assistant_pending_kind_chk CHECK (kind IN ('delete', 'plan')),
  CONSTRAINT assistant_pending_target_chk CHECK (jsonb_typeof(target) = 'object' AND octet_length(target::text) <= 32768),
  CONSTRAINT assistant_pending_count_chk CHECK (count >= 1)
);
CREATE INDEX IF NOT EXISTS assistant_pending_owner_idx ON public.assistant_pending (workspace_id, user_id, conversation_key);
CREATE INDEX IF NOT EXISTS assistant_pending_expiry_idx ON public.assistant_pending (expires_at);
ALTER TABLE public.assistant_pending ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.assistant_pending FORCE ROW LEVEL SECURITY;
REVOKE ALL ON public.assistant_pending FROM PUBLIC, anon, authenticated;
GRANT SELECT, DELETE ON public.assistant_pending TO authenticated;
GRANT INSERT (id, conversation_key, turn_id, kind, target, count, expires_at) ON public.assistant_pending TO authenticated;
GRANT ALL ON public.assistant_pending TO service_role;
DO $$
DECLARE
  v_gate text := 'user_id = auth.uid() '
                 'AND workspace_id = public.current_workspace_id() '
                 'AND (SELECT public.has_active_membership(public.current_workspace_id()))';
BEGIN
  EXECUTE 'DROP POLICY IF EXISTS assistant_pending_select ON public.assistant_pending';
  EXECUTE 'DROP POLICY IF EXISTS assistant_pending_insert ON public.assistant_pending';
  EXECUTE 'DROP POLICY IF EXISTS assistant_pending_delete ON public.assistant_pending';
  EXECUTE format('CREATE POLICY assistant_pending_select ON public.assistant_pending FOR SELECT TO authenticated USING (%s)', v_gate);
  EXECUTE format('CREATE POLICY assistant_pending_insert ON public.assistant_pending FOR INSERT TO authenticated WITH CHECK (%s)', v_gate);
  EXECUTE format('CREATE POLICY assistant_pending_delete ON public.assistant_pending FOR DELETE TO authenticated USING (%s)', v_gate);
END $$;
COMMENT ON TABLE public.assistant_pending IS
  '0146: a person''s assistant requests waiting for a yes (a delete, or a plan for a change of more than ten things): '
  'the owner alone; removed when answered, and nightly once expired (04:44).';

CREATE OR REPLACE FUNCTION public.purge_expired_assistant_pending()
RETURNS bigint
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_n bigint;
BEGIN
  DELETE FROM public.assistant_pending WHERE expires_at < now();
  GET DIAGNOSTICS v_n = ROW_COUNT;
  RETURN v_n;
END;
$$;
REVOKE EXECUTE ON FUNCTION public.purge_expired_assistant_pending() FROM PUBLIC, anon, authenticated;
GRANT  EXECUTE ON FUNCTION public.purge_expired_assistant_pending() TO service_role;
COMMENT ON FUNCTION public.purge_expired_assistant_pending() IS
  '0146: removes assistant_pending rows past their expiry. The server only; nightly at 04:44 (wilson-purge-assistant-pending).';
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_extension WHERE extname = 'pg_cron') THEN
    PERFORM cron.schedule('wilson-purge-assistant-pending', '44 4 * * *', $cron$SELECT public.purge_expired_assistant_pending();$cron$);
  ELSE
    RAISE NOTICE '0146: pg_cron is not here; wilson-purge-assistant-pending is not scheduled';
  END IF;
EXCEPTION WHEN OTHERS THEN
  RAISE WARNING '0146: could not schedule wilson-purge-assistant-pending: %', SQLERRM;
END $$;

-- §7 A person's time zone --------------------------------------------------------------------
ALTER TABLE public.user_settings ADD COLUMN IF NOT EXISTS timezone text;
CREATE OR REPLACE FUNCTION public.fn_user_settings_timezone()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public
AS $$
BEGIN
  IF NEW.timezone IS NOT NULL
     AND (char_length(NEW.timezone) > 64 OR NOT EXISTS (SELECT 1 FROM pg_timezone_names WHERE name = NEW.timezone)) THEN
    RAISE EXCEPTION 'Unknown time zone: %', left(NEW.timezone, 64) USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$$;
REVOKE EXECUTE ON FUNCTION public.fn_user_settings_timezone() FROM PUBLIC, anon, authenticated;
-- CREATE OR REPLACE TRIGGER takes no ACCESS EXCLUSIVE lock on user_settings.
CREATE OR REPLACE TRIGGER trg_user_settings_timezone BEFORE INSERT OR UPDATE OF timezone ON public.user_settings
  FOR EACH ROW EXECUTE FUNCTION public.fn_user_settings_timezone();
COMMENT ON COLUMN public.user_settings.timezone IS
  '0146: the person''s IANA time zone (''Europe/London''), or NULL: the app falls back on the browser''s, the server on '
  'the company''s brief_timezone. An unknown name is refused (23514).';
COMMENT ON FUNCTION public.fn_user_settings_timezone() IS
  '0146: BEFORE INSERT OR UPDATE OF timezone on user_settings: the name must be one pg_timezone_names knows.';

-- §8 Post-conditions -------------------------------------------------------------------------
DO $$
DECLARE
  t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['workspace_assistant_settings', 'workspace_assistant_state', 'project_next_steps',
                            'reminders', 'slack_channel_links', 'assistant_pending'] LOOP
    IF NOT (SELECT relrowsecurity AND relforcerowsecurity FROM pg_class WHERE oid = ('public.' || t)::regclass) THEN
      RAISE EXCEPTION '0146 post-condition failed: row security is not forced on %', t;
    END IF;
    IF has_table_privilege('anon', 'public.' || t, 'SELECT') THEN
      RAISE EXCEPTION '0146 post-condition failed: anon may read %', t;
    END IF;
    IF EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'public' AND tablename = t
                AND (permissive <> 'PERMISSIVE' OR (cmd = 'UPDATE' AND qual IS DISTINCT FROM with_check))) THEN
      RAISE EXCEPTION '0146 post-condition failed: a policy on % is restrictive or its update sides differ', t;
    END IF;
  END LOOP;
  -- The server writes the state and the next steps; no client does.
  IF has_table_privilege('authenticated', 'public.workspace_assistant_state', 'INSERT')
     OR has_table_privilege('authenticated', 'public.workspace_assistant_state', 'UPDATE')
     OR has_table_privilege('authenticated', 'public.project_next_steps', 'INSERT')
     OR has_table_privilege('authenticated', 'public.project_next_steps', 'UPDATE')
     OR has_column_privilege('authenticated', 'public.reminders', 'claimed_at', 'UPDATE')
     OR has_column_privilege('authenticated', 'public.reminders', 'sent_at', 'UPDATE')
     OR has_column_privilege('authenticated', 'public.reminders', 'user_id', 'INSERT')
     OR has_column_privilege('authenticated', 'public.workspace_assistant_settings', 'assistant_on_by', 'UPDATE')
     OR has_column_privilege('authenticated', 'public.workspace_assistant_settings', 'workspace_id', 'INSERT')
     OR has_table_privilege('authenticated', 'public.slack_channel_links', 'UPDATE') THEN
    RAISE EXCEPTION '0146 post-condition failed: a client role may write what only the server or the database writes';
  END IF;
  IF (SELECT count(*) FROM pg_policies WHERE schemaname = 'public' AND tablename IN
       ('workspace_assistant_settings', 'workspace_assistant_state', 'project_next_steps', 'reminders',
        'slack_channel_links', 'assistant_pending')) <> 15 THEN
    RAISE EXCEPTION '0146 post-condition failed: not the fifteen policies';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_trigger WHERE tgrelid = 'public.slack_channel_links'::regclass
                  AND tgfoid = 'public.fn_edit_history_capture()'::regprocedure) THEN
    RAISE EXCEPTION '0146 post-condition failed: slack_channel_links is not recorded in history';
  END IF;
END $$;

-- The settings' defaults object equals the columns' defaults, key for key, and names every column a person sets.
DO $$
DECLARE
  r     record;
  v_val jsonb;
  v_n   int := 0;
BEGIN
  FOR r IN SELECT a.attname::text AS col, pg_get_expr(d.adbin, d.adrelid) AS def
             FROM pg_attribute a
             LEFT JOIN pg_attrdef d ON d.adrelid = a.attrelid AND d.adnum = a.attnum
            WHERE a.attrelid = 'public.workspace_assistant_settings'::regclass AND a.attnum > 0 AND NOT a.attisdropped
              AND a.attname NOT IN ('workspace_id', 'assistant_on_by', 'assistant_on_at', 'updated_at', 'updated_by') LOOP
    EXECUTE format('SELECT to_jsonb(%s)', COALESCE(r.def, 'NULL::text')) INTO v_val;
    IF NOT (public.fn_assistant_settings_defaults() ? r.col)
       OR COALESCE(v_val, 'null'::jsonb) IS DISTINCT FROM public.fn_assistant_settings_defaults() -> r.col THEN
      RAISE EXCEPTION '0146 post-condition failed: the defaults object disagrees with the column % (%)', r.col, r.def;
    END IF;
    v_n := v_n + 1;
  END LOOP;
  IF v_n <> (SELECT count(*) FROM jsonb_object_keys(public.fn_assistant_settings_defaults())) THEN
    RAISE EXCEPTION '0146 post-condition failed: the defaults object names % keys for % columns',
      (SELECT count(*) FROM jsonb_object_keys(public.fn_assistant_settings_defaults())), v_n;
  END IF;
END $$;
