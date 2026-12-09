// =============================================================================
// Pipeline > Clients: the clients table, on WILSON's table-views engine.
//
// A Views button filters, sorts, groups and chooses the columns, and saves a
// view for everyone who sees the Pipeline (admins and company managers save).
// A cell is edited where it sits: the change shows at once, and a refusal puts
// the old value back and says why above the table. A client's name opens its
// side panel. New client adds "Untitled client" and opens it with its name
// ready to type. Admins move a client to the trash (asked first when it still
// has projects), restore it from the Trash list, and have the one-time button
// that makes clients from the names typed on projects.
//
// The rows are what the database lets this person read: the clients of the
// projects they manage, the ones they made, every client for an admin.
//
// Revenue is money. It is asked for only for an admin or someone who holds a
// project's manager seat (the deals they may read: the database decides),
// worked out by the one calculations file, per currency. Anyone else gets no
// revenue column, no sum and no request.
// =============================================================================

import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Filter, Plus, Search, Trash2, X } from 'lucide-react'
import {
  Banner, Button, EmptyState, IconButton, Loading, Row, Switch, Table, Td, Th, Toolbar, useInlineText,
} from '../../ui'
import GatedAction from '../../permissions/GatedAction'
import { usePermissions } from '../../permissions/usePermissions'
import { useTableScreen } from '../../tools/rabbit_v0.1.0/views/tableViews/useTableScreen'
import { TableViewsMenu } from '../../tools/rabbit_v0.1.0/views/tableViews/TableViewsMenu'
import { ViewBar } from '../../tools/rabbit_v0.1.0/views/tableViews/ViewBar'
import { ViewFilterRow } from '../../tools/rabbit_v0.1.0/views/tableViews/ViewFilterRow'
import { clientFigures, pipelineOverview } from '../../../supabase/functions/_shared/pipelineCompute.ts'
import { moneyList } from '../ui/moneyList'
import { usePipelineData } from '../data/PipelineDataContext'
import { useViewerClock } from '../viewerClock'
import { wordsOf } from '../data/errors'
import { FIELD_LABEL, NEW_CLIENT_NAME, SLACK_NOT_CONNECTED_WORDS } from '../data/fields'
import { usePipelineLive, usePipelinePanels } from '../PipelinePanels'
import { Pill } from '../ui/Pill'
import { clientsDescription, CLIENTS_TABLE } from './clientsTableView'
import { useWorkspaceViews } from './useWorkspaceViews'
import { useClientsTab } from './useClientsTab'
import { timezoneLabel, timezoneOptions } from './timezones'
import { TrashedClients } from './TrashedClients'
import { ClientsFromNames } from './ClientsFromNames'

const fold = (s) => String(s ?? '').trim().toLowerCase()
const ORDER = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' })
export const NO_CREATE_REASON = 'Only admins and company managers can add clients.'
const NO_REVENUE = Object.freeze({ revenueTotal: [], revenueThisYear: [] })


/** A name no client on screen has: "Untitled client", then "Untitled client 2", ... */
export function untitledName(rows) {
  const taken = new Set((rows || []).map(r => fold(r?.name)))
  let name = NEW_CLIENT_NAME
  for (let n = 2; taken.has(fold(name)); n++) name = `${NEW_CLIENT_NAME} ${n}`
  return name
}

