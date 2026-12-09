// =============================================================================
// pipelineCompute.test.js: the Pipeline's figures
// (supabase/functions/_shared/pipelineCompute.ts), imported across the
// Deno/Node line as the other shared files are.
//
// Money figures are where a bug is expensive, so each rule has a test that
// fails when the rule is broken. The studio below is made up: the clients
// Acme, Zenith and Billboard, seven projects in the pipeline and one with no
// stage, in dollars and euros. "Now" is Wednesday 9 December 2026, 10:00 in
// New York.
// =============================================================================

import { describe, it, expect } from 'vitest'
import {
  STAGES, STAGE_LABELS, STAGE_GROUPS, inStageGroup,
  QUIET_DAYS, clampQuietDays,
  PIE_SPLITS, PIE_PERIODS,
  toPipelineRows, pipelineOverview, pieBreakdown, clientFigures,
  paymentState, paymentTotals, overBy,
} from '../../../supabase/functions/_shared/pipelineCompute.ts'

const NY = 'America/New_York'
const NOW = '2026-12-09T15:00:00Z'
const CLOCK = { now: NOW, timeZone: NY }

const PROJECT = {
  title: '', sales_stage: null, status: 'active', project_type: null, client_id: null, client_name: null,
  budget_currency: 'USD', start_date: null, end_date: null, created_at: '2026-01-05T12:00:00Z',
}

/** A project_deals row with its project embedded, as the contract's Pipeline read returns it. */
function deal(id, project, money = {}) {
  return {
    id: `deal-${id}`, project_id: id, bid_budget: null, actual_budget: null, award_chance: null, ...money,
    projects: { ...PROJECT, id, ...project },
  }
}

const DEALS = [
  deal('spot', { title: 'Acme spring spot', sales_stage: 'bidding', client_id: 'acme', client_name: 'Acme', project_type: 'commercial', start_date: '2027-02-01' }, { bid_budget: 80000, award_chance: 60 }),
  deal('film', { title: 'Zenith launch film', sales_stage: 'discovery', client_id: 'zenith', client_name: 'Zenith', budget_currency: 'EUR', project_type: 'film', start_date: '2026-12-10' }, { bid_budget: 50000, award_chance: 40 }),
  deal('tour', { title: 'Billboard tour', sales_stage: 'active', client_id: 'billboard', client_name: 'Billboard', project_type: 'experiential_activation', start_date: '2026-03-02', end_date: '2027-01-29' }, { bid_budget: 120000, actual_budget: 131000 }),
  deal('catalogue', { title: 'Acme catalogue', sales_stage: 'delivered', client_id: 'acme', client_name: 'Acme', project_type: 'branded_content', start_date: '2025-11-03', end_date: '2026-01-30' }, { bid_budget: 30000 }),
  deal('teaser', { title: 'Zenith teaser', sales_stage: 'cancelled', client_id: 'zenith', client_name: 'Zenith', budget_currency: 'EUR', created_at: '2026-04-01T10:00:00Z' }, { bid_budget: 10000 }),
  deal('promo', { title: 'Zenith promo', sales_stage: 'active', client_id: 'zenith', client_name: 'Zenith', budget_currency: 'EUR', project_type: 'commercial', start_date: '2026-06-01', end_date: '2026-12-12' }, { bid_budget: 40000 }),
  deal('video', { title: 'Billboard music video', sales_stage: 'discovery', client_id: 'billboard', client_name: 'Billboard', project_type: 'music_video', created_at: '2026-11-20T12:00:00Z' }),
  deal('idea', { title: 'Billboard idea', sales_stage: null, client_id: 'billboard', client_name: 'Billboard', start_date: '2026-05-01' }, { bid_budget: 5000 }),
]

let payN = 0
function pay(project_id, label, amount, { due = null, invoiced_on = null, paid_on = null } = {}) {
  payN += 1
  return { id: `pay-${payN}`, project_id, label, amount, due, invoiced_on, paid_on, sort_order: payN }
}

const PAYMENTS = [
  pay('tour', 'Deposit', 40000, { due: '2026-03-15', invoiced_on: '2026-03-01', paid_on: '2026-03-10' }),
  pay('tour', 'Midpoint', 40000, { due: '2026-11-30', invoiced_on: '2026-10-01' }),
  pay('tour', 'Final', 40000, { due: '2026-12-11' }),
  // One invoice paid in two halves is two payment rows (a payment has one amount and one paid date).
  pay('catalogue', 'Final invoice, first half', 5000, { due: '2026-02-28', invoiced_on: '2026-01-30', paid_on: '2026-02-15' }),
  pay('catalogue', 'Final invoice, second half', 5000, { due: '2026-02-28', invoiced_on: '2026-01-30' }),
  // Paid before anyone sent an invoice.
  pay('catalogue', 'Rush fee', 3000, { paid_on: '2026-03-01' }),
  pay('teaser', 'Kill fee', 2000, { due: '2026-09-30', invoiced_on: '2026-09-01' }),
  pay('promo', 'Full fee', 20000, { due: '2026-06-30', invoiced_on: '2026-06-01', paid_on: '2026-06-20' }),
  // The project with no stage, and a project that is not among the rows at all.
  pay('idea', 'Retainer', 5000, { due: '2026-12-01', invoiced_on: '2026-11-01' }),
  pay('elsewhere', 'Not ours', 9999, { due: '2026-12-01', invoiced_on: '2026-11-01' }),
]

const REMINDERS = [
  { id: 'r-call', body: 'Call Sam at Acme about the spot', due_at: '2026-12-10T14:00:00Z', done_at: null, project_id: 'spot', client_id: null },
  { id: 'r-done', body: 'Book the studio', due_at: '2026-12-09T13:00:00Z', done_at: '2026-12-09T13:05:00Z', project_id: 'tour', client_id: null },
  { id: 'r-late', body: 'Send Zenith the treatment', due_at: '2026-12-01T15:00:00Z', done_at: null, project_id: null, client_id: 'zenith' },
  // 22:00 on Sunday in New York, but already Monday in UTC.
  { id: 'r-sunday', body: 'Check the tour schedule', due_at: '2026-12-14T03:00:00Z', done_at: null, project_id: 'tour', client_id: null },
  // 01:00 on Monday in New York.
  { id: 'r-monday', body: 'Plan next week with Lee', due_at: '2026-12-14T06:00:00Z', done_at: null, project_id: null, client_id: null },
]

const LAST_CHANGES = [
  { project_id: 'spot', last_change_at: '2026-11-25T15:00:00Z' }, // exactly 14 days
  { project_id: 'film', last_change_at: '2026-11-25T15:00:00.001Z' }, // a millisecond short of 14 days
  { project_id: 'tour', last_change_at: '2026-12-08T09:30:00.123456+00:00' }, // the database's own format
  { project_id: 'promo', last_change_at: '2026-09-01T12:00:00Z' }, // 99 days
  { project_id: 'catalogue', last_change_at: '2026-01-01T00:00:00Z' }, // delivered: not open work
  { project_id: 'teaser', last_change_at: '2026-01-01T00:00:00Z' }, // cancelled
  // 'video': the database gave no time
]

