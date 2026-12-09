// =============================================================================
// The Dashboard's Pipeline tab: its entry in the tab bar, the event that opens
// it, and its pane, loaded the first time it is shown.
//
// The Dashboard page calls usePipelineTab once and draws PipelinePart in its
// own pane. Nothing here reads R.A.B.B.I.T.'s provider: the page must not be
// drawn again at every change of it.
//
//   * The entry joins the tab bar, after My tasks, only once the database said
//     this person may open the Pipeline (usePipelineAccess): late, never a flash.
//   * wilson:open-pipeline (openPipeline.js) switches to it when allowed; a
//     request made before the page was on screen waits and is honoured then,
//     or dropped when the answer is no, or when the shell stayed elsewhere.
//   * Shown only while the Dashboard page itself is on screen (`pageActive`):
//     off it, the pane holds no live topic and says no item is on screen.
//   * Access lost while the tab is open (a role changed): back to My tasks.
//   * The pane mounts the first time it is shown and stays mounted; its code
//     and its reads never load for anyone who cannot see it.
// =============================================================================

import { useEffect, useMemo, useState } from 'react'
import { LazyPart } from '../components/LazyPageBoundary'
import { usePipelineAccess } from './usePipelineAccess'
import { OPEN_PIPELINE, peekPendingPipeline, takePendingPipeline } from './openPipeline'

export const PIPELINE_TAB = Object.freeze({ id: 'pipeline', label: 'Pipeline' })

const loadPipeline = () => import('./PipelinePane')

/** The tab bar's entries with the Pipeline's after My tasks. */
export function withPipelineTab(tabs) {
  const list = Array.isArray(tabs) ? tabs.filter(t => t.id !== PIPELINE_TAB.id) : []
  const at = list.findIndex(t => t.id === 'tasks')
  return [...list.slice(0, at + 1), PIPELINE_TAB, ...list.slice(at + 1)]
}

/**
 * @param {object} p
 * @param {string} p.tab        the Dashboard's tab now
 * @param {Function} p.setTab   the Dashboard's setter
 * @param {Array} p.tabs        the Dashboard's own entries
 * @param {boolean} [p.pageActive]  the Dashboard page is the one on screen
 * @returns {{ items: Array, shown: boolean, opened: boolean }}
 */
export function usePipelineTab({ tab, setTab, tabs, pageActive = true }) {
  const { allowed, denied } = usePipelineAccess()
  const items = useMemo(() => (allowed ? withPipelineTab(tabs) : tabs), [allowed, tabs])

  // Asked for by the event, or before this page was on screen.
  const [asked, setAsked] = useState(() => peekPendingPipeline() !== null)
  useEffect(() => {
    const onAsk = () => setAsked(true)
    window.addEventListener(OPEN_PIPELINE, onAsk)
    return () => window.removeEventListener(OPEN_PIPELINE, onAsk)
  }, [])
  useEffect(() => {
    if (!asked || !pageActive) return
    // The shell dropped it (it stayed on another page), or the pane took it.
    if (peekPendingPipeline() === null && tab !== PIPELINE_TAB.id) { setAsked(false); return }
    if (allowed) {
      setTab(PIPELINE_TAB.id)
      setAsked(false)
    } else if (denied) {
      takePendingPipeline()
      setAsked(false)
    }
  }, [asked, allowed, denied, setTab, pageActive, tab])

  // Only ever switched to while allowed: a no now means access was lost.
  useEffect(() => {
    if (tab === PIPELINE_TAB.id && !allowed) setTab('tasks')
  }, [tab, allowed, setTab])

  // Mounted the first time it is shown, kept from then on (set while drawing,
  // as the Notes tab is, so the first draw with the tab shown holds it).
  const shown = pageActive && tab === PIPELINE_TAB.id && allowed
  const [opened, setOpened] = useState(false)
  if (shown && !opened) setOpened(true)
  return { items, shown, opened: opened && allowed }
}

/** The pane's body, loaded on its first draw. */
export function PipelinePart({ shown }) {
  return (
    <LazyPart load={loadPipeline} title="Pipeline" waiting="Opening Pipeline…">
      {({ default: PipelinePane }) => <PipelinePane shown={shown} />}
    </LazyPart>
  )
}
