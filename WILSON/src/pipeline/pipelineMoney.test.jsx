/** @vitest-environment jsdom */
// =============================================================================
// Money is drawn and asked for only for a project's money audience: an admin
// of the company, or that project's own manager. Everyone else gets no label,
// no dash, no lock, and NO request for a deal or a payment — in the three
// places a project is edited (the Pipeline's project panel, Resources >
// Projects, R.A.B.B.I.T.'s Control panel) and in the client's panel.
//
// Over a fake data module that answers as the database's rules do and records
// every call. Each case has its other half: the money audience, where the same
// screen does ask and does draw (so a test that sees nothing is seeing).
// =============================================================================

import { describe, it, expect, afterEach, vi } from 'vitest'
import { render, cleanup, screen, waitFor, act } from '@testing-library/react'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { dirname, join } from 'node:path'

const perms = vi.hoisted(() => ({ current: null }))
const rabbit = vi.hoisted(() => ({ current: null }))
vi.mock('../cloud/auth/supabaseClient', () => ({ supabase: {}, hydrateSupabase: async () => {} }))
vi.mock('../permissions/usePermissions', () => ({ usePermissions: () => perms.current }))
vi.mock('../tools/rabbit_v0.1.0/state/RabbitProvider', () => ({ useRabbit: () => rabbit.current }))
vi.mock('../components/TeamMembers/useWorkspaceMembers', () => ({ useWorkspaceMembers: () => ({ members: [] }), isOwnAvatarUrl: () => false }))
vi.mock('../components/TeamMembers/useTeamMembers', () => ({ useTeamMembers: () => ({ members: [] }) }))
vi.mock('../components/RateCard/useRateCard', () => ({ useRateCard: () => ({ entries: [], rateCards: [] }) }))

const { createFakePipelineData } = await import('./data/fakePipelineData')
const { MONEY_METHODS } = await import('./data/pipelineData')
const { PipelineDataProvider } = await import('./data/PipelineDataContext')
const { ProjectPanel } = await import('./panels/ProjectPanel')
const { ClientPanel } = await import('./panels/ClientPanel')
const { useMoneyAccess } = await import('./deal/useMoneyAccess')
const { default: ProjectDetailPanel } = await import('../components/Projects/ProjectDetailPanel')
const { ProjectSettingsPanel } = await import('../tools/rabbit_v0.1.0/views/ProjectSummaryView')

afterEach(cleanup)

const PROJECT = { id: 'p-acme', title: 'Billboard launch', status: 'active', client_id: 'c-acme', client_name: 'Acme', sales_stage: 'bidding', budget_currency: 'USD' }
function world({ money }) {
  return createFakePipelineData({
    // For a person who is not an admin, money is the project's manager seat.
    dealAccess: money ? ['p-acme'] : [],
    managerSeats: money ? ['p-acme'] : [],
    clients: [{ id: 'c-acme', name: 'Acme', industry: 'Media' }],
    projects: [{ ...PROJECT }],
    deals: [{ id: 'd1', project_id: 'p-acme', bid_budget: 80000, actual_budget: null, award_chance: 60 }],
    payments: [
      { id: 'pay1', project_id: 'p-acme', label: 'Deposit', amount: 20000, due: '2026-01-15', invoiced_on: null, paid_on: null, sort_order: 0 },
      { id: 'pay2', project_id: 'p-acme', label: 'Delivery', amount: 60000, due: '2026-03-01', invoiced_on: null, paid_on: null, sort_order: 1 },
    ],
  })
}
// A basic user with a member seat; a company manager with no manager seat is
// outside the money audience too (the database's gate says no for both).
const BASIC = { ready: true, role: 'user', userId: 'u-sam', workspaceId: 'ws-1', can: () => false }
const MANAGER = { ready: true, role: 'manager', userId: 'u-lee', workspaceId: 'ws-1', can: (a) => a === 'project.create' }

const moneyCalls = (fake) => fake.calls.filter(c => MONEY_METHODS.includes(c.method)).map(c => c.method)
// Every request the screen makes on mount has answered.
const settle = () => act(async () => { for (let i = 0; i < 5; i++) await Promise.resolve() })

