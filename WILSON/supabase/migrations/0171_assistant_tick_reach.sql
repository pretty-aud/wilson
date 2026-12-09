-- =============================================================================
-- 0171_assistant_tick_reach.sql: everything the hourly tick may do in the
-- database, as a short list of functions only the server role may run.
--
-- The tick is nobody's person: it never acts as or for one. Its whole reach:
--   assistant_tick_companies()                     which companies, with their timer settings
--   assistant_tick_tidy(company)                   turns left "started" over ten minutes: marked cut off
--   assistant_tick_due_reminders(company)          due, not done, not sent, not claimed, of active members
--   assistant_tick_claim_reminder(company, id)     claim one before sending (once)
--   assistant_tick_release_reminder(company, id)   give it back when Slack refused
--   assistant_tick_reminder_sent(company, id)      mark it sent
--   assistant_tick_brief_data(company)             the brief's rows: deals, payments, last changes
--   assistant_tick_save_brief(company, brief, since)  save the brief once a day
-- Every function names ONE company and touches no other's rows. None deletes.
-- None reads a personal note, and the brief's rows leave out private
-- projects and personal spaces. Writes carry the timer's history mark
-- (wilson.surface = scheduled), never a person's.
--
-- Needs: 0143 (deals, payments), 0140 (project_last_activity), build 1's
-- step G (workspace_assistant_settings, workspace_assistant_state,
-- reminders) and 0156 (assistant_record). Functions only: no table is
-- altered or locked. Re-runnable.
-- =============================================================================

-- ── The companies ────────────────────────────────────────────────────────────

CREATE OR REPLACE FUNCTION public.assistant_tick_companies()
RETURNS TABLE (workspace_id uuid, settings jsonb)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
#variable_conflict use_column
BEGIN
  RETURN QUERY
  SELECT w.id,
         COALESCE(jsonb_build_object(
           'brief_daily', s.brief_daily, 'brief_weekly', s.brief_weekly, 'brief_hour', s.brief_hour,
           'brief_weekday', s.brief_weekday, 'brief_timezone', s.brief_timezone, 'quiet_days', s.quiet_days,
           'memory_projects', s.memory_projects, 'memory_clients', s.memory_clients,
           'assistant_on', s.assistant_on, 'allow_money', s.allow_money, 'allow_notes', s.allow_notes,
           'allow_client_records', s.allow_client_records, 'allow_files', s.allow_files,
           'allow_slack_text', s.allow_slack_text), '{}'::jsonb)
    FROM public.workspaces w
    LEFT JOIN public.workspace_assistant_settings s ON s.workspace_id = w.id
   ORDER BY w.id;
END;
$$;

-- ── Tidy ─────────────────────────────────────────────────────────────────────

CREATE OR REPLACE FUNCTION public.assistant_tick_tidy(p_workspace uuid)
RETURNS integer
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_n integer;
BEGIN
  IF p_workspace IS NULL THEN
    RETURN 0;
  END IF;
  PERFORM set_config('wilson.surface', 'scheduled', true);
  UPDATE public.assistant_record r
     SET state = 'failed', reason = 'cut_off', updated_at = now()
   WHERE r.workspace_id = p_workspace
     AND r.kind = 'turn'
     AND r.state = 'started'
     AND r.created_at < now() - interval '10 minutes';
  GET DIAGNOSTICS v_n = ROW_COUNT;
  RETURN v_n;
END;
$$;

-- ── Reminders ────────────────────────────────────────────────────────────────

CREATE OR REPLACE FUNCTION public.assistant_tick_due_reminders(p_workspace uuid)
RETURNS TABLE (id uuid, user_id uuid, body text, due_at timestamptz, project_id uuid, client_id uuid)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
#variable_conflict use_column
BEGIN
  RETURN QUERY
  SELECT r.id, r.user_id, r.body, r.due_at, r.project_id, r.client_id
    FROM public.reminders r
    JOIN public.workspace_members m
      ON m.workspace_id = r.workspace_id AND m.user_id = r.user_id AND m.is_active
   WHERE r.workspace_id = p_workspace
     AND r.due_at <= now()
     AND r.done_at IS NULL
     AND r.sent_at IS NULL
     AND r.claimed_at IS NULL
   ORDER BY r.due_at, r.id
   LIMIT 200;
END;
$$;

CREATE OR REPLACE FUNCTION public.assistant_tick_claim_reminder(p_workspace uuid, p_reminder uuid)
RETURNS boolean
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
BEGIN
  PERFORM set_config('wilson.surface', 'scheduled', true);
  UPDATE public.reminders r
     SET claimed_at = now()
   WHERE r.id = p_reminder
     AND r.workspace_id = p_workspace
     AND r.claimed_at IS NULL
     AND r.sent_at IS NULL
     AND r.done_at IS NULL
     AND r.due_at <= now();
  RETURN FOUND;
END;
$$;

CREATE OR REPLACE FUNCTION public.assistant_tick_release_reminder(p_workspace uuid, p_reminder uuid)
RETURNS boolean
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
BEGIN
  PERFORM set_config('wilson.surface', 'scheduled', true);
  UPDATE public.reminders r
     SET claimed_at = NULL
   WHERE r.id = p_reminder
     AND r.workspace_id = p_workspace
     AND r.claimed_at IS NOT NULL
     AND r.sent_at IS NULL;
  RETURN FOUND;
END;
$$;

