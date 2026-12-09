// =============================================================================
// A client's side panel on the Pipeline: docked on the right, not modal. Top
// to bottom: the name (edited in place) and who last changed the client; its
// properties; its projects (each name opens the project's panel, with its
// stage and, for the people who may see that project's money, its bid
// budget); "New project for Acme"; links; Slack channels; the notes tabs'
// slot.
//
// Money per project: each project's own gate is asked first, and only the
// deals it allowed are read. Nobody else gets a figure, a dash or a lock.
// =============================================================================

import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { X } from 'lucide-react'
import { CellSelect, Drawer, Field, IconButton, Input, StatusBadge, Stat, useInlineText, useOptionalToast } from '../../ui'
import { usePermissions } from '../../permissions/usePermissions'
import { useWorkspaceMembers } from '../../components/TeamMembers/useWorkspaceMembers'
import { clientFigures } from '../../../supabase/functions/_shared/pipelineCompute.ts'
import { usePipelineData } from '../data/PipelineDataContext'
import { useViewerClock } from '../viewerClock'
import { moneyList, moneyText } from '../ui/moneyList'
import { wordsOf } from '../data/errors'
import { FIELD_LABEL, SLACK_NOT_CONNECTED_WORDS, STAGE_TONE, stageLabel } from '../data/fields'
import { usePipelineLive, usePipelinePanels } from '../PipelinePanels'
import { LinksEditor } from '../deal/LinksEditor'
import { Pill } from '../ui/Pill'
import { timezoneOptions } from '../clients/timezones'
import { NewProjectForClient } from './NewProjectForClient'
import { NotesSlot } from './NotesSlot'

const shortDate = (iso) => {
  const t = Date.parse(iso || '')
  return Number.isFinite(t) ? new Date(t).toLocaleDateString(undefined, { month: 'short', day: 'numeric' }) : null
}