const INPUT = { deals: DEALS, payments: PAYMENTS, reminders: REMINDERS, lastChanges: LAST_CHANGES, quietDays: 14 }
const money = (...pairs) => pairs.map(([currency, amount]) => ({ currency, amount }))
const without = (ids) => DEALS.filter((d) => !ids.includes(d.project_id))

describe('stages and their groups', () => {
  it('names the five stages in their order, labelled as the app shows them', () => {
    expect(STAGES).toEqual(['discovery', 'bidding', 'active', 'delivered', 'cancelled'])
    expect(STAGES.map((s) => STAGE_LABELS[s])).toEqual(['Discovery', 'Bidding', 'Active', 'Delivered', 'Cancelled'])
  })

  it('puts each stage in its groups, and no stage or an unknown one in none', () => {
    const table = [
      ['discovery', true, false, true],
      ['bidding', true, false, true],
      ['active', false, true, true],
      ['delivered', false, true, false],
      ['cancelled', false, false, false],
      [null, false, false, false],
      [undefined, false, false, false],
      ['Bidding', false, false, false],
      ['won', false, false, false],
    ]
    for (const [stage, pipeline, awarded, current] of table) {
      expect([stage, inStageGroup(stage, 'pipeline'), inStageGroup(stage, 'awarded'), inStageGroup(stage, 'current')])
        .toEqual([stage, pipeline, awarded, current])
    }
    expect(STAGE_GROUPS.pipeline).toEqual(['discovery', 'bidding'])
    expect(STAGE_GROUPS.awarded).toEqual(['active', 'delivered'])
    expect(STAGE_GROUPS.current).toEqual(['discovery', 'bidding', 'active'])
  })
})

describe('the rows the figures read', () => {
  it('takes a deal with its project embedded as an object or as a one-row list, or a row that is already plain', () => {
    const embedded = toPipelineRows([deal('spot', { title: 'Acme spring spot', sales_stage: 'bidding', budget_currency: 'eur' }, { bid_budget: '80000.00', award_chance: 60 })])
    const listed = toPipelineRows([{ ...deal('spot', { title: 'Acme spring spot', sales_stage: 'bidding', budget_currency: 'eur' }, { bid_budget: 80000, award_chance: 60 }), projects: [{ ...PROJECT, id: 'spot', title: 'Acme spring spot', sales_stage: 'bidding', budget_currency: 'eur' }] }])
    expect(embedded).toEqual(listed)
    expect(embedded[0]).toMatchObject({ project_id: 'spot', title: 'Acme spring spot', sales_stage: 'bidding', currency: 'EUR', bid_budget: 80000, award_chance: 60 })
    expect(toPipelineRows(embedded)).toEqual(embedded)
    expect(toPipelineRows(toPipelineRows(DEALS))).toEqual(toPipelineRows(DEALS))
  })

  it('leaves out a row with no readable project, a project in the Trash, and a second row for the same project', () => {
    const rows = toPipelineRows([
      { id: 'deal-x', project_id: 'x', bid_budget: 1, projects: null },
      deal('trashed', { title: 'Acme old pitch', sales_stage: 'bidding', deleted_at: '2026-11-01T00:00:00Z' }, { bid_budget: 70000 }),
      deal('spot', { title: 'Acme spring spot', sales_stage: 'bidding' }, { bid_budget: 80000 }),
      deal('spot', { title: 'Acme spring spot, again', sales_stage: 'bidding' }, { bid_budget: 1 }),
      null, 'not a row', 42,
    ])
    expect(rows.map((r) => [r.project_id, r.bid_budget])).toEqual([['spot', 80000]])
  })

  it('reads a project with no currency in dollars, and an amount that is not a number of 0 or more as no amount', () => {
    const [a, b, c, d] = toPipelineRows([
      deal('a', { budget_currency: null }, { bid_budget: -5 }),
      deal('b', { budget_currency: ' gbp ' }, { bid_budget: 'lots' }),
      deal('c', {}, { bid_budget: Number.NaN, award_chance: 150 }),
      deal('d', {}, { bid_budget: 0, award_chance: '35' }),
    ])
    expect([a.currency, a.bid_budget]).toEqual(['USD', null])
    expect([b.currency, b.bid_budget]).toEqual(['GBP', null])
    expect([c.bid_budget, c.award_chance]).toEqual([null, null])
    expect([d.bid_budget, d.award_chance]).toEqual([0, 35])
  })

  it('reads a date only as a calendar date', () => {
    const [r] = toPipelineRows([deal('a', { start_date: '2026-02-30', end_date: '2026-12-09T00:00:00Z' })])
    expect([r.start_date, r.end_date]).toEqual([null, null])
  })
})

