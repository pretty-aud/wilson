// =============================================================================
// The Clients table's description for the views engine (views/tableViews/):
// its fields, its columns, what can be filtered, sorted and grouped, and how a
// value is read and compared. The Levels and Experiences tables' shape
// (entityTableView.js), with the database's own field names (fields.js).
//
// Filters use the engine's two sets of conditions; no number conditions.
// `created_at` sorts and has no column. The name is the fixed first column.
//
// The two revenue columns are money: the screen hands `revenueOf` only to a
// person who may see some project's money, and without it they are not
// fields at all (no label, no dash). Revenue is per currency, never added
// across currencies; a sort compares a client's first currency's amount.
// =============================================================================

import { CHOICE_OPS, TEXT_OPS } from '../../tools/rabbit_v0.1.0/views/tableViews/tasksTableView'
import { FIELD_LABEL } from '../data/fields'
import { timezoneLabel } from './timezones'

export const CLIENTS_TABLE = 'clients'

/**
 * The table's columns in order, each with its width: in the kit's fixed-layout
 * table a column with none gets no room once the others fill the screen, so
 * the name has its own, and the table scrolls sideways past the window with
 * the name held in place.
 */
export function clientsTableColumns({ revenue = false } = {}) {
  const money = revenue ? [
    { key: 'revenue_total', label: 'Revenue total', width: '152px', numeric: true },
    { key: 'revenue_ytd', label: 'Revenue YTD', width: '152px', numeric: true },
  ] : []
  return [
    { key: 'name', label: FIELD_LABEL.name, width: '240px' },
    { key: 'industry', label: FIELD_LABEL.industry, width: '168px' },
    { key: 'website', label: FIELD_LABEL.website, width: '200px' },
    { key: 'poc_name', label: FIELD_LABEL.poc_name, width: '168px' },
    { key: 'poc_email', label: FIELD_LABEL.poc_email, width: '208px' },
    { key: 'hq_location', label: FIELD_LABEL.hq_location, width: '168px' },
    { key: 'timezone', label: FIELD_LABEL.timezone, width: '216px' },
    { key: 'projects', label: 'Projects', width: '120px', numeric: true },
    ...money,
    { key: 'slack_channels', label: 'Slack channels', width: '168px' },
  ]
}

const ORDER = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' })
const timeOf = (v) => { const t = Date.parse(v || ''); return Number.isFinite(t) ? t : 0 }

/**
 * @param {object} p
 * @param {Array} p.rows               the clients on screen (for the choice filters' values)
 * @param {(row) => number} p.projectsOf  how many projects a client has
 * @param {((row) => { revenueTotal: Array, revenueThisYear: Array })|null} [p.revenueOf]
 *   a client's revenue (the calculations file's clientFigures), for a person who may see money; null: no revenue fields
 */
export function clientsDescription({ rows = [], projectsOf = () => 0, revenueOf = null } = {}) {
  const columns = clientsTableColumns({ revenue: !!revenueOf })
  const firstAmount = (list) => (Array.isArray(list) && list.length ? Number(list[0].amount) || 0 : 0)
  // Amounts are never ranked across currencies (the calculations file's
  // rule): by the first currency's code, then by its amount within it; a
  // client with none first going up.
  const compareMoney = (x, y) => {
    const a = Array.isArray(x) && x.length ? x[0] : null
    const b = Array.isArray(y) && y.length ? y[0] : null
    if (!a || !b) return (a ? 1 : 0) - (b ? 1 : 0)
    return ORDER.compare(String(a.currency), String(b.currency)) || (Number(a.amount) || 0) - (Number(b.amount) || 0)
  }
  const fields = [
    { key: 'name', label: FIELD_LABEL.name, filter: 'text', sortable: true },
    { key: 'industry', label: FIELD_LABEL.industry, filter: 'choice', sortable: true, groupable: true },
    { key: 'website', label: FIELD_LABEL.website, filter: 'text' },
    { key: 'poc_name', label: FIELD_LABEL.poc_name, filter: 'text', sortable: true },
    { key: 'poc_email', label: FIELD_LABEL.poc_email, filter: 'text' },
    { key: 'hq_location', label: FIELD_LABEL.hq_location, filter: 'text', sortable: true, groupable: true },
    { key: 'timezone', label: FIELD_LABEL.timezone, filter: 'choice', sortable: true, groupable: true },
    { key: 'projects', label: 'Projects', sortable: true },
    ...(revenueOf ? [
      { key: 'revenue_total', label: 'Revenue total', sortable: true },
      { key: 'revenue_ytd', label: 'Revenue YTD', sortable: true },
    ] : []),
    { key: 'slack_channels', label: 'Slack channels' },
    { key: 'created_at', label: 'Created', sortable: true, column: false },
  ].map(f => Object.freeze({ column: true, ...f }))
  const byKey = new Map(fields.map(f => [f.key, f]))

  function valuesOf(row, key) {
    if (key === 'projects') return [projectsOf(row)]
    if (key === 'revenue_total' && revenueOf) return [firstAmount(revenueOf(row).revenueTotal)]
    if (key === 'revenue_ytd' && revenueOf) return [firstAmount(revenueOf(row).revenueThisYear)]
    if (key === 'slack_channels') return []
    const v = row?.[key]
    return v == null || v === '' ? [] : [v]
  }

  // Text case ignored, a missing value first going up; projects as numbers.
  function compare(key, a, b) {
    if (key === 'projects') return projectsOf(a) - projectsOf(b)
    if (key === 'revenue_total' && revenueOf) return compareMoney(revenueOf(a).revenueTotal, revenueOf(b).revenueTotal)
    if (key === 'revenue_ytd' && revenueOf) return compareMoney(revenueOf(a).revenueThisYear, revenueOf(b).revenueThisYear)
    if (key === 'created_at') return timeOf(a?.created_at) - timeOf(b?.created_at)
    return ORDER.compare(String(a?.[key] ?? ''), String(b?.[key] ?? ''))
  }

  // A choice filter offers the values in use.
  function options(key) {
    if (key !== 'industry' && key !== 'timezone') return []
    const seen = new Map()
    for (const r of rows) {
      const v = r?.[key]
      if (typeof v === 'string' && v && !seen.has(v)) seen.set(v, key === 'timezone' ? timezoneLabel(v) : v)
    }
    return [...seen.entries()].sort((x, y) => ORDER.compare(x[1], y[1])).map(([value, label]) => ({ value, label }))
  }

  return Object.freeze({
    tableKey: CLIENTS_TABLE,
    fields,
    field: (key) => (typeof key === 'string' && byKey.has(key) ? byKey.get(key) : null),
    columns,
    fieldKeys: columns.map(c => c.key),
    fixed: ['name'],
    leading: [],
    leadingKeys: [],
    filterFields: ['name', 'industry', 'hq_location', 'timezone', 'poc_name', 'poc_email', 'website'].map(k => byKey.get(k)),
    sortFields: fields.filter(f => f.sortable),
    groupFields: fields.filter(f => f.groupable),
    cardFields: [],
    kinds: [],
    filterOps: (def) => (def?.filter === 'text' ? TEXT_OPS : CHOICE_OPS),
    valuesOf,
    compare,
    options,
    hideEmptyDefault: () => true,
    // Its views belong to the company, not to a project.
    viewWords: CLIENT_VIEW_WORDS,
  })
}

export const CLIENT_VIEW_WORDS = Object.freeze({
  everyone: 'everyone who sees the Pipeline',
  cannotWrite: 'Only admins and company managers can save views.',
  gate: 'You can no longer change views here.',
})
