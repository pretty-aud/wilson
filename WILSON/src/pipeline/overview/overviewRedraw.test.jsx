/** @vitest-environment jsdom */
// =============================================================================
// overviewRedraw.test.jsx: the Overview is not drawn again when R.A.B.B.I.T.'s
// provider changes. That value is new at every change to the open project,
// and the Pipeline pane stays mounted once it has been opened, so a reader of
// it would be drawn again at every edit anywhere in the app, shown or hidden.
// Only ProjectRowChanges, which draws nothing, reads it.
// =============================================================================

import { describe, it, expect, afterEach, vi } from 'vitest'
import { render, cleanup, screen, act } from '@testing-library/react'
import { useState } from 'react'

const counts = vi.hoisted(() => ({ pie: 0, setRabbit: null, listeners: 0 }))
vi.mock('../../cloud/auth/supabaseClient', () => ({ supabase: {}, hydrateSupabase: async () => {} }))
vi.mock('../../permissions/usePermissions', () => ({
  usePermissions: () => ({ ready: true, role: 'admin', userId: 'u-dana', workspaceId: 'ws-1', can: () => true }),
}))
vi.mock('../../tools/rabbit_v0.1.0/state/RabbitProvider', async () => {
  const { createContext, useContext } = await import('react')
  const RabbitContext = createContext(null)
  return { RabbitContext, useRabbit: () => useContext(RabbitContext) }
})
const CLOCK = vi.hoisted(() => ({ now: new Date('2026-12-09T15:00:00Z'), timeZone: 'America/New_York', minute: 0 }))
vi.mock('../viewerClock', () => ({ useViewerClock: () => CLOCK }))
vi.mock('../notes/RecentActivity', () => ({ RecentActivity: () => null }))
// The pie is drawn each time the Overview is: it counts the Overview's draws.
vi.mock('./PipelinePie', () => ({ default: () => { counts.pie += 1; return null } }))

const { RabbitContext } = await import('../../tools/rabbit_v0.1.0/state/RabbitProvider')
const { createFakePipelineData } = await import('../data/fakePipelineData')
const { PipelineDataProvider } = await import('../data/PipelineDataContext')
const { default: PipelineOverview } = await import('./PipelineOverview')

afterEach(cleanup)

const reads = {
  managesAnyProject: async () => true, myOpenReminders: async () => [], quietDays: async () => 14, latestBrief: async () => null,
  lastActivity: async () => [], nextStepsFor: async () => [], setReminderDone: async () => ({}), saveQuietDays: async (ws, d) => d,
}

function rabbitValue() {
  return { subscribeWorkspaceEvents: () => { counts.listeners += 1; return () => { counts.listeners -= 1 } } }
}

/** Holds R.A.B.B.I.T.'s value in its own state, so changing it draws only its readers (its children element stays the same). */
function RabbitHost({ children }) {
  const [value, setValue] = useState(rabbitValue)
  counts.setRabbit = setValue
  return <RabbitContext.Provider value={value}>{children}</RabbitContext.Provider>
}

describe("the Overview and R.A.B.B.I.T.'s provider", () => {
  it('is not drawn again when the provider changes, and still follows project-row changes', async () => {
    const fake = createFakePipelineData({
      dealAccess: ['tour'],
      projects: [{ id: 'tour', title: 'Billboard tour', status: 'active', sales_stage: 'active', client_id: null, client_name: null, budget_currency: 'USD', start_date: '2026-03-02', end_date: null, project_type: null, created_at: '2026-01-05T12:00:00Z' }],
      deals: [{ id: 'd1', project_id: 'tour', bid_budget: 1000, actual_budget: null, award_chance: null }],
    })
    render(
      <RabbitHost>
        <PipelineDataProvider value={fake}>
          <PipelineOverview shown reads={reads} />
        </PipelineDataProvider>
      </RabbitHost>,
    )
    await screen.findByText('Active projects', { selector: '.ui-stat-label' })
    await act(async () => { for (let i = 0; i < 10; i += 1) await Promise.resolve() })
    const drawn = counts.pie
    expect(drawn).toBeGreaterThan(0)
    expect(counts.listeners).toBe(1)
    for (let i = 0; i < 5; i += 1) act(() => counts.setRabbit(rabbitValue()))
    expect(counts.pie).toBe(drawn)
    // A new provider value re-subscribes the child alone; one listener at a time.
    expect(counts.listeners).toBe(1)
  })
})
