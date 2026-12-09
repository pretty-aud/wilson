-- =============================================================================
-- 150_build1_review_fixes.sql — the assistant, clients and Pipeline: review round 1's fixes (0148). No table.
--
-- A. Structure.  B. The admin's door returns jsonb.  C. A personal space's Notes pages.  D. Slack channel links and
-- privacy.  E. A linked project's client name; a stage's deal row.  F. Next steps; pending requests.  G. Failing
-- controls (planted, rolled back).
--
-- Fixtures, company A, made by postgres with no signed-in person: R 'Billboard' (M its manager, P a member) linked to
-- the client Acme; R2 'Zenith' and R3 'Lantern', ordinary projects; PR 'Private', M's private project; PS, P's personal
-- space. O is a member of the company with no seat. user_a the admin.
-- =============================================================================

BEGIN;
SELECT plan(18);

SELECT * FROM tests.rls_setup();

INSERT INTO auth.users (id, email, encrypted_password, email_confirmed_at,
                        raw_app_meta_data, raw_user_meta_data, aud, role,
                        instance_id, created_at, updated_at)
SELECT u.id, u.email, crypt('testpw', gen_salt('bf')), now(),
       '{"provider":"email","providers":["email"]}'::jsonb, '{}'::jsonb,
       'authenticated', 'authenticated', '00000000-0000-0000-0000-000000000000', now(), now()
  FROM (VALUES
    ('15000000-0000-0000-0000-000000000001'::uuid, 'p_150@test.local'),
    ('15000000-0000-0000-0000-000000000002'::uuid, 'm_150@test.local'),
    ('15000000-0000-0000-0000-000000000003'::uuid, 'o_150@test.local')) u(id, email)
ON CONFLICT (id) DO NOTHING;
INSERT INTO public.workspace_members (workspace_id, user_id, app_role, username, display_name, is_active)
VALUES
  ('11111111-1111-1111-1111-111111111111', '15000000-0000-0000-0000-000000000001', 'user', 't150_p', 'Sam', true),
  ('11111111-1111-1111-1111-111111111111', '15000000-0000-0000-0000-000000000002', 'user', 't150_m', 'Kim', true),
  ('11111111-1111-1111-1111-111111111111', '15000000-0000-0000-0000-000000000003', 'user', 't150_o', 'Dana', true)
