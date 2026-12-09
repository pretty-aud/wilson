// =============================================================================
// The Pipeline's stand-in in the dev fixtures (the assistant's track, build 3):
// every call of the cloud module is on it with the same arguments; the seed
// shows the rules the screens are about; each role variant gets the view the
// database would give it; edits stay in memory and are said on the live
// signal. Each rule has its failing control (the test file's CONTROL cases).
// =============================================================================

import { describe, it, expect } from 'vitest'
import { createPipelineData } from '../../pipeline/data/pipelineData'
import { NOT_ALLOWED_WORDS, REFUSED_WORDS } from '../../pipeline/data/errors'
import { buildDevFixtures } from './install'
import { PIPELINE_IDS } from './pipelineFixtures'
import { PROJECT } from './data/project'

const P = PIPELINE_IDS.projects
const C = PIPELINE_IDS.clients
const SALT = PROJECT.id
const GUARD = 'Only an admin of the company or this project\'s manager may change its client or stage.'
const as = (variant = null) => {
  const fx = buildDevFixtures({ variant })
  return { fx, api: fx.pipeline.api, store: fx.store }
}
const tick = () => new Promise((r) => setTimeout(r, 0))

describe('the contract: every call of the cloud module, with the same arguments', () => {
  it('each method the cloud module has is on the stand-in, taking as many arguments', () => {
    const cloud = createPipelineData({ getClient: async () => null })
    const { api } = as()
    for (const [name, fn] of Object.entries(cloud)) {
      expect(typeof api[name], name).toBe('function')
      expect(api[name].length, name).toBe(fn.length)
    }
    expect(Object.keys(api).sort()).toEqual(Object.keys(cloud).sort())
  })
})

describe('the seed shows the rules (admin, the default)', () => {
  it('four clients, seven projects over the five stages and one with none, one with no team', async () => {
    const { api, store } = as()
    expect((await api.listClients()).map((c) => c.name)).toEqual(['Acme', 'Billboard', 'Harbourlight Film Fund', 'Zenith'])
    const staged = store.projects.filter((p) => !p.personal_owner_id && p.sales_stage)
    expect(staged).toHaveLength(7)
    expect(new Set(staged.map((p) => p.sales_stage))).toEqual(new Set(['discovery', 'bidding', 'active', 'delivered', 'cancelled']))
    expect(store.projects.filter((p) => !p.personal_owner_id && !p.deleted_at && !p.sales_stage).map((p) => p.title)).toEqual(['Studio reel'])
    expect(store.projectMembers.some((m) => m.project_id === P.billboardTeaser)).toBe(false)
    expect(store.assets.filter((a) => a.project_id === SALT && a.assignee_id)).toHaveLength(1)
  })

  it('money: one over its bid, award chances on the open bids, payments overdue, invoiced and paid, in two currencies', async () => {
    const { api } = as()
    const deals = await api.listPipelineDeals()
    expect(deals).toHaveLength(7)
    expect(deals.filter((d) => d.actual_budget != null && d.actual_budget > d.bid_budget).map((d) => d.projects.title)).toEqual(['Salt Hours'])
    for (const d of deals.filter((x) => ['discovery', 'bidding'].includes(x.projects.sales_stage))) expect(d.award_chance, d.projects.title).toBeGreaterThan(0)
    expect(new Set(deals.map((d) => d.projects.budget_currency))).toEqual(new Set(['USD', 'EUR']))
    const today = new Date().toISOString().slice(0, 10)
    const pays = await api.listPaymentsFor(Object.values(P).concat(SALT))
    expect(pays.some((p) => p.due < today && !p.paid_on)).toBe(true)
    expect(pays.some((p) => p.invoiced_on && !p.paid_on && p.due >= today)).toBe(true)
    expect(pays.some((p) => p.paid_on)).toBe(true)
  })

  it('links, a saved view, reminders this week (one done), next steps, one quiet project', async () => {
    const { api, fx, store } = as()
    expect(await api.listLinks('client', C.acme)).toHaveLength(1)
    expect(await api.listLinks('project', SALT)).toHaveLength(1)
    expect((await api.listWorkspaceViews('clients')).map((v) => v.name)).toEqual(['By industry'])
    const { reminders, nextSteps } = fx.pipeline.world
    expect(reminders.filter((r) => r.done_at)).toHaveLength(1)
    // 0146: a reminder is about a project or a client, never both.
    expect(reminders.every((r) => (r.project_id == null) !== (r.client_id == null))).toBe(true)
    expect(reminders.every((r) => Math.abs(Date.parse(r.due_at) - Date.now()) < 7 * 86_400_000)).toBe(true)
    expect(nextSteps.map((n) => n.project_id)).toEqual([SALT])
    const quiet = store.projects.filter((p) => p.last_change_at && Date.now() - Date.parse(p.last_change_at) >= 20 * 86_400_000)
    expect(quiet.map((p) => p.title)).toEqual(['Billboard rebrand'])
  })
})

