/** @vitest-environment jsdom */
// =============================================================================
// R.A.B.B.I.T.'s bid total and actual cost beside a deal's typed numbers: the
// loader's two figures are the Budget tab's Topsheet's for Salt Hours on the
// fixtures; nothing is read for a person outside the money audience; one
// read per opening; no figure for a project with no budget lines, or when a
// read fails; "Use this" copies a figure into its typed number and saves it.
// =============================================================================

import { describe, it, expect, vi, afterEach } from 'vitest'
import { render, screen, waitFor, cleanup, fireEvent, act } from '@testing-library/react'

const perms = vi.hoisted(() => ({ current: null }))
const rabbit = vi.hoisted(() => ({ current: null }))
// The Budget tab's team source on the cloud: the company's roster (useTeamMembers).
const roster = vi.hoisted(() => ({ current: { members: [], loading: false, error: null } }))
vi.mock('../../components/TeamMembers/useTeamMembers', () => ({ useTeamMembers: () => roster.current }))
// The rate card in use, as the Budget tab reads it (useRateCard).
const rateCard = vi.hoisted(() => ({ current: { entries: [], settled: true, error: null } }))
vi.mock('../../components/RateCard/useRateCard', () => ({ useRateCard: () => rateCard.current }))
vi.mock('../../cloud/auth/supabaseClient', () => ({ supabase: {}, hydrateSupabase: async () => {} }))
vi.mock('../../permissions/usePermissions', () => ({ usePermissions: () => perms.current }))
vi.mock('../../tools/rabbit_v0.1.0/state/RabbitProvider', () => ({ useRabbit: () => rabbit.current }))

const { buildDevFixtures } = await import('../../dev/fixtures/install')
const { PROJECT } = await import('../../dev/fixtures/data/project')
const { WORKSPACE_ID } = await import('../../dev/fixtures/data/workspace')
const { PIPELINE_IDS } = await import('../../dev/fixtures/pipelineFixtures')
const { loadRabbitRows, rabbitFiguresFrom } = await import('./rabbitFigures')
// The rows read, then priced: what the deal card does, in one call.
const loadRabbitFigures = async (adapter, { projectId, project, members, rateCardEntries }) => rabbitFiguresFrom(await loadRabbitRows(adapter, projectId), { project, members, rateCardEntries })
const { ProjectCommercialFields } = await import('./ProjectCommercialFields')
const { PipelineDataProvider } = await import('../data/PipelineDataContext')
const { formatMoney } = await import('../../tools/rabbit_v0.1.0/components/CurrencyDisplay')

afterEach(cleanup)

// The Budget tab's Topsheet for Salt Hours on the fixtures, Bid and Actual
// (src/tools/rabbit_v0.1.0/views/topsheetFixtures.test.jsx pins its row).
const TOPSHEET_BID = '$40,439'
const TOPSHEET_ACTUAL = '$37,974'
const SALT = PROJECT.id
const READS = ['listBudgetLines', 'listBudgetActuals', 'listExpenses', 'listTasks', 'listProjectMembers']
const SLOW = { timeout: 3000 }

/**
 * The fixtures, with every read the loader makes counted, shaped as the
 * cloud adapter is: it has no listTeamMembers (F5 removed it; the roster is
 * useTeamMembers'). The roster is the fixtures' people, as the Budget tab's.
 */
async function world(variant = null) {
  const fx = buildDevFixtures({ variant })
  const inner = fx.rabbitAdapter()
  const members = await inner.listTeamMembers(WORKSPACE_ID)
  const adapter = Object.fromEntries(Object.entries(inner).filter(([k]) => k !== 'listTeamMembers').map(([k, v]) => [k, typeof v === 'function' ? vi.fn((...a) => v(...a)) : v]))
  perms.current = { ...fx.permissions, ready: true, can: () => true }
  rabbit.current = { getAdapter: () => adapter, adapterMode: 'supabase' }
  roster.current = { members, loading: false, error: null }
  const entries = await defaultEntries(inner)
  rateCard.current = { entries, settled: true, error: null }
  return { fx, adapter, api: fx.pipeline.api, members, entries }
}

