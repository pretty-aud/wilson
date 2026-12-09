// =============================================================================
// _shared/assistant/items.ts: the five generic tools over the kinds of
// fields.ts: list_items, get_item, create_item, update_item, delete_item.
//
// Order of every call: the kind and the id; the thing's project; the person's
// verdict on it (the database's answer, asked as the person); the place's
// scope; the executor's own rule (rules.ts); the fields the person may hear or
// set; then the statement, as the person, where the database decides again.
// A field the person may not hear is never selected.
// =============================================================================

import { GENERIC_KINDS, KINDS, kindOf, ownTableFields, scopeColumns, type Field, type Kind, type KindName } from './fields.ts'
import { DbRefused, type PersonDb, type Row, type Where } from './door.ts'
import { columnOf, hears, mayChange, mayCreate, mayRemove, maySet, type Verdict } from './rules.ts'
import {
  checkValue, inScope, marksArrive, mayCountChange, noteRead, recordChange, refuse, refuseDb, rulesCtx,
  verdictFor, TURN_CHANGES_MAX, type ExecCtx, type ToolResult,
} from './state.ts'
import { isUuid, privateProjectsHere, salesHidden } from './who.ts'

/** Kinds that are all sales: nothing of them is shown in a leads channel that is not open. */
const SALES_KINDS = new Set<KindName>(['clients', 'client_links', 'payments'])

const LIST_DEFAULT = 50
const LIST_MAX = 200
const SHORT_TEXT = 300
const PENDING_MINUTES = 15

// ── Which pieces of other builds are on this server ────────────────────────

const probes = new Map<string, { at: number; ok: boolean }>()
const PROBE_TTL_MS = 5 * 60 * 1000

/** Is this column (or, with no column, this table) on the server? Probed as the person, cached a few minutes. */
export async function available(db: PersonDb, table: string, column = 'id'): Promise<boolean> {
  const key = `${table}.${column}`
  const hit = probes.get(key)
  if (hit && Date.now() - hit.at < PROBE_TTL_MS) return hit.ok
  let ok = true
  try {
    await db.select(table, { columns: [column], limit: 1 })
  } catch (err) {
    if (err instanceof DbRefused && err.code === 'missing') ok = false
    else throw err
  }
  probes.set(key, { at: Date.now(), ok })
  return ok
}

/** For tests: forget what was probed. */
export function forgetProbes(): void { probes.clear() }

async function fieldOnServer(db: PersonDb, kind: Kind, fd: Field): Promise<boolean> {
  if (!fd.optional) return true
  return await available(db, fd.side ?? kind.table, fd.column)
}

// ── Small helpers ──────────────────────────────────────────────────────────

function shortText(v: unknown): unknown {
  return typeof v === 'string' && v.length > SHORT_TEXT ? `${v.slice(0, SHORT_TEXT)} ...` : v
}

function likeExact(text: string): string {
  // PostgREST reads * as %: it is matched as any one character, and an exact match is checked again here.
  return text.replace(/[\\%_]/g, (c) => `\\${c}`).replace(/\*/g, '_')
}

/**
 * A project's deal figures: the row is updated, or inserted when there is none. Never an
 * upsert: PostgREST's upsert sets project_id again in its DO UPDATE, and a person may update
 * the three figures only (0143), so Postgres refuses every upsert there (42501), row or not.
 * When someone makes the row in between (23505), it is updated once more.
 */
export async function writeDeal(db: PersonDb, project: string, fields: Row): Promise<void> {
  for (let attempt = 0; ; attempt++) {
    const rows = await db.select('project_deals', { columns: ['id'], where: [['project_id', 'eq', project]], limit: 1 })
    if (rows[0]) {
      if (!(await db.update('project_deals', String(rows[0].id), fields, ['id']))) throw new DbRefused('rls', 'the deal could not be written', '42501')
      return
    }
    try {
      await db.insert('project_deals', { project_id: project, ...fields }, ['id'])
      return
    } catch (err) {
      if (attempt === 0 && err instanceof DbRefused && err.code === 'conflict') continue
      throw err
    }
  }
}

export function labelOf(kind: Kind, row: Row | null | undefined, ctx?: ExecCtx, verdict?: Verdict | null): string {
  const fd = kind.fields[kind.nameColumn]
  if (ctx && fd) {
    // A payment's label is money; a client's name is a sales fact: in a place that may not show
    // them, the label is the kind's own word ("payment", "client").
    if ((fd.sales && salesHidden(ctx.who.place)) || (SALES_KINDS.has(kind.name) && salesHidden(ctx.who.place))) return kind.label
    if (!hears(fd.class, rulesCtx(ctx, verdict ?? null), true)) return kind.label
  }
  const v = row?.[kind.nameColumn]
  return typeof v === 'string' && v ? v.slice(0, 80) : kind.label
}

