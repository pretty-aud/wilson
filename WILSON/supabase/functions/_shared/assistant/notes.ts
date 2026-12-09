// =============================================================================
// _shared/assistant/notes.ts: the shared notes and AI memory of a project or a
// client, the company notes, and the asker's own notes page.
//
// Every write goes through build 1's database functions (CONTRACT_DATA 6):
// an append that never loses another writer's text, and a rewrite that saves
// only if the page has not changed since it was read. Both run as the person,
// so each page's own rule decides who may.
//
// The person's own notes page: this file is the ONLY code that names its
// table, and its tool has no "whose" input: the database answers the caller's
// own page and nobody else's (a source test pins both).
// =============================================================================

import { refuse, refuseDb, recordChange, verdictFor, inScope, rulesCtx, mayCountChange, marksArrive, noteRead, type ExecCtx, type ToolResult } from './state.ts'
import { hearsProjectNotes } from './rules.ts'
import { isUuid, personalPlace, privateEnough } from './who.ts'
import type { Row } from './door.ts'

const NOTE_MAX = 100_000

/** The line every assistant note begins with: when, and for whom (contract: who did it). */
export function noteStamp(ctx: ExecCtx): string {
  const when = ctx.now().toISOString().slice(0, 16).replace('T', ' ')
  return `[${when} UTC, WILSON for ${ctx.who.name}${ctx.who.surface === 'slack' ? ' (Slack)' : ''}]`
}

type Page = { page: 'project' | 'client' | 'company'; id: string; kind: 'shared' | 'memory' }

function readKey(p: Page): string { return `${p.page}:${p.id}:${p.kind}` }

/** Revisions read this turn: a rewrite saves only over the revision the assistant actually read. */
const readRevisions = new WeakMap<object, Map<string, number>>()
function revisionsOf(ctx: ExecCtx): Map<string, number> {
  let m = readRevisions.get(ctx.state)
  if (!m) { m = new Map(); readRevisions.set(ctx.state, m) }
  return m
}

// ── shared_notes ───────────────────────────────────────────────────────────

export async function sharedNotes(ctx: ExecCtx, input: Record<string, unknown>): Promise<ToolResult> {
  const page = input.page === 'client' || input.page === 'company' ? input.page : 'project'
  const kind = input.which === 'memory' ? 'memory' : 'shared'
  const action = input.action === 'append' || input.action === 'rewrite' ? input.action : 'read'
  if (!privateEnough(ctx.who.place)) return refuse(ctx, 'not_here')
  if (!ctx.switches.allow_notes) return refuse(ctx, 'switched_off')
  if (page === 'company' && kind !== 'shared') return refuse(ctx, 'bad_value', { detail: 'The company notes have no AI memory.' })
  let id: string
  if (page === 'company') {
    id = ctx.who.workspaceId
  } else {
    if (!isUuid(input.id)) return refuse(ctx, 'not_found', { kind: `${page}s` })
    id = input.id
  }
  if (page === 'project') {
    const verdict = await verdictFor(ctx, id)
    if (!verdict) return refuse(ctx, 'not_found', { kind: 'projects', id })
    if (!(await inScope(ctx, id))) return refuse(ctx, 'out_of_scope', { kind: 'projects', id })
    if (!hearsProjectNotes(rulesCtx(ctx, verdict))) return refuse(ctx, 'not_allowed', { kind: 'projects', id, who: 'money' })
  }
  if (page === 'client' && !ctx.switches.allow_client_records) return refuse(ctx, 'switched_off')
  const p: Page = { page, id, kind }
  const table = page === 'project' ? 'project_notes' : page === 'client' ? 'client_notes' : 'company_notes'
  if (action === 'read') {
    let rows: Row[]
    try {
      const where: [string, 'eq', unknown][] = page === 'company'
        ? [['workspace_id', 'eq', id]]
        : [[page === 'project' ? 'project_id' : 'client_id', 'eq', id], ['kind', 'eq', kind]]
      rows = await ctx.db.select(table, { columns: ['body', 'revision'], where, limit: 1 })
    } catch (err) {
      return refuseDb(ctx, err, { kind: table, id })
    }
    const body = typeof rows[0]?.body === 'string' ? rows[0].body as string : ''
    const revision = Number(rows[0]?.revision ?? 0)
    revisionsOf(ctx).set(readKey(p), revision)
    noteRead(ctx, ['notes'], [id])
    return { page, id, which: kind, body, revision }
  }
  const text = typeof input.text === 'string' ? input.text.trim() : ''
  if (!text) return refuse(ctx, 'bad_value', { detail: 'Give the text.' })
  const stop = await mayWriteNote(ctx)
  if (stop) return stop
  try {
    if (action === 'append' && kind === 'memory') {
      // The AI memory page is kept NEWEST FIRST by its writer (the controller's ruling): the new dated
      // entry goes on top through the save-if-unchanged function, never at the end. If someone wrote
      // in between, read again and try once more; then give up in words.
      let saved = false
      for (let attempt = 0; attempt < 2 && !saved; attempt++) {
        const where: [string, 'eq', unknown][] = [[page === 'project' ? 'project_id' : 'client_id', 'eq', id], ['kind', 'eq', 'memory']]
        const cur = await ctx.db.select(table, { columns: ['body', 'revision'], where, limit: 1 })
        const body = typeof cur[0]?.body === 'string' ? cur[0].body as string : ''
        const next = body ? `${noteStamp(ctx)} ${text}\n\n${body}` : `${noteStamp(ctx)} ${text}`
        if (next.length > NOTE_MAX) return refuse(ctx, 'bad_value', { detail: 'The AI memory page holds at most 100,000 characters.' })
        const r = await ctx.db.rpc('note_save', { p_page: page, p_id: id, p_kind: 'memory', p_base_revision: Number(cur[0]?.revision ?? 0), p_body: next }) as Row | Row[]
        const row = Array.isArray(r) ? r[0] : r
        saved = !!row && row.saved === true
      }
      if (!saved) return refuse(ctx, 'changed_meanwhile', { detail: 'The AI memory changed twice while saving; nothing was added.' })
    } else if (action === 'append') {
      await ctx.db.rpc('note_append', { p_page: page, p_id: id, p_kind: kind, p_text: `${noteStamp(ctx)} ${text}` })
    } else {
      const base = revisionsOf(ctx).get(readKey(p))
      if (base === undefined) return refuse(ctx, 'changed_meanwhile', { detail: 'Read the page first in this reply, then rewrite it.' })
      if (text.length > NOTE_MAX) return refuse(ctx, 'bad_value', { detail: 'A notes page holds at most 100,000 characters.' })
      const saved = await ctx.db.rpc('note_save', { p_page: page, p_id: id, p_kind: kind, p_base_revision: base, p_body: text }) as Row | Row[]
      const row = Array.isArray(saved) ? saved[0] : saved
      if (!row || row.saved !== true) return refuse(ctx, 'changed_meanwhile')
      revisionsOf(ctx).set(readKey(p), Number(row.revision ?? base + 1))
    }
  } catch (err) {
    return refuseDb(ctx, err, { kind: table, id })
  }
  ctx.state.changeCount++
  recordChange(ctx, { kind: table as 'project_notes', id, project: page === 'project' ? id : null, action: action === 'append' ? 'noted' : 'rewrote', undoable: true })
  return { saved: { page, id, which: kind, action } }
}

