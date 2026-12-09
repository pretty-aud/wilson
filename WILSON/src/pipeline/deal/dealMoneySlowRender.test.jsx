/** @vitest-environment jsdom */
// =============================================================================
// The deal card on a slow machine: a figure typed right after the fields
// appear, while their first effects are still pending, is still saved when
// it is typed as a person types (into the field they are in). The cause of a
// CI failure (run 48312786642): the tests' helper typed without focusing, so
// a field's pending first effect put the saved figure back over the typed
// one and leaving it sent no save. The render is made slow on purpose (over
// the scheduler's 5 ms slice); the controller's probe found the case.
// =============================================================================

import { describe, it, expect, afterEach, vi } from 'vitest'
import { render, cleanup, screen, fireEvent } from '@testing-library/react'

const perms = vi.hoisted(() => ({ current: null }))
vi.mock('../../cloud/auth/supabaseClient', () => ({ supabase: {}, hydrateSupabase: async () => {} }))
vi.mock('../../permissions/usePermissions', () => ({ usePermissions: () => perms.current }))
vi.mock('../viewerClock', async (original) => {
  const real = await original()
  const burn = (ms) => { const t = performance.now(); while (performance.now() - t < ms) { /* a slow machine */ } }
  return { ...real, useViewerClock: (...a) => { burn(9); return real.useViewerClock(...a) } }
})

const { createFakePipelineData } = await import('../data/fakePipelineData')
const { PipelineDataProvider } = await import('../data/PipelineDataContext')
const { DealMoney } = await import('./DealMoney')

afterEach(() => { cleanup(); globalThis.IS_REACT_ACT_ENVIRONMENT = true })

const ADMIN = { ready: true, role: 'admin', userId: 'u-dana', workspaceId: 'ws-1', can: () => true }
const PROJECT = { id: 'p-acme', title: 'Billboard launch', status: 'active', client_id: null, client_name: null, sales_stage: 'bidding', budget_currency: 'USD' }
const field = (name) => screen.getByRole('spinbutton', { name: new RegExp(name) })
// As a person types, and as dealMoney.test.jsx's helper does: into the field they are in.
const type = (input, value) => { fireEvent.focus(input); fireEvent.change(input, { target: { value } }); fireEvent.blur(input) }

describe('a slow first draw', () => {
  it('two figures typed right after the fields appear are both sent', async () => {
    perms.current = ADMIN
    const fake = createFakePipelineData({
      dealAccess: ['p-acme'], projects: [{ ...PROJECT }],
      deals: [{ id: 'd1', project_id: 'p-acme', bid_budget: 80000, actual_budget: 70000, award_chance: 60 }],
    })
    globalThis.IS_REACT_ACT_ENVIRONMENT = false
    // Typed in the microtask right after the commit that shows the fields.
    const typed = new Promise((resolve) => {
      const mo = new MutationObserver(() => {
        const bid = screen.queryByRole('spinbutton', { name: /Bid budget/ })
        if (!bid || bid.value !== '80000') return
        mo.disconnect()
        fake.hold('saveDeal')
        type(field('Bid budget'), '90000')
        type(field('Actual budget'), '75000')
        resolve()
      })
      mo.observe(document.body, { childList: true, subtree: true, attributes: true })
    })
    render(<PipelineDataProvider value={fake}><DealMoney projectId="p-acme" stage="bidding" /></PipelineDataProvider>)
    await typed
    expect(fake.calls.filter((c) => c.method === 'saveDeal').map((c) => c.args[1])).toEqual([{ bid_budget: 90000 }, { actual_budget: 75000 }])
  })
})