describe('the headline figures', () => {
  const { headline } = pipelineOverview(INPUT, CLOCK)

  it('counts the projects in the pipeline, the active ones and the open bids', () => {
    expect([headline.projectCount, headline.activeCount, headline.openBidCount]).toEqual([7, 2, 3])
  })

  it('adds the open bids at their full bid budget, per currency', () => {
    expect(headline.bidPipeline).toEqual(money(['USD', 80000], ['EUR', 50000]))
  })

  it('never lets award chance change a figure', () => {
    const steps = pipelineOverview(INPUT, CLOCK).nextSteps.map((s) => [s.text, s.amount])
    for (const chance of [0, 1, 50, 100, null]) {
      const deals = DEALS.map((d) => ({ ...d, award_chance: chance }))
      const o = pipelineOverview({ ...INPUT, deals }, CLOCK)
      expect(o.headline).toEqual(headline)
      expect(o.bids.map((r) => r.bid_budget)).toEqual([80000, null, 50000])
      expect(o.nextSteps.filter((s) => s.kind !== 'fill').map((s) => [s.text, s.amount])).toEqual(steps.filter((s) => !s[0].startsWith('Add')))
      expect(clientFigures(deals, CLOCK)).toEqual(clientFigures(DEALS, CLOCK))
      expect(pieBreakdown(deals, { split: 'stage', period: 'year' }, CLOCK).money).toEqual(pieBreakdown(DEALS, { split: 'stage', period: 'year' }, CLOCK).money)
    }
  })

  it('counts the bid budgets of Active and Delivered projects as revenue, and this year only those that start this year', () => {
    expect(headline.revenueTotal).toEqual(money(['USD', 150000], ['EUR', 40000]))
    expect(headline.revenueThisYear).toEqual(money(['USD', 120000], ['EUR', 40000]))
  })

  it('counts a project starting later this year in revenue this year, and an awarded project with no start date in no year', () => {
    const deals = [
      ...DEALS,
      deal('later', { title: 'Billboard winter show', sales_stage: 'active', start_date: '2026-12-28' }, { bid_budget: 9000 }),
      deal('undated', { title: 'Acme undated job', sales_stage: 'delivered', client_id: 'acme', created_at: '2026-06-01T12:00:00Z' }, { bid_budget: 7000 }),
    ]
    const o = pipelineOverview({ deals }, CLOCK)
    expect(o.headline.revenueThisYear).toEqual(money(['USD', 129000], ['EUR', 40000]))
    expect(o.headline.revenueTotal).toEqual(money(['USD', 166000], ['EUR', 40000]))
    expect(clientFigures(deals, CLOCK).acme).toMatchObject({ revenueTotal: money(['USD', 37000]), revenueThisYear: [] })
  })

  it('adds the payments of every project in the pipeline, a cancelled one included', () => {
    expect(headline.scheduled).toEqual(money(['USD', 133000], ['EUR', 22000]))
    expect(headline.invoiced).toEqual(money(['USD', 90000], ['EUR', 22000]))
    expect(headline.paid).toEqual(money(['USD', 48000], ['EUR', 20000]))
  })

  it('counts as outstanding what was invoiced and is not yet paid, never invoiced minus paid', () => {
    // Invoiced minus paid would say 42,000 dollars: the 3,000 paid before any invoice would be taken off.
    expect(headline.outstanding).toEqual(money(['USD', 45000], ['EUR', 2000]))
  })

  it('counts an invoice or a payment from its date on: one still to come is not done yet', () => {
    const payments = [
      pay('tour', 'Paid next spring', 900, { due: '2026-11-15', invoiced_on: '2026-11-01', paid_on: '2027-03-01' }),
      pay('tour', 'To be invoiced next week', 500, { due: '2027-01-15', invoiced_on: '2026-12-16' }),
    ]
    const o = pipelineOverview({ deals: DEALS, payments }, CLOCK)
    expect(o.headline.paid).toEqual([])
    expect(o.headline.outstanding).toEqual(money(['USD', 900]))
    expect(o.headline.invoiced).toEqual(money(['USD', 900]))
    expect([o.headline.overdue, o.headline.overdueCount]).toEqual([money(['USD', 900]), 1])
    expect(payments.map((p) => paymentState(p, CLOCK))).toEqual(['overdue', 'scheduled'])
    expect(paymentState(payments[0], { now: '2027-03-01T15:00:00Z', timeZone: NY })).toBe('paid')
  })

  it('never lets outstanding go below zero, even when everything was paid without an invoice', () => {
    const o = pipelineOverview({ deals: DEALS, payments: [pay('tour', 'Cash', 7000, { paid_on: '2026-05-01' })] }, CLOCK)
    expect(o.headline.paid).toEqual(money(['USD', 7000]))
    expect(o.headline.invoiced).toEqual([])
    expect(o.headline.outstanding).toEqual([])
  })

  it('counts as overdue every unpaid payment due before today, invoiced or not', () => {
    expect(headline.overdue).toEqual(money(['USD', 45000], ['EUR', 2000]))
    expect(headline.overdueCount).toBe(3)
    const notInvoiced = pipelineOverview({ deals: DEALS, payments: [pay('tour', 'Late, never invoiced', 1000, { due: '2026-12-08' })] }, CLOCK)
    expect([notInvoiced.headline.overdue, notInvoiced.headline.overdueCount]).toEqual([money(['USD', 1000]), 1])
    const dueToday = pipelineOverview({ deals: DEALS, payments: [pay('tour', 'Due today', 1000, { due: '2026-12-09' })] }, CLOCK)
    expect([dueToday.headline.overdue, dueToday.headline.overdueCount]).toEqual([[], 0])
  })

  it('leaves a project with no stage out of every figure, its payments included', () => {
    const o = pipelineOverview({ ...INPUT, deals: without(['idea']) }, CLOCK)
    expect(headline).toEqual(o.headline)
    expect(pipelineOverview(INPUT, CLOCK).rows.map((r) => r.project_id)).not.toContain('idea')
  })

  it('leaves out a project in the Trash, and a payment whose project is not among the rows', () => {
    const trashed = deal('trashed', { title: 'Acme old pitch', sales_stage: 'bidding', deleted_at: '2026-11-01T00:00:00Z' }, { bid_budget: 70000 })
    const o = pipelineOverview({ ...INPUT, deals: [...DEALS, trashed], payments: [...PAYMENTS, pay('trashed', 'Deposit', 7000, { invoiced_on: '2026-10-01' })] }, CLOCK)
    expect(o.headline).toEqual(headline)
    const withoutOrphan = pipelineOverview({ ...INPUT, payments: PAYMENTS.filter((p) => p.project_id !== 'elsewhere') }, CLOCK)
    expect(withoutOrphan.headline).toEqual(headline)
  })

  it('counts a payment or a reminder repeated under its id once', () => {
    const twice = pipelineOverview({ ...INPUT, payments: [...PAYMENTS, ...PAYMENTS], reminders: [...REMINDERS, ...REMINDERS] }, CLOCK)
    expect(twice.headline).toEqual(headline)
    expect(twice.week).toEqual(pipelineOverview(INPUT, CLOCK).week)
    expect(twice.nextSteps).toEqual(pipelineOverview(INPUT, CLOCK).nextSteps)
  })

  it('never adds two currencies together', () => {
    const euros = pipelineOverview({ ...INPUT, deals: DEALS.filter((d) => d.projects.budget_currency === 'EUR') }, CLOCK)
    expect(euros.headline.bidPipeline).toEqual(money(['EUR', 50000]))
    expect(euros.headline.outstanding).toEqual(money(['EUR', 2000]))
    // Each item of the lists carries its own project's currency.
    const o = pipelineOverview(INPUT, CLOCK)
    expect(o.week.filter((i) => i.kind === 'payment').map((i) => [i.title, i.currency])).toContainEqual(['Zenith teaser', 'EUR'])
    expect(o.nextSteps.find((s) => s.title === 'Zenith teaser')).toMatchObject({ currency: 'EUR', amount: 2000 })
    // A client with work in two currencies keeps two revenue totals.
    const mixed = [...DEALS, deal('acme-eu', { title: 'Acme Paris launch', sales_stage: 'active', client_id: 'acme', budget_currency: 'EUR', start_date: '2026-02-01' }, { bid_budget: 25000 })]
    expect(clientFigures(mixed, CLOCK).acme).toMatchObject({ revenueTotal: money(['USD', 30000], ['EUR', 25000]), revenueThisYear: money(['EUR', 25000]) })
  })

  it('lists the currency most projects use first, then by code', () => {
    expect(pipelineOverview(INPUT, CLOCK).currencies).toEqual(['USD', 'EUR'])
    const tie = [deal('a', { sales_stage: 'bidding', budget_currency: 'USD' }, { bid_budget: 1 }), deal('b', { sales_stage: 'bidding', budget_currency: 'EUR' }, { bid_budget: 1 })]
    expect(pipelineOverview({ deals: tie }, CLOCK).headline.bidPipeline.map((t) => t.currency)).toEqual(['EUR', 'USD'])
  })

  it('adds amounts in whole cents', () => {
    const o = pipelineOverview({ deals: DEALS, payments: [pay('tour', 'A', 0.1, { invoiced_on: '2026-12-01' }), pay('tour', 'B', 0.2, { invoiced_on: '2026-12-01' })] }, CLOCK)
    expect(o.headline.outstanding).toEqual(money(['USD', 0.3]))
    expect(paymentTotals([pay('tour', 'A', '1000.10'), pay('tour', 'B', '2000.20')], CLOCK).scheduled).toBe(3000.3)
    // 0.07 x 100 and 0.29 x 100 are not whole numbers in floating point: each amount is rounded to its cents first.
    expect(paymentTotals([pay('tour', 'A', 0.07), pay('tour', 'B', 0.29)], CLOCK).scheduled).toBe(0.36)
    expect(paymentTotals([pay('tour', 'A', 0.01), pay('tour', 'B', 0.01), pay('tour', 'C', 0.29)], CLOCK).scheduled).toBe(0.31)
    expect(paymentTotals([pay('tour', 'A', 1234567.89), pay('tour', 'B', 0.07), pay('tour', 'C', 0.29)], CLOCK).scheduled).toBe(1234568.25)
    expect(pipelineOverview({ deals: DEALS, payments: [pay('tour', 'A', 0.07, { paid_on: '2026-12-01' }), pay('tour', 'B', 0.29, { paid_on: '2026-12-01' })] }, CLOCK).headline.paid)
      .toEqual(money(['USD', 0.36]))
  })
})

