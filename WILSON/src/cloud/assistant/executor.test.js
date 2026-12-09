// =============================================================================
// executor.test.js: the assistant's tools, run as each person of the role
// table, in each place, on the in-memory WILSON (fakeWorld.js). No model call,
// no network, no database server.
//
// The leak sweep runs every read tool as every person in every place and
// looks for each poison marker in everything the tools hand the model.
// =============================================================================

import { describe, it, expect, beforeEach } from 'vitest'
import { runTool } from '../../../supabase/functions/_shared/assistant/tools.ts'
import { newState, loadPending, dropEarlierPending } from '../../../supabase/functions/_shared/assistant/state.ts'
import { undoTurn } from '../../../supabase/functions/_shared/assistant/history.ts'
import { forgetProbes, writeDeal } from '../../../supabase/functions/_shared/assistant/items.ts'
import { DbRefused } from '../../../supabase/functions/_shared/assistant/door.ts'
import { ALL_OFF } from '../../../supabase/functions/_shared/assistant/rules.ts'
import { makeWorld, personDb, whoOf, newId, P, IDS, POISON, ALL_ON } from './fakeWorld.js'

const PLACES = {
  app: { kind: 'app' },
  dm: { kind: 'dm' },
  leadsOpen: { kind: 'leads', open: true },
  leadsClosed: { kind: 'leads', open: false },
  channel: { kind: 'channel', projects: [IDS.billboard], clients: [] },
  unlinked: { kind: 'unlinked' },
}

/** A turn's context for a person in a place, on a world. */
function turn(world, user, place = PLACES.app, more = {}) {
  const who = whoOf(user, place, more.who)
  const db = personDb(world, who, more.db)
  const ctx = { who, db, switches: more.switches ?? ALL_ON, state: newState(more.historyTurns ?? []), now: () => more.now ?? new Date('2026-12-09T10:00:00Z'), pipeline: more.pipeline }
  // As runTurn does: the conversation's earlier requests are loaded when the turn starts, used up when it ends.
  let started = false
  const call = async (name, input = {}) => {
    if (!started) { started = true; await loadPending(ctx) }
    return runTool(ctx, name, input, { extra: [], turnFiles: more.turnFiles ?? [] })
  }
  const end = async () => { if (!started) { started = true; await loadPending(ctx) } await dropEarlierPending(ctx) }
  return { who, db, ctx, call, end }
}

let world
beforeEach(() => {
  forgetProbes()
  world = makeWorld()
})

// ── The leak sweep ─────────────────────────────────────────────────────────

const READS = [
  ['get_item', { kind: 'projects', id: IDS.billboard }],
  ['list_items', { kind: 'projects' }],
  ['list_items', { kind: 'tasks', project: IDS.billboard }],
  ['get_item', { kind: 'tasks', id: IDS.tSam }],
  ['get_item', { kind: 'tasks', id: IDS.tMax }],
  ['get_item', { kind: 'assets', id: IDS.aNone }],
  ['list_items', { kind: 'payments', project: IDS.billboard }],
  ['list_items', { kind: 'clients' }],
  ['get_item', { kind: 'clients', id: IDS.client }],
  ['shared_notes', { page: 'project', id: IDS.billboard, which: 'shared', action: 'read' }],
  ['shared_notes', { page: 'project', id: IDS.billboard, which: 'memory', action: 'read' }],
  ['my_notes', { project: IDS.billboard, action: 'read' }],
  ['history', { project: IDS.billboard }],
  ['list_items', { kind: 'people', project: IDS.billboard }],
  ['list_items', { kind: 'lessons', text: 'bake a texture' }],
]

const fakePipeline = (input) => ({ today: '2026-12-09', currencies: ['USD'], headline: { bidPipeline: input.deals.map((d) => ({ currency: 'USD', amount: d.bid_budget })) }, quiet: null, nextSteps: [] })

async function everything(user, placeName, switches = ALL_ON) {
  const { call } = turn(world, user, PLACES[placeName], { switches, pipeline: fakePipeline })
  const out = []
  for (const [name, input] of READS) out.push(JSON.stringify(await call(name, input)))
  out.push(JSON.stringify(await call('sales_overview', {})))
  return out.join('\n')
}

const MONEY_AUDIENCE = new Set([P.kim, P.dana, P.pat])
const PRIVATE_PLACES = new Set(['app', 'dm', 'leadsOpen'])

