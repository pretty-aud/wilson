// ============================================================
// RABBIT — cross-tab navigation (milestone 2)
// ============================================================
//
// The shell (Rabbit.jsx) owns `activeView` and the views are mounted one at
// a time, so "open this shot in Scenes" from the bin inspector, or "show this
// file in Bins" from a shot's takes, has nowhere to go: the target view is not
// mounted when the request is made. This module carries the request across
// that gap: the shell switches tabs on the event, and the target view
// consumes the pending payload when it mounts (or at once, if it is already
// mounted). One pending request at a time; the newest wins.
//
// Two rules from the adversarial review: a payload carries the project it
// was made for and is dropped for any other (a request that was never
// consumed must not open another project's shot later), and a target may
// DECLINE a payload (its handler returns false — the file has not loaded yet),
// which leaves it pending for the next attempt instead of losing it.

import { useEffect } from 'react'

const EVENT = 'rabbit:navigate'
let pending = null

/** { view: 'scenes' | 'bins' | …, projectId, shotId?, sceneId?, fileId? } */
export function navigateTo(detail) {
  if (!detail || !detail.view) return
  pending = { ...detail }
  if (typeof window !== 'undefined') window.dispatchEvent(new CustomEvent(EVENT, { detail: pending }))
}

/**
 * A request the person turned down (post-overhaul S3c: "Keep editing" at the
 * leave guard) is dropped, not left pending for the next time its view mounts.
 */
export function dropPendingNavigate(detail) {
  if (pending && (pending === detail || (detail && pending.view === detail.view))) pending = null
}

export function subscribeNavigate(fn) {
  if (typeof window === 'undefined') return () => {}
  const h = (e) => fn(e.detail)
  window.addEventListener(EVENT, h)
  return () => window.removeEventListener(EVENT, h)
}

/**
 * For a view: try the pending request on mount and whenever `handler` or the
 * project changes, and again on every later request while mounted. The
 * handler returns false to decline (the payload stays pending); anything else
 * accepts it. A payload stamped with another project is discarded.
 */
export function useNavigateTarget(view, handler, projectId = null) {
  useEffect(() => {
    const attempt = () => {
      const p = pending
      if (!p || p.view !== view) return
      if (projectId && p.projectId && p.projectId !== projectId) { pending = null; return }
      const accepted = handler(p) !== false
      if (accepted && pending === p) pending = null
    }
    attempt()
    return subscribeNavigate((d) => { if (d?.view === view) attempt() })
  }, [view, handler, projectId])
}

// MO2: M.O.T.H.'s "Open in R.A.B.B.I.T." (wilson:open-rabbit-item, { projectId, kind, id }): the tab each kind of
// thing opens at, and what that tab is asked to open. A kind R.A.B.B.I.T. has no tab for opens nothing.
// 0150 (build 6): `team` is not a thing but a place: the Projects page's list of
// projects with no team opens a project at its Team tab this way.
const ITEM_VIEW = Object.freeze({
  project: 'summary', phase: 'timeline', task: 'tasks', asset: 'assets', scene: 'scenes', shot: 'scenes', level: 'levels', experience: 'experiences',
  team: 'team',
})
export function mothItemTarget(kind, id) {
  const view = Object.prototype.hasOwnProperty.call(ITEM_VIEW, kind) ? ITEM_VIEW[kind] : null
  if (!view) return null
  if (kind === 'scene') return { view, sceneId: id }
  if (kind === 'shot') return { view, shotId: id }
  if (kind === 'task' || kind === 'asset' || kind === 'level' || kind === 'experience') return { view, itemId: id }
  return { view }
}

/**
 * MO2: what R.A.B.B.I.T. does with a jump from M.O.T.H.: the project first, asking as the project bar asks when an
 * edit is unsaved (`confirm`), and only then the tab and the item (`navigate`). A refused switch changes nothing.
 * Returns whether it went.
 */
export async function openFromMoth({ projectId, target }, { currentId, confirm, switchProject, navigate }) {
  if (!projectId || !target?.view) return false
  if (currentId() !== projectId) {
    if (!(await confirm())) return false
    await switchProject(projectId)
  }
  navigate({ projectId, ...target })
  return true
}