/** The company's default card's entries, as the Budget tab opens on. */
async function defaultEntries(adapter) {
  const cards = await adapter.listRateCards(WORKSPACE_ID)
  const c = cards.find((x) => x.is_default) || cards.find((x) => x.type === 'general') || cards[0]
  return c ? adapter.listRateCardEntries(c.id) : []
}
const readsMade = (adapter) => READS.reduce((n, r) => n + adapter[r].mock.calls.length, 0)
const card = (fx, projectId, money) => render(
  <PipelineDataProvider value={fx.pipeline.api}><ProjectCommercialFields projectId={projectId} money={money} /></PipelineDataProvider>,
)

describe('the two figures are the Budget tab\'s', () => {
  it('Salt Hours on the fixtures: the loader\'s bid total and actual cost are the Topsheet\'s Bid and Actual', async () => {
    const { adapter, fx, members, entries } = await world()
    const project = (await adapter.loadProject(SALT)).project
    const figures = await loadRabbitFigures(adapter, { projectId: SALT, workspaceId: WORKSPACE_ID, project, members, rateCardEntries: entries })
    expect(formatMoney(figures.bid, 'USD')).toBe(TOPSHEET_BID)
    expect(formatMoney(figures.actual, 'USD')).toBe(TOPSHEET_ACTUAL)
    // From the data module's own row, as the deal card reads it: the same.
    const sales = await fx.pipeline.api.getProjectSales(SALT)
    expect(await loadRabbitFigures(adapter, { projectId: SALT, workspaceId: WORKSPACE_ID, project: sales, members, rateCardEntries: entries })).toEqual(figures)
  })

  it('a task the open bid version set aside counts no more than one that is gone (the Budget tab reads the live tasks)', async () => {
    // A priced task: a seated member priced on the default card, and a task in that role.
    const setUp = async () => {
      const w = await world()
      const cards = await w.adapter.listRateCards(WORKSPACE_ID)
      const card = cards.find((c) => c.is_default) || cards.find((c) => c.type === 'general') || cards[0]
      const member = (await w.adapter.listProjectMembers(SALT))[0]
      w.fx.store.rateCardEntries.push({ id: 'rce-probe', rate_card_id: card.id, member_id: member.user_id, role_slug: 'probe-role', wage: 500 })
      w.fx.store.tasks.push({ id: 'task-probe', project_id: SALT, title: 'Probe', assigned_role_slug: 'probe-role', bid_days: 2, deleted_at: null, set_aside_at: null })
      const project = (await w.adapter.loadProject(SALT)).project
      const rateCardEntries = await w.adapter.listRateCardEntries(card.id)
      const figures = () => loadRabbitFigures(w.adapter, { projectId: SALT, workspaceId: WORKSPACE_ID, project, members: w.members, rateCardEntries })
      return { w, figures }
    }
    const live = await setUp()
    const counted = await live.figures()
    const aside = await setUp()
    aside.w.fx.store.tasks.find((t) => t.id === 'task-probe').set_aside_at = '2026-12-01T10:00:00Z'
    const withAside = await aside.figures()
    const gone = await setUp()
    gone.w.fx.store.tasks = gone.w.fx.store.tasks.filter((t) => t.id !== 'task-probe')
    const withoutIt = await gone.figures()
    expect(withAside).toEqual(withoutIt)
    // It counts while live: the test has teeth.
    expect(counted.bid).toBeGreaterThan(withoutIt.bid)
  })

  it('a project with no budget lines has no figure, never a zero', async () => {
    const { adapter, api, members, entries } = await world()
    const sales = await api.getProjectSales(PIPELINE_IDS.projects.acmeLaunch)
    expect(await loadRabbitFigures(adapter, { projectId: PIPELINE_IDS.projects.acmeLaunch, workspaceId: WORKSPACE_ID, project: sales, members, rateCardEntries: entries })).toBeNull()
  })
})

