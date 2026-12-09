// =============================================================================
// _shared/pipelineCompute.ts: every figure of the Pipeline, worked out in one
// place.
//
// The Pipeline tab (src/pipeline/), its clients table and side panels, and the
// assistant's sales_overview tool all take their figures from this file, so a
// screen, a brief and an answer cannot disagree. It is pure and runtime
// neutral: no imports, no clock, no network, no storage. Edge Functions load
// it as '../_shared/pipelineCompute.ts'; Vite and Vitest import it from src/.
//
// The rules it keeps:
//   * What the client pays is the BID BUDGET (project_deals.bid_budget).
//   * Money stays in each project's own currency (projects.budget_currency).
//     Every total is per currency. Nothing is converted, and amounts in two
//     currencies are never added together or ranked against each other.
//   * Award chance never changes a figure. It sits beside the bid budget and
//     is never multiplied into it.
//   * Outstanding is what was invoiced and is not yet paid. It is never
//     negative: a payment marked paid before it was invoiced is paid, and it
//     owes nothing.
//   * A project with no stage is not in the pipeline. The Overview leaves it
//     out of every figure, and no figure worked out from the stage counts it.
//   * Quiet means no change for N days, N from 1 to 90 (14 by default). When a
//     project last changed is the database's answer (one gated function: the
//     newest change by a person or the assistant, or, once history has none
//     left, the project row's own last update); this file never reads history.
//   * "Today", "this week" (today through Sunday) and "this year" are taken in
//     the time zone the caller hands in, never the machine's: a call without a
//     time zone is refused.
//   * The file is handed only the rows its caller may read and knows nothing
//     of roles. A project's manager therefore gets the figures of the projects
//     they manage, and every caption built on these figures has to stay true
//     for such a partial view.
//
// Amounts are added in whole cents, so 0.10 + 0.20 is 0.30.
//
// The rows are the data contract's: `project_deals` joined to its project
// (`projects!inner(...)`), `project_payments`, the asker's own `reminders`, and
// each project's last-change time, `{ project_id, last_change_at }`.
// =============================================================================

// ---------------------------------------------------------------------------
// Stages and their groups
// ---------------------------------------------------------------------------

export type Stage = 'discovery' | 'bidding' | 'active' | 'delivered' | 'cancelled'

/** The five stages, in the order every list and the pie show them. */
export const STAGES: readonly Stage[] = Object.freeze(['discovery', 'bidding', 'active', 'delivered', 'cancelled'])

export const STAGE_LABELS: Readonly<Record<Stage, string>> = Object.freeze({
  discovery: 'Discovery',
  bidding: 'Bidding',
  active: 'Active',
  delivered: 'Delivered',
  cancelled: 'Cancelled',
})

export type StageGroup = 'pipeline' | 'awarded' | 'current'

/**
 * pipeline: the open bids (the bid pipeline figure; award chance is shown only
 * here). awarded: what counts as revenue. current: the open work, which can go
 * quiet. A cancelled project, or one with no stage, is in none of them.
 */
export const STAGE_GROUPS: Readonly<Record<StageGroup, readonly Stage[]>> = Object.freeze({
  pipeline: Object.freeze(['discovery', 'bidding'] as Stage[]),
  awarded: Object.freeze(['active', 'delivered'] as Stage[]),
  current: Object.freeze(['discovery', 'bidding', 'active'] as Stage[]),
})

function asStage(v: unknown): Stage | null {
  return typeof v === 'string' && (STAGES as readonly string[]).includes(v) ? (v as Stage) : null
}

/** Whether a stage belongs to a group. No stage, or an unknown one, belongs to none. */
export function inStageGroup(stage: unknown, group: StageGroup): boolean {
  const s = asStage(stage)
  return s !== null && STAGE_GROUPS[group].includes(s)
}

// ---------------------------------------------------------------------------
// Quiet days
// ---------------------------------------------------------------------------

/** The quiet-days setting: whole days from 1 to 90 (her answer: the setting stops at 90), 14 by default. */
export const QUIET_DAYS: Readonly<{ min: number; max: number; default: number }> = Object.freeze({ min: 1, max: 90, default: 14 })

/** A stored or typed quiet-days value as the figures use it: whole days, held between 1 and 90; anything unreadable is the default. */
export function clampQuietDays(v: unknown): number {
  const n = typeof v === 'number' ? v : typeof v === 'string' && v.trim() !== '' ? Number(v) : NaN
  if (!Number.isFinite(n)) return QUIET_DAYS.default
  return Math.min(QUIET_DAYS.max, Math.max(QUIET_DAYS.min, Math.floor(n)))
}

// ---------------------------------------------------------------------------
// Days, instants and the time zone
// ---------------------------------------------------------------------------

/** When "now" is, and the time zone (an IANA name such as 'Europe/London') that today, this week and this year are read in. */
export type Clock = { now: Date | string | number; timeZone: string }

const MS_PER_DAY = 86_400_000
const DAY_RE = /^(\d{4})-(\d{2})-(\d{2})$/

/** A calendar date 'YYYY-MM-DD', or null for anything else (a timestamp is not a date). */
function asDay(v: unknown): string | null {
  if (typeof v !== 'string') return null
  const m = DAY_RE.exec(v)
  if (!m) return null
  const y = Number(m[1])
  const mo = Number(m[2])
  const d = Number(m[3])
  const back = new Date(Date.UTC(y, mo - 1, d))
  if (back.getUTCFullYear() !== y || back.getUTCMonth() !== mo - 1 || back.getUTCDate() !== d) return null
  return v
}

