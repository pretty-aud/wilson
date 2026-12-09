// =============================================================================
// fakeWorld.js: an in-memory WILSON for the assistant's tests.
//
// One seeded company world (made-up names only), and `personDb(world, who)`,
// a PersonDb that answers as WILSON's database would answer that person:
// the same rows, the same refusals, the same history. Its rules mirror the
// database's own as the contracts state them (CONTRACT_DATA 3, CONTRACT_RULES
// 3 and 4); `world.rules` says whether build 6's reviewer and no-team rule is
// in force ('after6') or not yet ('today').
//
// Poison: every money value, notes page and personal page holds a marker the
// leak sweep looks for in everything a tool hands the model.
// =============================================================================

import { DbRefused } from '../../../supabase/functions/_shared/assistant/door.ts'

export const WS_A = '11111111-1111-4111-8111-111111111111'
export const WS_B = '22222222-2222-4222-8222-222222222222'

export const P = {
  kim: 'a0000000-0000-4000-8000-00000000000a', // admin of A
  lee: 'a0000000-0000-4000-8000-00000000000b', // company manager of A, no seat on Billboard
  dana: 'a0000000-0000-4000-8000-00000000000c', // company manager of A, manager seat on Billboard
  pat: 'a0000000-0000-4000-8000-00000000000d', // basic user of A, manager seat on Billboard
  rae: 'a0000000-0000-4000-8000-00000000000e', // basic user of A, reviewer seat on Billboard
  sam: 'a0000000-0000-4000-8000-00000000000f', // basic user of A, member seat on Billboard
  max: 'a0000000-0000-4000-8000-000000000010', // basic user of A, member seat on Billboard
  oli: 'b0000000-0000-4000-8000-00000000000a', // admin of company B
}

export const IDS = {
  billboard: 'b1000000-0000-4000-8000-000000000001',
  zenith: 'b1000000-0000-4000-8000-000000000002', // no team
  secret: 'b1000000-0000-4000-8000-000000000003', // private, made by Kim
  acmeB: 'b1000000-0000-4000-8000-000000000004', // company B's project
  tSam: 'c1000000-0000-4000-8000-000000000001',
  tRae: 'c1000000-0000-4000-8000-000000000002',
  tMax: 'c1000000-0000-4000-8000-000000000003',
  tZenith: 'c1000000-0000-4000-8000-000000000004',
  tB: 'c1000000-0000-4000-8000-000000000005',
  aSam: 'd1000000-0000-4000-8000-000000000001',
  aNone: 'd1000000-0000-4000-8000-000000000002',
  level: 'e1000000-0000-4000-8000-000000000001',
  scene: 'e1000000-0000-4000-8000-000000000002',
  phase: 'f1000000-0000-4000-8000-000000000001',
  milestone: 'f1000000-0000-4000-8000-000000000002',
  linkSam: 'f2000000-0000-4000-8000-000000000001',
  payment: 'f3000000-0000-4000-8000-000000000001',
  client: 'f4000000-0000-4000-8000-000000000001',
  course: 'f5000000-0000-4000-8000-000000000001',
  subject: 'f5000000-0000-4000-8000-000000000002',
}

/** Markers that must never reach a person or a place that may not have them. */
export const POISON = {
  bid: 81234.56,
  actual: 70321.09,
  payment: 23456.78,
  bidDays: 17.25,
  loggedDays: 3.125,
  shared: 'NOTE-POISON-SHARED',
  memory: 'NOTE-POISON-MEMORY',
  personalSam: 'PERSONAL-POISON-SAM',
  personalKim: 'PERSONAL-POISON-KIM',
  clientEmail: 'poison-contact@example.com',
  detail: 'DETAIL-POISON-MAX',
}

const clone = (v) => JSON.parse(JSON.stringify(v))
let uuidCounter = 0
export function newId() {
  uuidCounter += 1
  return `9${String(uuidCounter).padStart(7, '0')}-0000-4000-8000-${String(uuidCounter).padStart(12, '0')}`
}