describe('the leak sweep: no marker reaches a person or a place that may not have it', () => {
  const people = Object.entries(P)
  for (const placeName of Object.keys(PLACES)) {
    for (const [name, user] of people) {
      it(`${name} in ${placeName}`, async () => {
        const text = await everything(user, placeName)
        const money = MONEY_AUDIENCE.has(user) && PRIVATE_PLACES.has(placeName)
        for (const marker of [POISON.bid, POISON.actual, POISON.payment, POISON.bidDays, POISON.loggedDays]) {
          if (!money) expect(text.includes(String(marker)), `${name} in ${placeName} must not hear ${marker}`).toBe(false)
        }
        for (const marker of [POISON.shared, POISON.memory]) {
          if (!money) expect(text.includes(marker), `${name} in ${placeName} must not hear ${marker}`).toBe(false)
        }
        if (!(user === P.sam && (placeName === 'app' || placeName === 'dm'))) expect(text.includes(POISON.personalSam), `${name}/${placeName}: Sam's page`).toBe(false)
        if (!(user === P.kim && (placeName === 'app' || placeName === 'dm'))) expect(text.includes(POISON.personalKim), `${name}/${placeName}: Kim's page`).toBe(false)
        const clientAudience = [P.kim, P.dana, P.pat].includes(user) && PRIVATE_PLACES.has(placeName)
        if (!clientAudience) expect(text.includes(POISON.clientEmail), `${name}/${placeName}: the client's contact`).toBe(false)
        if ([P.sam].includes(user)) expect(text.includes(POISON.detail), `${name}/${placeName}: free text of things not theirs`).toBe(false)
        if (user === P.oli) for (const word of ['Billboard', 'Rigging', 'Hero Car']) expect(text.includes(word), `another company: ${word}`).toBe(false)
      })
    }
  }

  it('the money audience does hear money in a private place (the sweep is not vacuous)', async () => {
    const text = await everything(P.pat, 'app')
    expect(text).toContain(String(POISON.bid))
    expect(text).toContain(String(POISON.payment))
    expect(text).toContain(POISON.shared)
    expect(text).toContain(String(POISON.bidDays))
  })

  it('with the money switch off, nobody hears money, the money audience included', async () => {
    for (const user of [P.kim, P.dana, P.pat]) {
      const text = await everything(user, 'app', { ...ALL_ON, allow_money: false })
      for (const marker of [POISON.bid, POISON.actual, POISON.payment, POISON.bidDays]) expect(text.includes(String(marker)), `${user} ${marker}`).toBe(false)
    }
  })

  it('with the notes switch off, nobody hears shared notes', async () => {
    const text = await everything(P.kim, 'app', { ...ALL_ON, allow_notes: false })
    expect(text.includes(POISON.shared)).toBe(false)
    expect(text.includes(POISON.memory)).toBe(false)
  })

  it('a leads channel that is not open shows no client name, even to an admin', async () => {
    const { call } = turn(world, P.kim, PLACES.leadsClosed)
    const project = JSON.stringify(await call('get_item', { kind: 'projects', id: IDS.billboard }))
    expect(project).not.toContain('Acme')
    expect(await call('list_items', { kind: 'clients' })).toMatchObject({ refused: 'not_here' })
  })

  it('a field the person may not hear is never even selected from the database', async () => {
    const { db, call } = turn(world, P.lee, PLACES.app)
    await call('get_item', { kind: 'tasks', id: IDS.tSam })
    await call('get_item', { kind: 'projects', id: IDS.billboard })
    const selected = db.log.filter(([op]) => op === 'select').flatMap(([, , q]) => q.columns)
    for (const col of ['bid_days', 'logged_days', 'bid_budget', 'actual_budget', 'budget_total']) expect(selected, col).not.toContain(col)
  })
})

// ── Writing ────────────────────────────────────────────────────────────────