/** The thing's project: itself for a project, its task's for a link, its column otherwise. */
async function projectOfRow(ctx: ExecCtx, kind: Kind, row: Row): Promise<string | null> {
  if (kind.name === 'projects') return String(row.id)
  if (kind.parent?.kind === 'tasks') {
    const tasks = await ctx.db.select('tasks', { columns: ['id', 'project_id'], where: [['id', 'eq', row[kind.parent.column]]], limit: 1 })
    return tasks[0] ? String(tasks[0].project_id) : null
  }
  if (kind.projectColumn) return row[kind.projectColumn] ? String(row[kind.projectColumn]) : null
  return null
}

/** "Yours": build 6's `is_own_item`, asked as the person. Before it is on the server, a task is yours when you are its assignee. */
async function isOwn(ctx: ExecCtx, kind: Kind, row: Row): Promise<boolean> {
  if (kind.parent?.kind === 'tasks') {
    const taskId = row[kind.parent.column]
    if (!isUuid(taskId)) return false
    const tasks = await ctx.db.select('tasks', { columns: ['id', 'assignee_id'], where: [['id', 'eq', taskId]], limit: 1 })
    return tasks[0] ? await isOwn(ctx, KINDS.tasks, tasks[0]) : false
  }
  if (!kind.ownKind) return false
  try {
    return (await ctx.db.rpc('is_own_item', { p_kind: kind.ownKind, p_id: row.id })) === true
  } catch (err) {
    if (err instanceof DbRefused && err.code === 'missing') {
      return kind.ownKind === 'task' && row.assignee_id === ctx.who.userId
    }
    throw err
  }
}

/** The fields this person may hear on this thing, here, that are on the server. */
async function readable(ctx: ExecCtx, kind: Kind, verdict: Verdict | null, own: boolean, onlyShort = false): Promise<Field[]> {
  const rc = rulesCtx(ctx, verdict)
  const out: Field[] = []
  for (const fd of Object.values(kind.fields)) {
    if (onlyShort && !fd.short) continue
    if (fd.sales && salesHidden(ctx.who.place)) continue
    if (!hears(fd.class, rc, own)) continue
    if (!(await fieldOnServer(ctx.db, kind, fd))) continue
    out.push(fd)
  }
  return out
}

/** Read one thing's scope columns (and its "yours" column), as the person. */
async function scopeRow(ctx: ExecCtx, kind: Kind, id: string): Promise<Row | null> {
  const cols = new Set(scopeColumns(kind))
  cols.add(kind.nameColumn)
  if (kind.ownColumn && (await available(ctx.db, kind.table, kind.ownColumn))) cols.add(kind.ownColumn)
  if (kind.name === 'projects' && (await available(ctx.db, 'projects', 'client_id'))) cols.add('client_id')
  const rows = await ctx.db.select(kind.table, { columns: [...cols], where: [['id', 'eq', id]], limit: 1 })
  return rows[0] ?? null
}

type Located = { row: Row; project: string | null; verdict: Verdict | null }

/** Find a thing the person may reach here, or the refusal to give. */
async function locate(ctx: ExecCtx, kind: Kind, id: unknown): Promise<Located | ToolResult> {
  if (!isUuid(id)) return refuse(ctx, 'not_found', { kind: kind.name })
  if (kind.optional && !(await available(ctx.db, kind.table))) return refuse(ctx, 'not_ready', { kind: kind.name })
  const row = await scopeRow(ctx, kind, id)
  if (!row) return refuse(ctx, 'not_found', { kind: kind.name, id })
  if (kind.name === 'projects' && (row.is_private === true || row.personal_owner_id) && !privateProjectsHere(ctx.who.place)) {
    return refuse(ctx, 'not_found', { kind: kind.name, id })
  }
  const project = await projectOfRow(ctx, kind, row)
  let verdict: Verdict | null = null
  if (project) {
    verdict = await verdictFor(ctx, project)
    if (!verdict) return refuse(ctx, 'not_found', { kind: kind.name, id })
  }
  const clientId = kind.name === 'clients' ? id : (kind.parent?.kind === 'clients' ? String(row[kind.parent.column]) : (typeof row.client_id === 'string' ? row.client_id : null))
  if (!(await inScope(ctx, project, clientId))) return refuse(ctx, 'out_of_scope', { kind: kind.name, id })
  return { row, project, verdict }
}

/** "Yours" for what a read shows (the free text of a basic user's own things): the same column build 6's function reads. */
async function ownForRead(ctx: ExecCtx, kind: Kind, row: Row): Promise<boolean> {
  if (kind.ownColumn) return row[kind.ownColumn] === ctx.who.userId
  if (kind.parent?.kind === 'tasks') return await isOwn(ctx, kind, row)
  return false
}

function isRefusal(x: unknown): x is ToolResult & { refused: string } {
  return !!x && typeof x === 'object' && 'refused' in (x as Record<string, unknown>)
}

