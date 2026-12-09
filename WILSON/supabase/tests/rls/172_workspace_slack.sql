-- =============================================================================
-- 172_workspace_slack.sql: a company's Slack connection and its sealed
-- secrets (0162). Also covers workspace_slack_secrets (CI's COVERED_BY).
--
-- A. Both tables are the server's alone: row security on and forced, zero
--    policies, no privilege for a client role. A signed-in admin of the
--    company is refused outright (42501), never shown an empty table.
-- B. Their shapes: a Slack workspace belongs to one company (team_id UNIQUE);
--    a sealed value and its hint come together; a hint is never long enough
--    to be the secret; a ciphertext is never short enough to be a plain one.
-- C. A company's rows go with the company.
-- D. slack_note_delivery: the card's stamps. Same kind again within a minute
--    writes nothing (a flood of forged requests must not hold the row); a
--    change of kind is written at once; the server's alone.
-- (Mid-file person changes de-authenticate with a claims reset and RESET ROLE:
-- the tests schema is the runner's, not callable as authenticated.)
-- E. Planted controls, last: with a SELECT grant and an open policy the
--    admin's probe of A would read the sealed token, so that probe is not
--    vacuous; and a stamp function without its minute rule rewrites.
-- =============================================================================

BEGIN;
SELECT plan(29);

SELECT * FROM tests.rls_setup();

INSERT INTO public.workspace_slack (workspace_id, team_id, team_name, bot_user_id, enabled)
VALUES ('11111111-1111-1111-1111-111111111111', 'T0ACME', 'Acme Studio', 'U0WILSON', true);
INSERT INTO public.workspace_slack_secrets (workspace_id, bot_token_ciphertext, bot_token_hint,
                                            signing_secret_ciphertext, signing_secret_hint)
VALUES ('11111111-1111-1111-1111-111111111111', repeat('c', 40), 'a1b2', repeat('d', 40), '9f2c');

-- ── A. Server only ──────────────────────────────────────────────────────────

SELECT has_table('public', 'workspace_slack', 'workspace_slack exists');
SELECT has_table('public', 'workspace_slack_secrets', 'workspace_slack_secrets exists');

SELECT ok(
  (SELECT bool_and(relrowsecurity AND relforcerowsecurity) FROM pg_class
    WHERE oid IN ('public.workspace_slack'::regclass, 'public.workspace_slack_secrets'::regclass)),
  'row security is on AND forced on both');

SELECT is(
  (SELECT count(*)::int FROM pg_policies
    WHERE schemaname = 'public' AND tablename IN ('workspace_slack', 'workspace_slack_secrets')),
  0, 'ZERO policies on both: no client path to a secret or to the card''s facts');

SELECT ok(
  NOT has_table_privilege('authenticated', 'public.workspace_slack_secrets', 'SELECT')
  AND NOT has_table_privilege('authenticated', 'public.workspace_slack_secrets', 'INSERT')
  AND NOT has_table_privilege('authenticated', 'public.workspace_slack_secrets', 'UPDATE')
  AND NOT has_table_privilege('authenticated', 'public.workspace_slack_secrets', 'DELETE')
  AND NOT has_table_privilege('anon', 'public.workspace_slack_secrets', 'SELECT'),
  'no client role holds a privilege on the secrets');

SELECT ok(
  NOT has_table_privilege('authenticated', 'public.workspace_slack', 'SELECT')
  AND NOT has_table_privilege('authenticated', 'public.workspace_slack', 'INSERT')
  AND NOT has_table_privilege('authenticated', 'public.workspace_slack', 'UPDATE')
  AND NOT has_table_privilege('authenticated', 'public.workspace_slack', 'DELETE')
  AND NOT has_table_privilege('anon', 'public.workspace_slack', 'SELECT'),
  'no client role holds a privilege on the connection');

SELECT set_config('request.jwt.claims', '', true);
RESET ROLE;
SELECT tests.login_as('aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa', '11111111-1111-1111-1111-111111111111');
SELECT throws_ok($$SELECT bot_token_ciphertext FROM public.workspace_slack_secrets$$,
  '42501'::char(5), NULL, 'a live admin of the company is refused the sealed secrets');
SELECT throws_ok($$SELECT team_id FROM public.workspace_slack$$,
  '42501'::char(5), NULL, 'a live admin of the company is refused the connection row (the card reads it through the server)');
SELECT throws_ok($$UPDATE public.workspace_slack SET enabled = false$$,
  '42501'::char(5), NULL, 'and cannot flip the switch by hand');
SELECT set_config('request.jwt.claims', '', true);
RESET ROLE;

-- ── B. Shapes ───────────────────────────────────────────────────────────────

SELECT throws_ok(
  $$INSERT INTO public.workspace_slack (workspace_id, team_id) VALUES ('22222222-2222-2222-2222-222222222222', 'T0ACME')$$,
  '23505'::char(5), NULL, 'one Slack workspace belongs to one company: a second company is refused the same team');
SELECT throws_ok(
  $$INSERT INTO public.workspace_slack (workspace_id, team_id) VALUES ('22222222-2222-2222-2222-222222222222', 't0acme')$$,
  '23514'::char(5), NULL, 'a team id not of Slack''s shape is refused');
SELECT lives_ok(
  $$INSERT INTO public.workspace_slack (workspace_id) VALUES ('22222222-2222-2222-2222-222222222222')$$,
  'a company with no Slack workspace yet may have a row (several such rows never clash)');
SELECT throws_ok(
  $$INSERT INTO public.workspace_slack_secrets (workspace_id, bot_token_ciphertext) VALUES ('22222222-2222-2222-2222-222222222222', repeat('c', 40))$$,
  '23514'::char(5), NULL, 'a sealed token without its hint is refused');
SELECT throws_ok(
  $$INSERT INTO public.workspace_slack_secrets (workspace_id, signing_secret_ciphertext, signing_secret_hint) VALUES ('22222222-2222-2222-2222-222222222222', repeat('d', 40), repeat('h', 13))$$,
  '23514'::char(5), NULL, 'a 13-character hint is refused: a hint that long is leakage');
SELECT throws_ok(
  $$INSERT INTO public.workspace_slack_secrets (workspace_id, bot_token_ciphertext, bot_token_hint) VALUES ('22222222-2222-2222-2222-222222222222', 'xoxb-short', 'hort')$$,
  '23514'::char(5), NULL, 'a value too short to be an envelope is refused');

-- ── C. With the company ─────────────────────────────────────────────────────

INSERT INTO public.workspaces (id, name, slug) VALUES ('a7172000-0000-0000-0000-000000000001', 'Zenith Throwaway', 'zenith-throwaway-172');
INSERT INTO public.workspace_slack (workspace_id, team_id) VALUES ('a7172000-0000-0000-0000-000000000001', 'T0ZENITH');
INSERT INTO public.workspace_slack_secrets (workspace_id, bot_token_ciphertext, bot_token_hint)
VALUES ('a7172000-0000-0000-0000-000000000001', repeat('z', 40), 'zz12');
DELETE FROM public.workspaces WHERE id = 'a7172000-0000-0000-0000-000000000001';
SELECT is(
  (SELECT count(*)::int FROM public.workspace_slack WHERE workspace_id = 'a7172000-0000-0000-0000-000000000001')
  + (SELECT count(*)::int FROM public.workspace_slack_secrets WHERE workspace_id = 'a7172000-0000-0000-0000-000000000001'),
  0, 'a company''s Slack rows go with the company');

-- ── D. slack_note_delivery ──────────────────────────────────────────────────

SELECT ok(
  NOT has_function_privilege('authenticated', 'public.slack_note_delivery(uuid, boolean)', 'EXECUTE')
  AND NOT has_function_privilege('anon', 'public.slack_note_delivery(uuid, boolean)', 'EXECUTE')
  AND has_function_privilege('service_role', 'public.slack_note_delivery(uuid, boolean)', 'EXECUTE'),
  'the stamps are the server''s to write');

SELECT public.slack_note_delivery('11111111-1111-1111-1111-111111111111', true);
SELECT is((SELECT last_delivery_at FROM public.workspace_slack WHERE workspace_id = '11111111-1111-1111-1111-111111111111'),
  now(), 'a first right delivery is stamped');

UPDATE public.workspace_slack SET last_delivery_at = now() - interval '30 seconds', last_refused_at = NULL
 WHERE workspace_id = '11111111-1111-1111-1111-111111111111';
SELECT public.slack_note_delivery('11111111-1111-1111-1111-111111111111', true);
SELECT is((SELECT last_delivery_at FROM public.workspace_slack WHERE workspace_id = '11111111-1111-1111-1111-111111111111'),
  now() - interval '30 seconds', 'another right delivery within the minute writes nothing');

UPDATE public.workspace_slack SET last_delivery_at = now() - interval '2 minutes'
 WHERE workspace_id = '11111111-1111-1111-1111-111111111111';
SELECT public.slack_note_delivery('11111111-1111-1111-1111-111111111111', true);
SELECT is((SELECT last_delivery_at FROM public.workspace_slack WHERE workspace_id = '11111111-1111-1111-1111-111111111111'),
  now(), 'a right delivery after the minute is stamped again');

UPDATE public.workspace_slack SET last_delivery_at = now() - interval '40 seconds', last_refused_at = NULL
 WHERE workspace_id = '11111111-1111-1111-1111-111111111111';
SELECT public.slack_note_delivery('11111111-1111-1111-1111-111111111111', false);
SELECT is((SELECT last_refused_at FROM public.workspace_slack WHERE workspace_id = '11111111-1111-1111-1111-111111111111'),
  now(), 'a refused delivery is stamped at once, though a right one came 40 seconds before');
SELECT is((SELECT last_delivery_at FROM public.workspace_slack WHERE workspace_id = '11111111-1111-1111-1111-111111111111'),
  now() - interval '40 seconds', 'and the right one''s stamp is left as it was');

UPDATE public.workspace_slack SET last_refused_at = now() - interval '30 seconds', last_delivery_at = now() - interval '5 minutes'
 WHERE workspace_id = '11111111-1111-1111-1111-111111111111';
SELECT public.slack_note_delivery('11111111-1111-1111-1111-111111111111', false);
SELECT is((SELECT last_refused_at FROM public.workspace_slack WHERE workspace_id = '11111111-1111-1111-1111-111111111111'),
  now() - interval '30 seconds', 'another refused delivery within the minute writes nothing');

UPDATE public.workspace_slack SET last_refused_at = now() - interval '10 seconds', last_delivery_at = now() - interval '40 seconds'
 WHERE workspace_id = '11111111-1111-1111-1111-111111111111';
SELECT public.slack_note_delivery('11111111-1111-1111-1111-111111111111', true);
SELECT is((SELECT last_delivery_at FROM public.workspace_slack WHERE workspace_id = '11111111-1111-1111-1111-111111111111'),
  now(), 'a right delivery after a refused one is stamped at once (the line stops saying refusing)');

SELECT public.slack_note_delivery('22222222-2222-2222-2222-222222222222', false);
SELECT is((SELECT last_refused_at FROM public.workspace_slack WHERE workspace_id = '22222222-2222-2222-2222-222222222222'),
  now(), 'each company''s stamps are its own');
SELECT ok(
  (SELECT last_refused_at FROM public.workspace_slack WHERE workspace_id = '11111111-1111-1111-1111-111111111111')
    = now() - interval '10 seconds',
  'and another company''s refusal touched nothing here');

-- ── E. Planted controls (last: they rewrite what A and D probe) ─────────────

GRANT SELECT ON public.workspace_slack_secrets TO authenticated;
SELECT set_config('request.jwt.claims', '', true);
RESET ROLE;
SELECT tests.login_as('aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa', '11111111-1111-1111-1111-111111111111');
SELECT is((SELECT count(*)::int FROM public.workspace_slack_secrets), 0,
  'control: with SELECT granted the refusal of A is gone, and forced row security with zero policies still shows nothing');
SELECT set_config('request.jwt.claims', '', true);
RESET ROLE;
CREATE POLICY t172_open ON public.workspace_slack_secrets FOR SELECT TO authenticated USING (true);
SELECT set_config('request.jwt.claims', '', true);
RESET ROLE;
SELECT tests.login_as('aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa', '11111111-1111-1111-1111-111111111111');
SELECT is((SELECT bot_token_hint FROM public.workspace_slack_secrets WHERE workspace_id = '11111111-1111-1111-1111-111111111111'),
  'a1b2', 'control: with a grant AND an open policy the admin reads the sealed row, so A''s probes can see a presence');
SELECT set_config('request.jwt.claims', '', true);
RESET ROLE;
DROP POLICY t172_open ON public.workspace_slack_secrets;
REVOKE SELECT ON public.workspace_slack_secrets FROM authenticated;

CREATE OR REPLACE FUNCTION public.slack_note_delivery(p_workspace uuid, p_ok boolean)
RETURNS void LANGUAGE sql VOLATILE SET search_path = public AS $f$
  UPDATE public.workspace_slack s
     SET last_delivery_at = CASE WHEN p_ok THEN now() ELSE s.last_delivery_at END,
         last_refused_at  = CASE WHEN p_ok THEN s.last_refused_at ELSE now() END
   WHERE s.workspace_id = p_workspace;
$f$;
UPDATE public.workspace_slack SET last_delivery_at = now() - interval '30 seconds', last_refused_at = NULL
 WHERE workspace_id = '11111111-1111-1111-1111-111111111111';
SELECT public.slack_note_delivery('11111111-1111-1111-1111-111111111111', true);
SELECT is((SELECT last_delivery_at FROM public.workspace_slack WHERE workspace_id = '11111111-1111-1111-1111-111111111111'),
  now(), 'control: without the minute rule the second right delivery IS written, so D''s probe can see a presence');

SELECT * FROM finish();
ROLLBACK;
