-- =============================================================================
-- 173_slack_identities.sql: who a Slack person is in WILSON (0162).
--
-- A. The links are the server's alone: row security on and forced, zero
--    policies, no client privilege.
-- B. Their shape: an admin's link is confirmed at once; a link is never both
--    confirmed and declined; one live Slack account per WILSON account in a
--    Slack workspace; only a member of the company can be linked; leaving the
--    company removes the link.
-- C. slack_match_members: the email match. Ignores capitals and outer spaces;
--    never matches an unconfirmed, deleted or banned account, a deactivated
--    member, a member of another company, two accounts with one email, or an
--    address WILSON synthesized; a person in two companies matches in each.
-- D. assistant_claims_for: the claims a Slack turn runs under. Only for a
--    CONFIRMED link, with Slack switched on, in the company's connected Slack
--    workspace, for a live member; the role read live (a demoted admin is a
--    user at once); aal1 always; never the operator flag.
-- E. slack_identity_mine / slack_identity_answer: a person sees and answers
--    only their own proposal, in their current company, while active; a no
--    is final.
-- F. Planted controls, last: each guard of D and E removed in turn, and the
--    probe that pins it gives the other answer.
--
-- Mid-file person changes de-authenticate with claims '{}' and RESET ROLE: the
-- tests schema is the runner's, and the membership triggers this suite fires
-- as postgres parse the claims, which an empty string is not.
-- =============================================================================

BEGIN;
SELECT plan(67);

SELECT * FROM tests.rls_setup();

-- People (made up). Acme is ws A (11111111...), Billboard ws B (22222222...).
INSERT INTO auth.users (id, email, encrypted_password, email_confirmed_at, deleted_at, banned_until,
                        raw_app_meta_data, raw_user_meta_data, aud, role,
                        instance_id, created_at, updated_at)
SELECT u.id, u.email, crypt('testpw', gen_salt('bf')), u.confirmed, u.deleted, u.banned,
       '{"provider":"email","providers":["email"]}'::jsonb, '{}'::jsonb,
       'authenticated', 'authenticated', '00000000-0000-0000-0000-000000000000', now(), now()
  FROM (VALUES
    ('a7173000-0000-0000-0000-000000000001'::uuid, 'sam@acme.test',              now(), NULL::timestamptz, NULL::timestamptz),
    ('a7173000-0000-0000-0000-000000000002'::uuid, 'dana.k@acme.test',           now(), NULL, NULL),
    ('a7173000-0000-0000-0000-000000000003'::uuid, 'lee@acme.test',              now(), NULL, NULL),
    ('a7173000-0000-0000-0000-000000000004'::uuid, 'kim@billboard.test',         now(), NULL, NULL),
    ('a7173000-0000-0000-0000-000000000005'::uuid, 'una@acme.test',              NULL,  NULL, NULL),
    ('a7173000-0000-0000-0000-000000000006'::uuid, 'Twin@acme.test',             now(), NULL, NULL),
    ('a7173000-0000-0000-0000-000000000007'::uuid, 'twin@acme.test',             now(), NULL, NULL),
    ('a7173000-0000-0000-0000-000000000008'::uuid, 'wilson.11111111.synth@mail.petalstudios.co', now(), NULL, NULL),
    ('a7173000-0000-0000-0000-000000000009'::uuid, 'gone@acme.test',             now(), now(), NULL),
    ('a7173000-0000-0000-0000-00000000000a'::uuid, 'ban@acme.test',              now(), NULL, now() + interval '1 day'),
    ('a7173000-0000-0000-0000-00000000000b'::uuid, 'multi@acme.test',            now(), NULL, NULL),
    ('a7173000-0000-0000-0000-00000000000c'::uuid, 'tmp@acme.test',              now(), NULL, NULL),
    ('a7173000-0000-0000-0000-00000000000d'::uuid, 'ada.acme@wilson.invalid',    now(), NULL, NULL),
    ('a7173000-0000-0000-0000-00000000000e'::uuid, 'rae@acme.test',              now(), NULL, NULL)
  ) u(id, email, confirmed, deleted, banned)
ON CONFLICT (id) DO NOTHING;

