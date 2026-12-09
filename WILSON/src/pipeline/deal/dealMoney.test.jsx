/** @vitest-environment jsdom */
// =============================================================================
// A deal's money while it is being typed (review round 1): two edits refused
// while both are on their way each go back to the saved figure and each say
// so; a refusal that answers after the panel has closed is said by the app's
// toast; a money check that could not be made says that, never a rule that
// may not be this person's, and is asked again when the window comes back.
// =============================================================================

import { describe, it, expect, afterEach, vi } from 'vitest'
import { render, cleanup, screen, waitFor, act, fireEvent } from '@testing-library/react'
import { useState } from 'react'

const perms = vi.hoisted(() => ({ current: null }))
vi.mock('../../cloud/auth/supabaseClient', () => ({ supabase: {}, hydrateSupabase: async () => {} }))
vi.mock('../../permissions/usePermissions', () => ({ usePermissions: () => perms.current }))
vi.mock('../../components/TeamMembers/useWorkspaceMembers', () => ({ useWorkspaceMembers: () => ({ members: [] }), isOwnAvatarUrl: () => false }))

const { createFakePipelineData } = await import('../data/fakePipelineData')
const { PipelineDataProvider } = await import('../data/PipelineDataContext')
const { DealMoney } = await import('./DealMoney')
const { CHECK_FAILED_REASON, CLIENT_STAGE_REASON } = await import('./useMoneyAccess')
const { ProjectPanel } = await import('../panels/ProjectPanel')
const { ToastProvider } = await import('../../ui')

afterEach(cleanup)

const ADMIN = { ready: true, role: 'admin', userId: 'u-dana', workspaceId: 'ws-1', can: () => true }
const BASIC = { ready: true, role: 'user', userId: 'u-sam', workspaceId: 'ws-1', can: () => false }
const PROJECT = { id: 'p-acme', title: 'Billboard launch', status: 'active', client_id: null, client_name: null, sales_stage: 'bidding', budget_currency: 'USD' }
const world = () => createFakePipelineData({
  dealAccess: ['p-acme'],
  projects: [{ ...PROJECT }],
  deals: [{ id: 'd1', project_id: 'p-acme', bid_budget: 80000, actual_budget: 70000, award_chance: 60 }],
})
const field = (name) => screen.getByRole('spinbutton', { name: new RegExp(name) })
// A folder run shares the machine with other files: answers may take longer.
const SLOW = { timeout: 5000 }
// As a person types: into the field they are in (focus), then leave it.
const type = (input, value) => { fireEvent.focus(input); fireEvent.change(input, { target: { value } }); fireEvent.blur(input) }

describe('two figures refused while both are on their way', () => {
  it('each goes back to its own saved figure, and each refusal is said', async () => {
    perms.current = ADMIN
    const fake = world()
    render(<PipelineDataProvider value={fake}><DealMoney projectId="p-acme" stage="bidding" /></PipelineDataProvider>)
    await waitFor(() => expect(field('Bid budget').value).toBe('80000'), SLOW)
    // From here the database refuses this person's deal writes.
    fake.world.dealAccess.delete('p-acme')
    const held = fake.hold('saveDeal')
    type(field('Bid budget'), '90000')
    type(field('Actual budget'), '75000')
    // Both saves are on their way before either answer comes back.
    expect(fake.calls.filter((c) => c.method === 'saveDeal').map((c) => c.args[1])).toEqual([{ bid_budget: 90000 }, { actual_budget: 75000 }])
    await act(async () => { held.release() })
    await waitFor(() => expect(screen.getAllByRole('alert')).toHaveLength(2), SLOW)
    expect(field('Bid budget').value).toBe('80000')
    expect(field('Actual budget').value).toBe('70000')
    expect(screen.getByText(/^Bid budget was not saved:/)).toBeTruthy()
    expect(screen.getByText(/^Actual budget was not saved:/)).toBeTruthy()
  })

  it('one refused while another is saved: the saved one stays, the refused one goes back', async () => {
    perms.current = ADMIN
    const fake = world()
    render(<PipelineDataProvider value={fake}><DealMoney projectId="p-acme" stage="bidding" /></PipelineDataProvider>)
    await waitFor(() => expect(field('Bid budget').value).toBe('80000'), SLOW)
    fake.refuseNext('saveDeal', { code: '42501', message: 'new row violates row-level security policy' })
    type(field('Bid budget'), '90000')
    type(field('Actual budget'), '75000')
    await screen.findByText(/^Bid budget was not saved:/, {}, SLOW)
    await waitFor(() => expect(field('Actual budget').value).toBe('75000'), SLOW)
    expect(field('Bid budget').value).toBe('80000')
    expect(fake.world.deals[0]).toMatchObject({ bid_budget: 80000, actual_budget: 75000 })
  })
})