describe('writing as each person', () => {
  it('a basic user changes the status of their own task, and history says it was the assistant, for them, in this turn', async () => {
    const { who, call } = turn(world, P.sam)
    const r = await call('update_item', { kind: 'tasks', id: IDS.tSam, fields: { status: 'pending_review' } })
    expect(r).toMatchObject({ updated: { kind: 'tasks', fields: ['status'] } })
    const h = world.tables.edit_history.at(-1)
    expect(h).toMatchObject({ actor_user_id: P.sam, via: 'assistant', turn_id: who.turn, entity_id: IDS.tSam })
  })

  it('a basic user cannot change someone else\'s task, nor the dates of their own', async () => {
    const { call } = turn(world, P.sam)
    expect(await call('update_item', { kind: 'tasks', id: IDS.tMax, fields: { status: 'final' } })).toMatchObject({ refused: 'not_yours' })
    expect(await call('update_item', { kind: 'tasks', id: IDS.tSam, fields: { end_date: '2027-01-01' } })).toMatchObject({ refused: 'not_allowed' })
    expect(world.tables.tasks.find((t) => t.id === IDS.tMax).status).toBe('in_progress')
  })

  it('a basic user creates nothing but a link on their own task', async () => {
    const { call } = turn(world, P.sam)
    expect(await call('create_item', { kind: 'assets', project: IDS.billboard, fields: { name: 'Prop' } })).toMatchObject({ refused: 'not_allowed' })
    expect(await call('create_item', { kind: 'task_links', parent: IDS.tSam, fields: { url: 'https://example.com/a', label: 'Ref' } })).toMatchObject({ created: { kind: 'task_links' } })
    expect(await call('create_item', { kind: 'task_links', parent: IDS.tMax, fields: { url: 'https://example.com/b' } })).toMatchObject({ refused: 'not_yours' })
  })

  it('a basic user on a project with no team changes nothing, even though the database of today would let them', async () => {
    const today = makeWorld({ rules: 'today' })
    world.tables.tasks.find((t) => t.id === IDS.tZenith).assignee_id = P.sam
    today.tables.tasks.find((t) => t.id === IDS.tZenith).assignee_id = P.sam
    for (const w of [world, today]) {
      const { call } = turn(w, P.sam)
      expect(await call('update_item', { kind: 'tasks', id: IDS.tZenith, fields: { status: 'final' } })).toMatchObject({ refused: 'not_allowed' })
    }
  })

  it('a reviewer creates an asset once build 6\'s rule is in force; before it, the database\'s refusal is passed on', async () => {
    expect(await turn(world, P.rae).call('create_item', { kind: 'assets', project: IDS.billboard, fields: { name: 'Lamp' } })).toMatchObject({ created: { kind: 'assets' } })
    const today = makeWorld({ rules: 'today' })
    forgetProbes()
    expect(await turn(today, P.rae).call('create_item', { kind: 'assets', project: IDS.billboard, fields: { name: 'Lamp' } })).toMatchObject({ refused: 'db_refused' })
  })

  it('a reviewer works on their own task only', async () => {
    const { call } = turn(world, P.rae)
    expect(await call('update_item', { kind: 'tasks', id: IDS.tRae, fields: { status: 'approved' } })).toMatchObject({ updated: {} })
    expect(await call('update_item', { kind: 'tasks', id: IDS.tSam, fields: { status: 'approved' } })).toMatchObject({ refused: 'not_yours' })
    expect(await call('create_item', { kind: 'tasks', project: IDS.billboard, fields: { title: 'New' } })).toMatchObject({ refused: 'not_allowed' })
  })

  it('a company manager without the manager seat cannot set money; the project\'s manager can', async () => {
    expect(await turn(world, P.lee).call('update_item', { kind: 'projects', id: IDS.billboard, fields: { bid_budget: 90000 } })).toMatchObject({ refused: 'not_allowed' })
    const r = await turn(world, P.pat).call('update_item', { kind: 'projects', id: IDS.billboard, fields: { bid_budget: 90000 } })
    expect(r).toMatchObject({ updated: { fields: ['bid_budget'] } })
    expect(world.tables.project_deals[0].bid_budget).toBe(90000)
    expect(JSON.stringify(r), 'the answer never repeats an amount').not.toContain('90000')
  })

  it('an amount typed in a project\'s channel is saved, and the answer carries no amount', async () => {
    const r = await turn(world, P.pat, PLACES.channel).call('update_item', { kind: 'projects', id: IDS.billboard, fields: { bid_budget: 91000 } })
    expect(r).toMatchObject({ updated: {} })
    expect(JSON.stringify(r)).not.toContain('91000')
  })

  it('an admin creates a project with its bid budget; the deal is made too', async () => {
    const r = await turn(world, P.kim).call('create_item', { kind: 'projects', fields: { title: 'Zenith launch', sales_stage: 'discovery', bid_budget: 80000 } })
    expect(r).toMatchObject({ created: { kind: 'projects' } })
    expect(world.tables.project_deals.some((d) => d.project_id === r.created.id && d.bid_budget === 80000)).toBe(true)
  })

  it('a duplicate is refused unless it is asked for', async () => {
    const { call } = turn(world, P.kim)
    expect(await call('create_item', { kind: 'assets', project: IDS.billboard, fields: { name: 'hero car' } })).toMatchObject({ refused: 'duplicate' })
    expect(await call('create_item', { kind: 'assets', project: IDS.billboard, fields: { name: 'Hero Car' }, allow_same_name: true })).toMatchObject({ created: {} })
  })

  it('an unknown field, a bad value and a missing name are refused, and nothing is written', async () => {
    const { call } = turn(world, P.kim)
    const before = JSON.stringify(world.tables)
    expect(await call('update_item', { kind: 'tasks', id: IDS.tSam, fields: { budget_total: 1 } })).toMatchObject({ refused: 'unknown_field' })
    const bad = await call('update_item', { kind: 'tasks', id: IDS.tSam, fields: { status: 'done' } })
    expect(bad).toMatchObject({ refused: 'bad_value' })
    expect(bad.say).toContain('waiting_to_start')
    expect(await call('create_item', { kind: 'assets', project: IDS.billboard, fields: { type: 'prop' } })).toMatchObject({ refused: 'bad_value' })
    expect(JSON.stringify(world.tables)).toBe(before)
  })

  it('when the history marks do not arrive, the turn writes nothing', async () => {
    const { call } = turn(world, P.kim, PLACES.app, { db: { marks: { surface: null, turn: null } } })
    const before = JSON.stringify(world.tables)
    expect(await call('update_item', { kind: 'tasks', id: IDS.tSam, fields: { status: 'final' } })).toMatchObject({ refused: 'not_ready' })
    expect(JSON.stringify(world.tables)).toBe(before)
  })

  it('another company\'s things do not exist', async () => {
    const { call } = turn(world, P.oli)
    expect(await call('get_item', { kind: 'projects', id: IDS.billboard })).toMatchObject({ refused: 'not_found' })
    expect(await call('update_item', { kind: 'tasks', id: IDS.tSam, fields: { status: 'final' } })).toMatchObject({ refused: 'not_found' })
  })

  it('a private project exists only in the app and a direct message', async () => {
    expect(await turn(world, P.kim).call('get_item', { kind: 'projects', id: IDS.secret })).toMatchObject({ kind: 'projects' })
    expect(await turn(world, P.kim, PLACES.leadsOpen).call('get_item', { kind: 'projects', id: IDS.secret })).toMatchObject({ refused: 'not_found' })
    expect(await turn(world, P.lee).call('get_item', { kind: 'projects', id: IDS.secret })).toMatchObject({ refused: 'not_found' })
    // Paths that rest on the verdict alone (no item lookup of their own): the private project's
    // shared notes and its history are not found in an open leads channel either.
    const leads = turn(world, P.kim, PLACES.leadsOpen)
    expect(await leads.call('shared_notes', { page: 'project', id: IDS.secret, action: 'read' })).toMatchObject({ refused: 'not_found' })
    expect(await leads.call('history', { project: IDS.secret })).toMatchObject({ refused: 'not_found' })
  })

  it('a linked channel reaches only its own projects', async () => {
    const { call } = turn(world, P.kim, PLACES.channel)
    expect(await call('get_item', { kind: 'projects', id: IDS.zenith })).toMatchObject({ refused: 'out_of_scope' })
    expect(await call('update_item', { kind: 'tasks', id: IDS.tZenith, fields: { status: 'final' } })).toMatchObject({ refused: 'out_of_scope' })
    const list = await call('list_items', { kind: 'tasks' })
    expect(list.items.every((t) => t.project === IDS.billboard)).toBe(true)
  })

  it('an unlinked channel reads and changes nothing', async () => {
    expect(await turn(world, P.kim, PLACES.unlinked).call('list_items', { kind: 'tasks' })).toMatchObject({ refused: 'not_here' })
  })
})

// ── Asking before deleting ─────────────────────────────────────────────────