/** Before any write: the plan-first count, the ceiling, and that history marks reach the database. */
async function mayWrite(ctx: ExecCtx, kind: Kind): Promise<ToolResult | null> {
  const count = mayCountChange(ctx)
  if (count === 'ceiling') return refuse(ctx, 'not_allowed', { kind: kind.name, detail: `One reply makes at most ${TURN_CHANGES_MAX} changes.` })
  if (count === 'plan_first') {
    askForPlan(ctx)
    return refuse(ctx, 'plan_first', { kind: kind.name, detail: 'Show the person the whole plan, with how many changes, and ask for a yes.' })
  }
  if (!(await marksArrive(ctx))) {
    return refuse(ctx, 'not_ready', { kind: kind.name, detail: 'WILSON could not mark this change as the assistant\'s, so it changed nothing.' })
  }
  return null
}

/**
 * More than ten changes from a file: the reply describes the whole plan and asks for a yes. The
 * plan is carried out in the person's next message, typed with no files attached (a file turn
 * never makes more than ten changes, whatever was agreed). Nothing is stored for it.
 */
function askForPlan(ctx: ExecCtx): void {
  if (ctx.state.pending?.kind === 'plan') return
  const expires = new Date(ctx.now().getTime() + PENDING_MINUTES * 60_000).toISOString()
  ctx.state.pending = { kind: 'plan', label: 'the plan for the attached file', expires }
}

// ── list_items ─────────────────────────────────────────────────────────────

export async function listItems(ctx: ExecCtx, input: Record<string, unknown>): Promise<ToolResult> {
  const kind = kindOf(input.kind)
  if (!kind || !GENERIC_KINDS.includes(kind.name)) return refuse(ctx, 'bad_value', { detail: `kind must be one of: ${GENERIC_KINDS.join(', ')}, people, courses, lessons.` })
  if (SALES_KINDS.has(kind.name) && salesHidden(ctx.who.place)) return refuse(ctx, 'not_here', { kind: kind.name })
  if (kind.optional && !(await available(ctx.db, kind.table))) return refuse(ctx, 'not_ready', { kind: kind.name })
  const where: Where[] = []
  let verdict: Verdict | null = null
  const project = input.project
  if (project !== undefined && project !== null) {
    if (!isUuid(project)) return refuse(ctx, 'not_found', { kind: 'projects' })
    verdict = await verdictFor(ctx, project)
    if (!verdict) return refuse(ctx, 'not_found', { kind: 'projects', id: project })
    if (!(await inScope(ctx, project))) return refuse(ctx, 'out_of_scope', { kind: 'projects', id: project })
    if (kind.projectColumn && kind.name !== 'projects') where.push([kind.projectColumn, 'eq', project])
    else if (kind.name === 'projects') where.push(['id', 'eq', project])
    else if (kind.parent?.kind === 'tasks') {
      const tasks = await ctx.db.select('tasks', { columns: ['id'], where: [['project_id', 'eq', project]], limit: 2000 })
      where.push([kind.parent.column, 'in', tasks.map((t) => t.id)])
    }
  } else if (kind.name === 'payments') {
    return refuse(ctx, 'bad_value', { kind: kind.name, detail: 'Payments are listed one project at a time: give the project.' })
  } else {
    const limitTo = await projectsHere(ctx)
    if (limitTo) {
      if (kind.name === 'projects') where.push(['id', 'in', limitTo])
      else if (kind.projectColumn) where.push([kind.projectColumn, 'in', limitTo])
      else if (kind.parent?.kind === 'tasks') {
        const tasks = limitTo.length ? await ctx.db.select('tasks', { columns: ['id'], where: [['project_id', 'in', limitTo]], limit: 5000 }) : []
        where.push([kind.parent.column, 'in', tasks.map((t) => t.id)])
      }
    }
  }
  // A channel linked to clients sees only those clients and their links.
  if (ctx.who.place.kind === 'channel') {
    if (kind.name === 'clients') where.push(['id', 'in', ctx.who.place.clients])
    if (kind.name === 'client_links') where.push(['client_id', 'in', ctx.who.place.clients])
  }
  // A parent named in the request must be one the person may reach here; a task's things are
  // then heard with that task's verdict, and as the asker's own when the task is theirs.
  let ownParent = false
  for (const [param, parentKind] of [['client', 'clients'], ['task', 'tasks']] as const) {
    if (kind.parent?.kind === parentKind && input[param] !== undefined && input[param] !== null) {
      const located = await locate(ctx, KINDS[parentKind], input[param])
      if (isRefusal(located)) return located
      where.push([kind.parent.column, 'eq', input[param]])
      if (parentKind === 'tasks') {
        verdict = verdict ?? located.verdict
        const assignee = 'assignee_id' in located.row ? located.row.assignee_id
          : (await ctx.db.select('tasks', { columns: ['assignee_id'], where: [['id', 'eq', located.row.id]], limit: 1 }))[0]?.assignee_id
        ownParent = assignee === ctx.who.userId
      }
    }
  }
  if (input.mine === true) {
    if (!kind.ownColumn || !(await available(ctx.db, kind.table, kind.ownColumn))) return { items: [], note: `Nothing of this kind can be assigned to a person yet.` }
    where.push([kind.ownColumn, 'eq', ctx.who.userId])
  }
  // The short view only. Money is never in a list, except a project's payments for its money audience.
  const rc = rulesCtx(ctx, verdict)
  const fields: Field[] = []
  for (const fd of Object.values(kind.fields)) {
    if (!fd.short || fd.side) continue
    if (fd.sales && salesHidden(ctx.who.place)) continue
    if (!(await fieldOnServer(ctx.db, kind, fd))) continue
    if (fd.class === 'money_sales' || fd.class === 'money_budget') { if (!verdict || !hears(fd.class, rc, false)) continue }
    else if (fd.class !== 'facts') {
      // A project's things are heard only with that project's verdict: a list across projects keeps to the facts.
      if (!verdict && (kind.projectColumn || kind.parent?.kind === 'tasks')) continue
      if (!hears(fd.class, rc, ownParent)) continue
    }
    fields.push(fd)
  }
  if (kind.name === 'payments' && !fields.some((fd) => fd.class === 'money_sales')) {
    return refuse(ctx, verdict?.can_access_deal ? 'not_here' : 'not_allowed', { kind: kind.name, who: 'money' })
  }
  const filters = (input.where && typeof input.where === 'object') ? input.where as Record<string, unknown> : {}
  for (const [key, value] of Object.entries(filters)) {
    const fd = kind.fields[key]
    if (!fd || !fields.includes(fd)) return refuse(ctx, 'unknown_field', { kind: kind.name, detail: `${key} cannot be used to filter here.` })
    const checked = checkValue({ ...fd, required: false }, value)
    if (!checked.ok) return refuse(ctx, 'bad_value', { kind: kind.name, detail: checked.detail })
    where.push([fd.column, checked.value === null ? 'is' : 'eq', checked.value])
  }
  if (typeof input.text === 'string' && input.text.trim()) {
    where.push([kind.nameColumn, 'ilike', `%${likeExact(input.text.trim().slice(0, 100))}%`])
  }
  const limit = Math.min(Math.max(Number(input.limit) || LIST_DEFAULT, 1), LIST_MAX)
  const columns = [...new Set([...scopeColumns(kind).filter((c) => c !== 'personal_owner_id'), ...fields.map((fd) => fd.column)])]
  let rows: Row[]
  try {
    rows = await ctx.db.select(kind.table, { columns, where, order: [[kind.nameColumn, 'asc']], limit: limit + 1 })
  } catch (err) {
    return refuseDb(ctx, err, { kind: kind.name })
  }
  const more = rows.length > limit
  const items = rows.slice(0, limit).map((r) => {
    const out: Row = { id: r.id }
    if (kind.projectColumn && kind.name !== 'projects') out.project = r[kind.projectColumn]
    if (kind.parent) out[kind.parent.column] = r[kind.parent.column]
    for (const fd of fields) out[fd.column] = shortText(r[fd.column])
    return out
  })
  noteRead(ctx, new Set(fields.map((fd) => fd.class)), items.map((i) => String(i.id)))
  return { kind: kind.name, items, more }
}