function noMoneyDrawn() {
  for (const words of ['Bid budget', 'Actual budget', 'Award chance', 'Payments', 'Add payment']) {
    expect(screen.queryByText(words), words).toBeNull()
  }
  expect(screen.queryByText(/\$80,000/)).toBeNull()
  expect(screen.queryByText(/Over by/)).toBeNull()
}

/** Host B as the Projects page draws it: its money access is the page's useMoneyAccess call. */
function HostB({ project }) {
  const money = useMoneyAccess({ projectId: project.id })
  return <ProjectDetailPanel project={project} onUpdate={() => {}} onBack={() => {}} allFiles={[]} cloudDeal money={money} />
}

const HOSTS = {
  'A: the Pipeline\'s project panel': () => <ProjectPanel projectId="p-acme" onClose={() => {}} />,
  'B: Resources > Projects': () => <HostB project={{ ...PROJECT }} />,
  'C: R.A.B.B.I.T.\'s Control panel': () => (
    <ProjectSettingsPanel project={{ ...PROJECT }} ctx={{ adapterMode: 'supabase', updateProject: vi.fn(), budgetVersions: [] }} teamMembers={[]} canSeeMoney={false} />
  ),
}

describe('outside the money audience: no money request and no money on screen', () => {
  for (const [name, Host] of Object.entries(HOSTS)) {
    for (const [who, p] of [['a basic user', BASIC], ['a company manager without the seat', MANAGER]]) {
      it(`${name}, for ${who}`, async () => {
        perms.current = p
        rabbit.current = { adapterMode: 'supabase' }
        const fake = world({ money: false })
        render(<PipelineDataProvider value={fake}><Host /></PipelineDataProvider>)
        // The project's client and stage are read (everyone who can open it sees them)...
        await waitFor(() => expect(fake.methodsCalled()).toContain('getProjectSales'))
        await waitFor(() => expect(fake.methodsCalled()).toContain('canAccessProjectDeal'))
        await settle()
        // ...its money is not.
        expect(moneyCalls(fake)).toEqual([])
        noMoneyDrawn()
        // The client's name and the stage are there, unchangeable, with the reason.
        expect(screen.getAllByText('Acme').length).toBeGreaterThan(0)
        expect(screen.getByText('Bidding')).toBeTruthy()
      })
    }
  }

  it('B: the old Budget group (the amount is money) is not drawn either', async () => {
    perms.current = BASIC
    const fake = world({ money: false })
    render(<PipelineDataProvider value={fake}><HostB project={{ ...PROJECT, budget_total: 186000 }} /></PipelineDataProvider>)
    await waitFor(() => expect(fake.methodsCalled()).toContain('canAccessProjectDeal'))
    await settle()
    expect(screen.queryByText('Budget')).toBeNull()
    expect(screen.queryByText('Amount')).toBeNull()
    expect(screen.queryByDisplayValue('186000')).toBeNull()
  })

  it('the client\'s panel: no project they manage, so none listed and no deal read (her answer)', async () => {
    perms.current = MANAGER
    rabbit.current = { adapterMode: 'supabase', createProject: vi.fn() }
    const fake = world({ money: false })
    render(<PipelineDataProvider value={fake}><ClientPanel clientId="c-acme" onClose={() => {}} /></PipelineDataProvider>)
    await screen.findByText('No projects that you manage')
    expect(screen.queryByText('Billboard launch')).toBeNull()
    await settle()
    expect(moneyCalls(fake)).toEqual([])
    expect(screen.queryByText(/\$80,000/)).toBeNull()
    expect(screen.queryByText('Revenue total')).toBeNull()
  })
})

