// =============================================================================
// Saved views of a workspace table (the Clients table): the views engine's
// verbs (views/tableViews/useTableView.js reads them from `ctx`), over the
// workspace's own store instead of a project's.
//
// The engine's rules are R.A.B.B.I.T.'s (state/tableViewsModel.js: names,
// settings, positions, the built-in All); only where the rows live differs.
// Who reads: everyone with the Pipeline tab. Who saves, renames, reorders and
// deletes: admins and company managers (the database decides; `canWrite`
// only stops offering what it would refuse).
//
// The last used view is remembered per device. With no store on this server,
// or while it cannot be read, the table works on All only (the engine's own
// "not on this server yet").
// =============================================================================

import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { v4 as uuidv4 } from 'uuid'
import {
  normalizeViewName, viewNameProblem, viewConfigProblem, writeViewConfig, viewsOfTable,
  nextViewPosition, isViewIdOrAll, ALL_VIEW_ID,
} from '../../tools/rabbit_v0.1.0/state/tableViewsModel'
import { usePipelineData } from '../data/PipelineDataContext'

function wordsError(message, code) {
  const err = new Error(message)
  err.code = code
  return err
}

const lastKeyOf = (workspaceId, tableKey) => `wilson.pipeline.lastView.${workspaceId || 'none'}.${tableKey}`

function readLast(workspaceId, tableKey) {
  try {
    const v = localStorage.getItem(lastKeyOf(workspaceId, tableKey))
    return isViewIdOrAll(v) ? v : null
  } catch {
    return null
  }
}

/**
 * @param {object} p
 * @param {string} p.tableKey     'clients'
 * @param {boolean} p.shown       the table is on screen: read then, and again on `refreshKey`
 * @param {number} p.refreshKey   a live event about the views moved it
 * @param {string|null} p.workspaceId
 * @param {string|null} p.userId
 */
const VIEWS_WAIT_MS = 2000