/**
 * In a channel or the leads channel, the projects a list may cover: never a
 * private project or a personal space, and in a channel only the linked
 * ones. In the app and a direct message: no limit beyond the database's.
 */
async function projectsHere(ctx: ExecCtx): Promise<string[] | null> {
  const place = ctx.who.place
  if (privateProjectsHere(place)) return null
  const where: Where[] = [['is_private', 'eq', false], ['personal_owner_id', 'is', null]]
  const rows = await ctx.db.select('projects', { columns: ['id', ...(place.kind === 'channel' && place.clients.length && (await available(ctx.db, 'projects', 'client_id')) ? ['client_id'] : [])], where, limit: 2000 })
  if (place.kind !== 'channel') return rows.map((r) => String(r.id))
  return rows.filter((r) => place.projects.includes(String(r.id)) || (typeof r.client_id === 'string' && place.clients.includes(r.client_id))).map((r) => String(r.id))
}

// ── get_item ───────────────────────────────────────────────────────────────

export async function getItem(ctx: ExecCtx, input: Record<string, unknown>): Promise<ToolResult> {
  const kind = kindOf(input.kind)
  if (!kind || !GENERIC_KINDS.includes(kind.name)) return refuse(ctx, 'bad_value', { detail: `kind must be one of: ${GENERIC_KINDS.join(', ')}, people, courses, lessons.` })
  if (SALES_KINDS.has(kind.name) && salesHidden(ctx.who.place)) return refuse(ctx, 'not_here', { kind: kind.name })
  const found = await locate(ctx, kind, input.id)
  if (isRefusal(found)) return found
  const { row, project, verdict } = found as Located
  const own = await ownForRead(ctx, kind, row)
  const fields = await readable(ctx, kind, verdict, own)
  const mainCols = [...new Set(['id', ...fields.filter((fd) => !fd.side).map((fd) => fd.column)])]
  const rows = await ctx.db.select(kind.table, { columns: mainCols, where: [['id', 'eq', row.id]], limit: 1 })
  if (!rows[0]) return refuse(ctx, 'not_found', { kind: kind.name, id: String(row.id) })
  const out: Row = { kind: kind.name, id: row.id, project, yours: kind.ownKind ? own : undefined }
  const values: Row = {}
  for (const fd of fields.filter((x) => !x.side)) values[fd.column] = rows[0][fd.column]
  const side = fields.filter((fd) => fd.side === 'project_deals')
  if (side.length && project) {
    const deal = await ctx.db.select('project_deals', { columns: side.map((fd) => fd.column), where: [['project_id', 'eq', project]], limit: 1 })
    for (const fd of side) values[fd.column] = deal[0]?.[fd.column] ?? null
  }
  out.fields = values
  if (kind.name === 'projects') Object.assign(out, await projectExtras(ctx, String(row.id)))
  if (kind.name === 'tasks') Object.assign(out, await taskExtras(ctx, String(row.id), verdict, own))
  noteRead(ctx, new Set(fields.map((fd) => fd.class)), [String(row.id)])
  return out
}