describe('the money audience: the same screens ask for the money and draw it', () => {
  for (const [name, Host] of Object.entries(HOSTS)) {
    it(`${name}, for the project's manager`, async () => {
      perms.current = MANAGER
      rabbit.current = { adapterMode: 'supabase' }
      const fake = world({ money: true })
      render(<PipelineDataProvider value={fake}><Host /></PipelineDataProvider>)
      await screen.findByText('Bid budget')
      expect(moneyCalls(fake)).toEqual(expect.arrayContaining(['getDeal', 'listPayments']))
      expect(screen.getByText('Payments')).toBeTruthy()
      expect(screen.getByText('$80,000 at 60%')).toBeTruthy()
    })
  }

  it('an admin needs no seat and asks no gate', async () => {
    perms.current = { ...MANAGER, role: 'admin' }
    const fake = world({ money: true })
    render(<PipelineDataProvider value={fake}><ProjectPanel projectId="p-acme" onClose={() => {}} /></PipelineDataProvider>)
    await screen.findByText('Bid budget')
    expect(fake.methodsCalled()).not.toContain('canAccessProjectDeal')
  })

  it('the client\'s panel: the deal of a project whose gate said yes, and its bid budget', async () => {
    perms.current = MANAGER
    rabbit.current = { adapterMode: 'supabase', createProject: vi.fn() }
    const fake = world({ money: true })
    render(<PipelineDataProvider value={fake}><ClientPanel clientId="c-acme" onClose={() => {}} /></PipelineDataProvider>)
    await screen.findByText('$80,000')
    expect(fake.calls.find(c => c.method === 'listDealsFor').args[0]).toEqual(['p-acme'])
    expect(screen.getByText('Revenue total')).toBeTruthy()
  })
})

describe("the deal's figures are the calculations file's, on the person's own day", () => {
  it('two unpaid payments due in the past are Overdue; the totals and Over by are drawn', async () => {
    perms.current = MANAGER
    const fake = world({ money: true })
    fake.world.deals[0].actual_budget = 82000
    fake.world.payments[0].invoiced_on = '2026-01-10'
    render(<PipelineDataProvider value={fake}><ProjectPanel projectId="p-acme" onClose={() => {}} /></PipelineDataProvider>)
    await screen.findByText('Bid budget')
    expect(screen.getAllByText('Overdue')).toHaveLength(2)
    expect(screen.getByText('Invoiced $20,000 · Paid $0 · Outstanding $20,000')).toBeTruthy()
    expect(screen.getByText('Over by $2,000')).toBeTruthy()
  })
})

describe('before permissions are ready nothing is asked or drawn (fails closed, never greyed for "wait")', () => {
  it('no gate, no money, and the pills are words, not greyed controls', async () => {
    perms.current = { ready: false, role: null, userId: null, workspaceId: null, can: () => false }
    const fake = world({ money: true })
    render(<PipelineDataProvider value={fake}><ProjectPanel projectId="p-acme" onClose={() => {}} /></PipelineDataProvider>)
    await waitFor(() => expect(fake.methodsCalled()).toContain('getProjectSales'))
    await settle()
    expect(fake.methodsCalled()).not.toContain('canAccessProjectDeal')
    expect(moneyCalls(fake)).toEqual([])
    noMoneyDrawn()
    expect(document.querySelector('[aria-disabled="true"]')).toBeNull()
  })
})

describe('the call sites ask the one money check', () => {
  const here = dirname(fileURLToPath(import.meta.url))
  const read = (rel) => readFileSync(join(here, rel), 'utf8')
  it('the Projects page hands the panel its useMoneyAccess answer, and the cloud flag', () => {
    const page = read('../components/Projects/ProjectsPage.jsx')
    expect(page).toMatch(/const money = useMoneyAccess\(\{ projectId: cloud \? activeProject\?\.id \?\? null : null \}\)/)
    expect(page).toMatch(/cloudDeal=\{cloud\}\s+money=\{money\}/)
  })
  it('R.A.B.B.I.T.\'s Control panel asks it for the project it shows, on the cloud only', () => {
    const view = read('../tools/rabbit_v0.1.0/views/ProjectSummaryView.jsx')
    expect(view).toMatch(/const money = useMoneyAccess\(\{ projectId: cloud \? project\?\.id \?\? null : null \}\)/)
    expect(view).toMatch(/<ProjectCommercialFields projectId=\{project\.id\} money=\{money\}/)
  })
})

describe("the client's panel, a listed project whose own gate says no (review round 2)", () => {
  it("reads no deal for it", async () => {
    perms.current = MANAGER
    rabbit.current = { adapterMode: 'supabase', createProject: vi.fn() }
    const fake = world({ money: false })
    fake.world.managerSeats.push('p-acme')
    render(<PipelineDataProvider value={fake}><ClientPanel clientId="c-acme" onClose={() => {}} /></PipelineDataProvider>)
    await screen.findByText('Billboard launch')
    await settle()
    expect(fake.methodsCalled()).toContain('canAccessProjectDeal')
    expect(moneyCalls(fake)).toEqual([])
    expect(screen.queryByText('$80,000')).toBeNull()
  })
})
