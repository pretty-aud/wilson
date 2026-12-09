// =============================================================================
// _shared/assistant/history.ts: "what changed" and Undo, on WILSON's own
// history (edit_history), never on a second record.
//
// Undo reads ONLY build 1's `my_turn_changes(turn)`: rows whose actor is the
// caller, proven by the database, on things the caller may still read. A
// history label (`via`, `turn_id`) only groups rows; it grants nothing. Every
// write back is an ordinary write under the person's own rights, so the
// database decides it again, and a field goes back only while it still holds
// the value that row says was written (contract 2.3 and 3.3).
// =============================================================================

import { GENERIC_KINDS, KINDS, type Kind, type KindName } from './fields.ts'
import type { Row } from './door.ts'
import { DbRefused } from './door.ts'
import { hears, hearsProjectNotes, mayChange, mayRemove, maySet } from './rules.ts'
import {
  inScope, kindByTable, marksArrive, noteRead, recordChange, refuse, refuseDb, rulesCtx, verdictFor,
  type ExecCtx, type ToolResult,
} from './state.ts'
import { isUuid, privateEnough, salesHidden } from './who.ts'
import { available, labelOf, writeDeal } from './items.ts'

/** Kinds that are all sales: nothing of them is shown in a leads channel that is not open. */
const SALES_TABLES = new Set(['clients', 'client_links', 'project_payments', 'project_deals'])

type HistoryRow = {
  id: number; entity_type: string; entity_id: string; action: string
  diff: Record<string, unknown>; project_id: string | null; created_at: string; via?: string | null
}

const STAMP_COLUMNS = new Set(['updated_at', 'updated_by', 'last_updated_at', 'last_updated_by', 'created_at', 'created_by', 'workspace_id', 'revision'])

/** The columns of a diff this person may hear, here: described fields of a class they hear; nothing else. */
async function visibleDiff(ctx: ExecCtx, kind: Kind, row: HistoryRow): Promise<Record<string, unknown>> {
  const verdict = row.project_id ? await verdictFor(ctx, row.project_id) : null
  if (row.project_id && !verdict) return {}
  const rc = rulesCtx(ctx, verdict)
  const out: Record<string, unknown> = {}
  const d = row.diff ?? {}
  if (SALES_TABLES.has(kind.table) && salesHidden(ctx.who.place)) return {}
  const pick = (col: string, value: unknown) => {
    const fd = Object.values(kind.fields).find((f) => f.column === col && !f.side)
    if (!fd || !hears(fd.class, rc, false)) return
    if (fd.sales && salesHidden(ctx.who.place)) return
    out[col] = typeof value === 'string' && value.length > 300 ? `${value.slice(0, 300)} ...` : value
  }
  if (row.action === 'create' && d.new && typeof d.new === 'object') {
    for (const [c, v] of Object.entries(d.new as Row)) pick(c, v)
  } else if (row.action === 'delete' && d.old && typeof d.old === 'object') {
    for (const [c, v] of Object.entries(d.old as Row)) pick(c, v)
  } else {
    for (const [c, v] of Object.entries(d)) {
      if (v && typeof v === 'object' && 'new' in (v as Row)) {
        const before = Object.keys(out).length
        pick(c, (v as Row).new)
        if (Object.keys(out).length > before) out[c] = { from: shortVal((v as Row).old), to: out[c] }
      }
    }
  }
  return out
}

function shortVal(v: unknown): unknown {
  return typeof v === 'string' && v.length > 300 ? `${v.slice(0, 300)} ...` : v
}

// ── history ────────────────────────────────────────────────────────────────

