// =============================================================================
// _shared/assistant/state.ts: one turn's state and the helpers every tool
// shares: the person's verdict per project (asked once per turn), the place's
// scope, which pieces of other builds are on this server, the check that the
// history marks arrive, values checked against the field description, and the
// record of what the turn changed.
//
// What the reply, the Undo button and the assistant's record say comes from
// THIS record of changes, never from the model's words.
// =============================================================================

import type { Field, Kind, KindName } from './fields.ts'
import { KINDS } from './fields.ts'
import type { PersonDb, Row } from './door.ts'
import { DbRefused } from './door.ts'
import type { Ctx, Switches, Verdict } from './rules.ts'
import type { Who } from './who.ts'
import { isUuid, privateProjectsHere } from './who.ts'
import { TOOL_REFUSALS, WHO_CAN, type RefusalCode } from './refusals.ts'

export type ChangeAction = 'created' | 'updated' | 'trashed' | 'restored' | 'removed' | 'noted' | 'rewrote'

export type Change = {
  kind: KindName | 'my_notes' | 'project_notes' | 'client_notes' | 'company_notes'
  id: string
  project: string | null
  action: ChangeAction
  fields?: string[]
  label?: string
  /** Undo can take it back (not a notes page of one's own, not a reminder). */
  undoable: boolean
}

export type Pending = { kind: 'delete' | 'plan'; label: string; count?: number; expires: string }

export type Action = { type: 'open_dog'; context: string; files: unknown[]; project: string | null }

export type TurnState = {
  changes: Change[]
  refusals: { code: RefusalCode; kind?: string; id?: string }[]
  warnings: { code: string; kind: string; id: string }[]
  actions: Action[]
  pending: Pending | null
  reload: Set<string>
  verdicts: Map<string, Verdict | null>
  marks: 'unchecked' | 'ok' | 'failed'
  /** Changes made this turn (the plan-first count). */
  changeCount: number
  /** Turn ids of the conversation's earlier replies, oldest first (from the app's history). */
  historyTurns: string[]
  /**
   * Requests waiting for a yes, made in an EARLIER turn of this conversation by this person,
   * loaded when the turn starts. Good for this turn only: the turn removes them when it ends,
   * so the yes must be the very next message, and any other answer uses them up.
   */
  earlierPending: { id: string; kind: 'delete' | 'plan'; target: Row; count: number; expires_at: string }[]
  /** Delete requests this turn asked about (one ask per thing). */
  askedThisTurn: Set<string>
  /** For the assistant's record: classes of data read, item ids, tools run. */
  classes: Set<string>
  items: Set<string>
  tools: string[]
}

export function newState(historyTurns: string[] = []): TurnState {
  return {
    changes: [], refusals: [], warnings: [], actions: [], pending: null,
    reload: new Set(), verdicts: new Map(), marks: 'unchecked',
    changeCount: 0, historyTurns, earlierPending: [], askedThisTurn: new Set(),
    classes: new Set(), items: new Set(), tools: [],
  }
}

export type ExecCtx = {
  who: Who
  db: PersonDb
  switches: Switches
  state: TurnState
  now: () => Date
  /** Build 4's Pipeline arithmetic, handed in by the entry (absent until it is on the track branch). */
  pipeline?: PipelineCompute
}

/**
 * Build 4's `pipelineOverview(input, clock)` from `_shared/pipelineCompute.ts`
 * (its message of 2026-12-09): the rows are only what the asker may read; it
 * knows nothing of roles; with no time zone it throws.
 */
export type PipelineCompute = (
  input: { deals: Row[]; payments?: Row[]; lastChanges?: Row[]; quietDays?: number },
  clock: { now: Date; timeZone: string },
) => unknown

// ── Results the model sees ──────────────────────────────────────────────────

export type ToolResult = Record<string, unknown>

/** A refusal: recorded for the reply's list, and handed to the model as words it can pass on. */
export function refuse(ctx: ExecCtx, code: RefusalCode, opts: { kind?: string; id?: string; detail?: string; who?: keyof typeof WHO_CAN } = {}): ToolResult {
  ctx.state.refusals.push({ code, kind: opts.kind, id: opts.id })
  const sentence = [TOOL_REFUSALS[code], opts.who ? WHO_CAN[opts.who] : '', opts.detail ?? ''].filter(Boolean).join(' ')
  return { refused: code, say: sentence }
}

/** A database refusal, in the contract's words. Never retried another way. */
export function refuseDb(ctx: ExecCtx, err: unknown, opts: { kind?: string; id?: string } = {}): ToolResult {
  if (err instanceof DbRefused) {
    if (err.code === 'missing') return refuse(ctx, 'not_ready', opts)
    if (err.code === 'not_found') return refuse(ctx, 'not_found', opts)
    if (err.code === 'conflict') return refuse(ctx, 'duplicate', opts)
    if (err.code === 'check' || err.code === 'too_long') return refuse(ctx, 'bad_value', { ...opts, detail: plainDbWords(err.message) })
    return refuse(ctx, 'db_refused', { ...opts, detail: plainDbWords(err.message) })
  }
  throw err
}

