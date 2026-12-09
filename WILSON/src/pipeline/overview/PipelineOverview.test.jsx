/** @vitest-environment jsdom */
// =============================================================================
// PipelineOverview.test.jsx: the Pipeline's Overview, mounted over the data
// module's fake (which answers as the database's rules do and records every
// call) and a fake of the Overview's own reads.
//
// What it holds the screen to:
//   * its figures are the shared calculations' for the same rows (one test
//     feeds the rows to the screen and to a plain call and compares);
//   * a person outside every project's money audience triggers no money
//     request from any block, and the money audience does (so a test that
//     sees nothing is seeing);
//   * each block's loading, empty and error state, and "not on this server
//     yet";
//   * it reads only while shown, and again at a live change;
//   * Done and Undo on a reminder, the quiet-days Change for an admin only, a
//     name opening its side panel, the pie's line about undated projects.
// The studio is made up (Acme, Zenith, Billboard); "now" is Wednesday
// 9 December 2026, 10:00 in New York.
// =============================================================================

import { describe, it, expect, afterEach, vi } from 'vitest'
import { render, cleanup, screen, within, fireEvent, waitFor, act, configure } from '@testing-library/react'

const perms = vi.hoisted(() => ({ current: null }))
const rabbit = vi.hoisted(() => ({ listeners: new Set() }))
const CLOCK = vi.hoisted(() => ({ now: new Date('2026-12-09T15:00:00Z'), timeZone: 'America/New_York', minute: 0 }))
vi.mock('../../cloud/auth/supabaseClient', () => ({ supabase: {}, hydrateSupabase: async () => {} }))
vi.mock('../../permissions/usePermissions', () => ({ usePermissions: () => perms.current }))
vi.mock('../../tools/rabbit_v0.1.0/state/RabbitProvider', () => ({
  useRabbit: () => ({
    subscribeWorkspaceEvents: (cb) => { rabbit.listeners.add(cb); return () => rabbit.listeners.delete(cb) },
  }),
}))
vi.mock('../viewerClock', () => ({ useViewerClock: () => CLOCK }))
// Build 5's list, tested in its own file; here only where it sits and what it is told.
vi.mock('../notes/RecentActivity', () => ({
  RecentActivity: ({ refreshKey, nameOf }) => (
    <div data-testid="recent-activity" data-refresh-key={String(refreshKey)} data-name={nameOf?.({ entity_type: 'projects', entity_id: 'tour' })} />
  ),
}))

const { createFakePipelineData } = await import('../data/fakePipelineData')
const { MONEY_METHODS } = await import('../data/pipelineData')
const { PipelineDataProvider } = await import('../data/PipelineDataContext')
const { PipelinePanelsContext, PipelineLiveContext } = await import('../PipelinePanels')
const { ToastProvider } = await import('../../ui')
const { formatMoney } = await import('../../tools/rabbit_v0.1.0/components/CurrencyDisplay')
const { pipelineOverview } = await import('../../../supabase/functions/_shared/pipelineCompute.ts')
const { OVERVIEW_MONEY_READS } = await import('./overviewReads')
const { default: PipelineOverview, OVERVIEW_KEYS } = await import('./PipelineOverview')

// Every answer of the fakes goes through deliver(): tracked, so that a test can
// wait until each one the screen asked for has arrived (answered() below), and
// late by PLO_SLOW_MS when that is set. With PLO_SLOW_MS=1000 the file stays
// green: no test leans on how fast an answer comes, only on the state it waits for.
const SLOW_MS = Number(globalThis.process?.env?.PLO_SLOW_MS) || 0
if (SLOW_MS) configure({ asyncUtilTimeout: 1000 + 8 * SLOW_MS })
/** A live change: the hook's 400 ms settle, then a read. */
const LIVE = { timeout: 2000 + 8 * SLOW_MS }
const inFlight = new Set()
function deliver(result) {
  if (!result || typeof result.then !== 'function') return result
  const arriving = SLOW_MS
    ? Promise.resolve(result).then(
      (value) => new Promise((resolve) => setTimeout(() => resolve(value), SLOW_MS)),
      (error) => new Promise((resolve, reject) => setTimeout(() => reject(error), SLOW_MS)),
    )
    : result
  inFlight.add(arriving)
  arriving.then(() => inFlight.delete(arriving), () => inFlight.delete(arriving))
  return arriving
}
/** The data module as the screen sees it: the same fake, each answer through deliver(). */
function delivering(data) {
  const wrapped = new Map()
  return new Proxy(data, {
    get(target, key) {
      const value = target[key]
      if (typeof value !== 'function') return value
      if (!wrapped.has(key)) wrapped.set(key, (...args) => deliver(value.apply(target, args)))
      return wrapped.get(key)
    },
  })
}

afterEach(() => {
  cleanup()
  rabbit.listeners.clear()
  inFlight.clear()
  globalThis.localStorage?.clear()
})

const ADMIN = { ready: true, role: 'admin', userId: 'u-dana', workspaceId: 'ws-1', can: () => true }
const MANAGER = { ready: true, role: 'manager', userId: 'u-lee', workspaceId: 'ws-1', can: () => false }
const BASIC = { ready: true, role: 'user', userId: 'u-sam', workspaceId: 'ws-1', can: () => false }

