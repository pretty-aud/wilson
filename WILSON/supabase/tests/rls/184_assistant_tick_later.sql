-- =============================================================================
-- 184_assistant_tick_later.sql: the tick's reach for its scheduled model calls
-- (0172): AI memory notes and next steps.
--
-- A. Which subjects are due: live, not private, not a personal space, of the
--    one company named, changed by a person since the last memory; clients live.
-- B. The material carries only the kinds whose switch is on, and never a
--    personal note; memory needs the notes switch, a client's also records.
-- C. The memory is written as that page only, from the revision read, with the
--    timer's history mark.
-- D. Next steps: at most 20 items of { text } up to 500 characters, of the one
--    company named; read by the project's money audience only.
-- E. Failing controls.
-- =============================================================================

BEGIN;
SELECT plan(42);

SELECT * FROM tests.rls_setup();

INSERT INTO auth.users (id, email, encrypted_password, email_confirmed_at, raw_app_meta_data, raw_user_meta_data,
                        aud, role, instance_id, created_at, updated_at)
VALUES ('18400000-0000-0000-0000-000000000001', 'sam184@test.local', crypt('testpw', gen_salt('bf')), now(),
        '{"provider":"email","providers":["email"]}'::jsonb, '{}'::jsonb, 'authenticated', 'authenticated',
        '00000000-0000-0000-0000-000000000000', now(), now())
ON CONFLICT (id) DO NOTHING;
INSERT INTO public.workspace_members (workspace_id, user_id, app_role, username, display_name, is_active) VALUES
  ('11111111-1111-1111-1111-111111111111', '18400000-0000-0000-0000-000000000001', 'user', 't184_sam', 'Sam', true)
ON CONFLICT (workspace_id, user_id) DO UPDATE SET is_active = true, app_role = 'user';

CREATE FUNCTION public.t184_as(p_user uuid, p_role text, p_ws uuid DEFAULT '11111111-1111-1111-1111-111111111111')
RETURNS void LANGUAGE plpgsql AS $f$
BEGIN
  PERFORM set_config('request.jwt.claims', CASE WHEN p_user IS NULL THEN '{"role":"service_role"}' ELSE
    json_build_object('sub', p_user, 'role', 'authenticated',
      'app_metadata', json_build_object('workspace_id', p_ws, 'app_role', p_role))::text END, true);
END;
$f$;
CREATE FUNCTION public.t184_err(p_sql text) RETURNS text LANGUAGE plpgsql AS $f$
DECLARE s text;
BEGIN
  EXECUTE p_sql;
  RETURN 'no refusal';
EXCEPTION WHEN OTHERS THEN
  GET STACKED DIAGNOSTICS s = RETURNED_SQLSTATE;
  RETURN s;
END;
$f$;

