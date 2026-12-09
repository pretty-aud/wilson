/** @vitest-environment jsdom */
// =============================================================================
// The read-only stages: read again only when a project's id, stage or
// client changes (never at a keystroke in a title), and a read that fails
// keeps the last good answer.
// =============================================================================

import { describe, it, expect, vi } from 'vitest'
import { renderHook, waitFor, act } from '@testing-library/react'

vi.mock('../../cloud/auth/supabaseClient', () => ({ supabase: {}, hydrateSupabase: async () => {} }))
const { createFakePipelineData } = await import('../data/fakePipelineData')
const { PipelineDataProvider } = await import('../data/PipelineDataContext')
const { useProjectStages } = await import('./useProjectStages')

const settle = () => act(async () => { await new Promise((r) => setTimeout(r, 400)) })

describe('the read-only stages', () => {
  it('a title edited reads nothing again; a stage changed does; a failed read keeps the badges', async () => {
    const fake = createFakePipelineData({ projects: [{ id: 'p1', title: 'Spring launch', client_id: 'c1', client_name: 'Acme', sales_stage: 'bidding' }] })
    const wrapper = ({ children }) => <PipelineDataProvider value={fake}>{children}</PipelineDataProvider>
    const index = (over = {}) => ({ p1: { id: 'p1', title: 'Spring launch', client_id: 'c1', client_name: 'Acme', sales_stage: 'bidding', ...over } })
    const { result, rerender } = renderHook(({ idx }) => useProjectStages(true, idx), { wrapper, initialProps: { idx: index() } })
    await waitFor(() => expect(result.current.p1?.sales_stage).toBe('bidding'))
    const reads = () => fake.calls.filter((c) => c.method === 'listProjectStages').length
    expect(reads()).toBe(1)
    rerender({ idx: index({ title: 'Spring launch 2' }) })
    await settle()
    expect(reads()).toBe(1)
    fake.world.projects[0].sales_stage = 'active'
    rerender({ idx: index({ sales_stage: 'active' }) })
    await waitFor(() => expect(result.current.p1?.sales_stage).toBe('active'))
    expect(reads()).toBe(2)
    fake.refuseNext('listProjectStages', { code: '08006', message: 'connection failure' })
    rerender({ idx: index({ sales_stage: 'delivered' }) })
    await settle()
    expect(reads()).toBe(3)
    expect(result.current.p1?.sales_stage).toBe('active')
  })
})