const P = { status: 'active', project_type: null, client_id: null, client_name: null, budget_currency: 'USD', start_date: null, end_date: null, created_at: '2026-01-05T12:00:00Z' }
const PROJECTS = [
  { ...P, id: 'spot', title: 'Acme spring spot', sales_stage: 'bidding', client_id: 'acme', client_name: 'Acme', project_type: 'commercial', start_date: '2027-02-01' },
  { ...P, id: 'film', title: 'Zenith launch film', sales_stage: 'discovery', client_id: 'zenith', client_name: 'Zenith', budget_currency: 'EUR', project_type: 'film', start_date: '2026-12-10' },
  { ...P, id: 'tour', title: 'Billboard tour', sales_stage: 'active', client_id: 'billboard', client_name: 'Billboard', project_type: 'experiential_activation', start_date: '2026-03-02', end_date: '2027-01-29' },
  { ...P, id: 'catalogue', title: 'Acme catalogue', sales_stage: 'delivered', client_id: 'acme', client_name: 'Acme', project_type: 'branded_content', start_date: '2025-11-03', end_date: '2026-01-30' },
  { ...P, id: 'teaser', title: 'Zenith teaser', sales_stage: 'cancelled', client_id: 'zenith', client_name: 'Zenith', budget_currency: 'EUR', created_at: '2026-04-01T10:00:00Z' },
  { ...P, id: 'promo', title: 'Zenith promo', sales_stage: 'active', client_id: 'zenith', client_name: 'Zenith', budget_currency: 'EUR', project_type: 'commercial', start_date: '2026-06-01', end_date: '2026-12-12' },
  { ...P, id: 'video', title: 'Billboard music video', sales_stage: 'discovery', client_id: 'billboard', client_name: 'Billboard', project_type: 'music_video', created_at: '2026-11-20T12:00:00Z' },
  { ...P, id: 'idea', title: 'Billboard idea', sales_stage: null, client_id: 'billboard', client_name: 'Billboard', start_date: '2026-05-01' },
]
const deal = (project_id, money = {}) => ({ id: `deal-${project_id}`, project_id, bid_budget: null, actual_budget: null, award_chance: null, ...money })
const DEALS = [
  deal('spot', { bid_budget: 80000, award_chance: 60 }), deal('film', { bid_budget: 50000, award_chance: 40 }),
  deal('tour', { bid_budget: 120000, actual_budget: 131000 }), deal('catalogue', { bid_budget: 30000 }),
  deal('teaser', { bid_budget: 10000 }), deal('promo', { bid_budget: 40000 }), deal('video'), deal('idea', { bid_budget: 5000 }),
]
const pay = (id, project_id, label, amount, more = {}) => ({ id, project_id, label, amount, due: null, invoiced_on: null, paid_on: null, sort_order: 0, ...more })
const PAYMENTS = [
  pay('pay-1', 'tour', 'Deposit', 40000, { due: '2026-03-15', invoiced_on: '2026-03-01', paid_on: '2026-03-10' }),
  pay('pay-2', 'tour', 'Midpoint', 40000, { due: '2026-11-30', invoiced_on: '2026-10-01' }),
  pay('pay-3', 'tour', 'Final', 40000, { due: '2026-12-11' }),
  pay('pay-4', 'catalogue', 'Final invoice, first half', 5000, { due: '2026-02-28', invoiced_on: '2026-01-30', paid_on: '2026-02-15' }),
  pay('pay-5', 'catalogue', 'Final invoice, second half', 5000, { due: '2026-02-28', invoiced_on: '2026-01-30' }),
  pay('pay-6', 'catalogue', 'Rush fee', 3000, { paid_on: '2026-03-01' }),
  pay('pay-7', 'teaser', 'Kill fee', 2000, { due: '2026-09-30', invoiced_on: '2026-09-01' }),
  pay('pay-8', 'promo', 'Full fee', 20000, { due: '2026-06-30', invoiced_on: '2026-06-01', paid_on: '2026-06-20' }),
  pay('pay-9', 'idea', 'Retainer', 5000, { due: '2026-12-01', invoiced_on: '2026-11-01' }),
]
const REMINDERS = [
  { id: 'r-call', body: 'Call Sam at Acme about the spot', due_at: '2026-12-10T14:00:00Z', done_at: null, project_id: 'spot', client_id: null },
  { id: 'r-late', body: 'Send Zenith the treatment', due_at: '2026-12-01T15:00:00Z', done_at: null, project_id: null, client_id: 'zenith' },
]
const LAST_CHANGES = [
  { project_id: 'spot', last_change_at: '2026-11-25T15:00:00Z' },
  { project_id: 'film', last_change_at: '2026-12-08T09:00:00Z' },
  { project_id: 'tour', last_change_at: '2026-12-08T09:30:00Z' },
  { project_id: 'promo', last_change_at: '2026-09-01T12:00:00Z' },
  { project_id: 'video', last_change_at: '2026-12-01T12:00:00Z' },
]

function world({ money = PROJECTS.map((p) => p.id), deals = DEALS, seats = money } = {}) {
  return createFakePipelineData({ dealAccess: money, managerSeats: seats, projects: PROJECTS, deals, payments: PAYMENTS })
}

/** A fake of the Overview's own reads: answers per method (a value, a function, or an Error to throw), and every call recorded. */
function fakeReads(over = {}) {
  const answers = {
    myOpenReminders: REMINDERS, quietDays: 14, latestBrief: null,
    lastActivity: LAST_CHANGES, nextStepsFor: [], setReminderDone: (id, at) => ({ id, done_at: at }), saveQuietDays: (ws, days) => days,
    ...over,
  }
  const reads = { calls: [] }
  for (const [name, reply] of Object.entries(answers)) {
    reads[name] = vi.fn((...args) => {
      reads.calls.push(name)
      return deliver((async () => {
        if (reply instanceof Error) throw reply
        return typeof reply === 'function' ? reply(...args) : reply
      })())
    })
  }
  return reads
}

function absentError(what) {
  return Object.assign(new Error(`${what} is not on this server yet.`), { absent: true })
}