/** A database sentence is passed on only when it is one of WILSON's own plain sentences. */
function plainDbWords(message: string): string {
  const m = String(message || '')
  return /^[A-Z][^{}<>]{0,200}\.$/.test(m) && !/violates|relation|constraint|policy|column|syntax/i.test(m) ? m : ''
}

// ── The person's verdict on a project ──────────────────────────────────────

function asBool(v: unknown): boolean { return v === true }

export function normaliseVerdict(raw: unknown, projectId: string): Verdict | null {
  const row = (Array.isArray(raw) ? raw[0] : raw) as Row | null | undefined
  if (!row || !asBool(row.can_open)) return null
  return {
    project_id: projectId,
    company_role: (['admin', 'manager', 'user'].includes(String(row.company_role)) ? row.company_role : null) as Verdict['company_role'],
    seat: (['manager', 'reviewer', 'member'].includes(String(row.seat)) ? row.seat : null) as Verdict['seat'],
    is_staffed: asBool(row.is_staffed),
    can_open: true,
    can_write: asBool(row.can_write),
    can_write_items: row.can_write_items === undefined ? undefined : asBool(row.can_write_items),
    can_access_money: asBool(row.can_access_money),
    can_access_deal: asBool(row.can_access_deal),
    can_access_notes: asBool(row.can_access_notes),
    is_private: asBool(row.is_private),
    is_creator: asBool(row.is_creator),
    is_personal_space: asBool(row.is_personal_space),
  }
}

/**
 * The verdict for a project, asked once per turn, as the person. Null: the
 * person cannot open it, or it is private and this place does not show
 * private projects (the same answer as "no such project": no oracle).
 */
export async function verdictFor(ctx: ExecCtx, projectId: string): Promise<Verdict | null> {
  if (!isUuid(projectId)) return null
  if (ctx.state.verdicts.has(projectId)) return ctx.state.verdicts.get(projectId) ?? null
  const raw = await ctx.db.rpc('project_access_verdict', { p_project: projectId })
  let v = normaliseVerdict(raw, projectId)
  if (v && (v.is_private || v.is_personal_space) && !privateProjectsHere(ctx.who.place)) v = null
  ctx.state.verdicts.set(projectId, v)
  return v
}

export function rulesCtx(ctx: ExecCtx, verdict: Verdict | null): Ctx {
  return { verdict, place: ctx.who.place, switches: ctx.switches }
}

// ── The place's scope ───────────────────────────────────────────────────────

/** Is this project inside a linked channel's scope? Other places: every project the person can see. */
export async function inScope(ctx: ExecCtx, projectId: string | null, clientId: string | null = null): Promise<boolean> {
  const place = ctx.who.place
  if (place.kind === 'unlinked') return false
  if (place.kind !== 'channel') return true
  if (projectId && place.projects.includes(projectId)) return true
  if (clientId && place.clients.includes(clientId)) return true
  if (projectId && place.clients.length) {
    // A client's channel sees that client's projects.
    try {
      const rows = await ctx.db.select('projects', { columns: ['id', 'client_id'], where: [['id', 'eq', projectId]], limit: 1 })
      const cid = rows[0]?.client_id
      return typeof cid === 'string' && place.clients.includes(cid)
    } catch {
      return false
    }
  }
  return false
}

// ── The history marks must arrive before the turn's first write ─────────────

/**
 * Before the first write of a turn in the app, ask the database what marks it
 * sees on this request. If the surface and the turn do not arrive, the history
 * could not say the change was the assistant's, and Undo could not find it:
 * the turn writes nothing (fail closed).
 */
export async function marksArrive(ctx: ExecCtx): Promise<boolean> {
  if (ctx.state.marks !== 'unchecked') return ctx.state.marks === 'ok'
  try {
    const raw = await ctx.db.rpc('assistant_request_marks', {}) as Row | Row[] | null
    const m = (Array.isArray(raw) ? raw[0] : raw) as Row | null
    const expected = ctx.who.surface === 'app' ? 'assistant' : 'assistant_slack'
    const ok = !!m && m.surface === expected && m.turn === ctx.who.turn && m.uid === ctx.who.userId
    ctx.state.marks = ok ? 'ok' : 'failed'
  } catch {
    ctx.state.marks = 'failed'
  }
  return ctx.state.marks === 'ok'
}

// ── Values, checked against the field description ──────────────────────────

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/

export type Checked = { ok: true; value: unknown } | { ok: false; detail: string }

