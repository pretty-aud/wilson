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
  it('New client: a name taken out of sight (a company manager sees only their own clients) moves on to the next number', async () => {
    const fake = show(MANAGER, { unseenClientNames: ['Untitled client', 'Untitled client 2'] })
    fireEvent.click(await screen.findByRole('button', { name: 'New client' }))
    await screen.findByRole('button', { name: 'Untitled client 3' })
    expect(fake.calls.filter(c => c.method === 'createClient').map(c => c.args[0].name))
      .toEqual(['Untitled client', 'Untitled client 2', 'Untitled client 3'])
  })

  it('New client: ten names taken in a row end in the database\'s refusal, in words', async () => {
    const taken = ['Untitled client', ...Array.from({ length: 9 }, (_, i) => `Untitled client ${i + 2}`)]
    const fake = show(MANAGER, { unseenClientNames: taken })
    fireEvent.click(await screen.findByRole('button', { name: 'New client' }))
    await screen.findByText(`The client was not added: ${DUPLICATE_NEW_CLIENT_WORDS}`)
    expect(fake.calls.filter(c => c.method === 'createClient')).toHaveLength(10)
  })

  it('New client: a second click while the first is on its way adds nothing', async () => {
    const fake = show(MANAGER, {})
    const held = fake.hold('createClient')
    const button = await screen.findByRole('button', { name: 'New client' })
    fireEvent.click(button)
    fireEvent.click(button)
    held.release()
    await screen.findByRole('button', { name: 'Untitled client' })
    expect(fake.calls.filter(c => c.method === 'createClient')).toHaveLength(1)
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
    const fake = show(BASIC, { ...DEALS_WORLD, dealAccess: ['p1'], managerSeats: ['p1'] })
    await screen.findByRole('button', { name: 'Revenue total' })
    // Revenue total and this year's, in its row and in the foot row.
    await waitFor(() => expect(screen.getAllByText('$80,000')).toHaveLength(4))
    // The seats asked for are this person's, in this company.
    expect(fake.calls.find(c => c.method === 'listMyManagerSeats').args).toEqual(['u-sam', 'ws-1'])
  })

  it('an admin is asked no seat question', async () => {
    const fake = show(ADMIN, { ...DEALS_WORLD, dealAccess: ['p1'] })
    await screen.findByRole('button', { name: 'Revenue total' })
    expect(fake.methodsCalled()).toContain('listPipelineDeals')
    expect(fake.methodsCalled()).not.toContain('listMyManagerSeats')
  })
})

describe('review round 1: the pill, the trash and its Undo', () => {
  it('Enter in a pill\'s search does nothing until something is typed; then it takes the first match', async () => {
    const fake = show(MANAGER)
    fireEvent.click(await screen.findByRole('button', { name: 'Industry of Acme: Media' }))
    const search = await screen.findByRole('textbox', { name: 'Search industry of acme' })
    fireEvent.keyDown(search, { key: 'Enter' })
    await settle()
    expect(fake.calls.some(c => c.method === 'updateClient')).toBe(false)
    fireEvent.change(search, { target: { value: 'ret' } })
    fireEvent.keyDown(search, { key: 'Enter' })
    await waitFor(() => expect(fake.calls.find(c => c.method === 'updateClient')?.args).toEqual(['c-acme', { industry: 'Retail' }]))
  })

  it('the trash asks first when the client has a project linked since the table was read', async () => {
    perms.current = ADMIN
    const fake = createFakePipelineData({ clients: CLIENTS, mayTrashClients: true })
    render(<PipelineDataProvider value={fake}><ClientsView shown /></PipelineDataProvider>)
    await screen.findByRole('button', { name: 'Acme' })
    // Linked from a panel, or by a teammate: no live event for a project's client.
    fake.world.projects.push({ id: 'p9', title: 'Late launch', client_id: 'c-acme' })
    fireEvent.click(screen.getByRole('button', { name: 'Move Acme to the trash' }))
    await screen.findByRole('button', { name: 'Move to trash' })
    expect(fake.world.trashed).toEqual([])
  })

  it('after a trash, focus goes to the next client\'s name; Undo brings it back once, and its toast goes', async () => {
    perms.current = ADMIN
    const fake = createFakePipelineData({ clients: CLIENTS, mayTrashClients: true })
    const { ToastProvider } = await import('../../ui')
    render(<ToastProvider><PipelineDataProvider value={fake}><ClientsView shown /></PipelineDataProvider></ToastProvider>)
    const bin = await screen.findByRole('button', { name: 'Move Acme to the trash' })
    bin.focus()
    fireEvent.click(bin)
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Acme' })).toBeNull())
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Zenith' })))
    fireEvent.click(await screen.findByRole('button', { name: 'Undo' }))
    await waitFor(() => expect(fake.world.trashed).toEqual([]))
    expect(screen.queryByRole('button', { name: 'Undo' })).toBeNull()
    expect(fake.calls.filter(c => c.method === 'restoreClient')).toHaveLength(1)
  })
})

describe('revenue is ranked within a currency, never across (review round 1)', () => {
  it('by the first currency, then its amount; a client with none first', async () => {
    const { clientsDescription } = await import('./clientsTableView')
    const revenue = {
      a: [{ currency: 'USD', amount: 900 }],
      b: [{ currency: 'JPY', amount: 5000000 }],
      c: [{ currency: 'USD', amount: 100 }],
      d: [],
    }
    const rows = Object.keys(revenue).map(id => ({ id, name: id }))
    const d = clientsDescription({ rows, revenueOf: (row) => ({ revenueTotal: revenue[row.id], revenueThisYear: [] }) })
    const sorted = [...rows].sort((x, y) => d.compare('revenue_total', x, y)).map(r => r.id)
    expect(sorted).toEqual(['d', 'b', 'c', 'a'])
  })
})

