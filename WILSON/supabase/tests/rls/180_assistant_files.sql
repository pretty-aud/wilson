-- pgTAP: 0168 — the assistant's chat files: the private bucket, its three
-- rules, and what the sweep reads.
--
-- WHAT THIS SUITE EXISTS TO CATCH, in order of how badly it would hurt:
--
--   * ANOTHER PERSON READING A CHAT FILE. A brief attached in the chat box is
--     its owner's alone. Probes 19 and 20 read as a second person by direct
--     query; probe 18 is their control (the owner CAN read the same file), so
--     19 cannot pass merely because nothing is readable.
--   * A FILE THAT OUTLIVES ITS DAY. The read rule ends access at 24 hours
--     (23, with 24 as its control), and assistant_files_expired names exactly
--     the old file for the sweep (26), asked by the service role alone (6-8, 25).
--   * A PATH OR A BODY THE CHAT BOX NEVER WRITES: another person's folder, a
--     name that is not three uuids, a type its extension does not imply, an
--     image over 7 MB, a file over 30 MB (11-17), a person no longer active (27),
--     a rename (28).
--
-- Probes 30-35 are the edges: a whole 30 MB PDF, a file's time, a person's
-- fifty files, the sweep's list of impossible times, a delete that names no
-- row. Probes 36-42 are the CONTROLS: each guard cut out in place, and the
-- probe that then sees the hole (suite 139's way); the suite rolls back.
--
-- Runs as postgres for the catalog probes; the role is switched for the rest.
-- Every refusal of a WITH CHECK arm is a throws_ok, never a row count: a
-- WITH CHECK failure raises, and a count would pass on a bucket with no rules.

BEGIN;

SELECT plan(42);

SELECT * FROM tests.rls_setup();

-- People: A (aaaaaaaa…, admin of workspace 1111…) and B (bbbbbbbb…, admin of
-- workspace 2222…) from tests.rls_setup(), and C (cccccccc…), an ordinary
-- member of workspace 1111… whom probe 27 deactivates (the last admin cannot
-- be). Conversation and file ids are hex.
INSERT INTO auth.users (id, email, encrypted_password, email_confirmed_at,
                        raw_app_meta_data, raw_user_meta_data, aud, role,
                        instance_id, created_at, updated_at)
VALUES ('cccccccc-cccc-cccc-cccc-cccccccccccc', 'user_c@test.local',
        crypt('testpw', gen_salt('bf')), now(),
        '{"provider":"email","providers":["email"]}'::jsonb, '{}'::jsonb,
        'authenticated', 'authenticated',
        '00000000-0000-0000-0000-000000000000', now(), now())
ON CONFLICT (id) DO NOTHING;

INSERT INTO public.workspace_members
  (workspace_id, user_id, app_role, username, display_name, is_active)
VALUES ('11111111-1111-1111-1111-111111111111',
        'cccccccc-cccc-cccc-cccc-cccccccccccc', 'user', 'user_c', 'User C', true)
ON CONFLICT (workspace_id, user_id) DO NOTHING;


-- ═══════════════════════════════════════════════════════════════════════
-- The bucket and its rules, in the catalog
-- ═══════════════════════════════════════════════════════════════════════

SELECT is(
  (SELECT public FROM storage.buckets WHERE id = 'assistant-files'),
  false,
  'the assistant-files bucket exists and is PRIVATE');                        -- 1

SELECT is(
  (SELECT file_size_limit FROM storage.buckets WHERE id = 'assistant-files'),
  31457280::bigint,
  'the bucket caps a file at 30 MB, enforced by Storage');                    -- 2

SELECT is(
  (SELECT array_to_string(ARRAY(SELECT unnest(allowed_mime_types) ORDER BY 1), ',')
     FROM storage.buckets WHERE id = 'assistant-files'),
  'application/json,application/pdf,image/gif,image/jpeg,image/png,image/webp,'
  'text/csv,text/markdown,text/plain,text/tab-separated-values',
  'the bucket takes the ten kinds of the chat box and nothing else');          -- 3

SELECT is(
  (SELECT string_agg(cmd, ',' ORDER BY cmd) FROM pg_policies
    WHERE schemaname = 'storage' AND tablename = 'objects'
      AND policyname LIKE 'assistant_files%'),
  'DELETE,INSERT,SELECT',
  'three rules: write, read, delete; no UPDATE, so nothing is renamed or overwritten'); -- 4

SELECT is(
  (SELECT count(*)::int FROM pg_policies
    WHERE schemaname = 'storage' AND tablename = 'objects'
      AND policyname LIKE 'assistant_files%'
      AND roles = ARRAY['authenticated']::name[]),
  3,
  'all three rules are for signed-in people only');                           -- 5

SELECT is(
  has_function_privilege('authenticated', 'public.assistant_files_expired(integer)', 'EXECUTE'),
  false,
  'a signed-in person may not ask for the sweep''s list');                    -- 6

SELECT is(
  has_function_privilege('anon', 'public.assistant_files_expired(integer)', 'EXECUTE'),
  false,
  'nor may an anonymous caller');                                             -- 7

SELECT is(
  has_function_privilege('service_role', 'public.assistant_files_expired(integer)', 'EXECUTE'),
  true,
  'the service role may: the sweep runs as it');                              -- 8


-- ═══════════════════════════════════════════════════════════════════════
-- As A: writing into the own folder, and what is refused
-- ═══════════════════════════════════════════════════════════════════════

SELECT set_config('request.jwt.claims', json_build_object(
  'sub', 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa',
  'role', 'authenticated',
  'app_metadata', json_build_object(
    'workspace_id', '11111111-1111-1111-1111-111111111111',
    'app_role', 'admin')
)::text, true);
SET LOCAL ROLE authenticated;

SELECT lives_ok(
  $$INSERT INTO storage.objects (bucket_id, name, owner_id, metadata)
    VALUES ('assistant-files',
            'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa/c1c1c1c1-0000-4000-8000-000000000001/f1f1f1f1-0000-4000-8000-000000000001.pdf',
            'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa',
            '{"mimetype":"application/pdf","size":1000}'::jsonb)$$,
  'A can attach a PDF in their own folder');                                  -- 9

SELECT lives_ok(
  $$INSERT INTO storage.objects (bucket_id, name, owner_id, metadata)
    VALUES ('assistant-files',
            'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa/c1c1c1c1-0000-4000-8000-000000000001/f2f2f2f2-0000-4000-8000-000000000002.png',
            'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa',
            '{"mimetype":"image/png","size":7340032}'::jsonb)$$,
  'A can attach an image of exactly 7 MB');                                   -- 10

SELECT throws_ok(
  $$INSERT INTO storage.objects (bucket_id, name, owner_id, metadata)
    VALUES ('assistant-files',
            'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb/c1c1c1c1-0000-4000-8000-000000000001/f3f3f3f3-0000-4000-8000-000000000003.pdf',
            'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa',
            '{"mimetype":"application/pdf","size":1000}'::jsonb)$$,
  '42501'::char(5), NULL,
  'A cannot write into B''s folder');                                         -- 11

SELECT throws_ok(
  $$INSERT INTO storage.objects (bucket_id, name, owner_id, metadata)
    VALUES ('assistant-files',
            'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa/not-a-conversation/f4f4f4f4-0000-4000-8000-000000000004.pdf',
            'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa',
            '{"mimetype":"application/pdf","size":1000}'::jsonb)$$,
  '42501'::char(5), NULL,
  'a name that is not three uuids is refused');                               -- 12

SELECT throws_ok(
  $$INSERT INTO storage.objects (bucket_id, name, owner_id, metadata)
    VALUES ('assistant-files',
            'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa/c1c1c1c1-0000-4000-8000-000000000001/f5f5f5f5-0000-4000-8000-000000000005.exe',
            'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa',
            '{"mimetype":"application/octet-stream","size":1000}'::jsonb)$$,
  '42501'::char(5), NULL,
  'a kind the chat box does not take is refused');                            -- 13

SELECT throws_ok(
  $$INSERT INTO storage.objects (bucket_id, name, owner_id, metadata)
    VALUES ('assistant-files',
            'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa/c1c1c1c1-0000-4000-8000-000000000001/f6f6f6f6-0000-4000-8000-000000000006.png',
            'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa',
            '{"mimetype":"image/jpeg","size":1000}'::jsonb)$$,
  '42501'::char(5), NULL,
  'a .png declared as a JPEG is refused: the extension decides the type');   -- 14

SELECT throws_ok(
  $$INSERT INTO storage.objects (bucket_id, name, owner_id, metadata)
    VALUES ('assistant-files',
            'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa/c1c1c1c1-0000-4000-8000-000000000001/f7f7f7f7-0000-4000-8000-000000000007.png',
            'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa',
            '{"mimetype":"image/png","size":7340033}'::jsonb)$$,
  '42501'::char(5), NULL,
  'an image one byte over 7 MB is refused');                                  -- 15

SELECT throws_ok(
  $$INSERT INTO storage.objects (bucket_id, name, owner_id, metadata)
    VALUES ('assistant-files',
            'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa/c1c1c1c1-0000-4000-8000-000000000001/f8f8f8f8-0000-4000-8000-000000000008.pdf',
            'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa',
            '{"mimetype":"application/pdf","size":31457281}'::jsonb)$$,
  '42501'::char(5), NULL,
  'a file one byte over 30 MB is refused by the rule as well as by Storage'); -- 16

SELECT throws_ok(
  $$INSERT INTO storage.objects (bucket_id, name, owner_id, metadata)
    VALUES ('assistant-files',
            'AAAAAAAA-AAAA-AAAA-AAAA-AAAAAAAAAAAA/c1c1c1c1-0000-4000-8000-000000000001/f9f9f9f9-0000-4000-8000-000000000009.pdf',
            'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa',
            '{"mimetype":"application/pdf","size":1000}'::jsonb)$$,
  '42501'::char(5), NULL,
  'the own folder is the lower-case uuid exactly, no other spelling');        -- 17

-- 18: 🚨 THE CONTROL FOR 19. Without it, 19 would pass on a bucket nobody can read.
SELECT is(
  (SELECT count(*)::int FROM storage.objects
    WHERE bucket_id = 'assistant-files'
      AND name = 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa/c1c1c1c1-0000-4000-8000-000000000001/f1f1f1f1-0000-4000-8000-000000000001.pdf'),
  1,
  'CONTROL: A can read their own file');                                      -- 18

SELECT set_config('request.jwt.claims', '', true);
RESET ROLE;


-- ═══════════════════════════════════════════════════════════════════════
-- As B: another person, by direct query
-- ═══════════════════════════════════════════════════════════════════════

SELECT set_config('request.jwt.claims', json_build_object(
  'sub', 'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb',
  'role', 'authenticated',
  'app_metadata', json_build_object(
    'workspace_id', '22222222-2222-2222-2222-222222222222',
    'app_role', 'admin')
)::text, true);
SET LOCAL ROLE authenticated;

-- 19: 🚨 THE ONE THAT MATTERS.
SELECT is(
  (SELECT count(*)::int FROM storage.objects
    WHERE bucket_id = 'assistant-files'
      AND name = 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa/c1c1c1c1-0000-4000-8000-000000000001/f1f1f1f1-0000-4000-8000-000000000001.pdf'),
  0,
  'B cannot read A''s chat file by direct query');                            -- 19

SELECT is(
  (SELECT count(*)::int FROM storage.objects WHERE bucket_id = 'assistant-files'),
  0,
  'B sees nothing of the bucket but their own (none yet), whatever the name'); -- 20

SELECT set_config('storage.allow_delete_query', 'true', true);
WITH d AS (
  DELETE FROM storage.objects
   WHERE bucket_id = 'assistant-files'
     AND name = 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa/c1c1c1c1-0000-4000-8000-000000000001/f1f1f1f1-0000-4000-8000-000000000001.pdf'
  RETURNING 1
)
SELECT is((SELECT count(*)::int FROM d), 0,
  'B cannot delete A''s chat file');                                          -- 21
SELECT set_config('storage.allow_delete_query', 'false', true);

SELECT lives_ok(
  $$INSERT INTO storage.objects (bucket_id, name, owner_id, metadata)
    VALUES ('assistant-files',
            'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb/c2c2c2c2-0000-4000-8000-000000000002/fbfbfbfb-0000-4000-8000-00000000000b.md',
            'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb',
            '{"mimetype":"text/markdown","size":12}'::jsonb)$$,
  'CONTROL: B can attach in their own folder; B is not simply shut out');     -- 22

SELECT set_config('request.jwt.claims', '', true);
RESET ROLE;


-- ═══════════════════════════════════════════════════════════════════════
-- The day: access ends at 24 hours, and the sweep's list names the old file
-- ═══════════════════════════════════════════════════════════════════════

UPDATE storage.objects
   SET created_at = now() - interval '25 hours'
 WHERE bucket_id = 'assistant-files'
   AND name = 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa/c1c1c1c1-0000-4000-8000-000000000001/f2f2f2f2-0000-4000-8000-000000000002.png';

SELECT set_config('request.jwt.claims', json_build_object(
  'sub', 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa',
  'role', 'authenticated',
  'app_metadata', json_build_object(
    'workspace_id', '11111111-1111-1111-1111-111111111111',
    'app_role', 'admin')
)::text, true);
SET LOCAL ROLE authenticated;

SELECT is(
  (SELECT count(*)::int FROM storage.objects
    WHERE bucket_id = 'assistant-files'
      AND name = 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa/c1c1c1c1-0000-4000-8000-000000000001/f2f2f2f2-0000-4000-8000-000000000002.png'),
  0,
  'a file a day old is gone for its own owner too, sweep or no sweep');      -- 23

SELECT is(
  (SELECT count(*)::int FROM storage.objects
    WHERE bucket_id = 'assistant-files'
      AND name = 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa/c1c1c1c1-0000-4000-8000-000000000001/f1f1f1f1-0000-4000-8000-000000000001.pdf'),
  1,
  'CONTROL: the owner still reads a file under a day old');                   -- 24

SELECT throws_ok(
  $$SELECT * FROM public.assistant_files_expired(10)$$,
  '42501'::char(5), NULL,
  'a signed-in person calling the sweep''s list is refused');                -- 25

SELECT set_config('request.jwt.claims', '', true);
RESET ROLE;

SET LOCAL ROLE service_role;
SELECT is(
  (SELECT array_agg(name ORDER BY name) FROM public.assistant_files_expired(1000)
    WHERE name LIKE 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa/%' OR name LIKE 'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb/%' OR name LIKE 'cccccccc-cccc-cccc-cccc-cccccccccccc/%'),
  ARRAY['aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa/c1c1c1c1-0000-4000-8000-000000000001/f2f2f2f2-0000-4000-8000-000000000002.png'],
  'the sweep''s list names the day-old file and no younger one');           -- 26
RESET ROLE;


-- ═══════════════════════════════════════════════════════════════════════
-- A person no longer active, and an anonymous caller
-- ═══════════════════════════════════════════════════════════════════════

SELECT set_config('request.jwt.claims', '{}', true); -- the members' triggers read the claims as JSON
UPDATE public.workspace_members SET is_active = false
 WHERE workspace_id = '11111111-1111-1111-1111-111111111111'
   AND user_id = 'cccccccc-cccc-cccc-cccc-cccccccccccc';

SELECT set_config('request.jwt.claims', json_build_object(
  'sub', 'cccccccc-cccc-cccc-cccc-cccccccccccc',
  'role', 'authenticated',
  'app_metadata', json_build_object(
    'workspace_id', '11111111-1111-1111-1111-111111111111',
    'app_role', 'user')
)::text, true);
SET LOCAL ROLE authenticated;

SELECT throws_ok(
  $$INSERT INTO storage.objects (bucket_id, name, owner_id, metadata)
    VALUES ('assistant-files',
            'cccccccc-cccc-cccc-cccc-cccccccccccc/c1c1c1c1-0000-4000-8000-000000000001/fafafafa-0000-4000-8000-00000000000a.txt',
            'cccccccc-cccc-cccc-cccc-cccccccccccc',
            '{"mimetype":"text/plain","size":10}'::jsonb)$$,
  '42501'::char(5), NULL,
  'a person whose membership is no longer active cannot attach a file');     -- 27

SELECT set_config('request.jwt.claims', '', true);
RESET ROLE;

SELECT set_config('request.jwt.claims', '{}', true); -- the members' triggers read the claims as JSON
UPDATE public.workspace_members SET is_active = true
 WHERE workspace_id = '11111111-1111-1111-1111-111111111111'
   AND user_id = 'cccccccc-cccc-cccc-cccc-cccccccccccc';

SELECT set_config('request.jwt.claims', json_build_object(
  'sub', 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa',
  'role', 'authenticated',
  'app_metadata', json_build_object(
    'workspace_id', '11111111-1111-1111-1111-111111111111',
    'app_role', 'admin')
)::text, true);
SET LOCAL ROLE authenticated;
-- No UPDATE rule: an UPDATE that RLS refuses raises nothing and reaches no row,
-- so count the rows (a rename into B's folder, by the file's own owner).
WITH u AS (
  UPDATE storage.objects
     SET name = 'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb/c1c1c1c1-0000-4000-8000-000000000001/f1f1f1f1-0000-4000-8000-000000000001.pdf'
   WHERE bucket_id = 'assistant-files'
     AND name = 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa/c1c1c1c1-0000-4000-8000-000000000001/f1f1f1f1-0000-4000-8000-000000000001.pdf'
  RETURNING 1
)
SELECT is((SELECT count(*)::int FROM u), 0,
  'a chat file is never renamed or overwritten, not even by its owner');      -- 28
SELECT set_config('request.jwt.claims', '', true);
RESET ROLE;


-- ═══════════════════════════════════════════════════════════════════════
-- The owner removes their own file (the chat box does at New session)
-- ═══════════════════════════════════════════════════════════════════════

SELECT set_config('request.jwt.claims', json_build_object(
  'sub', 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa',
  'role', 'authenticated',
  'app_metadata', json_build_object(
    'workspace_id', '11111111-1111-1111-1111-111111111111',
    'app_role', 'admin')
)::text, true);
SET LOCAL ROLE authenticated;

SELECT set_config('storage.allow_delete_query', 'true', true);
WITH d AS (
  DELETE FROM storage.objects
   WHERE bucket_id = 'assistant-files'
     AND name = 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa/c1c1c1c1-0000-4000-8000-000000000001/f1f1f1f1-0000-4000-8000-000000000001.pdf'
  RETURNING 1
)
SELECT is((SELECT count(*)::int FROM d), 1,
  'CONTROL for 21: the owner can delete their own file');                     -- 29
SELECT set_config('storage.allow_delete_query', 'false', true);

SELECT set_config('request.jwt.claims', '', true);
RESET ROLE;


-- ═══════════════════════════════════════════════════════════════════════
-- The edges: a whole 30 MB PDF, a file's time, a person's fifty files, the
-- sweep's list of impossible times, and a delete that names no row
-- ═══════════════════════════════════════════════════════════════════════

SELECT set_config('request.jwt.claims', json_build_object(
  'sub', 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa', 'role', 'authenticated',
  'app_metadata', json_build_object('workspace_id', '11111111-1111-1111-1111-111111111111', 'app_role', 'admin')
)::text, true);
SET LOCAL ROLE authenticated;

SELECT lives_ok(
  $$INSERT INTO storage.objects (bucket_id, name, owner_id, metadata)
    VALUES ('assistant-files',
            'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa/c1c1c1c1-0000-4000-8000-000000000001/f0f0f0f0-0000-4000-8000-000000000010.pdf',
            'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa',
            '{"mimetype":"application/pdf","size":31457280}'::jsonb)$$,
  'a PDF of exactly 30 MB is taken: only an image stops at 7 MB');            -- 30

SELECT throws_ok(
  $$INSERT INTO storage.objects (bucket_id, name, owner_id, metadata, created_at)
    VALUES ('assistant-files',
            'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa/c1c1c1c1-0000-4000-8000-000000000001/e1e1e1e1-0000-4000-8000-000000000011.txt',
            'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa',
            '{"mimetype":"text/plain","size":10}'::jsonb, now() + interval '1000 days')$$,
  '42501'::char(5), NULL,
  'a file cannot be written with a time to come: it would never turn a day old'); -- 31

SELECT throws_ok(
  $$INSERT INTO storage.objects (bucket_id, name, owner_id, metadata, created_at)
    VALUES ('assistant-files',
            'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa/c1c1c1c1-0000-4000-8000-000000000001/e2e2e2e2-0000-4000-8000-000000000012.txt',
            'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa',
            '{"mimetype":"text/plain","size":10}'::jsonb, now() - interval '2 days')$$,
  '42501'::char(5), NULL,
  'nor with a time gone by');                                                 -- 32

SELECT set_config('request.jwt.claims', '', true);
RESET ROLE;

-- B holds one file already (22); forty-nine more, written as postgres, make fifty.
INSERT INTO storage.objects (bucket_id, name, owner_id, metadata)
SELECT 'assistant-files',
       'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb/c2c2c2c2-0000-4000-8000-000000000002/' || lpad(to_hex(i), 8, '0') || '-0000-4000-8000-0000000000aa.txt',
       'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb', '{"mimetype":"text/plain","size":1}'::jsonb
  FROM generate_series(1, 49) AS i;

SELECT set_config('request.jwt.claims', json_build_object(
  'sub', 'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb', 'role', 'authenticated',
  'app_metadata', json_build_object('workspace_id', '22222222-2222-2222-2222-222222222222', 'app_role', 'admin')
)::text, true);
SET LOCAL ROLE authenticated;
SELECT throws_ok(
  $$INSERT INTO storage.objects (bucket_id, name, owner_id, metadata)
    VALUES ('assistant-files',
            'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb/c2c2c2c2-0000-4000-8000-000000000002/fefefefe-0000-4000-8000-0000000000fe.md',
            'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb',
            '{"mimetype":"text/markdown","size":12}'::jsonb)$$,
  '42501'::char(5), NULL,
  'a person''s fifty-first file of the day is refused');                     -- 33
SELECT set_config('request.jwt.claims', '', true);
RESET ROLE;

-- A row only a service-role write could make: a time to come.
INSERT INTO storage.objects (bucket_id, name, owner_id, metadata, created_at)
VALUES ('assistant-files', 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa/c1c1c1c1-0000-4000-8000-000000000001/e3e3e3e3-0000-4000-8000-000000000013.txt',
        'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa', '{"mimetype":"text/plain","size":10}'::jsonb, now() + interval '2 days');
SET LOCAL ROLE service_role;
SELECT ok(
  COALESCE((SELECT bool_or(name = 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa/c1c1c1c1-0000-4000-8000-000000000001/e3e3e3e3-0000-4000-8000-000000000013.txt')
              FROM public.assistant_files_expired(1000)), false),
  'the sweep''s list also names a file whose time cannot be an upload''s');  -- 34
RESET ROLE;

-- A delete that names no row reads no row, so only the DELETE rules decide
-- (with a WHERE, the read rule would hide A's files and 21 would pass anyway).
-- C deletes, a member of A's own company who holds no file: B's fifty must
-- stay for control 41, and a delete that names no row takes all of its
-- caller's own.
CREATE TEMP TABLE t180_before ON COMMIT DROP AS
  SELECT count(*)::int AS n FROM storage.objects WHERE bucket_id = 'assistant-files' AND name LIKE 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa/%';
SELECT set_config('request.jwt.claims', json_build_object(
  'sub', 'cccccccc-cccc-cccc-cccc-cccccccccccc', 'role', 'authenticated',
  'app_metadata', json_build_object('workspace_id', '11111111-1111-1111-1111-111111111111', 'app_role', 'user')
)::text, true);
SET LOCAL ROLE authenticated;
SELECT set_config('storage.allow_delete_query', 'true', true);
DELETE FROM storage.objects;
SELECT set_config('storage.allow_delete_query', 'false', true);
SELECT set_config('request.jwt.claims', '', true);
RESET ROLE;
SELECT is(
  (SELECT count(*)::int FROM storage.objects WHERE bucket_id = 'assistant-files' AND name LIKE 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa/%'),
  (SELECT n FROM t180_before),
  'a delete by another member of A''s company that names no row reaches none of A''s files'); -- 35


-- ═══════════════════════════════════════════════════════════════════════
-- CONTROLS: each guard cut out in place, and the probe that sees the hole.
-- Without these, a probe above could pass for a reason other than its guard.
-- Nothing is put back: the whole suite rolls back.
-- ═══════════════════════════════════════════════════════════════════════

-- A file of A's under a day old again, for the read controls (29 deleted the first).
INSERT INTO storage.objects (bucket_id, name, owner_id, metadata)
VALUES ('assistant-files',
        'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa/c1c1c1c1-0000-4000-8000-000000000001/fcfcfcfc-0000-4000-8000-00000000000c.csv',
        'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa',
        '{"mimetype":"text/csv","size":20}'::jsonb);

-- The read rule without its owner arm: B would read A's file (19's guard).
ALTER POLICY assistant_files_select ON storage.objects
  USING (bucket_id = 'assistant-files' AND created_at > now() - interval '24 hours');
SELECT set_config('request.jwt.claims', json_build_object(
  'sub', 'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb', 'role', 'authenticated',
  'app_metadata', json_build_object('workspace_id', '22222222-2222-2222-2222-222222222222', 'app_role', 'admin')
)::text, true);
SET LOCAL ROLE authenticated;
SELECT is(
  (SELECT count(*)::int FROM storage.objects
    WHERE bucket_id = 'assistant-files'
      AND name = 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa/c1c1c1c1-0000-4000-8000-000000000001/fcfcfcfc-0000-4000-8000-00000000000c.csv'),
  1,
  'CONTROL: with the owner arm cut out of the read rule, B reads A''s file');  -- 36
SELECT set_config('request.jwt.claims', '', true);
RESET ROLE;

-- The read rule without its day: the owner would still read the day-old file (23's guard).
ALTER POLICY assistant_files_select ON storage.objects
  USING (bucket_id = 'assistant-files' AND (storage.foldername(name))[1] = (SELECT auth.uid())::text);
SELECT set_config('request.jwt.claims', json_build_object(
  'sub', 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa', 'role', 'authenticated',
  'app_metadata', json_build_object('workspace_id', '11111111-1111-1111-1111-111111111111', 'app_role', 'admin')
)::text, true);
SET LOCAL ROLE authenticated;
SELECT is(
  (SELECT count(*)::int FROM storage.objects
    WHERE bucket_id = 'assistant-files'
      AND name = 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa/c1c1c1c1-0000-4000-8000-000000000001/f2f2f2f2-0000-4000-8000-000000000002.png'),
  1,
  'CONTROL: with the day cut out of the read rule, the day-old file is read'); -- 37

-- The write rule without its folder arm: A would write into B's folder (11's guard).
RESET ROLE;
ALTER POLICY assistant_files_insert ON storage.objects
  WITH CHECK (
    bucket_id = 'assistant-files'
    AND public.assistant_file_ok(name, metadata)
    AND created_at BETWEEN now() - interval '5 minutes' AND now() + interval '5 minutes'
    AND EXISTS (SELECT 1 FROM public.workspace_members m
                 WHERE m.user_id = (SELECT auth.uid()) AND m.is_active)
    AND public.assistant_files_today() < 50);
SET LOCAL ROLE authenticated;  -- A's claims are still set from 31
SELECT lives_ok(
  $$INSERT INTO storage.objects (bucket_id, name, owner_id, metadata)
    VALUES ('assistant-files',
            'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb/c1c1c1c1-0000-4000-8000-000000000001/fdfdfdfd-0000-4000-8000-00000000000d.pdf',
            'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa',
            '{"mimetype":"application/pdf","size":1000}'::jsonb)$$,
  'CONTROL: with the folder arm cut out of the write rule, A writes into B''s folder'); -- 38
SELECT set_config('request.jwt.claims', '', true);
RESET ROLE;

-- The sweep's list without its day: it would name a file still in use (26's guard).
CREATE OR REPLACE FUNCTION public.assistant_files_expired(p_limit integer DEFAULT 500)
RETURNS TABLE (name text) LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT o.name FROM storage.objects o WHERE o.bucket_id = 'assistant-files'
   ORDER BY o.created_at, o.name LIMIT greatest(1, least(coalesce(p_limit, 500), 1000));
$$;
SET LOCAL ROLE service_role;
-- Named by name: the day-old and the future rows are on the real list too.
SELECT ok(
  COALESCE((SELECT bool_or(name = 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa/c1c1c1c1-0000-4000-8000-000000000001/fcfcfcfc-0000-4000-8000-00000000000c.csv')
              FROM public.assistant_files_expired(1000)), false),
  'CONTROL: with the day cut out of the sweep''s list, it names a file still in use'); -- 39
RESET ROLE;

-- The sweep's list given to signed-in people (6's guard).
GRANT EXECUTE ON FUNCTION public.assistant_files_expired(integer) TO authenticated;
SELECT is(
  has_function_privilege('authenticated', 'public.assistant_files_expired(integer)', 'EXECUTE'),
  true,
  'CONTROL: granted to signed-in people, probe 6''s check sees it');          -- 40

-- The write rule without its day cap: B's fifty-first file goes in (the cap's guard).
-- B's folder holds fifty-one files here (22, the forty-nine, and 38's), so with
-- the cap in place this insert is refused, as 33 shows.
ALTER POLICY assistant_files_insert ON storage.objects
  WITH CHECK (
    bucket_id = 'assistant-files'
    AND (storage.foldername(name))[1] = (SELECT auth.uid())::text
    AND public.assistant_file_ok(name, metadata)
    AND created_at BETWEEN now() - interval '5 minutes' AND now() + interval '5 minutes'
    AND EXISTS (SELECT 1 FROM public.workspace_members m
                 WHERE m.user_id = (SELECT auth.uid()) AND m.is_active)
);
SELECT set_config('request.jwt.claims', json_build_object(
  'sub', 'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb', 'role', 'authenticated',
  'app_metadata', json_build_object('workspace_id', '22222222-2222-2222-2222-222222222222', 'app_role', 'admin')
)::text, true);
SET LOCAL ROLE authenticated;
SELECT lives_ok(
  $$INSERT INTO storage.objects (bucket_id, name, owner_id, metadata)
    VALUES ('assistant-files',
            'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb/c2c2c2c2-0000-4000-8000-000000000002/fefefefe-0000-4000-8000-0000000000fe.md',
            'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb',
            '{"mimetype":"text/markdown","size":12}'::jsonb)$$,
  'CONTROL: with the cap cut out of the write rule, a fifty-first file goes in'); -- 41
SELECT set_config('request.jwt.claims', '', true);
RESET ROLE;

-- The delete rule without its owner arm: C's delete that names no row takes A's files (35's guard).
ALTER POLICY assistant_files_delete ON storage.objects USING (bucket_id = 'assistant-files');
SELECT set_config('request.jwt.claims', json_build_object(
  'sub', 'cccccccc-cccc-cccc-cccc-cccccccccccc', 'role', 'authenticated',
  'app_metadata', json_build_object('workspace_id', '11111111-1111-1111-1111-111111111111', 'app_role', 'user')
)::text, true);
SET LOCAL ROLE authenticated;
SELECT set_config('storage.allow_delete_query', 'true', true);
DELETE FROM storage.objects;
SELECT set_config('storage.allow_delete_query', 'false', true);
SELECT set_config('request.jwt.claims', '', true);
RESET ROLE;
SELECT is(
  (SELECT count(*)::int FROM storage.objects WHERE bucket_id = 'assistant-files' AND name LIKE 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa/%'),
  0,
  'CONTROL: with the owner arm cut out of the delete rule, C''s delete takes A''s files'); -- 42

SELECT * FROM finish();
ROLLBACK;
