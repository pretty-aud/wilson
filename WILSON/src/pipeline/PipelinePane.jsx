// =============================================================================
// The Pipeline pane: what the Dashboard's Pipeline tab shows (loaded the first
// time it is shown, PipelineTab.jsx). Its own tab bar switches its views; a
// client's or a project's name anywhere in it opens that one's side panel.
//
// The views: Clients (the clients table). The Overview mounts here as the
// first view, and the notes tabs inside the two side panels.
//
// Reads only while shown: the pane follows the company's pipeline topic while
// it is on screen, and each view reads again when it comes back.
//
// The item on screen: when a client's or a project's panel opens, the pane
// sends wilson:open-item with { kind: 'clients' | 'projects', id }, and null
// when it closes or the tab is hidden, so "this client" in the chat box means
// the one on screen.
// =============================================================================

import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Tabs } from '../ui'
import { usePermissions } from '../permissions/usePermissions'
import { usePipelineData } from './data/PipelineDataContext'
import { PipelinePanelsContext, PipelineLiveContext } from './PipelinePanels'
import { OPEN_PIPELINE, takePendingPipeline } from './openPipeline'
import PipelineOverview from './overview/PipelineOverview'
import ClientsView from './clients/ClientsView'
import { ClientPanel } from './panels/ClientPanel'
import { ProjectPanel } from './panels/ProjectPanel'
import { CompanyNotesButton, CompanyNotesPanel } from './notes/NotesPanel'
import './pipeline.css'

// Every table on the pipeline topic (fn_sales_thin_broadcast, 0141 to 0146).
const LIVE_TABLES = [
  'clients', 'client_links', 'workspace_table_views', 'project_deals', 'project_payments', 'project_links',
  'project_notes', 'client_notes', 'company_notes', 'project_next_steps', 'slack_channel_links',
]

const VIEWS = [
  { id: 'overview', label: 'Overview' },
  { id: 'clients', label: 'Clients' },
]

const PANE_ID = 'pipeline-view'
export const OPEN_ITEM = 'wilson:open-item'

export default function PipelinePane({ shown = true }) {
  const data = usePipelineData()
  const perms = usePermissions()
  const [view, setView] = useState(VIEWS[0].id)
  const [panel, setPanel] = useState(null)

  // What opened the first panel (a name in the table, a link): focus goes
  // back there when the panel closes, by its Close button or by Escape. A
  // panel opened from inside another keeps the first one's opener.
  const openerRef = useRef(null)
  const rememberOpener = () => {
    const el = typeof document !== 'undefined' ? document.activeElement : null
    if (el && el !== document.body && !el.closest?.('.ui-drawer')) openerRef.current = el
  }
  const openClient = useCallback((id, opts = {}) => {
    if (!id) return
    rememberOpener()
    setPanel({ kind: 'client', id, focusName: !!opts.focusName })
  }, [])
  const openProject = useCallback((id) => {
    if (!id) return
    rememberOpener()
    setPanel({ kind: 'project', id })
  }, [])
  // A client made from the empty table was opened by a button that has gone
  // since: focus goes to its name in the table instead.
  const panelRef = useRef(null)
  panelRef.current = panel
  const closePanel = useCallback(() => {
    const el = openerRef.current
    const open = panelRef.current
    openerRef.current = null
    setPanel(null)
    const fallback = open?.kind === 'client' ? document.querySelector(`.pipe-client-name[data-client-id="${open.id}"]`) : null
    ;(el?.isConnected ? el : fallback)?.focus({ preventScroll: true })
  }, [])
  // A hidden pane's panel does not close on an Escape meant for another page.
  const onClose = shown ? closePanel : undefined
  const panels = useMemo(() => ({ openClient, openProject, closePanel }), [openClient, openProject, closePanel])

  // A request from elsewhere (openPipeline): its view, then its panel; taken
  // only while the pane is on screen, so a hidden one never opens a panel.
  useEffect(() => {
    if (!shown) return undefined
    const take = () => {
      const req = takePendingPipeline()
      if (!req) return
      if (req.view && VIEWS.some(v => v.id === req.view)) setView(req.view)
      if (req.projectId) openProject(req.projectId)
      else if (req.clientId) openClient(req.clientId)
    }
    take()
    window.addEventListener(OPEN_PIPELINE, take)
    return () => window.removeEventListener(OPEN_PIPELINE, take)
  }, [shown, openClient, openProject])

  // The company's pipeline topic, while shown: ids only; each table's number
  // moves and its readers read again.
  const [live, setLive] = useState({})
  const workspaceId = perms.workspaceId
  useEffect(() => {
    if (!shown || !workspaceId) return undefined
    return data.subscribePipeline(workspaceId, (event) => {
      setLive(l => ({ ...l, [event.table]: (l[event.table] || 0) + 1 }))
    })
  }, [data, shown, workspaceId])
  // Back on screen after the topic was closed: whatever it missed is read
  // again, by the table and by an open panel alike.
  const wasShown = useRef(shown)
  useEffect(() => {
    // Only an open panel needs it: the views read again by themselves when
    // shown, and moving their numbers too would read them twice.
    if (shown && !wasShown.current && panel) setLive(l => Object.fromEntries([...new Set([...LIVE_TABLES, ...Object.keys(l)])].map(t => [t, (l[t] || 0) + 1])))
    wasShown.current = shown
  }, [shown, panel])

  // The item on screen, said when it changes (never a null over nothing).
  const announced = useRef(null)
  useEffect(() => {
    const next = shown && panel ? { kind: panel.kind === 'client' ? 'clients' : 'projects', id: panel.id } : null
    const prev = announced.current
    if (!next && !prev) return
    if (next && prev && next.kind === prev.kind && next.id === prev.id) return
    announced.current = next
    window.dispatchEvent(new CustomEvent(OPEN_ITEM, { detail: next }))
  }, [shown, panel])
  useEffect(() => () => {
    if (announced.current) window.dispatchEvent(new CustomEvent(OPEN_ITEM, { detail: null }))
  }, [])

  const current = VIEWS.find(v => v.id === view) || VIEWS[0]
  return (
    <PipelinePanelsContext.Provider value={panels}>
      <PipelineLiveContext.Provider value={live}>
        <div className="pipe-pane">
          <div className="pipe-pane-bar">
            <Tabs label="Pipeline views" panelId={PANE_ID} items={VIEWS} value={current.id} onChange={setView} />
            {/* Build 5: the company's notes page, for admins and company managers; one of the pane's panels. */}
            <div className="ml-auto"><CompanyNotesButton onOpen={() => { rememberOpener(); setPanel({ kind: 'company' }) }} /></div>
          </div>
          <div className="pipe-pane-body" id={PANE_ID} role="tabpanel" aria-label={`${current.label} view`}>
            {current.id === 'overview' && <PipelineOverview shown={shown} />}
            {current.id === 'clients' && <ClientsView shown={shown} />}
          </div>
        </div>
        {panel?.kind === 'client' && (
          <ClientPanel key={`client:${panel.id}`} clientId={panel.id} focusName={panel.focusName} onClose={onClose} />
        )}
        {panel?.kind === 'project' && (
          <ProjectPanel key={`project:${panel.id}`} projectId={panel.id} onClose={onClose} />
        )}
        {panel?.kind === 'company' && <CompanyNotesPanel onClose={onClose} />}
      </PipelineLiveContext.Provider>
    </PipelinePanelsContext.Provider>
  )
}
