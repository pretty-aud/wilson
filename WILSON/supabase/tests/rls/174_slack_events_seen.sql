-- =============================================================================
-- 174_slack_events_seen.sql: a Slack event is taken once (0162).
--
-- A. The table is the server's alone: row security on and forced, zero
--    policies, no client privilege.
-- B. slack_event_claim: true the first time an event id arrives for a
--    company, false every time after (Slack's retries and a replayed request
--    run nothing twice); the same id from another company is that company's
--    own; ids older than two days are cleared by the next claim, younger
--    ones kept; an id of the wrong shape is refused; the server's alone.
-- C. Planted control, last: a claim that forgets what it took says true to
--    a replay, so B's probe can see a presence.
-- =============================================================================

BEGIN;
SELECT plan(13);

SELECT * FROM tests.rls_setup();

-- ── A. Server only ──────────────────────────────────────────────────────────

SELECT has_table('public', 'slack_events_seen', 'slack_events_seen exists');
SELECT ok((SELECT relrowsecurity AND relforcerowsecurity FROM pg_class WHERE oid = 'public.slack_events_seen'::regclass),
  'row security is on AND forced');
SELECT is((SELECT count(*)::int FROM pg_policies WHERE schemaname = 'public' AND tablename = 'slack_events_seen'),
  0, 'ZERO policies');
SELECT ok(
  NOT has_table_privilege('authenticated', 'public.slack_events_seen', 'SELECT')
  AND NOT has_table_privilege('authenticated', 'public.slack_events_seen', 'INSERT')
  AND NOT has_table_privilege('anon', 'public.slack_events_seen', 'SELECT')
  AND NOT has_function_privilege('authenticated', 'public.slack_event_claim(uuid, text)', 'EXECUTE')
  AND NOT has_function_privilege('anon', 'public.slack_event_claim(uuid, text)', 'EXECUTE')
  AND has_function_privilege('service_role', 'public.slack_event_claim(uuid, text)', 'EXECUTE'),
  'no client role reads, writes or claims');

-- ── B. slack_event_claim ────────────────────────────────────────────────────

SELECT is(public.slack_event_claim('11111111-1111-1111-1111-111111111111', 'Ev0ACME0001'), true,
  'the first delivery of an event is taken');
SELECT is(public.slack_event_claim('11111111-1111-1111-1111-111111111111', 'Ev0ACME0001'), false,
  'the same event again (a retry, or a replayed request) is not');
SELECT is(public.slack_event_claim('11111111-1111-1111-1111-111111111111', 'Ev0ACME0001'), false,
  'nor a third time');
SELECT is(public.slack_event_claim('22222222-2222-2222-2222-222222222222', 'Ev0ACME0001'), true,
  'the same id from another company is that company''s own');

INSERT INTO public.slack_events_seen (workspace_id, event_id, received_at)
VALUES ('11111111-1111-1111-1111-111111111111', 'Ev0ACMEOLD', now() - interval '3 days'),
       ('11111111-1111-1111-1111-111111111111', 'Ev0ACMEDAY', now() - interval '47 hours'),
       ('11111111-1111-1111-1111-111111111111', 'Ev0ACMEJUST', now() - interval '49 hours'),
       ('22222222-2222-2222-2222-222222222222', 'Ev0BILLOLD', now() - interval '3 days');
SELECT is(public.slack_event_claim('11111111-1111-1111-1111-111111111111', 'Ev0ACME0002'), true,
  'a new event is taken');
SELECT is((SELECT string_agg(event_id, ' ' ORDER BY event_id) FROM public.slack_events_seen
            WHERE workspace_id = '11111111-1111-1111-1111-111111111111'),
  'Ev0ACME0001 Ev0ACME0002 Ev0ACMEDAY', 'and the company''s ids older than two days are cleared (49 hours), one of 47 hours kept');
SELECT is((SELECT count(*)::int FROM public.slack_events_seen WHERE event_id = 'Ev0BILLOLD'), 1,
  'another company''s rows are its own claims'' to clear');
SELECT throws_ok($$SELECT public.slack_event_claim('11111111-1111-1111-1111-111111111111', 'not an id!')$$,
  '23514'::char(5), NULL, 'an event id of the wrong shape is refused');

-- ── C. Planted control (last) ───────────────────────────────────────────────

CREATE OR REPLACE FUNCTION public.slack_event_claim(p_workspace uuid, p_event_id text)
RETURNS boolean LANGUAGE plpgsql VOLATILE SET search_path = public AS $f$
BEGIN
  INSERT INTO public.slack_events_seen (workspace_id, event_id) VALUES (p_workspace, p_event_id)
  ON CONFLICT (workspace_id, event_id) DO NOTHING;
  RETURN true;
END $f$;
SELECT is(public.slack_event_claim('11111111-1111-1111-1111-111111111111', 'Ev0ACME0001'), true,
  'control: a claim that does not say whether it took the row lets a replay run again');

SELECT * FROM finish();
ROLLBACK;