export async function history(ctx: ExecCtx, input: Record<string, unknown>): Promise<ToolResult> {
  if (input.mine === true || (!input.kind && !input.project)) {
    const turns = ctx.state.historyTurns.slice(-10)
    if (!turns.length) return { changes: [], note: 'Nothing was changed for you earlier in this conversation.' }
    const out: Row[] = []
    for (const turn of turns) {
      let rows: HistoryRow[]
      try {
        rows = (await ctx.db.rpc('my_turn_changes', { p_turn_id: turn }) as HistoryRow[]) ?? []
      } catch (err) {
        return refuseDb(ctx, err)
      }
      for (const r of rows) {
        const kind = kindByTable(r.entity_type)
        if (!kind) continue
        out.push({ turn, kind: kind.name, id: r.entity_id, action: r.action, at: r.created_at, changed: await visibleDiff(ctx, kind, r) })
      }
    }
    return { changes: out }
  }
  let where: [string, 'eq', unknown][]
  let kind: Kind | null = null
  if (input.kind) {
    kind = KINDS[input.kind as KindName] ?? null
    if (!kind || !kind.history) return refuse(ctx, 'bad_value', { detail: 'That kind keeps no history.' })
    if (!isUuid(input.id)) return refuse(ctx, 'not_found', { kind: kind.name })
    if (SALES_TABLES.has(kind.table) && salesHidden(ctx.who.place)) return refuse(ctx, 'not_here', { kind: kind.name })
    if (!(await reachable(ctx, kind, input.id))) return refuse(ctx, 'not_found', { kind: kind.name, id: input.id })
    where = [['entity_type', 'eq', kind.table], ['entity_id', 'eq', input.id]]
  } else {
    if (!isUuid(input.project)) return refuse(ctx, 'not_found', { kind: 'projects' })
    where = [['project_id', 'eq', input.project]]
  }
  const project = isUuid(input.project) ? input.project : null
  if (project) {
    const v = await verdictFor(ctx, project)
    if (!v) return refuse(ctx, 'not_found', { kind: 'projects', id: project })
    if (!(await inScope(ctx, project))) return refuse(ctx, 'out_of_scope', { kind: 'projects', id: project })
  }
  let rows: HistoryRow[]
  try {
    rows = await ctx.db.select('edit_history', {
      columns: ['id', 'entity_type', 'entity_id', 'action', 'diff', 'project_id', 'created_at', 'actor_label'],
      where, order: [['created_at', 'desc']], limit: 30,
    }) as unknown as HistoryRow[]
  } catch (err) {
    return refuseDb(ctx, err)
  }
  if (!rows.length) return { changes: [], note: 'No history you can read. Company managers and admins read the history of a project.' }
  const out: Row[] = []
  for (const r of rows) {
    const k = kind ?? kindByTable(r.entity_type)
    if (!k) continue
    if (r.project_id && !(await inScope(ctx, r.project_id))) continue
    if (r.project_id && !(await verdictFor(ctx, r.project_id))) continue
    if (!r.project_id && ctx.who.place.kind !== 'app' && ctx.who.place.kind !== 'dm') {
      // A change with no project (a client, its links): only inside a channel's own clients.
      const clientId = k.name === 'clients' ? r.entity_id : null
      if (!(ctx.who.place.kind === 'channel' && clientId && ctx.who.place.clients.includes(clientId))) continue
    }
    if (SALES_TABLES.has(k.table) && salesHidden(ctx.who.place)) continue
    out.push({ kind: k.name, id: r.entity_id, action: r.action, at: r.created_at, by: (r as Row).actor_label ?? null, changed: await visibleDiff(ctx, k, r) })
  }
  noteRead(ctx, ['facts'], out.map((o) => String(o.id)))
  return { changes: out }
}

/** May the person reach this thing in this place? (The project's verdict, privacy and the channel's scope.) */
async function reachable(ctx: ExecCtx, kind: Kind, id: string): Promise<boolean> {
  if (kind.projectColumn === null && !kind.parent) {
    // A company-level thing: in a channel only the linked clients.
    return ctx.who.place.kind !== 'channel' || ctx.who.place.clients.includes(id)
  }
  const col = kind.name === 'projects' ? 'id' : kind.projectColumn
  if (!col) return true
  const rows = await ctx.db.select(kind.table, { columns: ['id', ...(col === 'id' ? [] : [col])], where: [['id', 'eq', id]], limit: 1 })
  const project = rows[0] ? String(col === 'id' ? rows[0].id : rows[0][col]) : null
  if (!project) return false
  return !!(await verdictFor(ctx, project)) && (await inScope(ctx, project))
}

