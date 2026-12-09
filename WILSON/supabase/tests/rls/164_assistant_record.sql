-- =============================================================================
-- 164_assistant_record.sql: the assistant's record and the request marks (0156),
-- narrowed by 0157 and hardened by 0158.
--
-- A. Structure: row security enabled and forced; no foreign key (the record
--    outlives what it records); no client role writes; anon reads nothing;
--    no client role uses the id sequence; one policy (0157).
-- B. Reading: a live admin of the company reads its rows and no other
--    company's; a plain member reads none; an admin acting under another
--    company's claims reads none; a demoted admin reads none at once (the
--    live membership row, not the token); a company manager reads none.
-- C. Writing: a member's own session cannot insert, change or delete; the
--    server can insert and close a row once (every closing column), cannot
--    change a closed row (0158), delete one or rewrite who or where (0157); the checks
--    refuse a bad kind, a bad model id, a bad reason, a class outside the
--    seven (0158), and a tool list holding anything but names (0157, 0158).
-- D. Marks: the headers when no setting is set; the settings when either is
--    set; nothing when nothing is set or the headers are not JSON; anon may
--    not call it.
-- =============================================================================

BEGIN;
SELECT plan(37);

SELECT * FROM tests.rls_setup();

INSERT INTO auth.users (id, email, encrypted_password, email_confirmed_at,
                        raw_app_meta_data, raw_user_meta_data, aud, role,
                        instance_id, created_at, updated_at)
VALUES ('c1640000-0000-4000-8000-00000000000c', 'user_c164@test.local', crypt('testpw', gen_salt('bf')), now(),
        '{"provider":"email","providers":["email"]}'::jsonb, '{}'::jsonb,
        'authenticated', 'authenticated', '00000000-0000-0000-0000-000000000000', now(), now()),
       ('e1640000-0000-4000-8000-00000000000e', 'user_e164@test.local', crypt('testpw', gen_salt('bf')), now(),
        '{"provider":"email","providers":["email"]}'::jsonb, '{}'::jsonb,
        'authenticated', 'authenticated', '00000000-0000-0000-0000-000000000000', now(), now()),
       ('f1640000-0000-4000-8000-00000000000f', 'user_f164@test.local', crypt('testpw', gen_salt('bf')), now(),
        '{"provider":"email","providers":["email"]}'::jsonb, '{}'::jsonb,
        'authenticated', 'authenticated', '00000000-0000-0000-0000-000000000000', now(), now())
ON CONFLICT (id) DO NOTHING;
-- A plain member of A, and a second admin of A so that the first may be demoted (a company keeps one admin).
INSERT INTO public.workspace_members (workspace_id, user_id, app_role, username, display_name, is_active)
VALUES ('11111111-1111-1111-1111-111111111111', 'c1640000-0000-4000-8000-00000000000c', 'user', 'user_c164', 'User C', true),
       ('11111111-1111-1111-1111-111111111111', 'e1640000-0000-4000-8000-00000000000e', 'admin', 'user_e164', 'User E', true),
       ('11111111-1111-1111-1111-111111111111', 'f1640000-0000-4000-8000-00000000000f', 'manager', 'user_f164', 'User F', true)
ON CONFLICT (workspace_id, user_id) DO UPDATE SET is_active = true, app_role = EXCLUDED.app_role;