INSERT INTO public.workspace_members (workspace_id, user_id, app_role, username, display_name, is_active)
VALUES
  ('11111111-1111-1111-1111-111111111111', 'a7173000-0000-0000-0000-000000000001', 'admin', 'sam173',   'Sam',   true),
  ('11111111-1111-1111-1111-111111111111', 'a7173000-0000-0000-0000-000000000002', 'user',  'dana173',  'Dana',  true),
  ('11111111-1111-1111-1111-111111111111', 'a7173000-0000-0000-0000-000000000003', 'user',  'lee173',   'Lee',   false),
  ('11111111-1111-1111-1111-111111111111', 'a7173000-0000-0000-0000-000000000005', 'user',  'una173',   'Una',   true),
  ('11111111-1111-1111-1111-111111111111', 'a7173000-0000-0000-0000-000000000006', 'user',  'twin1173', 'Twin1', true),
  ('11111111-1111-1111-1111-111111111111', 'a7173000-0000-0000-0000-000000000007', 'user',  'twin2173', 'Twin2', true),
  ('11111111-1111-1111-1111-111111111111', 'a7173000-0000-0000-0000-000000000008', 'user',  'synth173', 'Synth', true),
  ('11111111-1111-1111-1111-111111111111', 'a7173000-0000-0000-0000-000000000009', 'user',  'gone173',  'Gone',  true),
  ('11111111-1111-1111-1111-111111111111', 'a7173000-0000-0000-0000-00000000000a', 'user',  'ban173',   'Ban',   true),
  ('11111111-1111-1111-1111-111111111111', 'a7173000-0000-0000-0000-00000000000b', 'user',  'multi173', 'Multi', true),
  ('11111111-1111-1111-1111-111111111111', 'a7173000-0000-0000-0000-00000000000c', 'user',  'tmp173',   'Tmp',   true),
  ('11111111-1111-1111-1111-111111111111', 'a7173000-0000-0000-0000-00000000000d', 'admin', 'ada173',   'Ada',   true),
  ('11111111-1111-1111-1111-111111111111', 'a7173000-0000-0000-0000-00000000000e', 'user',  'rae173',   'Rae',   true),
  ('22222222-2222-2222-2222-222222222222', 'a7173000-0000-0000-0000-000000000003', 'user',  'lee173',   'Lee',   true),
  ('22222222-2222-2222-2222-222222222222', 'a7173000-0000-0000-0000-000000000004', 'user',  'kim173',   'Kim',   true),
  ('22222222-2222-2222-2222-222222222222', 'a7173000-0000-0000-0000-00000000000b', 'user',  'multi173', 'Multi', true)
ON CONFLICT (workspace_id, user_id) DO UPDATE SET is_active = EXCLUDED.is_active, app_role = EXCLUDED.app_role;

INSERT INTO public.workspace_slack (workspace_id, team_id, team_name, bot_user_id, enabled)
VALUES ('11111111-1111-1111-1111-111111111111', 'T0ACME', 'Acme Studio', 'U0WILSONA', true),
       ('22222222-2222-2222-2222-222222222222', 'T0BILL', 'Billboard', 'U0WILSONB', true);

INSERT INTO public.slack_identities (workspace_id, team_id, slack_user_id, user_id, via, confirmed_at)
VALUES
  ('11111111-1111-1111-1111-111111111111', 'T0ACME', 'U0SAM',   'a7173000-0000-0000-0000-000000000001', 'admin', now()),
  ('11111111-1111-1111-1111-111111111111', 'T0ACME', 'U0DANA',  'a7173000-0000-0000-0000-000000000002', 'email', NULL),
  ('11111111-1111-1111-1111-111111111111', 'T0ACME', 'U0LEE',   'a7173000-0000-0000-0000-000000000003', 'admin', now()),
  ('11111111-1111-1111-1111-111111111111', 'T0ACME', 'U0MULTI', 'a7173000-0000-0000-0000-00000000000b', 'admin', now()),
  ('11111111-1111-1111-1111-111111111111', 'T0ACME', 'U0TWIN',  'a7173000-0000-0000-0000-000000000006', 'email', NULL),
  ('11111111-1111-1111-1111-111111111111', 'T0ACME', 'U0SYNTH', 'a7173000-0000-0000-0000-000000000008', 'email', NULL),
  ('22222222-2222-2222-2222-222222222222', 'T0BILL', 'U0KIM',   'a7173000-0000-0000-0000-000000000004', 'admin', now());

-- ── A. Server only ──────────────────────────────────────────────────────────

SELECT has_table('public', 'slack_identities', 'slack_identities exists');
SELECT ok((SELECT relrowsecurity AND relforcerowsecurity FROM pg_class WHERE oid = 'public.slack_identities'::regclass),
  'row security is on AND forced');