// Calendar arithmetic is done on UTC midnights, where no day is 23 or 25 hours long.
function dayMs(d: string): number {
  return Date.UTC(Number(d.slice(0, 4)), Number(d.slice(5, 7)) - 1, Number(d.slice(8, 10)))
}

function addDays(d: string, n: number): string {
  return new Date(dayMs(d) + n * MS_PER_DAY).toISOString().slice(0, 10)
}

/** The Sunday that ends the week of `d` (weeks run Monday to Sunday); a Sunday is its own. */
function weekEndOf(d: string): string {
  const weekday = new Date(dayMs(d)).getUTCDay() // 0 is Sunday
  return addDays(d, (7 - weekday) % 7)
}

// The range a Date can hold, either side of 1970.
const MAX_INSTANT_MS = 8.64e15
// A time of day with no Z and no offset would be read in the machine's own
// zone: such a string is not taken as a time at all.
const DATE_TIME_RE = /^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}/
const ZONE_RE = /(?:[zZ]|[+-]\d{2}(?::?\d{2})?)$/

function instantMs(v: unknown): number | null {
  let t: number
  if (v instanceof Date) t = v.getTime()
  else if (typeof v === 'number') t = v
  else if (typeof v === 'string' && DATE_TIME_RE.test(v.trim()) && ZONE_RE.test(v.trim())) t = Date.parse(v.trim())
  else return null
  return Number.isFinite(t) && Math.abs(t) <= MAX_INSTANT_MS ? t : null
}

const DAY_FORMATS = new Map<string, Intl.DateTimeFormat>()