CREATE OR REPLACE FUNCTION public.assistant_tick_reminder_sent(p_workspace uuid, p_reminder uuid)
RETURNS boolean
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
BEGIN
  PERFORM set_config('wilson.surface', 'scheduled', true);
  UPDATE public.reminders r
     SET sent_at = now()
   WHERE r.id = p_reminder
     AND r.workspace_id = p_workspace
     AND r.claimed_at IS NOT NULL
     AND r.sent_at IS NULL;
  RETURN FOUND;
END;
$$;

-- ── The brief ────────────────────────────────────────────────────────────────
-- The rows pipelineCompute reads, for one company: deals with their project
-- (projects with a stage, live, not private, not a personal space), those
-- projects' payments, and each one's last-change time (0140's gated function,
-- which leaves out what the timer itself changed).

CREATE OR REPLACE FUNCTION public.assistant_tick_brief_data(p_workspace uuid)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_ids   uuid[];
  v_deals jsonb;
  v_pays  jsonb;
  v_last  jsonb;
BEGIN
  SELECT COALESCE(array_agg(p.id ORDER BY p.id), '{}'),
         COALESCE(jsonb_agg(jsonb_build_object(
           'project_id', d.project_id, 'bid_budget', d.bid_budget, 'actual_budget', d.actual_budget,
           'award_chance', d.award_chance,
           'projects', jsonb_build_object(
             'id', p.id, 'title', p.title, 'sales_stage', p.sales_stage, 'status', p.status,
             'project_type', p.project_type, 'client_id', p.client_id, 'client_name', p.client_name,
             'budget_currency', p.budget_currency, 'start_date', p.start_date, 'end_date', p.end_date,
             'created_at', p.created_at)) ORDER BY p.id), '[]'::jsonb)
    INTO v_ids, v_deals
    FROM public.project_deals d
    JOIN public.projects p ON p.id = d.project_id AND p.workspace_id = d.workspace_id
   WHERE d.workspace_id = p_workspace
     AND p.workspace_id = p_workspace
     AND p.deleted_at IS NULL
     AND NOT COALESCE(p.is_private, false)
     AND p.personal_owner_id IS NULL
     AND p.sales_stage IS NOT NULL;

  SELECT COALESCE(jsonb_agg(jsonb_build_object(
           'id', y.id, 'project_id', y.project_id, 'label', y.label, 'amount', y.amount, 'due', y.due,
           'invoiced_on', y.invoiced_on, 'paid_on', y.paid_on, 'sort_order', y.sort_order) ORDER BY y.project_id, y.sort_order, y.id), '[]'::jsonb)
    INTO v_pays
    FROM public.project_payments y
   WHERE y.workspace_id = p_workspace
     AND y.project_id = ANY (v_ids);

  SELECT COALESCE(jsonb_agg(jsonb_build_object('project_id', l.project_id, 'last_change_at', l.last_change_at)), '[]'::jsonb)
    INTO v_last
    FROM public.project_last_activity(v_ids[1:500]) l;

  RETURN jsonb_build_object('deals', v_deals, 'payments', v_pays, 'lastChanges', v_last);
END;
$$;

CREATE OR REPLACE FUNCTION public.assistant_tick_save_brief(p_workspace uuid, p_brief jsonb, p_since timestamptz)
RETURNS boolean
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
BEGIN
  IF p_workspace IS NULL OR p_since IS NULL OR jsonb_typeof(p_brief) IS DISTINCT FROM 'object'
     OR jsonb_typeof(p_brief -> 'text') IS DISTINCT FROM 'string'
     OR length(p_brief ->> 'text') > 40000 OR octet_length(p_brief::text) > 65536 THEN
    RAISE EXCEPTION 'assistant_tick_save_brief: bad brief' USING ERRCODE = '22023';
  END IF;
  PERFORM set_config('wilson.surface', 'scheduled', true);
  INSERT INTO public.workspace_assistant_state AS s (workspace_id, last_brief, last_brief_at)
  VALUES (p_workspace, p_brief, now())
  ON CONFLICT (workspace_id) DO UPDATE
     SET last_brief = EXCLUDED.last_brief, last_brief_at = EXCLUDED.last_brief_at
   WHERE s.last_brief_at IS NULL OR s.last_brief_at < p_since;
  RETURN FOUND;
END;
$$;

-- ── Who may run them: the server role, and nobody else ──────────────────────

DO $grants$
DECLARE
  v_fn text;
BEGIN
  FOREACH v_fn IN ARRAY ARRAY[
    'public.assistant_tick_companies()',
    'public.assistant_tick_tidy(uuid)',
    'public.assistant_tick_due_reminders(uuid)',
    'public.assistant_tick_claim_reminder(uuid, uuid)',
    'public.assistant_tick_release_reminder(uuid, uuid)',
    'public.assistant_tick_reminder_sent(uuid, uuid)',
    'public.assistant_tick_brief_data(uuid)',
    'public.assistant_tick_save_brief(uuid, jsonb, timestamptz)'] LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC, anon, authenticated', v_fn);
    EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO service_role', v_fn);
  END LOOP;
END
$grants$;

-- ── Post-conditions ──────────────────────────────────────────────────────────

DO $post$
DECLARE
  v_bad text;
BEGIN
  SELECT string_agg(p.oid::regprocedure::text, ', ') INTO v_bad
    FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
   WHERE n.nspname = 'public' AND p.proname LIKE 'assistant\_tick\_%'
     AND (has_function_privilege('anon', p.oid, 'EXECUTE') OR has_function_privilege('authenticated', p.oid, 'EXECUTE')
          OR NOT p.prosecdef);
  IF v_bad IS NOT NULL THEN
    RAISE EXCEPTION '0171: these tick functions are open to a client role or are not definers: %', v_bad;
  END IF;
END
$post$;