describe('a delete waits for a yes in a later message', () => {
  it('the first call removes nothing; a second in the same turn neither; the next turn does it', async () => {
    const conv = 'c0000000-0000-4000-8000-0000000000aa'
    const first = turn(world, P.kim, PLACES.app, { who: { conversation: conv } })
    expect(await first.call('delete_item', { kind: 'tasks', id: IDS.tMax })).toMatchObject({ refused: 'needs_yes' })
    expect(first.ctx.state.pending).toMatchObject({ kind: 'delete', label: 'Layout' })
    expect(await first.call('delete_item', { kind: 'tasks', id: IDS.tMax })).toMatchObject({ refused: 'needs_yes' })
    expect(world.tables.tasks.find((t) => t.id === IDS.tMax).deleted_at).toBeNull()
    const second = turn(world, P.kim, PLACES.app, { who: { conversation: conv } })
    expect(await second.call('delete_item', { kind: 'tasks', id: IDS.tMax })).toMatchObject({ removed: { to: 'the Trash' } })
    expect(world.tables.tasks.find((t) => t.id === IDS.tMax).deleted_at).not.toBeNull()
    await second.end()
    expect(world.tables.assistant_pending).toHaveLength(0)
  })

  it('a request is good for the very next message only: an answer that is not a yes uses it up', async () => {
    const conv = 'c0000000-0000-4000-8000-0000000000b0'
    const ask = turn(world, P.kim, PLACES.app, { who: { conversation: conv } })
    expect(await ask.call('delete_item', { kind: 'tasks', id: IDS.tMax })).toMatchObject({ refused: 'needs_yes' })
    await ask.end()
    const no = turn(world, P.kim, PLACES.app, { who: { conversation: conv } })
    await no.end() // "No! Do not delete anything." No tool is called.
    const later = turn(world, P.kim, PLACES.app, { who: { conversation: conv } })
    expect(await later.call('delete_item', { kind: 'tasks', id: IDS.tMax })).toMatchObject({ refused: 'needs_yes' })
    expect(world.tables.tasks.find((t) => t.id === IDS.tMax).deleted_at).toBeNull()
  })

  it('a yes after fifteen minutes is too late', async () => {
    const conv = 'c0000000-0000-4000-8000-0000000000ab'
    await turn(world, P.kim, PLACES.app, { who: { conversation: conv } }).call('delete_item', { kind: 'tasks', id: IDS.tMax })
    const late = turn(world, P.kim, PLACES.app, { who: { conversation: conv }, now: new Date('2026-12-09T10:20:00Z') })
    expect(await late.call('delete_item', { kind: 'tasks', id: IDS.tMax })).toMatchObject({ refused: 'expired' })
    expect(world.tables.tasks.find((t) => t.id === IDS.tMax).deleted_at).toBeNull()
  })

  it('a turn that carries files never removes anything, even after a yes', async () => {
    const conv = 'c0000000-0000-4000-8000-0000000000ac'
    await turn(world, P.kim, PLACES.app, { who: { conversation: conv } }).call('delete_item', { kind: 'tasks', id: IDS.tMax })
    const withFile = turn(world, P.kim, PLACES.app, { who: { conversation: conv, hasFiles: true } })
    expect(await withFile.call('delete_item', { kind: 'tasks', id: IDS.tMax })).toMatchObject({ refused: 'needs_yes' })
    expect(world.tables.tasks.find((t) => t.id === IDS.tMax).deleted_at).toBeNull()
  })

  it('another person\'s yes, or another conversation\'s, does not count', async () => {
    await turn(world, P.kim, PLACES.app, { who: { conversation: 'c0000000-0000-4000-8000-0000000000ad' } }).call('delete_item', { kind: 'tasks', id: IDS.tMax })
    const other = turn(world, P.kim, PLACES.app, { who: { conversation: 'c0000000-0000-4000-8000-0000000000ae' } })
    expect(await other.call('delete_item', { kind: 'tasks', id: IDS.tMax })).toMatchObject({ refused: 'needs_yes' })
    const dana = turn(world, P.dana, PLACES.app, { who: { conversation: 'c0000000-0000-4000-8000-0000000000ad' } })
    expect(await dana.call('delete_item', { kind: 'tasks', id: IDS.tMax })).toMatchObject({ refused: 'needs_yes' })
    expect(world.tables.tasks.find((t) => t.id === IDS.tMax).deleted_at).toBeNull()
  })

  it('things with no Trash are never deleted; a project only by an admin', async () => {
    expect(await turn(world, P.kim).call('delete_item', { kind: 'levels', id: IDS.level })).toMatchObject({ refused: 'no_trash' })
    expect(await turn(world, P.pat).call('delete_item', { kind: 'projects', id: IDS.billboard })).toMatchObject({ refused: 'not_allowed' })
    expect(await turn(world, P.sam).call('delete_item', { kind: 'tasks', id: IDS.tSam })).toMatchObject({ refused: 'not_allowed' })
  })
})

// ── Plan first ─────────────────────────────────────────────────────────────

describe('plan first: a file turn makes at most ten changes without an agreed plan', () => {
  it('the eleventh change is refused and a plan is asked for', async () => {
    const t = turn(world, P.kim, PLACES.app, { who: { hasFiles: true } })
    for (let i = 0; i < 10; i++) {
      expect(await t.call('create_item', { kind: 'tasks', project: IDS.billboard, fields: { title: `From the bid ${i}` } })).toMatchObject({ created: {} })
    }
    expect(await t.call('create_item', { kind: 'tasks', project: IDS.billboard, fields: { title: 'From the bid 10' } })).toMatchObject({ refused: 'plan_first' })
    expect(t.ctx.state.pending).toMatchObject({ kind: 'plan' })
    expect(world.tables.tasks.filter((x) => x.title?.startsWith('From the bid'))).toHaveLength(10)
  })

  it('typed changes have no such limit', async () => {
    const t = turn(world, P.kim)
    for (let i = 0; i < 12; i++) expect(await t.call('create_item', { kind: 'tasks', project: IDS.billboard, fields: { title: `Typed ${i}` } })).toMatchObject({ created: {} })
  })
})

// ── Notes ──────────────────────────────────────────────────────────────────

describe('notes', () => {
  it('the own notes page: only one\'s own, only in a private place, never undoable', async () => {
    expect(await turn(world, P.sam).call('my_notes', { project: IDS.billboard, action: 'read' })).toMatchObject({ body: POISON.personalSam })
    expect(await turn(world, P.kim).call('my_notes', { project: IDS.billboard, action: 'read' })).toMatchObject({ body: POISON.personalKim })
    expect(await turn(world, P.max).call('my_notes', { project: IDS.billboard, action: 'read' })).toMatchObject({ body: '' })
    expect(await turn(world, P.sam, PLACES.channel).call('my_notes', { project: IDS.billboard, action: 'read' })).toMatchObject({ refused: 'not_here' })
    const t = turn(world, P.sam)
    expect(await t.call('my_notes', { project: IDS.billboard, action: 'append', text: 'Client prefers mornings' })).toMatchObject({ saved: {} })
    expect(t.ctx.state.changes.at(-1)).toMatchObject({ kind: 'my_notes', undoable: false })
    expect(world.tables.project_personal_notes.find((n) => n.user_id === P.sam).body).toContain('WILSON for Test')
  })

  it('shared notes: the money audience only, in a private place', async () => {
    expect(await turn(world, P.lee).call('shared_notes', { page: 'project', id: IDS.billboard, action: 'read' })).toMatchObject({ refused: 'not_allowed' })
    expect(await turn(world, P.rae).call('shared_notes', { page: 'project', id: IDS.billboard, action: 'read' })).toMatchObject({ refused: 'not_allowed' })
    expect(await turn(world, P.pat).call('shared_notes', { page: 'project', id: IDS.billboard, action: 'read' })).toMatchObject({ body: POISON.shared })
    expect(await turn(world, P.pat, PLACES.channel).call('shared_notes', { page: 'project', id: IDS.billboard, action: 'read' })).toMatchObject({ refused: 'not_here' })
  })

  it('a rewrite saves only over what was read in this turn', async () => {
    const t = turn(world, P.kim)
    expect(await t.call('shared_notes', { page: 'project', id: IDS.billboard, action: 'rewrite', text: 'new' })).toMatchObject({ refused: 'changed_meanwhile' })
    await t.call('shared_notes', { page: 'project', id: IDS.billboard, action: 'read' })
    world.tables.project_notes[0].revision += 1 // someone else saved meanwhile
    expect(await t.call('shared_notes', { page: 'project', id: IDS.billboard, action: 'rewrite', text: 'new' })).toMatchObject({ refused: 'changed_meanwhile' })
    expect(world.tables.project_notes[0].body).toBe(POISON.shared)
  })
})