export function ClientPanel({ clientId, focusName = false, onClose }) {
  const data = usePipelineData()
  const perms = usePermissions()
  const live = usePipelineLive()
  const { openProject } = usePipelinePanels()
  const wm = useWorkspaceMembers()
  const [state, setState] = useState({ status: 'loading', client: null, error: null })
  const [failure, setFailure] = useState(null)
  const toast = useOptionalToast()
  // A refusal that answers after the panel closed goes to the app's toast.
  const mounted = useRef(true)
  useEffect(() => { mounted.current = true; return () => { mounted.current = false } }, [])
  const liveClients = live.clients || 0
  // The client as the server last answered it: a refused edit goes back to it.
  const savedClient = useRef(null)

  useEffect(() => {
    let alive = true
    data.listClients().then(
      (rows) => {
        if (!alive) return
        const found = rows.find(r => r.id === clientId) || null
        savedClient.current = found
        setState({ status: 'ready', client: found, error: null })
      },
      (err) => { if (alive) setState({ status: 'failed', client: null, error: wordsOf(err) }) },
    )
    return () => { alive = false }
  }, [data, clientId, liveClients])

  const client = state.client
  const save = useCallback(async (key, value) => {
    if (!client) return
    const before = client[key] ?? null
    const next = value === '' || value == null ? null : value
    if (next === before) return
    if (key === 'name' && !next) return
    setFailure(null)
    setState(s => ({ ...s, client: { ...s.client, [key]: next } }))
    try {
      const saved = await data.updateClient(client.id, { [key]: next })
      savedClient.current = saved
      setState(s => ({ ...s, client: saved }))
    } catch (err) {
      const back = savedClient.current ? savedClient.current[key] ?? null : before
      setState(s => ({ ...s, client: s.client && s.client[key] === next ? { ...s.client, [key]: back } : s.client }))
      const words = `${FIELD_LABEL[key]} of ${client.name} was not saved: ${wordsOf(err)}`
      if (mounted.current) setFailure(words)
      else toast?.push({ tone: 'danger', title: words, duration: 15000 })
    }
  }, [client, data, toast])

  const editedBy = useMemo(() => {
    if (!client?.updated_at) return null
    const who = (wm.members || []).find(m => m.user_id === client.updated_by)
    const name = who ? (who.display_name || who.username) : null
    const when = shortDate(client.updated_at)
    return name ? `Last edited by ${name}, ${when}` : `Last edited ${when}`
  }, [client, wm.members])

  const zones = useMemo(() => timezoneOptions(), [])

  return (
    <Drawer
      open
      onClose={onClose}
      title={client ? <ClientName client={client} focusName={focusName} onSave={(v) => save('name', v)} /> : (state.status === 'loading' ? 'Loading…' : 'Client')}
      label={client ? `Client ${client.name}` : 'Client'}
      width="xxl"
      actions={<IconButton size="sm" Icon={X} title="Close" onClick={onClose} />}
    >
      {state.status === 'failed' ? (
        <p className="pipe-field-error" role="alert">This client could not be read: {state.error}</p>
      ) : state.status === 'ready' && !client ? (
        <p className="pipe-muted">This client is not there any more, or you can no longer see it.</p>
      ) : !client ? null : (
        <div className="pipe-panel-body">
          {editedBy && <p className="pipe-muted">{editedBy}</p>}
          {failure && <p className="pipe-field-error" role="alert">{failure}</p>}

          <div className="pipe-props">
            <Field label={FIELD_LABEL.industry}>
              <Pill value={client.industry || null} options={client.industry ? [{ value: client.industry, label: client.industry }] : []}
                label={FIELD_LABEL.industry} placeholder="—" clearLabel={client.industry ? 'No industry' : null}
                onChange={(v) => save('industry', v)}
                create={{ words: (text) => `Use "${text}"`, onCreate: (text) => save('industry', text) }} />
            </Field>
            <PropText client={client} field="website" onSave={save} />
            <PropText client={client} field="poc_name" onSave={save} />
            <PropText client={client} field="poc_email" onSave={save} />
            <PropText client={client} field="hq_location" onSave={save} />
            <Field label={FIELD_LABEL.timezone}>
              <CellSelect value={client.timezone || ''} placeholder="—" aria-label={FIELD_LABEL.timezone}
                options={zones.some(z => z.value === client.timezone) || !client.timezone ? zones : [{ value: client.timezone, label: client.timezone }, ...zones]}
                onChange={(v) => save('timezone', v)} />
            </Field>
          </div>

          <ClientProjects clientId={client.id} clientName={client.name} isAdmin={perms.ready && perms.role === 'admin'} permsReady={!!perms.ready} userId={perms.userId} workspaceId={perms.workspaceId} onOpen={openProject} />

          <div className="pipe-section">
            <span className="pipe-section-title">Links</span>
            <LinksEditor kind="client" parentId={client.id} allowed refreshKey={live.client_links || 0} />
          </div>
          <div className="pipe-section">
            <span className="pipe-section-title">Slack channels</span>
            <p className="pipe-muted">{SLACK_NOT_CONNECTED_WORDS}</p>
          </div>
          <NotesSlot kind="client" id={client.id} />
        </div>
      )}
    </Drawer>
  )
}

/** The name in the panel's head: edited in place; ready to type for a new client. */
function ClientName({ client, focusName, onSave }) {
  const [typing, setTyping] = useState(focusName)
  const [draft, setDraft] = useState(client.name)
  // Naming ends on the name's button, never on the page; a Tab or a click
  // that takes focus elsewhere keeps it there (as useInlineText's own).
  const wrapRef = useRef(null)
  const leaving = useRef(null)
  const wasTyping = useRef(typing)
  useEffect(() => {
    const closed = wasTyping.current && !typing
    wasTyping.current = typing
    const how = leaving.current
    leaving.current = null
    if (!closed || how === 'away') return
    const active = document.activeElement
    if (!active || active === document.body) wrapRef.current?.querySelector('button')?.focus({ preventScroll: true })
  }, [typing])
  const words = useInlineText({ value: client.name, onCommit: onSave, label: 'Client name' })
  if (!typing) return <span ref={wrapRef}>{words}</span>
  return (
    <Input size="sm" value={draft} onChange={setDraft} autoFocus aria-label="Client name"
      onFocus={(e) => e.target.select()}
      onBlur={(e) => { leaving.current = e.relatedTarget ? 'away' : 'nowhere' }}
      onCommit={() => { setTyping(false); if (draft.trim() && draft.trim() !== client.name) onSave(draft.trim()) }}
      onKeyDown={(e) => { if (e.key === 'Escape') setTyping(false) }} />
  )
}

/** A text property, edited in place. */
function PropText({ client, field, onSave }) {
  const words = useInlineText({
    value: client[field] || '',
    onCommit: (next) => onSave(field, next),
    label: FIELD_LABEL[field],
    placeholder: '—',
  })
  return (
    <div className="pipe-prop">
      <span className="pipe-prop-label">{FIELD_LABEL[field]}</span>
      {words}
    </div>
  )
}

