// =============================================================================
// chatLinks — where a link in an assistant reply goes, and what the chat box
// is told about the screen.
//
// A reply names a place with the pet's link form, [[nav:<where>|<label>]]:
//   [[nav:pipeline|Pipeline]]          the Dashboard's Pipeline tab
//   [[nav:client:<uuid>|Acme]]         the Pipeline, with that client's panel
//   [[nav:project:<uuid>|Billboard]]   the project, in R.A.B.B.I.T.
// The Pipeline opens through its own openPipeline (src/pipeline/), which the
// pane reads when it mounts or hears the event; a project opens through
// wilson:open-rabbit-item, as M.O.T.H.'s links do.
//
// The Pipeline's side panels tell the chat box which client or project is
// open with wilson:open-item, { kind: 'clients' | 'projects', id } or null on
// close, so "this client" in a question means the one on screen.
// =============================================================================

import { OPEN_RABBIT_ITEM } from '../tools/rabbit_v0.1.0/state/linkedThings'
import { openPipeline } from '../pipeline/openPipeline'

export const OPEN_ITEM = 'wilson:open-item'

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

/**
 * Follow one of the assistant's links. Answers true when it was one of them.
 * The app goes to the Dashboard on the Pipeline's event, and to R.A.B.B.I.T.
 * on the item's.
 */
export function followAssistantLink(parts, { target = typeof window !== 'undefined' ? window : null, open = openPipeline } = {}) {
  const [where, id] = parts || []
  if (where === 'pipeline') {
    open({}, target)
    return true
  }
  if (where === 'client' && UUID.test(id || '')) {
    open({ clientId: id.toLowerCase() }, target)
    return true
  }
  if (where === 'project' && UUID.test(id || '')) {
    const projectId = id.toLowerCase()
    target?.dispatchEvent(new CustomEvent(OPEN_RABBIT_ITEM, { detail: { projectId, kind: 'project', id: projectId } }))
    return true
  }
  return false
}

/** What a wilson:open-item event says is open, or null. */
export function openItemFromEvent(e) {
  const d = e?.detail
  if (!d || (d.kind !== 'clients' && d.kind !== 'projects') || !UUID.test(d.id || '')) return null
  return { kind: d.kind, id: d.id.toLowerCase() }
}