// ── Undo ───────────────────────────────────────────────────────────────────

describe('undo takes back only the caller\'s own changes, only where they still hold', () => {
  it('a field goes back; a field changed since is kept and named', async () => {
    const t = turn(world, P.kim)
    await t.call('update_item', { kind: 'tasks', id: IDS.tSam, fields: { status: 'final', priority: 'high' } })
    world.tables.tasks.find((x) => x.id === IDS.tSam).priority = 'urgent' // someone changed it since
    const u = turn(world, P.kim)
    const r = await undoTurn(u.ctx, t.who.turn)
    expect(r).toMatchObject({ ok: true })
    const task = world.tables.tasks.find((x) => x.id === IDS.tSam)
    expect(task.status).toBe('in_progress')
    expect(task.priority).toBe('urgent')
    expect(r.kept).toEqual([expect.objectContaining({ field: 'priority', reason: 'changed_since' })])
  })

  it('an undone create goes to the Trash; for a payment it is removed', async () => {
    const t = turn(world, P.kim)
    const made = await t.call('create_item', { kind: 'assets', project: IDS.billboard, fields: { name: 'Crate' } })
    const pay = await t.call('create_item', { kind: 'payments', project: IDS.billboard, fields: { label: 'Final', amount: 1000 } })
    await undoTurn(turn(world, P.kim).ctx, t.who.turn)
    expect(world.tables.assets.find((a) => a.id === made.created.id).deleted_at).not.toBeNull()
    expect(world.tables.project_payments.find((p) => p.id === pay.created.id)).toBeUndefined()
  })

  it('a reviewer\'s undone create is kept: ask the project\'s manager', async () => {
    const t = turn(world, P.rae)
    const made = await t.call('create_item', { kind: 'assets', project: IDS.billboard, fields: { name: 'Lamp' } })
    const r = await undoTurn(turn(world, P.rae).ctx, t.who.turn)
    expect(r.kept).toEqual([expect.objectContaining({ id: made.created.id, reason: 'ask_manager' })])
    expect(world.tables.assets.find((a) => a.id === made.created.id).deleted_at).toBeNull()
  })

  it('a removed payment comes back under its old id', async () => {
    const conv = 'c0000000-0000-4000-8000-0000000000af'
    await turn(world, P.kim, PLACES.app, { who: { conversation: conv } }).call('delete_item', { kind: 'payments', id: IDS.payment })
    const yes = turn(world, P.kim, PLACES.app, { who: { conversation: conv } })
    expect(await yes.call('delete_item', { kind: 'payments', id: IDS.payment })).toMatchObject({ removed: {} })
    expect(world.tables.project_payments.find((p) => p.id === IDS.payment)).toBeUndefined()
    await undoTurn(turn(world, P.kim).ctx, yes.who.turn)
    expect(world.tables.project_payments.find((p) => p.id === IDS.payment)).toMatchObject({ amount: POISON.payment })
  })

  it('another person\'s turn is not found; a second undo says it is done already', async () => {
    const t = turn(world, P.kim)
    await t.call('update_item', { kind: 'tasks', id: IDS.tSam, fields: { status: 'final' } })
    expect(await undoTurn(turn(world, P.dana).ctx, t.who.turn)).toMatchObject({ ok: false, code: 'turn_not_found' })
    expect(await undoTurn(turn(world, P.kim).ctx, t.who.turn)).toMatchObject({ ok: true, already: false })
    expect(await undoTurn(turn(world, P.kim).ctx, t.who.turn)).toMatchObject({ ok: true, already: true })
  })

  it('a demoted person cannot undo what they no longer may do', async () => {
    const t = turn(world, P.pat)
    await t.call('update_item', { kind: 'projects', id: IDS.billboard, fields: { bid_budget: 99000 } })
    world.seats = world.seats.filter((s) => !(s.user_id === P.pat && s.project_id === IDS.billboard))
    world.seats.push({ project_id: IDS.billboard, user_id: P.pat, project_role: 'member' })
    const r = await undoTurn(turn(world, P.pat).ctx, t.who.turn)
    expect(world.tables.project_deals[0].bid_budget).toBe(99000)
    expect(r.ok && r.undone.length).toBe(0)
  })
})

// ── O.T.T.E.R. ─────────────────────────────────────────────────────────────

describe('courses, read only', () => {
  it('finds a lesson by words and reads it, naming course, subject and lesson', async () => {
    const t = turn(world, P.sam)
    const found = await t.call('list_items', { kind: 'lessons', text: 'how do I bake a texture' })
    expect(found.found[0]).toMatchObject({ course: 'Houdini basics', subject: 'Baking textures', lesson: 'Bake a texture' })
    const lesson = await t.call('get_item', { kind: 'lessons', id: found.found[0].id })
    expect(lesson).toMatchObject({ lesson: 'Bake a texture', practice: 'Bake one map.' })
  })
  it('says so when the courses do not cover it', async () => {
    expect(await turn(world, P.sam).call('list_items', { kind: 'lessons', text: 'quarterly tax filing' })).toMatchObject({ found: [] })
  })
})