/**
 * The client's projects, with each one's stage; a bid budget only where its
 * own gate said yes. Her answer: a person who is not an admin sees only the
 * projects they manage; an admin sees every one.
 */
function ClientProjects({ clientId, clientName, isAdmin, permsReady, userId, workspaceId, onOpen }) {
  const data = usePipelineData()
  const live = usePipelineLive()
  const [state, setState] = useState({ status: 'loading', projects: [], deals: {}, error: null })
  const liveDeals = live.project_deals || 0
  const clock = useViewerClock()

  useEffect(() => {
    if (!permsReady) return undefined
    let alive = true
    ;(async () => {
      let projects
      try {
        // No list answered is no project managed, never every project.
        const seats = isAdmin ? undefined : await data.listMyManagerSeats(userId, workspaceId)
        const only = isAdmin ? undefined : Array.isArray(seats) ? seats : []
        projects = await data.listClientProjects(clientId, only)
      } catch (err) {
        if (alive) setState({ status: 'failed', projects: [], deals: {}, dealsError: null, error: wordsOf(err) })
        return
      }
      if (!alive) return
      // The projects at once; their bid budgets follow, each behind its own
      // gate (the ones already read stay while they are read again).
      setState(s => ({ ...s, status: 'ready', projects, error: null }))
      // The bid budgets on their own: a deals read that fails never hides
      // the projects, and a server without the deal tables has none to show.
      const deals = {}
      let dealsError = null
      try {
        const ids = projects.map(p => p.id)
        // Each project's money gate first; an admin's answer is known.
        const allowed = isAdmin ? ids : (await Promise.all(ids.map(id => data.canAccessProjectDeal(id).then(ok => (ok ? id : null), () => null)))).filter(Boolean)
        // Nothing is asked for a panel that has gone.
        if (!alive) return
        const rows = allowed.length ? await data.listDealsFor(allowed) : []
        for (const d of rows) deals[d.project_id] = d
      } catch (err) {
        if (err?.code !== 'pipeline_unavailable') dealsError = wordsOf(err)
      }
      if (alive) setState({ status: 'ready', projects, deals, dealsError, error: null })
    })()
    return () => { alive = false }
  }, [data, clientId, isAdmin, permsReady, userId, workspaceId, liveDeals])

  // The client's revenue (the calculations file's), over the deals this
  // person may read: drawn only when at least one was theirs to read.
  const dealRows = Object.values(state.deals)
  const revenue = dealRows.length
    ? clientFigures(dealRows.map(d => ({ ...d, projects: state.projects.find(p => p.id === d.project_id) || null })), clock)[clientId] || null
    : null
  return (
    <div className="pipe-section">
      <span className="pipe-section-title">Projects</span>
      <div className="pipe-stats">
        {dealRows.length > 0 && <Stat label="Revenue total" value={moneyList(revenue?.revenueTotal)} />}
        {dealRows.length > 0 && <Stat label="Revenue YTD" value={moneyList(revenue?.revenueThisYear)} />}
        <Stat label="Projects" value={state.status === 'ready' ? state.projects.length : '…'} />
      </div>
      {state.status === 'loading' ? (
        <p className="pipe-muted">Loading projects…</p>
      ) : state.status === 'failed' ? (
        <p className="pipe-field-error" role="alert">The projects could not be read: {state.error}</p>
      ) : state.projects.length === 0 ? (
        <p className="pipe-muted">{isAdmin ? 'No projects yet' : 'No projects that you manage'}</p>
      ) : (
        <>
        {state.dealsError && <p className="pipe-field-error" role="alert">The bid budgets could not be read: {state.dealsError}</p>}
        <ul className="pipe-project-list">
          {state.projects.map(p => {
            const deal = state.deals[p.id]
            const label = stageLabel(p.sales_stage)
            return (
              <li key={p.id} className="pipe-project-row">
                <button type="button" className="pipe-project-name" onClick={() => onOpen(p.id)}>{p.title || 'Untitled project'}</button>
                {label && <StatusBadge tone={STAGE_TONE[p.sales_stage]} label={label} />}
                {deal && deal.bid_budget != null && (
                  <span className="pipe-project-money">{moneyText(deal.bid_budget, p.budget_currency)}</span>
                )}
              </li>
            )
          })}
        </ul>
        </>
      )}
      <NewProjectForClient clientId={clientId} clientName={clientName} onCreated={onOpen} />
    </div>
  )
}