describe("today, this week and this year are the asker's, in the time zone handed in", () => {
  it('reads this year in the time zone: 03:00 UTC on 1 January is still 31 December in New York', () => {
    const now = '2027-01-01T03:00:00Z'
    expect(pipelineOverview(INPUT, { now, timeZone: NY }).headline.revenueThisYear).toEqual(money(['USD', 120000], ['EUR', 40000]))
    expect(pipelineOverview(INPUT, { now, timeZone: 'UTC' }).headline.revenueThisYear).toEqual([])
  })

  it('reads today in the time zone: a payment due on 9 December is not overdue at 22:00 that day in New York', () => {
    const due = pay('tour', 'Due on the 9th', 1000, { due: '2026-12-09' })
    const now = '2026-12-10T03:00:00Z'
    expect(paymentState(due, { now, timeZone: NY })).toBe('scheduled')
    expect(paymentState(due, { now, timeZone: 'UTC' })).toBe('overdue')
  })

  it('runs a week from today through Sunday across a month and the end of daylight saving time', () => {
    const now = '2026-10-26T14:00:00Z' // Monday 26 October, 10:00 in New York; the clocks go back on Sunday 1 November
    const deals = [deal('popup', { title: 'Zenith pop-up', sales_stage: 'active', start_date: '2026-10-31', end_date: '2026-11-02' }, { bid_budget: 9000 })]
    const payments = [pay('popup', 'Sunday', 100, { due: '2026-11-01' }), pay('popup', 'Monday', 100, { due: '2026-11-02' })]
    const reminders = [
      { id: 'before-change', body: '01:30 on Sunday, summer time', due_at: '2026-11-01T05:30:00Z' },
      { id: 'after-change', body: '23:30 on Sunday, winter time', due_at: '2026-11-02T04:30:00Z' },
      { id: 'monday', body: '00:30 on Monday', due_at: '2026-11-02T05:30:00Z' },
    ]
    const o = pipelineOverview({ deals, payments, reminders }, { now, timeZone: NY })
    expect([o.today, o.weekEnd]).toEqual(['2026-10-26', '2026-11-01'])
    expect(o.week.map((i) => [i.date, i.kind, i.text])).toEqual([
      ['2026-10-31', 'start', 'Zenith pop-up starts'],
      ['2026-11-01', 'payment', 'Zenith pop-up: Sunday due'],
      ['2026-11-01', 'reminder', '01:30 on Sunday, summer time'],
      ['2026-11-01', 'reminder', '23:30 on Sunday, winter time'],
    ])
  })

  it('places a time on the day it falls on where the asker is: London and Paris on the night the clocks go back', () => {
    const now = '2026-10-19T09:00:00Z' // Monday 19 October
    const reminders = [{ id: 'late-sunday', body: 'Send Kim the cut', due_at: '2026-10-25T23:30:00Z' }]
    expect(pipelineOverview({ deals: [], reminders }, { now, timeZone: 'Europe/London' }).week.map((i) => i.date)).toEqual(['2026-10-25'])
    expect(pipelineOverview({ deals: [], reminders }, { now, timeZone: 'Europe/Paris' }).week).toEqual([])
  })

  it('makes a Sunday its own week', () => {
    const now = '2026-12-13T15:00:00Z'
    const payments = [pay('tour', 'Sunday', 100, { due: '2026-12-13' }), pay('tour', 'Monday', 100, { due: '2026-12-14' })]
    const o = pipelineOverview({ deals: DEALS, payments }, { now, timeZone: NY })
    expect([o.today, o.weekEnd]).toEqual(['2026-12-13', '2026-12-13'])
    expect(o.week.filter((i) => i.kind === 'payment').map((i) => i.text)).toEqual(['Billboard tour: Sunday due'])
  })

  it("refuses to work without a time zone, so the machine's own is never used", () => {
    expect(() => pipelineOverview(INPUT, { now: NOW })).toThrow(/time zone is required/)
    expect(() => pipelineOverview(INPUT, { now: NOW, timeZone: ' ' })).toThrow(/time zone is required/)
    expect(() => pipelineOverview(INPUT, { now: NOW, timeZone: 'Mars/Olympus' })).toThrow(RangeError)
    expect(() => pipelineOverview(INPUT, { now: 'not a time', timeZone: NY })).toThrow(/not a time/)
    expect(() => pipelineOverview(INPUT)).toThrow(/clock/)
    expect(() => pipelineOverview(INPUT, { timeZone: NY })).toThrow(/not a time/)
    expect(() => clientFigures(DEALS, { now: NOW })).toThrow(/time zone is required/)
    expect(() => pieBreakdown(DEALS, { split: 'stage', period: 'year' }, { now: NOW })).toThrow(/time zone is required/)
    expect(() => paymentTotals([], { now: NOW })).toThrow(/time zone is required/)
    expect(() => paymentState(pay('tour', 'Paid', 1, { paid_on: '2026-01-01' }), undefined)).toThrow(/clock/)
  })

  it('takes no time of day without its zone, which the machine would read in its own', () => {
    expect(() => pipelineOverview(INPUT, { now: '2026-12-09T15:00:00', timeZone: NY })).toThrow(/not a time/)
    expect(() => pipelineOverview(INPUT, { now: 9e15, timeZone: NY })).toThrow(/not a time/)
    const reminders = [
      { id: 'no-zone', body: 'No zone', due_at: '2026-12-10T14:00:00' },
      { id: 'utc', body: 'With its zone', due_at: '2026-12-10T14:00:00Z' },
      { id: 'offset', body: 'With an offset', due_at: '2026-12-10 09:00:00.5-05' },
      { id: 'far', body: 'Out of range', due_at: 9e15 },
    ]
    expect(pipelineOverview({ deals: [], reminders }, CLOCK).week.map((i) => i.text)).toEqual(['With an offset', 'With its zone'])
    const late = [deal('late', { title: 'Acme late job', sales_stage: 'active', created_at: '2026-12-31T22:00:00' }, { bid_budget: 1 })]
    expect(pieBreakdown(late, { split: 'stage', period: 'year' }, CLOCK)).toMatchObject({ count: 0, outside: 1 })
    const quiet = pipelineOverview({ deals: DEALS, lastChanges: [{ project_id: 'spot', last_change_at: '2026-11-01T12:00:00' }] }, CLOCK)
    expect(quiet.quiet.items).toEqual([])
  })

  it('works out today, this week and this year in the zone handed in, for every list and figure', () => {
    // 22:00 on 9 December in New York is already 10 December in UTC.
    const night = '2026-12-10T03:00:00Z'
    const payments = [pay('tour', 'Due on the 9th', 1000, { due: '2026-12-09' })]
    const ny = pipelineOverview({ deals: DEALS, payments }, { now: night, timeZone: NY })
    const utc = pipelineOverview({ deals: DEALS, payments }, { now: night, timeZone: 'UTC' })
    expect(ny.week.find((i) => i.kind === 'payment')).toMatchObject({ overdue: false })
    expect(utc.week.find((i) => i.kind === 'payment')).toMatchObject({ overdue: true })
    expect(ny.nextSteps.find((s) => s.text === 'Invoice Due on the 9th')).toMatchObject({ kind: 'invoice', overdue: false })
    expect(utc.nextSteps.find((s) => s.text === 'Invoice Due on the 9th')).toMatchObject({ kind: 'late', overdue: true })
    // 03:00 UTC on 1 January 2027 is still 2026 in New York.
    const newYear = '2027-01-01T03:00:00Z'
    expect(clientFigures(DEALS, { now: newYear, timeZone: NY }).billboard.revenueThisYear).toEqual(money(['USD', 120000]))
    expect(clientFigures(DEALS, { now: newYear, timeZone: 'UTC' }).billboard.revenueThisYear).toEqual([])
    expect(pieBreakdown(DEALS, { split: 'stage', period: 'year' }, { now: newYear, timeZone: NY }).from).toBe('2026-01-01')
    expect(pieBreakdown(DEALS, { split: 'stage', period: 'year' }, { now: newYear, timeZone: 'UTC' }).from).toBe('2027-01-01')
  })

  it('reads lists that are not lists as empty, and throws for none of them', () => {
    const o = pipelineOverview({ deals: {}, payments: 'x', reminders: 5, lastChanges: { a: 1 } }, CLOCK)
    expect([o.rows, o.week, o.nextSteps, o.quiet.items]).toEqual([[], [], [], []])
    expect(clientFigures('x', CLOCK)).toEqual({})
    expect(pieBreakdown(7, { split: 'stage', period: 'year' }, CLOCK).count).toBe(0)
    expect(paymentTotals({}, CLOCK).scheduled).toBe(0)
  })

  it('accepts now as a Date, a number or a string', () => {
    const asDate = pipelineOverview(INPUT, { now: new Date(NOW), timeZone: NY })
    const asNumber = pipelineOverview(INPUT, { now: Date.parse(NOW), timeZone: NY })
    expect(asDate).toEqual(pipelineOverview(INPUT, CLOCK))
    expect(asNumber).toEqual(asDate)
  })
})