/** A project's general update: who is on it and how far each kind of work is. Never money. */
async function projectExtras(ctx: ExecCtx, projectId: string): Promise<Row> {
  const team = await ctx.db.select('project_members', { columns: ['user_id', 'project_role'], where: [['project_id', 'eq', projectId]], limit: 200 })
  const names = team.length
    ? await ctx.db.select('workspace_members', { columns: ['user_id', 'display_name', 'username', 'title'], where: [['user_id', 'in', team.map((t) => t.user_id)], ['workspace_id', 'eq', ctx.who.workspaceId]], limit: 200 })
    : []
  const nameOf = (id: unknown) => {
    const m = names.find((n) => n.user_id === id)
    return m ? String(m.display_name || m.username) : 'someone'
  }
  const progress: Row = {}
  for (const k of ['tasks', 'assets', 'scenes', 'shots', 'levels', 'experiences'] as KindName[]) {
    const kk = KINDS[k]
    const rows = await ctx.db.select(kk.table, { columns: ['status'], where: [['project_id', 'eq', projectId]], limit: 5000 })
    if (!rows.length) continue
    const by: Record<string, number> = {}
    for (const r of rows) by[String(r.status)] = (by[String(r.status)] ?? 0) + 1
    // The server returns at most 1,000 rows a read: at that cap the count says "at least".
    progress[k] = rows.length >= 1000 ? { total: rows.length, at_least: true, by_status: by } : { total: rows.length, by_status: by }
  }
  const out: Row = { team: team.map((t) => ({ user_id: t.user_id, name: nameOf(t.user_id), seat: t.project_role })), progress }
  if (await available(ctx.db, 'project_links')) {
    out.links = (await ctx.db.select('project_links', { columns: ['id', 'label', 'url'], where: [['project_id', 'eq', projectId]], order: [['sort_order', 'asc']], limit: 50 }))
  }
  return out
}

/** A task's links and what it is attached to. Its links are detail: a basic user hears them on their own task only. */
async function taskExtras(ctx: ExecCtx, taskId: string, verdict: Verdict | null, own: boolean): Promise<Row> {
  const out: Row = {}
  const attached = await ctx.db.select('task_items', { columns: ['entity_type', 'entity_id'], where: [['task_id', 'eq', taskId]], order: [['position', 'asc']], limit: 100 })
  out.attached_to = attached.map((a) => ({ kind: `${a.entity_type}s`, id: a.entity_id }))
  if (!verdict || columnOf(verdict) !== 'basic' || own) {
    out.links = await ctx.db.select('task_links', { columns: ['id', 'label', 'url'], where: [['task_id', 'eq', taskId]], limit: 50 })
  }
  return out
}

// ── create_item ────────────────────────────────────────────────────────────