export function checkValue(field: Field, value: unknown): Checked {
  if (value === null || value === '') {
    if (field.required) return { ok: false, detail: `${field.label} cannot be empty.` }
    return { ok: true, value: null }
  }
  switch (field.type) {
    case 'text':
    case 'longtext': {
      if (typeof value !== 'string') return { ok: false, detail: `${field.label} must be text.` }
      const v = value.trim()
      if (field.max && v.length > field.max) return { ok: false, detail: `${field.label} can be at most ${field.max} characters.` }
      if (field.required && !v) return { ok: false, detail: `${field.label} cannot be empty.` }
      return { ok: true, value: field.type === 'text' ? v : value }
    }
    case 'choice': {
      const v = typeof value === 'string' ? value.trim().toLowerCase().replace(/[\s-]+/g, '_') : value
      if (!field.options?.includes(v as string)) return { ok: false, detail: `${field.label} must be one of: ${(field.options ?? []).join(', ')}.` }
      return { ok: true, value: v }
    }
    case 'date': {
      if (typeof value !== 'string' || !DATE_RE.test(value) || Number.isNaN(Date.parse(`${value}T00:00:00Z`))
        || new Date(`${value}T00:00:00Z`).toISOString().slice(0, 10) !== value) {
        return { ok: false, detail: `${field.label} must be a date like 2026-12-31.` }
      }
      return { ok: true, value }
    }
    case 'datetime': {
      if (typeof value !== 'string' || Number.isNaN(Date.parse(value))) return { ok: false, detail: `${field.label} must be a date and time.` }
      return { ok: true, value: new Date(value).toISOString() }
    }
    case 'number':
    case 'integer':
    case 'percent': {
      const n = typeof value === 'number' ? value : typeof value === 'string' ? Number(value.replace(/[, ]/g, '')) : NaN
      if (!Number.isFinite(n) || n < 0) return { ok: false, detail: `${field.label} must be a number, at least 0.` }
      if (field.type === 'integer' && !Number.isInteger(n)) return { ok: false, detail: `${field.label} must be a whole number.` }
      if (field.type === 'percent' && (n > 100 || !Number.isInteger(n))) return { ok: false, detail: `${field.label} must be a whole number from 0 to 100.` }
      return { ok: true, value: n }
    }
    case 'boolean':
      return typeof value === 'boolean' ? { ok: true, value } : { ok: false, detail: `${field.label} must be true or false.` }
    case 'person':
    case 'ref':
      return isUuid(value) ? { ok: true, value } : { ok: false, detail: `${field.label} must be an id from a list (people or items), not a name.` }
    case 'url': {
      if (typeof value !== 'string' || !/^https?:\/\/\S+$/i.test(value.trim())) return { ok: false, detail: `${field.label} must start with http:// or https://.` }
      if (field.max && value.length > field.max) return { ok: false, detail: `${field.label} is too long.` }
      return { ok: true, value: value.trim() }
    }
  }
}

// ── The record of what this turn changed ───────────────────────────────────

export function recordChange(ctx: ExecCtx, change: Change): void {
  ctx.state.changes.push(change)
  const kind = KINDS[change.kind as KindName]
  if (kind && !kind.live && change.project) ctx.state.reload.add(change.project)
}

/** The plan-first rule (contract 2.4): a turn that carries files makes at most ten changes without an agreed plan. */
export const FILE_TURN_CHANGES = 10
export const TURN_CHANGES_MAX = 200

export function mayCountChange(ctx: ExecCtx): 'ok' | 'plan_first' | 'ceiling' {
  const n = ctx.state.changeCount
  if (n >= TURN_CHANGES_MAX) return 'ceiling'
  if (ctx.who.hasFiles) {
    if (n >= FILE_TURN_CHANGES) return 'plan_first'
  }
  return 'ok'
}

export function noteRead(ctx: ExecCtx, classes: Iterable<string>, ids: Iterable<string>): void {
  for (const c of classes) ctx.state.classes.add(c)
  for (const id of ids) if (ctx.state.items.size < 500) ctx.state.items.add(id)
}

export function kindByTable(table: string): Kind | null {
  for (const k of Object.values(KINDS)) if (k.table === table) return k
  return null
}

/**
 * The conversation's requests waiting for a yes, from EARLIER turns, are good for this turn
 * only (the person's very next message): loaded now, removed when the turn ends. A plan agreed
 * here lets this turn, if it carries files, make more than ten changes (contract 2.4).
 */
export async function loadPending(ctx: ExecCtx): Promise<void> {
  try {
    const rows = await ctx.db.select('assistant_pending', {
      columns: ['id', 'turn_id', 'kind', 'target', 'count', 'expires_at'],
      where: [['conversation_key', 'eq', ctx.who.conversation]], limit: 50,
    })
    ctx.state.earlierPending = rows.filter((r) => r.turn_id !== ctx.who.turn).map((r) => ({
      id: String(r.id), kind: r.kind === 'plan' ? 'plan' : 'delete', target: (r.target ?? {}) as Record<string, unknown>,
      count: Number(r.count) || 0, expires_at: String(r.expires_at),
    }))
  } catch { /* no table yet: nothing can be waiting */ }
}

/** Whatever this turn did, the earlier requests are used up. */
export async function dropEarlierPending(ctx: ExecCtx): Promise<void> {
  // Every earlier request of the conversation in one statement (row security keeps it to the
  // person's own), not only those read at the start: none outlives the very next message.
  if (ctx.db.removeWhere) {
    await ctx.db.removeWhere('assistant_pending', [['conversation_key', 'eq', ctx.who.conversation], ['turn_id', 'neq', ctx.who.turn]]).catch(() => 0)
    return
  }
  for (const p of ctx.state.earlierPending) await ctx.db.remove('assistant_pending', p.id).catch(() => false)
}
