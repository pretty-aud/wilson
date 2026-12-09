// =============================================================================
// HistoryTab — a project's or a client's History (the assistant's track,
// build 5): who changed what, from where, and a way to take a change back.
//
// The list is R.A.B.B.I.T.'s history list (HistoryList, lifted out of its
// drawer). It shows what the database returns to this person: a project's
// own row and its commercial side (deal, payments, links, notes, a Slack
// channel's link), or a client's row, links, notes and channel. The database
// decides: a company manager does not read the rows of a project's money
// unless they manage it, and a client's history is for admins. So a short
// list, or an empty one, is an ordinary answer, said in its own words.
//
// Revert is offered on a row this person reads and may change back
// (historyRevert.js plans it, notesApi.runRevert carries it out as them);
// R.A.B.B.I.T.'s own kinds go through R.A.B.B.I.T.'s revert, as the drawer.
// =============================================================================

import { useCallback, useEffect, useRef, useState } from 'react'
import { HistoryList } from '../../tools/rabbit_v0.1.0/components/EditHistoryDrawer'
import { canRevertEntry, revertActionLabel } from '../../tools/rabbit_v0.1.0/components/editHistoryRevert'
import { kindLabel, pipelineLinesOf, pipelineSummaryOf } from './historyKinds'
import { planPipelineRevert, pipelineRevertLabel } from './historyRevert'
import { notesApi } from './notesApi'

const revertLabelOf = (entry) => {
  const plan = planPipelineRevert(entry)
  return plan.kind === 'rabbit' ? revertActionLabel(entry) : pipelineRevertLabel(plan)
}

export function HistoryTab({
  kind,
  id,
  perms,
  readsNotes = false,
  mayChangeDeal = false,
  rabbitRevert = null,
  api = notesApi,
}) {
  const [rows, setRows] = useState([])
  const [pageKinds, setPageKinds] = useState(() => new Map())
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState(null)
  const [revertingId, setRevertingId] = useState(null)
  const [revertError, setRevertError] = useState(null)
  const seqRef = useRef(0)
  const mountedRef = useRef(true)

  useEffect(() => {
    mountedRef.current = true
    return () => { mountedRef.current = false }
  }, [])

  const load = useCallback(async () => {
    const seq = ++seqRef.current
    setLoading(true)
    setError(null)
    try {
      // A notes page's id says whether an entry is the Notes or the AI
      // memory; asked only of someone who may read the notes.
      const pages = readsNotes ? await api.listPageIds({ page: kind, id }) : new Map()
      const data = kind === 'project'
        ? await api.listProjectHistory(id)
        : await api.listClientHistory(id, [...pages.keys(), ...(await api.listClientLinkIds(id))])
      if (!mountedRef.current || seq !== seqRef.current) return
      setPageKinds(pages)
      setRows(Array.isArray(data) ? data : [])
    } catch (err) {
      if (mountedRef.current && seq === seqRef.current) setError(err?.message || String(err))
    } finally {
      if (mountedRef.current && seq === seqRef.current) setLoading(false)
    }
  }, [api, kind, id, readsNotes])

  useEffect(() => { load() }, [load])

  const isAdmin = perms?.role === 'admin'
  const mayRabbit = typeof rabbitRevert === 'function' && !!perms?.can?.('rabbit.history.revert')

  // Whom a revert is offered to. A row of the money rule's kinds, or a
  // client's, is read only by people who may also change it; a project row's
  // client and stage are the money rule's; a client's Trash is an admin's;
  // R.A.B.B.I.T.'s own kinds keep R.A.B.B.I.T.'s rule.
  const canRevert = useCallback((entry) => {
    const plan = planPipelineRevert(entry)
    switch (plan.kind) {
      case 'rabbit': return mayRabbit && canRevertEntry(entry)
      case 'project-sales': return mayChangeDeal && (!plan.rest || (mayRabbit && canRevertEntry(plan.rest)))
      case 'client': return isAdmin
      case 'notes':
      case 'patch':
      case 'remove':
      case 'recreate': return true
      default: return false
    }
  }, [isAdmin, mayChangeDeal, mayRabbit])

  const onRevert = useCallback(async (entry) => {
    if (revertingId != null) return
    setRevertingId(entry.id)
    setRevertError(null)
    try {
      const plan = planPipelineRevert(entry)
      if (plan.kind === 'rabbit') {
        await rabbitRevert(entry)
      } else {
        await api.runRevert(plan)
        if (plan.kind === 'project-sales' && plan.rest) await rabbitRevert(plan.rest)
      }
      if (mountedRef.current) await load()
    } catch (err) {
      if (mountedRef.current) setRevertError(err?.message || String(err))
    } finally {
      if (mountedRef.current) setRevertingId(null)
    }
  }, [api, load, rabbitRevert, revertingId])

  const labelOf = useCallback((entry) => {
    if (entry.entity_type === 'projects' || entry.entity_type === 'clients') return null
    return kindLabel(entry.entity_type, pageKinds.get(entry.entity_id) ?? entry.diff?.new?.kind ?? null)
  }, [pageKinds])

  return (
    <div className="flex flex-col gap-2">
      <HistoryList
        entries={rows}
        loading={loading}
        error={error}
        onRevert={onRevert}
        canRevert={canRevert}
        revertingId={revertingId}
        revertError={revertError}
        emptyTitle="No changes you can see in the last 90 days."
        linesOf={pipelineLinesOf}
        summaryOf={pipelineSummaryOf}
        labelOf={labelOf}
        revertLabelOf={revertLabelOf}
      />
      <p className="text-caption" style={{ color: 'var(--color-ink-3)' }}>
        History is kept for 90 days. Taking a change back is a change of its own, and shows here too.
      </p>
    </div>
  )
}

export default HistoryTab