SELECT is((SELECT count(*)::int FROM pg_policies WHERE schemaname = 'public' AND tablename = 'slack_identities'),
  0, 'ZERO policies: no client reads or writes a link directly');
SELECT ok(
  NOT has_table_privilege('authenticated', 'public.slack_identities', 'SELECT')
  AND NOT has_table_privilege('authenticated', 'public.slack_identities', 'INSERT')
  AND NOT has_table_privilege('authenticated', 'public.slack_identities', 'UPDATE')
  AND NOT has_table_privilege('authenticated', 'public.slack_identities', 'DELETE')
  AND NOT has_table_privilege('anon', 'public.slack_identities', 'SELECT'),
  'no client role holds a privilege on it');
SELECT set_config('request.jwt.claims', '{}', true);
RESET ROLE;
SELECT tests.login_as('a7173000-0000-0000-0000-000000000002', '11111111-1111-1111-1111-111111111111');
SELECT throws_ok($$UPDATE public.slack_identities SET confirmed_at = now() WHERE slack_user_id = 'U0DANA'$$,
  '42501'::char(5), NULL, 'a person cannot confirm their own proposal by hand: only through slack_identity_answer');
SELECT set_config('request.jwt.claims', '{}', true);
RESET ROLE;

-- ── B. Shape ────────────────────────────────────────────────────────────────

SELECT throws_ok(
  $$INSERT INTO public.slack_identities (workspace_id, team_id, slack_user_id, user_id, via) VALUES ('11111111-1111-1111-1111-111111111111', 'T0ACME', 'U0UNA', 'a7173000-0000-0000-0000-000000000005', 'admin')$$,
  '23514'::char(5), NULL, 'an admin''s link is confirmed at once: an unconfirmed admin link is refused');
SELECT throws_ok(
  $$INSERT INTO public.slack_identities (workspace_id, team_id, slack_user_id, user_id, via, confirmed_at, declined_at) VALUES ('11111111-1111-1111-1111-111111111111', 'T0ACME', 'U0UNA', 'a7173000-0000-0000-0000-000000000005', 'email', now(), now())$$,
  '23514'::char(5), NULL, 'a link is never both confirmed and declined');
SELECT throws_ok(
  $$INSERT INTO public.slack_identities (workspace_id, team_id, slack_user_id, user_id, via, confirmed_at) VALUES ('11111111-1111-1111-1111-111111111111', 'T0ACME', 'U0SAMTWO', 'a7173000-0000-0000-0000-000000000001', 'admin', now())$$,
  '23505'::char(5), NULL, 'one live Slack account per WILSON account in a Slack workspace');
SELECT throws_ok(
  $$INSERT INTO public.slack_identities (workspace_id, team_id, slack_user_id, user_id, via, confirmed_at) VALUES ('11111111-1111-1111-1111-111111111111', 'T0ACME', 'U0KIMA', 'a7173000-0000-0000-0000-000000000004', 'admin', now())$$,
  '23503'::char(5), NULL, 'only a member of the company can be linked (Kim is Billboard''s)');
INSERT INTO public.slack_identities (workspace_id, team_id, slack_user_id, user_id, via, confirmed_at)
VALUES ('11111111-1111-1111-1111-111111111111', 'T0ACME', 'U0TMP', 'a7173000-0000-0000-0000-00000000000c', 'admin', now());
DELETE FROM public.workspace_members WHERE workspace_id = '11111111-1111-1111-1111-111111111111' AND user_id = 'a7173000-0000-0000-0000-00000000000c';
SELECT is((SELECT count(*)::int FROM public.slack_identities WHERE slack_user_id = 'U0TMP'), 0,
  'leaving the company removes the link');

-- ── C. slack_match_members ──────────────────────────────────────────────────

-- One Slack person asked at a time, through the batch function itself.
CREATE FUNCTION public.t173_match(p_ws uuid, p_email text) RETURNS uuid LANGUAGE sql AS $f$
  SELECT m.user_id FROM public.slack_match_members(p_ws,
    jsonb_build_array(jsonb_build_object('slack', 'U0ASKER', 'email', p_email))) m
$f$;

