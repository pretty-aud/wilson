// =============================================================================
// historyKinds — how a history entry about a client, a project's commercial
// side or a notes page reads (the assistant's track, build 5). R.A.B.B.I.T.'s
// own kinds keep their labels and lines (editHistoryFormat.js); these add the
// kinds the data contract records: a client and its links, a deal, a payment,
// a project's links, a Slack channel's link and the three notes pages.
//
// A notes page's entry does not print the page twice: it says what the change
// added and removed, by its first line ("+2 more"), so a 100,000-character
// page is one line in the list.
// =============================================================================

import { ENTITY_LABELS, diffLines, snapshotSummary } from '../../tools/rabbit_v0.1.0/components/editHistoryFormat'
import { lineChanges, splitLines } from './notesMerge'

export const NOTES_KINDS = new Set(['project_notes', 'client_notes', 'company_notes'])

/** The kinds a project's History lists, besides the project row itself. */
export const PROJECT_SIDE_KINDS = ['project_deals', 'project_payments', 'project_links', 'project_notes', 'slack_channel_links']
/** The kinds a client's History lists, besides the client row itself. */
export const CLIENT_SIDE_KINDS = ['client_links', 'client_notes', 'slack_channel_links']
/** What the Pipeline's Recent activity reads: clients and projects, and their commercial side. */
export const RECENT_KINDS = ['clients', 'client_links', 'client_notes', 'projects', 'project_deals', 'project_payments', 'project_links', 'project_notes']

const KIND_WORDS = {
  clients: 'client',
  client_links: 'link',
  client_notes: 'notes',
  company_notes: 'company notes',
  project_deals: 'deal',
  project_payments: 'payment',
  project_links: 'link',
  project_notes: 'notes',
  slack_channel_links: 'Slack channel',
}

/** The kind of thing an entry changed, in words; a notes page's kind when it is known. */
export function kindLabel(entityType, pageKind = null) {
  if (NOTES_KINDS.has(entityType) && pageKind === 'memory') return 'AI memory'
  return KIND_WORDS[entityType] || ENTITY_LABELS[entityType] || entityType
}

// A field's name in words, where the contract names it; the rest as stored.
const FIELD_WORDS = {
  title: 'Title',
  description: 'Description',
  status: 'Status',
  start_date: 'Start',
  end_date: 'End',
  sales_stage: 'Stage',
  client_name: 'Client',
  bid_budget: 'Bid budget',
  actual_budget: 'Actual budget',
  award_chance: 'Award chance',
  budget_total: 'Budget',
  amount: 'Amount',
  due: 'Due',
  invoiced_on: 'Invoiced on',
  paid_on: 'Paid on',
  label: 'Label',
  url: 'Address',
  name: 'Name',
  industry: 'Industry',
  website: 'Website',
  poc_name: 'Contact',
  poc_email: 'Contact email',
  hq_location: 'Headquarters',
  timezone: 'Time zone',
  slack_channel_id: 'Slack channel',
}
// Bookkeeping a person does not read: a page's revision and kind, a list's
// order, the client's id (its name changes with it, and says it).
const QUIET_FIELDS = new Set(['revision', 'kind', 'sort_order', 'client_id', 'updated_via'])

const withMore = (line, n) => (n > 1 ? `${line} (+${n - 1} more)` : line)

// Amounts as people write them, in thousands, with both cents when there are
// cents (the currency is the project's, not in the change); an award chance
// in percent. Anything else as it is.
const AMOUNTS = new Set(['bid_budget', 'actual_budget', 'budget_total', 'amount'])
function valueWords(field, value) {
  if (!AMOUNTS.has(field) && field !== 'award_chance') return value
  const n = typeof value === 'number' ? value : typeof value === 'string' && value.trim() !== '' ? Number(value) : NaN
  if (!Number.isFinite(n)) return value
  if (field === 'award_chance') return `${n}%`
  return Number.isInteger(n) ? n.toLocaleString('en-US') : n.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })
}

/** An entry's change lines: a notes page's as what it added and removed. */
export function pipelineLinesOf(entry) {
  if (NOTES_KINDS.has(entry?.entity_type)) {
    if (entry.action !== 'update') return []
    const body = entry.diff?.body
    if (!body || typeof body !== 'object') return []
    const c = lineChanges(body.old, body.new)
    if (!c.added && !c.removed) return []
    return [{
      field: 'Text',
      from: c.firstRemoved ? withMore(c.firstRemoved, c.removed) : '—',
      to: c.firstAdded ? withMore(c.firstAdded, c.added) : '—',
    }]
  }
  return diffLines(entry)
    .filter((l) => !QUIET_FIELDS.has(l.field))
    .map((l) => ({ ...l, from: valueWords(l.field, l.from), to: valueWords(l.field, l.to), field: FIELD_WORDS[l.field] || l.field }))
}

/** A created or deleted row's one line: a notes page by its first line of words. */
export function pipelineSummaryOf(entry) {
  if (!entry || entry.action === 'update') return null
  if (NOTES_KINDS.has(entry.entity_type)) {
    const snap = entry.diff?.new ?? entry.diff?.old
    return splitLines(snap?.body).map((l) => l.trim()).find(Boolean) || null
  }
  return snapshotSummary(entry)
}
