-- =============================================================================
-- 183_assistant_tick_reach.sql: what the hourly tick may do in the database
-- (0170 to 0173).
--
-- A. The reach list: exactly these functions are named assistant_tick_*, each a
--    definer with a pinned search path, none executable by anon, authenticated
--    or PUBLIC; the server role may run all of them but the knock. One more
--    function, or one grant widened, turns this red.
-- B. Reminders: due, not done, not sent, not claimed, of active members, of the
--    one company named; claim once (a second run is refused), release, sent.
-- C. The brief's rows: one company only; no private project; no personal note.
-- D. The brief is saved once a day; the state row is read by live admins only.
-- E. Tidy: turns left started over ten minutes, of the one company named.
-- F. Failing controls: each clause, removed here, lets its refused case through.
--
-- Company A: user_a (admin), Sam (basic user), Lee (inactive). Company B: user_b.
-- =============================================================================

BEGIN;
SELECT plan(47);

SELECT * FROM tests.rls_setup();

INSERT INTO auth.users (id, email, encrypted_password, email_confirmed_at, raw_app_meta_data, raw_user_meta_data,
                        aud, role, instance_id, created_at, updated_at)
SELECT u.id, u.email, crypt('testpw', gen_salt('bf')), now(), '{"provider":"email","providers":["email"]}'::jsonb, '{}'::jsonb,
       'authenticated', 'authenticated', '00000000-0000-0000-0000-000000000000', now(), now()
  FROM (VALUES ('18300000-0000-0000-0000-000000000001'::uuid, 'sam183@test.local'),
               ('18300000-0000-0000-0000-000000000002'::uuid, 'lee183@test.local')) u(id, email)
ON CONFLICT (id) DO NOTHING;
INSERT INTO public.workspace_members (workspace_id, user_id, app_role, username, display_name, is_active) VALUES
  ('11111111-1111-1111-1111-111111111111', '18300000-0000-0000-0000-000000000001', 'user', 't183_sam', 'Sam', true),
  ('11111111-1111-1111-1111-111111111111', '18300000-0000-0000-0000-000000000002', 'user', 't183_lee', 'Lee', false)
ON CONFLICT (workspace_id, user_id) DO UPDATE SET is_active = EXCLUDED.is_active, app_role = EXCLUDED.app_role;

CREATE FUNCTION public.t183_as(p_user uuid, p_role text, p_ws uuid DEFAULT '11111111-1111-1111-1111-111111111111')
RETURNS void LANGUAGE plpgsql AS $f$
BEGIN
  PERFORM set_config('request.jwt.claims', CASE WHEN p_user IS NULL THEN '{"role":"service_role"}' ELSE
    json_build_object('sub', p_user, 'role', 'authenticated',
      'app_metadata', json_build_object('workspace_id', p_ws, 'app_role', p_role))::text END, true);
END;
$f$;

-- ── A. The reach list ────────────────────────────────────────────────────────

SELECT is((SELECT array_agg(p.oid::regprocedure::text ORDER BY p.oid::regprocedure::text COLLATE "C")
             FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
            WHERE n.nspname = 'public' AND p.proname LIKE 'assistant\_tick\_%'),
  ARRAY[
    'assistant_tick_brief_data(uuid)',
    'assistant_tick_claim(uuid)',
    'assistant_tick_claim_reminder(uuid,uuid)',
    'assistant_tick_companies()',
    'assistant_tick_due_reminders(uuid)',
    'assistant_tick_fire()',
    'assistant_tick_mark_recent(jsonb)',
    'assistant_tick_mark_tried(uuid,text,uuid)',
    'assistant_tick_memory_candidates(uuid,text,timestamp with time zone,integer)',
    'assistant_tick_memory_material(uuid,text,uuid,boolean,boolean,boolean)',
    'assistant_tick_next_steps_candidates(uuid,timestamp with time zone,integer)',
    'assistant_tick_next_steps_material(uuid,uuid,boolean,boolean)',
    'assistant_tick_project_material(uuid,uuid,boolean,boolean,boolean)',
    'assistant_tick_release_reminder(uuid,uuid)',
    'assistant_tick_reminder_sent(uuid,uuid)',
    'assistant_tick_save_brief(uuid,jsonb,timestamp with time zone)',
    'assistant_tick_save_memory(uuid,text,uuid,bigint,text)',
    'assistant_tick_save_next_steps(uuid,uuid,jsonb)',
    'assistant_tick_tidy(uuid)',
    'assistant_tick_tried_at(uuid,text,uuid)'],
  'A1 the reach list is exactly these twenty functions');