function show({ who = ADMIN, fake = world(), reads = fakeReads(), live = {}, shown = true, toasts = false } = {}) {
  perms.current = who
  const panels = { openProject: vi.fn(), openClient: vi.fn(), closePanel: vi.fn() }
  const data = delivering(fake)
  const tree = (l, s) => {
    const node = (
      <PipelineDataProvider value={data}>
        <PipelinePanelsContext.Provider value={panels}>
          <PipelineLiveContext.Provider value={l}>
            <PipelineOverview shown={s} reads={reads} />
          </PipelineLiveContext.Provider>
        </PipelinePanelsContext.Provider>
      </PipelineDataProvider>
    )
    return toasts ? <ToastProvider bar="0px">{node}</ToastProvider> : node
  }
  const r = render(tree(live, shown))
  return { ...r, fake, reads, panels, update: ({ live: l = live, shown: s = shown } = {}) => r.rerender(tree(l, s)) }
}

const settle = () => act(async () => { for (let i = 0; i < 10; i += 1) await Promise.resolve() })
/** A read now, with no timer: the Overview reads each time it comes back on screen. */
const readAgain = (view) => { view.update({ shown: false }); view.update({ shown: true }) }
/** The first read has landed. Every block draws from it; until then This week and the rest show their loading rows. */
const loaded = () => screen.findByText('Active projects', { selector: '.ui-stat-label' })
/** Until every answer the screen asked for has arrived and been drawn (release a held answer first). */
async function answered() {
  for (let quiet = 0, rounds = 0; quiet < 2 && rounds < 50; rounds += 1) {
    const waiting = [...inFlight]
    if (waiting.length) {
      quiet = 0
      await act(async () => { await Promise.allSettled(waiting) })
    } else {
      quiet += 1
      await settle()
    }
  }
}
const moneyCalls = (fake) => fake.calls.filter((c) => MONEY_METHODS.includes(c.method)).map((c) => c.method)
const ownMoneyCalls = (reads) => reads.calls.filter((m) => OVERVIEW_MONEY_READS.includes(m))

function tile(label) {
  const stat = screen.getByText(label, { selector: '.ui-stat-label' }).closest('.ui-stat')
  return { value: stat.querySelector('.ui-stat-value')?.textContent, delta: stat.querySelector('.ui-stat-delta')?.textContent }
}

const embedded = () => DEALS.map((d) => ({ ...d, projects: PROJECTS.find((p) => p.id === d.project_id) })).filter((d) => d.projects.sales_stage)
const money = (list) => list.map((t) => formatMoney(t.amount, t.currency)).join(' · ')

describe('the figures are the shared calculations\', for the same rows', () => {
  it('draws the four tiles from a plain call on the rows the screen was given', async () => {
    show()
    await screen.findByText('Active projects', { selector: '.ui-stat-label' })
    const plain = pipelineOverview({ deals: embedded(), payments: PAYMENTS, reminders: REMINDERS, lastChanges: LAST_CHANGES, quietDays: 14 }, CLOCK)
    const h = plain.headline
    expect(tile('Active projects')).toEqual({ value: String(h.activeCount), delta: `${h.projectCount} projects in the Pipeline` })
    expect(tile('Bid pipeline')).toEqual({ value: money(h.bidPipeline), delta: `${h.openBidCount} open bids` })
    expect(tile('Revenue this year')).toEqual({ value: money(h.revenueThisYear), delta: 'Active and delivered, started this year' })
    expect(tile('Outstanding')).toEqual({ value: money(h.outstanding), delta: `${h.overdueCount} payments overdue, ${money(h.overdue)}` })
    // And the figures themselves, so the comparison cannot pass on two equal mistakes.
    expect(tile('Bid pipeline').value).toBe('$80,000 · €50,000')
    expect(tile('Outstanding')).toEqual({ value: '$45,000 · €2,000', delta: '3 payments overdue, $45,000 · €2,000' })
    expect(tile('Active projects')).toEqual({ value: '2', delta: '7 projects in the Pipeline' })
  })

  it('lists this week, the open bids and the next steps the calculations give', async () => {
    show()
    await loaded()
    const week = within(screen.getByRole('region', { name: 'This week' }))
    const rows = week.getAllByRole('listitem').map((li) => li.textContent)
    expect(rows).toEqual([
      'Acme catalogue: Final invoice, second half due$5,000Overdue · Sat, Feb 28',
      'Zenith teaser: Kill fee due€2,000Overdue · Wed, Sep 30',
      'Billboard tour: Midpoint due$40,000Overdue · Mon, Nov 30',
      'Send Zenith the treatmentDoneOverdue · Tue, Dec 1',
      'Zenith launch film startsThu, Dec 10',
      'Call Sam at Acme about the spotDoneThu, Dec 10',
      'Billboard tour: Final due$40,000Fri, Dec 11',
      'Zenith promo endsSat, Dec 12',
    ])
    // The header row is hidden from the accessibility tree; the list's own name says the columns.
    const bids = within(screen.getByRole('list', { name: 'Open bids: project, bid budget, award chance' })).getAllByRole('listitem').map((li) => li.textContent)
    expect(bids).toEqual(['Acme spring spotBidding$80,00060%', 'Billboard music videoDiscovery——', 'Zenith launch filmDiscovery€50,00040%'])
    const steps = within(screen.getByRole('region', { name: 'Needs attention' }))
    expect(steps.getByText('From your data.')).toBeTruthy()
    expect(steps.getAllByRole('listitem').map((li) => li.querySelector('.plo-step-text').textContent)).toEqual([
      'Chase Final invoice, second half', 'Chase Kill fee', 'Chase Midpoint', 'Invoice Final', 'Schedule the rest of the bid budget', 'Add a bid budget and an award chance',
    ])
  })
})