// ── undo ───────────────────────────────────────────────────────────────────

export type UndoResult =
  | { ok: true; undone: Row[]; kept: Row[]; already: boolean }
  | { ok: false; code: 'turn_not_found' | 'not_ready' }

function same(a: unknown, b: unknown): boolean {
  if (a === b) return true
  if (a === null || a === undefined || b === null || b === undefined) return a == b
  if (typeof a === 'number' || typeof b === 'number') return Number(a) === Number(b)
  return JSON.stringify(a) === JSON.stringify(b)
}

/**
 * Take back the caller's own changes of one turn, newest first. Shared by the
 * `undo` tool and the endpoint's undo action.
 */
export async function undoTurn(ctx: ExecCtx, turnId: string): Promise<UndoResult> {
  let rows: HistoryRow[]
  try {
    rows = (await ctx.db.rpc('my_turn_changes', { p_turn_id: turnId }) as HistoryRow[]) ?? []
  } catch (err) {
    if (err instanceof DbRefused && err.code === 'missing') return { ok: false, code: 'not_ready' }
    throw err
  }
  if (!rows.length) return { ok: false, code: 'turn_not_found' }
  if (!(await marksArrive(ctx))) return { ok: false, code: 'not_ready' }
  const undone: Row[] = []
  const kept: Row[] = []
  let alreadyCount = 0
  // The value each field had before the turn (its earliest "old"): back at it is already taken back.
  const firstOld = new Map<string, unknown>()
  for (const r of rows) {
    for (const [c, d] of Object.entries(r.diff ?? {})) {
      const key = `${r.entity_type}:${r.entity_id}:${c}`
      if (!firstOld.has(key) && d && typeof d === 'object' && 'old' in (d as Row)) firstOld.set(key, (d as Row).old)
    }
  }
  for (const r of [...rows].reverse()) {
    try {
      const kind = kindByTable(r.entity_type)
      const named = kind?.name ?? r.entity_type
      // Outside the app and a direct message, only what this place may reach, as for every other tool.
      if (ctx.who.place.kind !== 'app' && ctx.who.place.kind !== 'dm') {
        const inside = r.project_id
          ? await inScope(ctx, r.project_id)
          : ctx.who.place.kind === 'channel' && r.entity_type === 'clients' && ctx.who.place.clients.includes(r.entity_id)
        if (!inside) { kept.push({ kind: named, id: r.entity_id, reason: 'out_of_scope' }); continue }
      }
      // Client records stay behind their own switch.
      if ((r.entity_type === 'clients' || r.entity_type === 'client_links') && !ctx.switches.allow_client_records) {
        kept.push({ kind: named, id: r.entity_id, reason: 'switched_off' })
        continue
      }
      if (r.entity_type === 'project_deals') { if ((await undoDeal(ctx, r, undone, kept)) === 'already') alreadyCount++; continue }
      if (NOTE_PAGES[r.entity_type]) {
        const outcome = await undoNote(ctx, r)
        if (outcome === 'done') undone.push({ kind: r.entity_type, id: r.entity_id, project: r.project_id, action: 'rewrote', label: r.entity_type.replace('_', ' ') })
        else if (outcome === 'already') alreadyCount++
        else kept.push({ kind: r.entity_type, id: r.entity_id, reason: outcome })
        continue
      }
      if (!kind) { kept.push({ table: r.entity_type, id: r.entity_id, reason: 'not_supported' }); continue }
      const verdict = r.project_id ? await verdictFor(ctx, r.project_id) : null
      if (r.project_id && !verdict) { kept.push({ kind: kind.name, id: r.entity_id, reason: 'not_found' }); continue }
      const rc = rulesCtx(ctx, verdict)
      const base = { kind: kind.name, id: r.entity_id, project: r.project_id }
      if (r.action === 'create') {
        const outcome = await undoCreate(ctx, kind, r, rc)
        if (outcome === 'done') undone.push({ ...base, action: kind.remove === 'delete' ? 'removed' : 'trashed', label: labelOf(kind, r.diff?.new as Row, ctx, verdict) })
        else if (outcome === 'already') alreadyCount++
        else kept.push({ ...base, reason: outcome })
        continue
      }
      if (r.action === 'delete') {
        const outcome = await undoRemoval(ctx, kind, r)
        if (outcome === 'done') undone.push({ ...base, action: 'restored', label: labelOf(kind, r.diff?.old as Row, ctx, verdict) })
        else if (outcome === 'already') alreadyCount++
        else kept.push({ ...base, reason: outcome })
        continue
      }
      // An update: each column goes back only while it still holds what the assistant wrote.
      const diff = r.diff ?? {}
      if (diff.deleted_at && typeof diff.deleted_at === 'object' && (diff.deleted_at as Row).new && !(diff.deleted_at as Row).old) {
        const outcome = await restoreTrashed(ctx, kind, r.entity_id, r.project_id)
        if (outcome === 'done') undone.push({ ...base, action: 'restored', label: kind.label })
        else if (outcome === 'already') alreadyCount++
        else kept.push({ ...base, reason: outcome })
        continue
      }
      const cols = Object.keys(diff).filter((c) => !STAMP_COLUMNS.has(c) && Object.values(kind.fields).some((f) => f.column === c && !f.side))
      if (!cols.length) continue
      const ownCol = kind.ownColumn && (await available(ctx.db, kind.table, kind.ownColumn)) ? kind.ownColumn : null
      const parentCol = kind.parent?.kind === 'tasks' ? kind.parent.column : null
      const current = await ctx.db.select(kind.table, { columns: ['id', ...cols, ...(ownCol ? [ownCol] : []), ...(parentCol ? [parentCol] : [])], where: [['id', 'eq', r.entity_id]], limit: 1 })
      if (!current[0]) { kept.push({ ...base, reason: 'not_found' }); continue }
      const own = ownCol ? current[0][ownCol] === ctx.who.userId : parentCol ? await ownTask(ctx, current[0][parentCol]) : false
      const may = mayChange(kind, rc, own)
      if (!may.ok) { kept.push({ ...base, reason: may.code }); continue }
      const patch: Row = {}
      const back: string[] = []
      let atOld = 0
      for (const c of cols) {
        const d = diff[c] as Row
        const fd = Object.values(kind.fields).find((f) => f.column === c)!
        if (same(current[0][c], d.old) || same(current[0][c], firstOld.get(`${r.entity_type}:${r.entity_id}:${c}`))) { atOld++; continue }
        if (!same(current[0][c], d.new)) { kept.push({ ...base, field: c, reason: 'changed_since' }); continue }
        if (!maySet(fd, kind, rc).ok) { kept.push({ ...base, field: c, reason: 'not_allowed' }); continue }
        patch[c] = d.old
        back.push(c)
      }
      if (atOld === cols.length) { alreadyCount++; continue }
      if (!back.length) continue
      const after = await ctx.db.update(kind.table, r.entity_id, patch, ['id', kind.nameColumn]).catch(() => null)
      if (!after) { kept.push({ ...base, reason: 'db_refused' }); continue }
      const label = labelOf(kind, after, ctx, verdict)
      undone.push({ ...base, action: 'updated', fields: back, label })
      recordChange(ctx, { kind: kind.name, id: r.entity_id, project: r.project_id, action: 'updated', fields: back, label, undoable: kind.history })
    } catch (err) {
      // One row that fails is kept and named; the rest of the turn is still taken back.
      console.error('assistant undo: a change could not be taken back', { name: (err as Error)?.name })
      kept.push({ kind: kindByTable(r.entity_type)?.name ?? r.entity_type, id: r.entity_id, reason: 'db_refused' })
    }
  }
  // Nothing taken back now, something already back where it was, and the rest gone or changed
  // since: that turn was already taken back (409), not a fresh partial Undo.
  const onlyGone = kept.every((k) => k.reason === 'not_found')
  for (const k of kept) if (k.reason === 'ask_manager') k.sentence = "Ask the project's manager to remove it."
  return { ok: true, undone, kept, already: undone.length === 0 && alreadyCount > 0 && onlyGone }
}