export async function createItem(ctx: ExecCtx, input: Record<string, unknown>): Promise<ToolResult> {
  const kind = kindOf(input.kind)
  if (!kind || !GENERIC_KINDS.includes(kind.name)) return refuse(ctx, 'bad_value', { detail: `kind must be one of: ${GENERIC_KINDS.join(', ')}.` })
  if (kind.optional && !(await available(ctx.db, kind.table))) return refuse(ctx, 'not_ready', { kind: kind.name })
  const given = (input.fields && typeof input.fields === 'object') ? { ...(input.fields as Record<string, unknown>) } : {}
  // Where it goes: a project, a task (for a task's link) or a client (for a client's link).
  let project: string | null = null
  let parentId: string | null = null
  let parentOwn = false
  if (kind.parent) {
    parentId = (input.parent ?? given[kind.parent.column] ?? null) as string | null
    delete given[kind.parent.column]
    const parentKind = KINDS[kind.parent.kind]
    const located = await locate(ctx, parentKind, parentId)
    if (isRefusal(located)) return located
    project = (located as Located).project
    if (kind.parent.kind === 'tasks') parentOwn = await isOwn(ctx, KINDS.tasks, (located as Located).row)
  } else if (kind.projectColumn && kind.name !== 'projects') {
    project = isUuid(input.project) ? input.project : null
    if (!project) return refuse(ctx, 'bad_value', { kind: kind.name, detail: 'Say which project it goes in.' })
  }
  let verdict: Verdict | null = null
  if (project) {
    verdict = await verdictFor(ctx, project)
    if (!verdict) return refuse(ctx, 'not_found', { kind: 'projects', id: project })
    if (!(await inScope(ctx, project))) return refuse(ctx, 'out_of_scope', { kind: 'projects', id: project })
  } else if (kind.name === 'projects' || kind.name === 'clients') {
    // A new project or client: in a channel nothing new is made; the database decides who may.
    if (ctx.who.place.kind === 'channel' || ctx.who.place.kind === 'unlinked') return refuse(ctx, 'not_here', { kind: kind.name })
    verdict = kind.name === 'projects' ? await companyVerdict(ctx) : null
  }
  const rc = rulesCtx(ctx, verdict)
  const decision = mayCreate(kind, rc, parentOwn)
  if (!decision.ok) return refuse(ctx, decision.code, { kind: kind.name, who: decision.who })
  // The fields: each one known, settable by this person here, and a valid value.
  const row: Row = {}
  const deal: Row = {}
  for (const [key, value] of Object.entries(given)) {
    const fd = kind.fields[key]
    if (!fd || !(await fieldOnServer(ctx.db, kind, fd))) return refuse(ctx, 'unknown_field', { kind: kind.name, detail: `${key} is not a field of a ${kind.label}.` })
    const may = maySet(fd, kind, rc)
    if (!may.ok) return refuse(ctx, may.code, { kind: kind.name, who: may.who, detail: `(${fd.label})` })
    const checked = checkValue(fd, value)
    if (!checked.ok) return refuse(ctx, 'bad_value', { kind: kind.name, detail: checked.detail })
    if (fd.side) deal[fd.column] = checked.value
    else row[fd.column] = checked.value
  }
  if (project && kind.projectColumn && kind.name !== 'projects') row[kind.projectColumn] = project
  if (kind.parent && parentId) row[kind.parent.column] = parentId
  for (const fd of ownTableFields(kind)) {
    if (fd.required && (row[fd.column] === undefined || row[fd.column] === null)) {
      return refuse(ctx, 'bad_value', { kind: kind.name, detail: `A ${kind.label} needs its ${fd.label}.` })
    }
  }
  for (const [col, value] of Object.entries(kind.defaults ?? {})) if (row[col] === undefined) row[col] = value
  // No doubles: a live thing of this kind with this name under the same parent.
  if (input.allow_same_name !== true) {
    const name = row[kind.nameColumn]
    if (typeof name === 'string' && name.trim()) {
      const dupWhere: Where[] = [[kind.nameColumn, 'ilike', likeExact(name.trim())]]
      if (kind.parent && parentId) dupWhere.push([kind.parent.column, 'eq', parentId])
      else if (project && kind.projectColumn && kind.name !== 'projects') dupWhere.push([kind.projectColumn, 'eq', project])
      const near = await ctx.db.select(kind.table, { columns: ['id', kind.nameColumn], where: dupWhere, limit: 20 })
      const twins = near.filter((r) => String(r[kind.nameColumn] ?? '').trim().toLowerCase() === name.trim().toLowerCase())
      if (twins.length) return refuse(ctx, 'duplicate', { kind: kind.name, id: String(twins[0].id), detail: 'If a second one is really wanted, say so.' })
    }
  }
  const stop = await mayWrite(ctx, kind)
  if (stop) return stop
  let made: Row
  try {
    made = await ctx.db.insert(kind.table, row, ['id', kind.nameColumn, ...(kind.projectColumn && kind.projectColumn !== 'id' ? [kind.projectColumn] : [])])
  } catch (err) {
    return refuseDb(ctx, err, { kind: kind.name })
  }
  ctx.state.changeCount++
  const madeProject = kind.name === 'projects' ? String(made.id) : project
  recordChange(ctx, { kind: kind.name, id: String(made.id), project: madeProject, action: 'created', fields: Object.keys(row), label: labelOf(kind, made, ctx, verdict), undoable: kind.history })
  if (Object.keys(deal).length && madeProject) {
    // A new project's deal: the creator holds its manager seat (0020), so the database lets them.
    try {
      await writeDeal(ctx.db, madeProject, deal)
      recordChange(ctx, { kind: 'projects', id: madeProject, project: madeProject, action: 'updated', fields: Object.keys(deal), label: labelOf(kind, made, ctx, verdict), undoable: true })
    } catch (err) {
      return { created: { kind: kind.name, id: made.id }, ...refuseDb(ctx, err, { kind: 'projects', id: madeProject }) }
    }
  }
  return { created: { kind: kind.name, id: made.id, name: labelOf(kind, made, ctx, verdict) } }
}

/**
 * For a new project there is no project yet: the person's company role decides
 * who may create one (the database decides again). Whoever creates a project
 * is given its manager seat by the database (migration 0020, amendments A.4),
 * so the creator is its money audience from the first moment.
 */