export default function ClientsView({ shown = true }) {
  const data = usePipelineData()
  const perms = usePermissions()
  const live = usePipelineLive()
  const { openClient } = usePipelinePanels()

  const isAdmin = perms.ready && perms.role === 'admin'
  const mayCreate = perms.ready && typeof perms.can === 'function' && perms.can('project.create')
  const mayChangeViews = perms.ready && (perms.role === 'admin' || perms.role === 'manager')

  // ── The rows, read while shown and again at each live change of a client ──
  const [state, setState] = useState({ status: 'loading', rows: [], counts: {}, error: null })
  const [reloads, setReloads] = useState(0)
  const liveClients = live.clients || 0
  useEffect(() => {
    if (!shown || !perms.ready) return undefined
    let alive = true
    // Her answer: a person who is not an admin counts, for each client, only
    // the projects they manage; an admin counts every one.
    // No list answered is no project managed, never every project.
    const managed = isAdmin ? Promise.resolve(undefined) : data.listMyManagerSeats(perms.userId, perms.workspaceId).then((ids) => (Array.isArray(ids) ? ids : []))
    managed.then((only) => Promise.all([data.listClients(), data.countClientProjects(only)])).then(
      ([rows, counts]) => { if (alive) setState({ status: 'ready', rows, counts, error: null }) },
      (err) => {
        if (!alive) return
        if (err?.code === 'pipeline_unavailable') setState({ status: 'unavailable', rows: [], counts: {}, error: null })
        else setState(s => ({ ...s, status: s.status === 'ready' ? 'ready' : 'failed', error: wordsOf(err) }))
      },
    )
    return () => { alive = false }
  }, [data, shown, reloads, liveClients, perms.ready, isAdmin, perms.userId, perms.workspaceId])
  const rows = state.rows
  const reload = useCallback(() => setReloads(n => n + 1), [])

  const projectsOf = useCallback((row) => state.counts[row?.id] || 0, [state.counts])

  // ── Revenue: money, for an admin or a project's manager only ──
  const [deals, setDeals] = useState({ status: 'none', rows: [], error: null })
  const liveDeals = live.project_deals || 0
  useEffect(() => {
    if (!shown || !perms.ready) return undefined
    let alive = true
    ;(async () => {
      try {
        let mayAsk = isAdmin
        if (!mayAsk) {
          // Not knowing whether they manage a project is not a money failure
          // to show them: no revenue, and no words about it.
          try { mayAsk = (await data.listMyManagerSeats(perms.userId, perms.workspaceId)).length > 0 } catch { mayAsk = false }
        }
        if (!alive) return
        if (!mayAsk) { setDeals({ status: 'none', rows: [], error: null }); return }
        const rows = await data.listPipelineDeals()
        if (alive) setDeals({ status: 'ready', rows, error: null })
      } catch (err) {
        if (!alive) return
        setDeals({ status: err?.code === 'pipeline_unavailable' ? 'none' : 'failed', rows: [], error: wordsOf(err) })
      }
    })()
    return () => { alive = false }
  }, [data, shown, perms.ready, isAdmin, perms.userId, perms.workspaceId, liveDeals, reloads])
  const clock = useViewerClock()
  const figures = useMemo(
    () => (deals.status === 'ready' ? clientFigures(deals.rows, clock) : null),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [deals, clock.timeZone, clock.minute],
  )
  const revenueOf = useMemo(() => (figures ? (row) => figures[row?.id] || NO_REVENUE : null), [figures])
  const description = useMemo(() => clientsDescription({ rows, projectsOf, revenueOf }), [rows, projectsOf, revenueOf])

  // ── The views: the engine's, over the company's own store ──
  const views = useWorkspaceViews({
    tableKey: CLIENTS_TABLE, shown, refreshKey: live.workspace_table_views || 0,
    workspaceId: perms.workspaceId, userId: perms.userId,
  })
  const [search, setSearch] = useState('')
  const tab = useClientsTab()
  const { ask, askDialog, announce, liveRegion, setDropFailure, failureBanner, toast } = tab
  const screen = useTableScreen({
    tab, ctx: views, tableKey: CLIENTS_TABLE, description, rows, canWrite: mayChangeViews,
    toolbarSelector: '.pipe-clients-toolbar', search, layouts: {},
  })
  const { tv, filters, addFilter, updateFilter, removeFilter, activeFilters, sortField, sortDir, setSortField, reverseSort, groupBy, focusViews } = screen
  const [showFilters, setShowFilters] = useState(false)
  const [showTrash, setShowTrash] = useState(false)

  // ── Editing in place: shown at once, put back with the reason on a refusal ──
  const setRow = useCallback((id, f) => setState(s => ({ ...s, rows: s.rows.map(r => (r.id === id ? f(r) : r)) })), [])
  const saveField = useCallback(async (row, key, value) => {
    const before = row[key] ?? null
    const next = value === '' || value == null ? null : value
    if (next === before) return
    setRow(row.id, r => ({ ...r, [key]: next }))
    try {
      const saved = await data.updateClient(row.id, { [key]: next })
      setRow(row.id, () => saved)
      setDropFailure(null)
    } catch (err) {
      setRow(row.id, r => ({ ...r, [key]: before }))
      const words = `${FIELD_LABEL[key]} of ${row.name} was not saved: ${wordsOf(err)}`
      setDropFailure(words)
      announce(words)
    }
  }, [data, setRow, setDropFailure, announce])

  // One client per press: a second click while the first is on its way adds
  // nothing. A name this person cannot see may be taken (a company manager
  // sees only their own clients; names are unique in the company): the next
  // number is tried, a few times.
  const creating = useRef(false)
  async function newClient() {
    if (!mayCreate || creating.current) return
    creating.current = true
    try {
      const taken = [...rows]
      let stored = null
      for (let tries = 1; !stored; tries++) {
        const name = untitledName(taken)
        try {
          stored = await data.createClient({ name })
        } catch (err) {
          if (err?.code !== '23505' || tries >= 10) throw err
          taken.push({ name })
        }
      }
      setState(s => ({ ...s, rows: [...s.rows, stored] }))
      openClient(stored.id, { focusName: true })
    } catch (err) {
      setDropFailure(`The client was not added: ${wordsOf(err)}`)
    } finally {
      creating.current = false
    }
  }

  async function restore(row) {
    try {
      await data.restoreClient(row.id)
      reload()
    } catch (err) {
      setDropFailure(`${row.name} was not restored: ${wordsOf(err)}`)
    }
  }

  // After a trash, focus goes to the next client's name (the row that held
  // the focused button is gone), never to the page.
  const tableRef = useRef(null)
  const focusNext = useRef(null)
  useEffect(() => {
    const id = focusNext.current
    if (!id) return
    focusNext.current = null
    const active = document.activeElement
    if (active && active !== document.body) return
    const names = [...(tableRef.current?.querySelectorAll('.pipe-client-name') || [])]
    ;(names.find(b => b.dataset.clientId === id) || names[names.length - 1])?.focus()
  }, [state.rows])

  async function trash(row) {
    if (!isAdmin) return
    // The count read now: a project linked since the table loaded (from a
    // panel, or by a teammate: a link is not on the live topic) is counted.
    let n = projectsOf(row)
    try { n = (await data.listClientProjects(row.id)).length } catch { /* the table's count */ }
    if (n > 0) {
      const yes = await ask({
        title: `Move ${row.name} to the trash?`,
        body: `${row.name} has ${n === 1 ? 'a project' : `${n} projects`}. ${n === 1 ? 'It keeps' : 'They keep'} the link and the client's name, and the client comes back with ${n === 1 ? 'it' : 'them'} if it is restored within 30 days.`,
        confirm: 'Move to trash',
        danger: true,
      })
      if (!yes) return
    }
    try {
      await data.trashClient(row.id)
      // The next name as drawn (in a grouped table, the groups' order).
      const drawn = groups ? groups.flatMap(g => g.rows) : shownRows
      const at = drawn.findIndex(r => r.id === row.id)
      focusNext.current = (drawn[at + 1] || drawn[at - 1])?.id || null
      setState(s => ({ ...s, rows: s.rows.filter(r => r.id !== row.id) }))
      // Undo is used once: the toast goes with the press.
      const toastId = toast?.push({
        tone: 'info',
        title: `Moved ${row.name} to the trash.`,
        action: <Button size="sm" variant="ghost" onClick={() => { toast.dismiss(toastId); restore(row) }}>Undo</Button>,
      })
    } catch (err) {
      setDropFailure(`${row.name} was not moved to the trash: ${wordsOf(err)}`)
    }
  }

  // ── What the cells offer ──
  const industries = useMemo(() => {
    const set = new Set()
    for (const r of rows) if (r.industry) set.add(r.industry)
    return [...set].sort((a, b) => ORDER.compare(a, b))
  }, [rows])
  const zones = useMemo(() => timezoneOptions(), [])

  // Grouped: one band per value, the rows without one last.
  const groups = useMemo(() => {
    if (!groupBy) return null
    const map = new Map()
    for (const r of screen.processed) {
      const v = description.valuesOf(r, groupBy)[0]
      const key = v == null ? '' : String(v)
      if (!map.has(key)) map.set(key, [])
      map.get(key).push(r)
    }
    const label = (v) => (v === '' ? `No ${String(FIELD_LABEL[groupBy] || groupBy).toLowerCase()}` : groupBy === 'timezone' ? timezoneLabel(v) : v)
    return [...map.entries()]
      .sort(([a], [b]) => (a === '' ? 1 : b === '' ? -1 : ORDER.compare(label(a), label(b))))
      .map(([v, list]) => ({ key: v || '(none)', label: label(v), rows: list }))
  }, [groupBy, screen.processed, description])

  const columns = screen.columns
  const span = columns.length + (isAdmin ? 1 : 0)

  function cellOf(row, key) {
    switch (key) {
      case 'name':
        return (
          <button type="button" className="pipe-client-name" data-client-id={row.id} onClick={() => openClient(row.id)} title={`Open ${row.name}`}>
            {row.name}
          </button>
        )
      case 'industry':
        return (
          <Pill
            value={row.industry || null}
            options={industries.map(v => ({ value: v, label: v }))}
            shownLabel={row.industry || null}
            label={`Industry of ${row.name}`}
            placeholder="—"
            clearLabel="No industry"
            onChange={(v) => saveField(row, 'industry', v)}
            create={{ words: (text) => `Use "${text}"`, onCreate: (text) => saveField(row, 'industry', text) }}
          />
        )
      case 'timezone': {
        // The pill draws its 400-odd zones only when opened, with a search;
        // a select per row drew them all, on every row, at every keystroke.
        const known = zones.some(z => z.value === row.timezone)
        const options = known || !row.timezone ? zones : [{ value: row.timezone, label: row.timezone }, ...zones]
        return (
          <Pill
            value={row.timezone || null}
            options={options}
            label={`Time zone of ${row.name}`}
            placeholder="—"
            clearLabel={row.timezone ? 'No time zone' : null}
            onChange={(v) => saveField(row, 'timezone', v)}
          />
        )
      }
      case 'projects':
        return projectsOf(row)
      case 'revenue_total':
        return moneyList(revenueOf ? revenueOf(row).revenueTotal : [])
      case 'revenue_ytd':
        return moneyList(revenueOf ? revenueOf(row).revenueThisYear : [])
      case 'slack_channels':
        return (
          <span className="pipe-muted" title={SLACK_NOT_CONNECTED_WORDS}>
            <span aria-hidden="true">—</span>
            <span className="sr-only">{SLACK_NOT_CONNECTED_WORDS}</span>
          </span>
        )
      default:
        return <TextCell row={row} field={key} onSave={saveField} />
    }
  }

  function rowOf(row) {
    return (
      <Row key={row.id}>
        {columns.map(c => <Td key={c.key} numeric={!!c.numeric}>{cellOf(row, c.key)}</Td>)}
        {isAdmin && (
          <Td>
            <IconButton size="sm" Icon={Trash2} title={`Move ${row.name} to the trash`} onClick={() => trash(row)} />
          </Td>
        )}
      </Row>
    )
  }

  const head = (
    <Row>
      {columns.map(c => {
        const sortable = !!description.field(c.key)?.sortable
        return (
          <Th
            key={c.key}
            width={c.width}
            numeric={!!c.numeric}
            sort={sortField === c.key ? sortDir : null}
            onSort={sortable ? () => (sortField === c.key ? reverseSort() : setSortField(c.key)) : undefined}
          >
            {c.label}
          </Th>
        )
      })}
      {isAdmin && <Th width="48px"><span className="sr-only">Actions</span></Th>}
    </Row>
  )
  const shownRows = screen.processed
  // The foot row: the count, and the revenue of the clients on screen, per
  // currency, as the calculations file adds the deals up.
  const footRevenue = useMemo(() => {
    if (deals.status !== 'ready') return null
    const ids = new Set(shownRows.map(r => r.id))
    const mine = deals.rows.filter(d => ids.has(d?.projects?.client_id))
    return pipelineOverview({ deals: mine }, clock).headline
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [deals, shownRows, clock.timeZone, clock.minute])
  const foot = (
    <Row>
      {columns.map((c, i) => (
        <Td key={c.key} numeric={!!c.numeric}>
          {i === 0 ? (shownRows.length === 1 ? '1 client' : `${shownRows.length} clients`)
            : c.key === 'revenue_total' && footRevenue ? moneyList(footRevenue.revenueTotal)
              : c.key === 'revenue_ytd' && footRevenue ? moneyList(footRevenue.revenueThisYear) : null}
        </Td>
      ))}
      {isAdmin && <Td />}
    </Row>
  )

  let body
  if (state.status === 'loading') {
    body = <Loading rows={6} columns={6} label="Loading clients" />
  } else if (state.status === 'unavailable') {
    body = <EmptyState title="Clients are not on this server yet." body="They arrive with the next update of your company's database." />
  } else if (state.status === 'failed') {
    body = (
      <Banner tone="danger" action={<Button size="sm" onClick={reload}>Try again</Button>}>
        Clients could not be read: {state.error}
      </Banner>
    )
  } else if (tv.waiting) {
    body = <Loading label="Loading views" />
  } else if (rows.length === 0) {
    body = (
      <EmptyState title="No clients yet" body="Add one, or link a project to a client from its Client field.">
        <GatedAction allowed={mayCreate} reason={NO_CREATE_REASON}>
          <Button size="sm" variant="primary" Icon={Plus} onClick={newClient}>New client</Button>
        </GatedAction>
      </EmptyState>
    )
  } else if (shownRows.length === 0) {
    body = <EmptyState compact title="No clients match the filters" />
  } else {
    body = (
      <Table stickyColumns={1} head={head} foot={foot} className="pipe-clients-table">
        {groups
          ? groups.flatMap(g => [
            <Row key={`group:${g.key}`} className="pipe-group-band">
              <Td colSpan={span}>{g.label} <span className="pipe-muted">· {g.rows.length}</span></Td>
            </Row>,
            ...g.rows.map(rowOf),
          ])
          : shownRows.map(rowOf)}
      </Table>
    )
  }

  return (
    <div className="pipe-clients" ref={tableRef}>
      <Toolbar className="pipe-clients-toolbar" wrap>
        <GatedAction allowed={mayCreate} reason={NO_CREATE_REASON}>
          <Button size="sm" variant="primary" Icon={Plus} onClick={newClient}>New client</Button>
        </GatedAction>
        <TableViewsMenu tv={tv} description={description} ask={ask} announce={announce} onRetry={views.reloadViews} />
        <Button size="sm" variant="ghost" Icon={Filter} aria-pressed={showFilters} onClick={() => setShowFilters(v => !v)}>
          {activeFilters ? `Filter (${activeFilters})` : 'Filter'}
        </Button>
        <span className="pipe-search">
          <Search className="pipe-search-icon" aria-hidden="true" />
          <input
            type="text"
            value={search}
            onChange={e => setSearch(e.target.value)}
            placeholder="Search…"
            aria-label="Search clients"
            className="ui-input pipe-search-input"
            data-size="sm"
          />
          {search && <IconButton size="sm" Icon={X} title="Clear search" onClick={() => setSearch('')} />}
        </span>
        {isAdmin && <Switch checked={showTrash} onChange={setShowTrash} label="Trash" />}
        {isAdmin && <ClientsFromNames onDone={reload} />}
      </Toolbar>

      {showFilters && (
        <div className="pipe-filters">
          {filters.map((f, i) => (
            <ViewFilterRow key={i} row={f} index={i} description={description}
              onChange={(next) => updateFilter(i, next)} onRemove={() => removeFilter(i)} />
          ))}
          <div className="pipe-filter-actions">
            <Button size="sm" Icon={Plus} onClick={addFilter}>Add filter</Button>
            <Button size="sm" variant="ghost" onClick={() => setShowFilters(false)}>Done</Button>
          </div>
        </div>
      )}

      {deals.status === 'failed' && (
        <Banner tone="danger" action={<Button size="sm" onClick={reload}>Try again</Button>}>
          Revenue could not be read: {deals.error}
        </Banner>
      )}
      {state.status === 'ready' && state.error && (
        <Banner tone="danger" action={<Button size="sm" onClick={reload}>Try again</Button>}>
          Clients could not be read again: {state.error}
        </Banner>
      )}
      {failureBanner}
      <ViewBar tv={tv} ask={ask} announce={announce} focusViews={focusViews} />

      <div className="pipe-clients-body">
        {showTrash && isAdmin ? <TrashedClients shown={shown} onRestored={reload} /> : body}
      </div>
      {liveRegion}
      {askDialog}
    </div>
  )
}

/** A text cell: words that become a field on a click; Enter or leaving it saves, Escape puts it back. */
function TextCell({ row, field, onSave }) {
  return useInlineText({
    value: row[field] || '',
    onCommit: (next) => onSave(row, field, next),
    label: `${FIELD_LABEL[field] || field} of ${row.name}`,
    placeholder: '—',
  })
}