/** An undone create: the Trash, or a plain removal for payments and links; never for a reviewer or a basic user. */
async function undoCreate(ctx: ExecCtx, kind: Kind, r: HistoryRow, rc: ReturnType<typeof rulesCtx>): Promise<'done' | 'already' | string> {
  if (kind.remove === 'no') return 'no_trash'
  const own = kind.parent?.kind === 'tasks' ? await ownTaskLink(ctx, r) : false
  const may = mayRemove(kind, rc, own)
  if (!may.ok) return may.code === 'not_allowed' ? 'ask_manager' : may.code
  const made = (r.diff?.new ?? {}) as Row
  const cols = Object.values(kind.fields).filter((f) => !f.side && made[f.column] !== undefined).map((f) => f.column)
  const exists = await ctx.db.select(kind.table, { columns: ['id', ...cols], where: [['id', 'eq', r.entity_id]], limit: 1 })
  if (!exists[0]) return 'already'
  // Changed by anyone since it was made: kept, and named, never removed with their work in it.
  if (cols.some((c) => !same(exists[0][c], made[c]))) return 'changed_since'
  // Nor one that now holds things the turn did not make (its own were taken back first, newest first).
  if (await holdsOthers(ctx, kind, r.entity_id)) return 'changed_since'
  try {
    if (kind.remove === 'trash') await ctx.db.rpc('soft_delete_row', { p_table: kind.table, p_id: r.entity_id })
    else if (kind.remove === 'client_trash') await ctx.db.rpc('client_trash', { p_client: r.entity_id })
    else if (!(await ctx.db.remove(kind.table, r.entity_id))) return 'db_refused'
  } catch {
    return 'db_refused'
  }
  // A trashed project is out of Undo's reach (History drops trashed projects): the Trash brings it back.
  recordChange(ctx, { kind: kind.name, id: r.entity_id, project: r.project_id, action: kind.remove === 'delete' ? 'removed' : 'trashed', undoable: kind.history && kind.name !== 'projects' })
  return 'done'
}