async function companyVerdict(ctx: ExecCtx): Promise<Verdict | null> {
  const rows = await ctx.db.select('workspace_members', { columns: ['app_role', 'is_active'], where: [['workspace_id', 'eq', ctx.who.workspaceId], ['user_id', 'eq', ctx.who.userId]], limit: 1 })
  const role = rows[0]?.is_active === true ? String(rows[0].app_role) : null
  if (!role) return null
  const creator = role === 'admin' || role === 'manager'
  return {
    project_id: '', company_role: role as Verdict['company_role'], seat: creator ? 'manager' : null, is_staffed: true, can_open: true,
    can_write: creator, can_access_money: creator, can_access_deal: creator,
    can_access_notes: creator, is_private: false, is_creator: true, is_personal_space: false,
  }
}

// ── update_item ────────────────────────────────────────────────────────────

export async function updateItem(ctx: ExecCtx, input: Record<string, unknown>): Promise<ToolResult> {
  const kind = kindOf(input.kind)
  if (!kind || !GENERIC_KINDS.includes(kind.name)) return refuse(ctx, 'bad_value', { detail: `kind must be one of: ${GENERIC_KINDS.join(', ')}.` })
  const found = await locate(ctx, kind, input.id)
  if (isRefusal(found)) return found
  const { row, project, verdict } = found as Located
  const own = await isOwn(ctx, kind, row)
  const rc = rulesCtx(ctx, verdict)
  const decision = mayChange(kind, rc, own)
  if (!decision.ok) return refuse(ctx, decision.code, { kind: kind.name, id: String(row.id), who: decision.who })
  const given = (input.fields && typeof input.fields === 'object') ? input.fields as Record<string, unknown> : {}
  const append = (input.append && typeof input.append === 'object') ? input.append as Record<string, unknown> : {}
  if (!Object.keys(given).length && !Object.keys(append).length) return refuse(ctx, 'bad_value', { kind: kind.name, detail: 'Nothing to change was given.' })
  const patch: Row = {}
  const deal: Row = {}
  for (const [key, value] of Object.entries(given)) {
    const fd = kind.fields[key]
    if (!fd || !(await fieldOnServer(ctx.db, kind, fd))) return refuse(ctx, 'unknown_field', { kind: kind.name, detail: `${key} is not a field of a ${kind.label}.` })
    const may = maySet(fd, kind, rc)
    if (!may.ok) return refuse(ctx, may.code, { kind: kind.name, id: String(row.id), who: may.who, detail: `(${fd.label})` })
    const checked = checkValue(fd, value)
    if (!checked.ok) return refuse(ctx, 'bad_value', { kind: kind.name, detail: checked.detail })
    if (fd.side) deal[fd.column] = checked.value
    else patch[fd.column] = checked.value
  }
  for (const [key, value] of Object.entries(append)) {
    const fd = kind.fields[key]
    if (!fd || fd.type !== 'longtext' || fd.side) return refuse(ctx, 'unknown_field', { kind: kind.name, detail: `${key} cannot be added to.` })
    const may = maySet(fd, kind, rc)
    if (!may.ok) return refuse(ctx, may.code, { kind: kind.name, id: String(row.id), who: may.who, detail: `(${fd.label})` })
    if (typeof value !== 'string' || !value.trim()) return refuse(ctx, 'bad_value', { kind: kind.name, detail: 'Give the text to add.' })
    const cur = await ctx.db.select(kind.table, { columns: [fd.column], where: [['id', 'eq', row.id]], limit: 1 })
    const before = typeof cur[0]?.[fd.column] === 'string' ? String(cur[0][fd.column]) : ''
    const next = before ? `${before}\n\n${value.trim()}` : value.trim()
    const checked = checkValue(fd, next)
    if (!checked.ok) return refuse(ctx, 'bad_value', { kind: kind.name, detail: checked.detail })
    patch[fd.column] = next
  }
  const stop = await mayWrite(ctx, kind)
  if (stop) return stop
  const changed: string[] = []
  if (Object.keys(patch).length) {
    let after: Row | null
    try {
      after = await ctx.db.update(kind.table, String(row.id), patch, ['id', kind.nameColumn])
    } catch (err) {
      return refuseDb(ctx, err, { kind: kind.name, id: String(row.id) })
    }
    if (!after) return refuse(ctx, 'db_refused', { kind: kind.name, id: String(row.id) })
    changed.push(...Object.keys(patch))
    ctx.state.changeCount++
  }
  if (Object.keys(deal).length && project) {
    try {
      await writeDeal(ctx.db, project, deal)
    } catch (err) {
      if (changed.length) recordUpdate(ctx, kind, row, project, changed, verdict)
      return refuseDb(ctx, err, { kind: kind.name, id: String(row.id) })
    }
    if (!changed.length) ctx.state.changeCount++
    changed.push(...Object.keys(deal))
  }
  recordUpdate(ctx, kind, row, project, changed, verdict)
  if (kind.name === 'tasks' && typeof patch.status === 'string' && ['approved', 'final'].includes(patch.status)) {
    await warnUnfinishedPredecessor(ctx, String(row.id))
  }
  return { updated: { kind: kind.name, id: row.id, fields: changed } }
}