SELECT is((SELECT count(*)::int FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
            WHERE n.nspname = 'public' AND p.proname LIKE 'assistant\_tick\_%'
              AND (has_function_privilege('anon', p.oid, 'EXECUTE') OR has_function_privilege('authenticated', p.oid, 'EXECUTE')
                   OR has_function_privilege('public', p.oid, 'EXECUTE'))), 0,
  'A2 no tick function is open to anon, authenticated or PUBLIC');
SELECT is((SELECT array_agg(p.proname::text ORDER BY p.proname) FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
            WHERE n.nspname = 'public' AND p.proname LIKE 'assistant\_tick\_%'
              AND NOT has_function_privilege('service_role', p.oid, 'EXECUTE')), ARRAY['assistant_tick_fire'],
  'A3 the server role runs every one but the knock');
SELECT is((SELECT count(*)::int FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
            WHERE n.nspname = 'public' AND p.proname LIKE 'assistant\_tick\_%'
              AND NOT (p.prosecdef AND array_to_string(p.proconfig, ',') LIKE '%search_path=public, pg_temp%')), 0,
  'A4 every one is a definer with a pinned search path');

-- ── Fixtures ─────────────────────────────────────────────────────────────────

INSERT INTO public.reminders (id, workspace_id, user_id, body, due_at, done_at, claimed_at, sent_at) VALUES
  ('18310000-0000-0000-0000-000000000001', '11111111-1111-1111-1111-111111111111', '18300000-0000-0000-0000-000000000001', 'Call Acme', now() - interval '5 minutes', NULL, NULL, NULL),
  ('18310000-0000-0000-0000-000000000002', '11111111-1111-1111-1111-111111111111', '18300000-0000-0000-0000-000000000001', 'Later', now() + interval '1 day', NULL, NULL, NULL),
  ('18310000-0000-0000-0000-000000000003', '11111111-1111-1111-1111-111111111111', '18300000-0000-0000-0000-000000000001', 'Done', now() - interval '1 hour', now(), NULL, NULL),
  ('18310000-0000-0000-0000-000000000004', '11111111-1111-1111-1111-111111111111', '18300000-0000-0000-0000-000000000001', 'Sent', now() - interval '1 hour', NULL, now(), now()),
  ('18310000-0000-0000-0000-000000000005', '11111111-1111-1111-1111-111111111111', '18300000-0000-0000-0000-000000000001', 'Claimed', now() - interval '1 hour', NULL, now(), NULL),
  ('18310000-0000-0000-0000-000000000006', '22222222-2222-2222-2222-222222222222', 'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb', 'Company B', now() - interval '1 hour', NULL, NULL, NULL),
  ('18310000-0000-0000-0000-000000000007', '11111111-1111-1111-1111-111111111111', '18300000-0000-0000-0000-000000000002', 'Lee left', now() - interval '1 hour', NULL, NULL, NULL);