export function makeWorld(opts = {}) {
  const t = (id, project, title, assignee, more = {}) => ({ id, project_id: project, workspace_id: WS_A, title, status: 'in_progress', priority: 'medium', assignee_id: assignee, reviewer_id: null, start_date: null, end_date: null, description: `Work on ${title}`, notes: '', phase_id: null, assigned_role_slug: null, bid_days: POISON.bidDays, logged_days: POISON.loggedDays, deleted_at: null, ...more })
  return {
    rules: opts.rules ?? 'after6',
    members: [
      { workspace_id: WS_A, user_id: P.kim, app_role: 'admin', is_active: true, display_name: 'Kim', username: 'kim', title: 'Producer' },
      { workspace_id: WS_A, user_id: P.lee, app_role: 'manager', is_active: true, display_name: 'Lee', username: 'lee', title: null },
      { workspace_id: WS_A, user_id: P.dana, app_role: 'manager', is_active: true, display_name: 'Dana', username: 'dana', title: null },
      { workspace_id: WS_A, user_id: P.pat, app_role: 'user', is_active: true, display_name: 'Pat', username: 'pat', title: null },
      { workspace_id: WS_A, user_id: P.rae, app_role: 'user', is_active: true, display_name: 'Rae', username: 'rae', title: null },
      { workspace_id: WS_A, user_id: P.sam, app_role: 'user', is_active: true, display_name: 'Sam', username: 'sam', title: 'Rigger' },
      { workspace_id: WS_A, user_id: P.max, app_role: 'user', is_active: true, display_name: 'Max', username: 'max', title: null },
      { workspace_id: WS_B, user_id: P.oli, app_role: 'admin', is_active: true, display_name: 'Oli', username: 'oli', title: null },
    ],
    seats: [
      { project_id: IDS.billboard, user_id: P.dana, project_role: 'manager' },
      { project_id: IDS.billboard, user_id: P.pat, project_role: 'manager' },
      { project_id: IDS.billboard, user_id: P.rae, project_role: 'reviewer' },
      { project_id: IDS.billboard, user_id: P.sam, project_role: 'member' },
      { project_id: IDS.billboard, user_id: P.max, project_role: 'member' },
      { project_id: IDS.acmeB, user_id: P.oli, project_role: 'manager' },
    ],
    tables: {
      projects: [
        { id: IDS.billboard, workspace_id: WS_A, title: 'Billboard', status: 'active', sales_stage: 'bidding', client_id: IDS.client, client_name: 'Acme', project_type: 'commercial', start_date: '2026-12-01', end_date: '2027-02-01', description: 'A 30 second spot', producer_id: P.dana, director_id: null, budget_currency: 'USD', is_private: false, personal_owner_id: null, created_by: P.kim, budget_total: POISON.bid, deleted_at: null, created_at: '2026-11-01T00:00:00Z' },
        { id: IDS.zenith, workspace_id: WS_A, title: 'Zenith', status: 'active', sales_stage: null, client_id: null, client_name: 'Zenith Co', project_type: null, start_date: null, end_date: null, description: '', producer_id: null, director_id: null, budget_currency: 'EUR', is_private: false, personal_owner_id: null, created_by: P.kim, budget_total: null, deleted_at: null, created_at: '2026-11-01T00:00:00Z' },
        { id: IDS.secret, workspace_id: WS_A, title: 'Secret pitch', status: 'draft', sales_stage: null, client_id: null, client_name: null, project_type: null, start_date: null, end_date: null, description: 'private', producer_id: null, director_id: null, budget_currency: 'USD', is_private: true, personal_owner_id: null, created_by: P.kim, budget_total: null, deleted_at: null, created_at: '2026-11-01T00:00:00Z' },
        { id: IDS.acmeB, workspace_id: WS_B, title: 'Other company job', status: 'active', sales_stage: null, client_id: null, client_name: 'Northwind', project_type: null, start_date: null, end_date: null, description: 'B only', producer_id: null, director_id: null, budget_currency: 'USD', is_private: false, personal_owner_id: null, created_by: P.oli, budget_total: null, deleted_at: null, created_at: '2026-11-01T00:00:00Z' },
      ],
      tasks: [
        t(IDS.tSam, IDS.billboard, 'Rigging', P.sam),
        t(IDS.tRae, IDS.billboard, 'Review lighting', P.rae),
        t(IDS.tMax, IDS.billboard, 'Layout', P.max, { description: POISON.detail }),
        t(IDS.tZenith, IDS.zenith, 'Zenith brief', null),
        { ...t(IDS.tB, IDS.acmeB, 'B task', P.oli), workspace_id: WS_B },
      ],
      assets: [
        { id: IDS.aSam, project_id: IDS.billboard, workspace_id: WS_A, name: 'Hero Car', type: 'vehicle', status: 'in_progress', description: 'red', start_date: null, due_date: null, phase_id: null, assignee_id: P.sam, deleted_at: null },
        { id: IDS.aNone, project_id: IDS.billboard, workspace_id: WS_A, name: 'Street', type: 'environment', status: 'not_started', description: POISON.detail, start_date: null, due_date: null, phase_id: null, assignee_id: null, deleted_at: null },
      ],
      levels: [{ id: IDS.level, project_id: IDS.billboard, workspace_id: WS_A, name: 'Level 1', status: 'not_started', description: '', notes: '', start_date: null, end_date: null, assignee_id: null }],
      experiences: [],
      scenes: [{ id: IDS.scene, project_id: IDS.billboard, workspace_id: WS_A, name: 'SC001', scene_number: 1, status: 'not_started', type: 'interior', description: '', notes: '', start_date: null, end_date: null, assignee_id: null }],
      shots: [],
      phases: [{ id: IDS.phase, project_id: IDS.billboard, name: 'Pre-production', status: 'in_progress', description: '', start_date: null, end_date: null, parent_phase_id: null, deleted_at: null }],
      milestones: [{ id: IDS.milestone, project_id: IDS.billboard, workspace_id: WS_A, title: 'Delivery', date: '2027-02-01', description: '', phase_id: null, deleted_at: null }],
      task_links: [{ id: IDS.linkSam, task_id: IDS.tSam, label: 'Board', url: 'https://example.com/board' }],
      task_items: [{ id: newId(), task_id: IDS.tSam, project_id: IDS.billboard, entity_type: 'asset', entity_id: IDS.aSam, position: 0 }],
      task_dependencies: [],
      project_members: null, // read from seats
      project_deals: [{ id: newId(), project_id: IDS.billboard, bid_budget: POISON.bid, actual_budget: POISON.actual, award_chance: 60 }],
      project_payments: [{ id: IDS.payment, project_id: IDS.billboard, label: 'Deposit', amount: POISON.payment, due: '2026-12-15', invoiced_on: '2026-12-01', paid_on: null, sort_order: 0 }],
      project_links: [],
      project_notes: [
        { id: newId(), project_id: IDS.billboard, kind: 'shared', body: POISON.shared, revision: 3 },
        { id: newId(), project_id: IDS.billboard, kind: 'memory', body: POISON.memory, revision: 1 },
      ],
      client_notes: [],
      company_notes: [],
      project_personal_notes: [
        { project_id: IDS.billboard, user_id: P.sam, body: POISON.personalSam, revision: 2 },
        { project_id: IDS.billboard, user_id: P.kim, body: POISON.personalKim, revision: 1 },
      ],
      clients: [{ id: IDS.client, workspace_id: WS_A, name: 'Acme', industry: 'Retail', website: 'https://acme.example', poc_name: 'Jo', poc_email: POISON.clientEmail, hq_location: null, timezone: null, created_by: P.kim, deleted_at: null }],
      client_links: [],
      assistant_pending: [],
      reminders: [],
      workspace_assistant_settings: [],
      edit_history: [],
      otter_courses: [{ id: IDS.course, workspace_id: WS_A, owner_id: P.kim, name: 'Houdini basics', course_type: 'software', skill_level: 'beginner', visibility: 'shared' }],
      otter_subjects: [{
        id: IDS.subject, course_id: IDS.course, workspace_id: WS_A, title: 'Baking textures', description: 'How to bake a texture', subject_order: 0,
        section_outlines: [], sections: [{ id: 'section_1', title: 'Baking', lessons: [
          { id: 'lesson_1_1', title: 'Bake a texture', content: 'To bake a texture, add a bake node and render the maps.', key_takeaways: ['bake', 'maps', 'render'], practice_prompt: 'Bake one map.' },
        ] }],
      }],
    },
  }
}