describe('the views store when the connection drops (review round 1)', () => {
  const wrapper = (fake) => ({ children }) => <PipelineDataProvider value={fake}>{children}</PipelineDataProvider>

  it('a refresh that fails keeps the views read and saving them; the failure is said', async () => {
    const fake = createFakePipelineData({ clients: CLIENTS, views: [{ id: 'v1', table_key: 'clients', name: 'Retail', position: 0, config: {}, revision: 1 }] })
    const { result, rerender } = renderHook(({ refreshKey }) => useWorkspaceViews({ tableKey: 'clients', shown: true, refreshKey, workspaceId: 'ws-1', userId: 'u-dana' }), { wrapper: wrapper(fake), initialProps: { refreshKey: 0 } })
    await waitFor(() => expect(result.current.tableViewsAvailable).toBe(true))
    fake.refuseNext('listWorkspaceViews', { code: '08006', message: 'connection failure' })
    rerender({ refreshKey: 1 })
    await waitFor(() => expect(result.current.tableViewsError).toBeTruthy())
    expect(result.current.tableViewsAvailable).toBe(true)
    expect(result.current.viewsOf('clients').map(v => v.name)).toEqual(['Retail'])
    // Saving still works.
    await act(async () => { await result.current.addTableView({ tableKey: 'clients', name: 'Media', config: { sorts: [], filters: [], fields: [], leading: [], group: null } }) })
    expect(fake.world.views.map(v => v.name).sort()).toEqual(['Media', 'Retail'])
  })

  it('a first read that does not answer holds the table two seconds at most; the views that land later are not applied by themselves', async () => {
    localStorage.setItem('wilson.pipeline.lastView.ws-1.clients', 'v1')
    const fake = createFakePipelineData({ clients: CLIENTS, views: [{ id: 'v1', table_key: 'clients', name: 'Retail', position: 0, config: {}, revision: 1 }] })
    const held = fake.hold('listWorkspaceViews')
    const { result } = renderHook(() => useWorkspaceViews({ tableKey: 'clients', shown: true, workspaceId: 'ws-1', userId: 'u-dana' }), { wrapper: wrapper(fake) })
    expect(result.current.tableViewLast.status).toBe('loading')
    await waitFor(() => expect(result.current.tableViewLast.status).toBe('ready'), { timeout: 3000 })
    expect(result.current.lastViewOf('clients')).toBe('all')
    await act(async () => { held.release() })
    await waitFor(() => expect(result.current.viewsOf('clients')).toHaveLength(1))
    expect(result.current.lastViewOf('clients')).toBe('all')
  })
})

describe('each client\'s projects, for a person who is not an admin (her answer)', () => {
  const SEATED = {
    managerSeats: ['p1'],
    projects: [
      { id: 'p1', title: 'Spring launch', client_id: 'c-acme', client_name: 'Acme', sales_stage: 'active' },
      { id: 'p2', title: 'Storefront film', client_id: 'c-acme', client_name: 'Acme', sales_stage: 'bidding' },
    ],
  }
  const projectsCell = (tr) => {
    const heads = screen.getAllByRole('columnheader').map((h) => h.textContent.trim())
    return tr.querySelectorAll('td')[heads.findIndex((t) => t.startsWith('Projects'))]
  }

  it('a manager with a plain seat on a second project of the same client counts only the one they manage', async () => {
    show(MANAGER, SEATED)
    const acme = (await screen.findByRole('button', { name: 'Acme' })).closest('tr')
    await waitFor(() => expect(projectsCell(acme).textContent).toBe('1'))
  })

  it('an admin counts every one', async () => {
    show(ADMIN, SEATED)
    const acme = (await screen.findByRole('button', { name: 'Acme' })).closest('tr')
    await waitFor(() => expect(projectsCell(acme).textContent).toBe('2'))
  })
})

describe("each client's projects: the seats asked are the person's own (review round 2)", () => {
  const SEATED2 = {
    managerSeats: ['p1'],
    projects: [
      { id: 'p1', title: 'Spring launch', client_id: 'c-acme', client_name: 'Acme', sales_stage: 'active' },
      { id: 'p2', title: 'Storefront film', client_id: 'c-acme', client_name: 'Acme', sales_stage: 'bidding' },
    ],
  }
  const cellOf = (tr) => {
    const heads = screen.getAllByRole('columnheader').map((h) => h.textContent.trim())
    return tr.querySelectorAll('td')[heads.findIndex((t) => t.startsWith('Projects'))]
  }

  it("asks for this person's seats in this company", async () => {
    const fake = show(MANAGER, SEATED2)
    const acme = (await screen.findByRole('button', { name: 'Acme' })).closest('tr')
    await waitFor(() => expect(cellOf(acme).textContent).toBe('1'))
    const asked = fake.calls.filter((c) => c.method === 'listMyManagerSeats')
    expect(asked.length).toBeGreaterThan(0)
    expect(asked.every((c) => c.args[0] === 'u-lee' && c.args[1] === 'ws-1')).toBe(true)
  })

  it("a seats answer that is not a list counts no project, never every one", async () => {
    perms.current = MANAGER
    const fake = createFakePipelineData({ clients: CLIENTS, ...SEATED2 })
    fake.listMyManagerSeats = async () => null
    render(<PipelineDataProvider value={fake}><ClientsView shown /></PipelineDataProvider>)
    const acme = (await screen.findByRole('button', { name: 'Acme' })).closest('tr')
    await waitFor(() => expect(cellOf(acme).textContent).toBe('0'))
  })
})