describe('this week', () => {
  const o = pipelineOverview(INPUT, CLOCK)

  it('lists starts, ends, unpaid payments and open reminders from today through Sunday, earlier ones marked overdue', () => {
    expect([o.today, o.weekEnd]).toEqual(['2026-12-09', '2026-12-13'])
    expect(o.week.map((i) => [i.date, i.kind, i.text, i.overdue, i.amount, i.currency])).toEqual([
      ['2026-02-28', 'payment', 'Acme catalogue: Final invoice, second half due', true, 5000, 'USD'],
      // Cancelled, but the kill fee is still owed: counted on the tile, listed here.
      ['2026-09-30', 'payment', 'Zenith teaser: Kill fee due', true, 2000, 'EUR'],
      ['2026-11-30', 'payment', 'Billboard tour: Midpoint due', true, 40000, 'USD'],
      ['2026-12-01', 'reminder', 'Send Zenith the treatment', true, null, null],
      ['2026-12-10', 'start', 'Zenith launch film starts', false, null, null],
      ['2026-12-10', 'reminder', 'Call Sam at Acme about the spot', false, null, null],
      ['2026-12-11', 'payment', 'Billboard tour: Final due', false, 40000, 'USD'],
      ['2026-12-12', 'end', 'Zenith promo ends', false, null, null],
      ['2026-12-13', 'reminder', 'Check the tour schedule', false, null, null],
    ])
  })

  it('ties each item to its project, its payment or its reminder', () => {
    const reminder = o.week.find((i) => i.reminder_id === 'r-call')
    expect(reminder).toMatchObject({ project_id: 'spot', title: 'Acme spring spot', client_id: null })
    expect(o.week.find((i) => i.reminder_id === 'r-late')).toMatchObject({ project_id: null, client_id: 'zenith', title: null })
    expect(o.week.find((i) => i.text === 'Billboard tour: Midpoint due')).toMatchObject({ project_id: 'tour', client_id: 'billboard', payment_id: 'pay-2' })
  })

  it('leaves out what is done, paid, undated, past its start or end, or not in the pipeline', () => {
    const texts = o.week.map((i) => i.text).join(' | ')
    expect(texts).not.toMatch(/Book the studio|Deposit|Rush fee|Retainer|Not ours|Plan next week/)
    const yesterday = pipelineOverview({ deals: [deal('y', { title: 'Zenith shoot', sales_stage: 'active', start_date: '2026-12-08', end_date: '2026-12-08' })] }, CLOCK)
    expect(yesterday.week).toEqual([])
  })

  it('lists a late payment never invoiced; of a cancelled project, only what is already late', () => {
    const deals = [
      ...DEALS,
      deal('off', { title: 'Acme cancelled spot', sales_stage: 'cancelled', start_date: '2026-12-10', end_date: '2026-12-11' }),
    ]
    const payments = [
      pay('tour', 'Late, never invoiced', 1000, { due: '2026-12-01' }),
      pay('off', 'Late fee', 300, { due: '2026-11-01', invoiced_on: '2026-10-01' }),
      pay('off', 'Milestone this week', 700, { due: '2026-12-11' }),
    ]
    const week = pipelineOverview({ deals, payments }, CLOCK).week.map((i) => [i.text, i.overdue])
    expect(week).toContainEqual(['Billboard tour: Late, never invoiced due', true])
    expect(week).toContainEqual(['Acme cancelled spot: Late fee due', true])
    expect(week.map(([t]) => t).join(' | ')).not.toMatch(/Milestone this week|Acme cancelled spot (starts|ends)/)
  })

  it('reads a reminder in the time zone: 22:00 on Sunday in New York is already Monday in UTC', () => {
    expect(o.week.map((i) => i.reminder_id)).toContain('r-sunday')
    const utc = pipelineOverview(INPUT, { now: NOW, timeZone: 'UTC' })
    expect(utc.week.map((i) => i.reminder_id)).not.toContain('r-sunday')
  })
})