-- Three rows written as the server writes them: two for company A, one for company B.
INSERT INTO public.assistant_record (workspace_id, actor_user_id, kind, surface, turn_id, model, tools)
VALUES
  ('11111111-1111-1111-1111-111111111111', 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa', 'turn', 'app', 'a1640000-0000-4000-8000-000000000001', 'claude-sonnet-5', '{list_items}'),
  ('11111111-1111-1111-1111-111111111111', 'c1640000-0000-4000-8000-00000000000c', 'undo', 'app', 'a1640000-0000-4000-8000-000000000002', NULL, '{}'),
  ('22222222-2222-2222-2222-222222222222', 'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb', 'turn', 'app', 'b1640000-0000-4000-8000-000000000001', 'claude-sonnet-5', '{}');

CREATE FUNCTION public.t164_as(p_user uuid, p_role text, p_ws uuid DEFAULT '11111111-1111-1111-1111-111111111111')
RETURNS void LANGUAGE plpgsql AS $f$
BEGIN
  PERFORM set_config('request.jwt.claims', json_build_object(
    'sub', p_user, 'role', 'authenticated',
    'app_metadata', json_build_object('workspace_id', p_ws, 'app_role', p_role))::text, true);
END;
$f$;
CREATE FUNCTION public.t164_err(p_sql text) RETURNS text LANGUAGE plpgsql AS $f$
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
CREATE FUNCTION public.t164_count() RETURNS bigint LANGUAGE sql AS $f$ SELECT count(*) FROM public.assistant_record $f$;
GRANT EXECUTE ON FUNCTION public.t164_as(uuid, text, uuid), public.t164_err(text), public.t164_count() TO authenticated, anon;

-- ── A. Structure ──────────────────────────────────────────────────────────────

SELECT has_table('public', 'assistant_record', 'A1: the record table exists');
SELECT ok((SELECT relrowsecurity AND relforcerowsecurity FROM pg_class WHERE oid = 'public.assistant_record'::regclass),
          'A2: row security is enabled and forced');
SELECT is((SELECT count(*)::int FROM pg_constraint WHERE conrelid = 'public.assistant_record'::regclass AND contype = 'f'), 0,
          'A3: no foreign key: the record outlives the company and the person it names');
SELECT ok(NOT (has_table_privilege('authenticated', 'public.assistant_record', 'INSERT')
            OR has_table_privilege('authenticated', 'public.assistant_record', 'UPDATE')
            OR has_table_privilege('authenticated', 'public.assistant_record', 'DELETE')),
          'A4: a member''s own session has no right to write the record');
SELECT ok(NOT has_table_privilege('anon', 'public.assistant_record', 'SELECT'), 'A5: anon may not read the record');
SELECT ok(NOT (has_sequence_privilege('authenticated', 'public.assistant_record_id_seq', 'USAGE')
            OR has_sequence_privilege('authenticated', 'public.assistant_record_id_seq', 'SELECT')
            OR has_sequence_privilege('authenticated', 'public.assistant_record_id_seq', 'UPDATE')
            OR has_sequence_privilege('anon', 'public.assistant_record_id_seq', 'USAGE')),
          'A6: no client role may use, read or set the record''s id sequence');
SELECT is((SELECT count(*)::int FROM pg_policy WHERE polrelid = 'public.assistant_record'::regclass), 1,
          'A7: the record has exactly its one read policy');
SELECT is((SELECT array_agg(a.attname::text ORDER BY a.attname) FROM pg_attribute a
            WHERE a.attrelid = 'public.assistant_record'::regclass AND a.attnum > 0 AND NOT a.attisdropped
              AND has_column_privilege('service_role', 'public.assistant_record', a.attname, 'UPDATE')),
          ARRAY['cache_read_tokens', 'cache_write_tokens', 'classes', 'file_bytes', 'input_tokens', 'item_ids',
                'money', 'output_tokens', 'reason', 'state', 'tools', 'updated_at']::text[],
          'A8: the server may update exactly the twelve closing columns');

-- ── B. Reading ────────────────────────────────────────────────────────────────

SET LOCAL ROLE authenticated;
SELECT public.t164_as('aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa', 'admin');
SELECT is(public.t164_count(), 2::bigint, 'B1: a live admin of company A reads A''s two rows');
SELECT is((SELECT count(*) FROM public.assistant_record WHERE workspace_id = '22222222-2222-2222-2222-222222222222'), 0::bigint,
          'B2: and none of company B''s');
SELECT public.t164_as('c1640000-0000-4000-8000-00000000000c', 'user');
SELECT is(public.t164_count(), 0::bigint, 'B3: a plain member of company A reads none');
SELECT public.t164_as('f1640000-0000-4000-8000-00000000000f', 'manager');
SELECT is(public.t164_count(), 0::bigint, 'B7: a company manager of A reads none: admins only');
SELECT public.t164_as('aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa', 'admin', '22222222-2222-2222-2222-222222222222');
SELECT is(public.t164_count(), 0::bigint, 'B4: an admin of A under company B''s claims reads none');
SELECT public.t164_as('bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb', 'admin', '22222222-2222-2222-2222-222222222222');
SELECT is(public.t164_count(), 1::bigint, 'B5: a live admin of company B reads B''s one row');
RESET ROLE;
UPDATE public.workspace_members SET app_role = 'user'
 WHERE workspace_id = '11111111-1111-1111-1111-111111111111' AND user_id = 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa';
SET LOCAL ROLE authenticated;
SELECT public.t164_as('aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa', 'admin');
SELECT is(public.t164_count(), 0::bigint, 'B6: an admin demoted in the live row reads none at once, whatever the token says');
RESET ROLE;
UPDATE public.workspace_members SET app_role = 'admin'
 WHERE workspace_id = '11111111-1111-1111-1111-111111111111' AND user_id = 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa';

-- ── C. Writing ────────────────────────────────────────────────────────────────

SET LOCAL ROLE authenticated;
SELECT public.t164_as('aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa', 'admin');
SELECT is(public.t164_err($$INSERT INTO public.assistant_record (workspace_id, kind, surface) VALUES ('11111111-1111-1111-1111-111111111111', 'turn', 'app')$$),
          '42501', 'C1: even an admin''s own session cannot insert into the record');
SELECT is(public.t164_err($$UPDATE public.assistant_record SET state = 'done'$$), '42501', 'C2: nor change a row');
SELECT is(public.t164_err($$DELETE FROM public.assistant_record$$), '42501', 'C3: nor delete one');
RESET ROLE;
SET LOCAL ROLE service_role;
SELECT is(public.t164_err($$INSERT INTO public.assistant_record (workspace_id, kind, surface, state) VALUES ('11111111-1111-1111-1111-111111111111', 'turn', 'app', 'done')$$),
          'no refusal', 'C4: the server writes the record');
SELECT is(public.t164_err($$UPDATE public.assistant_record SET state = 'done', reason = 'files', classes = '{facts,money_sales}', item_ids = '{a1640000-0000-4000-8000-000000000009}', tools = '{list_items,unknown}', file_bytes = 10, input_tokens = 1, output_tokens = 1, cache_read_tokens = 1, cache_write_tokens = 1, money = true, updated_at = now() WHERE turn_id = 'a1640000-0000-4000-8000-000000000001'$$),
          'no refusal', 'C8: the server closes a row (every closing column)');
SELECT is(public.t164_err($$DELETE FROM public.assistant_record$$), '42501', 'C9: the server cannot delete the record');
SELECT is(public.t164_err($$UPDATE public.assistant_record SET workspace_id = '22222222-2222-2222-2222-222222222222'$$), '42501',
          'C10: the server cannot rewrite whose record it is');
SELECT is(public.t164_err($$INSERT INTO public.assistant_record (workspace_id, kind, surface, tools) VALUES ('11111111-1111-1111-1111-111111111111', 'turn', 'app', '{"Acme owes 81234"}')$$),
          '23514', 'C11: a tool list holding anything but names is refused');
SELECT is(public.t164_err($$INSERT INTO public.assistant_record (workspace_id, kind, surface, tools) VALUES ('11111111-1111-1111-1111-111111111111', 'turn', 'app', '{"list_items,acme"}')$$),
          '23514', 'C12: one tool element holding two names is refused');
SELECT is(public.t164_err($$INSERT INTO public.assistant_record (workspace_id, kind, surface, classes) VALUES ('11111111-1111-1111-1111-111111111111', 'turn', 'app', '{secret_project}')$$),
          '23514', 'C13: a class outside the seven is refused');
SELECT is(public.t164_err($$INSERT INTO public.assistant_record (workspace_id, kind, surface, tools) VALUES ('11111111-1111-1111-1111-111111111111', 'turn', 'app', '{""}')$$),
          '23514', 'C14: an empty tool name is refused');
SELECT is(public.t164_err($$UPDATE public.assistant_record SET state = 'failed' WHERE turn_id = 'a1640000-0000-4000-8000-000000000001'$$),
          '55000', 'C15: a closed record does not change');
RESET ROLE;
SELECT is(public.t164_err($$INSERT INTO public.assistant_record (workspace_id, kind, surface) VALUES ('11111111-1111-1111-1111-111111111111', 'chat', 'app')$$),
          '23514', 'C5: a kind outside the list is refused');
SELECT is(public.t164_err($$INSERT INTO public.assistant_record (workspace_id, kind, surface, model) VALUES ('11111111-1111-1111-1111-111111111111', 'turn', 'app', 'drop table; --')$$),
          '23514', 'C6: a model id must look like one');
SELECT is(public.t164_err($$INSERT INTO public.assistant_record (workspace_id, kind, surface, reason) VALUES ('11111111-1111-1111-1111-111111111111', 'turn', 'app', 'The full text of a message')$$),
          '23514', 'C7: a reason is a code word, never words that could carry content');

-- ── D. The marks on a request ─────────────────────────────────────────────────

SET LOCAL ROLE authenticated;
SELECT public.t164_as('aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa', 'admin');
SELECT set_config('request.headers', '{"x-wilson-surface":"assistant","x-wilson-turn":"d1640000-0000-4000-8000-000000000001"}', true);
SELECT is(public.assistant_request_marks(),
          '{"surface":"assistant","turn":"d1640000-0000-4000-8000-000000000001","uid":"aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa"}'::jsonb,
          'D1: with no setting set, the headers mark the request, with the caller');
SELECT set_config('wilson.surface', 'assistant_slack', true);
SELECT set_config('wilson.turn_id', 'd1640000-0000-4000-8000-000000000002', true);
SELECT is(public.assistant_request_marks() - 'uid',
          '{"surface":"assistant_slack","turn":"d1640000-0000-4000-8000-000000000002"}'::jsonb,
          'D2: the settings win over the headers');
SELECT set_config('wilson.surface', '', true);
SELECT is(public.assistant_request_marks() - 'uid',
          '{"surface":null,"turn":"d1640000-0000-4000-8000-000000000002"}'::jsonb,
          'D3: one setting set is enough for the headers not to count');
SELECT set_config('wilson.turn_id', '', true);
SELECT set_config('request.headers', '', true);
SELECT is(public.assistant_request_marks() - 'uid', '{"surface":null,"turn":null}'::jsonb, 'D4: no mark at all: nothing');
SELECT set_config('request.headers', 'not json', true);
SELECT is(public.assistant_request_marks() - 'uid', '{"surface":null,"turn":null}'::jsonb, 'D5: headers that are not JSON mark nothing and raise nothing');
RESET ROLE;
SET LOCAL ROLE anon;
SELECT set_config('request.jwt.claims', '{"role":"anon"}', true);
SELECT is(public.t164_err($$SELECT public.assistant_request_marks()$$), '42501', 'D6: anon may not call it');
RESET ROLE;
SELECT ok(has_function_privilege('authenticated', 'public.assistant_request_marks()', 'EXECUTE'), 'D7: a signed-in person may');

SELECT * FROM finish();
ROLLBACK;
