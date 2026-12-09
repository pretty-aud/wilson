/** @vitest-environment jsdom */
// =============================================================================
// A client's panel (review round 1): its projects are shown even when their
// bid budgets cannot be read; "New project for Acme" makes one project per
// Create, and a link that fails is said in the panel, which stays open.
// =============================================================================

import { describe, it, expect, afterEach, vi } from 'vitest'
import { render, cleanup, screen, waitFor, fireEvent } from '@testing-library/react'

const perms = vi.hoisted(() => ({ current: null }))
const rabbit = vi.hoisted(() => ({ current: null }))
vi.mock('../../cloud/auth/supabaseClient', () => ({ supabase: {}, hydrateSupabase: async () => {} }))
vi.mock('../../permissions/usePermissions', () => ({ usePermissions: () => perms.current }))
vi.mock('../../tools/rabbit_v0.1.0/state/RabbitProvider', () => ({ useRabbit: () => rabbit.current }))
vi.mock('../../components/TeamMembers/useWorkspaceMembers', () => ({ useWorkspaceMembers: () => ({ members: [] }), isOwnAvatarUrl: () => false }))

const { createFakePipelineData } = await import('../data/fakePipelineData')
const { PipelineDataProvider } = await import('../data/PipelineDataContext')
const { ClientPanel } = await import('./ClientPanel')
const { PipelinePanelsContext } = await import('../PipelinePanels')

afterEach(cleanup)

const ADMIN = { ready: true, role: 'admin', userId: 'u-dana', workspaceId: 'ws-1', can: () => true }
const world = () => createFakePipelineData({
  dealAccess: ['p1'],
  clients: [{ id: 'c-acme', name: 'Acme', industry: 'Media' }],
  projects: [{ id: 'p1', title: 'Spring launch', client_id: 'c-acme', sales_stage: 'active', budget_currency: 'USD' }],
  deals: [{ id: 'd1', project_id: 'p1', bid_budget: 80000, actual_budget: null, award_chance: null }],
})
function panel(fake, openProject = vi.fn()) {
  render(
    <PipelineDataProvider value={fake}>
      <PipelinePanelsContext.Provider value={{ openClient: vi.fn(), openProject, closePanel: vi.fn() }}>
        <ClientPanel clientId="c-acme" onClose={() => {}} />
      </PipelinePanelsContext.Provider>
    </PipelineDataProvider>,
  )
  return openProject
}

describe('the projects, whatever happens to their bid budgets', () => {
  it('a deals read that fails keeps the projects and says only that the bid budgets could not be read', async () => {
    perms.current = ADMIN
    const fake = world()
    fake.refuseNext('listDealsFor', { code: '08006', message: 'connection failure' })
    panel(fake)
    await screen.findByRole('button', { name: 'Spring launch' })
    expect(screen.getByText(/^The bid budgets could not be read:/)).toBeTruthy()
    expect(screen.queryByText(/The projects could not be read/)).toBeNull()
  })

  it('a server without the deal tables: the projects, and no words about bid budgets', async () => {
    perms.current = ADMIN
    const fake = world()
    fake.refuseNext('listDealsFor', { code: '42P01', message: 'relation "public.project_deals" does not exist' })
    panel(fake)
    await screen.findByRole('button', { name: 'Spring launch' })
    expect(screen.queryByText(/could not be read/)).toBeNull()
  })
})

describe('New project for Acme', () => {
  const startNaming = async () => {
    fireEvent.click(await screen.findByRole('button', { name: 'New project for Acme' }))
    const name = await screen.findByRole('textbox', { name: 'New project for Acme' })
    fireEvent.change(name, { target: { value: 'Autumn launch' } })
    return name
  }

  it('a link that fails is said in the client\'s panel, which stays open; the project\'s panel does not open', async () => {
    perms.current = ADMIN
    const fake = world()
    rabbit.current = { adapterMode: 'supabase', createProject: vi.fn(async ({ title }) => ({ id: 'p-new', title })) }
    const openProject = panel(fake)
    fake.refuseNext('setProjectClient', 'refused')
    fireEvent.keyDown(await startNaming(), { key: 'Enter' })
    await screen.findByText(/^Made the project Autumn launch, but it was not linked to Acme:/)
    expect(openProject).not.toHaveBeenCalled()
    expect(screen.getByRole('complementary', { name: 'Client Acme' })).toBeTruthy()
  })

  it('a second Enter while the first is on its way makes no second project', async () => {
    perms.current = ADMIN
    const fake = world()
    let finish
    const createProject = vi.fn(() => new Promise(r => { finish = r }))
    rabbit.current = { adapterMode: 'supabase', createProject }
    const openProject = panel(fake)
    const name = await startNaming()
    fireEvent.keyDown(name, { key: 'Enter' })
    fireEvent.keyDown(name, { key: 'Enter' })
    // The project made, as R.A.B.B.I.T.'s createProject makes it.
    fake.world.projects.push({ id: 'p-new', title: 'Autumn launch', client_id: null })
    fake.world.dealAccess.add('p-new')
    finish({ id: 'p-new', title: 'Autumn launch' })
    await waitFor(() => expect(openProject).toHaveBeenCalledWith('p-new'))
    expect(createProject).toHaveBeenCalledTimes(1)
  })
})