ON CONFLICT (workspace_id, user_id) DO UPDATE SET is_active = EXCLUDED.is_active, app_role = EXCLUDED.app_role;
SELECT set_config('request.jwt.claims', '{}', true);
INSERT INTO public.projects (id, workspace_id, title, created_by, is_private, personal_owner_id) VALUES
  ('b1500000-0000-0000-0000-000000000001', '11111111-1111-1111-1111-111111111111', 'Billboard', 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa', false, NULL),
  ('b1500000-0000-0000-0000-000000000002', '11111111-1111-1111-1111-111111111111', 'Zenith', 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa', false, NULL),
  ('b1500000-0000-0000-0000-000000000003', '11111111-1111-1111-1111-111111111111', 'Lantern', 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa', false, NULL),
  ('b1500000-0000-0000-0000-000000000004', '11111111-1111-1111-1111-111111111111', 'Private', '15000000-0000-0000-0000-000000000002', true, NULL),
  ('b1500000-0000-0000-0000-000000000009', '11111111-1111-1111-1111-111111111111', 'Personal space', '15000000-0000-0000-0000-000000000001', true, '15000000-0000-0000-0000-000000000001');
INSERT INTO public.project_members (project_id, user_id, workspace_id, project_role) VALUES
  ('b1500000-0000-0000-0000-000000000001', '15000000-0000-0000-0000-000000000002', '11111111-1111-1111-1111-111111111111', 'manager'),
  ('b1500000-0000-0000-0000-000000000001', '15000000-0000-0000-0000-000000000001', '11111111-1111-1111-1111-111111111111', 'member'),
  ('b1500000-0000-0000-0000-000000000004', '15000000-0000-0000-0000-000000000002', '11111111-1111-1111-1111-111111111111', 'manager'),
  ('b1500000-0000-0000-0000-000000000009', '15000000-0000-0000-0000-000000000001', '11111111-1111-1111-1111-111111111111', 'manager');
INSERT INTO public.clients (id, workspace_id, name, created_by) VALUES
  ('c1500000-0000-0000-0000-000000000001', '11111111-1111-1111-1111-111111111111', 'Acme', 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa');
UPDATE public.projects SET client_id = 'c1500000-0000-0000-0000-000000000001' WHERE id = 'b1500000-0000-0000-0000-000000000001';

CREATE FUNCTION public.t150_as(p_user uuid, p_role text, p_ws uuid DEFAULT '11111111-1111-1111-1111-111111111111')
RETURNS void LANGUAGE plpgsql AS $f$
BEGIN
  PERFORM set_config('request.jwt.claims', CASE WHEN p_user IS NULL THEN '{"role":"service_role"}' ELSE
    json_build_object('sub', p_user, 'role', 'authenticated',
      'app_metadata', json_build_object('workspace_id', p_ws, 'app_role', p_role))::text END, true);
END;
$f$;
CREATE FUNCTION public.t150_err(p_sql text) RETURNS text LANGUAGE plpgsql AS $f$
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
CREATE FUNCTION public.t150_msg(p_sql text) RETURNS text LANGUAGE plpgsql AS $f$
BEGIN
  EXECUTE p_sql;
  RETURN 'no refusal';
EXCEPTION WHEN OTHERS THEN
  RETURN SQLSTATE || ' ' || SQLERRM;
END;
$f$;
CREATE FUNCTION public.t150_rows(p_sql text) RETURNS int LANGUAGE plpgsql AS $f$
DECLARE
  n int;
BEGIN
  EXECUTE p_sql;
  GET DIAGNOSTICS n = ROW_COUNT;
  RETURN n;
END;
$f$;
GRANT EXECUTE ON FUNCTION public.t150_as(uuid, text, uuid), public.t150_err(text), public.t150_msg(text), public.t150_rows(text)
  TO authenticated, service_role;

-- ── A. Structure ────────────────────────────────────────────────────────────
SELECT ok((SELECT format_type(t, NULL) FROM pg_proc p, unnest(p.proallargtypes) WITH ORDINALITY a(t, i)
            WHERE p.oid = 'public.personal_note_read_as_admin(uuid,uuid)'::regprocedure AND p.proargnames[i] = 'body') = 'bytea'
          AND NOT (SELECT prosecdef FROM pg_proc WHERE oid = 'public.fn_slack_channel_links_guard()'::regprocedure)
          AND EXISTS (SELECT 1 FROM pg_trigger WHERE tgrelid = 'public.project_notes'::regclass AND tgname = 'trg_project_notes_personal_write')
          AND EXISTS (SELECT 1 FROM pg_trigger WHERE tgrelid = 'public.projects'::regclass AND tgname = 'trg_projects_slack_links_private'),
  'A1 the door returns bytea; the Slack link guard is an invoker; the two new triggers are there');

-- ── B. The admin's door returns bytea ───────────────────────────────────────
SET LOCAL ROLE authenticated;
SELECT public.t150_as('15000000-0000-0000-0000-000000000001', 'user');
SELECT public.t150_err($$SELECT * FROM public.personal_note_save('b1500000-0000-0000-0000-000000000001', 0, 'Dock lights at six.')$$);
SELECT public.t150_as('aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa', 'admin');
SELECT is((SELECT convert_from(body, 'UTF8') FROM public.personal_note_read_as_admin('b1500000-0000-0000-0000-000000000001', '15000000-0000-0000-0000-000000000001')),
  'Dock lights at six.', 'B1 an admin reads the page through the door, as its UTF-8 bytes');
SELECT ok(position('Dock lights' IN public.t150_msg($$SELECT body::int FROM public.personal_note_read_as_admin('b1500000-0000-0000-0000-000000000001', '15000000-0000-0000-0000-000000000001')$$)) = 0
          AND position('Dock lights' IN public.t150_msg($$SELECT (body ->> 0)::int FROM public.personal_note_read_as_admin('b1500000-0000-0000-0000-000000000001', '15000000-0000-0000-0000-000000000001')$$)) = 0
          AND public.t150_err($$SELECT body::int FROM public.personal_note_read_as_admin('b1500000-0000-0000-0000-000000000001', '15000000-0000-0000-0000-000000000001')$$) <> 'no refusal',
  'B2 no cast or path of the result that fails names a word of the page');

-- ── C. A personal space's Notes pages ───────────────────────────────────────
SELECT is(public.t150_msg($$SELECT * FROM public.note_save('project', 'b1500000-0000-0000-0000-000000000009', 'shared', 0, 'An admin was here.')$$),
  '42501 Only the owner of a personal space can change it.', 'C1 an admin does not write a personal space''s Notes page');
SELECT public.t150_as('15000000-0000-0000-0000-000000000001', 'user');
SELECT is(public.t150_err($$SELECT * FROM public.note_save('project', 'b1500000-0000-0000-0000-000000000009', 'shared', 0, 'Mine.')$$), 'no refusal',
  'C2 its owner does');

-- ── D. Slack channel links and privacy ──────────────────────────────────────
SELECT public.t150_as('15000000-0000-0000-0000-000000000003', 'user');
SELECT ok(public.t150_msg($$INSERT INTO public.slack_channel_links (slack_channel_id, project_id) VALUES ('C0PRIVATE150', 'b1500000-0000-0000-0000-000000000004')$$) LIKE '42501 %'
          AND position('private project' IN public.t150_msg($$INSERT INTO public.slack_channel_links (slack_channel_id, project_id) VALUES ('C0PRIVATE150', 'b1500000-0000-0000-0000-000000000004')$$)) = 0,
  'D1 a person who cannot see a project is refused without learning it is private');
SELECT public.t150_as('15000000-0000-0000-0000-000000000002', 'user');
SELECT is(public.t150_msg($$INSERT INTO public.slack_channel_links (slack_channel_id, project_id) VALUES ('C0PRIVATE150', 'b1500000-0000-0000-0000-000000000004')$$),
  '42501 A private project or a personal space cannot have a Slack channel.', 'D2 its member is told why');
SELECT public.t150_as('aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa', 'admin');
SELECT public.t150_rows($$INSERT INTO public.slack_channel_links (slack_channel_id, project_id) VALUES ('C0ZENITH0150', 'b1500000-0000-0000-0000-000000000002')$$);
SELECT public.t150_rows($$UPDATE public.projects SET is_private = true WHERE id = 'b1500000-0000-0000-0000-000000000002'$$);
RESET ROLE;
SELECT is((SELECT count(*)::int FROM public.slack_channel_links WHERE project_id = 'b1500000-0000-0000-0000-000000000002'), 0,
  'D3 a project made private loses its Slack channel link');

-- ── E. A linked project's client name; a stage's deal row ───────────────────
SET LOCAL ROLE authenticated;
SELECT public.t150_as('15000000-0000-0000-0000-000000000002', 'user');
SELECT public.t150_rows($$UPDATE public.projects SET sales_stage = 'bidding', client_name = 'Acme (old)' WHERE id = 'b1500000-0000-0000-0000-000000000001'$$);
RESET ROLE;
SELECT is((SELECT client_name FROM public.projects WHERE id = 'b1500000-0000-0000-0000-000000000001'), 'Acme',
  'E1 a stage and a typed name saved together: the linked project keeps its client''s name');
SET LOCAL ROLE authenticated;
SELECT public.t150_as('15000000-0000-0000-0000-000000000002', 'user');
SELECT is(public.t150_rows($$DELETE FROM public.project_deals WHERE project_id = 'b1500000-0000-0000-0000-000000000001'$$), 1,
  'E2 its manager removes the deal');
SELECT public.t150_rows($$UPDATE public.projects SET sales_stage = 'active' WHERE id = 'b1500000-0000-0000-0000-000000000001'$$);
RESET ROLE;
SELECT is((SELECT count(*)::int FROM public.project_deals WHERE project_id = 'b1500000-0000-0000-0000-000000000001'), 1,
  'E3 its next stage brings the deal row back, so it is in the Pipeline again');

-- ── F. Next steps; pending requests ─────────────────────────────────────────
SELECT public.t150_as(NULL, NULL);
SET LOCAL ROLE service_role;
SELECT is(public.t150_err($$INSERT INTO public.project_next_steps (project_id, items) VALUES ('b1500000-0000-0000-0000-000000000001', '[{}]')$$), '23514',
  'F1 a next step carries its text');
SELECT is(public.t150_err($$INSERT INTO public.project_next_steps (project_id, items) VALUES ('b1500000-0000-0000-0000-000000000001', jsonb_build_array(jsonb_build_object('text', 'Call Acme', 'note', repeat('x', 70000))))$$), '23514',
  'F2 the list is at most 64 KB');
RESET ROLE;
SET LOCAL ROLE authenticated;
SELECT public.t150_as('15000000-0000-0000-0000-000000000001', 'user');
SELECT is(public.t150_err($$INSERT INTO public.assistant_pending (conversation_key, kind, expires_at) VALUES ('app:t150', 'plan', 'infinity')$$), '23514',
  'F3 a request waits a day at most');
SELECT is(public.t150_err($$INSERT INTO public.assistant_pending (conversation_key, kind, expires_at) VALUES ('app:t150', 'plan', now() + interval '10 minutes')$$), 'no refusal',
  'F4 and ten minutes is fine');
RESET ROLE;

-- ── G. Failing controls ─────────────────────────────────────────────────────
CREATE FUNCTION public.t150_plant(p_fn regprocedure, p_from text, p_to text) RETURNS void LANGUAGE plpgsql AS $f$
DECLARE
  d text := pg_get_functiondef(p_fn);
BEGIN
  IF (length(d) - length(replace(d, p_from, ''))) / length(p_from) <> 1 THEN
    RAISE EXCEPTION 'plant: % is not found exactly once in %', p_from, p_fn;
  END IF;
  EXECUTE replace(d, p_from, p_to);
END;
$f$;
DROP TRIGGER trg_project_notes_personal_write ON public.project_notes;
SET LOCAL ROLE authenticated;
SELECT public.t150_as('aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa', 'admin');
SELECT is(public.t150_err($$SELECT * FROM public.note_save('project', 'b1500000-0000-0000-0000-000000000009', 'shared', 1, 'An admin was here.')$$), 'no refusal',
  'G1 control: without the personal-space guard an admin writes there (C1 would fail)');
RESET ROLE;
DROP TRIGGER trg_projects_slack_links_private ON public.projects;
SET LOCAL ROLE authenticated;
SELECT public.t150_as('aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa', 'admin');
SELECT public.t150_rows($$INSERT INTO public.slack_channel_links (slack_channel_id, project_id) VALUES ('C0LANTERN150', 'b1500000-0000-0000-0000-000000000003')$$);
SELECT public.t150_rows($$UPDATE public.projects SET is_private = true WHERE id = 'b1500000-0000-0000-0000-000000000003'$$);
RESET ROLE;
SELECT is((SELECT count(*)::int FROM public.slack_channel_links WHERE project_id = 'b1500000-0000-0000-0000-000000000003'), 1,
  'G2 control: without the privacy trigger the link stays (D3 would fail)');
SELECT public.t150_plant('public.fn_projects_sales_fields_guard()',
  'ELSIF NEW.client_id IS NOT NULL AND NEW.client_name IS DISTINCT FROM OLD.client_name THEN', 'ELSIF false THEN');
SET LOCAL ROLE authenticated;
SELECT public.t150_as('15000000-0000-0000-0000-000000000002', 'user');
SELECT public.t150_rows($$UPDATE public.projects SET sales_stage = 'delivered', client_name = 'Acme (x)' WHERE id = 'b1500000-0000-0000-0000-000000000001'$$);
RESET ROLE;
SELECT is((SELECT client_name FROM public.projects WHERE id = 'b1500000-0000-0000-0000-000000000001'), 'Acme (x)',
  'G3 control: without the restated name rule a typed name sticks to a linked project (E1 would fail)');

SELECT * FROM finish();
ROLLBACK;