/** Does a created project, task or client now hold anything (live) inside it? */
async function holdsOthers(ctx: ExecCtx, kind: Kind, id: string): Promise<boolean> {
  const inside: [string, string][] = kind.name === 'projects'
    ? GENERIC_KINDS.map((k) => KINDS[k]).filter((k) => k.name !== 'projects' && k.projectColumn && k.projectColumn !== 'id').map((k) => [k.table, k.projectColumn as string])
    : kind.name === 'tasks' ? [['task_links', 'task_id'], ['task_items', 'task_id']]
    : kind.name === 'clients' ? [['client_links', 'client_id'], ['projects', 'client_id']]
    : []
  for (const [table, column] of inside) {
    try {
      if ((await ctx.db.select(table, { columns: ['id'], where: [[column, 'eq', id]], limit: 1 })).length) return true
    } catch { /* a table not on this server holds nothing */ }
  }
  return false
}

async function ownTaskLink(ctx: ExecCtx, r: HistoryRow): Promise<boolean> {
  return ownTask(ctx, (r.diff?.new as Row | undefined)?.task_id ?? (r.diff?.old as Row | undefined)?.task_id)
}

/** Is this task the asker's own (assigned to them)? */
async function ownTask(ctx: ExecCtx, taskId: unknown): Promise<boolean> {
  if (!isUuid(taskId)) return false
  try {
    return (await ctx.db.rpc('is_own_item', { p_kind: 'task', p_id: taskId })) === true
  } catch {
    const t = await ctx.db.select('tasks', { columns: ['assignee_id'], where: [['id', 'eq', taskId]], limit: 1 })
    return t[0]?.assignee_id === ctx.who.userId
  }
}