describe('a panel closed while its projects\' money checks are on their way (review round 2)', () => {
  it('asks for no deal once it has gone', async () => {
    perms.current = { ready: true, role: 'user', userId: 'u-sam', workspaceId: 'ws-1', can: () => false }
    const fake = world()
    // The project's own manager: a non-admin sees only the projects they manage.
    fake.world.managerSeats.push('p1')
    const held = fake.hold('canAccessProjectDeal')
    panel(fake)
    await screen.findByRole('button', { name: 'Spring launch' })
    await waitFor(() => expect(fake.methodsCalled()).toContain('canAccessProjectDeal'))
    cleanup()
    held.release()
    await new Promise(r => setTimeout(r, 50))
    expect(fake.methodsCalled()).not.toContain('listDealsFor')
  })
})

describe('the client\'s projects, for a person who is not an admin (her answer)', () => {
  const MANAGER = { ready: true, role: 'manager', userId: 'u-lee', workspaceId: 'ws-1', can: () => false }
  const twoProjects = (managerSeats = ['p1']) => createFakePipelineData({
    dealAccess: managerSeats, managerSeats,
    clients: [{ id: 'c-acme', name: 'Acme', industry: 'Media' }],
    projects: [
      { id: 'p1', title: 'Spring launch', client_id: 'c-acme', sales_stage: 'active', budget_currency: 'USD' },
      { id: 'p2', title: 'Storefront film', client_id: 'c-acme', sales_stage: 'bidding', budget_currency: 'USD' },
    ],
    deals: [{ id: 'd1', project_id: 'p1', bid_budget: 80000, actual_budget: null, award_chance: null }],
  })

  it('a manager with a plain seat on a second project of the same client sees only the one they manage', async () => {
    perms.current = MANAGER
    panel(twoProjects())
    await screen.findByRole('button', { name: 'Spring launch' })
    expect(screen.queryByRole('button', { name: 'Storefront film' })).toBeNull()
  })

  it('managing none of them: no project listed, said in plain words', async () => {
    perms.current = MANAGER
    panel(twoProjects([]))
    await screen.findByText('No projects that you manage')
    expect(screen.queryByRole('button', { name: 'Spring launch' })).toBeNull()
  })

  it('an admin sees every one', async () => {
    perms.current = ADMIN
    panel(twoProjects())
    await screen.findByRole('button', { name: 'Storefront film' })
    expect(screen.getByRole('button', { name: 'Spring launch' })).toBeTruthy()
  })
})

describe("the client's projects: the seats asked are the person's own (review round 2)", () => {
  const MANAGER2 = { ready: true, role: 'manager', userId: 'u-lee', workspaceId: 'ws-1', can: () => false }
  const two = () => createFakePipelineData({
    dealAccess: ['p1'], managerSeats: ['p1'],
    clients: [{ id: 'c-acme', name: 'Acme', industry: 'Media' }],
    projects: [
      { id: 'p1', title: 'Spring launch', client_id: 'c-acme', sales_stage: 'active', budget_currency: 'USD' },
      { id: 'p2', title: 'Storefront film', client_id: 'c-acme', sales_stage: 'bidding', budget_currency: 'USD' },
    ],
  })

  it("asks for this person's seats in this company", async () => {
    perms.current = MANAGER2
    const fake = two()
    panel(fake)
    await screen.findByRole('button', { name: 'Spring launch' })
    const asked = fake.calls.filter((c) => c.method === 'listMyManagerSeats')
    expect(asked.length).toBeGreaterThan(0)
    expect(asked.every((c) => c.args[0] === 'u-lee' && c.args[1] === 'ws-1')).toBe(true)
  })

  it("a seats answer that is not a list lists no project, never every one", async () => {
    perms.current = MANAGER2
    const fake = two()
    fake.listMyManagerSeats = async () => null
    panel(fake)
    await screen.findByText('No projects that you manage')
    expect(screen.queryByRole('button', { name: 'Spring launch' })).toBeNull()
  })
})
