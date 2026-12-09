// =============================================================================
// The Pipeline's data module over a recording stand-in for the cloud client:
// what each request sends (only its own keys, never the database's columns),
// and how each refusal reads (an update that changed no row is `refused`; a
// table the server does not have is "not on this server yet"; a guarded
// column's sentence is the database's own; a name taken is said in words).
// =============================================================================

import { describe, it, expect } from 'vitest'
import { createPipelineData, CLIENT_SELECT, DEAL_SELECT, DUPLICATE_NEW_CLIENT_WORDS, DUPLICATE_CLIENT_WORDS, MONEY_METHODS, PIPELINE_DATA_METHODS } from './pipelineData'
import { PIPELINE_UNAVAILABLE_WORDS, REFUSED_WORDS, NOT_ALLOWED_WORDS, SIGNED_OUT_WORDS } from './errors'
import { createFakePipelineData } from './fakePipelineData'

/** A client that records every query and answers each with `answer(query)`. */
function recording(answer = () => ({ data: [], error: null })) {
  const log = []
  const thenable = (q) => ({ then: (res, rej) => Promise.resolve(answer(q, log)).then(res, rej) })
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

  it('the deal: an upsert on the project, with only the deal\'s numbers', async () => {
    const { data, log } = recording(() => ({ data: [{ id: 'd1', project_id: 'p1', bid_budget: 80000 }], error: null }))
    await data.saveDeal('p1', { bid_budget: 80000 })
    expect(log[0].table).toBe('project_deals')
    expect(op(log[0], 'upsert').slice(1)).toEqual([{ project_id: 'p1', bid_budget: 80000 }, { onConflict: 'project_id' }])
    expect(op(log[0], 'select')[1]).toBe(DEAL_SELECT)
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