describe('no money request outside the money audience', () => {
  for (const [who, person] of [['a company manager who manages nothing', MANAGER], ['a basic user who manages nothing', BASIC]]) {
    it(`${who} is asked for no deal, payment, last change, next step or brief`, async () => {
      const { fake, reads } = show({ who: person, fake: world({ money: [], seats: [] }) })
      await screen.findByText('No projects of yours in the Pipeline')
      await answered()
      expect(moneyCalls(fake)).toEqual([])
      expect(ownMoneyCalls(reads)).toEqual([])
      expect(reads.calls).toEqual([])
      expect(fake.calls.map((c) => c.method)).toEqual(['listMyManagerSeats'])
      expect(screen.queryByText(/\$|€/)).toBeNull()
    })
  }

  it('the other half: the same manager with a manager seat is asked, and sees the projects they manage', async () => {
    const { fake, reads } = show({ who: MANAGER, fake: world({ money: ['tour'] }) })
    await screen.findByText('Active projects', { selector: '.ui-stat-label' })
    expect(moneyCalls(fake)).toEqual(['listPipelineDeals', 'listPaymentsFor'])
    expect(ownMoneyCalls(reads).sort()).toEqual(['lastActivity', 'nextStepsFor'])
    expect(screen.getByText('You see the projects you manage.')).toBeTruthy()
    expect(tile('Active projects')).toEqual({ value: '1', delta: '1 project in the Pipeline' })
  })

  it('an admin is not asked whether they manage anything, and is the only one asked for the brief', async () => {
    const admin = show({ reads: fakeReads({ latestBrief: { at: '2026-12-09T14:00:00Z', text: '# Pipeline\nTwo bids are waiting on Acme.' } }) })
    await screen.findByText('Active projects', { selector: '.ui-stat-label' })
    expect(admin.fake.calls.map((c) => c.method)).not.toContain('listMyManagerSeats')
    expect(admin.reads.calls).toContain('latestBrief')
    expect(screen.queryByText('You see the projects you manage.')).toBeNull()
    cleanup()
    const manager = show({ who: MANAGER })
    await screen.findByText('Active projects', { selector: '.ui-stat-label' })
    expect(manager.reads.calls).not.toContain('latestBrief')
  })
})

describe('the brief', () => {
  it('shows the first line of the latest brief to an admin, and unfolds the whole brief', async () => {
    show({ reads: fakeReads({ latestBrief: { at: '2026-12-09T14:00:00Z', text: '# Pipeline\nTwo bids are waiting on Acme.\n\n- Call Lee' } }) })
    const line = await screen.findByRole('button', { name: /Latest brief, Dec 9/ })
    expect(line.textContent).toContain('Pipeline')
    expect(line.getAttribute('aria-expanded')).toBe('false')
    fireEvent.click(line)
    expect(line.getAttribute('aria-expanded')).toBe('true')
    expect(screen.getByText('Two bids are waiting on Acme.')).toBeTruthy()
    expect(screen.getByText('Call Lee')).toBeTruthy()
  })

  it('fetches no picture a brief names', async () => {
    show({ reads: fakeReads({ latestBrief: { at: '2026-12-09T14:00:00Z', text: 'Bids\n\n![figures](https://example.com/p.png?bid=80000)' } }) })
    fireEvent.click(await screen.findByRole('button', { name: /Latest brief, Dec 9/ }))
    expect(document.querySelector('img')).toBeNull()
  })

  it('draws nothing when there is no brief', async () => {
    show()
    await screen.findByText('Active projects', { selector: '.ui-stat-label' })
    expect(screen.queryByText(/Latest brief/)).toBeNull()
  })
})