/** An undone removal of a payment or a link: the row comes back under its old id. */
async function undoRemoval(ctx: ExecCtx, kind: Kind, r: HistoryRow): Promise<'done' | 'already' | string> {
  if (kind.remove !== 'delete') return 'not_supported'
  if (kind.name === 'payments' && !ctx.switches.allow_money) return 'switched_off'
  const verdict = r.project_id ? await verdictFor(ctx, r.project_id) : null
  if (r.project_id && !verdict) return 'not_found'
  const own = kind.parent?.kind === 'tasks' ? await ownTaskLink(ctx, r) : false
  const may = mayRemove(kind, rulesCtx(ctx, verdict), own)
  if (!may.ok) return may.code === 'not_allowed' ? 'ask_manager' : may.code
  const old = (r.diff?.old ?? {}) as Row
  const exists = await ctx.db.select(kind.table, { columns: ['id'], where: [['id', 'eq', r.entity_id]], limit: 1 })
  if (exists[0]) return 'already'
  const row: Row = { id: r.entity_id }
  for (const fd of Object.values(kind.fields)) if (!fd.side && old[fd.column] !== undefined) row[fd.column] = old[fd.column]
  if (kind.projectColumn && kind.projectColumn !== 'id' && old[kind.projectColumn]) row[kind.projectColumn] = old[kind.projectColumn]
  if (kind.parent && old[kind.parent.column]) row[kind.parent.column] = old[kind.parent.column]
  try {
    await ctx.db.insert(kind.table, row, ['id'])
  } catch {
    return 'db_refused'
  }
  recordChange(ctx, { kind: kind.name, id: r.entity_id, project: r.project_id, action: 'restored', undoable: kind.history })
  return 'done'
}

async function restoreTrashed(ctx: ExecCtx, kind: Kind, id: string, project: string | null): Promise<'done' | 'already' | string> {
  const verdict = project ? await verdictFor(ctx, project) : null
  if (project && !verdict) return 'not_found'
  const may = mayRemove(kind, rulesCtx(ctx, verdict), false)
  if (!may.ok) return may.code === 'not_allowed' ? 'ask_manager' : may.code
  const visible = await ctx.db.select(kind.table, { columns: ['id'], where: [['id', 'eq', id]], limit: 1 })
  if (visible[0]) return 'already'
  try {
    if (kind.remove === 'client_trash') await ctx.db.rpc('client_restore', { p_client: id })
    else await ctx.db.rpc('restore_soft_deleted', { p_table: kind.table, p_id: id })
  } catch {
    return 'db_refused'
  }
  recordChange(ctx, { kind: kind.name, id, project, action: 'restored', undoable: kind.history })
  return 'done'
}

/** The shared notes pages, by history table: the `p_page` word and the parent column. */
const NOTE_PAGES: Record<string, { page: 'project' | 'client' | 'company'; parent: string }> = {
  project_notes: { page: 'project', parent: 'project_id' },
  client_notes: { page: 'client', parent: 'client_id' },
  company_notes: { page: 'company', parent: 'workspace_id' },
}

/** A notes page goes back through the same save-if-unchanged function, only while it still holds what the assistant wrote. */
async function undoNote(ctx: ExecCtx, r: HistoryRow): Promise<'done' | 'already' | string> {
  const spec = NOTE_PAGES[r.entity_type]
  if (!ctx.switches.allow_notes) return 'switched_off'
  if (!privateEnough(ctx.who.place)) return 'not_here'
  if (spec.page === 'project') {
    const verdict = r.project_id ? await verdictFor(ctx, r.project_id) : null
    if (!hearsProjectNotes(rulesCtx(ctx, verdict))) return 'not_allowed'
  }
  const d = (r.diff?.body ?? null) as Row | null
  if (!d || typeof d !== 'object' || !('new' in d)) return 'not_supported'
  const cols = ['id', 'body', 'revision', ...(spec.page === 'company' ? [] : ['kind']), spec.parent]
  let rows: Row[]
  try {
    rows = await ctx.db.select(r.entity_type, { columns: cols, where: [['id', 'eq', r.entity_id]], limit: 1 })
  } catch {
    return 'not_found'
  }
  const page = rows[0]
  if (!page) return 'not_found'
  if (same(page.body, d.old)) return 'already'
  if (!same(page.body, d.new)) return 'changed_since'
  try {
    const saved = await ctx.db.rpc('note_save', {
      p_page: spec.page, p_id: page[spec.parent], p_kind: spec.page === 'company' ? 'shared' : page.kind,
      p_base_revision: page.revision, p_body: typeof d.old === 'string' ? d.old : '',
    }) as Row | Row[]
    const row = Array.isArray(saved) ? saved[0] : saved
    if (!row || row.saved !== true) return 'changed_since'
  } catch {
    return 'db_refused'
  }
  recordChange(ctx, { kind: r.entity_type as 'project_notes', id: String(page[spec.parent]), project: r.project_id, action: 'rewrote', undoable: true })
  return 'done'
}