describe('in the deal card', () => {
  it('drawn beside the typed numbers for the money audience, read once per opening', async () => {
    const { fx, adapter } = await world()
    card(fx, SALT, { ready: true, allowed: true, failed: false })
    await screen.findByText(`R.A.B.B.I.T. bid total ${TOPSHEET_BID}`, {}, SLOW)
    expect(screen.getByText(`R.A.B.B.I.T. actual cost ${TOPSHEET_ACTUAL}`)).toBeTruthy()
    expect(adapter.listBudgetLines).toHaveBeenCalledTimes(1)
    // A live change reads the deal again, not R.A.B.B.I.T.'s rows.
    act(() => { fx.pipeline.emit('project_deals', 'UPDATE', { id: 'x', project_id: SALT }) })
    await act(async () => { await new Promise((r) => setTimeout(r, 20)) })
    expect(adapter.listBudgetLines).toHaveBeenCalledTimes(1)
  })

  it('outside the money audience nothing of R.A.B.B.I.T.\'s budget is read', async () => {
    const { fx, adapter } = await world('member')
    card(fx, SALT, { ready: true, allowed: false, failed: false })
    await screen.findByText('Active', {}, SLOW)
    await act(async () => { await new Promise((r) => setTimeout(r, 20)) })
    expect(readsMade(adapter)).toBe(0)
    expect(screen.queryByText(/R\.A\.B\.B\.I\.T\./)).toBeNull()
  })

  it('a read that fails: no figure, and nothing said (the typed numbers are the truth)', async () => {
    const { fx, adapter } = await world()
    adapter.listBudgetActuals.mockImplementation(async () => { throw new Error('connection failure') })
    card(fx, SALT, { ready: true, allowed: true, failed: false })
    await screen.findByText('Bid budget', {}, SLOW)
    await act(async () => { await new Promise((r) => setTimeout(r, 20)) })
    expect(adapter.listBudgetActuals).toHaveBeenCalled()
    expect(screen.queryByText(/R\.A\.B\.B\.I\.T\./)).toBeNull()
    expect(screen.queryByRole('alert')).toBeNull()
  })

  it('"Use this" copies a figure into its typed number and saves it as an edit', async () => {
    const { fx } = await world()
    card(fx, SALT, { ready: true, allowed: true, failed: false })
    const line = await screen.findByText(`R.A.B.B.I.T. actual cost ${TOPSHEET_ACTUAL}`, {}, SLOW)
    fireEvent.click(line.querySelector('button'))
    await waitFor(async () => expect(formatMoney((await fx.pipeline.api.getDeal(SALT)).actual_budget, 'USD')).toBe(TOPSHEET_ACTUAL), SLOW)
  })
})