describe('loading, empty, error, and not on this server yet', () => {
  it('shows placeholders while the deals are on their way, then the figures', async () => {
    const fake = world()
    const held = fake.hold('listPipelineDeals')
    show({ fake })
    expect(screen.getByRole('status', { name: 'Loading the figures' })).toBeTruthy()
    expect(screen.getByRole('status', { name: 'Loading this week' })).toBeTruthy()
    expect(screen.getByRole('status', { name: 'Loading the open bids' })).toBeTruthy()
    expect(screen.getByRole('status', { name: 'Loading what needs attention' })).toBeTruthy()
    expect(screen.getByRole('status', { name: 'Loading the projects' })).toBeTruthy()
    held.release()
    await screen.findByText('Active projects', { selector: '.ui-stat-label' })
    expect(screen.queryByRole('status', { name: 'Loading the figures' })).toBeNull()
  })

  it('says what is empty in each block for a company with no deals', async () => {
    show({ fake: world({ deals: [] }), reads: fakeReads({ myOpenReminders: [] }) })
    await screen.findByText('Nothing due this week')
    expect(screen.getByText('No open bids')).toBeTruthy()
    expect(screen.getByText('Nothing needs doing right now.')).toBeTruthy()
    expect(screen.getByText('No projects in this period')).toBeTruthy()
    fireEvent.click(screen.getByRole('tab', { name: /Quiet/ }))
    expect(screen.getByText('Nothing has gone quiet.')).toBeTruthy()
    expect(tile('Bid pipeline')).toEqual({ value: '$0', delta: '0 open bids' })
  })

  it('says a failed read in its own words, never the database text, and reads again on Try again', async () => {
    const fake = world()
    fake.refuseNext('listPipelineDeals', { code: 'XX000', message: 'TypeError: Failed to fetch <html>' })
    show({ fake })
    expect(await screen.findByText('The Pipeline could not be read.')).toBeTruthy()
    expect(screen.queryByText(/Failed to fetch|html/)).toBeNull()
    expect(screen.queryByText('Active projects', { selector: '.ui-stat-label' })).toBeNull()
    // Try again: the failure's words go while the read runs.
    const held = fake.hold('listPipelineDeals')
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }))
    await waitFor(() => expect(screen.queryByText(/could not be read/)).toBeNull())
    held.release()
    await screen.findByText('Active projects', { selector: '.ui-stat-label' })
  })

  it('asks the person to sign in when the session has ended, in the data module\'s own words', async () => {
    const fake = world()
    fake.refuseNext('listPipelineDeals', { code: 'signed_out', message: 'Sign in to your workspace to see clients and deals.' })
    show({ fake })
    expect(await screen.findByText('Sign in to your workspace to see clients and deals.')).toBeTruthy()
  })

  it('keeps the last figures when a later read fails, says they are from the last read, and keeps saying so while a live read runs', async () => {
    const fake = world()
    const view = show({ fake })
    await screen.findByText('Active projects', { selector: '.ui-stat-label' })
    fake.refuseNext('listPipelineDeals', { code: 'XX000', message: 'The connection dropped.' })
    view.update({ live: { project_deals: 1 } })
    expect(await screen.findByText('The Pipeline could not be read. The figures below are from the last read.', {}, LIVE)).toBeTruthy()
    expect(tile('Bid pipeline').value).toBe('$80,000 · €50,000')
    const held = fake.hold('listPipelineDeals')
    view.update({ live: { project_deals: 2 } })
    await waitFor(() => expect(moneyCalls(view.fake).filter((m) => m === 'listPipelineDeals').length).toBe(3), LIVE)
    expect(screen.getByText('The Pipeline could not be read. The figures below are from the last read.')).toBeTruthy()
    held.release()
    await waitFor(() => expect(screen.queryByText(/could not be read/)).toBeNull())
  })

  it('says the Pipeline is not on this server yet when the deals table is missing', async () => {
    const fake = world()
    fake.refuseNext('listPipelineDeals', { code: '42P01', message: 'relation "project_deals" does not exist' })
    show({ fake })
    expect(await screen.findByText('The Pipeline is not on this server yet.')).toBeTruthy()
  })

  it('leaves out quietly what this server does not have yet, and says what failed', async () => {
    show({ reads: fakeReads({ latestBrief: absentError('The latest brief'), nextStepsFor: absentError('Next steps'), myOpenReminders: new Error('Your reminders could not be read: timeout.') }) })
    expect(await screen.findByText('Some parts could not be read: your reminders. The rest is up to date.')).toBeTruthy()
    expect(screen.queryByText(/Latest brief/)).toBeNull()
    expect(tile('Bid pipeline').value).toBe('$80,000 · €50,000')
  })

  it('says when quiet projects cannot be worked out on this server, and shows no count for them', async () => {
    show({ reads: fakeReads({ lastActivity: absentError('When projects last changed') }) })
    await screen.findByText('Active projects', { selector: '.ui-stat-label' })
    const quietTab = screen.getByRole('tab', { name: /Quiet/ })
    expect(quietTab.textContent).toBe('Quiet')
    fireEvent.click(quietTab)
    expect(screen.getByText('Quiet projects are not on this server yet.')).toBeTruthy()
  })

  it('drops the "no projects" sentence when a later read for the same person fails', async () => {
    const fake = world({ seats: [] })
    const view = show({ who: MANAGER, fake })
    await screen.findByText('No projects of yours in the Pipeline')
    fake.world.managerSeats.push('tour')
    fake.refuseNext('listPipelineDeals', { code: 'XX000', message: 'The deals could not be read.' })
    view.update({ live: { project_deals: 1 } })
    expect(await screen.findByText('The Pipeline could not be read.', {}, LIVE)).toBeTruthy()
    expect(screen.queryByText('No projects of yours in the Pipeline')).toBeNull()
    // Nothing is drawn but the failure: no tiles, no "from the last read", and no Recent activity (which reads history).
    expect(screen.queryByText('Active projects', { selector: '.ui-stat-label' })).toBeNull()
    expect(screen.queryByText(/from the last read/)).toBeNull()
    expect(screen.queryByTestId('recent-activity')).toBeNull()
    expect(screen.queryByText('You see the projects you manage.')).toBeNull()
  })

  it("writes another year's date without its weekday, so it fits the column", async () => {
    const fake = createFakePipelineData({ dealAccess: ['tour'], projects: PROJECTS, deals: DEALS, payments: [pay('old', 'tour', 'Last year', 500, { due: '2025-11-30', invoiced_on: '2025-11-01' })] })
    show({ fake, reads: fakeReads({ myOpenReminders: [] }) })
    await loaded()
    const week = within(screen.getByRole('region', { name: 'This week' }))
    expect(await week.findByText('Overdue · Nov 30, 2025')).toBeTruthy()
  })
})

describe('who is asking', () => {
  it("clears the last company's figures when the person switches company, and reads the new one's", async () => {
    const view = show()
    await screen.findByText('Active projects', { selector: '.ui-stat-label' })
    expect(tile('Bid pipeline').value).toBe('$80,000 · €50,000')
    const held = view.fake.hold('listPipelineDeals')
    perms.current = { ...ADMIN, workspaceId: 'ws-2' }
    view.update()
    expect(screen.queryByText('Active projects', { selector: '.ui-stat-label' })).toBeNull()
    expect(screen.getByRole('status', { name: 'Loading the figures' })).toBeTruthy()
    held.release()
    await screen.findByText('Active projects', { selector: '.ui-stat-label' })
  })

  it('shows nothing of the last person once signed out', async () => {
    const view = show()
    await screen.findByText('Active projects', { selector: '.ui-stat-label' })
    perms.current = { ready: true, role: null, userId: null, workspaceId: null }
    view.update()
    expect(screen.queryByText('Active projects', { selector: '.ui-stat-label' })).toBeNull()
    expect(screen.queryByText(/\$|€/)).toBeNull()
  })
})

