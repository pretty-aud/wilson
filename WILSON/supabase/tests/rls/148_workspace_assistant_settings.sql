-- =============================================================================
-- 148_workspace_assistant_settings.sql — the assistant, clients and Pipeline, step G (0146): the assistant's data.
-- workspace_assistant_state, project_next_steps, reminders, slack_channel_links and assistant_pending are COVERED_BY
-- this suite; user_settings.timezone is tested here too.
--
-- A. Structure.  B. The settings and switches.  C. The state.  D. Next steps.  E. Reminders.
-- F. Slack channel links.  G. Pending requests.  H. A person's time zone.  I. Failing controls (planted, rolled back).
--
-- The cast, company A: the admin (user_a); M1 a company manager who manages Billboard; M2 a company manager who does
-- not; PM a basic user with Billboard's manager seat; RV its reviewer; MB its member seat; P and Q basic users with
-- member seats. Company B: its admin.
-- =============================================================================

BEGIN;
SELECT plan(59);

SELECT * FROM tests.rls_setup();

INSERT INTO auth.users (id, email, encrypted_password, email_confirmed_at,
                        raw_app_meta_data, raw_user_meta_data, aud, role,
                        instance_id, created_at, updated_at)
SELECT u.id, u.email, crypt('testpw', gen_salt('bf')), now(),
       '{"provider":"email","providers":["email"]}'::jsonb, '{}'::jsonb,
       'authenticated', 'authenticated', '00000000-0000-0000-0000-000000000000', now(), now()
  FROM (VALUES
    ('14800000-0000-0000-0000-000000000001'::uuid, 'm1_148@test.local'),
    ('14800000-0000-0000-0000-000000000002'::uuid, 'm2_148@test.local'),
    ('14800000-0000-0000-0000-000000000003'::uuid, 'pm_148@test.local'),
    ('14800000-0000-0000-0000-000000000004'::uuid, 'rv_148@test.local'),
    ('14800000-0000-0000-0000-000000000005'::uuid, 'mb_148@test.local'),
    ('14800000-0000-0000-0000-000000000006'::uuid, 'p_148@test.local'),
    ('14800000-0000-0000-0000-000000000007'::uuid, 'q_148@test.local')) u(id, email)
ON CONFLICT (id) DO NOTHING;
INSERT INTO public.workspace_members (workspace_id, user_id, app_role, username, display_name, is_active)
VALUES
  ('11111111-1111-1111-1111-111111111111', '14800000-0000-0000-0000-000000000001', 'manager', 't148_m1', 'Sam', true),
  ('11111111-1111-1111-1111-111111111111', '14800000-0000-0000-0000-000000000002', 'manager', 't148_m2', 'Lee', true),
  ('11111111-1111-1111-1111-111111111111', '14800000-0000-0000-0000-000000000003', 'user', 't148_pm', 'Kim', true),
  ('11111111-1111-1111-1111-111111111111', '14800000-0000-0000-0000-000000000004', 'user', 't148_rv', 'Dana', true),
  ('11111111-1111-1111-1111-111111111111', '14800000-0000-0000-0000-000000000005', 'user', 't148_mb', 'MB', true),
  ('11111111-1111-1111-1111-111111111111', '14800000-0000-0000-0000-000000000006', 'user', 't148_p', 'P', true),
  ('11111111-1111-1111-1111-111111111111', '14800000-0000-0000-0000-000000000007', 'user', 't148_q', 'Q', true)