INSERT INTO public.clients (id, workspace_id, name, created_by) VALUES
  ('18420000-0000-0000-0000-000000000001', '11111111-1111-1111-1111-111111111111', 'Acme', 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa'),
  ('18420000-0000-0000-0000-000000000002', '22222222-2222-2222-2222-222222222222', 'Billboard', 'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb');
INSERT INTO public.projects (id, workspace_id, title, created_by, sales_stage, is_private, client_id) VALUES
  ('18410000-0000-0000-0000-000000000001', '11111111-1111-1111-1111-111111111111', 'Zenith spot', 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa', 'bidding', false, '18420000-0000-0000-0000-000000000001'),
  ('18410000-0000-0000-0000-000000000002', '11111111-1111-1111-1111-111111111111', 'Private one', 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa', 'bidding', true, NULL),
  ('18410000-0000-0000-0000-000000000003', '22222222-2222-2222-2222-222222222222', 'Other company', 'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb', 'bidding', false, NULL),
  ('18410000-0000-0000-0000-000000000004', '11111111-1111-1111-1111-111111111111', 'Untouched', 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa', 'active', false, NULL);
INSERT INTO public.project_deals (project_id, workspace_id, bid_budget)
VALUES ('18410000-0000-0000-0000-000000000001', '11111111-1111-1111-1111-111111111111', 80000)
ON CONFLICT (project_id) DO UPDATE SET bid_budget = EXCLUDED.bid_budget;

-- As the admin, by hand: a change to three projects (so they count as changed), the shared notes, a personal note.
SELECT public.t184_as('aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa', 'admin');
SET LOCAL ROLE authenticated;
UPDATE public.projects SET description = 'changed' WHERE id IN ('18410000-0000-0000-0000-000000000001', '18410000-0000-0000-0000-000000000002');
SELECT ok((SELECT saved FROM public.note_save('project', '18410000-0000-0000-0000-000000000001', 'shared', 0, 'SHARED-MARK-184')), 'fixture: shared notes');
SELECT ok((SELECT saved FROM public.personal_note_save('18410000-0000-0000-0000-000000000001', 0, 'PERSONAL-MARK-184')), 'fixture: a personal note holds a marker');
RESET ROLE;
SELECT public.t184_as('bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb', 'admin', '22222222-2222-2222-2222-222222222222');
SET LOCAL ROLE authenticated;
UPDATE public.projects SET description = 'changed' WHERE id = '18410000-0000-0000-0000-000000000003';
RESET ROLE;
SELECT public.t184_as(NULL, NULL);

-- ── A. Which subjects are due ────────────────────────────────────────────────

SET LOCAL ROLE service_role;
SELECT is((SELECT array_agg(id) FROM public.assistant_tick_memory_candidates('11111111-1111-1111-1111-111111111111', 'project', now(), 20)),
  ARRAY['18410000-0000-0000-0000-000000000001'::uuid],
  'A1 projects due: changed by a person, live, not private, of this company only');
SELECT is((SELECT array_agg(id) FROM public.assistant_tick_memory_candidates('11111111-1111-1111-1111-111111111111', 'client', now(), 20)),
  ARRAY['18420000-0000-0000-0000-000000000001'::uuid], 'A2 clients due: this company''s only');
SELECT is((SELECT count(*)::int FROM public.assistant_tick_memory_candidates('11111111-1111-1111-1111-111111111111', 'project', now(), 0)), 0, 'A3 no allowance, nothing');
SELECT is((SELECT array_agg(id) FROM public.assistant_tick_next_steps_candidates('11111111-1111-1111-1111-111111111111', now(), 20)),
  ARRAY['18410000-0000-0000-0000-000000000001'::uuid], 'A4 next steps due: the same rule');

SELECT public.assistant_tick_mark_tried('11111111-1111-1111-1111-111111111111', 'next_steps', '18410000-0000-0000-0000-000000000001');
SELECT is((SELECT count(*)::int FROM public.assistant_tick_next_steps_candidates('11111111-1111-1111-1111-111111111111', now() - interval '1 minute', 20)), 0,
  'A5 a project tried this turn is not asked again before its next turn');
SELECT is((SELECT count(*)::int FROM public.assistant_tick_next_steps_candidates('11111111-1111-1111-1111-111111111111', now() + interval '1 minute', 20)), 1,
  'A6 its next turn: asked again');
SELECT is((SELECT count(*)::int FROM public.assistant_tick_memory_candidates('11111111-1111-1111-1111-111111111111', 'project', now() - interval '1 minute', 20)), 1,
  'A7 a mark for one job leaves the other jobs alone');
SELECT is(public.t184_err($$SELECT public.assistant_tick_mark_tried('11111111-1111-1111-1111-111111111111', 'anything', '18410000-0000-0000-0000-000000000001')$$), '22023',
  'A8 a job that is not one of the three is refused');
RESET ROLE;
UPDATE public.workspace_assistant_state SET memory_runs = memory_runs || jsonb_build_object('memory_client:18420000-0000-0000-0000-0000000000aa', now() - interval '9 days', 'memory_client:18420000-0000-0000-0000-0000000000bb', 'not a time')
 WHERE workspace_id = '11111111-1111-1111-1111-111111111111';
SET LOCAL ROLE service_role;
SELECT is(public.assistant_tick_tried_at('11111111-1111-1111-1111-111111111111', 'memory_client', '18420000-0000-0000-0000-0000000000bb'), '-infinity'::timestamptz,
  'A9 a mark that is not a time reads as never tried, and fails nothing');
SELECT public.assistant_tick_mark_tried('11111111-1111-1111-1111-111111111111', 'memory_client', '18420000-0000-0000-0000-000000000001');
RESET ROLE;
SELECT is((SELECT array_agg(k ORDER BY k) FROM jsonb_object_keys((SELECT memory_runs FROM public.workspace_assistant_state WHERE workspace_id = '11111111-1111-1111-1111-111111111111')) k),
  ARRAY['memory_client:18420000-0000-0000-0000-000000000001', 'next_steps:18410000-0000-0000-0000-000000000001'],
  'A10 marking keeps the last eight days only: the old mark and the bad one are gone');
SELECT ok(octet_length((SELECT memory_runs::text FROM public.workspace_assistant_state WHERE workspace_id = '11111111-1111-1111-1111-111111111111')) < 300,
  'A11 the marks stay small');
SET LOCAL ROLE service_role;

-- ── B. The material ──────────────────────────────────────────────────────────

SELECT ok(public.assistant_tick_memory_material('11111111-1111-1111-1111-111111111111', 'project', '18410000-0000-0000-0000-000000000001', false, true, false)::text NOT LIKE '%80000%',
  'B1 money switch off: no bid budget');
SELECT ok(public.assistant_tick_memory_material('11111111-1111-1111-1111-111111111111', 'project', '18410000-0000-0000-0000-000000000001', true, true, false)::text LIKE '%80000%',
  'B2 money switch on: the bid budget');
SELECT ok(public.assistant_tick_memory_material('11111111-1111-1111-1111-111111111111', 'project', '18410000-0000-0000-0000-000000000001', false, true, false)::text NOT LIKE '%Acme%',
  'B3 client-records switch off: no client');
SELECT ok(public.assistant_tick_memory_material('11111111-1111-1111-1111-111111111111', 'project', '18410000-0000-0000-0000-000000000001', false, true, true)::text LIKE '%Acme%',
  'B4 client-records switch on: the client');
SELECT ok(public.assistant_tick_memory_material('11111111-1111-1111-1111-111111111111', 'project', '18410000-0000-0000-0000-000000000001', false, true, false)::text LIKE '%SHARED-MARK-184%',
  'B5 notes on: the shared notes');
SELECT ok(public.assistant_tick_next_steps_material('11111111-1111-1111-1111-111111111111', '18410000-0000-0000-0000-000000000001', false, false)::text NOT LIKE '%SHARED-MARK-184%',
  'B6 notes off: no shared notes in the next steps'' material');
SELECT ok(public.assistant_tick_memory_material('11111111-1111-1111-1111-111111111111', 'project', '18410000-0000-0000-0000-000000000001', true, true, true)::text NOT LIKE '%PERSONAL-MARK-184%'
      AND public.assistant_tick_next_steps_material('11111111-1111-1111-1111-111111111111', '18410000-0000-0000-0000-000000000001', true, true)::text NOT LIKE '%PERSONAL-MARK-184%'
      AND public.assistant_tick_memory_material('11111111-1111-1111-1111-111111111111', 'client', '18420000-0000-0000-0000-000000000001', true, true, true)::text NOT LIKE '%PERSONAL-MARK-184%'
      AND public.assistant_tick_brief_data('11111111-1111-1111-1111-111111111111')::text NOT LIKE '%PERSONAL-MARK-184%',
  'B7 every switch on: a personal note reaches no input');
SELECT is(public.t184_err($$SELECT public.assistant_tick_memory_material('11111111-1111-1111-1111-111111111111', 'project', '18410000-0000-0000-0000-000000000001', true, false, true)$$), '22023',
  'B8 memory with the notes switch off is refused');
SELECT is(public.t184_err($$SELECT public.assistant_tick_memory_material('11111111-1111-1111-1111-111111111111', 'client', '18420000-0000-0000-0000-000000000001', true, true, false)$$), '22023',
  'B9 a client''s memory with client records off is refused');
SELECT is(public.t184_err($$SELECT public.assistant_tick_memory_material('11111111-1111-1111-1111-111111111111', 'project', '18410000-0000-0000-0000-000000000003', true, true, true)$$), '22023',
  'B10 another company''s project is refused');
SELECT is(public.t184_err($$SELECT public.assistant_tick_next_steps_material('11111111-1111-1111-1111-111111111111', '18410000-0000-0000-0000-000000000002', true, true)$$), '22023',
  'B11 a private project is refused');
SELECT is(public.t184_err($$SELECT public.assistant_tick_memory_material('11111111-1111-1111-1111-111111111111', 'client', '18420000-0000-0000-0000-000000000002', true, true, true)$$), '22023',
  'B12 another company''s client is refused');

-- ── C. Writing the memory ────────────────────────────────────────────────────

SELECT is(public.assistant_tick_save_memory('11111111-1111-1111-1111-111111111111', 'project', '18410000-0000-0000-0000-000000000001', 0, 'first entry') ->> 'saved', 'true', 'C1 a new memory page is written');
SELECT is(public.assistant_tick_save_memory('11111111-1111-1111-1111-111111111111', 'project', '18410000-0000-0000-0000-000000000001', 0, 'clash') ->> 'saved', 'false', 'C2 from an old revision: not saved, the page as it is comes back');
SELECT is(public.assistant_tick_save_memory('11111111-1111-1111-1111-111111111111', 'project', '18410000-0000-0000-0000-000000000001', 1, E'second entry\n\nfirst entry') ->> 'saved', 'true', 'C3 from the revision read: saved');
SELECT is(public.t184_err($$SELECT public.assistant_tick_save_memory('11111111-1111-1111-1111-111111111111', 'project', '18410000-0000-0000-0000-000000000003', 0, 'x')$$), '22023',
  'C4 another company''s project: refused');
RESET ROLE;
SELECT is((SELECT body FROM public.project_notes WHERE project_id = '18410000-0000-0000-0000-000000000001' AND kind = 'shared'), 'SHARED-MARK-184', 'C5 the shared page is untouched');
SELECT is((SELECT body FROM public.project_notes WHERE project_id = '18410000-0000-0000-0000-000000000001' AND kind = 'memory'), E'second entry\n\nfirst entry', 'C6 the memory page holds the newest on top');
SELECT is((SELECT via FROM public.edit_history WHERE entity_type = 'project_notes' AND project_id = '18410000-0000-0000-0000-000000000001' ORDER BY id DESC LIMIT 1), 'scheduled',
  'C7 its history reads as the timer''s, never a person''s');

-- ── D. Next steps ────────────────────────────────────────────────────────────

SET LOCAL ROLE service_role;
SELECT is(public.assistant_tick_save_next_steps('11111111-1111-1111-1111-111111111111', '18410000-0000-0000-0000-000000000001', '[{"text":"Send the revised bid to Zenith"}]'), true, 'D1 written');
SELECT is(public.t184_err($$SELECT public.assistant_tick_save_next_steps('11111111-1111-1111-1111-111111111111', '18410000-0000-0000-0000-000000000001',
  (SELECT jsonb_agg(jsonb_build_object('text', 'step ' || g)) FROM generate_series(1, 21) g))$$), '22023', 'D2 twenty-one items: refused');
SELECT is(public.t184_err($$SELECT public.assistant_tick_save_next_steps('11111111-1111-1111-1111-111111111111', '18410000-0000-0000-0000-000000000001',
  jsonb_build_array(jsonb_build_object('text', repeat('y', 501))))$$), '22023', 'D3 a step over 500 characters: refused');
SELECT is(public.t184_err($$SELECT public.assistant_tick_save_next_steps('11111111-1111-1111-1111-111111111111', '18410000-0000-0000-0000-000000000001',
  '[{"text":"ok","by":"someone"}]')$$), '22023', 'D4 anything beside the text: refused');
SELECT is(public.t184_err($$SELECT public.assistant_tick_save_next_steps('11111111-1111-1111-1111-111111111111', '18410000-0000-0000-0000-000000000003',
  '[{"text":"x"}]')$$), '22023', 'D5 another company''s project: refused');
RESET ROLE;
SELECT ok((SELECT written_at IS NOT NULL AND items = '[{"text":"Send the revised bid to Zenith"}]'::jsonb FROM public.project_next_steps
            WHERE project_id = '18410000-0000-0000-0000-000000000001'), 'D6 stored as items of { text }, with when');
SELECT public.t184_as('18400000-0000-0000-0000-000000000001', 'user');
SET LOCAL ROLE authenticated;
SELECT is((SELECT count(*)::int FROM public.project_next_steps), 0, 'D7 a basic user who does not manage the project reads none');
RESET ROLE;
SELECT public.t184_as('aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa', 'admin');
SET LOCAL ROLE authenticated;
SELECT is((SELECT count(*)::int FROM public.project_next_steps), 1, 'D8 the admin reads them');
RESET ROLE;
SELECT public.t184_as(NULL, NULL);

-- ── E. Failing controls (planted here, rolled back) ──────────────────────────

CREATE OR REPLACE FUNCTION public.assistant_tick_memory_candidates(p_workspace uuid, p_subject text, p_older_than timestamptz, p_limit integer)
RETURNS TABLE (id uuid, title text) LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
#variable_conflict use_column
BEGIN
  RETURN QUERY SELECT p.id, p.title FROM public.projects p
   WHERE p.deleted_at IS NULL AND NOT COALESCE(p.is_private, false) AND p.personal_owner_id IS NULL
     AND p.sales_stage IN ('discovery', 'bidding', 'active')
     AND EXISTS (SELECT 1 FROM public.edit_history h WHERE h.project_id = p.id AND (h.via IS NULL OR h.via IN ('app', 'assistant', 'assistant_slack')));
END; $$;
SET LOCAL ROLE service_role;
SELECT ok('18410000-0000-0000-0000-000000000003'::uuid IN (SELECT id FROM public.assistant_tick_memory_candidates('11111111-1111-1111-1111-111111111111', 'project', now(), 20)),
  'E1 control: without the company clause, another company''s project is due (A1 would fail)');
RESET ROLE;

CREATE OR REPLACE FUNCTION public.assistant_tick_project_material(p_workspace uuid, p_project uuid, p_money boolean, p_notes boolean, p_clients boolean)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  RETURN jsonb_build_array(jsonb_build_object('title', 'Deal', 'text',
    (SELECT 'Bid budget: ' || d.bid_budget FROM public.project_deals d WHERE d.project_id = p_project)));
END; $$;
SELECT ok(public.assistant_tick_memory_material('11111111-1111-1111-1111-111111111111', 'project', '18410000-0000-0000-0000-000000000001', false, true, false)::text LIKE '%80000%',
  'E2 control: without the money switch, the bid budget leaves (B1 would fail)');

SELECT * FROM finish();
ROLLBACK;