describe('it reads only while shown, and again at a change', () => {
  it('reads nothing while the tab is hidden, and reads when it is shown', async () => {
    const view = show({ shown: false })
    await answered()
    expect(view.fake.calls).toEqual([])
    expect(view.reads.calls).toEqual([])
    view.update({ shown: true })
    await screen.findByText('Active projects', { selector: '.ui-stat-label' })
    expect(moneyCalls(view.fake)).toEqual(['listPipelineDeals', 'listPaymentsFor'])
  })

  it('reads once on mounting, and no more until something changes', async () => {
    const view = show()
    await screen.findByText('Active projects', { selector: '.ui-stat-label' })
    await new Promise((r) => setTimeout(r, 600))
    expect(moneyCalls(view.fake)).toEqual(['listPipelineDeals', 'listPaymentsFor'])
  })

  it('reads again once a burst of live changes settles, and tells Recent activity once', async () => {
    const view = show()
    await screen.findByText('Active projects', { selector: '.ui-stat-label' })
    expect(screen.getByTestId('recent-activity').getAttribute('data-refresh-key')).toBe('1')
    view.update({ live: { project_payments: 1 } })
    view.update({ live: { project_payments: 2 } })
    view.update({ live: { project_payments: 3 } })
    await waitFor(() => expect(moneyCalls(view.fake).filter((m) => m === 'listPipelineDeals').length).toBe(2), LIVE)
    await waitFor(() => expect(screen.getByTestId('recent-activity').getAttribute('data-refresh-key')).toBe('2'))
    await new Promise((r) => setTimeout(r, 600))
    expect(moneyCalls(view.fake).filter((m) => m === 'listPipelineDeals').length).toBe(2)
    expect(screen.getByTestId('recent-activity').getAttribute('data-refresh-key')).toBe('2')
    expect(screen.getByTestId('recent-activity').getAttribute('data-name')).toBe('Billboard tour')
  })

  it('reads nothing at a change while hidden, and once when shown again', async () => {
    const view = show()
    await screen.findByText('Active projects', { selector: '.ui-stat-label' })
    view.update({ shown: false })
    view.update({ shown: false, live: { project_deals: 1 } })
    await new Promise((r) => setTimeout(r, 600))
    expect(moneyCalls(view.fake).filter((m) => m === 'listPipelineDeals').length).toBe(1)
    view.update({ shown: true, live: { project_deals: 1 } })
    await waitFor(() => expect(moneyCalls(view.fake).filter((m) => m === 'listPipelineDeals').length).toBe(2))
    await new Promise((r) => setTimeout(r, 600))
    expect(moneyCalls(view.fake).filter((m) => m === 'listPipelineDeals').length).toBe(2)
  })

  it('reads once when it comes back, even as the pane moves its counters at the same moment', async () => {
    const view = show()
    await screen.findByText('Active projects', { selector: '.ui-stat-label' })
    view.update({ shown: false })
    view.update({ shown: true, live: { project_deals: 1, project_payments: 1 } })
    await waitFor(() => expect(moneyCalls(view.fake).filter((m) => m === 'listPipelineDeals').length).toBe(2))
    await new Promise((r) => setTimeout(r, 600))
    expect(moneyCalls(view.fake).filter((m) => m === 'listPipelineDeals').length).toBe(2)
  })

  it('never lets an older read land over a newer one', async () => {
    const answers = []
    const data = {
      listPipelineDeals: vi.fn(() => new Promise((resolve) => answers.push(resolve))),
      listPaymentsFor: vi.fn(async () => []),
      subscribePipeline: () => () => {},
    }
    const view = show({ fake: data })
    await waitFor(() => expect(answers.length).toBe(1))
    view.update({ live: { project_deals: 1 } })
    await waitFor(() => expect(answers.length).toBe(2), LIVE)
    const rows = (bid) => embedded().filter((d) => d.project_id === 'spot').map((d) => ({ ...d, bid_budget: bid }))
    await act(async () => { answers[1](rows(90000)) })
    await screen.findByText('$90,000', { selector: '.ui-stat-value' })
    await act(async () => { answers[0](rows(10)) })
    await answered()
    expect(tile('Bid pipeline').value).toBe('$90,000')
  })

  it("reads again when a project's own row changes on the company's channel", async () => {
    const view = show()
    await screen.findByText('Active projects', { selector: '.ui-stat-label' })
    act(() => { for (const cb of rabbit.listeners) cb({ table: 'projects', op: 'UPDATE', record: { id: 'spot' } }) })
    await waitFor(() => expect(moneyCalls(view.fake).filter((m) => m === 'listPipelineDeals').length).toBe(2), LIVE)
  })
})