ON CONFLICT (workspace_id, user_id) DO UPDATE SET is_active = EXCLUDED.is_active, app_role = EXCLUDED.app_role;
INSERT INTO public.projects (id, workspace_id, title, created_by, is_private, personal_owner_id) VALUES
  ('b1480000-0000-0000-0000-000000000001', '11111111-1111-1111-1111-111111111111', 'Billboard', 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa', false, NULL),
  ('b1480000-0000-0000-0000-000000000002', '11111111-1111-1111-1111-111111111111', 'Private', '14800000-0000-0000-0000-000000000002', true, NULL),
  ('b1480000-0000-0000-0000-000000000003', '11111111-1111-1111-1111-111111111111', 'Personal space', '14800000-0000-0000-0000-000000000006', true, '14800000-0000-0000-0000-000000000006');
INSERT INTO public.project_members (project_id, user_id, workspace_id, project_role) VALUES
  ('b1480000-0000-0000-0000-000000000001', '14800000-0000-0000-0000-000000000001', '11111111-1111-1111-1111-111111111111', 'manager'),
  ('b1480000-0000-0000-0000-000000000001', '14800000-0000-0000-0000-000000000003', '11111111-1111-1111-1111-111111111111', 'manager'),
  ('b1480000-0000-0000-0000-000000000001', '14800000-0000-0000-0000-000000000004', '11111111-1111-1111-1111-111111111111', 'reviewer'),
  ('b1480000-0000-0000-0000-000000000001', '14800000-0000-0000-0000-000000000005', '11111111-1111-1111-1111-111111111111', 'member'),
  ('b1480000-0000-0000-0000-000000000001', '14800000-0000-0000-0000-000000000006', '11111111-1111-1111-1111-111111111111', 'member'),
  ('b1480000-0000-0000-0000-000000000001', '14800000-0000-0000-0000-000000000007', '11111111-1111-1111-1111-111111111111', 'member'),
  ('b1480000-0000-0000-0000-000000000002', '14800000-0000-0000-0000-000000000002', '11111111-1111-1111-1111-111111111111', 'manager'),
  ('b1480000-0000-0000-0000-000000000003', '14800000-0000-0000-0000-000000000006', '11111111-1111-1111-1111-111111111111', 'manager');
INSERT INTO public.clients (id, workspace_id, name, created_by) VALUES
  ('c1480000-0000-0000-0000-000000000001', '11111111-1111-1111-1111-111111111111', 'Acme', 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa');

CREATE FUNCTION public.t148_as(p_user uuid, p_role text, p_ws uuid DEFAULT '11111111-1111-1111-1111-111111111111', p_aal text DEFAULT NULL)
RETURNS void LANGUAGE plpgsql AS $f$
BEGIN
  PERFORM set_config('request.jwt.claims', CASE WHEN p_user IS NULL THEN '{"role":"service_role"}' ELSE
    jsonb_strip_nulls(jsonb_build_object('sub', p_user, 'role', 'authenticated', 'aal', p_aal,
      'app_metadata', jsonb_build_object('workspace_id', p_ws, 'app_role', p_role)))::text END, true);
END;
$f$;
CREATE FUNCTION public.t148_err(p_sql text) RETURNS text LANGUAGE plpgsql AS $f$
DECLARE
  s text;
BEGIN
  EXECUTE p_sql;
  RETURN 'no refusal';
EXCEPTION WHEN OTHERS THEN
  GET STACKED DIAGNOSTICS s = RETURNED_SQLSTATE;
  RETURN s;
END;
$f$;
CREATE FUNCTION public.t148_msg(p_sql text) RETURNS text LANGUAGE plpgsql AS $f$
BEGIN
  EXECUTE p_sql;
  RETURN 'no refusal';
EXCEPTION WHEN OTHERS THEN
  RETURN SQLERRM;
END;
$f$;
CREATE FUNCTION public.t148_rows(p_sql text) RETURNS int LANGUAGE plpgsql AS $f$
DECLARE
  n int;
BEGIN
  EXECUTE p_sql;
  GET DIAGNOSTICS n = ROW_COUNT;
  RETURN n;
END;
$f$;
CREATE FUNCTION public.t148_count(p_user uuid, p_role text, p_sql text, p_ws uuid DEFAULT '11111111-1111-1111-1111-111111111111')
RETURNS int LANGUAGE plpgsql AS $f$
DECLARE
  n int;
BEGIN
  PERFORM public.t148_as(p_user, p_role, p_ws);
  EXECUTE p_sql INTO n;
  RETURN n;
END;
$f$;
GRANT EXECUTE ON FUNCTION public.t148_as(uuid, text, uuid, text), public.t148_err(text), public.t148_msg(text),
                          public.t148_rows(text), public.t148_count(uuid, text, text, uuid) TO authenticated;

-- ── A. Structure ────────────────────────────────────────────────────────────
SELECT ok((SELECT bool_and(relrowsecurity AND relforcerowsecurity) FROM pg_class WHERE oid IN
            ('public.workspace_assistant_settings'::regclass, 'public.workspace_assistant_state'::regclass,
             'public.project_next_steps'::regclass, 'public.reminders'::regclass, 'public.slack_channel_links'::regclass,
             'public.assistant_pending'::regclass)), 'A1 row security is forced on the six tables');
SELECT is((SELECT count(*)::int FROM pg_policies WHERE schemaname = 'public' AND tablename IN
            ('workspace_assistant_settings', 'workspace_assistant_state', 'project_next_steps', 'reminders',
             'slack_channel_links', 'assistant_pending')), 15, 'A2 fifteen policies');
SELECT ok(NOT has_table_privilege('authenticated', 'public.workspace_assistant_state', 'INSERT')
          AND NOT has_table_privilege('authenticated', 'public.project_next_steps', 'UPDATE')
          AND NOT has_column_privilege('authenticated', 'public.reminders', 'sent_at', 'UPDATE')
          AND NOT has_column_privilege('authenticated', 'public.workspace_assistant_settings', 'assistant_on_by', 'UPDATE')
          AND NOT has_table_privilege('authenticated', 'public.slack_channel_links', 'UPDATE'),
  'A3 what only the server or the database writes, no client writes');

-- ── B. The settings and their switches ──────────────────────────────────────
SET LOCAL ROLE authenticated;
SELECT public.t148_as('aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa', 'admin');
SELECT is(public.t148_err($$INSERT INTO public.workspace_assistant_settings (assistant_on, allow_money, quiet_days) VALUES (true, true, 30)
          ON CONFLICT (workspace_id) DO UPDATE SET assistant_on = EXCLUDED.assistant_on, allow_money = EXCLUDED.allow_money, quiet_days = EXCLUDED.quiet_days
          RETURNING workspace_id$$), 'no refusal', 'B1 an admin turns the assistant on, by an upsert, in the caller''s exact shape');
SELECT is(public.t148_count('14800000-0000-0000-0000-000000000005', 'user',
            $$SELECT count(*)::int FROM public.workspace_assistant_settings WHERE assistant_on AND allow_money AND quiet_days = 30 AND NOT allow_notes$$), 1,
  'B2 every member reads the settings; the switches not sent stay off');
SELECT is(public.t148_count('aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa', 'admin',
            $$SELECT count(*)::int FROM public.workspace_assistant_settings WHERE assistant_on_by = 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa' AND assistant_on_at IS NOT NULL$$), 1,
  'B3 the database stamps who turned it on, and when');
SELECT public.t148_as('14800000-0000-0000-0000-000000000002', 'manager');
SELECT is(public.t148_rows($$UPDATE public.workspace_assistant_settings SET allow_notes = true$$), 0, 'B4 a company manager changes nothing');
SELECT public.t148_as('aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa', 'admin');
SELECT is(public.t148_err($$UPDATE public.workspace_assistant_settings SET quiet_days = 91$$), '23514', 'B5 quiet days stop at 90 (Q17)');
SELECT is(public.t148_rows($$UPDATE public.workspace_assistant_settings SET quiet_days = 90$$), 1, 'B6 and 90 is allowed');
SELECT is(public.t148_err($$UPDATE public.workspace_assistant_settings SET brief_timezone = 'Mars/Olympus'$$), '23514', 'B7 a brief''s time zone must exist');
SELECT is(public.t148_err($$UPDATE public.workspace_assistant_settings SET assistant_on_by = 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa'$$), '42501',
  'B8 nobody sends the stamps');
SELECT is(public.t148_rows($$UPDATE public.workspace_assistant_settings SET assistant_on = false$$), 1, 'B9 the admin turns it off');
RESET ROLE;
SELECT is((SELECT string_agg((context -> 'changed')::text, ' | ' ORDER BY id) FROM public.app_events
            WHERE code = 'WIL-4121' AND workspace_id = '11111111-1111-1111-1111-111111111111'),
  '["allow_money", "assistant_on", "quiet_days"] | ["quiet_days"] | ["assistant_on"]',
  'B10 each change is one company-log line naming the fields that moved');
SELECT is((SELECT count(*)::int FROM public.app_events WHERE code = 'WIL-4121' AND context::text LIKE '%30%'), 0,
  'B11 and never their values');
-- The admin enrols an authenticator (a verified factor, made by postgres with no real secret).
INSERT INTO auth.mfa_factors (id, user_id, friendly_name, factor_type, status, created_at, updated_at, secret)
VALUES ('14800000-0000-0000-0000-0000000000fa', 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa', 'suite 148', 'totp', 'verified', now(), now(), 'not-a-real-secret-suite-148');
SET LOCAL ROLE authenticated;
SELECT public.t148_as('aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa', 'admin', '11111111-1111-1111-1111-111111111111', 'aal1');
SELECT is(public.t148_rows($$UPDATE public.workspace_assistant_settings SET allow_files = true$$), 0,
  'B12 an enrolled admin signed in without the authenticator changes nothing');
SELECT is(public.t148_msg($$INSERT INTO public.workspace_assistant_settings (allow_files) VALUES (true)$$),
  'Sign in with your authenticator code to change the assistant''s settings.',
  'B13 and the screen''s INSERT after it is told why, in words it shows as a step-up');
SELECT public.t148_as('aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa', 'admin', '11111111-1111-1111-1111-111111111111', 'aal2');
SELECT is(public.t148_rows($$UPDATE public.workspace_assistant_settings SET allow_files = true$$), 1,
  'B14 signed in with it, the change lands');
SELECT public.t148_as('14800000-0000-0000-0000-000000000002', 'manager');
SELECT is(public.t148_msg($$INSERT INTO public.workspace_assistant_settings (allow_files) VALUES (true)$$),
  'Only an admin of this company can change the assistant''s settings.',
  'B15 a company manager''s INSERT is told it is the admins''');
RESET ROLE;

-- ── C. The state ────────────────────────────────────────────────────────────
SELECT public.t148_as(NULL, NULL);
SET LOCAL ROLE service_role;
INSERT INTO public.workspace_assistant_state (workspace_id, last_brief_at, last_brief) VALUES
  ('11111111-1111-1111-1111-111111111111', now(), '{"text": "Bid pipeline 80,000"}');
RESET ROLE;
SET LOCAL ROLE authenticated;
SELECT is(public.t148_count('aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa', 'admin', $$SELECT count(*)::int FROM public.workspace_assistant_state$$), 1,
  'C1 an admin reads the last brief');
SELECT is(public.t148_count('14800000-0000-0000-0000-000000000001', 'manager', $$SELECT count(*)::int FROM public.workspace_assistant_state$$), 0,
  'C2 a company manager does not (the brief covers every deal)');
SELECT public.t148_as('aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa', 'admin');
SELECT is(public.t148_err($$UPDATE public.workspace_assistant_state SET last_brief = '{}'$$), '42501', 'C3 nobody but the server writes it');

-- ── D. Next steps ───────────────────────────────────────────────────────────
RESET ROLE;
SET LOCAL ROLE service_role;
INSERT INTO public.project_next_steps (project_id, items, written_at) VALUES
  ('b1480000-0000-0000-0000-000000000001', '[{"text": "Send the revised bid"}]', now());
SELECT is(public.t148_err($$UPDATE public.project_next_steps SET items = (SELECT jsonb_agg(jsonb_build_object('text', 'x')) FROM generate_series(1, 21))$$), '23514',
  'D1 at most twenty steps');
SELECT is(public.t148_err($$UPDATE public.project_next_steps SET items = jsonb_build_array(jsonb_build_object('text', repeat('x', 501)))$$), '23514',
  'D2 each step at most 500 characters');
RESET ROLE;
SET LOCAL ROLE authenticated;
SELECT is(public.t148_count('14800000-0000-0000-0000-000000000003', 'user', $$SELECT count(*)::int FROM public.project_next_steps$$), 1,
  'D3 a project''s manager reads its next steps');
SELECT is(public.t148_count('14800000-0000-0000-0000-000000000002', 'manager', $$SELECT count(*)::int FROM public.project_next_steps$$), 0,
  'D4 a company manager who does not manage it does not (Q22g)');
SELECT is(public.t148_count('14800000-0000-0000-0000-000000000004', 'user', $$SELECT count(*)::int FROM public.project_next_steps$$), 0,
  'D5 nor a reviewer');
SELECT is(public.t148_count('aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa', 'admin', $$SELECT count(*)::int FROM public.project_next_steps$$), 1,
  'D6 the admin does');

-- ── E. Reminders ────────────────────────────────────────────────────────────
SELECT public.t148_as('14800000-0000-0000-0000-000000000006', 'user');
SELECT is(public.t148_err($$INSERT INTO public.reminders (id, body, due_at) VALUES ('e1480000-0000-0000-0000-000000000001', 'Call Acme', now() - interval '1 minute') RETURNING id$$), 'no refusal',
  'E1 a person sets a reminder, in the caller''s exact shape');
SELECT is(public.t148_rows($$INSERT INTO public.reminders (body, due_at, project_id) VALUES ('Billboard wrap', now() + interval '1 day', 'b1480000-0000-0000-0000-000000000001')$$), 1,
  'E2 about a project they can open');
SELECT is(public.t148_err($$INSERT INTO public.reminders (body, due_at, client_id) VALUES ('Acme', now(), 'c1480000-0000-0000-0000-000000000001')$$), '42501',
  'E3 not about a client they cannot see');
SELECT is(public.t148_err($$INSERT INTO public.reminders (body, due_at, project_id) VALUES ('Private', now(), 'b1480000-0000-0000-0000-000000000002')$$), '42501',
  'E4 nor about a project they cannot open');
SELECT is(public.t148_count('14800000-0000-0000-0000-000000000006', 'user', $$SELECT count(*)::int FROM public.reminders WHERE due_at <= now() AND done_at IS NULL$$), 1,
  'E5 the app finds the one that is due');
SELECT public.t148_as('14800000-0000-0000-0000-000000000006', 'user');
SELECT is(public.t148_rows($$UPDATE public.reminders SET done_at = now() WHERE id = 'e1480000-0000-0000-0000-000000000001'$$), 1, 'E6 and marks it done');
SELECT is(public.t148_err($$UPDATE public.reminders SET sent_at = now() WHERE id = 'e1480000-0000-0000-0000-000000000001'$$), '42501', 'E7 the sent mark is the server''s');
SELECT is(public.t148_count('14800000-0000-0000-0000-000000000007', 'user', $$SELECT count(*)::int FROM public.reminders$$), 0, 'E8 another person reads none of them');
SELECT is(public.t148_count('aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa', 'admin', $$SELECT count(*)::int FROM public.reminders$$), 0, 'E9 nor does an admin');
SELECT public.t148_as('aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa', 'admin');
SELECT is(public.t148_err($$INSERT INTO public.reminders (body, due_at, project_id, client_id) VALUES ('Both', now(), 'b1480000-0000-0000-0000-000000000001', 'c1480000-0000-0000-0000-000000000001')$$), '23514',
  'E10 a reminder is about one thing at most (an admin, who sees both)');

-- ── F. Slack channel links ──────────────────────────────────────────────────
SELECT public.t148_as('14800000-0000-0000-0000-000000000003', 'user');
SELECT is(public.t148_err($$INSERT INTO public.slack_channel_links (slack_channel_id, project_id) VALUES ('C0BILLBOARD1', 'b1480000-0000-0000-0000-000000000001') RETURNING id$$), 'no refusal',
  'F1 a project''s manager links a channel to it (Q22f)');
SELECT public.t148_as('14800000-0000-0000-0000-000000000005', 'user');
SELECT is(public.t148_err($$INSERT INTO public.slack_channel_links (slack_channel_id, project_id) VALUES ('C0BILLBOARD2', 'b1480000-0000-0000-0000-000000000001')$$), '42501',
  'F2 a member seat does not');
SELECT is(public.t148_count('14800000-0000-0000-0000-000000000005', 'user', $$SELECT count(*)::int FROM public.slack_channel_links$$), 0, 'F3 nor reads the link');
SELECT public.t148_as('14800000-0000-0000-0000-000000000002', 'manager');
SELECT is(public.t148_err($$INSERT INTO public.slack_channel_links (slack_channel_id, client_id) VALUES ('C0ACME00001', 'c1480000-0000-0000-0000-000000000001')$$), '42501',
  'F4 a company manager does not link a client''s channel');
SELECT public.t148_as('aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa', 'admin');
SELECT is(public.t148_rows($$INSERT INTO public.slack_channel_links (slack_channel_id, client_id) VALUES ('C0ACME00001', 'c1480000-0000-0000-0000-000000000001')$$), 1,
  'F5 an admin does');
SELECT is(public.t148_err($$INSERT INTO public.slack_channel_links (slack_channel_id, project_id) VALUES ('C0BILLBOARD1', 'b1480000-0000-0000-0000-000000000001')$$), '23505',
  'F6 a channel belongs to one thing');
SELECT is(public.t148_err($$INSERT INTO public.slack_channel_links (slack_channel_id, project_id) VALUES ('C0PRIVATE001', 'b1480000-0000-0000-0000-000000000002')$$), '42501',
  'F7 never a private project');
SELECT is(public.t148_err($$INSERT INTO public.slack_channel_links (slack_channel_id, project_id) VALUES ('C0PERSONAL01', 'b1480000-0000-0000-0000-000000000003')$$), '42501',
  'F8 nor a personal space');
SELECT is(public.t148_err($$INSERT INTO public.slack_channel_links (slack_channel_id, project_id, client_id) VALUES ('C0BOTH000001', 'b1480000-0000-0000-0000-000000000001', 'c1480000-0000-0000-0000-000000000001')$$), '23514',
  'F9 one thing, never two');
SELECT is(public.t148_err($$INSERT INTO public.slack_channel_links (slack_channel_id, client_id) VALUES ('#general', 'c1480000-0000-0000-0000-000000000001')$$), '23514',
  'F10 a channel is named by Slack''s id');
RESET ROLE;
SELECT is((SELECT string_agg(DISTINCT is_financial::text || ':' || COALESCE(project_id::text, 'none'), ',') FROM public.edit_history
            WHERE entity_type = 'slack_channel_links'),
  'true:b1480000-0000-0000-0000-000000000001,true:none', 'F11 both links are in history as money (0140''s stamp); a client''s carries no project (the admins'')');

-- ── G. Pending requests ─────────────────────────────────────────────────────
SET LOCAL ROLE authenticated;
SELECT public.t148_as('14800000-0000-0000-0000-000000000006', 'user');
SELECT is(public.t148_err($$INSERT INTO public.assistant_pending (conversation_key, kind, target, expires_at) VALUES ('app:t148', 'delete', '{"table": "tasks"}', now() + interval '10 minutes') RETURNING id$$), 'no refusal',
  'G1 a person''s request waits for their yes, in the caller''s exact shape');
SELECT is(public.t148_rows($$INSERT INTO public.assistant_pending (conversation_key, kind, expires_at) VALUES ('app:t148', 'plan', now() - interval '1 minute')$$), 1,
  'G2 (one already expired)');
SELECT is(public.t148_count('14800000-0000-0000-0000-000000000007', 'user', $$SELECT count(*)::int FROM public.assistant_pending$$), 0, 'G3 another person reads none');
RESET ROLE;
SET LOCAL ROLE service_role;
SELECT is(public.purge_expired_assistant_pending() >= 1, true, 'G4 the nightly purge removes the expired');
RESET ROLE;
SET LOCAL ROLE authenticated;
SELECT is(public.t148_count('14800000-0000-0000-0000-000000000006', 'user', $$SELECT count(*)::int FROM public.assistant_pending$$), 1, 'G5 and keeps the one still waiting');

-- ── H. A person's time zone ─────────────────────────────────────────────────
SELECT public.t148_as('14800000-0000-0000-0000-000000000006', 'user');
SELECT is(public.t148_err($$INSERT INTO public.user_settings (user_id, timezone) VALUES ('14800000-0000-0000-0000-000000000006', 'Europe/London')
          ON CONFLICT (user_id) DO UPDATE SET timezone = EXCLUDED.timezone$$), 'no refusal', 'H1 a person keeps their time zone');
SELECT is(public.t148_err($$UPDATE public.user_settings SET timezone = 'Mars/Olympus' WHERE user_id = '14800000-0000-0000-0000-000000000006'$$), '23514',
  'H2 an unknown one is refused');
RESET ROLE;

-- ── I. Failing controls ─────────────────────────────────────────────────────
CREATE FUNCTION public.t148_plant(p_fn regprocedure, p_from text, p_to text) RETURNS void LANGUAGE plpgsql AS $f$
DECLARE
  d text := pg_get_functiondef(p_fn);
BEGIN
  IF (length(d) - length(replace(d, p_from, ''))) / length(p_from) <> 1 THEN
    RAISE EXCEPTION 'plant: % is not found exactly once in %', p_from, p_fn;
  END IF;
  EXECUTE replace(d, p_from, p_to);
END;
$f$;
ALTER POLICY workspace_assistant_settings_update ON public.workspace_assistant_settings
  USING (workspace_id = public.current_workspace_id() AND (SELECT public.has_active_membership(public.current_workspace_id())))
  WITH CHECK (workspace_id = public.current_workspace_id() AND (SELECT public.has_active_membership(public.current_workspace_id())));
SELECT public.t148_plant('public.fn_assistant_settings_stamp()', 'IF NOT COALESCE(public.is_live_workspace_admin(NEW.workspace_id), false) THEN', 'IF false THEN');
SET LOCAL ROLE authenticated;
SELECT public.t148_as('14800000-0000-0000-0000-000000000002', 'manager');
SELECT is(public.t148_rows($$UPDATE public.workspace_assistant_settings SET allow_notes = true$$), 1,
  'I1 control: without the admin tests (the policy''s and the stamp''s) a company manager changes the switches (B4 would fail)');
RESET ROLE;
ALTER POLICY project_next_steps_select ON public.project_next_steps USING (
  workspace_id = public.current_workspace_id() AND (SELECT public.has_active_membership(public.current_workspace_id()))
  AND EXISTS (SELECT 1 FROM public.projects p WHERE p.id = project_next_steps.project_id));
SET LOCAL ROLE authenticated;
SELECT is(public.t148_count('14800000-0000-0000-0000-000000000004', 'user', $$SELECT count(*)::int FROM public.project_next_steps$$), 1,
  'I2 control: without the money rule a reviewer reads the next steps (D5 would fail)');
RESET ROLE;
ALTER POLICY reminders_select ON public.reminders USING (
  workspace_id = public.current_workspace_id() AND (SELECT public.has_active_membership(public.current_workspace_id()))
  AND (project_id IS NULL OR EXISTS (SELECT 1 FROM public.projects p WHERE p.id = reminders.project_id)));
SET LOCAL ROLE authenticated;
SELECT isnt(public.t148_count('14800000-0000-0000-0000-000000000007', 'user', $$SELECT count(*)::int FROM public.reminders$$), 0,
  'I3 control: without the owner test another person reads the reminders (E8 would fail)');
RESET ROLE;
SELECT public.t148_plant('public.fn_slack_channel_links_guard()', 'AND (p.is_private OR p.personal_owner_id IS NOT NULL)', 'AND false');
SET LOCAL ROLE authenticated;
SELECT public.t148_as('aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa', 'admin');
SELECT is(public.t148_err($$INSERT INTO public.slack_channel_links (slack_channel_id, project_id) VALUES ('C0PRIVATE001', 'b1480000-0000-0000-0000-000000000002')$$), 'no refusal',
  'I4 control: without the guard a private project gets a channel (F7 would fail)');
RESET ROLE;

SELECT * FROM finish();
ROLLBACK;
