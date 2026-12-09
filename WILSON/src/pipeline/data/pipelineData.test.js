// =============================================================================
// The Pipeline's data module over a recording stand-in for the cloud client:
// what each request sends (only its own keys, never the database's columns),
// and how each refusal reads (an update that changed no row is `refused`; a
// table the server does not have is "not on this server yet"; a guarded
// column's sentence is the database's own; a name taken is said in words).
// =============================================================================

import { describe, it, expect } from 'vitest'
import { readFileSync, readdirSync, statSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createPipelineData, CLIENT_SELECT, DEAL_SELECT, DUPLICATE_NEW_CLIENT_WORDS, DUPLICATE_CLIENT_WORDS, MONEY_METHODS, PIPELINE_DATA_METHODS } from './pipelineData'
import { PIPELINE_UNAVAILABLE_WORDS, REFUSED_WORDS, NOT_ALLOWED_WORDS, SIGNED_OUT_WORDS } from './errors'
import { createFakePipelineData } from './fakePipelineData'

// What the database answers an upsert on a deal, every time: 0143 grants
// UPDATE on the three figures only, and PostgREST's upsert also sets
// project_id. So a deal saved in these tests proves no upsert was sent.
const DEAL_UPSERT_REFUSED = { data: null, error: { code: '42501', message: 'permission denied for table project_deals' } }
const refusesDealUpsert = (q) => q.table === 'project_deals' && q.ops.some(o => o[0] === 'upsert')

/** A client that records every query and answers each with `answer(query)`. */
function recording(answer = () => ({ data: [], error: null })) {
  const log = []
  const thenable = (q) => ({ then: (res, rej) => Promise.resolve(refusesDealUpsert(q) ? DEAL_UPSERT_REFUSED : answer(q, log)).then(res, rej) })
  const client = {
    from(table) {
      const q = { table, ops: [] }
      log.push(q)
      const chain = new Proxy({}, {
        get(_, prop) {
          if (prop === 'then') return thenable(q).then
          return (...args) => { q.ops.push([prop, ...args]); return chain }
        },
      })
      return chain
    },
    rpc(name, args) {
      const q = { rpc: name, args, ops: [] }
      log.push(q)
      return thenable(q)
    },
  }
  return { data: createPipelineData({ getClient: async () => client }), log }
}
const op = (q, name) => q.ops.find(o => o[0] === name)