describe('what a person can do from the Overview', () => {
  it('marks a reminder done at once, and Undo in the toast brings it back', async () => {
    const view = show({ toasts: true })
    await loaded()
    const week = within(screen.getByRole('region', { name: 'This week' }))
    const row = (await week.findByText('Call Sam at Acme about the spot')).closest('li')
    fireEvent.click(within(row).getByRole('button', { name: 'Done' }))
    await waitFor(() => expect(week.queryByText('Call Sam at Acme about the spot')).toBeNull())
    expect(view.reads.setReminderDone).toHaveBeenCalledWith('r-call', expect.stringMatching(/^\d{4}-\d{2}-\d{2}T/))
    fireEvent.click(await screen.findByRole('button', { name: 'Undo' }))
    await waitFor(() => expect(week.getByText('Call Sam at Acme about the spot')).toBeTruthy())
    expect(view.reads.setReminderDone).toHaveBeenLastCalledWith('r-call', null)
  })

  it('keeps a reminder done when a read that left before the press lands after it', async () => {
    let answerOld = null
    let calls = 0
    const reads = fakeReads({
      myOpenReminders: () => {
        calls += 1
        return calls === 2 ? new Promise((resolve) => { answerOld = () => resolve(REMINDERS) }) : REMINDERS
      },
    })
    const view = show({ reads })
    await loaded()
    const week = within(screen.getByRole('region', { name: 'This week' }))
    readAgain(view)
    expect(answerOld).not.toBeNull()
    const row = week.getByText('Call Sam at Acme about the spot').closest('li')
    fireEvent.click(within(row).getByRole('button', { name: 'Done' }))
    await waitFor(() => expect(week.queryByText('Call Sam at Acme about the spot')).toBeNull())
    // The read that left before Done comes back with the reminder still open: it must not reopen it.
    await act(async () => { answerOld() })
    await answered()
    expect(week.queryByText('Call Sam at Acme about the spot')).toBeNull()
  })

  it('lets go of a pressed reminder once a later read has landed: reopened elsewhere, it shows again', async () => {
    // The database keeps listing it open (another window reopened it after the press).
    const view = show({ reads: fakeReads({ myOpenReminders: REMINDERS }) })
    await loaded()
    const week = within(screen.getByRole('region', { name: 'This week' }))
    fireEvent.click(within((await week.findByText('Call Sam at Acme about the spot')).closest('li')).getByRole('button', { name: 'Done' }))
    await waitFor(() => expect(week.queryByText('Call Sam at Acme about the spot')).toBeNull())
    // The write has returned; a read that starts after it lands.
    await answered()
    readAgain(view)
    await answered()
    expect(week.getByText('Call Sam at Acme about the spot')).toBeTruthy()
  })

  it('brings a reminder back on Undo even after a later read dropped it as done', async () => {
    let done = false
    const reads = fakeReads({
      myOpenReminders: () => (done ? REMINDERS.filter((r) => r.id !== 'r-call') : REMINDERS),
      setReminderDone: (id, at) => { done = at !== null; return { id, done_at: at } },
    })
    const view = show({ reads, toasts: true })
    await loaded()
    const week = within(screen.getByRole('region', { name: 'This week' }))
    fireEvent.click(within((await week.findByText('Call Sam at Acme about the spot')).closest('li')).getByRole('button', { name: 'Done' }))
    await waitFor(() => expect(week.queryByText('Call Sam at Acme about the spot')).toBeNull())
    // A read after the write has returned: the database no longer lists it.
    await answered()
    readAgain(view)
    expect(view.reads.myOpenReminders).toHaveBeenCalledTimes(2)
    await answered()
    expect(week.queryByText('Call Sam at Acme about the spot')).toBeNull()
    fireEvent.click(await screen.findByRole('button', { name: 'Undo' }))
    await waitFor(() => expect(week.getByText('Call Sam at Acme about the spot')).toBeTruthy())
  })

  it('puts a reminder back and says why when the database refuses', async () => {
    show({ reads: fakeReads({ setReminderDone: new Error('The reminder could not be changed: it is gone, or it is not yours.') }) })
    await loaded()
    const week = within(screen.getByRole('region', { name: 'This week' }))
    const row = (await week.findByText('Call Sam at Acme about the spot')).closest('li')
    fireEvent.click(within(row).getByRole('button', { name: 'Done' }))
    expect(await week.findByRole('alert')).toBeTruthy()
    expect(week.getByText('The reminder could not be changed: it is gone, or it is not yours.')).toBeTruthy()
    expect(week.getByText('Call Sam at Acme about the spot')).toBeTruthy()
  })

  it('opens a project\'s panel from its name, and a client\'s from a reminder about the client', async () => {
    const view = show()
    await loaded()
    const bids = within(screen.getByRole('region', { name: 'Bid pipeline' }))
    fireEvent.click(bids.getByRole('button', { name: 'Acme spring spot' }))
    expect(view.panels.openProject).toHaveBeenCalledWith('spot')
    fireEvent.click(within(screen.getByRole('region', { name: 'This week' })).getByRole('button', { name: 'Send Zenith the treatment' }))
    expect(view.panels.openClient).toHaveBeenCalledWith('zenith')
  })

  it('lists quiet projects and lets an admin change the number of days, from 1 to 90', async () => {
    const view = show()
    await screen.findByText('Active projects', { selector: '.ui-stat-label' })
    fireEvent.click(screen.getByRole('tab', { name: /Quiet/ }))
    const attention = within(screen.getByRole('region', { name: 'Needs attention' }))
    expect(attention.getByText('No changes for 14 days or more.')).toBeTruthy()
    expect(attention.getAllByRole('listitem').map((li) => li.textContent)).toEqual(['Zenith promoActive99 daysSep 1', 'Acme spring spotBidding14 daysNov 25'])
    fireEvent.click(attention.getByRole('button', { name: 'Change' }))
    // The Admin terminal's own control, inside the popover.
    const dialog = within(screen.getByRole('dialog', { name: 'Quiet after' }))
    const choice = dialog.getByRole('combobox', { name: 'Quiet after' })
    fireEvent.change(choice, { target: { value: 'custom' } })
    const days = dialog.getByRole('textbox', { name: 'Days' })
    fireEvent.change(days, { target: { value: '0' } })
    fireEvent.blur(days)
    expect(dialog.getByText('Enter a whole number of days from 1 to 90.')).toBeTruthy()
    expect(view.reads.saveQuietDays).not.toHaveBeenCalled()
    fireEvent.change(choice, { target: { value: '30' } })
    await waitFor(() => expect(view.reads.saveQuietDays).toHaveBeenCalledWith('ws-1', 30))
    expect(await attention.findByText('No changes for 30 days or more.')).toBeTruthy()
    // The popover closes once its own save has returned, a moment after the figure changes.
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Quiet after' })).toBeNull())
    expect(attention.getAllByRole('listitem').map((li) => li.textContent)).toEqual(['Zenith promoActive99 daysSep 1'])
  })

  it('says why the setting was not saved, and keeps the popover open', async () => {
    show({ reads: fakeReads({ saveQuietDays: new Error('Only an admin with two-factor sign-in may change the assistant’s settings.') }) })
    await screen.findByText('Active projects', { selector: '.ui-stat-label' })
    fireEvent.click(screen.getByRole('tab', { name: /Quiet/ }))
    fireEvent.click(screen.getByRole('button', { name: 'Change' }))
    const dialog = within(screen.getByRole('dialog', { name: 'Quiet after' }))
    fireEvent.change(dialog.getByRole('combobox', { name: 'Quiet after' }), { target: { value: '7' } })
    expect(await dialog.findByRole('alert')).toBeTruthy()
    expect(dialog.getByText('Only an admin with two-factor sign-in may change the assistant’s settings.')).toBeTruthy()
    expect(screen.getByText('No changes for 14 days or more.')).toBeTruthy()
  })

  it('gives no Change to anyone but an admin', async () => {
    show({ who: MANAGER })
    await screen.findByText('Active projects', { selector: '.ui-stat-label' })
    fireEvent.click(screen.getByRole('tab', { name: /Quiet/ }))
    expect(screen.getByText('No changes for 14 days or more.')).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Change' })).toBeNull()
  })

  it("shows the assistant's own next steps for the projects it wrote them for, the data's for every other, and every late payment", async () => {
    show({ reads: fakeReads({ nextStepsFor: [{ project_id: 'tour', written_at: '2026-12-09T14:04:00Z', items: [{ text: 'Ask Billboard about the next payment.' }] }] }) })
    const attention = within(await screen.findByRole('region', { name: 'Needs attention' }))
    expect(await attention.findByText('Written by WILSON where it has written them (Dec 9, 9:04 AM); the rest from your data.')).toBeTruthy()
    expect(attention.getAllByRole('listitem').map((li) => li.querySelector('.plo-step-text').textContent)).toEqual([
      'Ask Billboard about the next payment.',
      // The tour's late Midpoint stays (it is counted on the tile); its "Invoice Final" gives way to the assistant's step.
      'Chase Final invoice, second half', 'Chase Kill fee', 'Chase Midpoint', 'Schedule the rest of the bid budget', 'Add a bid budget and an award chance',
    ])
    expect(attention.getByRole('tab', { name: /Next steps/ }).textContent).toContain('6')
  })

  it('says only "Written by WILSON" when the assistant wrote for every project that asks for anything and nothing is late', async () => {
    const fake = createFakePipelineData({ dealAccess: PROJECTS.map((p) => p.id), managerSeats: [], projects: PROJECTS, deals: DEALS, payments: [] })
    const written = ['catalogue', 'promo', 'tour', 'video'].map((id) => ({ project_id: id, written_at: '2026-12-09T14:04:00Z', items: [{ text: `Look at ${id}.` }] }))
    show({ fake, reads: fakeReads({ nextStepsFor: written }) })
    const attention = within(await screen.findByRole('region', { name: 'Needs attention' }))
    expect(await attention.findByText('Written by WILSON, Dec 9, 9:04 AM.')).toBeTruthy()
  })

  it('remembers the tab of Needs attention on this device', async () => {
    show()
    await screen.findByText('Active projects', { selector: '.ui-stat-label' })
    fireEvent.click(screen.getByRole('tab', { name: /Quiet/ }))
    expect(globalThis.localStorage.getItem(OVERVIEW_KEYS.attention)).toBe('quiet')
  })
})