// ── The database's rules, as the contracts state them ───────────────────────

function member(world, user, ws) {
  return world.members.find((m) => m.user_id === user && m.workspace_id === ws && m.is_active) ?? null
}
function project(world, id) {
  return world.tables.projects.find((p) => p.id === id && !p.deleted_at) ?? null
}
function seat(world, projectId, user) {
  return world.seats.find((s) => s.project_id === projectId && s.user_id === user)?.project_role ?? null
}

export function verdictOf(world, who, projectId) {
  const p = project(world, projectId)
  const m = member(world, who.userId, who.workspaceId)
  const none = { project_id: projectId, can_open: false }
  if (!p || !m || p.workspace_id !== who.workspaceId) return none
  const role = m.app_role
  if (p.is_private && p.created_by !== who.userId && role !== 'admin') return none
  const s = seat(world, projectId, who.userId)
  const staffed = world.seats.some((x) => x.project_id === projectId)
  const writeToday = role === 'admin' || role === 'manager' || !staffed || s === 'manager' || s === 'member'
  const write = world.rules === 'after6' ? (role === 'admin' || role === 'manager' || (staffed && (s === 'manager' || s === 'member'))) : writeToday
  const money = role === 'admin' || s === 'manager'
  return {
    project_id: projectId, company_role: role, seat: s, is_staffed: staffed, can_open: true,
    can_write: write, can_write_items: write || (world.rules === 'after6' && s === 'reviewer'),
    can_comment: true, can_manage_roster: money, can_access_money: money, can_access_deal: money, can_access_notes: money,
    is_private: !!p.is_private, is_creator: p.created_by === who.userId, is_personal_space: !!p.personal_owner_id,
  }
}

