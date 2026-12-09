// =============================================================================
// historyRevert — how a History entry about a client, a project's commercial
// side or a notes page is taken back (the assistant's track, build 5). Pure:
// it plans; notesApi.runRevert carries the plan out as the person.
//
// As R.A.B.B.I.T.'s own revert (editHistoryRevert.js), taking a change back
// is a NEW ordinary change by the same person, recorded in history like any
// other: the database gets no revert function.
//
//   A changed field     its value before the change is written back, only
//                       while the field still holds what the change wrote
//                       (`expect`): a later change, money included, is never
//                       overwritten by an older one's undo
//   A row made          removed again (a client: moved to its Trash)
//   A row removed       made again, under its old id (the contract allows it)
//   A client trashed    restored, and a restore trashed again (admins)
//   A notes page        the change is taken out of the page as it is NOW,
//                       where nothing touched its lines since (merge3,
//                       strict); otherwise it is refused, never doubled
//   The AI memory       not taken back here: the tab is read only
//   R.A.B.B.I.T.'s kinds  through R.A.B.B.I.T.'s own revert, as the drawer
//                       does; on a project row, the client and the stage
//                       go straight to the row (the money rule's columns),
//                       and the other fields are read back first (`check`):
//                       each must still hold what the change wrote. A
//                       client's name alone is put back only while the
//                       project has no client; the budget's total follows
//                       its lines and is not put back.
// =============================================================================

import { softDeleteTransition } from '../../tools/rabbit_v0.1.0/components/editHistoryFormat'
import { EXCLUDED_FIELDS } from '../../tools/rabbit_v0.1.0/components/editHistoryRevert'
import { NOTES_KINDS } from './historyKinds'

// Never sent on a write (the contract): the database fills them.
const NEVER_SEND = new Set([
  'id', 'workspace_id', 'created_at', 'created_by', 'updated_at', 'updated_by',
  'revision', 'deleted_at', 'deleted_by',
])

// What each commercial kind allows a revert to do.
const TABLES = {
  project_deals: { patch: true, remove: false, recreate: false },
  project_payments: { patch: true, remove: true, recreate: true },
  project_links: { patch: true, remove: true, recreate: true },
  client_links: { patch: true, remove: true, recreate: true },
  slack_channel_links: { patch: false, remove: true, recreate: true },
  clients: { patch: true, remove: false, recreate: false },
}

// A project row's columns that the money rule guards (the contract: only
// the project's money audience changes them).
const SALES_FIELDS = new Set(['client_id', 'client_name', 'sales_stage'])

// A project's columns R.A.B.B.I.T.'s revert never writes back (its own rule),
// and the budget's total, which follows the budget's lines.
const PROJECT_LEFT = new Set([...EXCLUDED_FIELDS, 'budget_total'])

const NAME_REFUSAL = 'That name could not be put back: it was changed again since, the project now has a client (its name follows the client), or you may not change it.'

const unsupported = (reason) => ({ kind: 'unsupported', reason })

// What R.A.B.B.I.T.'s revert of these fields must find first: each still
// holding what the change wrote. null when it puts nothing back.
function checkOf(id, diff) {
  const expect = {}
  for (const [k, cell] of Object.entries(diff)) {
    if (PROJECT_LEFT.has(k) || NEVER_SEND.has(k)) continue
    if (!cell || typeof cell !== 'object' || !('old' in cell)) continue
    expect[k] = 'new' in cell ? cell.new : null
  }
  return Object.keys(expect).length ? { id, expect } : null
}

// Each changed field back to its old value, and what it must still hold.
function inverse(diff) {
  const patch = {}
  const expect = {}
  for (const [k, cell] of Object.entries(diff || {})) {
    if (NEVER_SEND.has(k)) continue
    if (!cell || typeof cell !== 'object' || !('old' in cell)) continue
    patch[k] = cell.old
    expect[k] = 'new' in cell ? cell.new : null
  }
  return { patch, expect }
}

/**
 * The plan for one entry. `pageKind`: a notes page's kind when the caller
 * knows it ('shared' or 'memory').
 *   { kind: 'notes', table, id, before, after }
 *   { kind: 'patch', table, id, patch, expect }
 *   { kind: 'remove', table, id }
 *   { kind: 'recreate', table, row }
 *   { kind: 'client', fn: 'client_trash' | 'client_restore', id }
 *   { kind: 'project-sales', id, patch, expect, rest, restCheck, refusal }
 *        rest: R.A.B.B.I.T.'s entry for the other fields, or null; restCheck: what they must hold first
 *   { kind: 'rabbit', entry, check }                     R.A.B.B.I.T.'s own revert of `entry`, as the drawer;
 *        check { id, expect }: a project's fields read back first, or null
 *   { kind: 'noop' } | { kind: 'unsupported', reason }
 */