describe('the team and the rate card are the Budget tab\'s own (review round 1)', () => {
  it('the rate card\'s entries come from useRateCard: a priced member\'s task counts in the drawn bid total', async () => {
    const w = await world()
    const member = (await w.adapter.listProjectMembers(SALT))[0]
    w.fx.store.tasks.push({ id: 'task-probe', project_id: SALT, title: 'Probe', assigned_role_slug: 'probe-role', bid_days: 2, deleted_at: null, set_aside_at: null })
    rateCard.current = { entries: [...w.entries, { id: 'rce-probe', member_id: member.user_id, role_slug: 'probe-role', wage: 500 }], settled: true, error: null }
    const project = (await w.adapter.loadProject(SALT)).project
    const priced = await loadRabbitFigures(w.adapter, { projectId: SALT, project, members: w.members, rateCardEntries: rateCard.current.entries })
    const unpriced = await loadRabbitFigures(w.adapter, { projectId: SALT, project, members: w.members, rateCardEntries: w.entries })
    expect(priced.bid).toBeGreaterThan(unpriced.bid)
    card(w.fx, SALT, { ready: true, allowed: true, failed: false })
    await screen.findByText(`R.A.B.B.I.T. bid total ${formatMoney(priced.bid, 'USD')}`, {}, SLOW)
  })

  it("no figure from a roster that has not answered (empty, as the cloud's is before its first read); drawn once it has, the rows read once", async () => {
    const w = await world()
    const members = roster.current.members
    roster.current = { members: [], loading: false, error: null }
    const view = card(w.fx, SALT, { ready: true, allowed: true, failed: false })
    await screen.findByText('Bid budget', {}, SLOW)
    await waitFor(() => expect(w.adapter.listBudgetLines).toHaveBeenCalledTimes(1), SLOW)
    await act(async () => { await new Promise((r) => setTimeout(r, 20)) })
    expect(document.body.textContent.includes('R.A.B.B.I.T. bid total')).toBe(false)
    roster.current = { members, loading: false, error: null }
    view.rerender(<PipelineDataProvider value={w.fx.pipeline.api}><ProjectCommercialFields projectId={SALT} money={{ ready: true, allowed: true, failed: false }} /></PipelineDataProvider>)
    await screen.findByText(`R.A.B.B.I.T. bid total ${TOPSHEET_BID}`, {}, SLOW)
    expect(w.adapter.listBudgetLines).toHaveBeenCalledTimes(1)
  })

  it("a new rate on the card redraws the figure with no new read, as the Topsheet redraws", async () => {
    const w = await world()
    const member = (await w.adapter.listProjectMembers(SALT))[0]
    w.fx.store.tasks.push({ id: 'task-probe', project_id: SALT, title: 'Probe', assigned_role_slug: 'probe-role', bid_days: 2, deleted_at: null, set_aside_at: null })
    const project = (await w.adapter.loadProject(SALT)).project
    const probe = [...w.entries, { id: 'rce-probe', member_id: member.user_id, role_slug: 'probe-role', wage: 500 }]
    const unpriced = await loadRabbitFigures(w.adapter, { projectId: SALT, project, members: w.members, rateCardEntries: w.entries })
    const priced = await loadRabbitFigures(w.adapter, { projectId: SALT, project, members: w.members, rateCardEntries: probe })
    expect(priced.bid).toBeGreaterThan(unpriced.bid)
    const reads = w.adapter.listBudgetLines.mock.calls.length
    const view = card(w.fx, SALT, { ready: true, allowed: true, failed: false })
    await screen.findByText(`R.A.B.B.I.T. bid total ${formatMoney(unpriced.bid, 'USD')}`, {}, SLOW)
    rateCard.current = { entries: probe, settled: true, error: null }
    view.rerender(<PipelineDataProvider value={w.fx.pipeline.api}><ProjectCommercialFields projectId={SALT} money={{ ready: true, allowed: true, failed: false }} /></PipelineDataProvider>)
    await screen.findByText(`R.A.B.B.I.T. bid total ${formatMoney(priced.bid, 'USD')}`, {}, SLOW)
    expect(w.adapter.listBudgetLines.mock.calls.length - reads).toBe(1)
  })

  it("on R.A.B.B.I.T.'s own server, not the cloud adapter, nothing is read", async () => {
    const w = await world()
    rabbit.current = { ...rabbit.current, adapterMode: 'local' }
    card(w.fx, SALT, { ready: true, allowed: true, failed: false })
    await screen.findByText('Bid budget', {}, SLOW)
    await act(async () => { await new Promise((r) => setTimeout(r, 20)) })
    expect(w.adapter.listBudgetLines).not.toHaveBeenCalled()
    expect(document.body.textContent.includes('R.A.B.B.I.T. bid total')).toBe(false)
  })

  it("a rate card warning (a card this person may not make) does not stop the figure", async () => {
    const w = await world()
    rateCard.current = { ...rateCard.current, error: 'Only an admin of the company can make the Internal rate card.' }
    card(w.fx, SALT, { ready: true, allowed: true, failed: false })
    await screen.findByText(`R.A.B.B.I.T. bid total ${TOPSHEET_BID}`, {}, SLOW)
  })
})