async function mayWriteNote(ctx: ExecCtx): Promise<ToolResult | null> {
  const count = mayCountChange(ctx)
  if (count !== 'ok') return refuse(ctx, count === 'plan_first' ? 'plan_first' : 'not_allowed')
  if (!(await marksArrive(ctx))) return refuse(ctx, 'not_ready', { detail: 'WILSON could not mark this change as the assistant\'s, so it changed nothing.' })
  return null
}

// ── my_notes: the asker's own page, and nobody else's ─────────────────────

export async function myNotes(ctx: ExecCtx, input: Record<string, unknown>): Promise<ToolResult> {
  if (!personalPlace(ctx.who.place)) return refuse(ctx, 'not_here')
  if (!isUuid(input.project)) return refuse(ctx, 'not_found', { kind: 'projects' })
  const project = input.project
  const verdict = await verdictFor(ctx, project)
  if (!verdict) return refuse(ctx, 'not_found', { kind: 'projects', id: project })
  const action = input.action === 'append' || input.action === 'rewrite' ? input.action : 'read'
  const key = `mine:${project}`
  if (action === 'read') {
    let rows: Row[]
    try {
      // No user filter is needed or allowed: the database answers only the caller's own row.
      rows = await ctx.db.select('project_personal_notes', { columns: ['body', 'revision'], where: [['project_id', 'eq', project]], limit: 1 })
    } catch (err) {
      return refuseDb(ctx, err, { kind: 'my_notes', id: project })
    }
    const body = typeof rows[0]?.body === 'string' ? rows[0].body as string : ''
    const revision = Number(rows[0]?.revision ?? 0)
    revisionsOf(ctx).set(key, revision)
    return { project, body, revision }
  }
  const text = typeof input.text === 'string' ? input.text.trim() : ''
  if (!text) return refuse(ctx, 'bad_value', { detail: 'Give the text.' })
  const count = mayCountChange(ctx)
  if (count !== 'ok') return refuse(ctx, count === 'plan_first' ? 'plan_first' : 'not_allowed')
  try {
    if (action === 'append') {
      await ctx.db.rpc('personal_note_append', { p_project: project, p_text: `${noteStamp(ctx)} ${text}` })
    } else {
      const base = revisionsOf(ctx).get(key)
      if (base === undefined) return refuse(ctx, 'changed_meanwhile', { detail: 'Read the page first in this reply, then rewrite it.' })
      if (text.length > NOTE_MAX) return refuse(ctx, 'bad_value', { detail: 'A notes page holds at most 100,000 characters.' })
      const saved = await ctx.db.rpc('personal_note_save', { p_project: project, p_base_revision: base, p_body: text }) as Row | Row[]
      const row = Array.isArray(saved) ? saved[0] : saved
      if (!row || row.saved !== true) return refuse(ctx, 'changed_meanwhile')
      revisionsOf(ctx).set(key, Number(row.revision ?? base + 1))
    }
  } catch (err) {
    return refuseDb(ctx, err, { kind: 'my_notes', id: project })
  }
  ctx.state.changeCount++
  // Not undoable: the page keeps its own twenty versions (CONTRACT_CHECK_1 row 3).
  recordChange(ctx, { kind: 'my_notes', id: project, project, action: action === 'append' ? 'noted' : 'rewrote', undoable: false })
  return { saved: { project, action }, note: 'Your notes page keeps its last twenty versions in the app.' }
}

