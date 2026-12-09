// =============================================================================
// gridSuite.js: writes the role grid's database suite (165_assistant_grid.sql)
// from the assistant's field description and one table of people.
//
// The executor's own tests run on an in-memory WILSON (fakeWorld.js). This
// suite runs the same kinds of statements on real Postgres, as real fixture
// people, so the database's answers and the fake's cannot drift apart:
//   * every column the field description names exists on its table (an
//     optional one only where this branch's migrations add it);
//   * project_access_verdict answers each person as the executor reads it;
//   * each person reads and changes each kind exactly as the database allows,
//     today, and after build 6's reviewer rule (migration 0151: the suite reads
//     whether can_write_production_items still has 0150's body, which 0150 pins).
//
// Clients and client links (0141) are not in this grid: their rules are 0141's
// own suite. A project's changes are not in section C: its money and write
// columns are section B's verdict.
//
// gridSuite.test.js fails when the committed suite is not what this writes;
// ASSISTANT_GRID_WRITE=1 writes it.
// =============================================================================

import { KINDS } from '../../../supabase/functions/_shared/assistant/fields.ts'

const WS_A = '11111111-1111-1111-1111-111111111111'
const WS_B = '22222222-2222-2222-2222-222222222222'
const PROJECT = 'aaaa1111-0000-0000-0000-000000000001' // tests.rls_setup's project A