export function useWorkspaceViews({ tableKey, shown, refreshKey = 0, workspaceId = null, userId = null }) {
  const data = usePipelineData()
  const [state, setState] = useState({ status: 'loading', rows: [], error: null })
  const rowsRef = useRef(state.rows)
  rowsRef.current = state.rows
  const [drafts, setDrafts] = useState({})
  const [reloads, setReloads] = useState(0)

  useEffect(() => {
    if (!shown) return undefined
    let live = true
    data.listWorkspaceViews(tableKey).then(
      (rows) => { if (live) setState({ status: 'ready', rows, error: null }) },
      (err) => {
        if (!live) return
        if (err?.code === 'pipeline_unavailable') setState({ status: 'unavailable', rows: [], error: null })
        // A refresh that fails keeps the views already read, and saving them:
        // a dropped connection is not "not on this server".
        else setState(s => (s.status === 'ready'
          ? { ...s, error: err?.message || String(err) }
          : { status: 'failed', rows: s.rows, error: err?.message || String(err) }))
      },
    )
    return () => { live = false }
  }, [data, tableKey, shown, refreshKey, reloads])

  // The table waits for the views two seconds at most (R.A.B.B.I.T.'s own
  // wait), then shows All; views that come later are there to choose.
  const [waitedOut, setWaitedOut] = useState(false)
  useEffect(() => {
    if (!shown || state.status !== 'loading') return undefined
    const timer = setTimeout(() => setWaitedOut(true), VIEWS_WAIT_MS)
    return () => clearTimeout(timer)
  }, [shown, state.status])

  const merge = useCallback((incoming) => {
    const list = (incoming || []).filter(Boolean)
    if (!list.length) return
    setState(s => {
      const ids = new Set(list.map(r => String(r.id)))
      return { ...s, rows: [...s.rows.filter(r => !ids.has(String(r.id))), ...list] }
    })
  }, [])
  const drop = useCallback((id) => {
    setState(s => ({ ...s, rows: s.rows.filter(r => String(r.id) !== String(id)) }))
  }, [])
  const find = useCallback((id) => rowsRef.current.find(r => String(r.id) === String(id)) || null, [])

  const requireReady = useCallback(() => {
    if (state.status !== 'ready') throw wordsError('Saved views are not on this server yet.', 'table_views_unavailable')
  }, [state.status])

  const addTableView = useCallback(async ({ tableKey: key, name, config } = {}) => {
    requireReady()
    const clean = normalizeViewName(name)
    const problem = viewNameProblem(clean)
    if (problem) throw wordsError(problem, 'table_view_invalid')
    const next = writeViewConfig(null, config || {})
    const configProblem = viewConfigProblem(next)
    if (configProblem) throw wordsError(configProblem, 'table_view_invalid')
    const stored = await data.addWorkspaceView({
      id: uuidv4(), table_key: key, name: clean, position: nextViewPosition(rowsRef.current, key), config: next,
    })
    merge([stored])
    return stored
  }, [requireReady, data, merge])

  // The settings save: written only while the view holds `expectRevision`.
  const updateTableView = useCallback(async (id, config, { expectRevision } = {}) => {
    requireReady()
    const before = find(id)
    if (!before) return { status: 'deleted' }
    const next = writeViewConfig(before.config, config)
    const problem = viewConfigProblem(next)
    if (problem) throw wordsError(problem, 'table_view_invalid')
    const res = await data.updateWorkspaceView(id, { config: next }, { expectRevision: expectRevision ?? before.revision })
    if ((res?.status === 'saved' || res?.status === 'changed') && res.row) merge([res.row])
    else if (res?.status === 'deleted') drop(id)
    return res
  }, [requireReady, find, data, merge, drop])

  const renameTableView = useCallback(async (id, name) => {
    requireReady()
    const before = find(id)
    if (!before) return { status: 'deleted' }
    const clean = normalizeViewName(name)
    const problem = viewNameProblem(clean)
    if (problem) throw wordsError(problem, 'table_view_invalid')
    if (clean === before.name) return { status: 'saved', row: before }
    const res = await data.updateWorkspaceView(id, { name: clean })
    if (res?.status === 'saved' && res.row) merge([res.row])
    else if (res?.status === 'deleted') drop(id)
    return res
  }, [requireReady, find, data, merge, drop])

  const deleteTableView = useCallback(async (id) => {
    requireReady()
    const res = await data.deleteWorkspaceView(id)
    if (res?.status === 'removed' || res?.status === 'deleted') drop(id)
    return res
  }, [requireReady, data, drop])

  const reorderTableViews = useCallback(async (key, ids) => {
    requireReady()
    const rows = await data.reorderWorkspaceViews(key, ids)
    merge(rows)
    return rows
  }, [requireReady, data, merge])

  // The last used view, per device.
  const [lastIds, setLastIds] = useState({})
  // After the wait ran out, this visit stays on All: views that land later
  // are there to choose, never applied by themselves under someone's typing.
  const lastViewOf = useCallback((key) => (
    Object.prototype.hasOwnProperty.call(lastIds, key) ? lastIds[key] : (waitedOut ? ALL_VIEW_ID : readLast(workspaceId, key))
  ), [lastIds, workspaceId, waitedOut])
  const setTableViewLast = useCallback((key, viewId) => {
    if (!isViewIdOrAll(viewId)) return Promise.resolve(null)
    setLastIds(m => ({ ...m, [key]: viewId }))
    try { localStorage.setItem(lastKeyOf(workspaceId, key), viewId) } catch { /* kept for this visit only */ }
    return Promise.resolve(null)
  }, [workspaceId])

  const viewDraftOf = useCallback((key) => drafts[key] || null, [drafts])
  const setViewDraft = useCallback((key, draft) => {
    setDrafts(d => (draft ? { ...d, [key]: { ...draft } } : d))
  }, [])

  const views = state.rows
  const viewsOf = useCallback((key) => viewsOfTable(views, key), [views])
  const reload = useCallback(() => setReloads(n => n + 1), [])

  return useMemo(() => ({
    viewsOf, viewDraftOf, setViewDraft,
    addTableView, updateTableView, renameTableView, deleteTableView, reorderTableViews,
    lastViewOf, setTableViewLast,
    // Until the views are read, the table waits rather than flashing All.
    tableViewLast: { status: state.status === 'loading' && !waitedOut ? 'loading' : 'ready' },
    tableViewsAvailable: state.status === 'ready',
    tableViewsError: state.error || null,
    authUserId: userId,
    reloadViews: reload,
  }), [
    viewsOf, viewDraftOf, setViewDraft, addTableView, updateTableView, renameTableView, deleteTableView,
    reorderTableViews, lastViewOf, setTableViewLast, state.status, state.error, userId, reload, waitedOut,
  ])
}
