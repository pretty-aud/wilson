/** @vitest-environment jsdom */
// =============================================================================
// The new-project form on the cloud: the typed total is the new project's Bid
// budget, written to its deal (money, never the project row). When the deal
// does not take it, the project is still made and the form closes, so the
// person is told in the app's toast, in words, where to type it again. A
// typed amount never vanishes silently.
// =============================================================================

import { describe, it, expect, afterEach, vi } from 'vitest'
import { render, cleanup, screen, fireEvent, act } from '@testing-library/react'

vi.mock('../../../cloud/auth/supabaseClient', () => ({ supabase: {}, hydrateSupabase: async () => {} }))
vi.mock('../state/RabbitProvider', () => ({ useRabbit: () => null }))
vi.mock('../../../components/TeamMembers/useTeamMembers', () => ({ useTeamMembers: () => ({ members: [] }) }))
vi.mock('../../../permissions/usePermissions', () => ({ usePermissions: () => ({ ready: true, role: 'manager' }) }))

const { NewProjectForm, BID_BUDGET_NOT_SAVED } = await import('./IntakeWizardView')
const { ToastProvider } = await import('../../../ui/Toast')
const { PipelineDataProvider } = await import('../../../pipeline/data/PipelineDataContext')
const { createFakePipelineData } = await import('../../../pipeline/data/fakePipelineData')

afterEach(cleanup)

async function create({ fake, cloud = true, total = '80000' }) {
  const createProject = vi.fn(async (payload) => ({ id: 'p-zenith', ...payload }))
  const onCreated = vi.fn()
  const { container } = render(
    <ToastProvider>
      <PipelineDataProvider value={fake}>
        <NewProjectForm createProject={createProject} cloud={cloud} onCreated={onCreated} onCancel={vi.fn()} />
      </PipelineDataProvider>
    </ToastProvider>,
  )
  fireEvent.change(container.querySelector('input[type="text"]'), { target: { value: 'Zenith' } })
  fireEvent.change(container.querySelectorAll('input[type="number"]')[0], { target: { value: total } })
  fireEvent.click(screen.getByRole('button', { name: 'Review and create' }))
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Confirm and create' })) })
  return { createProject, onCreated }
}

describe('the typed total goes to the new project\'s deal on the cloud', () => {
  it('as its bid budget, and never into the project row', async () => {
    const fake = createFakePipelineData({ dealAccess: ['p-zenith'] })
    const { createProject, onCreated } = await create({ fake })
    expect(createProject.mock.calls[0][0]).not.toHaveProperty('budget_total')
    expect(fake.calls.find(c => c.method === 'saveDeal').args).toEqual(['p-zenith', { bid_budget: 80000 }])
    expect(onCreated).toHaveBeenCalledWith('p-zenith')
    expect(screen.queryByText(BID_BUDGET_NOT_SAVED('Zenith'))).toBeNull()
  })

  it('a deal that does not take it: the project is made, and the person is told in words', async () => {
    const fake = createFakePipelineData({ dealAccess: ['p-zenith'] })
    fake.refuseNext('saveDeal', { code: '42501', message: 'new row violates row-level security policy for table "project_deals"' })
    const { onCreated } = await create({ fake })
    expect(onCreated).toHaveBeenCalledWith('p-zenith')
    expect(BID_BUDGET_NOT_SAVED('Zenith')).toBe('Zenith was made, but its bid budget was not saved. Type it in the project\'s Pipeline card.')
    await screen.findByText(BID_BUDGET_NOT_SAVED('Zenith'))
    expect(screen.getByText('You may not make this change.')).toBeTruthy()
  })

  it('on the computer\'s own store the total stays the project\'s, as before', async () => {
    const fake = createFakePipelineData()
    const { createProject } = await create({ fake, cloud: false })
    expect(createProject.mock.calls[0][0]).toMatchObject({ budget_total: 80000 })
    expect(fake.methodsCalled()).not.toContain('saveDeal')
  })
})