describe('a refusal that answers after the panel has closed', () => {
  function Host() {
    const [open, setOpen] = useState(true)
    return (
      <>
        {open && <DealMoney projectId="p-acme" stage="bidding" title="Billboard launch" />}
        <button type="button" onClick={() => setOpen(false)}>Close the panel</button>
      </>
    )
  }

  it('is said by the app\'s toast, with the project\'s name', async () => {
    perms.current = ADMIN
    const fake = world()
    render(<ToastProvider><PipelineDataProvider value={fake}><Host /></PipelineDataProvider></ToastProvider>)
    await waitFor(() => expect(field('Bid budget').value).toBe('80000'), SLOW)
    fake.world.dealAccess.delete('p-acme')
    const held = fake.hold('saveDeal')
    type(field('Bid budget'), '90000')
    fireEvent.click(screen.getByRole('button', { name: 'Close the panel' }))
    expect(screen.queryByRole('spinbutton')).toBeNull()
    await act(async () => { held.release() })
    await screen.findByText(/^Billboard launch: Bid budget was not saved:/, {}, SLOW)
  })
})

describe('a money check that could not be made', () => {
  it('says so on the greyed controls, never the rule; asked again when the window comes back, it lets the money in', async () => {
    perms.current = BASIC
    const fake = world()
    fake.refuseNext('canAccessProjectDeal', { code: '08006', message: 'connection failure' })
    render(<PipelineDataProvider value={fake}><ProjectPanel projectId="p-acme" onClose={() => {}} /></PipelineDataProvider>)
    await waitFor(() => expect(document.querySelector(`[title="${CHECK_FAILED_REASON}"]`)).not.toBeNull(), SLOW)
    expect(document.querySelector(`[title="${CLIENT_STAGE_REASON}"]`)).toBeNull()
    expect(screen.queryByText('Bid budget')).toBeNull()
    act(() => { window.dispatchEvent(new Event('focus')) })
    await screen.findByText('Bid budget', {}, SLOW)
    expect(document.querySelector(`[title="${CHECK_FAILED_REASON}"]`)).toBeNull()
  })
})

describe('what the deal says in other cases (review round 1)', () => {
  it('cents are shown when an amount has them: a small overrun is never "Over by $0"', async () => {
    const { moneyText } = await import('../ui/moneyList')
    expect(moneyText(0.4, 'USD')).toBe('$0.40')
    expect(moneyText(80000, 'USD')).toBe('$80,000')
    expect(moneyText(1250.5, 'USD')).toBe('$1,250.50')
    perms.current = ADMIN
    const fake = createFakePipelineData({
      dealAccess: ['p-acme'], projects: [{ ...PROJECT }],
      deals: [{ id: 'd1', project_id: 'p-acme', bid_budget: 1000, actual_budget: 1000.4, award_chance: null }],
    })
    render(<PipelineDataProvider value={fake}><DealMoney projectId="p-acme" stage="active" /></PipelineDataProvider>)
    await screen.findByText('Over by $0.40', {}, SLOW)
  })

  it('a server without the deal tables: quiet words, and no field to type in', async () => {
    perms.current = ADMIN
    const fake = world()
    fake.refuseNext('getDeal', { code: '42P01', message: 'relation "public.project_deals" does not exist' })
    render(<PipelineDataProvider value={fake}><DealMoney projectId="p-acme" stage="bidding" /></PipelineDataProvider>)
    await screen.findByText('Clients and deals are not on this server yet.', {}, SLOW)
    expect(screen.queryByRole('spinbutton')).toBeNull()
    expect(screen.queryByRole('alert')).toBeNull()
  })

  it('a client and stage that could not be read are said, never drawn as "No client" or "Not in the pipeline"', async () => {
    perms.current = ADMIN
    const fake = world()
    fake.refuseNext('getProjectSales', { code: '08006', message: 'connection failure' })
    const { ClientField } = await import('./ClientField')
    render(<PipelineDataProvider value={fake}><ClientField projectId="p-acme" money={{ ready: true, allowed: true, failed: false }} /></PipelineDataProvider>)
    await screen.findByText(/^The client could not be read:/, {}, SLOW)
    expect(screen.queryByText('No client')).toBeNull()
  })
})