describe('the pie', () => {
  it('splits this year\'s projects by stage, says what it adds up, and how many are placed by the day they were created', async () => {
    show()
    const pie = within(await screen.findByRole('region', { name: 'Projects' }))
    const chart = await pie.findByRole('img')
    expect(chart.getAttribute('aria-label')).toBe('Discovery: 2 projects; Active: 2 projects; Cancelled: 1 project')
    expect(pie.getByText('5 projects · $120,000 · €100,000 · starting Jan 1 to Dec 31, 2026 · 2 more outside this period')).toBeTruthy()
    expect(pie.getByText('2 projects have no start date and are placed by the day they were created.')).toBeTruthy()
  })

  it('says it of one project in the singular, and says nothing when every project has a start date', async () => {
    show()
    const pie = within(await screen.findByRole('region', { name: 'Projects' }))
    await pie.findByRole('img')
    fireEvent.click(pie.getByRole('tab', { name: 'Current' }))
    expect(pie.getByText('1 project has no start date and is placed by the day it was created.')).toBeTruthy()
    fireEvent.change(pie.getByRole('combobox', { name: 'Period' }), { target: { value: 'quarter' } })
    expect(pie.getByText('1 project has no start date and is placed by the day it was created.')).toBeTruthy()
    cleanup()
    globalThis.localStorage.clear()
    show({ fake: world({ deals: DEALS.filter((d) => ['spot', 'tour', 'promo'].includes(d.project_id)) }) })
    const dated = within(await screen.findByRole('region', { name: 'Projects' }))
    await dated.findByRole('img')
    expect(dated.queryByText(/no start date/)).toBeNull()
  })

  it("shows the shared file's shares, which add up to 100: three equal slices are 34, 33 and 33", async () => {
    const three = ['film', 'tour', 'teaser']
    show({ fake: world({ deals: DEALS.filter((d) => three.includes(d.project_id)) }), reads: fakeReads({ myOpenReminders: [] }) })
    const pie = within(await screen.findByRole('region', { name: 'Projects' }))
    const shares = []
    for (const entry of await pie.findAllByRole('listitem')) {
      fireEvent.focus(entry)
      shares.push(pie.getByRole('tooltip').textContent.match(/(\d+)%/)[1])
      fireEvent.blur(entry)
    }
    expect(shares).toEqual(['34', '33', '33'])
  })

  it('opens a slice\'s popup from the key, by focus', async () => {
    show()
    const pie = within(await screen.findByRole('region', { name: 'Projects' }))
    const entry = (await pie.findAllByRole('listitem')).find((li) => li.textContent.startsWith('Active'))
    fireEvent.focus(entry)
    const pop = within(pie.getByRole('tooltip'))
    expect(pop.getByText('2 projects, 40%')).toBeTruthy()
    expect(pop.getByText('$120,000 · €40,000')).toBeTruthy()
  })
})