SELECT ok(
  NOT has_function_privilege('authenticated', 'public.slack_match_members(uuid, jsonb)', 'EXECUTE')
  AND NOT has_function_privilege('anon', 'public.slack_match_members(uuid, jsonb)', 'EXECUTE')
  AND has_function_privilege('service_role', 'public.slack_match_members(uuid, jsonb)', 'EXECUTE'),
  'the email match is the server''s alone (it reads sign-in emails)');
SELECT is(public.t173_match('11111111-1111-1111-1111-111111111111', 'dana.k@acme.test'),
  'a7173000-0000-0000-0000-000000000002'::uuid, 'a confirmed email of one active member matches');
SELECT is(public.t173_match('11111111-1111-1111-1111-111111111111', '  DANA.K@Acme.TEST '),
  'a7173000-0000-0000-0000-000000000002'::uuid, 'capitals and outer spaces are ignored');
SELECT ok(public.t173_match('11111111-1111-1111-1111-111111111111', 'una@acme.test') IS NULL,
  'an account whose email was never confirmed never matches');
SELECT ok(public.t173_match('11111111-1111-1111-1111-111111111111', 'lee@acme.test') IS NULL,
  'a deactivated member never matches');
SELECT ok(public.t173_match('11111111-1111-1111-1111-111111111111', 'kim@billboard.test') IS NULL,
  'a member of another company never matches here');
SELECT is(public.t173_match('22222222-2222-2222-2222-222222222222', 'lee@acme.test'),
  'a7173000-0000-0000-0000-000000000003'::uuid, 'the same person matches where they ARE active');
SELECT ok(public.t173_match('11111111-1111-1111-1111-111111111111', 'twin@acme.test') IS NULL,
  'two accounts with one email (differing by capitals) match nobody');
SELECT ok(public.t173_match('11111111-1111-1111-1111-111111111111', 'wilson.11111111.synth@mail.petalstudios.co') IS NULL,
  'an address WILSON synthesized never matches, though it is confirmed');
SELECT ok(public.t173_match('11111111-1111-1111-1111-111111111111', 'ada.acme@wilson.invalid') IS NULL,
  'the operator console''s synthesized domain never matches either');
SELECT is(
  (SELECT count(*)::int FROM public.slack_match_members('11111111-1111-1111-1111-111111111111',
     '[{"slack": "U0DANA", "email": "dana.k@acme.test"}, {"slack": "U0DANATWO", "email": " Dana.K@acme.test"}]'::jsonb)),
  0, 'one member matched by two Slack people is proposed to neither');
SELECT ok(public.t173_match('11111111-1111-1111-1111-111111111111', 'gone@acme.test') IS NULL,
  'a deleted account never matches');
SELECT ok(public.t173_match('11111111-1111-1111-1111-111111111111', 'ban@acme.test') IS NULL,
  'a banned account never matches');
SELECT ok(public.t173_match('11111111-1111-1111-1111-111111111111', 'not an email') IS NULL
          AND public.t173_match('11111111-1111-1111-1111-111111111111', NULL) IS NULL
          AND public.t173_match(NULL, 'dana.k@acme.test') IS NULL,
  'nothing matches without an email of a sane shape and a company');
SELECT ok(public.t173_match('11111111-1111-1111-1111-111111111111', 'multi@acme.test') = 'a7173000-0000-0000-0000-00000000000b'::uuid
          AND public.t173_match('22222222-2222-2222-2222-222222222222', 'multi@acme.test') = 'a7173000-0000-0000-0000-00000000000b'::uuid,
  'a person in two companies matches in each, each company asking for itself');