/** The role table's people, as the database knows them (contract 5.2), on project A. */
export const PEOPLE = [
  { key: 'admin', id: 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa', ws: WS_A, role: 'admin', seat: null, made: true },
  { key: 'cmgr', id: '16500000-0000-4000-8000-0000000000c1', ws: WS_A, role: 'manager', seat: null },
  { key: 'cmgr_seat', id: '16500000-0000-4000-8000-0000000000c2', ws: WS_A, role: 'manager', seat: 'manager' },
  { key: 'pm_basic', id: '16500000-0000-4000-8000-0000000000c3', ws: WS_A, role: 'user', seat: 'manager' },
  { key: 'reviewer', id: '16500000-0000-4000-8000-0000000000c4', ws: WS_A, role: 'user', seat: 'reviewer' },
  { key: 'basic', id: '16500000-0000-4000-8000-0000000000c5', ws: WS_A, role: 'user', seat: 'member' },
  { key: 'other', id: 'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb', ws: WS_B, role: 'admin', seat: null, made: true },
]

/** What the database answers a person on a staffed project, by the contracts. `after6`: build 6's 0151 is in force. */
export function dbTruth(person, kind, after6) {
  const open = person.ws === WS_A
  const money = open && (person.role === 'admin' || person.seat === 'manager')
  const write = open && (person.role === 'admin' || person.role === 'manager' || person.seat === 'manager' || person.seat === 'member')
  const production = ['assets', 'scenes', 'shots', 'levels', 'experiences'].includes(kind)
  const writeItem = write || (after6 && open && person.seat === 'reviewer' && production)
  return { open, money, write, writeItem }
}

/** The kinds this branch's schema carries (another build's tables and columns join when they merge). */
export const GRID_KINDS = ['projects', 'phases', 'milestones', 'tasks', 'task_links', 'assets', 'scenes', 'shots', 'levels', 'experiences']

const ITEM = {
  projects: PROJECT,
  phases: '16500000-0000-4000-8000-0000000000e1',
  milestones: '16500000-0000-4000-8000-0000000000e2',
  tasks: '16500000-0000-4000-8000-0000000000e3',
  task_links: '16500000-0000-4000-8000-0000000000e4',
  assets: '16500000-0000-4000-8000-0000000000e5',
  scenes: '16500000-0000-4000-8000-0000000000e6',
  shots: '16500000-0000-4000-8000-0000000000e7',
  levels: '16500000-0000-4000-8000-0000000000e8',
  experiences: '16500000-0000-4000-8000-0000000000e9',
}

const q = (s) => `'${String(s).replace(/'/g, "''")}'`

/** The md5 of can_write_production_items' body as 0150 pins it (0150's own guard); gridSuite.test.js ties the two. */
export const PIN_0150 = '91499eba644de6058447af1f16a366d2'

/** Optional columns (another build's) that this branch's migrations already add: 0141 and 0150. */
export const ON_BRANCH = new Set([
  'projects.sales_stage', 'projects.client_id',
  'assets.assignee_id', 'scenes.assignee_id', 'shots.assignee_id', 'levels.assignee_id', 'experiences.assignee_id',
])

function columnsOf(kindName) {
  const kind = KINDS[kindName]
  return Object.values(kind.fields)
    .filter((f) => !f.side && (!f.optional || ON_BRANCH.has(`${kindName}.${f.column}`)))
    .map((f) => f.column)
}

export function gridSuiteSql() {
  const lines = []
  let n = 0
  const test = (sql) => { n += 1; lines.push(sql) }

  // A. Every column the field description names exists.
  const columnTests = []
  for (const k of GRID_KINDS) {
    const table = KINDS[k].table
    for (const col of columnsOf(k)) columnTests.push(`SELECT has_column('public', ${q(table)}, ${q(col)}, ${q(`A: ${table}.${col} is a column the assistant names`)});`)
  }

  // B. The verdict, as each person (company role, seat, open, write, money).
  const verdictTests = PEOPLE.map((p) => {
    const t = dbTruth(p, 'tasks', false)
    const want = t.open
      ? `{"company_role": ${p.role ? `"${p.role}"` : 'null'}, "seat": ${p.seat ? `"${p.seat}"` : 'null'}, "can_open": true, "can_write": ${t.write}, "can_access_money": ${t.money}, "can_access_deal": ${t.money}, "can_access_notes": ${t.money}, "is_staffed": true}`
      : '{"company_role": null, "seat": null, "can_open": false, "can_write": false, "can_access_money": false, "can_access_deal": false, "can_access_notes": false, "is_staffed": false}'
    return [
      `SELECT public.t165_as(${q(p.id)}, ${q(p.role)}, ${q(p.ws)});`,
      `SELECT is((SELECT jsonb_build_object('company_role', v.company_role, 'seat', v.seat, 'can_open', v.can_open, 'can_write', v.can_write, 'can_access_money', v.can_access_money, 'can_access_deal', v.can_access_deal, 'can_access_notes', v.can_access_notes, 'is_staffed', v.is_staffed) FROM public.project_access_verdict(${q(PROJECT)}) v), ${q(want)}::jsonb, ${q(`B: the verdict for ${p.key}`)});`,
    ]
  })

  // C. Reading and changing each kind, as each person: the data layer's own statement shapes.
  const accessTests = []
  for (const p of PEOPLE) {
    accessTests.push(`SELECT public.t165_as(${q(p.id)}, ${q(p.role)}, ${q(p.ws)});`)
    for (const k of GRID_KINDS) {
      const kind = KINDS[k]
      const cols = ['id', ...columnsOf(k)].join(', ')
      const t = dbTruth(p, k, false)
      const t6 = dbTruth(p, k, true)
      const readWant = t.open ? '1' : '0'
      accessTests.push(`SELECT is(public.t165_n(${q(`SELECT ${cols} FROM public.${kind.table} WHERE id = '${ITEM[k]}'`)}), ${q(readWant)}, ${q(`C: ${p.key} ${t.open ? 'reads' : 'cannot read'} ${k}`)});`)
      // The executor never writes a project row through a basic user, and the database's own rule for it is not the item rule: skip it here.
      if (k === 'projects') continue
      const nameCol = kind.nameColumn
      const upd = `WITH u AS (UPDATE public.${kind.table} SET ${nameCol} = ${nameCol} WHERE id = '${ITEM[k]}' RETURNING 1) SELECT count(*) FROM u`
      const today = t.writeItem ? '1' : 'refused'
      const after = t6.writeItem ? '1' : 'refused'
      const want = today === after ? q(today) : `CASE WHEN public.t165_after6() THEN ${q(after)} ELSE ${q(today)} END`
      accessTests.push(`SELECT is(public.t165_w(${q(upd)}), ${want}, ${q(`C: ${p.key} ${today === '1' ? 'changes' : 'cannot change'} ${k}${today !== after ? ' (after 0151: ' + (after === '1' ? 'changes' : 'cannot change') + ')' : ''}`)});`)
    }
  }

  for (const s of columnTests) test(s)
  const body = [
    ...lines,
    '',
    '-- ── B. The verdict, as each person ───────────────────────────────────────────',
    '',
    'SET LOCAL ROLE authenticated;',
  ]
  for (const pair of verdictTests) { body.push(pair[0]); body.push(pair[1]); n += 1 }
  body.push('', '-- ── C. Reading and changing each kind, as each person ───────────────────────', '')
  for (const s of accessTests) { body.push(s); if (s.startsWith('SELECT is(')) n += 1 }
  body.push('RESET ROLE;', '')

  const seats = PEOPLE.filter((p) => p.seat).map((p) => `  (${q(PROJECT)}, ${q(p.id)}, ${q(WS_A)}, ${q(p.seat)})`).join(',\n')
  const made = PEOPLE.filter((p) => !p.made)
  const users = made.map((p) => `  (${q(p.id)}, ${q(`${p.key}@grid.test.local`)}, crypt('testpw', gen_salt('bf')), now(), '{"provider":"email","providers":["email"]}'::jsonb, '{}'::jsonb, 'authenticated', 'authenticated', '00000000-0000-0000-0000-000000000000', now(), now())`).join(',\n')
  const members = made.map((p) => `  (${q(p.ws)}, ${q(p.id)}, ${q(p.role)}, ${q(p.key)}, ${q(p.key)}, true)`).join(',\n')

  return `-- =============================================================================
-- 165_assistant_grid.sql: the assistant's role grid, on real Postgres.
--
-- GENERATED by src/cloud/assistant/gridSuite.js from the assistant's field
-- description (supabase/functions/_shared/assistant/fields.ts) and its table
-- of people. Do not edit by hand: change the generator and run
--   ASSISTANT_GRID_WRITE=1 npx vitest run src/cloud/assistant/gridSuite.test.js
--
-- A. Every column the field description names exists on its table (an
--    optional one only where this branch's migrations add it: 0141, 0150).
-- B. project_access_verdict answers each of the role table's people as the
--    executor reads them: admin; company manager without and with the manager
--    seat; a project's manager who is a basic user company-wide; reviewer;
--    basic user (member seat); a member of another company.
-- C. Each person reads each kind, and changes each kind but projects (whose
--    write and money columns are B's verdict), with the data layer's own
--    statement shapes. A reviewer's change of the production kinds follows
--    build 6's rule once 0151 has restated can_write_production_items (the
--    suite compares its body with the one 0150 pins). Clients and client
--    links are 0141's own suite.
-- =============================================================================

BEGIN;
SELECT plan(${n});

SELECT * FROM tests.rls_setup();

INSERT INTO auth.users (id, email, encrypted_password, email_confirmed_at, raw_app_meta_data, raw_user_meta_data, aud, role, instance_id, created_at, updated_at) VALUES
${users}
ON CONFLICT (id) DO NOTHING;
INSERT INTO public.workspace_members (workspace_id, user_id, app_role, username, display_name, is_active) VALUES
${members}
ON CONFLICT (workspace_id, user_id) DO UPDATE SET app_role = EXCLUDED.app_role, is_active = true;
INSERT INTO public.project_members (project_id, user_id, workspace_id, project_role) VALUES
${seats}
ON CONFLICT (project_id, user_id) DO UPDATE SET project_role = EXCLUDED.project_role;

-- One thing of each kind on project A.
INSERT INTO public.phases (id, project_id, name) VALUES (${q(ITEM.phases)}, ${q(PROJECT)}, 'Grid phase');
INSERT INTO public.milestones (id, project_id, workspace_id, title) VALUES (${q(ITEM.milestones)}, ${q(PROJECT)}, ${q(WS_A)}, 'Grid milestone');
INSERT INTO public.tasks (id, project_id, workspace_id, title, assignee_id) VALUES (${q(ITEM.tasks)}, ${q(PROJECT)}, ${q(WS_A)}, 'Grid task', ${q(PEOPLE.find((p) => p.key === 'basic').id)});
INSERT INTO public.task_links (id, task_id, label, url) VALUES (${q(ITEM.task_links)}, ${q(ITEM.tasks)}, 'Grid link', 'https://example.com/grid');
INSERT INTO public.assets (id, project_id, workspace_id, name) VALUES (${q(ITEM.assets)}, ${q(PROJECT)}, ${q(WS_A)}, 'Grid asset');
INSERT INTO public.scenes (id, project_id, workspace_id, name) VALUES (${q(ITEM.scenes)}, ${q(PROJECT)}, ${q(WS_A)}, 'Grid scene');
INSERT INTO public.shots (id, project_id, workspace_id, scene_id, name) VALUES (${q(ITEM.shots)}, ${q(PROJECT)}, ${q(WS_A)}, ${q(ITEM.scenes)}, 'Grid shot');
INSERT INTO public.levels (id, project_id, workspace_id, name) VALUES (${q(ITEM.levels)}, ${q(PROJECT)}, ${q(WS_A)}, 'Grid level');
INSERT INTO public.experiences (id, project_id, workspace_id, name) VALUES (${q(ITEM.experiences)}, ${q(PROJECT)}, ${q(WS_A)}, 'Grid experience');

CREATE FUNCTION public.t165_as(p_user uuid, p_role text, p_ws uuid) RETURNS void LANGUAGE plpgsql AS $f$
BEGIN
  PERFORM set_config('request.jwt.claims', json_build_object('sub', p_user, 'role', 'authenticated',
    'app_metadata', json_build_object('workspace_id', p_ws, 'app_role', p_role))::text, true);
END;
$f$;
-- How many rows a read answers, as text.
CREATE FUNCTION public.t165_n(p_sql text) RETURNS text LANGUAGE plpgsql AS $f$
DECLARE
  c bigint;
BEGIN
  EXECUTE format('SELECT count(*) FROM (%s) s', p_sql) INTO c;
  RETURN c::text;
EXCEPTION WHEN OTHERS THEN
  RETURN SQLSTATE;
END;
$f$;
-- Whether a change went through: '1', or 'refused' (no row, or the row rules said no).
-- The statement counts its own rows: a data-changing WITH must stand at the top.
CREATE FUNCTION public.t165_w(p_sql text) RETURNS text LANGUAGE plpgsql AS $f$
DECLARE
  c bigint;
BEGIN
  EXECUTE p_sql INTO c;
  RETURN CASE WHEN c = 1 THEN '1' ELSE 'refused' END;
EXCEPTION WHEN insufficient_privilege THEN
  RETURN 'refused';
END;
$f$;
-- Whether build 6's reviewer rule (migration 0151) is in force: 0151 restates
-- can_write_production_items, so its body is no longer the one 0150 pins.
CREATE FUNCTION public.t165_after6() RETURNS boolean LANGUAGE sql STABLE AS $f$
  SELECT coalesce((SELECT md5(replace(prosrc, chr(13), '')) IS DISTINCT FROM '${PIN_0150}'
                     FROM pg_proc WHERE oid = to_regprocedure('public.can_write_production_items(uuid)')), false)
$f$;
GRANT EXECUTE ON FUNCTION public.t165_as(uuid, text, uuid), public.t165_n(text), public.t165_w(text), public.t165_after6() TO authenticated;

-- ── A. The columns the field description names ───────────────────────────────

${body.join('\n')}
SELECT * FROM finish();
ROLLBACK;
`
}