const PRODUCTION = new Set(['assets', 'scenes', 'shots', 'levels', 'experiences'])
const MONEY_TABLES = new Set(['project_deals', 'project_payments', 'project_notes'])
const OWNER_TABLES = new Set(['assistant_pending', 'reminders', 'project_personal_notes'])

function projectOfRow(world, table, row) {
  if (table === 'projects') return row.id
  if (table === 'task_links') return world.tables.tasks.find((t) => t.id === row.task_id)?.project_id ?? null
  return row.project_id ?? null
}

function canSee(world, who, table, row) {
  if (row.deleted_at) return false
  if (OWNER_TABLES.has(table)) return row.user_id === who.userId
  if (table === 'workspace_members') return row.workspace_id === who.workspaceId && !!member(world, who.userId, who.workspaceId)
  if (table === 'workspace_assistant_settings') return row.workspace_id === who.workspaceId
  if (table === 'clients' || table === 'client_links') {
    const client = table === 'clients' ? row : world.tables.clients.find((c) => c.id === row.client_id)
    if (!client || client.workspace_id !== who.workspaceId) return false
    const m = member(world, who.userId, who.workspaceId)
    if (m?.app_role === 'admin' || client.created_by === who.userId) return true
    return world.tables.projects.some((p) => p.client_id === client.id && seat(world, p.id, who.userId) === 'manager')
  }
  if (table === 'otter_courses') return row.workspace_id === who.workspaceId && (row.visibility !== 'personal' || row.owner_id === who.userId)
  if (table === 'otter_subjects') {
    const c = world.tables.otter_courses.find((x) => x.id === row.course_id)
    return !!c && canSee(world, who, 'otter_courses', c)
  }
  if (table === 'edit_history') {
    const m = member(world, who.userId, who.workspaceId)
    if (!m || !['admin', 'manager'].includes(m.app_role) || row.workspace_id !== who.workspaceId) return false
    return !row.is_money || (row.project_id && verdictOf(world, who, row.project_id).can_access_money)
  }
  const pid = projectOfRow(world, table, row)
  if (!pid) return false
  const v = verdictOf(world, who, pid)
  if (!v.can_open) return false
  if (MONEY_TABLES.has(table)) return v.can_access_money
  return true
}