describe('the roles see what the database would let them', () => {
  it('an admin: the Pipeline, every client, every deal', async () => {
    const { api } = as()
    expect(await api.canOpenPipeline()).toBe(true)
    expect(await api.canAccessProjectDeal(P.billboardTeaser)).toBe(true)
    expect(await api.getDeal(SALT)).toMatchObject({ bid_budget: 186000 })
  })

  it('a company manager: the Pipeline; money and clients only of the project they manage', async () => {
    const { api, fx } = as('manager')
    expect(fx.permissions.role).toBe('manager')
    expect(await api.canOpenPipeline()).toBe(true)
    expect((await api.listPipelineDeals()).map((d) => d.project_id)).toEqual([P.acmeLaunch])
    expect(await api.getDeal(SALT)).toBeNull()
    expect(await api.listPayments(SALT)).toEqual([])
    expect((await api.listClients()).map((c) => c.name)).toEqual(['Acme'])
    await expect(api.saveDeal(SALT, { bid_budget: 1 })).rejects.toThrow(NOT_ALLOWED_WORDS)
    await expect(api.setProjectStage(SALT, 'bidding')).rejects.toThrow(GUARD)
    expect(await api.saveDeal(P.acmeLaunch, { bid_budget: 47000 })).toMatchObject({ bid_budget: 47000 })
  })

  it('a basic user: no Pipeline, no money, no client, no stage change', async () => {
    const { api, fx } = as('member')
    expect(fx.permissions.role).toBe('user')
    expect(await api.canOpenPipeline()).toBe(false)
    expect(await api.listMyManagerSeats(fx.permissions.userId, fx.permissions.workspaceId)).toEqual([])
    expect(await api.canAccessProjectDeal(SALT)).toBe(false)
    expect(await api.listPipelineDeals()).toEqual([])
    expect(await api.listClients()).toEqual([])
    await expect(api.setProjectStage(SALT, 'bidding')).rejects.toThrow(GUARD)
    // The project's client and stage are read by everyone who can open it.
    expect(await api.getProjectSales(SALT)).toMatchObject({ client_name: 'Harbourlight Film Fund', sales_stage: 'active' })
  })

  it('a reviewer (`?fixtures=reviewer`): a basic user with a reviewer seat on Salt Hours, no Pipeline, no money', async () => {
    const { api, fx, store } = as('reviewer')
    expect(fx.permissions.role).toBe('user')
    const real = new Set(store.projects.filter((p) => !p.personal_owner_id).map((p) => p.id))
    expect(store.projectMembers.filter((m) => m.user_id === fx.permissions.userId && real.has(m.project_id)).map((m) => [m.project_id, m.project_role])).toEqual([[SALT, 'reviewer']])
    expect(await api.canOpenPipeline()).toBe(false)
    expect(await api.getDeal(SALT)).toBeNull()
  })

  it('only an admin trashes a client, and a client name is taken once in the company', async () => {
    const manager = as('manager').api
    await expect(manager.trashClient(C.acme)).rejects.toThrow(/Only an admin/)
    await expect(manager.createClient({ name: ' zenith ' })).rejects.toThrow(/already exists/)
    const admin = as().api
    await admin.trashClient(C.zenith)
    expect((await admin.listTrashedClients()).map((t) => t.name)).toEqual(['Zenith'])
    await admin.restoreClient(C.zenith)
    expect((await admin.listClients()).some((c) => c.name === 'Zenith')).toBe(true)
  })

  it('a write the rules refuse changes nothing and says so', async () => {
    const { api } = as('member')
    await expect(api.updatePayment('f1c70000-0103-4000-8000-000000000001', { label: 'x' })).rejects.toThrow(REFUSED_WORDS)
  })
})

describe('edits stay in memory and are said on the live signal', () => {
  it('a stage, a deal, a payment and a link: read back as written; each heard as ids only', async () => {
    const { api } = as()
    const heard = []
    const stop = api.subscribePipeline('ws', (e) => heard.push(e))
    await api.setProjectStage(P.studioReel, 'discovery')
    expect(await api.getDeal(P.studioReel)).toMatchObject({ bid_budget: null })
    await api.saveDeal(P.studioReel, { bid_budget: 12000 })
    const pay = await api.addPayment(P.studioReel, { label: 'Deposit', amount: 6000 })
    await api.removePayment(pay.id)
    await api.addLink('project', P.studioReel, { label: 'Cut', url: 'https://docs.example/reel' })
    await tick()
    expect((await api.getProjectSales(P.studioReel)).sales_stage).toBe('discovery')
    expect(await api.getDeal(P.studioReel)).toMatchObject({ bid_budget: 12000 })
    expect(heard.map((e) => `${e.table}:${e.op}`)).toEqual([
      'project_deals:INSERT', 'project_deals:UPDATE', 'project_payments:INSERT', 'project_payments:DELETE', 'project_links:INSERT',
    ])
    expect(heard.every((e) => !('amount' in e) && !('bid_budget' in e))).toBe(true)
    stop()
  })

  it('CONTROL: the rules are the stand-in\'s own, not an open door (the member\'s money read would have answered)', async () => {
    const admin = as().api
    const member = as('member').api
    expect((await admin.listPipelineDeals()).length).toBeGreaterThan(0)
    expect((await member.listPipelineDeals()).length).toBe(0)
  })
})