function recordUpdate(ctx: ExecCtx, kind: Kind, row: Row, project: string | null, fields: string[], verdict: Verdict | null = null): void {
  recordChange(ctx, { kind: kind.name, id: String(row.id), project, action: 'updated', fields, label: labelOf(kind, row, ctx, verdict), undoable: kind.history })
}

/** The app's own warning (dependencyStatus.statusWarning): approved while an earlier task is unfinished. */
async function warnUnfinishedPredecessor(ctx: ExecCtx, taskId: string): Promise<void> {
  try {
    const deps = await ctx.db.select('task_dependencies', { columns: ['predecessor_id'], where: [['successor_id', 'eq', taskId]], limit: 50 })
    if (!deps.length) return
    const pre = await ctx.db.select('tasks', { columns: ['id', 'status'], where: [['id', 'in', deps.map((d) => d.predecessor_id)]], limit: 50 })
    if (pre.some((t) => !['approved', 'final', 'omitted'].includes(String(t.status)))) {
      ctx.state.warnings.push({ code: 'predecessor_unfinished', kind: 'tasks', id: taskId })
    }
  } catch { /* a warning never stops a change */ }
}

// ── delete_item ────────────────────────────────────────────────────────────

export async function deleteItem(ctx: ExecCtx, input: Record<string, unknown>): Promise<ToolResult> {
  const kind = kindOf(input.kind)
  if (!kind || !GENERIC_KINDS.includes(kind.name)) return refuse(ctx, 'bad_value', { detail: `kind must be one of: ${GENERIC_KINDS.join(', ')}.` })
  if (kind.remove === 'no') return refuse(ctx, 'no_trash', { kind: kind.name })
  const found = await locate(ctx, kind, input.id)
  if (isRefusal(found)) return found
  const { row, project, verdict } = found as Located
  const own = kind.parent?.kind === 'tasks' ? await isOwn(ctx, kind, row) : false
  const decision = mayRemove(kind, rulesCtx(ctx, verdict), own)
  if (!decision.ok) return refuse(ctx, decision.code, { kind: kind.name, id: String(row.id), who: decision.who })
  const label = labelOf(kind, row, ctx, verdict)
  // Ask first. Only a request made in the turn just before this one (loaded when this turn
  // started and removed when it ends) lets it go ahead, and never in a turn that carries files.
  const now = ctx.now().getTime()
  const key = `${kind.name}:${row.id}`
  const earlier = ctx.state.earlierPending.find((p) => p.kind === 'delete' && p.target?.kind === kind.name && p.target?.id === row.id)
  if (earlier && Date.parse(String(earlier.expires_at)) <= now) return refuse(ctx, 'expired', { kind: kind.name, id: String(row.id) })
  if (earlier && ctx.who.hasFiles) {
    return refuse(ctx, 'needs_yes', { kind: kind.name, id: String(row.id), detail: 'A removal goes ahead only on a yes typed in a message with no files attached.' })
  }
  if (!earlier) {
    if (!ctx.state.askedThisTurn.has(key)) {
      const expires = new Date(now + PENDING_MINUTES * 60_000).toISOString()
      try {
        await ctx.db.insert('assistant_pending', {
          conversation_key: ctx.who.conversation, turn_id: ctx.who.turn, kind: 'delete',
          target: { kind: kind.name, id: row.id, label }, count: 1, expires_at: expires,
        }, ['id'])
      } catch (err) {
        return refuseDb(ctx, err, { kind: kind.name, id: String(row.id) })
      }
      ctx.state.askedThisTurn.add(key)
      // A plan that waits for a yes is the bigger wait: it stays the reply's pending.
      if (ctx.state.pending?.kind !== 'plan') ctx.state.pending = { kind: 'delete', label, expires }
    }
    return refuse(ctx, 'needs_yes', { kind: kind.name, id: String(row.id), detail: `Ask the person to confirm removing "${label}" in their next message. It goes ${kind.remove === 'delete' ? 'away, and Undo can bring it back' : 'to the Trash, where it can be restored'}.` })
  }
  const stop = await mayWrite(ctx, kind)
  if (stop) return stop
  try {
    if (kind.remove === 'trash') await ctx.db.rpc('soft_delete_row', { p_table: kind.table, p_id: row.id })
    else if (kind.remove === 'client_trash') await ctx.db.rpc('client_trash', { p_client: row.id })
    else if (!(await ctx.db.remove(kind.table, String(row.id)))) return refuse(ctx, 'db_refused', { kind: kind.name, id: String(row.id) })
  } catch (err) {
    return refuseDb(ctx, err, { kind: kind.name, id: String(row.id) })
  }
  ctx.state.changeCount++
  const isProject = kind.name === 'projects'
  recordChange(ctx, { kind: kind.name, id: String(row.id), project, action: kind.remove === 'delete' ? 'removed' : 'trashed', label, undoable: kind.history && !isProject })
  return { removed: { kind: kind.name, id: row.id, to: kind.remove === 'delete' ? 'gone (Undo brings it back)' : isProject ? 'the Trash (restore it from the Trash in the app; Undo does not cover a project)' : 'the Trash' } }
}