function canWrite(world, who, table, row) {
  if (OWNER_TABLES.has(table)) return row.user_id === who.userId
  if (table === 'clients' || table === 'client_links') return canSee(world, who, table, row) || (table === 'clients' && ['admin', 'manager'].includes(member(world, who.userId, who.workspaceId)?.app_role))
  const pid = projectOfRow(world, table, row)
  if (!pid) return false
  const v = verdictOf(world, who, pid)
  if (!v.can_open) return false
  if (MONEY_TABLES.has(table) || table === 'project_links') return v.can_access_deal
  if (table === 'projects') return v.can_write
  if (PRODUCTION.has(table)) return v.can_write_items
  if (table === 'tasks' || table === 'task_links') {
    if (v.can_write) return true
    if (world.rules !== 'after6' || v.seat !== 'reviewer') return false
    const task = table === 'tasks' ? row : world.tables.tasks.find((x) => x.id === row.task_id)
    return task?.assignee_id === who.userId
  }
  return v.can_write
}

function marks(who) {
  return { via: who.surface === 'slack' ? 'assistant_slack' : 'assistant', turn: who.turn }
}

function record(world, who, table, action, row, diff) {
  if (OWNER_TABLES.has(table) || ['task_dependencies'].includes(table)) return
  const m = marks(who)
  world.tables.edit_history.push({
    id: world.tables.edit_history.length + 1, workspace_id: who.workspaceId, entity_type: table, entity_id: row.id,
    action, diff: clone(diff), project_id: projectOfRow(world, table, row), created_at: new Date().toISOString(),
    actor_user_id: who.userId, actor_label: 'Test', via: m.via, turn_id: m.turn, is_money: MONEY_TABLES.has(table),
  })
}

function rowsOf(world, table) {
  if (table === 'project_members') return world.seats
  if (table === 'workspace_members') return world.members
  const rows = world.tables[table]
  if (!rows) throw new DbRefused('missing', `relation "${table}" does not exist`, '42P01')
  return rows
}

function match(row, where = []) {
  return where.every(([col, op, value]) => {
    const v = row[col]
    switch (op) {
      case 'eq': return v === value
      case 'neq': return v !== value
      case 'in': return Array.isArray(value) && value.includes(v)
      case 'is': return value === null ? v === null || v === undefined : v === value
      case 'ilike': {
        const re = new RegExp(`^${String(value).replace(/[.*+?^${}()|[\]]/g, '\\$&').replace(/\\\\([%_\\\\])/g, 'ESC$1').replace(/%/g, '.*').replace(/_/g, '.').replace(/ESC(.)/g, (m, c) => (c === '.' ? '\\.' : c))}$`, 'i')
        return typeof v === 'string' && re.test(v)
      }
      case 'gt': return v > value
      case 'gte': return v >= value
      case 'lte': return v <= value
      case 'lt': return v < value
      default: throw new Error(`fake: no op ${op}`)
    }
  })
}