// ── The Pipeline figures: build 4's arithmetic over rows read as the asker ──

import { pipelineOverview } from '../../../supabase/functions/_shared/pipelineCompute.ts'

describe('sales_overview, over build 4\'s own arithmetic', () => {
  const real = (input, clock) => pipelineOverview(input, clock)
  it('the project\'s manager gets the figures of the deals they may read, per currency', async () => {
    const r = await turn(world, P.pat, PLACES.app, { pipeline: real, who: { timeZone: 'Europe/London' } }).call('sales_overview', {})
    expect(r.headline.bidPipeline).toEqual([{ currency: 'USD', amount: POISON.bid }])
    expect(r.today).toBe('2026-12-09')
  })
  it('a company manager without a manager seat gets no deals, and is told why', async () => {
    const r = await turn(world, P.lee, PLACES.app, { pipeline: real }).call('sales_overview', {})
    expect(r).toMatchObject({ figures: null })
    expect(JSON.stringify(r)).not.toContain(String(POISON.bid))
  })
  it('with no time zone anywhere, it says the dates are in UTC rather than use the server\'s own zone', async () => {
    const r = await turn(world, P.kim, PLACES.app, { pipeline: real }).call('sales_overview', {})
    expect(r.note).toContain('UTC')
  })
  it('in a channel, or with the money switch off, there are no figures', async () => {
    expect(await turn(world, P.pat, PLACES.channel, { pipeline: real }).call('sales_overview', {})).toMatchObject({ refused: 'not_here' })
    expect(await turn(world, P.pat, PLACES.app, { pipeline: real, switches: { ...ALL_ON, allow_money: false } }).call('sales_overview', {})).toMatchObject({ refused: 'switched_off' })
  })
})

describe('the AI memory page is kept newest first', () => {
  it('an addition goes on top through the save-if-unchanged function, never the end-append', async () => {
    const t = turn(world, P.kim)
    expect(await t.call('shared_notes', { page: 'project', id: IDS.billboard, which: 'memory', action: 'append', text: 'Client asked for a Friday cut' })).toMatchObject({ saved: {} })
    const page = world.tables.project_notes.find((n) => n.kind === 'memory')
    expect(page.body.startsWith('[')).toBe(true)
    expect(page.body.indexOf('Client asked for a Friday cut')).toBeLessThan(page.body.indexOf(POISON.memory))
    expect(t.db.log.some(([op, fn]) => op === 'rpc' && fn === 'note_append')).toBe(false)
  })
  it('the shared notes page still adds at the end', async () => {
    const t = turn(world, P.kim)
    await t.call('shared_notes', { page: 'project', id: IDS.billboard, which: 'shared', action: 'append', text: 'Kick-off moved' })
    const page = world.tables.project_notes.find((n) => n.kind === 'shared')
    expect(page.body.indexOf(POISON.shared)).toBeLessThan(page.body.indexOf('Kick-off moved'))
  })
})

// ── Review round 1's findings, each pinned ─────────────────────────────────

describe('review round 1', () => {
  it('a channel\'s list of task links and clients stays inside the channel (A1)', async () => {
    world.tables.task_links.push({ id: 'f2000000-0000-4000-8000-000000000009', task_id: IDS.tZenith, label: 'ZENITH-LINK', url: 'https://example.com/zenith' })
    const t = turn(world, P.kim, PLACES.channel)
    const links = JSON.stringify(await t.call('list_items', { kind: 'task_links' }))
    expect(links).not.toContain('ZENITH-LINK')
    expect(await t.call('list_items', { kind: 'task_links', task: IDS.tZenith })).toMatchObject({ refused: 'out_of_scope' })
    const clients = await t.call('list_items', { kind: 'clients' })
    expect(clients.items ?? []).toEqual([])
  })
  it('history in a leads channel that is not open names no client; out of scope is not found (M3)', async () => {
    await turn(world, P.kim).call('update_item', { kind: 'projects', id: IDS.billboard, fields: { client_name: 'Acme Two' } })
    const closed = JSON.stringify(await turn(world, P.kim, PLACES.leadsClosed).call('history', { project: IDS.billboard }))
    expect(closed).not.toContain('Acme')
    expect(await turn(world, P.kim, PLACES.channel).call('history', { kind: 'tasks', id: IDS.tZenith })).toMatchObject({ refused: 'not_found' })
  })
  it('undo keeps a created thing someone changed since (M4)', async () => {
    const t = turn(world, P.kim)
    const made = await t.call('create_item', { kind: 'tasks', project: IDS.billboard, fields: { title: 'Grade' } })
    world.tables.tasks.find((x) => x.id === made.created.id).title = 'Grade, written up by Sam'
    const r = await undoTurn(turn(world, P.kim).ctx, t.who.turn)
    expect(r.kept).toEqual([expect.objectContaining({ id: made.created.id, reason: 'changed_since' })])
    expect(world.tables.tasks.find((x) => x.id === made.created.id).deleted_at).toBeNull()
  })
  it('a turn that carries files cannot undo, and its reminders count (M2)', async () => {
    const t = turn(world, P.kim, PLACES.app, { who: { hasFiles: true } })
    expect(await t.call('undo', {})).toMatchObject({ refused: 'needs_yes' })
    for (let i = 0; i < 10; i++) await t.call('reminders', { action: 'set', text: `r${i}`, when: '2026-12-10T09:00:00Z' })
    expect(await t.call('reminders', { action: 'set', text: 'eleventh', when: '2026-12-10T09:00:00Z' })).toMatchObject({ refused: 'plan_first' })
  })
  it('reminders live only in the app and a direct message (L2)', async () => {
    expect(await turn(world, P.kim, PLACES.channel).call('reminders', { action: 'list' })).toMatchObject({ refused: 'not_here' })
    expect(await turn(world, P.kim, PLACES.dm).call('reminders', { action: 'list' })).toMatchObject({ reminders: [] })
  })
  it('the Pipeline figures in an open leads channel leave out private projects (L1)', async () => {
    world.tables.project_deals.push({ id: 'f6000000-0000-4000-8000-000000000001', project_id: IDS.secret, bid_budget: 4444, actual_budget: null, award_chance: null })
    world.tables.projects.find((p) => p.id === IDS.secret).sales_stage = 'bidding'
    const r = JSON.stringify(await turn(world, P.kim, PLACES.leadsOpen, { pipeline: (i) => ({ headline: { deals: i.deals.map((d) => d.projects.title) } }) }).call('sales_overview', {}))
    expect(r).not.toContain('Secret pitch')
  })
  it('a delete question names a payment by its kind where money may not be shown (L3)', async () => {
    const t = turn(world, P.pat, PLACES.channel)
    await t.call('delete_item', { kind: 'payments', id: IDS.payment })
    expect(JSON.stringify(t.ctx.state)).not.toContain('Deposit')
  })
  it('the record holds tool names only: a made-up name is "unknown" (database review F2)', async () => {
    const t = turn(world, P.kim)
    await t.call('Acme owes 81234.56', {})
    expect(t.ctx.state.tools).toEqual(['unknown'])
  })
})

