// =============================================================================
// wilson:open-pipeline — open the Dashboard's Pipeline tab from anywhere: a
// link in an assistant's reply, a project's "Open client", a Notes button.
//
//   openPipeline({ view, clientId, projectId })
//     view       'clients' (or a view another part adds); the pane's own when absent
//     clientId   open this client's side panel (`client` is read too)
//     projectId  open this project's side panel (`project` is read too)
//
// The event may also be dispatched directly (a link in the chat box): the
// shell (App.jsx) hands its detail to notePipelineRequest, so the request
// waits all the same.
//
// The shell goes to the Dashboard (App.jsx); the Dashboard may not be on
// screen yet, so the request also waits here until the Pipeline takes it
// (the Notes tab's pattern, state/linkedThings.js).
// =============================================================================

export const OPEN_PIPELINE = 'wilson:open-pipeline'

let pending = null

const idOf = (...values) => values.find(v => typeof v === 'string' && v) || null

function clean(detail) {
  const d = detail && typeof detail === 'object' ? detail : {}
  return {
    view: typeof d.view === 'string' ? d.view : null,
    clientId: idOf(d.clientId, d.client),
    projectId: idOf(d.projectId, d.project),
  }
}

/** A request the event carried, kept until the Pipeline takes it (the shell calls this for every one). */
export function notePipelineRequest(detail) {
  pending = clean(detail)
}

/** Ask for the Pipeline tab (and a panel in it). */
export function openPipeline(detail, target = typeof window !== 'undefined' ? window : null) {
  pending = clean(detail)
  target?.dispatchEvent(new CustomEvent(OPEN_PIPELINE, { detail: pending }))
}

/** Whether the Pipeline was asked for, without taking the request: the Dashboard opens on it then. */
export function peekPendingPipeline() {
  return pending
}

/** The request, once: the pane takes it when it mounts or hears the event. */
export function takePendingPipeline() {
  const p = pending
  pending = null
  return p
}
