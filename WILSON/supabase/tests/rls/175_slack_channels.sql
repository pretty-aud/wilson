-- =============================================================================
-- 175_slack_channels.sql: the channels Slack reported, for the pickers (0162).
--
-- A. Shape: row security on and forced, exactly the one read policy; a
--    signed-in person may read and nothing else; nobody signed out may read.
-- B. Who reads what: an active member of the company sees its public
--    channels; a private channel is a live admin's to see; a company manager
--    is not an admin here; another company's channels are never seen; a
--    deactivated member, or a token naming a company the person is not in,
--    sees nothing; a person cannot add a channel.
-- C. Planted control, last: the policy without its private arm shows a
--    private channel to a basic member, so B's probe can see a presence.
-- =============================================================================

BEGIN;
SELECT plan(12);

SELECT * FROM tests.rls_setup();

INSERT INTO auth.users (id, email, encrypted_password, email_confirmed_at,
                        raw_app_meta_data, raw_user_meta_data, aud, role,
                        instance_id, created_at, updated_at)
SELECT u.id, u.email, crypt('testpw', gen_salt('bf')), now(),
       '{"provider":"email","providers":["email"]}'::jsonb, '{}'::jsonb,
       'authenticated', 'authenticated', '00000000-0000-0000-0000-000000000000', now(), now()
  FROM (VALUES
    ('a7175000-0000-0000-0000-000000000001'::uuid, 'dana175@acme.test'),
    ('a7175000-0000-0000-0000-000000000002'::uuid, 'lee175@acme.test'),
    ('a7175000-0000-0000-0000-000000000003'::uuid, 'kim175@acme.test')) u(id, email)
ON CONFLICT (id) DO NOTHING;
INSERT INTO public.workspace_members (workspace_id, user_id, app_role, username, display_name, is_active)
VALUES
  ('11111111-1111-1111-1111-111111111111', 'a7175000-0000-0000-0000-000000000001', 'user',    'dana175', 'Dana', true),
  ('11111111-1111-1111-1111-111111111111', 'a7175000-0000-0000-0000-000000000002', 'manager', 'lee175',  'Lee',  true),
  ('11111111-1111-1111-1111-111111111111', 'a7175000-0000-0000-0000-000000000003', 'user',    'kim175',  'Kim',  false)
ON CONFLICT (workspace_id, user_id) DO UPDATE SET is_active = EXCLUDED.is_active, app_role = EXCLUDED.app_role;

INSERT INTO public.slack_channels (workspace_id, slack_channel_id, name, is_private)
VALUES ('11111111-1111-1111-1111-111111111111', 'C0ACMEPUB', 'zenith', false),
       ('11111111-1111-1111-1111-111111111111', 'G0ACMEPRV', 'leads', true),
       ('22222222-2222-2222-2222-222222222222', 'C0BILLPUB', 'billboard', false);

-- ── A. Shape ────────────────────────────────────────────────────────────────

SELECT ok((SELECT relrowsecurity AND relforcerowsecurity FROM pg_class WHERE oid = 'public.slack_channels'::regclass),
  'row security is on AND forced');
SELECT is((SELECT string_agg(policyname || ':' || cmd, ',') FROM pg_policies WHERE schemaname = 'public' AND tablename = 'slack_channels'),
  'slack_channels_select:SELECT', 'exactly one policy, and it only reads');
SELECT ok(
  has_table_privilege('authenticated', 'public.slack_channels', 'SELECT')
  AND NOT has_table_privilege('authenticated', 'public.slack_channels', 'INSERT')
  AND NOT has_table_privilege('authenticated', 'public.slack_channels', 'UPDATE')
  AND NOT has_table_privilege('authenticated', 'public.slack_channels', 'DELETE')
  AND NOT has_table_privilege('anon', 'public.slack_channels', 'SELECT'),
  'a signed-in person may read and only read; nobody signed out may');

-- ── B. Who reads what ───────────────────────────────────────────────────────

SELECT set_config('request.jwt.claims', '', true);
RESET ROLE;
SELECT tests.login_as('a7175000-0000-0000-0000-000000000001', '11111111-1111-1111-1111-111111111111');
SELECT is((SELECT string_agg(name, ',' ORDER BY name) FROM public.slack_channels), 'zenith',
  'a basic member sees the company''s public channel and not its private one');
SELECT set_config('request.jwt.claims', '', true);
RESET ROLE;
SELECT tests.login_as('a7175000-0000-0000-0000-000000000002', '11111111-1111-1111-1111-111111111111');
SELECT is((SELECT string_agg(name, ',' ORDER BY name) FROM public.slack_channels), 'zenith',
  'a company manager is not an admin here: public only');
SELECT set_config('request.jwt.claims', '', true);
RESET ROLE;
SELECT tests.login_as('aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa', '11111111-1111-1111-1111-111111111111');
SELECT is((SELECT string_agg(name, ',' ORDER BY name) FROM public.slack_channels), 'leads,zenith',
  'a live admin sees the private channel too');
SELECT set_config('request.jwt.claims', '', true);
RESET ROLE;
SELECT tests.login_as('bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb', '22222222-2222-2222-2222-222222222222');
SELECT is((SELECT string_agg(name, ',' ORDER BY name) FROM public.slack_channels), 'billboard',
  'another company''s admin sees only its own');
SELECT set_config('request.jwt.claims', '', true);
RESET ROLE;
SELECT tests.login_as('a7175000-0000-0000-0000-000000000003', '11111111-1111-1111-1111-111111111111');
SELECT is((SELECT count(*)::int FROM public.slack_channels), 0, 'a deactivated member sees nothing');
SELECT set_config('request.jwt.claims', '', true);
RESET ROLE;
SELECT tests.login_as('bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb', '11111111-1111-1111-1111-111111111111');
SELECT is((SELECT count(*)::int FROM public.slack_channels), 0,
  'a token naming a company the person is not a member of sees nothing');
SELECT set_config('request.jwt.claims', '', true);
RESET ROLE;
SELECT tests.login_as('aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa', '11111111-1111-1111-1111-111111111111');
SELECT throws_ok($$INSERT INTO public.slack_channels (workspace_id, slack_channel_id, name) VALUES ('11111111-1111-1111-1111-111111111111', 'C0ACMENEW', 'fake')$$,
  '42501'::char(5), NULL, 'not even an admin adds a channel by hand: only the sync writes them');
SELECT set_config('request.jwt.claims', '', true);
RESET ROLE;

SELECT set_config('request.jwt.claims', '{"role":"anon"}', true);
SELECT set_config('role', 'anon', true);
SELECT throws_ok($$SELECT name FROM public.slack_channels$$, '42501'::char(5), NULL,
  'nobody signed out reads a channel name');
SELECT set_config('request.jwt.claims', '', true);
RESET ROLE;

-- ── C. Planted control (last) ───────────────────────────────────────────────

DROP POLICY slack_channels_select ON public.slack_channels;
CREATE POLICY slack_channels_select ON public.slack_channels FOR SELECT TO authenticated
  USING (workspace_id = public.current_workspace_id()
         AND (SELECT public.has_active_membership(public.current_workspace_id())));
SELECT set_config('request.jwt.claims', '', true);
RESET ROLE;
SELECT tests.login_as('a7175000-0000-0000-0000-000000000001', '11111111-1111-1111-1111-111111111111');
SELECT is((SELECT string_agg(name, ',' ORDER BY name) FROM public.slack_channels), 'leads,zenith',
  'control: without the private arm a basic member sees the private channel');
SELECT set_config('request.jwt.claims', '', true);
RESET ROLE;

SELECT * FROM finish();
ROLLBACK;