describe('review round 1, flows', () => {
  it('a file turn stops at ten changes even after a plan was asked for; nothing is stored for the plan (B3)', async () => {
    const conv = 'c0000000-0000-4000-8000-0000000000c1'
    for (const round of ['F1', 'F2']) {
      const t = turn(world, P.kim, PLACES.app, { who: { conversation: conv, hasFiles: true } })
      for (let i = 0; i < 10; i++) expect(await t.call('create_item', { kind: 'tasks', project: IDS.billboard, fields: { title: `${round}-${i}` } })).not.toHaveProperty('refused')
      expect(await t.call('create_item', { kind: 'tasks', project: IDS.billboard, fields: { title: `${round}-11` } })).toMatchObject({ refused: 'plan_first' })
      expect(t.ctx.state.pending).toMatchObject({ kind: 'plan' })
      await t.end()
      expect(world.tables.assistant_pending ?? []).toHaveLength(0)
    }
  })
  it('Undo takes back a deal the turn created (B4)', async () => {
    const t = turn(world, P.kim)
    expect(await t.call('update_item', { kind: 'projects', id: IDS.zenith, fields: { bid_budget: 5000 } })).not.toHaveProperty('refused')
    expect(world.tables.project_deals.find((d) => d.project_id === IDS.zenith).bid_budget).toBe(5000)
    const r = await undoTurn(turn(world, P.kim).ctx, t.who.turn)
    expect(r.undone).toEqual(expect.arrayContaining([expect.objectContaining({ kind: 'projects', id: IDS.zenith, fields: ['bid_budget'] })]))
    expect(world.tables.project_deals.find((d) => d.project_id === IDS.zenith).bid_budget).toBeNull()
  })
  it('Undo takes back an edit to a link on the asker\'s own task (B9)', async () => {
    const t = turn(world, P.sam)
    expect(await t.call('update_item', { kind: 'task_links', id: IDS.linkSam, fields: { label: 'Board v2' } })).not.toHaveProperty('refused')
    const r = await undoTurn(turn(world, P.sam).ctx, t.who.turn)
    expect(r.kept).toEqual([])
    expect(world.tables.task_links.find((l) => l.id === IDS.linkSam).label).toBe('Board')
  })
  it('a second Undo of the same turn is "already" (B10)', async () => {
    const t = turn(world, P.kim)
    await t.call('update_item', { kind: 'tasks', id: IDS.tSam, fields: { title: 'Rigging 2' } })
    await t.call('update_item', { kind: 'tasks', id: IDS.tSam, fields: { title: 'Rigging 3' } })
    expect((await undoTurn(turn(world, P.kim).ctx, t.who.turn)).already).toBe(false)
    expect(world.tables.tasks.find((x) => x.id === IDS.tSam).title).toBe('Rigging')
    expect((await undoTurn(turn(world, P.kim).ctx, t.who.turn)).already).toBe(true)
  })
  it('a trashed project is not offered for Undo: the Trash brings it back (B14)', async () => {
    const conv = 'c0000000-0000-4000-8000-0000000000c2'
    const ask = turn(world, P.kim, PLACES.app, { who: { conversation: conv } })
    expect(await ask.call('delete_item', { kind: 'projects', id: IDS.zenith })).toMatchObject({ refused: 'needs_yes' })
    await ask.end()
    const yes = turn(world, P.kim, PLACES.app, { who: { conversation: conv } })
    const r = await yes.call('delete_item', { kind: 'projects', id: IDS.zenith })
    expect(r.removed.to).toContain('Trash')
    expect(yes.ctx.state.changes.find((c) => c.id === IDS.zenith).undoable).toBe(false)
  })
  it('a * in a name is no wildcard; an impossible date and a time with no offset are refused (B16)', async () => {
    const t = turn(world, P.kim)
    expect(await t.call('create_item', { kind: 'tasks', project: IDS.billboard, fields: { title: 'Rig*ing' } })).toHaveProperty('created')
    expect(await t.call('update_item', { kind: 'tasks', id: IDS.tSam, fields: { start_date: '2026-02-31' } })).toMatchObject({ refused: 'bad_value' })
    expect(await t.call('reminders', { action: 'set', text: 'call Acme', when: '2026-12-10T09:00:00' })).toMatchObject({ refused: 'bad_value' })
    expect(await t.call('reminders', { action: 'set', text: 'call Acme', when: '2026-12-10T09:00:00+01:00' })).toHaveProperty('set')
  })
})