INSERT INTO public.projects (id, workspace_id, title, created_by, sales_stage, is_private) VALUES
  ('18320000-0000-0000-0000-000000000001', '11111111-1111-1111-1111-111111111111', 'Zenith spot', 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa', 'bidding', false),
  ('18320000-0000-0000-0000-000000000002', '11111111-1111-1111-1111-111111111111', 'PRIVATE-MARK-183', 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa', 'bidding', true),
  ('18320000-0000-0000-0000-000000000003', '22222222-2222-2222-2222-222222222222', 'OTHER-COMPANY-MARK-183', 'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb', 'bidding', false);
INSERT INTO public.project_deals (project_id, workspace_id, bid_budget)
SELECT p.id, p.workspace_id, 80000 FROM public.projects p WHERE p.id IN
  ('18320000-0000-0000-0000-000000000001', '18320000-0000-0000-0000-000000000002', '18320000-0000-0000-0000-000000000003')
ON CONFLICT (project_id) DO UPDATE SET bid_budget = EXCLUDED.bid_budget;
INSERT INTO public.project_payments (project_id, workspace_id, label, amount) VALUES
  ('18320000-0000-0000-0000-000000000001', '11111111-1111-1111-1111-111111111111', 'Deposit', 5000),
  ('18320000-0000-0000-0000-000000000003', '22222222-2222-2222-2222-222222222222', 'OTHER-PAYMENT-MARK-183', 7000);

-- A personal note of the admin's on Zenith spot, written the only way there is.
SELECT public.t183_as('aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa', 'admin');
SET LOCAL ROLE authenticated;
SELECT ok((SELECT saved FROM public.personal_note_save('18320000-0000-0000-0000-000000000001', 0, 'PERSONAL-MARK-183')),
  'fixture: a personal note holds a marker');
RESET ROLE;

-- ── B. Reminders ─────────────────────────────────────────────────────────────

SET LOCAL ROLE authenticated;
SELECT throws_ok($$ SELECT * FROM public.assistant_tick_due_reminders('11111111-1111-1111-1111-111111111111') $$, '42501'::char(5), NULL,
  'B1 a signed-in person cannot read due reminders through the tick');
SELECT throws_ok($$ SELECT public.assistant_tick_claim_reminder('11111111-1111-1111-1111-111111111111', '18310000-0000-0000-0000-000000000001') $$, '42501'::char(5), NULL,
  'B2 nor claim one');
RESET ROLE;
SELECT public.t183_as(NULL, NULL);
SET LOCAL ROLE service_role;
SELECT is((SELECT array_agg(id ORDER BY id) FROM public.assistant_tick_due_reminders('11111111-1111-1111-1111-111111111111')),
  ARRAY['18310000-0000-0000-0000-000000000001'::uuid],
  'B3 due: only the due one, not done, not sent, not claimed, of an active member, of this company');
SELECT is(public.assistant_tick_claim_reminder('11111111-1111-1111-1111-111111111111', '18310000-0000-0000-0000-000000000001'), true, 'B4 the first run claims it');
SELECT is(public.assistant_tick_claim_reminder('11111111-1111-1111-1111-111111111111', '18310000-0000-0000-0000-000000000001'), false, 'B5 a second run at once is refused');
SELECT is((SELECT count(*)::int FROM public.assistant_tick_due_reminders('11111111-1111-1111-1111-111111111111')), 0, 'B6 a claimed one is no longer due');
SELECT is(public.assistant_tick_release_reminder('11111111-1111-1111-1111-111111111111', '18310000-0000-0000-0000-000000000001'), true, 'B7 Slack refused: released');
SELECT is(public.assistant_tick_claim_reminder('11111111-1111-1111-1111-111111111111', '18310000-0000-0000-0000-000000000001'), true, 'B8 the next tick claims it again');
SELECT is(public.assistant_tick_reminder_sent('11111111-1111-1111-1111-111111111111', '18310000-0000-0000-0000-000000000001'), true, 'B9 marked sent');
SELECT is(public.assistant_tick_reminder_sent('11111111-1111-1111-1111-111111111111', '18310000-0000-0000-0000-000000000001'), false, 'B10 not marked sent twice');
SELECT is(public.assistant_tick_release_reminder('11111111-1111-1111-1111-111111111111', '18310000-0000-0000-0000-000000000001'), false, 'B11 a sent one is never released');
SELECT is(public.assistant_tick_claim_reminder('11111111-1111-1111-1111-111111111111', '18310000-0000-0000-0000-000000000001'), false, 'B12 nor claimed again');
SELECT is(public.assistant_tick_claim_reminder('11111111-1111-1111-1111-111111111111', '18310000-0000-0000-0000-000000000006'), false, 'B13 another company''s reminder cannot be claimed under this company');
SELECT is(public.assistant_tick_claim_reminder('11111111-1111-1111-1111-111111111111', '18310000-0000-0000-0000-000000000002'), false, 'B14 one not yet due cannot be claimed');
SELECT is(public.assistant_tick_claim_reminder('11111111-1111-1111-1111-111111111111', '18310000-0000-0000-0000-000000000003'), false, 'B15 one done cannot be claimed');
RESET ROLE;
SELECT is((SELECT claimed_at IS NULL AND sent_at IS NULL FROM public.reminders WHERE id = '18310000-0000-0000-0000-000000000006'), true,
  'B16 company B''s reminder is untouched');

-- ── C. The brief's rows ──────────────────────────────────────────────────────

SET LOCAL ROLE service_role;
SELECT ok(public.assistant_tick_brief_data('11111111-1111-1111-1111-111111111111')::text LIKE '%Zenith spot%', 'C1 the company''s deal is in its brief''s rows');
SELECT ok(public.assistant_tick_brief_data('11111111-1111-1111-1111-111111111111')::text NOT LIKE '%PRIVATE-MARK-183%', 'C2 a private project is not');
SELECT ok(public.assistant_tick_brief_data('11111111-1111-1111-1111-111111111111')::text NOT LIKE '%OTHER-%MARK-183%', 'C3 nothing of another company');
SELECT ok(public.assistant_tick_brief_data('11111111-1111-1111-1111-111111111111')::text NOT LIKE '%PERSONAL-MARK-183%', 'C4 no personal note');
SELECT is(jsonb_array_length(public.assistant_tick_brief_data('11111111-1111-1111-1111-111111111111') -> 'payments'), 1, 'C5 only the company''s own payments');
SELECT is(jsonb_array_length(public.assistant_tick_brief_data('11111111-1111-1111-1111-111111111111') -> 'lastChanges'), 1, 'C6 a last-change time for its one project');
RESET ROLE;

-- ── D. The brief, once a day; the state row for live admins only ─────────────

SET LOCAL ROLE service_role;
SELECT is(public.assistant_tick_save_brief('11111111-1111-1111-1111-111111111111', '{"text":"Daily brief"}', now() - interval '1 hour'), true, 'D1 saved');
SELECT is(public.assistant_tick_save_brief('11111111-1111-1111-1111-111111111111', '{"text":"Again"}', now() - interval '1 hour'), false, 'D2 a second run that day: not saved');
SELECT is(public.assistant_tick_save_brief('11111111-1111-1111-1111-111111111111', '{"text":"Tomorrow"}', now() + interval '1 second'), true, 'D3 the next day: saved');
SELECT throws_ok($$ SELECT public.assistant_tick_save_brief('11111111-1111-1111-1111-111111111111', '{"words":"x"}', now()) $$, '22023'::char(5), NULL, 'D4 a brief without text is refused');
RESET ROLE;
SELECT is((SELECT last_brief ->> 'text' FROM public.workspace_assistant_state WHERE workspace_id = '11111111-1111-1111-1111-111111111111'), 'Tomorrow', 'D5 the last brief is the one saved last');
SELECT is((SELECT count(*)::int FROM public.workspace_assistant_state WHERE workspace_id = '22222222-2222-2222-2222-222222222222'), 0, 'D6 no state row was made for company B');
SELECT public.t183_as('aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa', 'admin');
SET LOCAL ROLE authenticated;
SELECT is((SELECT count(*)::int FROM public.workspace_assistant_state), 1, 'D7 a live admin reads the company''s brief');
RESET ROLE;
SELECT public.t183_as('18300000-0000-0000-0000-000000000001', 'user');
SET LOCAL ROLE authenticated;
SELECT is((SELECT count(*)::int FROM public.workspace_assistant_state), 0, 'D8 a basic user reads none');
RESET ROLE;
SELECT public.t183_as('bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb', 'admin', '22222222-2222-2222-2222-222222222222');
SET LOCAL ROLE authenticated;
SELECT is((SELECT count(*)::int FROM public.workspace_assistant_state), 0, 'D9 another company''s admin reads none');
RESET ROLE;

-- ── E. Tidy ──────────────────────────────────────────────────────────────────

INSERT INTO public.assistant_record (workspace_id, kind, surface, state, created_at) VALUES
  ('11111111-1111-1111-1111-111111111111', 'turn', 'app', 'started', now() - interval '20 minutes'),
  ('11111111-1111-1111-1111-111111111111', 'turn', 'app', 'started', now() - interval '5 minutes'),
  ('11111111-1111-1111-1111-111111111111', 'turn', 'app', 'done', now() - interval '1 hour'),
  ('22222222-2222-2222-2222-222222222222', 'turn', 'app', 'started', now() - interval '1 hour');
SELECT public.t183_as(NULL, NULL);
SET LOCAL ROLE service_role;
SELECT is(public.assistant_tick_tidy('11111111-1111-1111-1111-111111111111'), 1, 'E1 one turn left started over ten minutes is marked');
SELECT is(public.assistant_tick_tidy('11111111-1111-1111-1111-111111111111'), 0, 'E2 safe to run twice');
RESET ROLE;
SELECT is((SELECT count(*)::int FROM public.assistant_record WHERE workspace_id = '11111111-1111-1111-1111-111111111111' AND state = 'failed' AND reason = 'cut_off'), 1, 'E3 marked failed, cut off');
SELECT is((SELECT state FROM public.assistant_record WHERE workspace_id = '22222222-2222-2222-2222-222222222222'), 'started', 'E4 another company''s turn is untouched');
SELECT is((SELECT count(*)::int FROM public.assistant_record WHERE workspace_id = '11111111-1111-1111-1111-111111111111'), 3, 'E5 nothing deleted');

-- ── F. Failing controls (planted here, rolled back) ──────────────────────────

CREATE OR REPLACE FUNCTION public.assistant_tick_claim_reminder(p_workspace uuid, p_reminder uuid) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  UPDATE public.reminders r SET claimed_at = now()
   WHERE r.id = p_reminder AND r.workspace_id = p_workspace AND r.sent_at IS NULL AND r.done_at IS NULL AND r.due_at <= now();
  RETURN FOUND;
END; $$;
UPDATE public.reminders SET sent_at = NULL, claimed_at = now() WHERE id = '18310000-0000-0000-0000-000000000005';
SELECT is(public.assistant_tick_claim_reminder('11111111-1111-1111-1111-111111111111', '18310000-0000-0000-0000-000000000005'), true,
  'F1 control: without "not claimed", a second run claims a claimed reminder (B5 would fail)');

CREATE OR REPLACE FUNCTION public.assistant_tick_claim_reminder(p_workspace uuid, p_reminder uuid) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  UPDATE public.reminders r SET claimed_at = now()
   WHERE r.id = p_reminder AND r.claimed_at IS NULL AND r.sent_at IS NULL AND r.done_at IS NULL AND r.due_at <= now();
  RETURN FOUND;
END; $$;
SELECT is(public.assistant_tick_claim_reminder('11111111-1111-1111-1111-111111111111', '18310000-0000-0000-0000-000000000006'), true,
  'F2 control: without the company clause, another company''s reminder is claimed (B13 would fail)');

CREATE OR REPLACE FUNCTION public.assistant_tick_save_brief(p_workspace uuid, p_brief jsonb, p_since timestamptz) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  INSERT INTO public.workspace_assistant_state AS s (workspace_id, last_brief, last_brief_at) VALUES (p_workspace, p_brief, now())
  ON CONFLICT (workspace_id) DO UPDATE SET last_brief = EXCLUDED.last_brief, last_brief_at = EXCLUDED.last_brief_at;
  RETURN FOUND;
END; $$;
SELECT is(public.assistant_tick_save_brief('11111111-1111-1111-1111-111111111111', '{"text":"x"}', now() - interval '1 hour'), true,
  'F3 control: without the once-a-day clause, a second brief that day is saved (D2 would fail)');

CREATE OR REPLACE FUNCTION public.assistant_tick_tidy(p_workspace uuid) RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE v_n integer;
BEGIN
  UPDATE public.assistant_record r SET state = 'failed', reason = 'cut_off'
   WHERE r.kind = 'turn' AND r.state = 'started' AND r.created_at < now() - interval '10 minutes';
  GET DIAGNOSTICS v_n = ROW_COUNT;
  RETURN v_n;
END; $$;
SELECT is(public.assistant_tick_tidy('11111111-1111-1111-1111-111111111111'), 1,
  'F4 control: without the company clause, tidy marks another company''s turn (E4 would fail)');

CREATE OR REPLACE FUNCTION public.assistant_tick_due_reminders(p_workspace uuid)
RETURNS TABLE (id uuid, user_id uuid, body text, due_at timestamptz, project_id uuid, client_id uuid)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
#variable_conflict use_column
BEGIN
  RETURN QUERY SELECT r.id, r.user_id, r.body, r.due_at, r.project_id, r.client_id FROM public.reminders r
   WHERE r.workspace_id = p_workspace AND r.due_at <= now() AND r.done_at IS NULL AND r.sent_at IS NULL AND r.claimed_at IS NULL;
END; $$;
SELECT ok('18310000-0000-0000-0000-000000000007'::uuid IN (SELECT id FROM public.assistant_tick_due_reminders('11111111-1111-1111-1111-111111111111')),
  'F5 control: without the active-member join, a leaver''s reminder is due (B3 would fail)');

GRANT EXECUTE ON FUNCTION public.assistant_tick_tidy(uuid) TO authenticated;
SELECT isnt((SELECT count(*)::int FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
              WHERE n.nspname = 'public' AND p.proname LIKE 'assistant\_tick\_%' AND has_function_privilege('authenticated', p.oid, 'EXECUTE')), 0,
  'F6 control: one grant widened is seen (A2 would fail)');

SELECT * FROM finish();
ROLLBACK;
