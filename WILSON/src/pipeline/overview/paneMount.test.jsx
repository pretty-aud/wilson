/** @vitest-environment jsdom */
// =============================================================================
// paneMount.test.jsx: the Pipeline pane draws the Overview, as its first view,
// and the Pipeline opens on it. A component that is built and tested but never
// mounted is the defect this house has shipped most often; this pins the call.
// =============================================================================

import { describe, it, expect, afterEach, vi } from 'vitest'
import { render, cleanup, screen, fireEvent, waitFor } from '@testing-library/react'

const perms = vi.hoisted(() => ({ current: { ready: true, role: 'admin', userId: 'u-dana', workspaceId: 'ws-1', can: () => true } }))
vi.mock('../../cloud/auth/supabaseClient', () => ({ supabase: {}, hydrateSupabase: async () => {} }))
vi.mock('../../permissions/usePermissions', () => ({ usePermissions: () => perms.current }))
vi.mock('../../tools/rabbit_v0.1.0/state/RabbitProvider', () => ({ useRabbit: () => ({ subscribeWorkspaceEvents: () => () => {} }) }))
vi.mock('../../components/TeamMembers/useWorkspaceMembers', () => ({ useWorkspaceMembers: () => ({ members: [] }), isOwnAvatarUrl: () => false }))
vi.mock('../../components/TeamMembers/useTeamMembers', () => ({ useTeamMembers: () => ({ members: [] }) }))
vi.mock('../../components/RateCard/useRateCard', () => ({ useRateCard: () => ({ entries: [], rateCards: [] }) }))
vi.mock('../viewerClock', () => ({ useViewerClock: () => ({ now: new Date('2026-12-09T15:00:00Z'), timeZone: 'America/New_York', minute: 0 }) }))
vi.mock('../notes/RecentActivity', () => ({ RecentActivity: () => null }))
vi.mock('./overviewReads', async (real) => ({
  ...(await real()),
  overviewReads: {
    managesAnyProject: async () => true, myOpenReminders: async () => [], quietDays: async () => 14, latestBrief: async () => null,
    lastActivity: async () => [], nextStepsFor: async () => [], setReminderDone: async () => ({}), saveQuietDays: async (ws, d) => d,
  },
}))

const { createFakePipelineData } = await import('../data/fakePipelineData')
const { PipelineDataProvider } = await import('../data/PipelineDataContext')
const { default: PipelinePane } = await import('../PipelinePane')

afterEach(cleanup)

function world() {
  return createFakePipelineData({
    dealAccess: ['tour'],
    projects: [{ id: 'tour', title: 'Billboard tour', status: 'active', sales_stage: 'active', client_id: null, client_name: 'Billboard', budget_currency: 'USD', start_date: '2026-03-02', end_date: '2027-01-29', project_type: null, created_at: '2026-01-05T12:00:00Z' }],
    deals: [{ id: 'd1', project_id: 'tour', bid_budget: 120000, actual_budget: null, award_chance: null }],
    payments: [],
  })
}

describe('the Pipeline pane', () => {
  it('has Overview as its first view, opens on it, and draws the Overview there', async () => {
    render(<PipelineDataProvider value={world()}><PipelinePane shown /></PipelineDataProvider>)
    const tabs = screen.getAllByRole('tab').map((t) => t.textContent)
    expect(tabs.slice(0, 2)).toEqual(['Overview', 'Clients'])
    expect(screen.getByRole('tab', { name: 'Overview' }).getAttribute('aria-selected')).toBe('true')
    expect(await screen.findByText('Active projects', { selector: '.ui-stat-label' })).toBeTruthy()
    expect(screen.getByText('$120,000', { selector: '.ui-stat-value' })).toBeTruthy()
  })

  it('leaves the Overview when Clients is chosen, and draws it again when Overview is', async () => {
    render(<PipelineDataProvider value={world()}><PipelinePane shown /></PipelineDataProvider>)
    await screen.findByText('Active projects', { selector: '.ui-stat-label' })
    fireEvent.click(screen.getByRole('tab', { name: 'Clients' }))
    await waitFor(() => expect(screen.queryByText('Active projects', { selector: '.ui-stat-label' })).toBeNull())
    fireEvent.click(screen.getByRole('tab', { name: 'Overview' }))
    expect(await screen.findByText('Active projects', { selector: '.ui-stat-label' })).toBeTruthy()
  })
})