/** A project's deal (bid budget, actual budget, award chance): written back as the tools write it (update, else insert), money rules apply. */
async function undoDeal(ctx: ExecCtx, r: HistoryRow, undone: Row[], kept: Row[]): Promise<'already' | void> {
  const project = r.project_id
  if (!project) return
  const verdict = await verdictFor(ctx, project)
  const rc = rulesCtx(ctx, verdict)
  const kind = KINDS.projects
  const deal = Object.values(kind.fields).filter((f) => f.side === 'project_deals')
  // A deal row the turn created has no "old": each figure it set goes back to empty.
  const raw = r.diff ?? {}
  const diff: Row = r.action === 'create' && raw.new && typeof raw.new === 'object'
    ? Object.fromEntries(Object.entries(raw.new as Row).map(([c, v]) => [c, { old: null, new: v }]))
    : raw
  const cols = deal.map((f) => f.column)
    .filter((c) => diff[c] && typeof diff[c] === 'object' && !same((diff[c] as Row).old, (diff[c] as Row).new))
  if (!cols.length) return
  if (!verdict || !maySet(deal[0], kind, rc).ok) { kept.push({ kind: 'projects', id: project, reason: 'not_allowed' }); return }
  const current = await ctx.db.select('project_deals', { columns: cols, where: [['project_id', 'eq', project]], limit: 1 })
  if (cols.every((c) => same(current[0]?.[c] ?? null, (diff[c] as Row).old))) return 'already'
  const patch: Row = {}
  const back: string[] = []
  for (const c of cols) {
    const d = diff[c] as Row
    if (current[0] && !same(current[0][c], d.new)) { kept.push({ kind: 'projects', id: project, field: c, reason: 'changed_since' }); continue }
    patch[c] = d.old
    back.push(c)
  }
  if (!back.length) return
  try {
    await writeDeal(ctx.db, project, patch)
  } catch {
    kept.push({ kind: 'projects', id: project, reason: 'db_refused' })
    return
  }
  undone.push({ kind: 'projects', id: project, project, action: 'updated', fields: back, label: 'the deal' })
  recordChange(ctx, { kind: 'projects', id: project, project, action: 'updated', fields: back, undoable: true })
}

/** The `undo` tool: one turn, by its id or "the last one" of this conversation. */
export async function undoTool(ctx: ExecCtx, input: Record<string, unknown>): Promise<ToolResult> {
  if (ctx.who.hasFiles) return refuse(ctx, 'needs_yes', { detail: 'Undo goes ahead on a message with no files attached.' })
  // Only a reply of this conversation: a turn id from elsewhere is not found here.
  if (isUuid(input.turn) && !ctx.state.historyTurns.includes(input.turn)) return refuse(ctx, 'not_found', { detail: 'Only a reply of this conversation can be taken back here.' })
  const turn = isUuid(input.turn) ? input.turn : ctx.state.historyTurns[ctx.state.historyTurns.length - 1]
  if (!turn) return refuse(ctx, 'not_found', { detail: 'There is no earlier reply of mine to take back in this conversation.' })
  const r = await undoTurn(ctx, turn)
  if (!r.ok) return r.code === 'not_ready' ? refuse(ctx, 'not_ready') : refuse(ctx, 'not_found', { detail: 'Nothing of yours to take back in that reply.' })
  if (r.already) return { undone: [], note: 'That was already taken back.' }
  return { undone: r.undone, kept: r.kept, note: 'Notes pages keep their own versions and reminders are cancelled instead: Undo does not cover them.' }
}
