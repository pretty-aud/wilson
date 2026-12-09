/** @vitest-environment jsdom */
// =============================================================================
// Pipeline > Clients over a fake data module:
//   * a refused edit puts the old value back and says why;
//   * a client's name another client already has is refused in the database's
//     words (here, and in a project's Client pill);
//   * the views: All works with no store; a saved view comes back as saved;
//     a person who may not save is offered no Save.
// =============================================================================

import { describe, it, expect, afterEach, vi } from 'vitest'
import { render, cleanup, screen, waitFor, fireEvent, act, within } from '@testing-library/react'
import { renderHook } from '@testing-library/react'

const perms = vi.hoisted(() => ({ current: null }))
vi.mock('../../cloud/auth/supabaseClient', () => ({ supabase: {}, hydrateSupabase: async () => {} }))
vi.mock('../../permissions/usePermissions', () => ({ usePermissions: () => perms.current }))
vi.mock('../../components/TeamMembers/useWorkspaceMembers', () => ({ useWorkspaceMembers: () => ({ members: [] }), isOwnAvatarUrl: () => false }))
vi.mock('../../tools/rabbit_v0.1.0/state/RabbitProvider', () => ({ useRabbit: () => null }))

const { createFakePipelineData } = await import('../data/fakePipelineData')
const { PipelineDataProvider } = await import('../data/PipelineDataContext')
const { REFUSED_WORDS } = await import('../data/errors')
const { DUPLICATE_NEW_CLIENT_WORDS } = await import('../data/pipelineData')
const { default: ClientsView, untitledName } = await import('./ClientsView')
const { useWorkspaceViews } = await import('./useWorkspaceViews')
const { ClientField, NOT_LISTED_WORDS } = await import('../deal/ClientField')
const { readViewConfig } = await import('../../tools/rabbit_v0.1.0/state/tableViewsModel')

afterEach(() => { cleanup(); localStorage.clear() })

const ADMIN = { ready: true, role: 'admin', userId: 'u-dana', workspaceId: 'ws-1', can: () => true }
const MANAGER = { ready: true, role: 'manager', userId: 'u-lee', workspaceId: 'ws-1', can: (a) => a === 'project.create' }
const BASIC = { ready: true, role: 'user', userId: 'u-sam', workspaceId: 'ws-1', can: () => false }

const CLIENTS = [
  { id: 'c-acme', name: 'Acme', industry: 'Media', poc_name: null },
  { id: 'c-zenith', name: 'Zenith', industry: 'Retail', poc_name: 'Kim' },
]
// The Contact cell of a row (the columns' order: name, industry, website, contact, ...).
const contactCell = (tr) => tr.querySelectorAll('td')[3].querySelector('button')
// Shown above the table, and said once in its live region.
const shownAndSaid = (words) => waitFor(() => expect(screen.getAllByText(words).length).toBeGreaterThan(0))
const settle = () => act(async () => { for (let i = 0; i < 5; i++) await Promise.resolve() })
function show(p, seed = {}) {
  perms.current = p
  const fake = createFakePipelineData({ clients: CLIENTS, ...seed })
  render(<PipelineDataProvider value={fake}><ClientsView shown /></PipelineDataProvider>)
  return fake
}

describe('editing in place', () => {
  it('a refused edit puts the old value back and says why', async () => {
    const fake = show(MANAGER)
    const acme = (await screen.findByRole('button', { name: 'Acme' })).closest('tr')
    fireEvent.click(contactCell(acme))
    fake.refuseNext('updateClient', 'refused')
    const field = within(acme).getByRole('textbox', { name: 'Contact of Acme' })
    fireEvent.change(field, { target: { value: 'Dana' } })
    fireEvent.keyDown(field, { key: 'Enter' })
    await shownAndSaid(`Contact of Acme was not saved: ${REFUSED_WORDS}`)
    expect(within(acme).queryByText('Dana')).toBeNull()
    expect(fake.world.clients.find(c => c.id === 'c-acme').poc_name).toBeNull()
  })

  it('an accepted edit is saved with only its own field', async () => {
    const fake = show(MANAGER)
    const acme = (await screen.findByRole('button', { name: 'Acme' })).closest('tr')
    fireEvent.click(contactCell(acme))
    const field = within(acme).getByRole('textbox', { name: 'Contact of Acme' })
    fireEvent.change(field, { target: { value: 'Dana' } })
    fireEvent.keyDown(field, { key: 'Enter' })
    await waitFor(() => expect(fake.world.clients.find(c => c.id === 'c-acme').poc_name).toBe('Dana'))
    expect(fake.calls.find(c => c.method === 'updateClient').args).toEqual(['c-acme', { poc_name: 'Dana' }])
  })
})

