// =============================================================================
// useOverviewData: the rows behind the Pipeline's Overview.
//
// It reads only while the Overview is on screen, and again each time it comes
// back or something it shows changes: a deal, a payment or a next step (the
// pane follows the company's pipeline topic and moves a number per table,
// usePipelineLive), or a project's own row (its stage, dates, title: they
// come on the company's channel that carries projects today, which the
// Overview's ProjectRowChanges follows and tells noteProjectRowChange). Events carry
// ids only; each read is as the person, and the database decides which deals,
// payments and next steps come back, so a project's manager gets the projects
// they manage.
//
// Money is asked for only of someone in a project's money audience: an admin
// of the company, or a person who holds a project's manager seat. Anyone else
// (a company manager who manages nothing) gets one sentence and no request
// for a deal, a payment, a last-change time, a next step or the brief. The
// database refuses them in any case; this is so that nothing is even asked.
//
// A read that fails keeps the last figures on screen and says what failed. A
// piece this server does not have yet (the brief, the next steps, reminders,
// last-change times) is left out quietly; the deals themselves missing reads
// as "not on this server yet".
// =============================================================================

import { useCallback, useEffect, useRef, useState } from 'react'
import { usePermissions } from '../../permissions/usePermissions'
import { usePipelineData } from '../data/PipelineDataContext'
import { usePipelineLive } from '../PipelinePanels'
import { isMissingCode } from '../data/errors'
import { inStageGroup, toPipelineRows } from '../../../supabase/functions/_shared/pipelineCompute.ts'
import { overviewReads } from './overviewReads'

// Several changes in a burst become one read.
export const LIVE_SETTLE_MS = 400

// The pipeline topic's tables the Overview shows.
const LIVE_TABLES = ['project_deals', 'project_payments', 'project_next_steps', 'clients']

const NOTHING = Object.freeze({
  deals: [], payments: [], reminders: [], lastChanges: [], nextSteps: [], quietDays: null, brief: null,
})

// `version` moves once at each read that lands, for whatever reads with the Overview (Recent activity).
const START = Object.freeze({ phase: 'idle', error: null, absent: false, noMoney: false, missing: [], version: 0, ...NOTHING })

/**
 * A reminder marked Done or open again here holds on screen until a read that
 * started after the database confirmed it has landed: a read already on its
 * way when the person pressed Done carries the old state, and must not undo
 * the press. `mine` maps a reminder's id to { done_at, settledAfter }.
 */
function withMine(list, mine, known) {
  const out = list.map((r) => (mine.has(r.id) ? { ...r, done_at: mine.get(r.id).done_at } : r))
  for (const [id, o] of mine) {
    // Opened again, and the last read no longer has it (it was done there): put it back.
    if (o.done_at === null && known.has(id) && !out.some((r) => r.id === id)) out.push({ ...known.get(id), done_at: null })
  }
  return out
}

/**
 * Runs an optional read: its answer; or, when the piece is not on this server
 * yet, `fallback` and no word; or, when it failed, `fallback` and its name in
 * `missing`, so the screen can say that part could not be read.
 */
async function optional(read, fallback, name, missing) {
  try {
    return await read()
  } catch (err) {
    if (!err?.absent) missing.push(name)
    return fallback
  }
}

function isAbsent(err) {
  return !!err?.absent || err?.code === 'pipeline_unavailable' || isMissingCode(err?.code)
}