describe('the bid pipeline list', () => {
  it('lists the open bids, largest first within each currency, no bid budget last, award chance beside and untouched', () => {
    const { bids } = pipelineOverview(INPUT, CLOCK)
    expect(bids.map((r) => [r.title, r.sales_stage, r.currency, r.bid_budget, r.award_chance])).toEqual([
      ['Acme spring spot', 'bidding', 'USD', 80000, 60],
      ['Billboard music video', 'discovery', 'USD', null, null],
      ['Zenith launch film', 'discovery', 'EUR', 50000, 40],
    ])
  })
})

describe('quiet projects', () => {
  it('lists open work with no change for the set number of days or more, longest quiet first', () => {
    const { quiet } = pipelineOverview(INPUT, CLOCK)
    expect(quiet.days).toBe(14)
    expect(quiet.items.map((q) => [q.project_id, q.days, q.sales_stage, q.last_change_at])).toEqual([
      ['promo', 99, 'active', '2026-09-01T12:00:00Z'],
      ['spot', 14, 'bidding', '2026-11-25T15:00:00Z'],
    ])
  })

  it('counts whole days: exactly 14 days is quiet, a millisecond less is not', () => {
    const ids = pipelineOverview(INPUT, CLOCK).quiet.items.map((q) => q.project_id)
    expect(ids).toContain('spot')
    expect(ids).not.toContain('film')
  })

  it('never judges a project the database gave no time for, and leaves out delivered, cancelled and unstaged ones', () => {
    const ids = pipelineOverview({ ...INPUT, lastChanges: [...LAST_CHANGES, { project_id: 'idea', last_change_at: '2025-01-01T00:00:00Z' }] }, CLOCK).quiet.items.map((q) => q.project_id)
    expect(ids).not.toContain('video')
    expect(ids).not.toContain('catalogue')
    expect(ids).not.toContain('teaser')
    expect(ids).not.toContain('idea')
    expect(pipelineOverview({ ...INPUT, lastChanges: null }, CLOCK).quiet.items).toEqual([])
  })

  it('takes the newest time when the database gives two for one project', () => {
    const twice = [...LAST_CHANGES, { project_id: 'promo', last_change_at: '2026-12-09T09:00:00Z' }]
    expect(pipelineOverview({ ...INPUT, lastChanges: twice }, CLOCK).quiet.items.map((q) => q.project_id)).toEqual(['spot'])
  })

  it('stops the setting at 90 days and reads anything else as 14', () => {
    expect(pipelineOverview({ ...INPUT, quietDays: 365 }, CLOCK).quiet).toMatchObject({ days: 90 })
    expect(pipelineOverview({ ...INPUT, quietDays: 365 }, CLOCK).quiet.items.map((q) => q.project_id)).toEqual(['promo'])
    expect(pipelineOverview({ ...INPUT, quietDays: undefined }, CLOCK).quiet.days).toBe(14)
    expect(pipelineOverview({ ...INPUT, quietDays: 100 }, CLOCK).quiet.items.map((q) => q.project_id)).toEqual(['promo'])
  })
})

describe('the quiet-days setting', () => {
  it('is whole days from 1 to 90, 14 when unreadable', () => {
    expect(QUIET_DAYS).toEqual({ min: 1, max: 90, default: 14 })
    const table = [[14, 14], [1, 1], [90, 90], [91, 90], [365, 90], [0, 1], [-5, 1], [14.9, 14], ['30', 30], [' ', 14], ['abc', 14], [null, 14], [undefined, 14], [Number.NaN, 14], [Infinity, 14]]
    for (const [given, used] of table) expect([given, clampQuietDays(given)]).toEqual([given, used])
  })
})