describe('a name another client already has', () => {
  it('New client: the database\'s refusal, in words, when the name is taken out of sight', async () => {
    show(MANAGER, { unseenClientNames: ['Untitled client'] })
    fireEvent.click(await screen.findByRole('button', { name: 'New client' }))
    await screen.findByText(`The client was not added: ${DUPLICATE_NEW_CLIENT_WORDS}`)
  })

  it('a new client gets a name no client on screen has', () => {
    expect(untitledName([{ name: 'Untitled client' }, { name: ' untitled CLIENT 2 ' }])).toBe('Untitled client 3')
  })

  it('a project\'s Client pill: "New client" with a taken name says to ask an admin; the list says so too', async () => {
    perms.current = MANAGER
    const fake = createFakePipelineData({
      clients: CLIENTS, dealAccess: ['p1'], unseenClientNames: ['Billboard'],
      projects: [{ id: 'p1', title: 'Spring launch', client_id: null, client_name: 'Billboard', sales_stage: null }],
    })
    render(<PipelineDataProvider value={fake}><ClientField projectId="p1" money={{ ready: true, allowed: true }} /></PipelineDataProvider>)
    // The old typed name stays as a hint until a client is picked.
    fireEvent.click(await screen.findByRole('button', { name: 'Client: No client' }))
    await screen.findByText(NOT_LISTED_WORDS)
    fireEvent.change(screen.getByRole('textbox', { name: 'Search client' }), { target: { value: 'Billboard' } })
    fireEvent.click(await screen.findByRole('option', { name: 'New client "Billboard"' }))
    await screen.findByText(DUPLICATE_NEW_CLIENT_WORDS)
    expect(fake.world.projects[0].client_id).toBeNull()
  })

  it('an admin sees every client and is not told to ask an admin', async () => {
    perms.current = ADMIN
    const fake = createFakePipelineData({ clients: CLIENTS, dealAccess: ['p1'], projects: [{ id: 'p1', title: 'Spring launch', client_id: null, client_name: null }] })
    render(<PipelineDataProvider value={fake}><ClientField projectId="p1" money={{ ready: true, allowed: true }} /></PipelineDataProvider>)
    fireEvent.click(await screen.findByRole('button', { name: 'Client: No client' }))
    fireEvent.click(await screen.findByRole('option', { name: 'Zenith' }))
    await waitFor(() => expect(fake.world.projects[0].client_id).toBe('c-zenith'))
    expect(screen.queryByText(NOT_LISTED_WORDS)).toBeNull()
  })
})

describe('the saved views, over the company\'s own store', () => {
  it('All works with no store on this server: the change is kept for now and said', async () => {
    const fake = createFakePipelineData({ clients: CLIENTS })
    fake.refuseNext('listWorkspaceViews', { code: '42P01', message: 'relation does not exist' })
    perms.current = ADMIN
    render(<PipelineDataProvider value={fake}><ClientsView shown /></PipelineDataProvider>)
    await screen.findByRole('button', { name: 'Acme' })
    expect(screen.getByRole('button', { name: 'Views: All' })).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Industry' }))
    await shownAndSaid('Changed for now. Saved views are not on this server yet.')
    expect(screen.queryByRole('button', { name: 'Save as new view' })).toBeNull()
  })

  it('a saved view comes back as saved, and opens with its sort', async () => {
    perms.current = ADMIN
    const fake = createFakePipelineData({ clients: CLIENTS })
    const wrapper = ({ children }) => <PipelineDataProvider value={fake}>{children}</PipelineDataProvider>
    const { result } = renderHook(() => useWorkspaceViews({ tableKey: 'clients', shown: true, workspaceId: 'ws-1', userId: 'u-dana' }), { wrapper })
    await waitFor(() => expect(result.current.tableViewsAvailable).toBe(true))
    const config = { sorts: [{ field: 'industry', dir: 'desc' }], filters: [], fields: [], leading: [], group: null }
    let stored
    await act(async () => { stored = await result.current.addTableView({ tableKey: 'clients', name: 'Top industries', config }) })
    expect(fake.calls.find(c => c.method === 'addWorkspaceView').args[0]).toEqual(expect.objectContaining({ table_key: 'clients', name: 'Top industries' }))
    expect(readViewConfig(fake.world.views[0].config, 'clients').config.sorts).toEqual([{ field: 'industry', dir: 'desc' }])
    // Chosen once, the table opens on it next time, its sort applied.
    act(() => { result.current.setTableViewLast('clients', stored.id) })
    cleanup()
    render(<PipelineDataProvider value={fake}><ClientsView shown /></PipelineDataProvider>)
    await screen.findByRole('button', { name: 'Views: Top industries' })
    const names = [...document.querySelectorAll('.pipe-client-name')].map(b => b.textContent)
    expect(names).toEqual(['Zenith', 'Acme'])
  })

  it('a person who may not save is offered no Save', async () => {
    show(BASIC)
    await screen.findByRole('button', { name: 'Acme' })
    await settle()
    fireEvent.click(screen.getByRole('button', { name: 'Industry' }))
    await shownAndSaid('All: changed for now. Only admins and company managers can save views.')
    expect(screen.queryByRole('button', { name: 'Save as new view' })).toBeNull()
    expect(screen.queryByRole('button', { name: 'Save' })).toBeNull()
  })

  it('an admin or a company manager is offered Save as new view', async () => {
    show(MANAGER)
    await screen.findByRole('button', { name: 'Acme' })
    await settle()
    fireEvent.click(screen.getByRole('button', { name: 'Industry' }))
    await screen.findByRole('button', { name: 'Save as new view' })
  })
})