describe('what a request sends', () => {
  it('a new client: its name trimmed, its own fields, nothing of the database\'s', async () => {
    const { data, log } = recording(() => ({ data: [{ id: 'c1', name: 'Acme' }], error: null }))
    await data.createClient({ name: '  Acme ', industry: 'Media' })
    expect(log[0].table).toBe('clients')
    expect(op(log[0], 'insert')[1]).toEqual({ name: 'Acme', industry: 'Media' })
    expect(op(log[0], 'select')[1]).toBe(CLIENT_SELECT)
  })

  it('a key this request does not save is refused out loud, and nothing is sent', async () => {
    const { data, log } = recording()
    for (const forbidden of ['workspace_id', 'created_by', 'revision', 'deleted_at', 'budget_total']) {
      await expect(data.createClient({ name: 'Acme', [forbidden]: 'x' })).rejects.toMatchObject({ code: 'pipeline_field_unknown' })
      await expect(data.saveDeal('p1', { [forbidden]: 1 })).rejects.toMatchObject({ code: 'pipeline_field_unknown' })
    }
    expect(log).toEqual([])
  })

  // The database grants UPDATE on the three figures only. PostgREST's upsert
  // also sets project_id (ON CONFLICT ... DO UPDATE SET project_id = ...), so
  // an upsert is refused every time: the deal is updated, or else inserted.
  it('the deal: the figures updated on the project\'s row, and nothing else sent', async () => {
    const { data, log } = recording(() => ({ data: [{ id: 'd1', project_id: 'p1', bid_budget: 80000 }], error: null }))
    await data.saveDeal('p1', { bid_budget: 80000 })
    expect(log).toHaveLength(1)
    expect(log[0].table).toBe('project_deals')
    expect(op(log[0], 'update')[1]).toEqual({ bid_budget: 80000 })
    expect(op(log[0], 'eq').slice(1)).toEqual(['project_id', 'p1'])
    expect(op(log[0], 'select')[1]).toBe(DEAL_SELECT)
    expect(log.some(q => op(q, 'upsert'))).toBe(false)
  })

  it('a project with no deal row yet: the update changes nothing, so the row is inserted with its project', async () => {
    const { data, log } = recording((q) => (op(q, 'insert') ? { data: [{ id: 'd1', project_id: 'p1', bid_budget: 80000 }], error: null } : { data: [], error: null }))
    expect(await data.saveDeal('p1', { bid_budget: 80000 })).toMatchObject({ id: 'd1' })
    expect(log.map(q => (op(q, 'update') ? 'update' : op(q, 'insert') ? 'insert' : '?'))).toEqual(['update', 'insert'])
    expect(op(log[1], 'insert')[1]).toEqual({ project_id: 'p1', bid_budget: 80000 })
    expect(log.some(q => op(q, 'upsert'))).toBe(false)
  })

  it('a row made meanwhile (the insert meets it): the figures are updated on it once more', async () => {
    let updates = 0
    const { data, log } = recording((q) => {
      if (op(q, 'insert')) return { data: null, error: { code: '23505', message: 'duplicate key value violates unique constraint "project_deals_project_id_key"' } }
      updates += 1
      return { data: updates === 1 ? [] : [{ id: 'd0', project_id: 'p1', bid_budget: 80000 }], error: null }
    })
    expect(await data.saveDeal('p1', { bid_budget: 80000 })).toMatchObject({ id: 'd0' })
    expect(log.map(q => (op(q, 'update') ? 'update' : 'insert'))).toEqual(['update', 'insert', 'update'])
  })

  it('a refused deal says so: the insert\'s refusal, or no row changed at all', async () => {
    const refusedInsert = recording((q) => (op(q, 'insert') ? { data: null, error: { code: '42501', message: 'new row violates row-level security policy for table "project_deals"' } } : { data: [], error: null }))
    await expect(refusedInsert.data.saveDeal('p1', { bid_budget: 1 })).rejects.toThrow(NOT_ALLOWED_WORDS)
    const nothing = recording((q) => (op(q, 'insert') ? { data: null, error: { code: '23505', message: 'duplicate key' } } : { data: [], error: null }))
    await expect(nothing.data.saveDeal('p1', { bid_budget: 1 })).rejects.toThrow(REFUSED_WORDS)
  })

  it('no file under src writes a deal with an upsert: the database refuses it every time', () => {
    const src = join(dirname(fileURLToPath(import.meta.url)), '..', '..')
    const files = []
    const walk = (dir) => {
      for (const name of readdirSync(dir)) {
        const path = join(dir, name)
        if (statSync(path).isDirectory()) walk(path)
        else if (/\.(jsx?|tsx?)$/.test(name) && !/\.test\./.test(name)) files.push(path)
      }
    }
    walk(src)
    expect(files.length).toBeGreaterThan(100)
    const upserting = files.filter(path => {
      const text = readFileSync(path, 'utf8')
      return text.includes('project_deals') && /\.upsert\(/.test(text)
    })
    expect(upserting).toEqual([])
  })

  it('manager seats are counted as the Pipeline\'s gate counts them: this company, no personal space, nothing in the trash', async () => {
    const { data, log } = recording(() => ({ data: [{ project_id: 'p1' }], error: null }))
    expect(await data.listMyManagerSeats('u1', 'ws1')).toEqual(['p1'])
    const q = log[0]
    expect(q.table).toBe('project_members')
    const filters = q.ops.filter(o => o[0] === 'eq' || o[0] === 'is').map(o => o.slice(0, 3))
    expect(filters).toEqual([
      ['eq', 'user_id', 'u1'], ['eq', 'project_role', 'manager'], ['eq', 'projects.workspace_id', 'ws1'],
      ['is', 'projects.personal_owner_id', null], ['is', 'projects.deleted_at', null],
    ])
    // The filters on projects work only through an inner join on them.
    expect(op(q, 'select')[1]).toContain('projects!inner(')
    expect(await data.listMyManagerSeats('u1', null)).toEqual([])
    expect(log).toHaveLength(1)
  })

  it('many projects\' deals and payments: their ids in batches of 100, so no request\'s address grows past a gateway\'s', async () => {
    const ids = Array.from({ length: 450 }, (_, i) => `p${i}`)
    const { data, log } = recording(() => ({ data: [], error: null }))
    await data.listPaymentsFor(ids)
    await data.listDealsFor([...ids, 'p0', null])
    const sizes = log.map(q => [q.table, op(q, 'in')[2].length])
    expect(sizes).toEqual([
      ['project_payments', 100], ['project_payments', 100], ['project_payments', 100], ['project_payments', 100], ['project_payments', 50],
      ['project_deals', 100], ['project_deals', 100], ['project_deals', 100], ['project_deals', 100], ['project_deals', 50],
    ])
    expect(await data.listDealsFor([])).toEqual([])
  })

  it('one live channel per company, shared by every listener; the last one to stop closes it', async () => {
    const handlers = {}
    const made = []
    const removed = []
    const channel = { on: (type, { event }, fn) => { handlers[event] = fn; return channel }, subscribe: () => channel, unsubscribe: () => {} }
    const client = { realtime: { setAuth: async () => {} }, channel: (topic) => { made.push(topic); return channel }, removeChannel: (c) => removed.push(c) }
    const data = createPipelineData({ getClient: async () => client })
    const a = []
    const b = []
    const stopA = data.subscribePipeline('ws1', (e) => a.push(e))
    const stopB = data.subscribePipeline('ws1', (e) => b.push(e))
    await new Promise((r) => setTimeout(r, 0))
    expect(made).toEqual(['rabbit:pipeline:ws1'])
    const deal = { payload: { table: 'project_deals', operation: 'UPDATE', record: { id: 'd1', project_id: 'p1' } } }
    handlers.UPDATE(deal)
    expect([a.length, b.length]).toEqual([1, 1])
    expect(a[0]).toEqual({ table: 'project_deals', op: 'UPDATE', id: 'd1', clientId: null, projectId: 'p1' })
    stopA()
    expect(removed).toEqual([])
    handlers.UPDATE(deal)
    expect([a.length, b.length]).toEqual([1, 2])
    stopB()
    expect(removed).toHaveLength(1)
  })

  it('a list longer than one answer is read whole, a page at a time, in one order', async () => {
    const page = (from) => Array.from({ length: from === 0 ? 1000 : 3 }, (_, i) => ({ id: `p${from + i}`, client_id: 'c1' }))
    const { data, log } = recording((q) => ({ data: page(op(q, 'range')[1]), error: null }))
    expect(await data.countClientProjects()).toEqual({ c1: 1003 })
    expect(log.map(q => op(q, 'range').slice(1))).toEqual([[0, 999], [1000, 1999]])
    expect(log.every(q => op(q, 'order')[1] === 'id')).toBe(true)
  })

  it('a project\'s client and stage: one column each, on that project', async () => {
    const { data, log } = recording(() => ({ data: [{ id: 'p1' }], error: null }))
    await data.setProjectClient('p1', 'c1')
    await data.setProjectStage('p1', 'bidding')
    await data.setProjectStage('p1', null)
    expect(log.map(q => op(q, 'update')[1])).toEqual([{ client_id: 'c1' }, { sales_stage: 'bidding' }, { sales_stage: null }])
    expect(log.every(q => q.table === 'projects' && op(q, 'eq')[1] === 'id' && op(q, 'eq')[2] === 'p1')).toBe(true)
    await expect(data.setProjectStage('p1', 'won')).rejects.toThrow('won is not a stage.')
  })

  it('a link must say whose it is; a payment carries its project', async () => {
    const { data, log } = recording(() => ({ data: [{ id: 'x' }], error: null }))
    await data.addLink('project', 'p1', { label: 'Brief', url: 'https://example.com/brief' })
    await data.addPayment('p1', { label: 'Deposit', amount: 20000, due: '2026-01-15' })
    expect(log[0].table).toBe('project_links')
    expect(op(log[0], 'insert')[1]).toEqual({ project_id: 'p1', label: 'Brief', url: 'https://example.com/brief' })
    expect(op(log[1], 'insert')[1]).toEqual({ project_id: 'p1', label: 'Deposit', amount: 20000, due: '2026-01-15' })
    await expect(data.addLink('team', 'p1', { url: 'https://x' })).rejects.toThrow('team has no links.')
  })

  it('no project ids, no request', async () => {
    const { data, log } = recording()
    expect(await data.listDealsFor([])).toEqual([])
    expect(await data.listPaymentsFor([null])).toEqual([])
    expect(log).toEqual([])
  })
})

describe('how a refusal reads', () => {
  it('an update that changed no row is refused, in words', async () => {
    const { data } = recording(() => ({ data: [], error: null }))
    await expect(data.updateClient('c1', { poc_name: 'Dana' })).rejects.toMatchObject({ code: 'refused', message: REFUSED_WORDS })
    await expect(data.removePayment('pay1')).rejects.toMatchObject({ code: 'refused' })
    await expect(data.setProjectStage('p1', 'active')).rejects.toMatchObject({ code: 'refused' })
  })

  it('a table, column or function the server does not have yet: not on this server yet', async () => {
    for (const code of ['42P01', 'PGRST205', 'PGRST202', '42703', '42883', 'PGRST204']) {
      const { data } = recording(() => ({ data: null, error: { code, message: 'missing' } }))
      await expect(data.listClients()).rejects.toMatchObject({ code: 'pipeline_unavailable', message: PIPELINE_UNAVAILABLE_WORDS })
    }
  })

  it('a client\'s name taken: the words to say, new or renamed', async () => {
    const { data } = recording(() => ({ data: null, error: { code: '23505', message: 'duplicate key value violates unique constraint' } }))
    await expect(data.createClient({ name: 'Acme' })).rejects.toMatchObject({ code: '23505', message: DUPLICATE_NEW_CLIENT_WORDS })
    await expect(data.updateClient('c1', { name: 'Acme' })).rejects.toMatchObject({ message: DUPLICATE_CLIENT_WORDS })
  })

  it('a guarded column: the database\'s own sentence; row security\'s own words are not for people', async () => {
    const sentence = 'Only an admin of the company or this project\'s manager may change its client or stage.'
    let { data } = recording(() => ({ data: null, error: { code: '42501', message: sentence } }))
    await expect(data.setProjectClient('p1', 'c1')).rejects.toMatchObject({ message: sentence })
    ;({ data } = recording(() => ({ data: null, error: { code: '42501', message: 'new row violates row-level security policy for table "clients"' } })))
    await expect(data.createClient({ name: 'Acme' })).rejects.toMatchObject({ message: NOT_ALLOWED_WORDS })
  })

  it('signed out: every call says so', async () => {
    const data = createPipelineData({ getClient: async () => null })
    await expect(data.listClients()).rejects.toMatchObject({ code: 'signed_out', message: SIGNED_OUT_WORDS })
  })

  it('a gate answers only true as yes', async () => {
    for (const [answer, expected] of [[true, true], [false, false], [null, false], ['true', false]]) {
      const { data } = recording(() => ({ data: answer, error: null }))
      expect(await data.canOpenPipeline()).toBe(expected)
      expect(await data.canAccessProjectDeal('p1')).toBe(expected)
    }
    const { data, log } = recording(() => ({ data: true, error: null }))
    expect(await data.canAccessProjectDeal(null)).toBe(false)
    expect(log).toEqual([])
  })
})

describe('saved views: a save only over the revision it began from', () => {
  const view = { id: 'v1', table_key: 'clients', name: 'By industry', revision: 6, config: {} }
  it('saved; changed by someone; gone; dropped by the rules', async () => {
    const cases = [
      [[[view], null], 'saved'],
      [[[], { ...view, revision: 7 }], 'changed'],
      [[[], null], 'deleted'],
      [[[], view], 'filtered'],
    ]
    for (const [[written, now], status] of cases) {
      const { data, log } = recording((q) => (op(q, 'update') ? { data: written, error: null } : { data: now, error: null }))
      const res = await data.updateWorkspaceView('v1', { config: { sorts: [] } }, { expectRevision: 6 })
      expect(res.status).toBe(status)
      expect(log[0].ops.filter(o => o[0] === 'eq').map(o => o.slice(1))).toEqual([['id', 'v1'], ['revision', 6]])
    }
  })
  it('only the workspace tables with views', async () => {
    const { data } = recording()
    await expect(data.listWorkspaceViews('tasks')).rejects.toMatchObject({ code: 'table_view_invalid' })
    await expect(data.addWorkspaceView({ id: 'v', table_key: 'shots', name: 'x', position: 0, config: {} })).rejects.toMatchObject({ code: 'table_view_invalid' })
  })
})

describe('the one-time button\'s answer', () => {
  it('is read as created, linked and the names to link by hand', async () => {
    const { data } = recording(() => ({ data: { created: 3, linked: 7, to_link_by_hand: [{ name: 'ACME', projects: 2 }, { bad: 1 }] }, error: null }))
    expect(await data.clientsFromProjectNames()).toEqual({ created: 3, linked: 7, toLinkByHand: [{ name: 'ACME', projects: 2 }] })
  })
})

describe('the fake answers to the same names', () => {
  it('every method of the module, and the money ones are among them', () => {
    const fake = createFakePipelineData()
    const real = createPipelineData({ getClient: async () => null })
    expect(Object.keys(real).sort()).toEqual([...PIPELINE_DATA_METHODS].sort())
    for (const m of PIPELINE_DATA_METHODS) expect(typeof fake[m], m).toBe('function')
    for (const m of MONEY_METHODS) expect(PIPELINE_DATA_METHODS).toContain(m)
  })
})

describe('one live channel per company (review round 1)', () => {
  it('the same function subscribed twice holds two places: stopping one keeps the other', async () => {
    const handlers = {}
    const channel = { on: (type, { event }, fn) => { handlers[event] = fn; return channel }, subscribe: () => channel, unsubscribe: () => {} }
    const client = { realtime: { setAuth: async () => {} }, channel: () => channel, removeChannel: () => {} }
    const data = createPipelineData({ getClient: async () => client })
    const heard = []
    const hear = (e) => heard.push(e)
    const stopOne = data.subscribePipeline('ws1', hear)
    data.subscribePipeline('ws1', hear)
    await new Promise((r) => setTimeout(r, 0))
    stopOne()
    handlers.INSERT({ payload: { table: 'clients', operation: 'INSERT', record: { id: 'c1' } } })
    expect(heard).toHaveLength(1)
  })
})

describe('a client\'s projects, kept to the ones given (her answer: a non-admin sees the projects they manage)', () => {
  it('lists and counts only the given projects; none given, every one; an empty list asks nothing', async () => {
    const { data, log } = recording(() => ({ data: [{ id: 'p1', client_id: 'c1', title: 'A' }, { id: 'p2', client_id: 'c1', title: 'B' }], error: null }))
    expect(await data.countClientProjects(['p1'])).toEqual({ c1: 1 })
    expect(await data.countClientProjects()).toEqual({ c1: 2 })
    expect((await data.listClientProjects('c1', ['p2'])).map((p) => p.id)).toEqual(['p2'])
    expect((await data.listClientProjects('c1')).map((p) => p.id)).toEqual(['p1', 'p2'])
    const asked = log.length
    expect(await data.countClientProjects([])).toEqual({})
    expect(await data.listClientProjects('c1', [])).toEqual([])
    expect(log.length).toBe(asked)
  })
})

describe("a company's live channel, stopped and started again at once (review round 2)", () => {
  it("a start right after the last stop waits until the old channel is gone, then joins a new one", async () => {
    const made = []
    let answerLeave = null
    const client = {
      realtime: { setAuth: async () => {} },
      list: [],
      channel(topic) {
        // As the realtime client does: the same topic hands back the channel it still holds.
        const held = client.list.find((c) => c.topic === topic)
        if (held) return held
        const c = { topic, joins: 0, leaving: false, on: () => c, subscribe: () => { if (!c.leaving) c.joins += 1; return c }, unsubscribe: () => { c.leaving = true } }
        client.list.push(c)
        made.push(c)
        return c
      },
      removeChannel(c) {
        c.leaving = true
        return new Promise((resolve) => { answerLeave = () => { client.list = client.list.filter((x) => x !== c); resolve('ok') } })
      },
    }
    const data = createPipelineData({ getClient: async () => client })
    const stopFirst = data.subscribePipeline('ws1', () => {})
    await new Promise((r) => setTimeout(r, 0))
    expect(made).toHaveLength(1)
    stopFirst()
    data.subscribePipeline('ws1', () => {})
    await new Promise((r) => setTimeout(r, 0))
    expect(made).toHaveLength(1)
    answerLeave()
    await new Promise((r) => setTimeout(r, 0))
    expect(made).toHaveLength(2)
    expect(made[1].joins).toBe(1)
  })

  it("one listener that fails does not stop the others hearing the event", async () => {
    const handlers = {}
    const channel = { on: (type, { event }, fn) => { handlers[event] = fn; return channel }, subscribe: () => channel, unsubscribe: () => {} }
    const client = { realtime: { setAuth: async () => {} }, channel: () => channel, removeChannel: () => {} }
    const data = createPipelineData({ getClient: async () => client })
    const heard = []
    data.subscribePipeline('ws1', () => { throw new Error('a broken listener') })
    data.subscribePipeline('ws1', (e) => heard.push(e))
    await new Promise((r) => setTimeout(r, 0))
    handlers.INSERT({ payload: { table: 'clients', operation: 'INSERT', record: { id: 'c1' } } })
    expect(heard).toHaveLength(1)
  })

  it("manager seats are read every page, in one order", async () => {
    const page = (from) => Array.from({ length: from === 0 ? 1000 : 2 }, (_, i) => ({ project_id: 'p' + (from + i) }))
    const { data, log } = recording((q) => ({ data: page(op(q, 'range')[1]), error: null }))
    expect(await data.listMyManagerSeats('u1', 'ws1')).toHaveLength(1002)
    expect(log.map((q) => op(q, 'range').slice(1))).toEqual([[0, 999], [1000, 1999]])
    expect(log.every((q) => op(q, 'order')[1] === 'project_id')).toBe(true)
  })
})