describe('next steps, worked out from the data', () => {
  it('asks to chase or invoice payments, settle dates, schedule the rest and fill gaps, in that order', () => {
    const { nextSteps } = pipelineOverview(INPUT, CLOCK)
    expect(nextSteps.map((s) => [s.kind, s.title, s.text, s.amount, s.currency, s.date, s.overdue])).toEqual([
      ['late', 'Acme catalogue', 'Chase Final invoice, second half', 5000, 'USD', '2026-02-28', true],
      ['late', 'Zenith teaser', 'Chase Kill fee', 2000, 'EUR', '2026-09-30', true],
      ['late', 'Billboard tour', 'Chase Midpoint', 40000, 'USD', '2026-11-30', true],
      ['invoice', 'Billboard tour', 'Invoice Final', 40000, 'USD', '2026-12-11', false],
      ['bill', 'Acme catalogue', 'Schedule the rest of the bid budget', 17000, 'USD', null, false],
      ['fill', 'Billboard music video', 'Add a bid budget and an award chance', null, 'USD', null, false],
    ])
  })

  it('asks to invoice a payment due within 14 days, not later, and leaves an invoiced one alone until it is late', () => {
    const deals = [deal('p', { title: 'Zenith promo', sales_stage: 'active', client_id: 'zenith', end_date: '2027-06-01' }, { bid_budget: 3000 })]
    const payments = [
      pay('p', 'In 14 days', 1000, { due: '2026-12-23' }),
      pay('p', 'In 15 days', 1000, { due: '2026-12-24' }),
      pay('p', 'Invoiced, due soon', 1000, { due: '2026-12-15', invoiced_on: '2026-12-01' }),
      pay('p', 'Late, never invoiced', 1000, { due: '2026-12-01' }),
    ]
    const steps = pipelineOverview({ deals, payments }, CLOCK).nextSteps
    expect(steps.map((s) => [s.kind, s.text])).toEqual([
      ['late', 'Invoice Late, never invoiced'],
      ['invoice', 'Invoice In 14 days'],
    ])
  })

  it('asks to move a passed end date of an active project and a passed start date of an open bid', () => {
    const deals = [
      deal('a', { title: 'Acme launch', sales_stage: 'active', client_id: 'acme', end_date: '2026-12-01' }, { bid_budget: 1000 }),
      deal('b', { title: 'Billboard pitch', sales_stage: 'bidding', client_id: 'billboard', start_date: '2026-11-15' }, { bid_budget: 1000, award_chance: 50 }),
      deal('c', { title: 'Zenith wrap', sales_stage: 'delivered', client_id: 'zenith', end_date: '2026-10-01' }, { bid_budget: 1000 }),
    ]
    const payments = [pay('a', 'All', 1000, { paid_on: '2026-11-01' }), pay('c', 'All', 1000, { paid_on: '2026-10-01' })]
    expect(pipelineOverview({ deals, payments }, CLOCK).nextSteps.map((s) => [s.kind, s.title, s.text, s.date])).toEqual([
      ['end', 'Acme launch', 'Mark delivered or move the end date', '2026-12-01'],
      ['start', 'Billboard pitch', 'Start date passed: update the stage or the date', '2026-11-15'],
    ])
  })

  it('names everything missing in one sentence', () => {
    const deals = [
      deal('a', { title: 'Acme idea', sales_stage: 'discovery' }),
      deal('b', { title: 'Billboard job', sales_stage: 'active', client_id: 'billboard' }, { bid_budget: 2000 }),
      deal('c', { title: 'Zenith job', sales_stage: 'active', client_id: 'zenith' }),
    ]
    expect(pipelineOverview({ deals }, CLOCK).nextSteps.map((s) => [s.title, s.text])).toEqual([
      ['Acme idea', 'Add a client, a bid budget and an award chance'],
      ['Billboard job', 'Add an end date and a payment schedule'],
      ['Zenith job', 'Add a bid budget and an end date'],
    ])
  })

  it('asks of a cancelled project only its late payments, of a delivered one no "Add", and nothing of one with no stage', () => {
    const deals = [
      deal('a', { title: 'Acme off', sales_stage: 'cancelled', start_date: '2026-11-01', end_date: '2026-11-30' }),
      deal('b', { title: 'Acme maybe', sales_stage: null }),
      deal('c', { title: 'Zenith done', sales_stage: 'delivered' }, { bid_budget: 500 }),
    ]
    const payments = [
      pay('a', 'Kill fee', 500, { due: '2026-12-01', invoiced_on: '2026-11-01' }),
      pay('a', 'Next milestone', 900, { due: '2026-12-15' }),
      pay('b', 'Fee', 500, { due: '2026-12-01' }),
      pay('c', 'All', 500, { paid_on: '2026-11-01' }),
    ]
    expect(pipelineOverview({ deals, payments }, CLOCK).nextSteps.map((s) => [s.kind, s.title, s.text])).toEqual([
      ['late', 'Acme off', 'Chase Kill fee'],
    ])
  })
})

describe('the pie', () => {
  it('splits the projects of this year by stage, in stage order, with the bid budgets per currency', () => {
    const pie = pieBreakdown(DEALS, { split: 'stage', period: 'year' }, CLOCK)
    expect([pie.from, pie.to, pie.count, pie.outside, pie.undated]).toEqual(['2026-01-01', '2026-12-31', 5, 2, 2])
    expect(pie.slices.map((s) => [s.key, s.label, s.count, s.money, s.stage, s.other])).toEqual([
      ['discovery', 'Discovery', 2, money(['EUR', 50000]), 'discovery', false],
      ['active', 'Active', 2, money(['USD', 120000], ['EUR', 40000]), 'active', false],
      ['cancelled', 'Cancelled', 1, money(['EUR', 10000]), 'cancelled', false],
    ])
    expect(pie.money).toEqual(money(['USD', 120000], ['EUR', 100000]))
  })

  it('places a project with no start date by the day it was created, in the time zone', () => {
    const late = [deal('n', { title: 'Acme night job', sales_stage: 'active', created_at: '2027-01-01T03:00:00Z' }, { bid_budget: 100 })]
    expect(pieBreakdown(late, { split: 'stage', period: 'year' }, CLOCK).count).toBe(1)
    expect(pieBreakdown(late, { split: 'stage', period: 'year' }, { now: NOW, timeZone: 'UTC' }).count).toBe(0)
    const undated = [deal('u', { title: 'Acme undated', sales_stage: 'active', created_at: null })]
    expect(pieBreakdown(undated, { split: 'stage', period: 'year' }, CLOCK)).toMatchObject({ count: 0, outside: 1, undated: 0, slices: [] })
  })

  it('splits only the open work for "current"', () => {
    const pie = pieBreakdown(DEALS, { split: 'current', period: 'year' }, CLOCK)
    expect([pie.count, pie.outside, pie.undated]).toEqual([4, 1, 1])
    expect(pie.slices.map((s) => [s.key, s.count])).toEqual([['discovery', 2], ['active', 2]])
  })

  it('splits by type from A to Z, "No type" last', () => {
    const pie = pieBreakdown(DEALS, { split: 'type', period: 'year' }, CLOCK)
    expect(pie.slices.map((s) => [s.label, s.count, s.stage])).toEqual([
      ['Commercial', 1, null], ['Experiential activation', 1, null], ['Film', 1, null], ['Music video', 1, null], ['No type', 1, null],
    ])
  })

  it('takes this year to date and this quarter', () => {
    const ytd = pieBreakdown(DEALS, { split: 'stage', period: 'ytd' }, CLOCK)
    expect([ytd.from, ytd.to, ytd.count, ytd.outside, ytd.undated]).toEqual(['2026-01-01', '2026-12-09', 4, 3, 2])
    const quarter = pieBreakdown(DEALS, { split: 'stage', period: 'quarter' }, CLOCK)
    expect([quarter.from, quarter.to, quarter.count, quarter.outside, quarter.undated]).toEqual(['2026-10-01', '2026-12-31', 2, 5, 1])
    const q = (now) => { const p = pieBreakdown([], { split: 'stage', period: 'quarter' }, { now, timeZone: 'UTC' }); return [p.from, p.to] }
    expect(q('2026-02-28T12:00:00Z')).toEqual(['2026-01-01', '2026-03-31'])
    expect(q('2026-06-30T12:00:00Z')).toEqual(['2026-04-01', '2026-06-30'])
    expect(q('2028-02-29T12:00:00Z')).toEqual(['2028-01-01', '2028-03-31'])
  })

  it('keeps at most six slices: the five largest in list order, then "Other" with the rest', () => {
    const types = { animation: 1, commercial: 3, documentary: 1, film: 1, music_video: 1, series: 2, social: 1, video_game: 1 }
    const deals = []
    for (const [type, n] of Object.entries(types)) {
      for (let i = 0; i < n; i += 1) deals.push(deal(`${type}-${i}`, { title: `Acme ${type} ${i}`, sales_stage: 'active', project_type: type, start_date: '2026-05-01' }, { bid_budget: 1000 }))
    }
    const pie = pieBreakdown(deals, { split: 'type', period: 'year' }, CLOCK)
    expect(pie.slices.map((s) => [s.label, s.count, s.other])).toEqual([
      ['Animation', 1, false], ['Commercial', 3, false], ['Documentary', 1, false], ['Film', 1, false], ['Series', 2, false], ['Other', 3, true],
    ])
    expect(pie.slices.reduce((n, s) => n + s.count, 0)).toBe(pie.count)
    // Eleven projects: 9.09% each. Rounded down they would add up to 99; the largest remainders take the last point.
    expect(pie.slices.map((s) => s.percent)).toEqual([9, 28, 9, 9, 18, 27])
    expect(pie.slices.reduce((n, s) => n + s.percent, 0)).toBe(100)
    expect(pie.slices.at(-1).money).toEqual(money(['USD', 3000]))
  })

  it('leaves out projects with no stage, and reads an unknown split or period as by stage, this year', () => {
    const pie = pieBreakdown(DEALS, { split: 'colour', period: 'decade' }, CLOCK)
    expect([pie.split, pie.period]).toEqual(['stage', 'year'])
    expect(pie.slices.flatMap((s) => s.key)).not.toContain(null)
    expect(PIE_SPLITS).toEqual(['stage', 'type', 'current'])
    expect(PIE_PERIODS).toEqual(['year', 'ytd', 'quarter'])
  })
})