SELECT is(
  (SELECT string_agg(m.slack_user_id || '=' || m.user_id::text, ' ' ORDER BY m.slack_user_id)
     FROM public.slack_match_members('11111111-1111-1111-1111-111111111111', '[
       {"slack": "U0DANA", "email": "dana.k@acme.test"},
       {"slack": "U0UNA", "email": "una@acme.test"},
       {"slack": "U0TWIN", "email": "twin@acme.test"},
       {"slack": "U0MULTI", "email": "Multi@Acme.test"},
       {"slack": "not-a-slack-id", "email": "sam@acme.test"}]'::jsonb) m),
  'U0DANA=a7173000-0000-0000-0000-000000000002 U0MULTI=a7173000-0000-0000-0000-00000000000b',
  'many at once: each Slack person answered for alone, the unmatched and the malformed left out');
SELECT throws_ok(
  $$SELECT * FROM public.slack_match_members('11111111-1111-1111-1111-111111111111',
      (SELECT jsonb_agg(jsonb_build_object('slack', 'U0P' || g, 'email', 'p' || g || '@acme.test')) FROM generate_series(1, 2001) g))$$,
  '22023'::char(5), NULL, 'at most 2,000 people a call');

-- ── D. assistant_claims_for ─────────────────────────────────────────────────

SELECT ok(
  NOT has_function_privilege('authenticated', 'public.assistant_claims_for(uuid, uuid)', 'EXECUTE')
  AND NOT has_function_privilege('anon', 'public.assistant_claims_for(uuid, uuid)', 'EXECUTE')
  AND has_function_privilege('service_role', 'public.assistant_claims_for(uuid, uuid)', 'EXECUTE'),
  'only the server may make a person''s claims');

INSERT INTO public.platform_operators (user_id) VALUES ('a7173000-0000-0000-0000-000000000001') ON CONFLICT DO NOTHING;
SELECT ok(public.assistant_claims_for('a7173000-0000-0000-0000-000000000001', '11111111-1111-1111-1111-111111111111') IS NOT NULL,
  'a confirmed link of a live member, Slack on: claims');
SELECT ok(
  (public.assistant_claims_for('a7173000-0000-0000-0000-000000000001', '11111111-1111-1111-1111-111111111111') ->> 'sub') = 'a7173000-0000-0000-0000-000000000001'
  AND (public.assistant_claims_for('a7173000-0000-0000-0000-000000000001', '11111111-1111-1111-1111-111111111111') #>> '{app_metadata,workspace_id}') = '11111111-1111-1111-1111-111111111111'
  AND (public.assistant_claims_for('a7173000-0000-0000-0000-000000000001', '11111111-1111-1111-1111-111111111111') ->> 'role') = 'authenticated',
  'the claims are that person''s, in that company, as an ordinary signed-in role');
SELECT is(public.assistant_claims_for('a7173000-0000-0000-0000-000000000001', '11111111-1111-1111-1111-111111111111') #>> '{app_metadata,app_role}',
  'admin', 'the role is the live row''s');
SELECT is(public.assistant_claims_for('a7173000-0000-0000-0000-000000000001', '11111111-1111-1111-1111-111111111111') ->> 'aal',
  'aal1', 'aal is aal1: Slack is not a second factor');
SELECT is(public.assistant_claims_for('a7173000-0000-0000-0000-000000000001', '11111111-1111-1111-1111-111111111111') #>> '{app_metadata,is_platform_operator}',
  'false', 'the operator flag never rides Slack, even for an operator');
UPDATE public.workspace_members SET app_role = 'user'
 WHERE workspace_id = '11111111-1111-1111-1111-111111111111' AND user_id = 'a7173000-0000-0000-0000-000000000001';
SELECT is(public.assistant_claims_for('a7173000-0000-0000-0000-000000000001', '11111111-1111-1111-1111-111111111111') #>> '{app_metadata,app_role}',
  'user', 'a demoted admin is a user in Slack at once');
SELECT ok(public.assistant_claims_for('a7173000-0000-0000-0000-000000000002', '11111111-1111-1111-1111-111111111111') IS NULL,
  'a link proposed and not yet confirmed gives no claims');
SELECT ok(public.assistant_claims_for('a7173000-0000-0000-0000-000000000003', '11111111-1111-1111-1111-111111111111') IS NULL,
  'a deactivated member gives no claims, though the link is confirmed and they are active in another company');
SELECT ok(
  (public.assistant_claims_for('a7173000-0000-0000-0000-00000000000b', '11111111-1111-1111-1111-111111111111') #>> '{app_metadata,workspace_id}') = '11111111-1111-1111-1111-111111111111'
  AND public.assistant_claims_for('a7173000-0000-0000-0000-00000000000b', '22222222-2222-2222-2222-222222222222') IS NULL,
  'a person in two companies gets claims only where they are linked, in that company');
UPDATE public.workspace_slack SET enabled = false WHERE workspace_id = '11111111-1111-1111-1111-111111111111';
SELECT ok(public.assistant_claims_for('a7173000-0000-0000-0000-00000000000b', '11111111-1111-1111-1111-111111111111') IS NULL,
  'Slack switched off: no claims');
UPDATE public.workspace_slack SET enabled = true, team_id = 'T0ACMENEW' WHERE workspace_id = '11111111-1111-1111-1111-111111111111';
SELECT ok(public.assistant_claims_for('a7173000-0000-0000-0000-00000000000b', '11111111-1111-1111-1111-111111111111') IS NULL,
  'a link to a Slack workspace the company has left gives no claims');
UPDATE public.workspace_slack SET team_id = 'T0ACME' WHERE workspace_id = '11111111-1111-1111-1111-111111111111';
UPDATE public.slack_identities SET declined_at = now(), confirmed_at = NULL WHERE slack_user_id = 'U0MULTI';
SELECT ok(public.assistant_claims_for('a7173000-0000-0000-0000-00000000000b', '11111111-1111-1111-1111-111111111111') IS NULL,
  'a declined link gives no claims');
UPDATE public.slack_identities SET declined_at = NULL, confirmed_at = now() WHERE slack_user_id = 'U0MULTI';
SELECT ok(public.assistant_claims_for('a7173000-0000-0000-0000-000000000004', '22222222-2222-2222-2222-222222222222') IS NOT NULL,
  'Kim, linked at Billboard: claims there');
DELETE FROM public.workspace_members WHERE workspace_id = '22222222-2222-2222-2222-222222222222' AND user_id = 'a7173000-0000-0000-0000-000000000004';
SELECT ok(public.assistant_claims_for('a7173000-0000-0000-0000-000000000004', '22222222-2222-2222-2222-222222222222') IS NULL,
  'Kim removed from Billboard: no claims');
INSERT INTO public.slack_identities (workspace_id, team_id, slack_user_id, user_id, via, confirmed_at)
VALUES ('11111111-1111-1111-1111-111111111111', 'T0ACME', 'U0BAN',  'a7173000-0000-0000-0000-00000000000a', 'admin', now()),
       ('11111111-1111-1111-1111-111111111111', 'T0ACME', 'U0GONE', 'a7173000-0000-0000-0000-000000000009', 'admin', now());
SELECT ok(public.assistant_claims_for('a7173000-0000-0000-0000-00000000000a', '11111111-1111-1111-1111-111111111111') IS NULL
          AND public.assistant_claims_for('a7173000-0000-0000-0000-000000000009', '11111111-1111-1111-1111-111111111111') IS NULL,
  'a banned account and a deleted account get no claims, though linked and active members');
-- Suspending is the operator console's act (the service role); the company guard refuses it to anyone else.
SELECT set_config('role', 'service_role', true);
UPDATE public.workspaces SET deleted_at = now() WHERE id = '11111111-1111-1111-1111-111111111111';
RESET ROLE;
SELECT ok(public.assistant_claims_for('a7173000-0000-0000-0000-00000000000b', '11111111-1111-1111-1111-111111111111') IS NULL,
  'a suspended company: no claims for anyone in it');
SELECT set_config('role', 'service_role', true);
UPDATE public.workspaces SET deleted_at = NULL WHERE id = '11111111-1111-1111-1111-111111111111';
RESET ROLE;
SELECT ok(public.assistant_claims_for(NULL, '11111111-1111-1111-1111-111111111111') IS NULL
          AND public.assistant_claims_for('a7173000-0000-0000-0000-000000000001', NULL) IS NULL,
  'no person or no company: no claims');

-- ── D2. An admin's hand link (slack_identity_link) ──────────────────────────

SELECT ok(
  NOT has_function_privilege('authenticated', 'public.slack_identity_link(uuid, text, text, uuid, uuid)', 'EXECUTE')
  AND NOT has_function_privilege('anon', 'public.slack_identity_link(uuid, text, text, uuid, uuid)', 'EXECUTE'),
  'only the server links by hand (the admin is checked in slack-settings)');
SELECT is(public.slack_identity_link('11111111-1111-1111-1111-111111111111', 'T0ACME', 'U0UNA', 'a7173000-0000-0000-0000-000000000005', NULL),
  'linked', 'a new link by hand is confirmed at once');
SELECT is(public.slack_identity_link('11111111-1111-1111-1111-111111111111', 'T0ACME', 'U0UNA', 'a7173000-0000-0000-0000-000000000007', NULL),
  'already_linked', 'a Slack person already linked is not moved to another account');
SELECT is(public.slack_identity_link('11111111-1111-1111-1111-111111111111', 'T0ACME', 'U0UNATWO', 'a7173000-0000-0000-0000-000000000005', NULL),
  'already_linked', 'an account already linked does not take a second Slack person');
INSERT INTO public.slack_identities (workspace_id, team_id, slack_user_id, user_id, via)
VALUES ('11111111-1111-1111-1111-111111111111', 'T0ACME', 'U0RAE', 'a7173000-0000-0000-0000-00000000000e', 'email');
SELECT public.slack_identity_link('11111111-1111-1111-1111-111111111111', 'T0ACME', 'U0RAE', 'a7173000-0000-0000-0000-00000000000e', NULL);
SELECT is((SELECT CASE WHEN confirmed_at IS NOT NULL THEN 'confirmed' ELSE 'waiting' END FROM public.slack_identities WHERE slack_user_id = 'U0RAE'),
  'confirmed', 'the same person''s waiting proposal is confirmed by the admin''s link');
INSERT INTO public.slack_identities (workspace_id, team_id, slack_user_id, user_id, via, declined_at)
VALUES ('11111111-1111-1111-1111-111111111111', 'T0ACME', 'U0ADA', 'a7173000-0000-0000-0000-00000000000d', 'email', now());
SELECT public.slack_identity_link('11111111-1111-1111-1111-111111111111', 'T0ACME', 'U0ADA', 'a7173000-0000-0000-0000-00000000000d', NULL);
SELECT ok((SELECT confirmed_at IS NOT NULL AND declined_at IS NULL AND via = 'admin' FROM public.slack_identities WHERE slack_user_id = 'U0ADA'),
  'a person who once said no can still be linked by an admin, by hand');

-- ── E. A person's own proposals ─────────────────────────────────────────────

SELECT ok(
  NOT has_function_privilege('anon', 'public.slack_identity_mine()', 'EXECUTE')
  AND NOT has_function_privilege('anon', 'public.slack_identity_answer(text, boolean)', 'EXECUTE')
  AND has_function_privilege('authenticated', 'public.slack_identity_mine()', 'EXECUTE')
  AND has_function_privilege('authenticated', 'public.slack_identity_answer(text, boolean)', 'EXECUTE'),
  'a signed-in person may ask; nobody signed out');
SELECT set_config('request.jwt.claims', '{}', true);
RESET ROLE;
SELECT tests.login_as('a7173000-0000-0000-0000-000000000002', '11111111-1111-1111-1111-111111111111');
SELECT is((SELECT state || ' ' || team_name FROM public.slack_identity_mine() WHERE slack_user_id = 'U0DANA'),
  'waiting Acme Studio', 'Dana sees her own proposal, waiting, with the Slack workspace''s name');
SELECT set_config('request.jwt.claims', '{}', true);
RESET ROLE;
SELECT tests.login_as('a7173000-0000-0000-0000-000000000007', '11111111-1111-1111-1111-111111111111');
SELECT is((SELECT count(*)::int FROM public.slack_identity_mine()), 0, 'Twin2, who has none, sees nobody else''s');
SELECT is(public.slack_identity_answer('U0DANA', true), 'not_found', 'Twin2 cannot confirm Dana''s proposal');
SELECT set_config('request.jwt.claims', '{}', true);
RESET ROLE;
SELECT tests.login_as('a7173000-0000-0000-0000-000000000002', '22222222-2222-2222-2222-222222222222');
SELECT is(public.slack_identity_answer('U0DANA', true), 'not_found', 'Dana cannot answer from a company she is not in');
SELECT set_config('request.jwt.claims', '{}', true);
RESET ROLE;
SELECT tests.login_as('a7173000-0000-0000-0000-000000000002', '11111111-1111-1111-1111-111111111111');
SELECT is(public.slack_identity_answer('U0DANA', true), 'linked', 'Dana confirms her own proposal');
SELECT is((SELECT state FROM public.slack_identity_mine() WHERE slack_user_id = 'U0DANA'), 'linked', 'and sees it linked');
SELECT is(public.slack_identity_answer('U0DANA', false), 'declined', 'Dana can take her own link away');
SELECT is(public.slack_identity_answer('U0DANA', true), 'not_found', 'a no is final: it cannot be confirmed again by her');
SELECT set_config('request.jwt.claims', '{}', true);
RESET ROLE;
SELECT tests.login_as('a7173000-0000-0000-0000-000000000003', '11111111-1111-1111-1111-111111111111');
SELECT is(public.slack_identity_answer('U0LEE', false), 'not_found', 'a deactivated member answers nothing');
SELECT set_config('request.jwt.claims', '{}', true);
RESET ROLE;
SELECT ok(
  (SELECT confirmed_at IS NULL AND declined_at IS NOT NULL FROM public.slack_identities WHERE slack_user_id = 'U0DANA')
  AND (SELECT confirmed_at IS NOT NULL AND declined_at IS NULL FROM public.slack_identities WHERE slack_user_id = 'U0LEE'),
  'the rows say so: Dana''s declined, Lee''s untouched');

-- ── F. Planted controls (last: each rewrites a function probed above) ──────

SELECT ok(public.assistant_claims_for('a7173000-0000-0000-0000-000000000006', '11111111-1111-1111-1111-111111111111') IS NULL,
  'Twin1''s link is only proposed: no claims');
CREATE OR REPLACE FUNCTION public.assistant_claims_for(p_user uuid, p_workspace uuid)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public AS $f$
DECLARE v_claims jsonb;
BEGIN
  v_claims := public.custom_access_token_hook(jsonb_build_object('user_id', p_user, 'claims', jsonb_build_object(
    'sub', p_user::text, 'role', 'authenticated', 'aud', 'authenticated', 'aal', 'aal1',
    'app_metadata', jsonb_build_object('workspace_id', p_workspace::text)))) -> 'claims';
  IF (v_claims #>> '{app_metadata,workspace_id}') IS DISTINCT FROM p_workspace::text THEN RETURN NULL; END IF;
  RETURN v_claims;
END $f$;
SELECT ok(public.assistant_claims_for('a7173000-0000-0000-0000-000000000006', '11111111-1111-1111-1111-111111111111') IS NOT NULL,
  'control: without the confirmed-link check, a mere proposal gets claims');

CREATE OR REPLACE FUNCTION public.assistant_claims_for(p_user uuid, p_workspace uuid)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public AS $f$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.slack_identities i JOIN public.workspace_slack s
                   ON s.workspace_id = i.workspace_id AND s.team_id = i.team_id
                  WHERE i.workspace_id = p_workspace AND i.user_id = p_user
                    AND i.confirmed_at IS NOT NULL AND i.declined_at IS NULL AND s.enabled) THEN
    RETURN NULL;
  END IF;
  RETURN public.custom_access_token_hook(jsonb_build_object('user_id', p_user, 'claims', jsonb_build_object(
    'sub', p_user::text, 'role', 'authenticated', 'aud', 'authenticated', 'aal', 'aal1',
    'app_metadata', jsonb_build_object('workspace_id', p_workspace::text)))) -> 'claims';
END $f$;
SELECT ok(public.assistant_claims_for('a7173000-0000-0000-0000-000000000003', '11111111-1111-1111-1111-111111111111') IS NOT NULL,
  'control: without comparing the company the hook chose, a member deactivated here gets claims (for another company)');

CREATE OR REPLACE FUNCTION public.assistant_claims_for(p_user uuid, p_workspace uuid)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public AS $f$
BEGIN
  RETURN jsonb_build_object('sub', p_user::text, 'role', 'authenticated', 'aal', 'aal1',
    'app_metadata', jsonb_build_object('workspace_id', p_workspace::text, 'app_role', 'admin'));
END $f$;
SELECT is(public.assistant_claims_for('a7173000-0000-0000-0000-000000000001', '11111111-1111-1111-1111-111111111111') #>> '{app_metadata,app_role}',
  'admin', 'control: claims made from a kept copy instead of the live row say admin for the demoted Sam');

CREATE OR REPLACE FUNCTION public.slack_identity_answer(p_slack_user_id text, p_yes boolean)
RETURNS text LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = public AS $f$
BEGIN
  UPDATE public.slack_identities SET confirmed_at = now()
   WHERE workspace_id = public.current_workspace_id() AND slack_user_id = p_slack_user_id
     AND confirmed_at IS NULL AND declined_at IS NULL;
  RETURN CASE WHEN FOUND THEN 'linked' ELSE 'not_found' END;
END $f$;
SELECT set_config('request.jwt.claims', '{}', true);
RESET ROLE;
SELECT tests.login_as('a7173000-0000-0000-0000-000000000007', '11111111-1111-1111-1111-111111111111');
SELECT is(public.slack_identity_answer('U0SYNTH', true), 'linked',
  'control: without "the caller''s own row", Twin2 confirms another person''s proposal');
SELECT set_config('request.jwt.claims', '{}', true);
RESET ROLE;

SELECT * FROM finish();
ROLLBACK;