describe('who adds clients and who moves them to the trash', () => {
  it('a basic user who manages a project: New client greyed with the reason, no trash', async () => {
    show(BASIC)
    await screen.findByRole('button', { name: 'Acme' })
    const gate = screen.getAllByLabelText('Only admins and company managers can add clients.')[0]
    expect(gate.getAttribute('aria-disabled')).toBe('true')
    expect(screen.queryByRole('button', { name: 'Move Acme to the trash' })).toBeNull()
    expect(screen.queryByRole('switch', { name: 'Trash' })).toBeNull()
  })

  it('an admin moves a client with projects to the trash after being asked', async () => {
    perms.current = ADMIN
    const fake = createFakePipelineData({ clients: CLIENTS, mayTrashClients: true, projects: [{ id: 'p1', title: 'Spring launch', client_id: 'c-acme' }] })
    render(<PipelineDataProvider value={fake}><ClientsView shown /></PipelineDataProvider>)
    fireEvent.click(await screen.findByRole('button', { name: 'Move Acme to the trash' }))
    fireEvent.click(await screen.findByRole('button', { name: 'Move to trash' }))
    await waitFor(() => expect(fake.world.trashed.map(t => t.name)).toEqual(['Acme']))
    expect(screen.queryByRole('button', { name: 'Acme' })).toBeNull()
  })
})

describe('revenue is money: the deals are asked for only for an admin or a project\'s manager', () => {
  const DEALS_WORLD = {
    projects: [{ id: 'p1', title: 'Spring launch', client_id: 'c-acme', client_name: 'Acme', sales_stage: 'active', budget_currency: 'USD', start_date: `${new Date().getFullYear()}-03-01` }],
    deals: [{ id: 'd1', project_id: 'p1', bid_budget: 80000, actual_budget: null, award_chance: null }],
  }

  it('a company manager who manages nothing: no money request, no revenue column, no sum', async () => {
    const fake = show(MANAGER, { ...DEALS_WORLD, dealAccess: [], managerSeats: [] })
    await screen.findByRole('button', { name: 'Acme' })
    await waitFor(() => expect(fake.methodsCalled()).toContain('listMyManagerSeats'))
    await settle()
    expect(fake.methodsCalled()).not.toContain('listPipelineDeals')
    expect(screen.queryByText('Revenue total')).toBeNull()
    expect(screen.queryByText('Revenue YTD')).toBeNull()
    expect(screen.queryByText(/\$80,000/)).toBeNull()
  })

  it('a project\'s manager: the client\'s revenue, and the foot row\'s sum', async () => {
    show(BASIC, { ...DEALS_WORLD, dealAccess: ['p1'], managerSeats: ['p1'] })
    await screen.findByRole('button', { name: 'Revenue total' })
    // Revenue total and this year's, in its row and in the foot row.
    await waitFor(() => expect(screen.getAllByText('$80,000')).toHaveLength(4))
  })

  it('an admin is asked no seat question', async () => {
    const fake = show(ADMIN, { ...DEALS_WORLD, dealAccess: ['p1'] })
    await screen.findByRole('button', { name: 'Revenue total' })
    expect(fake.methodsCalled()).toContain('listPipelineDeals')
    expect(fake.methodsCalled()).not.toContain('listMyManagerSeats')
  })
})
