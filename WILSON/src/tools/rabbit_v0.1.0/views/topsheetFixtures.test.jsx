/** @vitest-environment jsdom */
// =============================================================================
// The Budget tab's Topsheet on the dev fixtures (Salt Hours), drawn by the
// Summary tab through the real lines and expenses hooks over the fixtures'
// adapter, as the Budget tab draws it: its grand total row, pinned. The
// Topsheet's arithmetic moved into budgetMath.js (the assistant's track,
// wave 3); these figures were read from the Budget tab before the move and
// after it, and are the same. The deal card's "R.A.B.B.I.T." figures equal
// them (src/pipeline/deal/rabbitFigures.test.js).
// =============================================================================

import { describe, it, expect, vi, afterEach } from 'vitest'
import { render, renderHook, waitFor, cleanup } from '@testing-library/react'

const rabbit = vi.hoisted(() => ({ current: null }))
vi.mock('../state/RabbitProvider', () => ({ useRabbit: () => rabbit.current }))
vi.mock('../../../cloud/auth/supabaseClient', () => ({ supabase: {}, hydrateSupabase: async () => {} }))
vi.mock('../../../permissions/usePermissions', () => ({ usePermissions: () => ({ role: 'admin', ready: true }) }))

const { buildDevFixtures } = await import('../../../dev/fixtures/install')
const { PROJECT } = await import('../../../dev/fixtures/data/project')
const { WORKSPACE_ID } = await import('../../../dev/fixtures/data/workspace')
const { SummaryTab } = await import('./BudgetView')
const { useBudgetLines } = await import('../../../components/Budget/useBudgetLines')
const { useExpenses } = await import('../../../components/Expenses/useExpenses')

afterEach(() => { cleanup() })

/** The Budget tab's Topsheet for Salt Hours on the fixtures: its grand total row. */
export async function saltHoursTopsheet() {
  const fx = buildDevFixtures()
  const adapter = fx.rabbitAdapter()
  const bundle = await adapter.loadProject(PROJECT.id)
  rabbit.current = { project: bundle.project, getAdapter: () => adapter, adapterMode: 'supabase', adapterStatus: { online: true } }
  const hooks = renderHook(() => ({ budget: useBudgetLines(), expenses: useExpenses() }))
  await waitFor(() => expect(hooks.result.current.budget.lines.length).toBeGreaterThan(0))
  await waitFor(() => expect(hooks.result.current.expenses.loading).toBe(false))
  // The Budget tab's team and rate card: the members on the project, the default card.
  const members = await adapter.listTeamMembers(WORKSPACE_ID)
  const onTeam = new Set(bundle.teamAssignments.map((a) => a.member_id))
  const teamMembers = members.filter((m) => onTeam.has(m.id))
  const cards = await adapter.listRateCards(WORKSPACE_ID)
  const card = cards.find((c) => c.is_default) || cards.find((c) => c.type === 'general') || cards[0]
  const entries = await adapter.listRateCardEntries(card.id)
  const ctx = {
    project: bundle.project, budgetVersions: [], shotLists: [], tasks: bundle.tasks, phases: [], milestones: [],
    updateProject: vi.fn(), setActiveProject: vi.fn(), selectBudgetVersion: vi.fn(async () => {}),
    saveBudgetVersion: vi.fn(async () => {}), createBudgetVersion: vi.fn(async () => {}), resetToBidding: vi.fn(async () => {}),
    runWithUndoToast: vi.fn(async (run) => run()),
  }
  const { container } = render(
    <SummaryTab ctx={ctx} project={bundle.project} variance={{ bid: 0, logged: 0, variance: 0 }}
      budget={{ total: 0, byRole: {}, currency: bundle.project.budget_currency || 'USD' }} tasks={bundle.tasks} roleRates={{}}
      missingRolesCount={0} rateCardName="General" budgetHook={hooks.result.current.budget}
      rateCard={{ entries }} teamMembers={teamMembers} expensesHook={hooks.result.current.expenses} />,
  )
  const foot = [...container.querySelectorAll('table.rb-budget-top tfoot td')].map((td) => td.textContent)
  hooks.unmount()
  return { foot, adapter, project: bundle.project }
}

describe('the Budget tab\'s Topsheet on the fixtures (Salt Hours)', () => {
  it('its grand total row, the same before and after its arithmetic moved into budgetMath', async () => {
    const { foot } = await saltHoursTopsheet()
    expect(foot).toEqual(TOPSHEET_SALT_HOURS)
  })
})

// Read from the Budget tab on the fixtures with the code before the move
// (commit f8fc0a16) and after it: Category, Subtotal, Agency, Bid, Actual,
// Variance.
export const TOPSHEET_SALT_HOURS = ['Grand total', '$33,560', '$6,879', '$40,439', '$37,974', '-$2,465']
