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
vi.mock('../../cloud/auth/supabaseClient', () => ({ supabase: {}, hydrateSupabase: async () => {} }))
vi.mock('../../permissions/usePermissions', () => ({ usePermissions: () => perms.current }))
vi.mock('../../tools/rabbit_v0.1.0/state/RabbitProvider', () => ({ useRabbit: () => rabbit.current }))

const { buildDevFixtures } = await import('../../dev/fixtures/install')
const { PROJECT } = await import('../../dev/fixtures/data/project')
const { WORKSPACE_ID } = await import('../../dev/fixtures/data/workspace')
const { PIPELINE_IDS } = await import('../../dev/fixtures/pipelineFixtures')
const { loadRabbitFigures } = await import('./rabbitFigures')
const { ProjectCommercialFields } = await import('./ProjectCommercialFields')
const { PipelineDataProvider } = await import('../data/PipelineDataContext')
const { formatMoney } = await import('../../tools/rabbit_v0.1.0/components/CurrencyDisplay')

afterEach(cleanup)

// The Budget tab's Topsheet for Salt Hours on the fixtures, Bid and Actual
// (src/tools/rabbit_v0.1.0/views/topsheetFixtures.test.jsx pins its row).
const TOPSHEET_BID = '$40,439'
const TOPSHEET_ACTUAL = '$37,974'
const SALT = PROJECT.id
const READS = ['listBudgetLines', 'listBudgetActuals', 'listExpenses', 'listTasks', 'listProjectMembers', 'listTeamMembers', 'listRateCards', 'listRateCardEntries']
const SLOW = { timeout: 3000 }

/** The fixtures, with every read the loader makes counted. */
function world(variant = null) {
  const fx = buildDevFixtures({ variant })
  const inner = fx.rabbitAdapter()
  const adapter = Object.fromEntries(Object.entries(inner).map(([k, v]) => [k, typeof v === 'function' ? vi.fn((...a) => v(...a)) : v]))
  perms.current = { ...fx.permissions, ready: true, can: () => true }
  rabbit.current = { getAdapter: () => adapter, adapterMode: 'supabase' }
  return { fx, adapter, api: fx.pipeline.api }
}
const readsMade = (adapter) => READS.reduce((n, r) => n + adapter[r].mock.calls.length, 0)
const card = (fx, projectId, money) => render(
  <PipelineDataProvider value={fx.pipeline.api}><ProjectCommercialFields projectId={projectId} money={money} /></PipelineDataProvider>,
)

describe('the two figures are the Budget tab\'s', () => {
  it('Salt Hours on the fixtures: the loader\'s bid total and actual cost are the Topsheet\'s Bid and Actual', async () => {
    const { adapter, fx } = world()
    const project = (await adapter.loadProject(SALT)).project
    const figures = await loadRabbitFigures(adapter, { projectId: SALT, workspaceId: WORKSPACE_ID, project })
    expect(formatMoney(figures.bid, 'USD')).toBe(TOPSHEET_BID)
    expect(formatMoney(figures.actual, 'USD')).toBe(TOPSHEET_ACTUAL)
    // From the data module's own row, as the deal card reads it: the same.
    const sales = await fx.pipeline.api.getProjectSales(SALT)
    expect(await loadRabbitFigures(adapter, { projectId: SALT, workspaceId: WORKSPACE_ID, project: sales })).toEqual(figures)
  })

  it('a project with no budget lines has no figure, never a zero', async () => {
    const { adapter, api } = world()
    const sales = await api.getProjectSales(PIPELINE_IDS.projects.acmeLaunch)
    expect(await loadRabbitFigures(adapter, { projectId: PIPELINE_IDS.projects.acmeLaunch, workspaceId: WORKSPACE_ID, project: sales })).toBeNull()
  })
})

describe('in the deal card', () => {
  it('drawn beside the typed numbers for the money audience, read once per opening', async () => {
    const { fx, adapter } = world()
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
    const { fx, adapter } = world('member')
    card(fx, SALT, { ready: true, allowed: false, failed: false })
    await screen.findByText('Active', {}, SLOW)
    await act(async () => { await new Promise((r) => setTimeout(r, 20)) })
    expect(readsMade(adapter)).toBe(0)
    expect(screen.queryByText(/R\.A\.B\.B\.I\.T\./)).toBeNull()
  })

  it('a read that fails: no figure, and nothing said (the typed numbers are the truth)', async () => {
    const { fx, adapter } = world()
    adapter.listBudgetActuals.mockImplementation(async () => { throw new Error('connection failure') })
    card(fx, SALT, { ready: true, allowed: true, failed: false })
    await screen.findByText('Bid budget', {}, SLOW)
    await act(async () => { await new Promise((r) => setTimeout(r, 20)) })
    expect(adapter.listBudgetActuals).toHaveBeenCalled()
    expect(screen.queryByText(/R\.A\.B\.B\.I\.T\./)).toBeNull()
    expect(screen.queryByRole('alert')).toBeNull()
  })

  it('"Use this" copies a figure into its typed number and saves it as an edit', async () => {
    const { fx } = world()
    card(fx, SALT, { ready: true, allowed: true, failed: false })
    const line = await screen.findByText(`R.A.B.B.I.T. actual cost ${TOPSHEET_ACTUAL}`, {}, SLOW)
    fireEvent.click(line.querySelector('button'))
    await waitFor(async () => expect(formatMoney((await fx.pipeline.api.getDeal(SALT)).actual_budget, 'USD')).toBe(TOPSHEET_ACTUAL), SLOW)
  })
})