export function planPipelineRevert(entry, { pageKind = null } = {}) {
  const table = entry?.entity_type
  const id = entry?.entity_id
  if (!table || !id) return unsupported('malformed history entry')

  if (NOTES_KINDS.has(table)) {
    if (table === 'company_notes') return unsupported('the company page is taken back from its own screen')
    if ((pageKind ?? entry.diff?.new?.kind ?? entry.diff?.old?.kind) === 'memory') {
      return unsupported('the AI memory is read here, not changed')
    }
    if (entry.action === 'update') {
      const body = entry.diff?.body
      if (!body || typeof body !== 'object') return { kind: 'noop' }
      return { kind: 'notes', table, id, before: body.old ?? '', after: body.new ?? '' }
    }
    if (entry.action === 'create') {
      return { kind: 'notes', table, id, before: '', after: entry.diff?.new?.body ?? '' }
    }
    return unsupported('a notes page is not removed by hand')
  }

  if (table === 'projects') {
    if (entry.action !== 'update' || softDeleteTransition(entry)) return { kind: 'rabbit', entry, check: null }
    const diff = entry.diff || {}
    const salesDiff = {}
    const restDiff = {}
    for (const [k, cell] of Object.entries(diff)) {
      if (k === 'budget_total') continue
      if (SALES_FIELDS.has(k)) salesDiff[k] = cell
      else restDiff[k] = cell
    }
    const sales = inverse(salesDiff)
    // The client's name alone: a project with no client keeps a name of its
    // own, put back while it still has no client; a linked project's name
    // follows its client, and the write finds no row.
    const nameOnly = 'client_name' in sales.patch && !('client_id' in diff)
    if (nameOnly) sales.expect.client_id = null
    // With the client changed too, the name may have followed a rename of
    // that client since: the client's id says whether the change still holds.
    else delete sales.expect.client_name
    const restCheck = checkOf(id, restDiff)
    const rest = restCheck ? { ...entry, diff: restDiff } : null
    // The database carried the client's new name to its project (a change by
    // the system): it follows its client, and is never put back from here.
    if (nameOnly && entry.via === 'system') {
      return rest ? { kind: 'rabbit', entry: rest, check: restCheck } : unsupported('the client\'s name follows its client')
    }
    if (Object.keys(sales.patch).length) {
      return { kind: 'project-sales', id, patch: sales.patch, expect: sales.expect, rest, restCheck, refusal: nameOnly ? NAME_REFUSAL : null }
    }
    if (rest) return { kind: 'rabbit', entry: rest, check: restCheck }
    if ('budget_total' in diff) return unsupported('the budget total follows the budget\'s lines')
    return { kind: 'rabbit', entry, check: null }
  }

  const caps = TABLES[table]
  if (!caps) return unsupported(`no revert for ${table} here`)

  if (entry.action === 'update') {
    const turn = softDeleteTransition(entry)
    if (turn === 'deleted') return table === 'clients' ? { kind: 'client', fn: 'client_restore', id } : unsupported('no restore path')
    if (turn === 'restored') return table === 'clients' ? { kind: 'client', fn: 'client_trash', id } : unsupported('no trash path')
    if (!caps.patch) return unsupported(`a ${table} row is not changed in place`)
    const { patch, expect } = inverse(entry.diff)
    return Object.keys(patch).length ? { kind: 'patch', table, id, patch, expect } : { kind: 'noop' }
  }
  if (entry.action === 'create') {
    if (table === 'clients') return { kind: 'client', fn: 'client_trash', id }
    return caps.remove ? { kind: 'remove', table, id } : unsupported(`a ${table} row is not removed by hand`)
  }
  if (entry.action === 'delete') {
    if (!caps.recreate) return unsupported(`a ${table} row is not made again by hand`)
    const snap = entry.diff?.old
    if (!snap || typeof snap !== 'object' || !snap.id) return unsupported('the removed row was not kept')
    const row = { id: snap.id }
    for (const [k, v] of Object.entries(snap)) if (!NEVER_SEND.has(k)) row[k] = v
    return { kind: 'recreate', table, row }
  }
  return unsupported(`unknown action ${entry.action}`)
}

/** The Revert button's words for a plan. */
export function pipelineRevertLabel(plan) {
  switch (plan?.kind) {
    case 'notes': return 'Take this change out of the page'
    case 'patch':
    case 'project-sales': return 'Revert these field changes'
    case 'remove': return 'Remove (undo this add)'
    case 'recreate': return 'Add it back (undo this removal)'
    case 'client': return plan.fn === 'client_restore' ? 'Restore (undo this delete)' : 'Move to the Trash (undo this)'
    default: return 'Revert'
  }
}
