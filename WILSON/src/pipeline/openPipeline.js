// =============================================================================
// wilson:open-pipeline — open the Dashboard's Pipeline tab from anywhere: a
// link in an assistant's reply, a project's "Open client", a Notes button.
//
//   openPipeline({ view, clientId, projectId })
//     view       'clients' (or a view another part adds); the pane's own when absent
//     clientId   open this client's side panel
//     projectId  open this project's side panel
//
// The shell goes to the Dashboard (App.jsx); the Dashboard may not be on
// screen yet, so the request also waits here until the Pipeline takes it
// (the Notes tab's pattern, state/linkedThings.js).
// =============================================================================

export const OPEN_PIPELINE = 'wilson:open-pipeline'

let pending = null

function clean(detail) {
  const d = detail && typeof detail === 'object' ? detail : {}
  return {
    view: typeof d.view === 'string' ? d.view : null,
    clientId: typeof d.clientId === 'string' && d.clientId ? d.clientId : null,
    projectId: typeof d.projectId === 'string' && d.projectId ? d.projectId : null,
  }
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