describe("a client's figures", () => {
  it('counts every project of the client and adds the revenue of its awarded ones, per currency', () => {
    const figures = clientFigures(DEALS, CLOCK)
    expect(figures).toEqual({
      acme: { client_id: 'acme', projectCount: 2, revenueTotal: money(['USD', 30000]), revenueThisYear: [] },
      zenith: { client_id: 'zenith', projectCount: 3, revenueTotal: money(['EUR', 40000]), revenueThisYear: money(['EUR', 40000]) },
      billboard: { client_id: 'billboard', projectCount: 3, revenueTotal: money(['USD', 120000]), revenueThisYear: money(['USD', 120000]) },
    })
  })

  it('never counts the bid budget of a project with no stage as revenue', () => {
    const asIfAwarded = DEALS.map((d) => (d.project_id === 'idea' ? { ...d, projects: { ...d.projects, sales_stage: 'active' } } : d))
    expect(clientFigures(asIfAwarded, CLOCK).billboard.revenueTotal).toEqual(money(['USD', 125000]))
    expect(clientFigures(DEALS, CLOCK).billboard.revenueTotal).toEqual(money(['USD', 120000]))
  })
})

describe('one payment, and one project', () => {
  const [deposit, midpoint, final, firstHalf, secondHalf, rush] = PAYMENTS

  it('gives a payment one state: paid first, then overdue, then invoiced, else scheduled', () => {
    expect([deposit, midpoint, final, firstHalf, secondHalf, rush].map((p) => paymentState(p, CLOCK)))
      .toEqual(['paid', 'overdue', 'scheduled', 'paid', 'overdue', 'paid'])
    expect(paymentState(pay('tour', 'Sent', 1, { due: '2026-12-20', invoiced_on: '2026-12-01' }), CLOCK)).toBe('invoiced')
    expect(paymentState(null, CLOCK)).toBe('scheduled')
  })

  it("adds one project's payments, an invoice paid in two halves and a payment paid before its invoice included", () => {
    const catalogue = paymentTotals([firstHalf, secondHalf, rush], CLOCK)
    expect(catalogue).toEqual({ scheduled: 13000, invoiced: 10000, paid: 8000, outstanding: 5000, notInvoiced: 0, overdue: 5000, overdueCount: 1 })
    const tour = paymentTotals([deposit, midpoint, final], CLOCK)
    expect(tour).toEqual({ scheduled: 120000, invoiced: 80000, paid: 40000, outstanding: 40000, notInvoiced: 40000, overdue: 40000, overdueCount: 1 })
    for (const t of [catalogue, tour]) expect(t.paid + t.outstanding + t.notInvoiced).toBe(t.scheduled)
    expect(paymentTotals(null, CLOCK)).toEqual({ scheduled: 0, invoiced: 0, paid: 0, outstanding: 0, notInvoiced: 0, overdue: 0, overdueCount: 0 })
    // Two projects' payments may be in two currencies: refused, never added.
    expect(() => paymentTotals([deposit, PAYMENTS.find((p) => p.project_id === 'promo')], CLOCK)).toThrow(/one project/)
  })

  it('says by how much the actual budget passes the bid budget, and nothing when it does not', () => {
    expect(overBy(120000, 131000)).toBe(11000)
    expect(overBy('1000.10', '1000.30')).toBe(0.2)
    expect([overBy(100, 100), overBy(100, 80), overBy(null, 50), overBy(50, null), overBy(-1, 5)]).toEqual([null, null, null, null, null])
  })
})

describe('an empty company', () => {
  it('has no figures, no lists and no slices', () => {
    const o = pipelineOverview({ deals: [] }, CLOCK)
    expect(o).toMatchObject({ currencies: [], rows: [], week: [], bids: [], nextSteps: [], quiet: { days: 14, items: [] } })
    expect(o.headline).toEqual({
      projectCount: 0, activeCount: 0, openBidCount: 0, bidPipeline: [], revenueTotal: [], revenueThisYear: [],
      scheduled: [], invoiced: [], paid: [], outstanding: [], overdue: [], overdueCount: 0,
    })
    expect(pipelineOverview({ deals: null, payments: null, reminders: null, lastChanges: null }, CLOCK).headline).toEqual(o.headline)
    expect(pieBreakdown([], { split: 'stage', period: 'year' }, CLOCK)).toMatchObject({ slices: [], count: 0, outside: 0, money: [] })
    expect(clientFigures([], CLOCK)).toEqual({})
  })
})

describe('the figures agree with each other', () => {
  it("adds up to the same outstanding, project by project, as the company's headline", () => {
    const o = pipelineOverview(INPUT, CLOCK)
    const byCurrency = new Map()
    for (const r of o.rows) {
      const t = paymentTotals(PAYMENTS.filter((p) => p.project_id === r.project_id), CLOCK)
      byCurrency.set(r.currency, (byCurrency.get(r.currency) ?? 0) + t.outstanding)
    }
    expect(o.headline.outstanding).toEqual(money(...[...byCurrency].filter(([, v]) => v > 0)))
  })

  it("adds up to the same revenue, client by client, as the company's headline", () => {
    const o = pipelineOverview(INPUT, CLOCK)
    const byCurrency = new Map()
    for (const f of Object.values(clientFigures(DEALS, CLOCK))) {
      for (const t of f.revenueTotal) byCurrency.set(t.currency, (byCurrency.get(t.currency) ?? 0) + t.amount)
    }
    expect(o.headline.revenueTotal).toEqual(money(...byCurrency))
  })
})