describe('a project switch while an answer about the old one is on its way (build 4\'s review)', () => {
  it('Undo of a payment removed on A, pressed once B is shown: A gets it back, B\'s list and totals stay B\'s', async () => {
    perms.current = ADMIN
    const { ProjectCommercialFields } = await import('./ProjectCommercialFields')
    const fake = createFakePipelineData({
      dealAccess: ['p-acme', 'p-zen'],
      projects: [{ ...PROJECT }, { ...PROJECT, id: 'p-zen', title: 'Zenith refresh' }],
      deals: [
        { id: 'd1', project_id: 'p-acme', bid_budget: 80000, actual_budget: null, award_chance: null },
        { id: 'd2', project_id: 'p-zen', bid_budget: 50000, actual_budget: null, award_chance: null },
      ],
      payments: [
        { id: 'pay1', project_id: 'p-acme', label: 'Deposit', amount: 20000, due: null, invoiced_on: null, paid_on: null, sort_order: 0 },
        { id: 'pay2', project_id: 'p-zen', label: 'Retainer', amount: 5000, due: null, invoiced_on: null, paid_on: null, sort_order: 0 },
      ],
    })
    const { ToastProvider: Toasts } = await import('../../ui')
    const money = { ready: true, allowed: true, failed: false }
    const card = (projectId) => <Toasts><PipelineDataProvider value={fake}><ProjectCommercialFields projectId={projectId} money={money} /></PipelineDataProvider></Toasts>
    const view = render(card('p-acme'))
    fireEvent.click(await screen.findByRole('button', { name: 'Remove the payment Deposit' }, SLOW))
    const undo = await screen.findByRole('button', { name: 'Undo' }, SLOW)
    view.rerender(card('p-zen'))
    await screen.findByRole('textbox', { name: 'Label of Retainer' }, SLOW)
    fireEvent.click(undo)
    await waitFor(() => expect(fake.world.payments.map(p => `${p.project_id}:${p.label}`).sort()).toEqual(['p-acme:Deposit', 'p-zen:Retainer']), SLOW)
    // B's card still draws (its totals were never handed A's payment) and
    // holds B's payment only.
    expect(screen.getByRole('textbox', { name: 'Label of Retainer' })).toBeTruthy()
    expect(screen.queryByRole('textbox', { name: 'Label of Deposit' })).toBeNull()
    expect(screen.getAllByRole('listitem').length).toBe(1)
  })
})

describe('review round 2', () => {
  it('a payment field refused twice goes back to the server\'s value, not to the first refused edit', async () => {
    perms.current = ADMIN
    const fake = createFakePipelineData({
      dealAccess: ['p-acme'], projects: [{ ...PROJECT }],
      deals: [{ id: 'd1', project_id: 'p-acme', bid_budget: 80000, actual_budget: null, award_chance: null }],
      payments: [{ id: 'pay1', project_id: 'p-acme', label: 'Deposit', amount: 20000, due: null, invoiced_on: null, paid_on: null, sort_order: 0 }],
    })
    render(<PipelineDataProvider value={fake}><DealMoney projectId="p-acme" stage="active" /></PipelineDataProvider>)
    const label = () => screen.getAllByRole('textbox')[0]
    await waitFor(() => expect(label().value).toBe('Deposit'), SLOW)
    fake.world.dealAccess.delete('p-acme')
    const held = fake.hold('updatePayment')
    type(label(), 'Advance')
    type(label(), 'Retainer')
    await act(async () => { held.release() })
    await waitFor(() => expect(label().value).toBe('Deposit'), SLOW)
  })

  it('a stage that could not be read is said, and Try again reads it again', async () => {
    perms.current = ADMIN
    const fake = world()
    fake.refuseNext('getProjectSales', { code: '08006', message: 'connection failure' })
    const { ProjectCommercialFields } = await import('./ProjectCommercialFields')
    render(<PipelineDataProvider value={fake}><ProjectCommercialFields projectId="p-acme" money={{ ready: true, allowed: true, failed: false }} /></PipelineDataProvider>)
    await screen.findByText(/^The stage could not be read:/, {}, SLOW)
    expect(screen.queryByText('Not in the pipeline')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }))
    await screen.findByRole('button', { name: /Stage: Bidding/ }, SLOW)
  })
})

