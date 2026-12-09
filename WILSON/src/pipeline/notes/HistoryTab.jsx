// =============================================================================
// HistoryTab — a project's or a client's History (the assistant's track,
// build 5): who changed what, from where, and a way to take a change back.
//
// The list is R.A.B.B.I.T.'s history list (HistoryList, lifted out of its
// drawer). It shows what the database returns to this person: a project's
// own row and its commercial side (deal, payments, links, notes, a Slack
// channel's link), or a client's row, links, notes and channel. The database
// decides: History is for company admins and managers; the rows of a
// project's money (its deal, payments, notes, channel's link) only for its
// money audience; a client's history only for admins. So a short list, or an
// empty one, is an ordinary answer, said in its own words.
//
// Revert is offered on a row this person may also change back: a project's
// sales record and notes for its money audience (asked of the database:
// can_access_project_deal), a client's rows for admins, R.A.B.B.I.T.'s own
// kinds by R.A.B.B.I.T.'s rule and through R.A.B.B.I.T.'s revert. Never on
// the AI memory, which is read here, not changed.
// =============================================================================

import { useCallback, useEffect, useRef, useState } from 'react'
import { HistoryList } from '../../tools/rabbit_v0.1.0/components/EditHistoryDrawer'
import { canRevertEntry, revertActionLabel } from '../../tools/rabbit_v0.1.0/components/editHistoryRevert'
import { useRabbit } from '../../tools/rabbit_v0.1.0/state/RabbitProvider'
import { kindLabel, pipelineLinesOf, pipelineSummaryOf } from './historyKinds'
import { planPipelineRevert, pipelineRevertLabel } from './historyRevert'
import { notesApi } from './notesApi'

export function HistoryTab({
  kind,
  id,
  perms,
  readsNotes = false,
  rabbitRevert: revertOverride = null,
  api = notesApi,
}) {
  // R.A.B.B.I.T.'s own revert, read only while History is shown.
  const rabbit = useRabbit()
  const rabbitRevert = revertOverride ?? rabbit?.revertHistoryEntry ?? null
  const [rows, setRows] = useState([])
  const [pageKinds, setPageKinds] = useState(() => new Map())
  const [mayDeal, setMayDeal] = useState(false)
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
      let pages
      let data
      let deal = false
      if (kind === 'project') {
        ;[pages, data, deal] = await Promise.all([
          readsNotes ? api.listPageIds({ page: kind, id }) : new Map(),
          api.listProjectHistory(id),
          api.canChangeDeal(id).catch(() => false),
        ])
      } else {
        pages = readsNotes ? await api.listPageIds({ page: kind, id }) : new Map()
        data = await api.listClientHistory(id, [...pages.keys(), ...(await api.listClientLinkIds(id))])
      }
      if (!mountedRef.current || seq !== seqRef.current) return
      setPageKinds(pages)
      setMayDeal(deal === true)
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
  const planOf = useCallback((entry) => planPipelineRevert(entry, { pageKind: pageKinds.get(entry.entity_id) ?? null }), [pageKinds])

  const canRevert = useCallback((entry) => {
    const plan = planOf(entry)
    switch (plan.kind) {
      case 'rabbit': return mayRabbit && canRevertEntry(plan.entry)
      case 'project-sales': return mayDeal && (!plan.rest || (mayRabbit && canRevertEntry(plan.rest)))
      case 'client': return isAdmin
      // Only a page known to be the Notes: until the pages are read, an AI
      // memory change is not told apart from it.
      case 'notes': return pageKinds.get(entry.entity_id) === 'shared' && (kind === 'project' ? readsNotes : isAdmin)
      case 'patch':
      case 'remove':
      case 'recreate': return kind === 'project' ? mayDeal : isAdmin
      default: return false
    }
  }, [planOf, pageKinds, mayRabbit, mayDeal, isAdmin, kind, readsNotes])

  const onRevert = useCallback(async (entry) => {
    if (revertingId != null) return
    setRevertingId(entry.id)
    setRevertError(null)
    try {
      const plan = planOf(entry)
      // The fields R.A.B.B.I.T.'s revert writes back are read first: each must
      // still hold what the change wrote, or nothing is written at all.
      const check = plan.kind === 'rabbit' ? plan.check : plan.kind === 'project-sales' ? plan.restCheck : null
      if (check) await api.checkProjectUnchanged(check)
      if (plan.kind === 'rabbit') {
        await rabbitRevert(plan.entry)
      } else {
        await api.runRevert(plan)
        if (plan.kind === 'project-sales' && plan.rest) {
          try {
            await rabbitRevert(plan.rest)
          } catch (err) {
            throw new Error(`The client and stage were put back; the rest could not be: ${err?.message || err}`)
          }
        }
      }
      if (mountedRef.current) await load()
    } catch (err) {
      if (mountedRef.current) setRevertError(err?.message || String(err))
    } finally {
      if (mountedRef.current) setRevertingId(null)
    }
  }, [api, load, planOf, rabbitRevert, revertingId])

  const revertLabelOf = useCallback((entry) => {
    const plan = planOf(entry)
    return plan.kind === 'rabbit' ? revertActionLabel(plan.entry) : pipelineRevertLabel(plan)
  }, [planOf])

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