/** The calendar date an instant falls on in a time zone. */
function dayIn(ms: number, timeZone: string): string {
  let format = DAY_FORMATS.get(timeZone)
  if (!format) {
    format = new Intl.DateTimeFormat('en-US', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' })
    DAY_FORMATS.set(timeZone, format)
  }
  let y = ''
  let m = ''
  let d = ''
  for (const part of format.formatToParts(ms)) {
    if (part.type === 'year') y = part.value
    else if (part.type === 'month') m = part.value
    else if (part.type === 'day') d = part.value
  }
  return `${y.padStart(4, '0')}-${m}-${d}`
}

type Now = { ms: number; today: string; timeZone: string }

function readClock(clock: Clock): Now {
  if (!clock || typeof clock !== 'object') throw new TypeError('pipelineCompute: a clock { now, timeZone } is required')
  const timeZone = clock.timeZone
  if (typeof timeZone !== 'string' || timeZone.trim() === '') {
    throw new RangeError("pipelineCompute: a time zone is required; the machine's own is never used")
  }
  const ms = instantMs(clock.now)
  if (ms === null) throw new RangeError('pipelineCompute: clock.now is not a time')
  return { ms, today: dayIn(ms, timeZone), timeZone }
}

/** The date of a timestamp (a reminder's due time, a row's creation) in the asker's time zone. */
function localDay(v: unknown, now: Now): string | null {
  const ms = instantMs(v)
  return ms === null ? null : dayIn(ms, now.timeZone)
}

// ---------------------------------------------------------------------------
// Money
// ---------------------------------------------------------------------------

/** An amount in one currency. Figures are lists of these, one per currency, never one number. */
export type MoneyTotal = { currency: string; amount: number }

// The column default of projects.budget_currency, and what the app shows for a project with none.
const DEFAULT_CURRENCY = 'USD'

function currencyOf(v: unknown): string {
  const s = typeof v === 'string' ? v.trim().toUpperCase() : ''
  return s || DEFAULT_CURRENCY
}

/** Whole cents, or null for no amount. The database keeps amounts at 0 or more with two decimals; anything else is no amount. */
function cents(v: unknown): number | null {
  let n: number
  if (typeof v === 'number') n = v
  else if (typeof v === 'string' && v.trim() !== '') n = Number(v)
  else return null
  if (!Number.isFinite(n) || n < 0) return null
  return Math.round(n * 100)
}

function money(v: unknown): number | null {
  const c = cents(v)
  return c === null ? null : c / 100
}

function chance(v: unknown): number | null {
  const n = typeof v === 'number' ? v : typeof v === 'string' && v.trim() !== '' ? Number(v) : NaN
  return Number.isFinite(n) && n >= 0 && n <= 100 ? Math.round(n) : null
}

function compareText(a: string, b: string): number {
  return a.localeCompare(b, 'en', { sensitivity: 'base' }) || (a < b ? -1 : a > b ? 1 : 0)
}

function rankIn(order: readonly string[], key: string): number {
  const i = order.indexOf(key)
  return i === -1 ? order.length : i
}

/** Running totals per currency, in cents. */
function addTo(totals: Map<string, number>, currency: string, c: number): void {
  totals.set(currency, (totals.get(currency) ?? 0) + c)
}

function listTotals(totals: Map<string, number>, order: readonly string[]): MoneyTotal[] {
  return [...totals.keys()]
    .sort((a, b) => rankIn(order, a) - rankIn(order, b) || compareText(a, b))
    .map((currency) => ({ currency, amount: (totals.get(currency) ?? 0) / 100 }))
}

/** The currencies of a set of projects, the one most of them use first, then by code. */
function currencyOrder(rows: readonly PipelineRow[]): string[] {
  const counts = new Map<string, number>()
  for (const r of rows) counts.set(r.currency, (counts.get(r.currency) ?? 0) + 1)
  return [...counts.keys()].sort((a, b) => (counts.get(b) ?? 0) - (counts.get(a) ?? 0) || compareText(a, b))
}

/** How much the actual budget passes the bid budget, or null when it does not (or either is missing). */
export function overBy(bidBudget: unknown, actualBudget: unknown): number | null {
  const bid = cents(bidBudget)
  const actual = cents(actualBudget)
  if (bid === null || actual === null || actual <= bid) return null
  return (actual - bid) / 100
}

// ---------------------------------------------------------------------------
// Rows
// ---------------------------------------------------------------------------

/** A project in the shape every figure reads: the project's columns and its deal's, side by side. */
export type PipelineRow = {
  project_id: string
  title: string
  sales_stage: Stage | null
  status: string | null
  project_type: string | null
  client_id: string | null
  client_name: string | null
  /** projects.budget_currency, upper case; USD when the project has none. */
  currency: string
  start_date: string | null
  end_date: string | null
  /** When the project was created: it places a project with no start date in a period of the pie. */
  created_at: string | null
  bid_budget: number | null
  actual_budget: number | null
  award_chance: number | null
}

type Rec = Record<string, unknown>

function isRec(v: unknown): v is Rec {
  return typeof v === 'object' && v !== null && !Array.isArray(v)
}

function text(v: unknown): string | null {
  return typeof v === 'string' && v.trim() !== '' ? v : null
}

/**
 * The rows of the data contract's Pipeline read, made plain. Takes
 * `project_deals` rows with their project embedded (`projects`, an object or a
 * one-row list), or rows that already carry the project's columns themselves
 * (a PipelineRow is returned as it was). A row with no readable project is
 * left out, and so is a project in the Trash when the row carries its
 * `deleted_at` (a person's read never returns one: the database's read rule
 * hides them; a read made by the server must select `deleted_at` for this to
 * hold). Safe to call twice.
 */
export function toPipelineRows(input: unknown): PipelineRow[] {
  const out: PipelineRow[] = []
  const seen = new Set<string>()
  for (const r of listOf(input)) {
    if (!isRec(r)) continue
    let p: Rec | null
    if (!('projects' in r)) p = r
    else if (Array.isArray(r.projects)) p = isRec(r.projects[0]) ? r.projects[0] : null
    else p = isRec(r.projects) ? r.projects : null
    if (!p) continue
    const projectId = text(r.project_id) ?? text(p.id)
    if (!projectId || seen.has(projectId) || p.deleted_at != null) continue
    seen.add(projectId)
    out.push({
      project_id: projectId,
      title: typeof p.title === 'string' ? p.title : '',
      sales_stage: asStage(p.sales_stage),
      status: text(p.status),
      project_type: text(p.project_type),
      client_id: text(p.client_id),
      client_name: text(p.client_name),
      currency: currencyOf(p.budget_currency ?? p.currency),
      start_date: asDay(p.start_date),
      end_date: asDay(p.end_date),
      created_at: text(p.created_at),
      bid_budget: money(r.bid_budget),
      actual_budget: money(r.actual_budget),
      award_chance: chance(r.award_chance),
    })
  }
  return out
}

function titleOf(r: PipelineRow): string {
  return r.title.trim() || 'Untitled project'
}

/** The projects in the pipeline: those with a stage. */
function staged(rows: readonly PipelineRow[]): PipelineRow[] {
  return rows.filter((r) => r.sales_stage !== null)
}

// ---------------------------------------------------------------------------
// Payments
// ---------------------------------------------------------------------------

/** A row of project_payments. Its currency is its project's. */
export type PaymentRow = {
  id?: string | null
  project_id?: string | null
  label?: string | null
  amount?: number | string | null
  due?: string | null
  invoiced_on?: string | null
  paid_on?: string | null
  sort_order?: number | null
}

type Pay = {
  id: string | null
  project_id: string | null
  label: string
  cents: number
  due: string | null
  /** Invoiced and paid count from their day on: a date still to come is not done yet. */
  invoiced: boolean
  paid: boolean
}

function listOf(input: unknown): readonly unknown[] {
  return Array.isArray(input) ? input : []
}

function toPay(r: unknown, today: string): Pay | null {
  if (!isRec(r)) return null
  const invoicedOn = asDay(r.invoiced_on)
  const paidOn = asDay(r.paid_on)
  return {
    id: text(r.id),
    project_id: text(r.project_id),
    label: typeof r.label === 'string' ? r.label.trim() : '',
    cents: cents(r.amount) ?? 0,
    due: asDay(r.due),
    invoiced: invoicedOn !== null && invoicedOn <= today,
    paid: paidOn !== null && paidOn <= today,
  }
}

/** The payments, each once (a row repeated under its id counts once). */
function toPays(input: unknown, today: string): Pay[] {
  const out: Pay[] = []
  const seen = new Set<string>()
  for (const r of listOf(input)) {
    const p = toPay(r, today)
    if (!p) continue
    if (p.id !== null) {
      if (seen.has(p.id)) continue
      seen.add(p.id)
    }
    out.push(p)
  }
  return out
}

/** Unpaid, with a due date before today. Invoiced or not. */
function isOverdue(p: Pay, today: string): boolean {
  return !p.paid && p.due !== null && p.due < today
}

export type PaymentState = 'paid' | 'overdue' | 'invoiced' | 'scheduled'

/** One payment's state. Paid wins over everything; then overdue; then invoiced; otherwise scheduled. */
export function paymentState(payment: PaymentRow, clock: Clock): PaymentState {
  const today = readClock(clock).today
  const p = toPay(payment, today)
  if (!p) return 'scheduled'
  if (p.paid) return 'paid'
  if (isOverdue(p, today)) return 'overdue'
  return p.invoiced ? 'invoiced' : 'scheduled'
}

/**
 * The totals of ONE project's payments, in that project's currency (rows of
 * two projects are refused: their currencies may differ).
 * scheduled = every payment; invoiced = those invoiced on or before today;
 * paid = those paid on or before today; outstanding = invoiced and not paid
 * (never negative); notInvoiced = neither invoiced nor paid. So scheduled =
 * paid + outstanding + notInvoiced. overdue = unpaid with a due date before
 * today.
 */
export type PaymentTotals = {
  scheduled: number
  invoiced: number
  paid: number
  outstanding: number
  notInvoiced: number
  overdue: number
  overdueCount: number
}

export function paymentTotals(payments: readonly PaymentRow[] | null | undefined, clock: Clock): PaymentTotals {
  const today = readClock(clock).today
  const pays = toPays(payments, today)
  if (new Set(pays.map((p) => p.project_id).filter((id) => id !== null)).size > 1) {
    throw new RangeError("pipelineCompute: paymentTotals adds up one project's payments, and these belong to several")
  }
  const c = { scheduled: 0, invoiced: 0, paid: 0, outstanding: 0, notInvoiced: 0, overdue: 0, overdueCount: 0 }
  for (const p of pays) {
    c.scheduled += p.cents
    if (p.invoiced) c.invoiced += p.cents
    if (p.paid) c.paid += p.cents
    if (p.invoiced && !p.paid) c.outstanding += p.cents
    if (!p.invoiced && !p.paid) c.notInvoiced += p.cents
    if (isOverdue(p, today)) {
      c.overdue += p.cents
      c.overdueCount += 1
    }
  }
  return {
    scheduled: c.scheduled / 100,
    invoiced: c.invoiced / 100,
    paid: c.paid / 100,
    outstanding: c.outstanding / 100,
    notInvoiced: c.notInvoiced / 100,
    overdue: c.overdue / 100,
    overdueCount: c.overdueCount,
  }
}

// Every figure reaches payments through a project among the rows, so a payment
// whose project is not there (no stage, in the Trash, or not the asker's to
// read) counts nowhere.
function paysByProject(pays: readonly Pay[]): Map<string, Pay[]> {
  const by = new Map<string, Pay[]>()
  for (const p of pays) {
    if (p.project_id === null) continue
    const list = by.get(p.project_id)
    if (list) list.push(p)
    else by.set(p.project_id, [p])
  }
  return by
}

// ---------------------------------------------------------------------------
// The headline figures
// ---------------------------------------------------------------------------

export type Headline = {
  /** Projects in the pipeline (with a stage), whatever the stage. */
  projectCount: number
  /** Projects at stage Active. */
  activeCount: number
  /** Projects in Discovery or Bidding. */
  openBidCount: number
  /** The bid budgets of the open bids, in full: award chance changes nothing. */
  bidPipeline: MoneyTotal[]
  /** The bid budgets of the Active and Delivered projects. */
  revenueTotal: MoneyTotal[]
  /** The same, for the projects whose start date falls in this calendar year. No start date, not counted. */
  revenueThisYear: MoneyTotal[]
  /** The payment figures cover every project in the pipeline, whatever its stage. */
  scheduled: MoneyTotal[]
  invoiced: MoneyTotal[]
  paid: MoneyTotal[]
  /** Invoiced and not yet paid. Never negative. */
  outstanding: MoneyTotal[]
  /** Unpaid payments with a due date before today, invoiced or not. */
  overdue: MoneyTotal[]
  overdueCount: number
}

function headlineOf(rows: readonly PipelineRow[], pays: Map<string, Pay[]>, now: Now, order: readonly string[]): Headline {
  const year = now.today.slice(0, 4)
  const bid = new Map<string, number>()
  const revenue = new Map<string, number>()
  const revenueYear = new Map<string, number>()
  const scheduled = new Map<string, number>()
  const invoiced = new Map<string, number>()
  const paid = new Map<string, number>()
  const outstanding = new Map<string, number>()
  const overdue = new Map<string, number>()
  let activeCount = 0
  let openBidCount = 0
  let overdueCount = 0
  for (const r of rows) {
    const c = cents(r.bid_budget)
    if (r.sales_stage === 'active') activeCount += 1
    if (inStageGroup(r.sales_stage, 'pipeline')) {
      openBidCount += 1
      if (c !== null) addTo(bid, r.currency, c)
    }
    if (inStageGroup(r.sales_stage, 'awarded') && c !== null) {
      addTo(revenue, r.currency, c)
      if (r.start_date !== null && r.start_date.slice(0, 4) === year) addTo(revenueYear, r.currency, c)
    }
    for (const p of pays.get(r.project_id) ?? []) {
      addTo(scheduled, r.currency, p.cents)
      if (p.invoiced) addTo(invoiced, r.currency, p.cents)
      if (p.paid) addTo(paid, r.currency, p.cents)
      if (p.invoiced && !p.paid) addTo(outstanding, r.currency, p.cents)
      if (isOverdue(p, now.today)) {
        addTo(overdue, r.currency, p.cents)
        overdueCount += 1
      }
    }
  }
  return {
    projectCount: rows.length,
    activeCount,
    openBidCount,
    bidPipeline: listTotals(bid, order),
    revenueTotal: listTotals(revenue, order),
    revenueThisYear: listTotals(revenueYear, order),
    scheduled: listTotals(scheduled, order),
    invoiced: listTotals(invoiced, order),
    paid: listTotals(paid, order),
    outstanding: listTotals(outstanding, order),
    overdue: listTotals(overdue, order),
    overdueCount,
  }
}

// ---------------------------------------------------------------------------
// This week
// ---------------------------------------------------------------------------

/** A reminder of the asker's own (the database gives a person only theirs). */
export type ReminderRow = {
  id?: string | null
  body?: string | null
  due_at?: string | null
  done_at?: string | null
  project_id?: string | null
  client_id?: string | null
}

export type AgendaItem = {
  kind: 'start' | 'end' | 'payment' | 'reminder'
  /** The day it falls on, in the asker's time zone. */
  date: string
  /** Before today. Only unpaid payments and open reminders can be. */
  overdue: boolean
  text: string
  project_id: string | null
  client_id: string | null
  /** The project's title, when the item belongs to a project in the rows. */
  title: string | null
  amount: number | null
  currency: string | null
  payment_id: string | null
  reminder_id: string | null
}

const AGENDA_KIND_ORDER: readonly AgendaItem['kind'][] = ['start', 'end', 'payment', 'reminder']

/**
 * Today through Sunday: the starts and ends of projects that are not
 * cancelled; their unpaid payments due by Sunday, earlier ones included and
 * marked overdue; a cancelled project's overdue payments (still owed, and
 * counted on the Outstanding tile); and the asker's open reminders due by
 * Sunday, earlier ones marked overdue.
 */
function weekOf(rows: readonly PipelineRow[], pays: Map<string, Pay[]>, reminders: readonly unknown[], now: Now): AgendaItem[] {
  const today = now.today
  const end = weekEndOf(today)
  const items: AgendaItem[] = []
  const byId = new Map<string, PipelineRow>()
  for (const r of rows) byId.set(r.project_id, r)
  const base = { overdue: false, client_id: null, amount: null, currency: null, payment_id: null, reminder_id: null }
  for (const r of rows) {
    const cancelled = r.sales_stage === 'cancelled'
    const title = titleOf(r)
    if (!cancelled && r.start_date !== null && r.start_date >= today && r.start_date <= end) {
      items.push({ ...base, kind: 'start', date: r.start_date, text: `${title} starts`, project_id: r.project_id, client_id: r.client_id, title })
    }
    if (!cancelled && r.end_date !== null && r.end_date >= today && r.end_date <= end) {
      items.push({ ...base, kind: 'end', date: r.end_date, text: `${title} ends`, project_id: r.project_id, client_id: r.client_id, title })
    }
    for (const p of pays.get(r.project_id) ?? []) {
      if (p.paid || p.due === null || p.due > end || (cancelled && !isOverdue(p, today))) continue
      items.push({
        ...base,
        kind: 'payment',
        date: p.due,
        overdue: p.due < today,
        text: `${title}: ${p.label || 'payment'} due`,
        project_id: r.project_id,
        client_id: r.client_id,
        title,
        amount: p.cents / 100,
        currency: r.currency,
        payment_id: p.id,
      })
    }
  }
  const seen = new Set<string>()
  for (const rem of reminders) {
    if (!isRec(rem) || rem.done_at != null) continue
    const day = localDay(rem.due_at, now)
    if (day === null || day > end) continue
    const id = text(rem.id)
    if (id !== null) {
      if (seen.has(id)) continue
      seen.add(id)
    }
    const projectId = text(rem.project_id)
    const project = projectId !== null ? byId.get(projectId) : undefined
    items.push({
      ...base,
      kind: 'reminder',
      date: day,
      overdue: day < today,
      text: (typeof rem.body === 'string' && rem.body.trim()) || 'Reminder',
      project_id: projectId,
      client_id: text(rem.client_id),
      title: project ? titleOf(project) : null,
      reminder_id: id,
    })
  }
  return items.sort((a, b) =>
    (a.date < b.date ? -1 : a.date > b.date ? 1 : 0) ||
    AGENDA_KIND_ORDER.indexOf(a.kind) - AGENDA_KIND_ORDER.indexOf(b.kind) ||
    compareText(a.text, b.text))
}

// ---------------------------------------------------------------------------
// The bid pipeline list
// ---------------------------------------------------------------------------

/** The open bids, largest bid budget first within each currency (the currency most projects use first); no bid budget last. */
function bidsOf(rows: readonly PipelineRow[], order: readonly string[]): PipelineRow[] {
  return rows
    .filter((r) => inStageGroup(r.sales_stage, 'pipeline'))
    .sort((a, b) =>
      rankIn(order, a.currency) - rankIn(order, b.currency) ||
      (a.bid_budget === null ? 1 : 0) - (b.bid_budget === null ? 1 : 0) ||
      (b.bid_budget ?? 0) - (a.bid_budget ?? 0) ||
      compareText(titleOf(a), titleOf(b)) ||
      compareText(a.project_id, b.project_id))
}

// ---------------------------------------------------------------------------
// Quiet projects
// ---------------------------------------------------------------------------

/** When a project last changed, as the database answers it (a change the scheduler made is not counted there). */
export type LastChangeRow = { project_id?: string | null; last_change_at?: string | null }

export type QuietItem = {
  project_id: string
  title: string
  sales_stage: Stage
  last_change_at: string
  /** Whole days (24-hour periods) since that change. */
  days: number
}

/**
 * Projects in Discovery, Bidding or Active with no change for `days` days or
 * more, longest quiet first. The last-change times come from the database; a
 * project it gave no time for is not judged, never taken for quiet.
 */
function quietOf(rows: readonly PipelineRow[], lastChanges: unknown, days: number, now: Now): QuietItem[] {
  const last = new Map<string, { ms: number; at: string }>()
  for (const h of listOf(lastChanges)) {
    if (!isRec(h)) continue
    const projectId = text(h.project_id)
    const at = text(h.last_change_at)
    const ms = instantMs(at)
    if (projectId === null || at === null || ms === null) continue
    const seen = last.get(projectId)
    if (!seen || ms > seen.ms) last.set(projectId, { ms, at })
  }
  const items: QuietItem[] = []
  for (const r of rows) {
    if (!inStageGroup(r.sales_stage, 'current')) continue
    const change = last.get(r.project_id)
    if (!change) continue
    const quietFor = Math.floor((now.ms - change.ms) / MS_PER_DAY)
    if (quietFor < days) continue
    items.push({ project_id: r.project_id, title: titleOf(r), sales_stage: r.sales_stage as Stage, last_change_at: change.at, days: quietFor })
  }
  return items.sort((a, b) => b.days - a.days || compareText(a.title, b.title) || compareText(a.project_id, b.project_id))
}

// ---------------------------------------------------------------------------
// Next steps, worked out from the data
// ---------------------------------------------------------------------------

export type NextStep = {
  kind: 'late' | 'invoice' | 'end' | 'start' | 'bill' | 'fill'
  project_id: string
  title: string
  text: string
  amount: number | null
  currency: string
  date: string | null
  overdue: boolean
  payment_id: string | null
}

const STEP_KIND_ORDER: readonly NextStep['kind'][] = ['late', 'invoice', 'end', 'start', 'bill', 'fill']

// How far ahead an uninvoiced payment asks to be invoiced.
const INVOICE_AHEAD_DAYS = 14

function joinWords(words: readonly string[]): string {
  return words.length < 2 ? words.join('') : `${words.slice(0, -1).join(', ')} and ${words[words.length - 1]}`
}

/**
 * The next steps the data itself asks for, before the assistant writes its
 * own. A cancelled project asks only for its late payments (still owed, and
 * counted on the Outstanding tile). Per project:
 *   late / invoice  an unpaid payment that is late, or due within 14 days and
 *                   not yet invoiced: "Chase <label>" once invoiced,
 *                   "Invoice <label>" before;
 *   end             Active, and its end date has passed;
 *   start           Discovery or Bidding, and its start date has passed;
 *   bill            Delivered, and payments are scheduled for less than its
 *                   bid budget;
 *   fill            Discovery, Bidding or Active, and something is missing.
 */
function nextStepsOf(rows: readonly PipelineRow[], pays: Map<string, Pay[]>, now: Now): NextStep[] {
  const today = now.today
  const horizon = addDays(today, INVOICE_AHEAD_DAYS)
  const steps: NextStep[] = []
  for (const r of rows) {
    if (r.sales_stage === null) continue
    const cancelled = r.sales_stage === 'cancelled'
    const title = titleOf(r)
    const base = { project_id: r.project_id, title, currency: r.currency, amount: null, date: null, overdue: false, payment_id: null }
    const list = pays.get(r.project_id) ?? []
    let scheduled = 0
    for (const p of list) scheduled += p.cents
    for (const p of list) {
      if (p.paid || p.due === null || p.due > horizon) continue
      const late = p.due < today
      if ((p.invoiced || cancelled) && !late) continue
      steps.push({
        ...base,
        kind: late ? 'late' : 'invoice',
        text: `${p.invoiced ? 'Chase' : 'Invoice'} ${p.label || 'payment'}`,
        amount: p.cents / 100,
        date: p.due,
        overdue: late,
        payment_id: p.id,
      })
    }
    if (r.sales_stage === 'active' && r.end_date !== null && r.end_date < today) {
      steps.push({ ...base, kind: 'end', text: 'Mark delivered or move the end date', date: r.end_date })
    }
    if (inStageGroup(r.sales_stage, 'pipeline') && r.start_date !== null && r.start_date < today) {
      steps.push({ ...base, kind: 'start', text: 'Start date passed: update the stage or the date', date: r.start_date })
    }
    const bid = cents(r.bid_budget)
    if (r.sales_stage === 'delivered' && bid !== null && bid > scheduled) {
      steps.push({ ...base, kind: 'bill', text: 'Schedule the rest of the bid budget', amount: (bid - scheduled) / 100 })
    }
    if (inStageGroup(r.sales_stage, 'current')) {
      const missing: string[] = []
      if (r.client_id === null) missing.push('a client')
      if (bid === null || bid === 0) missing.push('a bid budget')
      if (inStageGroup(r.sales_stage, 'pipeline') && r.award_chance === null) missing.push('an award chance')
      if (r.sales_stage === 'active' && r.end_date === null) missing.push('an end date')
      if (r.sales_stage === 'active' && bid !== null && bid > 0 && scheduled === 0) missing.push('a payment schedule')
      if (missing.length > 0) steps.push({ ...base, kind: 'fill', text: `Add ${joinWords(missing)}` })
    }
  }
  return steps.sort((a, b) =>
    STEP_KIND_ORDER.indexOf(a.kind) - STEP_KIND_ORDER.indexOf(b.kind) ||
    ((a.date ?? '') < (b.date ?? '') ? -1 : (a.date ?? '') > (b.date ?? '') ? 1 : 0) ||
    compareText(a.title, b.title) ||
    compareText(a.project_id, b.project_id))
}

// ---------------------------------------------------------------------------
// The Overview, in one call
// ---------------------------------------------------------------------------

export type PipelineInput = {
  /** project_deals rows with their project embedded (the contract's Pipeline read), or PipelineRows. */
  deals: readonly unknown[] | null | undefined
  /** project_payments rows of those projects. */
  payments?: readonly PaymentRow[] | null
  /** The asker's own reminders. */
  reminders?: readonly ReminderRow[] | null
  /** Each project's last-change time, from the database's gated function (project_last_activity). */
  lastChanges?: readonly LastChangeRow[] | null
  /** workspace_assistant_settings.quiet_days. */
  quietDays?: unknown
}

export type PipelineOverview = {
  /** Today, and the Sunday that ends this week, in the asker's time zone. */
  today: string
  weekEnd: string
  /** The currencies of the projects in the pipeline, the one most of them use first. */
  currencies: string[]
  /** The projects in the pipeline (those with a stage), as the figures read them. */
  rows: PipelineRow[]
  headline: Headline
  week: AgendaItem[]
  bids: PipelineRow[]
  quiet: { days: number; items: QuietItem[] }
  nextSteps: NextStep[]
}

/** Every figure of the Overview except the pie, which follows the split and period a person picks (pieBreakdown). */
export function pipelineOverview(input: PipelineInput, clock: Clock): PipelineOverview {
  const now = readClock(clock)
  const rows = staged(toPipelineRows(input?.deals))
  const order = currencyOrder(rows)
  const pays = paysByProject(toPays(input?.payments, now.today))
  const days = clampQuietDays(input?.quietDays)
  return {
    today: now.today,
    weekEnd: weekEndOf(now.today),
    currencies: order,
    rows,
    headline: headlineOf(rows, pays, now, order),
    week: weekOf(rows, pays, listOf(input?.reminders), now),
    bids: bidsOf(rows, order),
    quiet: { days, items: quietOf(rows, input?.lastChanges, days, now) },
    nextSteps: nextStepsOf(rows, pays, now),
  }
}

// ---------------------------------------------------------------------------
// The pie
// ---------------------------------------------------------------------------

export type PieSplit = 'stage' | 'type' | 'current'
export type PiePeriod = 'year' | 'ytd' | 'quarter'
export const PIE_SPLITS: readonly PieSplit[] = Object.freeze(['stage', 'type', 'current'] as PieSplit[])
export const PIE_PERIODS: readonly PiePeriod[] = Object.freeze(['year', 'ytd', 'quarter'] as PiePeriod[])

export type PieSlice = {
  key: string
  label: string
  count: number
  /** Its share of the period's projects in whole percents; the slices' shares add up to 100. */
  percent: number
  /** The bid budgets of the slice's projects, per currency. */
  money: MoneyTotal[]
  /** The stage the slice stands for, when the split is by stage. */
  stage: Stage | null
  /** The slice that gathers what did not fit. */
  other: boolean
}

/** Whole percents of a total that add up to 100: each rounded down, then the largest remainders take the rest. */
function wholePercents(counts: readonly number[], total: number): number[] {
  if (total <= 0) return counts.map(() => 0)
  const exact = counts.map((c) => (100 * c) / total)
  const out = exact.map((x) => Math.floor(x))
  let left = 100 - out.reduce((a, b) => a + b, 0)
  const byRemainder = exact.map((x, i) => ({ i, rest: x - Math.floor(x) })).sort((a, b) => b.rest - a.rest || a.i - b.i)
  for (const { i } of byRemainder) {
    if (left <= 0) break
    out[i] = (out[i] ?? 0) + 1
    left -= 1
  }
  return out
}

export type PieBreakdown = {
  split: PieSplit
  period: PiePeriod
  from: string
  to: string
  slices: PieSlice[]
  /** Projects in the period. */
  count: number
  /** Their bid budgets, per currency, whatever their stage. */
  money: MoneyTotal[]
  /** Projects of the split that fall outside the period. */
  outside: number
  /**
   * Projects in the period that have no start date and are placed by the day
   * they were created. "Revenue this year" leaves such a project out, so the
   * screen says how many there are.
   */
  undated: number
}

function periodOf(period: PiePeriod, today: string): { from: string; to: string } {
  const y = Number(today.slice(0, 4))
  if (period === 'ytd') return { from: `${today.slice(0, 4)}-01-01`, to: today }
  if (period === 'quarter') {
    const q = Math.floor((Number(today.slice(5, 7)) - 1) / 3)
    const from = new Date(Date.UTC(y, q * 3, 1)).toISOString().slice(0, 10)
    const to = new Date(Date.UTC(y, q * 3 + 3, 0)).toISOString().slice(0, 10)
    return { from, to }
  }
  return { from: `${today.slice(0, 4)}-01-01`, to: `${today.slice(0, 4)}-12-31` }
}

function typeLabel(key: string): string {
  const words = key.replace(/_/g, ' ').trim()
  return words ? words.charAt(0).toUpperCase() + words.slice(1) : 'No type'
}

/**
 * The projects of a period, split by stage, by type, or by stage among the
 * current ones. A project falls in the period by its start date, or by the day
 * it was created when it has none. Slices are counted in projects, in list
 * order (stages in their order; types A to Z, "No type" last). With more than
 * `max` slices, the largest `max - 1` stay and the rest gather in "Other".
 */
export function pieBreakdown(
  input: unknown,
  options: { split: PieSplit; period: PiePeriod; max?: number },
  clock: Clock,
): PieBreakdown {
  const now = readClock(clock)
  const split: PieSplit = PIE_SPLITS.includes(options?.split) ? options.split : 'stage'
  const period: PiePeriod = PIE_PERIODS.includes(options?.period) ? options.period : 'year'
  const max = Math.max(2, Math.floor(options?.max ?? 6))
  const { from, to } = periodOf(period, now.today)
  let rows = staged(toPipelineRows(input))
  if (split === 'current') rows = rows.filter((r) => inStageGroup(r.sales_stage, 'current'))
  const order = currencyOrder(rows)
  const inPeriod = rows.filter((r) => {
    const day = r.start_date ?? localDay(r.created_at, now)
    return day !== null && day >= from && day <= to
  })
  const keyOf = (r: PipelineRow): string => (split === 'type' ? r.project_type ?? '' : (r.sales_stage as string))
  const groups = new Map<string, PipelineRow[]>()
  for (const r of inPeriod) {
    const k = keyOf(r)
    const list = groups.get(k)
    if (list) list.push(r)
    else groups.set(k, [r])
  }
  let keys = [...groups.keys()]
  if (split === 'type') {
    keys.sort((a, b) => (a === '' ? 1 : 0) - (b === '' ? 1 : 0) || compareText(typeLabel(a), typeLabel(b)) || compareText(a, b))
  } else {
    keys.sort((a, b) => STAGES.indexOf(a as Stage) - STAGES.indexOf(b as Stage))
  }
  const sliceOf = (key: string, list: readonly PipelineRow[], other: boolean): PieSlice => {
    const totals = new Map<string, number>()
    for (const r of list) {
      const c = cents(r.bid_budget)
      if (c !== null) addTo(totals, r.currency, c)
    }
    const stage = split === 'type' || other ? null : asStage(key)
    return {
      key,
      label: other ? 'Other' : stage !== null ? STAGE_LABELS[stage] : typeLabel(key),
      count: list.length,
      percent: 0,
      money: listTotals(totals, order),
      stage,
      other,
    }
  }
  let slices: PieSlice[]
  if (keys.length > max) {
    const kept = new Set(
      [...keys]
        .map((k, i) => ({ k, i, n: (groups.get(k) ?? []).length }))
        .sort((a, b) => b.n - a.n || a.i - b.i)
        .slice(0, max - 1)
        .map((x) => x.k),
    )
    const rest: PipelineRow[] = []
    for (const k of keys) if (!kept.has(k)) rest.push(...(groups.get(k) ?? []))
    keys = keys.filter((k) => kept.has(k))
    slices = [...keys.map((k) => sliceOf(k, groups.get(k) ?? [], false)), sliceOf('__other__', rest, true)]
  } else {
    slices = keys.map((k) => sliceOf(k, groups.get(k) ?? [], false))
  }
  const shares = wholePercents(slices.map((s) => s.count), inPeriod.length)
  slices = slices.map((s, i) => ({ ...s, percent: shares[i] ?? 0 }))
  const totals = new Map<string, number>()
  for (const r of inPeriod) {
    const c = cents(r.bid_budget)
    if (c !== null) addTo(totals, r.currency, c)
  }
  return {
    split, period, from, to, slices,
    count: inPeriod.length,
    money: listTotals(totals, order),
    outside: rows.length - inPeriod.length,
    undated: inPeriod.filter((r) => r.start_date === null).length,
  }
}

// ---------------------------------------------------------------------------
// Clients
// ---------------------------------------------------------------------------

export type ClientFigures = {
  client_id: string
  /** Every project of the client among the rows, whatever its stage, with none included. */
  projectCount: number
  /** The bid budgets of its Active and Delivered projects, per currency. */
  revenueTotal: MoneyTotal[]
  /** The same, for those whose start date falls in this calendar year. */
  revenueThisYear: MoneyTotal[]
}

/** A client's project count and revenue, for every client among the rows, keyed by client id. */
export function clientFigures(input: unknown, clock: Clock): Record<string, ClientFigures> {
  const now = readClock(clock)
  const year = now.today.slice(0, 4)
  const byClient = new Map<string, PipelineRow[]>()
  for (const r of toPipelineRows(input)) {
    if (r.client_id === null) continue
    const list = byClient.get(r.client_id)
    if (list) list.push(r)
    else byClient.set(r.client_id, [r])
  }
  const out: Record<string, ClientFigures> = {}
  for (const [clientId, list] of byClient) {
    const order = currencyOrder(list)
    const total = new Map<string, number>()
    const thisYear = new Map<string, number>()
    for (const r of list) {
      const c = cents(r.bid_budget)
      if (c === null || !inStageGroup(r.sales_stage, 'awarded')) continue
      addTo(total, r.currency, c)
      if (r.start_date !== null && r.start_date.slice(0, 4) === year) addTo(thisYear, r.currency, c)
    }
    out[clientId] = {
      client_id: clientId,
      projectCount: list.length,
      revenueTotal: listTotals(total, order),
      revenueThisYear: listTotals(thisYear, order),
    }
  }
  return out
}
