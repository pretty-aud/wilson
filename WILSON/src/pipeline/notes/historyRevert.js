// =============================================================================
// historyRevert — how a History entry about a client, a project's commercial
// side or a notes page is taken back (the assistant's track, build 5). Pure:
// it plans; notesApi.runRevert carries the plan out as the person.
//
// As R.A.B.B.I.T.'s own revert (editHistoryRevert.js), taking a change back
// is a NEW ordinary change by the same person, recorded in history like any
// other: the database gets no revert function.
//
//   A changed field     its value before the change is written back
//   A row made          removed again (a client: moved to its Trash)
//   A row removed       made again, under its old id (the contract allows it)
//   A client trashed    restored, and a restore trashed again (admins)
//   A notes page        the change is taken out of the page as it is NOW,
//                       by the same merge two writers use: later writing
//                       stays, and where it touched the same lines both
//                       versions are kept, so nothing typed since is lost
//   R.A.B.B.I.T.'s kinds  through R.A.B.B.I.T.'s own revert, as the drawer
//                       does; on a project row, the client and the stage
//                       go straight to the row (the money rule's columns)
// =============================================================================

import { softDeleteTransition } from '../../tools/rabbit_v0.1.0/components/editHistoryFormat'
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

const unsupported = (reason) => ({ kind: 'unsupported', reason })

function inversePatch(diff) {
  const patch = {}
  for (const [k, cell] of Object.entries(diff || {})) {
    if (NEVER_SEND.has(k)) continue
    if (!cell || typeof cell !== 'object' || !('old' in cell)) continue
    patch[k] = cell.old
  }
  return patch
}

/**
 * The plan for one entry:
 *   { kind: 'notes', table, id, before, after }
 *   { kind: 'patch', table, id, patch }
 *   { kind: 'remove', table, id }
 *   { kind: 'recreate', table, row }
 *   { kind: 'client', fn: 'client_trash' | 'client_restore', id }
 *   { kind: 'project-sales', id, patch, rest }   rest: R.A.B.B.I.T.'s entry for the other fields, or null
 *   { kind: 'rabbit' }                           R.A.B.B.I.T.'s own revert, as the drawer
 *   { kind: 'noop' } | { kind: 'unsupported', reason }
 */
export function planPipelineRevert(entry) {
  const table = entry?.entity_type
  const id = entry?.entity_id
  if (!table || !id) return unsupported('malformed history entry')

  if (NOTES_KINDS.has(table)) {
    if (table === 'company_notes') return unsupported('the company page is taken back from its own screen')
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
    if (entry.action !== 'update' || softDeleteTransition(entry)) return { kind: 'rabbit' }
    const sales = {}
    const restDiff = {}
    for (const [k, cell] of Object.entries(entry.diff || {})) {
      if (SALES_FIELDS.has(k)) {
        if (cell && typeof cell === 'object' && 'old' in cell) sales[k] = cell.old
      } else {
        restDiff[k] = cell
      }
    }
    if (!Object.keys(sales).length) return { kind: 'rabbit' }
    const rest = Object.keys(inversePatch(restDiff)).length ? { ...entry, diff: restDiff } : null
    return { kind: 'project-sales', id, patch: sales, rest }
  }

  const caps = TABLES[table]
  if (!caps) return unsupported(`no revert for ${table} here`)

  if (entry.action === 'update') {
    const turn = softDeleteTransition(entry)
    if (turn === 'deleted') return table === 'clients' ? { kind: 'client', fn: 'client_restore', id } : unsupported('no restore path')
    if (turn === 'restored') return table === 'clients' ? { kind: 'client', fn: 'client_trash', id } : unsupported('no trash path')
    if (!caps.patch) return unsupported(`a ${table} row is not changed in place`)
    const patch = inversePatch(entry.diff)
    return Object.keys(patch).length ? { kind: 'patch', table, id, patch } : { kind: 'noop' }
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