describe('a deal is written as an update, else an insert: never an upsert (0143 grants by column)', () => {
  it('control: the fake refuses what Postgres refuses, an upsert or a column outside the grant', async () => {
    const db = personDb(world, whoOf(P.kim, { kind: 'app' }))
    await expect(db.upsert('project_deals', { project_id: IDS.billboard, bid_budget: 1 }, 'project_id', ['id'])).rejects.toMatchObject({ sqlstate: '42501' })
    await expect(db.update('project_deals', world.tables.project_deals[0].id, { project_id: IDS.zenith }, ['id'])).rejects.toMatchObject({ sqlstate: '42501' })
  })
  it('a figure on a project with a deal row is an UPDATE, on one without an INSERT', async () => {
    const t = turn(world, P.kim)
    expect(await t.call('update_item', { kind: 'projects', id: IDS.billboard, fields: { bid_budget: 7000 } })).not.toHaveProperty('refused')
    expect(await t.call('update_item', { kind: 'projects', id: IDS.zenith, fields: { bid_budget: 5000 } })).not.toHaveProperty('refused')
    const writes = t.db.log.filter(([verb, table]) => table === 'project_deals' && verb !== 'select').map(([verb]) => verb)
    expect(writes).toEqual(['update', 'insert'])
  })
  it('a deal row made by someone in between (23505) is updated once more', async () => {
    const db = personDb(world, whoOf(P.kim, { kind: 'app' }))
    const insert = db.insert
    db.insert = async (table, row, ret) => {
      if (table !== 'project_deals') return insert(table, row, ret)
      world.tables.project_deals.push({ id: newId(), project_id: row.project_id, bid_budget: null, actual_budget: null, award_chance: null })
      throw new DbRefused('conflict', 'duplicate key value violates unique constraint', '23505')
    }
    await writeDeal(db, IDS.zenith, { bid_budget: 42 })
    expect(world.tables.project_deals.filter((d) => d.project_id === IDS.zenith)).toEqual([expect.objectContaining({ bid_budget: 42 })])
  })
})

describe('review round 2', () => {
  it('a "no" uses up every earlier request, past fifty of them (2A-1)', async () => {
    const conv = 'c0000000-0000-4000-8000-0000000000d1'
    const ask = turn(world, P.kim, PLACES.app, { who: { conversation: conv } })
    for (let i = 0; i < 55; i++) {
      world.tables.assistant_pending.push({ id: newId(), user_id: P.kim, workspace_id: world.tables.projects[0].workspace_id, conversation_key: conv, turn_id: ask.who.turn, kind: 'delete', target: { kind: 'tasks', id: newId() }, count: 1, expires_at: '2099-01-01T00:00:00Z' })
    }
    const no = turn(world, P.kim, PLACES.app, { who: { conversation: conv } })
    await no.end()
    expect(world.tables.assistant_pending.filter((p) => p.conversation_key === conv)).toHaveLength(0)
  })
  it("a list of task links across projects keeps to the facts; a task's own links are heard by its assignee (2A-2)", async () => {
    const maxAll = JSON.stringify(await turn(world, P.max).call('list_items', { kind: 'task_links' }))
    expect(maxAll).not.toContain('Board')
    const maxOnSams = JSON.stringify(await turn(world, P.max).call('list_items', { kind: 'task_links', task: IDS.tSam }))
    expect(maxOnSams).not.toContain('Board')
    const samOwn = JSON.stringify(await turn(world, P.sam).call('list_items', { kind: 'task_links', task: IDS.tSam }))
    expect(samOwn).toContain('Board')
  })
  it("Undo keeps a created project that now holds someone else's task (2A-3)", async () => {
    const t = turn(world, P.kim)
    const made = await t.call('create_item', { kind: 'projects', fields: { title: 'Nova' } })
    expect(made).toHaveProperty('created')
    world.tables.tasks.push({ ...world.tables.tasks[0], id: newId(), project_id: made.created.id, title: 'Dana adds this', assignee_id: P.dana, deleted_at: null })
    const r = await undoTurn(turn(world, P.kim).ctx, t.who.turn)
    expect(r.kept).toEqual(expect.arrayContaining([expect.objectContaining({ id: made.created.id, reason: 'changed_since' })]))
    expect(world.tables.projects.find((p) => p.id === made.created.id).deleted_at).toBeNull()
  })
  it('the undo tool takes back only replies of this conversation, and only inside the place (2A-4)', async () => {
    const app = turn(world, P.kim)
    await app.call('update_item', { kind: 'tasks', id: IDS.tZenith, fields: { title: 'Zenith brief, renamed' } })
    const chan = turn(world, P.kim, PLACES.channel)
    expect(await chan.call('undo', { turn: app.who.turn })).toMatchObject({ refused: 'not_found' })
    const scoped = await undoTurn(turn(world, P.kim, PLACES.channel).ctx, app.who.turn)
    expect(scoped.kept).toEqual([expect.objectContaining({ reason: 'out_of_scope' })])
    expect(JSON.stringify(scoped)).not.toContain('Zenith brief')
  })
  it('a first Undo that finds one change changed since and one gone is not "already" (2A-5)', async () => {
    const t = turn(world, P.kim)
    await t.call('update_item', { kind: 'tasks', id: IDS.tSam, fields: { title: 'Rigging B' } })
    const made = await t.call('create_item', { kind: 'tasks', project: IDS.billboard, fields: { title: 'Gone later' } })
    expect(made).toHaveProperty('created')
    world.tables.tasks.find((x) => x.id === IDS.tSam).title = 'Rigging by hand'
    world.tables.tasks.splice(world.tables.tasks.findIndex((x) => x.id === made.created.id), 1)
    const r = await undoTurn(turn(world, P.kim).ctx, t.who.turn)
    expect(r.already).toBe(false)
    expect(r.kept).toEqual([expect.objectContaining({ reason: 'changed_since' })])
  })
})

describe("the Pipeline reads past the server's 1,000-row cap (build 3's review)", () => {
  it('1,005 more deals are all read, in pages of 1,000 by id', async () => {
    for (let i = 0; i < 1005; i++) {
      const id = `d7000000-0000-4000-8000-${String(i).padStart(12, '0')}`
      world.tables.projects.push({ ...world.tables.projects[0], id, title: `Bulk ${i}`, sales_stage: 'bidding', is_private: false, personal_owner_id: null })
      world.tables.project_deals.push({ id: `d8000000-0000-4000-8000-${String(i).padStart(12, '0')}`, project_id: id, bid_budget: 1, actual_budget: null, award_chance: null })
    }
    const t = turn(world, P.kim, PLACES.app, { pipeline: (input) => ({ headline: { deals: input.deals.length } }) })
    const r = await t.call('sales_overview', {})
    expect(r.headline.deals).toBe(1006)
    expect(t.db.log.filter(([verb, table]) => verb === 'select' && table === 'project_deals')).toHaveLength(2)
  })
})