describe('the database\'s own refusals (review round 1)', () => {
  it('a client this person cannot see is not linked; the trash and its way back say the database\'s sentences', async () => {
    const manager = as('manager')
    await expect(manager.api.setProjectClient(P.acmeLaunch, C.zenith)).rejects.toThrow('That client cannot be linked to this project.')
    expect(manager.fx.pipeline.maySeeClient(C.acme)).toBe(true)
    expect(manager.fx.pipeline.maySeeClient(C.zenith)).toBe(false)
    await expect(manager.api.restoreClient(C.zenith)).rejects.toThrow('Only an admin of the company can take a client out of the Trash.')
    const admin = as().api
    await admin.trashClient(C.zenith)
    await expect(admin.trashClient(C.zenith)).rejects.toThrow('That client is not in the company, or is already in the Trash.')
  })

  it('the one-time button links exact spellings and leaves another spelling to link by hand', async () => {
    const { api, store } = as()
    store.projects.find((p) => p.id === P.studioReel).client_name = 'acme'
    const lone = { ...store.projects.find((p) => p.id === P.studioReel), id: 'f1c70000-0003-4000-8000-000000000199', title: 'Night shoot', client_name: 'Acme Outdoor' }
    store.projects.push(lone)
    const answer = await api.clientsFromProjectNames()
    expect(answer).toEqual({ created: 1, linked: 1, toLinkByHand: [{ name: 'acme', projects: 1 }] })
    expect(store.projects.find((p) => p.id === lone.id).client_id).toBeTruthy()
    expect(store.projects.find((p) => p.id === P.studioReel).client_id).toBeNull()
  })
})

describe('each client\'s projects for a person who is not an admin (her answer)', () => {
  it('the manager lists and counts only Acme\'s project they manage, though they can open the other', async () => {
    const { api, fx } = as('manager')
    const seats = await api.listMyManagerSeats(fx.permissions.userId, fx.permissions.workspaceId)
    expect(seats).toContain(P.acmeLaunch)
    expect(seats).not.toContain(P.acmeStorefront)
    expect(await api.getProjectSales(P.acmeStorefront)).not.toBeNull()
    expect((await api.listClientProjects(C.acme, seats)).map((p) => p.id)).toEqual([P.acmeLaunch])
    expect((await api.countClientProjects(seats))[C.acme]).toBe(1)
    // Asked without a list (what an admin asks): every one this person can open.
    expect((await api.listClientProjects(C.acme)).map((p) => p.id).sort()).toEqual([P.acmeLaunch, P.acmeStorefront].sort())
  })
})

describe("the person's reminders, as the database lets them read them (0146)", () => {
  it("the admin reads all three; the manager not the one about Zenith, a client they cannot see", () => {
    expect(as().fx.pipeline.world.reminders).toHaveLength(3)
    const bodies = as("manager").fx.pipeline.world.reminders.map((r) => r.body)
    expect(bodies).not.toContain("Send Zenith the final invoice")
    expect(bodies).toContain("Call Sam at Acme about the storefront bid")
  })
})

describe("the database's codes, and the one-time button's own rules (review round 2)", () => {
  it("each refusal carries the database's code", async () => {
    const manager = as("manager")
    await expect(manager.api.setProjectClient(P.acmeLaunch, C.zenith)).rejects.toMatchObject({ code: "42501" })
    await expect(manager.api.restoreClient(C.zenith)).rejects.toMatchObject({ code: "42501" })
    await expect(manager.api.clientsFromProjectNames()).rejects.toMatchObject({ code: "42501", message: "Only an admin of the company can make client records from the projects' names." })
    const admin = as().api
    await admin.trashClient(C.zenith)
    await expect(admin.trashClient(C.zenith)).rejects.toMatchObject({ code: "22023" })
  })

  it("the spelling most projects use, a private project left alone, another spacing left to link by hand", async () => {
    const { api, store, fx } = as()
    const base = store.projects.find((p) => p.id === P.studioReel)
    const mk = (n, name, extra = {}) => ({ ...base, id: "f1c70000-0003-4000-8000-0000000002" + String(n).padStart(2, "0"), title: "Nova " + n, client_id: null, client_name: name, is_private: false, ...extra })
    store.projects.push(mk(1, "Nova"), mk(2, "NOVA"), mk(3, "NOVA"), mk(4, "NOVA "), mk(5, "Nova", { is_private: true }))
    const answer = await api.clientsFromProjectNames()
    expect(answer.created).toBe(1)
    expect(answer.linked).toBe(2)
    expect(fx.pipeline.world.clients.some((c) => c.name === "NOVA" && !c.deleted_at)).toBe(true)
    expect(answer.toLinkByHand).toEqual([{ name: "NOVA ", projects: 1 }, { name: "Nova", projects: 1 }])
    expect(store.projects.find((p) => p.title === "Nova 5").client_id).toBeNull()
  })
})