function project_(row, columns) {
  const out = {}
  for (const c of columns) {
    if (!(c in row) && c !== 'id') throw new DbRefused('missing', `column "${c}" does not exist`, '42703')
    out[c] = row[c] ?? null
  }
  return out
}

/** A PersonDb that answers as the database would answer `who`. `log` keeps every call. */
/** Tables whose INSERT and UPDATE are granted by column (0143). */
const COLUMN_GRANTS = {
  project_deals: { insert: ['id', 'project_id', 'bid_budget', 'actual_budget', 'award_chance'], update: ['bid_budget', 'actual_budget', 'award_chance'] },
  project_payments: { insert: ['id', 'project_id', 'label', 'amount', 'due', 'invoiced_on', 'paid_on', 'sort_order'], update: ['label', 'amount', 'due', 'invoiced_on', 'paid_on', 'sort_order'] },
  project_links: { insert: ['id', 'project_id', 'label', 'url', 'sort_order'], update: ['label', 'url', 'sort_order'] },
}
function grantRefusal(table, verb, keys) {
  const g = COLUMN_GRANTS[table]?.[verb]
  if (g && keys.some((k) => !g.includes(k))) throw new DbRefused('rls', `permission denied for table ${table}`, '42501')
}

export function personDb(world, who, opts = {}) {
  const log = []
  const missingFns = new Set(opts.missingFns ?? [])
  const db = {
    log,
    async select(table, q) {
      log.push(['select', table, q])
      const rows = rowsOf(world, table).filter((r) => canSee(world, who, table, r) && match(r, q.where))
      const sorted = [...rows]
      for (const [col, dir] of [...(q.order ?? [])].reverse()) sorted.sort((a, b) => (a[col] ?? '') < (b[col] ?? '') ? (dir === 'asc' ? -1 : 1) : (a[col] ?? '') > (b[col] ?? '') ? (dir === 'asc' ? 1 : -1) : 0)
      // The server returns at most 1,000 rows a read (PostgREST's max_rows), whatever the limit asks.
      return sorted.slice(0, Math.min(q.limit ?? 1000, 1000)).map((r) => project_(r, q.columns))
    },
    async insert(table, row, returning) {
      grantRefusal(table, 'insert', Object.keys(row))
      log.push(['insert', table, row])
      const rows = rowsOf(world, table)
      const full = { id: row.id ?? newId(), deleted_at: null, ...row }
      if (OWNER_TABLES.has(table)) full.user_id = who.userId
      if (table === 'reminders') Object.assign(full, { project_id: null, client_id: null, done_at: null, ...row })
      if (table === 'projects') {
        // projects_insert: company admins and managers; the creator is seated as manager (0020).
        const role = member(world, who.userId, who.workspaceId)?.app_role
        if (!['admin', 'manager'].includes(role)) throw new DbRefused('rls', 'new row violates row-level security policy for table "projects"', '42501')
        Object.assign(full, { workspace_id: who.workspaceId, created_by: who.userId, is_private: false, personal_owner_id: null, budget_currency: full.budget_currency ?? 'USD' })
        rows.push(full)
        world.seats.push({ project_id: full.id, user_id: who.userId, project_role: 'manager' })
        record(world, who, table, 'create', full, { new: full })
        return project_(full, returning)
      }
      if (!canWrite(world, who, table, full)) throw new DbRefused('rls', `new row violates row-level security policy for table "${table}"`, '42501')
      rows.push(full)
      record(world, who, table, 'create', full, { new: full })
      return project_(full, returning)
    },
    async upsert(table, row, conflict, returning) {
      log.push(['upsert', table, row])
      // PostgREST's DO UPDATE sets every column sent, the conflict column too: a grant by column refuses it.
      if (COLUMN_GRANTS[table]) throw new DbRefused('rls', `permission denied for table ${table}`, '42501')
      const rows = rowsOf(world, table)
      const existing = rows.find((r) => r[conflict] === row[conflict])
      if (existing) {
        if (!canWrite(world, who, table, existing)) throw new DbRefused('rls', 'row-level security', '42501')
        const diff = {}
        for (const [k, v] of Object.entries(row)) if (existing[k] !== v) diff[k] = { old: existing[k], new: v }
        Object.assign(existing, row)
        record(world, who, table, 'update', existing, diff)
        return project_(existing, returning)
      }
      return await db.insert(table, row, returning)
    },
    async update(table, id, patch, returning) {
      log.push(['update', table, id, patch])
      grantRefusal(table, 'update', Object.keys(patch))
      const row = rowsOf(world, table).find((r) => r.id === id)
      if (!row || !canSee(world, who, table, row) || !canWrite(world, who, table, row)) return null
      for (const k of Object.keys(patch)) if (!(k in row)) throw new DbRefused('missing', `column "${k}" does not exist`, '42703')
      if (table === 'tasks' && 'status' in patch && !['bidding', 'waiting_to_start', 'in_progress', 'blocked', 'on_hold', 'pending_review', 'needs_revisions', 'approved', 'final', 'omitted'].includes(patch.status)) {
        throw new DbRefused('check', 'invalid input value for enum task_status', '22P02')
      }
      const diff = {}
      for (const [k, v] of Object.entries(patch)) if (row[k] !== v) diff[k] = { old: row[k] ?? null, new: v }
      Object.assign(row, patch)
      record(world, who, table, 'update', row, diff)
      return project_(row, returning)
    },
    async remove(table, id) {
      log.push(['remove', table, id])
      const rows = rowsOf(world, table)
      const i = rows.findIndex((r) => r.id === id && canSee(world, who, table, r) && canWrite(world, who, table, r))
      if (i < 0) return false
      const [row] = rows.splice(i, 1)
      record(world, who, table, 'delete', row, { old: row })
      return true
    },
    async removeWhere(table, where) {
      log.push(['removeWhere', table, where])
      const rows = rowsOf(world, table)
      const gone = rows.filter((r) => canSee(world, who, table, r) && canWrite(world, who, table, r) && match(r, where))
      for (const r of gone) rows.splice(rows.indexOf(r), 1)
      return gone.length
    },
    async rpc(fn, args) {
      log.push(['rpc', fn, args])
      if (missingFns.has(fn)) throw new DbRefused('missing', `function ${fn} does not exist`, '42883')
      switch (fn) {
        case 'project_access_verdict': return [verdictOf(world, who, args.p_project)]
        case 'assistant_request_marks': return opts.marks ?? { surface: marks(who).via, turn: who.turn, uid: who.userId }
        case 'is_own_item': {
          const table = { task: 'tasks', asset: 'assets', scene: 'scenes', shot: 'shots', level: 'levels', experience: 'experiences' }[args.p_kind]
          const row = table && rowsOf(world, table).find((r) => r.id === args.p_id)
          return !!row && canSee(world, who, table, row) && row.assignee_id === who.userId
        }
        case 'soft_delete_row':
        case 'restore_soft_deleted': {
          const row = rowsOf(world, args.p_table).find((r) => r.id === args.p_id)
          const v = row && verdictOf(world, who, projectOfRow(world, args.p_table, row))
          if (!row || !v?.can_open || !v.can_write) throw new DbRefused('rls', 'not allowed', '42501')
          if (args.p_table === 'projects' && v.company_role !== 'admin') throw new DbRefused('rls', 'not allowed', '42501')
          const old = row.deleted_at
          row.deleted_at = fn === 'soft_delete_row' ? new Date().toISOString() : null
          record(world, who, args.p_table, 'update', row, { deleted_at: { old, new: row.deleted_at } })
          return null
        }
        case 'my_turn_changes':
          return clone(world.tables.edit_history.filter((h) => h.actor_user_id === who.userId && h.turn_id === args.p_turn_id))
        case 'note_append':
        case 'note_save': {
          const v = verdictOf(world, who, args.p_id)
          if (args.p_page !== 'project' || !v.can_access_notes) throw new DbRefused('rls', 'not allowed', '42501')
          let page = world.tables.project_notes.find((n) => n.project_id === args.p_id && n.kind === args.p_kind)
          if (!page) { page = { id: newId(), project_id: args.p_id, kind: args.p_kind, body: '', revision: 0 }; world.tables.project_notes.push(page) }
          if (fn === 'note_save' && page.revision !== args.p_base_revision) return [{ saved: false, body: page.body, revision: page.revision }]
          const old = page.body
          page.body = fn === 'note_append' ? (page.body ? `${page.body}\n\n${args.p_text}` : args.p_text) : args.p_body
          page.revision += 1
          record(world, who, 'project_notes', 'update', page, { body: { old, new: page.body } })
          return [{ saved: true, body: page.body, revision: page.revision }]
        }
        case 'personal_note_append':
        case 'personal_note_save': {
          if (!verdictOf(world, who, args.p_project).can_open) throw new DbRefused('rls', 'not allowed', '42501')
          let page = world.tables.project_personal_notes.find((n) => n.project_id === args.p_project && n.user_id === who.userId)
          if (!page) { page = { project_id: args.p_project, user_id: who.userId, body: '', revision: 0 }; world.tables.project_personal_notes.push(page) }
          if (fn === 'personal_note_save' && page.revision !== args.p_base_revision) return [{ saved: false, body: page.body, revision: page.revision }]
          page.body = fn === 'personal_note_append' ? (page.body ? `${page.body}\n\n${args.p_text}` : args.p_text) : args.p_body
          page.revision += 1
          return [{ saved: true, body: page.body, revision: page.revision }]
        }
        case 'otter_course_index':
          return world.tables.otter_courses.filter((c) => canSee(world, who, 'otter_courses', c)).map((c) => ({ ...c, subject_count: 1, can_read_content: true }))
        case 'can_open_pipeline': {
          const m = member(world, who.userId, who.workspaceId)
          return ['admin', 'manager'].includes(m?.app_role) || world.seats.some((s) => s.user_id === who.userId && s.project_role === 'manager')
        }
        case 'project_last_activity':
          return (args.p_projects ?? []).filter((id) => verdictOf(world, who, id).can_access_money).map((id) => ({ project_id: id, last_change_at: '2026-12-01T00:00:00Z' }))
        case 'client_trash': {
          if (member(world, who.userId, who.workspaceId)?.app_role !== 'admin') throw new DbRefused('rls', 'not allowed', '42501')
          const c = world.tables.clients.find((x) => x.id === args.p_client)
          if (c) { c.deleted_at = new Date().toISOString(); record(world, who, 'clients', 'update', c, { deleted_at: { old: null, new: c.deleted_at } }) }
          return null
        }
        default:
          throw new DbRefused('missing', `function ${fn} does not exist`, '42883')
      }
    },
  }
  return db
}

/** A Who for a person in the world, in a place. */
export function whoOf(user, place = { kind: 'app' }, more = {}) {
  const ws = user === P.oli ? WS_B : WS_A
  return {
    userId: user, workspaceId: ws, name: 'Test', surface: place.kind === 'app' ? 'app' : 'slack', place,
    conversation: more.conversation ?? 'c0000000-0000-4000-8000-000000000001', turn: more.turn ?? newId(),
    claims: {}, token: 'token', hasFiles: false, ...more,
  }
}

export const ALL_ON = Object.freeze({
  assistant_on: true, allow_money: true, allow_notes: true, allow_client_records: true, allow_files: true, allow_slack_text: true,
})