describe('a paid date ahead (build 4\'s round-2 finding)', () => {
  it('is refused in words, and the payment stays unpaid: never paid and overdue at once', async () => {
    perms.current = ADMIN
    const { PAID_AHEAD_WORDS } = await import('./DealMoney')
    const fake = createFakePipelineData({
      dealAccess: ['p-acme'], projects: [{ ...PROJECT }],
      deals: [{ id: 'd1', project_id: 'p-acme', bid_budget: 80000, actual_budget: null, award_chance: null }],
      payments: [{ id: 'pay1', project_id: 'p-acme', label: 'Deposit', amount: 20000, due: '2020-01-15', invoiced_on: null, paid_on: null, sort_order: 0 }],
    })
    render(<PipelineDataProvider value={fake}><DealMoney projectId="p-acme" stage="active" /></PipelineDataProvider>)
    const paid = await screen.findByLabelText('Paid date of Deposit', {}, SLOW)
    expect(paid.getAttribute('max')).toMatch(/^\d{4}-\d{2}-\d{2}$/)
    type(paid, '2999-01-01')
    await screen.findByText(PAID_AHEAD_WORDS, {}, SLOW)
    expect(fake.world.payments[0].paid_on).toBeNull()
    expect(fake.calls.some((c) => c.method === 'updatePayment')).toBe(false)
    // A day that has come is taken.
    type(screen.getByLabelText('Paid date of Deposit'), '2020-02-01')
    await waitFor(() => expect(fake.world.payments[0].paid_on).toBe('2020-02-01'), SLOW)
  })
})

describe('live outside the Pipeline (Resources > Projects, the Control panel)', () => {
  it('a deal changed in another window is read again here; an event for another project is not', async () => {
    perms.current = ADMIN
    const fake = world()
    const { ProjectCommercialFields } = await import('./ProjectCommercialFields')
    render(<PipelineDataProvider value={fake}><ProjectCommercialFields projectId="p-acme" money={{ ready: true, allowed: true, failed: false }} /></PipelineDataProvider>)
    await waitFor(() => expect(field('Bid budget').value).toBe('80000'), SLOW)
    const reads = () => fake.calls.filter((c) => c.method === 'getDeal').length
    const before = reads()
    fake.world.deals[0].bid_budget = 95000
    act(() => { fake.emit({ table: 'project_deals', op: 'UPDATE', id: 'd-other', projectId: 'p-other' }) })
    await act(async () => { await Promise.resolve() })
    expect(reads()).toBe(before)
    act(() => { fake.emit({ table: 'project_deals', op: 'UPDATE', id: 'd1', projectId: 'p-acme' }) })
    await waitFor(() => expect(field('Bid budget').value).toBe('95000'), SLOW)
  })
})


describe('who listens to the company\'s pipeline topic (the controller\'s round-1 point)', () => {
  it('only the money audience: a person without money never asks to join (the database would refuse them)', async () => {
    perms.current = BASIC
    const { ProjectCommercialFields } = await import('./ProjectCommercialFields')
    const outside = world()
    render(<PipelineDataProvider value={outside}><ProjectCommercialFields projectId="p-acme" money={{ ready: true, allowed: false, failed: false }} /></PipelineDataProvider>)
    await screen.findByRole('button', { name: /Stage/ }, SLOW).catch(() => null)
    await act(async () => { await new Promise((r) => setTimeout(r, 20)) })
    expect(outside.methodsCalled()).not.toContain('subscribePipeline')
    cleanup()
    perms.current = ADMIN
    const inside = world()
    render(<PipelineDataProvider value={inside}><ProjectCommercialFields projectId="p-acme" money={{ ready: true, allowed: true, failed: false }} /></PipelineDataProvider>)
    await waitFor(() => expect(inside.methodsCalled()).toContain('subscribePipeline'), SLOW)
  })
})

describe('the person\'s today, for a paid date', () => {
  it('is the day in their own time zone, and today itself is taken', async () => {
    const { todayIn } = await import('./DealMoney')
    const at = new Date('2026-12-09T23:30:00Z')
    expect(todayIn({ now: at, timeZone: 'Pacific/Auckland' })).toBe('2026-12-10')
    expect(todayIn({ now: at, timeZone: 'America/Los_Angeles' })).toBe('2026-12-09')
    perms.current = ADMIN
    const fake = createFakePipelineData({
      dealAccess: ['p-acme'], projects: [{ ...PROJECT }],
      deals: [{ id: 'd1', project_id: 'p-acme', bid_budget: 80000, actual_budget: null, award_chance: null }],
      payments: [{ id: 'pay1', project_id: 'p-acme', label: 'Deposit', amount: 20000, due: '2020-01-15', invoiced_on: null, paid_on: null, sort_order: 0 }],
    })
    render(<PipelineDataProvider value={fake}><DealMoney projectId="p-acme" stage="active" /></PipelineDataProvider>)
    const paid = await screen.findByLabelText('Paid date of Deposit', {}, SLOW)
    const today = paid.getAttribute('max')
    type(paid, today)
    await waitFor(() => expect(fake.world.payments[0].paid_on).toBe(today), SLOW)
  })
})