// ── reminders: the asker's own ─────────────────────────────────────────────

export async function reminders(ctx: ExecCtx, input: Record<string, unknown>): Promise<ToolResult> {
  // A person's reminders are theirs alone: only in the app and a direct message.
  if (!personalPlace(ctx.who.place)) return refuse(ctx, 'not_here')
  const action = ['set', 'cancel', 'done'].includes(String(input.action)) ? String(input.action) : 'list'
  if (action !== 'list') {
    const count = mayCountChange(ctx)
    if (count !== 'ok') return refuse(ctx, count === 'plan_first' ? 'plan_first' : 'not_allowed')
    if (action === 'cancel' && ctx.who.hasFiles) return refuse(ctx, 'needs_yes', { detail: 'A reminder is cancelled on a message with no files attached.' })
  }
  try {
    if (action === 'list') {
      const rows = await ctx.db.select('reminders', {
        columns: ['id', 'body', 'due_at', 'project_id', 'client_id'],
        where: [['done_at', 'is', null]], order: [['due_at', 'asc']], limit: 50,
      })
      return { reminders: rows }
    }
    if (action === 'set') {
      const body = typeof input.text === 'string' ? input.text.trim() : ''
      if (!body || body.length > 500) return refuse(ctx, 'bad_value', { detail: 'A reminder is 1 to 500 characters of text.' })
      // The time carries its offset: a bare time would be read in the server's zone, not the person's.
      const raw = typeof input.when === 'string' ? input.when.trim() : ''
      const when = /(Z|[+-]\d{2}:?\d{2})$/i.test(raw) ? Date.parse(raw) : NaN
      if (Number.isNaN(when)) return refuse(ctx, 'bad_value', { detail: `Give the time with its offset from UTC, like 2026-12-10T09:00:00+01:00${ctx.who.timeZone ? ` (the person's zone is ${ctx.who.timeZone})` : ''}.` })
      const row: Row = { body, due_at: new Date(when).toISOString() }
      if (isUuid(input.project)) {
        const v = await verdictFor(ctx, input.project)
        if (!v) return refuse(ctx, 'not_found', { kind: 'projects', id: input.project })
        row.project_id = input.project
      } else if (isUuid(input.client)) {
        row.client_id = input.client
      }
      const made = await ctx.db.insert('reminders', row, ['id'])
      ctx.state.changeCount++
      recordChange(ctx, { kind: 'reminders', id: String(made.id), project: (row.project_id as string) ?? null, action: 'created', label: body.slice(0, 80), undoable: false })
      return { set: { id: made.id, when: row.due_at }, note: 'It arrives in your direct messages when it is due. To take it back, cancel it.' }
    }
    if (!isUuid(input.id)) return refuse(ctx, 'not_found', { kind: 'reminders' })
    if (action === 'cancel') {
      if (!(await ctx.db.remove('reminders', input.id))) return refuse(ctx, 'not_found', { kind: 'reminders', id: input.id })
      ctx.state.changeCount++
      recordChange(ctx, { kind: 'reminders', id: input.id, project: null, action: 'removed', undoable: false })
      return { cancelled: input.id }
    }
    const done = await ctx.db.update('reminders', input.id, { done_at: ctx.now().toISOString() }, ['id'])
    if (!done) return refuse(ctx, 'not_found', { kind: 'reminders', id: input.id })
    ctx.state.changeCount++
    recordChange(ctx, { kind: 'reminders', id: input.id, project: null, action: 'updated', fields: ['done_at'], undoable: false })
    return { done: input.id }
  } catch (err) {
    return refuseDb(ctx, err, { kind: 'reminders' })
  }
}