export function useOverviewData({ shown, reads = overviewReads }) {
  const perms = usePermissions()
  const data = usePipelineData()
  const live = usePipelineLive()
  const ready = !!perms?.ready
  const userId = perms?.userId ?? null
  const workspaceId = perms?.workspaceId ?? null
  const isAdmin = perms?.role === 'admin'
  const offline = !!perms?.offline
  const [state, setState] = useState(START)
  const seqRef = useRef(0)
  const mountedRef = useRef(false)
  // The reminders pressed here and not yet confirmed by a later read, and
  // every reminder row seen, so that Undo can bring one back.
  const mineRef = useRef(new Map())
  const knownRef = useRef(new Map())

  useEffect(() => {
    mountedRef.current = true
    return () => { mountedRef.current = false }
  }, [])

  // Another person, another company, or signed out: nothing of the last one's
  // stays on screen (cleared while drawing, React's pattern for state that
  // follows a prop), and an answer still on its way for them is dropped.
  const owner = `${userId ?? ''}:${workspaceId ?? ''}`
  const [stateOwner, setStateOwner] = useState(owner)
  if (stateOwner !== owner) {
    setStateOwner(owner)
    setState(START)
  }
  useEffect(() => {
    seqRef.current += 1
    mineRef.current = new Map()
    knownRef.current = new Map()
  }, [owner])

  const load = useCallback(async ({ retry = false } = {}) => {
    if (!ready || !userId || !workspaceId || offline) return
    const seq = ++seqRef.current
    const stale = () => seq !== seqRef.current || !mountedRef.current
    // Try again: the words of the last failure go while the new read runs. A
    // read of its own (a live change) keeps them until it has landed.
    setState((s) => ({ ...s, phase: s.phase === 'ready' ? 'ready' : 'loading', ...(retry ? { error: null, absent: false } : {}) }))
    try {
      // The manager seats the data module counts as the Pipeline's gate does (no personal space, no Trash).
      if (!isAdmin && (await data.listMyManagerSeats(userId, workspaceId)).length === 0) {
        if (!stale()) setState((s) => ({ ...START, phase: 'ready', noMoney: true, version: s.version + 1 }))
        return
      }
      const missing = []
      const [deals, readReminders, quietDays, brief] = await Promise.all([
        data.listPipelineDeals(),
        optional(() => reads.myOpenReminders(), [], 'your reminders', missing),
        optional(() => reads.quietDays(workspaceId), null, 'the quiet-days setting', missing),
        isAdmin ? optional(() => reads.latestBrief(workspaceId), null, 'the latest brief', missing) : null,
      ])
      const rows = toPipelineRows(deals)
      const ids = rows.map((r) => r.project_id)
      const currentIds = rows.filter((r) => inStageGroup(r.sales_stage, 'current')).map((r) => r.project_id)
      const [payments, lastChanges, nextSteps] = await Promise.all([
        ids.length ? data.listPaymentsFor(ids) : [],
        // null, not []: "no project has gone quiet" and "cannot tell" read differently.
        currentIds.length ? optional(() => reads.lastActivity(currentIds), null, 'when projects last changed', missing) : [],
        ids.length ? optional(() => reads.nextStepsFor(ids), [], "the assistant's next steps", missing) : [],
      ])
      if (stale()) return
      const reminders = Array.isArray(readReminders) ? readReminders : []
      for (const r of reminders) if (r?.id) knownRef.current.set(r.id, r)
      // A press confirmed before this read started is in its answer now.
      for (const [id, o] of mineRef.current) if (o.settledAfter !== null && seq > o.settledAfter) mineRef.current.delete(id)
      setState((s) => ({
        phase: 'ready', error: null, absent: false, noMoney: false, missing, version: s.version + 1,
        deals, payments, quietDays, brief, lastChanges, nextSteps,
        reminders: withMine(reminders, mineRef.current, knownRef.current),
      }))
    } catch (err) {
      if (stale()) return
      const absent = isAbsent(err)
      // Words a person can act on, never the database's or the network's own text.
      const error = absent ? 'The Pipeline is not on this server yet.'
        : err?.code === 'signed_out' && err?.message ? err.message
          : 'The Pipeline could not be read.'
      // Figures from a last read stay, said to be from it. After the "no
      // projects" sentence there are none: nothing is drawn but the failure.
      setState((s) => (s.phase === 'ready' && !s.noMoney
        ? { ...s, absent, error }
        : { ...START, phase: 'error', absent, error, version: s.version }))
    }
  }, [ready, userId, workspaceId, offline, data, isAdmin, reads])

  const retry = useCallback(() => load({ retry: true }), [load])

  // A change while on screen: read again once the burst settles. A change
  // while hidden is caught by the read below when the Overview comes back.
  // A project's own row changing is told by noteProjectRowChange (the
  // Overview's ProjectRowChanges follows the company's channel for it).
  const [projectsMoved, setProjectsMoved] = useState(0)
  const noteProjectRowChange = useCallback(() => setProjectsMoved((n) => n + 1), [])
  const liveKey = LIVE_TABLES.reduce((n, table) => n + (live[table] || 0), projectsMoved)
  const liveRef = useRef(liveKey)
  const liveNowRef = useRef(liveKey)
  useEffect(() => { liveNowRef.current = liveKey })

  // Read when the Overview comes on screen (and when who is asking changes).
  // The pane moves its counters as the page comes back; this read covers
  // those changes, so they do not cause a second one.
  useEffect(() => {
    if (!shown) return
    liveRef.current = liveNowRef.current
    load()
  }, [shown, load])

  useEffect(() => {
    if (liveRef.current === liveKey) return undefined
    liveRef.current = liveKey
    if (!shown) return undefined
    const t = setTimeout(load, LIVE_SETTLE_MS)
    return () => clearTimeout(t)
  }, [liveKey, shown, load])

  /** Mark a reminder done, or open again (done = false): at once on screen; put back if the database refuses. */
  const setReminderDone = useCallback(async (id, done) => {
    const at = done ? new Date().toISOString() : null
    const mine = { done_at: at, settledAfter: null }
    mineRef.current.set(id, mine)
    setState((s) => ({ ...s, reminders: withMine(s.reminders, mineRef.current, knownRef.current) }))
    try {
      await reads.setReminderDone(id, at)
      // Confirmed: held until a read that starts from now on has landed.
      if (mineRef.current.get(id) === mine) mine.settledAfter = seqRef.current
    } catch (err) {
      // Refused: back as it was, open (a Done refused) or done (an Undo refused).
      if (mineRef.current.get(id) === mine) mineRef.current.set(id, { done_at: done ? null : new Date().toISOString(), settledAfter: seqRef.current })
      setState((s) => ({ ...s, reminders: withMine(s.reminders, mineRef.current, knownRef.current) }))
      throw err
    }
  }, [reads])

  /** Save the quiet-days setting (an admin), and use it at once. */
  const saveQuietDays = useCallback(async (days) => {
    const saved = await reads.saveQuietDays(workspaceId, days)
    setState((s) => ({ ...s, quietDays: saved }))
    return saved
  }, [reads, workspaceId])

  return { ...state, isAdmin, offline, liveKey, retry, setReminderDone, saveQuietDays, noteProjectRowChange }
}
