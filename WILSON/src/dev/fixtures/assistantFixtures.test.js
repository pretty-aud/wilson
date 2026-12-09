// =============================================================================
// assistantFixtures.test.js — the chat box's canned assistant on the dev
// fixtures (build 8). The chat box's own code (sendTurn, undoTurn, the
// upload, the delete, the sweep) runs over the stand-in exactly as it runs
// over the server, so these tests drive that code, not the stand-in alone:
// a plain answer; a change made through the Pipeline's stand-in with "N
// changes saved. Undo" and an Undo that really puts the values back; a
// refusal by role, with its control; the file flow. Then the seams: with the
// fixtures on, nothing reaches the server's caller; off, the server is asked.
// =============================================================================

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'

const edge = vi.hoisted(() => ({ calls: [] }))
vi.mock('../../cloud/edgeFunctions', () => ({
  callEdgeFunction: async (...args) => { edge.calls.push(args); return { ok: false, status: 0, code: 'network', data: null, words: null } },
}))
// The cloud client, as a thing that must never be used here: any use of it throws.
vi.mock('../../cloud/auth/supabaseClient', () => ({ supabase: new Proxy({}, { get: () => { throw new Error('the cloud client was used') } }) }))

import { createAssistantFixtures, parseAsk, nextStage, CANNED_INTRO } from './assistantFixtures'
import { sendTurn, undoTurn } from '../../agent/assistantClient'
import { uploadChatFile, deleteChatFiles, pingChatFilesSweep, readChatFile, uploadFailedWords } from '../../agent/chatFiles'
import { createFakePipelineData } from '../../pipeline/data/fakePipelineData'
import { installDevFixtures } from '../devFixtures'
import { buildDevFixtures } from './install'
import { PROJECT } from './data/project'
import { WORKSPACE_ID } from './data/workspace'
import { BEFORE_TURN, TOOL_REFUSALS, WHO_CAN } from '../../../supabase/functions/_shared/assistant/refusals.ts'
import { CHAT_FILE_LIMITS, chatFileWords } from '../../../supabase/functions/_shared/chatFileLimits.ts'

const ME = 'f1c70000-0002-4000-8000-000000000001'
const SOMEONE = 'f1c70000-0002-4000-8000-000000000002'
const SALT = 'f1c70000-0003-4000-8000-000000000001'
const TEASER = 'f1c70000-0003-4000-8000-000000000002'
const conversation = () => globalThis.crypto.randomUUID()

function standIn({ money = [SALT, TEASER] } = {}) {
  return createFakePipelineData({
    projects: [
      { id: SALT, title: 'Salt Hours', sales_stage: 'bidding' },
      { id: TEASER, title: 'Billboard teaser', sales_stage: 'discovery' },
    ],
    deals: [{ id: 'deal-salt', project_id: SALT, bid_budget: null, actual_budget: null, award_chance: 40 }],
    dealAccess: money,
  })
}

function fixtures({ pipe = standIn(), userId = ME, ...rest } = {}) {
  const fx = createAssistantFixtures({
    userId, pace: 0, fixtureProjectId: SALT,
    pipeline: () => pipe,
    projects: () => [{ id: SALT, title: 'Salt Hours' }, { id: TEASER, title: 'Billboard teaser' }],
    ...rest,
  })
  return { fx, pipe }
}

const turnBody = (message, extra = {}) => ({ conversation: conversation(), message, history: [], files: [], open: null, ...extra })
const csv = (text, name = 'cues.csv') => new File([text], name, { type: 'text/csv' })

async function attach(fx, file, conv, userId = ME) {
  const read = await readChatFile(file)
  const ref = await uploadChatFile({ userId, conversation: conv, file, kind: read.kind, client: fx.client })
  return { ref, name: file.name, type: read.kind.type, size: file.size }
}

describe('the canned assistant answers through the chat box\'s own calls', () => {
  it('a plain answer: what it is and what it can do, with no change and no Undo', async () => {
    const { fx } = fixtures()
    const steps = []
    const r = await sendTurn(turnBody('hello'), { call: fx.call, onStep: (s) => steps.push(s) })
    expect(r.ok).toBe(true)
    expect(r.done.text.startsWith(CANNED_INTRO)).toBe(true)
    expect(r.done.text).toContain(`[[nav:project:${SALT}|Salt Hours]] to Active`)
    expect(r.done.changes).toEqual([])
    expect(r.done.undo).toBe(null)
    expect(r.done.turn).toMatch(/^[0-9a-f-]{36}$/)
    expect(steps).toEqual([])
  })

  it('a change through the Pipeline\'s stand-in, two changes, and Undo puts both values back', async () => {
    const { fx, pipe } = fixtures()
    const r = await sendTurn(turnBody('Move Salt Hours to the next stage and set the award chance to 60%'), { call: fx.call })
    expect(r.ok).toBe(true)
    expect(r.done.changes.map((c) => [c.kind, c.fields[0]])).toEqual([['projects', 'sales_stage'], ['project_deals', 'award_chance']])
    expect(r.done.undo).toEqual({ turn: r.done.turn, count: 2 })
    expect(r.done.reload).toEqual([SALT])
    expect(r.done.text).toContain('from Bidding to Active')
    expect(r.done.text).toContain('to 60% (it was 40%)')
    expect((await pipe.getProjectSales(SALT)).sales_stage).toBe('active')
    expect((await pipe.getDeal(SALT)).award_chance).toBe(60)

    const u = await undoTurn(r.done.turn, { call: fx.call })
    expect(u).toMatchObject({ ok: true, data: { text: 'Took back 2 changes.', kept: [] } })
    expect(u.data.undone.map((c) => c.project)).toEqual([SALT, SALT])
    expect((await pipe.getProjectSales(SALT)).sales_stage).toBe('bidding')
    expect((await pipe.getDeal(SALT)).award_chance).toBe(40)

    // A second press: the server's 409, in its words.
    const again = await undoTurn(r.done.turn, { call: fx.call })
    expect(again).toMatchObject({ ok: false, status: 409, code: 'already_undone', message: BEFORE_TURN.already_undone.sentence })
  })

  it('Undo keeps what was changed meanwhile, in the server\'s sentence', async () => {
    const { fx, pipe } = fixtures()
    const r = await sendTurn(turnBody('move Salt Hours to the next stage and set the award chance to 60%'), { call: fx.call })
    await pipe.setProjectStage(SALT, 'delivered') // someone else, meanwhile
    const u = await undoTurn(r.done.turn, { call: fx.call })
    expect(u.data.text).toBe('Took back 1 change. 1 could not be taken back: they were changed since, or need someone else.')
    expect((await pipe.getProjectSales(SALT)).sales_stage).toBe('delivered')
    expect((await pipe.getDeal(SALT)).award_chance).toBe(40)
  })

  it('a refusal by role: outside the money audience nothing changes and the server\'s sentence is said', async () => {
    const { fx, pipe } = fixtures({ pipe: standIn({ money: [] }) })
    const r = await sendTurn(turnBody('move Salt Hours to the next stage'), { call: fx.call })
    expect(r.ok).toBe(true)
    expect(r.done.changes).toEqual([])
    expect(r.done.undo).toBe(null)
    expect(r.done.refusals).toEqual([{ code: 'not_allowed', kind: 'projects', id: SALT }])
    expect(r.done.text).toContain(`${TOOL_REFUSALS.not_allowed} ${WHO_CAN.money}`)
    expect((await pipe.getProjectSales(SALT)).sales_stage).toBe('bidding')
    // The control: the same ask from the money audience changes it.
    const { fx: fx2, pipe: pipe2 } = fixtures({ pipe: standIn({ money: [SALT] }) })
    const ok = await sendTurn(turnBody('move Salt Hours to the next stage'), { call: fx2.call })
    expect(ok.done.changes).toHaveLength(1)
    expect((await pipe2.getProjectSales(SALT)).sales_stage).toBe('active')
  })

  it('the project named in the message wins over the one open on screen; else the open one; else the fixture\'s', async () => {
    const { fx, pipe } = fixtures()
    await sendTurn(turnBody('move Billboard teaser to the next stage', { open: { kind: 'projects', id: SALT } }), { call: fx.call })
    expect((await pipe.getProjectSales(TEASER)).sales_stage).toBe('bidding')
    expect((await pipe.getProjectSales(SALT)).sales_stage).toBe('bidding')
    await sendTurn(turnBody('move this to delivered', { open: { kind: 'projects', id: TEASER } }), { call: fx.call })
    expect((await pipe.getProjectSales(TEASER)).sales_stage).toBe('delivered')
    await sendTurn(turnBody('next stage please'), { call: fx.call })
    expect((await pipe.getProjectSales(SALT)).sales_stage).toBe('active')
  })

  it('no Pipeline stand-in yet: the server\'s "not here yet", and nothing else', async () => {
    const { fx } = fixtures({ pipeline: () => null })
    const r = await sendTurn(turnBody('move Salt Hours to the next stage'), { call: fx.call })
    expect(r.done.text).toBe(TOOL_REFUSALS.not_ready)
    expect(r.done.changes).toEqual([])
  })

  it('the script: what a message asks, and the stage after each', () => {
    expect(parseAsk('Move Salt Hours to active')).toEqual({ stage: 'active', chance: null })
    expect(parseAsk('next stage')).toEqual({ stage: 'next', chance: null })
    expect(parseAsk('award chance to 75%')).toEqual({ stage: null, chance: 75 })
    expect(parseAsk('what changed?')).toBe(null)
    expect([null, 'discovery', 'bidding', 'active', 'delivered', 'cancelled'].map(nextStage)).toEqual(['discovery', 'bidding', 'active', 'delivered', null, null])
  })
})

describe('the file flow on the fixtures: attach, the chip\'s upload, sent, a refused kind', () => {
  it('an attached file is uploaded into the in-memory bucket and the reply says what it counted', async () => {
    const { fx } = fixtures()
    const conv = conversation()
    const f = await attach(fx, csv('shot,cue\n1,open\n2,close\n'), conv)
    expect(f.ref.startsWith(`${ME}/${conv}/`)).toBe(true)
    const r = await sendTurn(turnBody('', { conversation: conv, message: 'cues.csv', files: [f] }), { call: fx.call })
    expect(r.ok).toBe(true)
    expect(r.done.text).toContain('cues.csv: 3 lines of text, 24 characters.')
    expect(r.done.changes).toEqual([])
  })

  it('a refused kind never reaches the bucket (the chip says why)', async () => {
    const read = await readChatFile(new File(['MZ'], 'setup.exe', { type: 'application/octet-stream' }))
    expect(read.refused?.message).toBe(chatFileWords().wrongKind('setup.exe'))
  })

  it('a reference not in the bucket, or not the person\'s, is the server\'s file_not_found', async () => {
    const { fx } = fixtures()
    const conv = conversation()
    const f = await attach(fx, csv('a\n'), conv)
    await deleteChatFiles([f.ref], fx.client)
    const gone = await sendTurn(turnBody('', { conversation: conv, message: 'a', files: [f] }), { call: fx.call })
    expect(gone).toMatchObject({ ok: false, status: 400, code: 'file_not_found', message: BEFORE_TURN.file_not_found.sentence })
  })

  it('the bucket keeps the write rule: another person\'s folder is refused; the day\'s 51st file says the day is full', async () => {
    const { fx } = fixtures()
    const conv = conversation()
    const file = csv('x\n')
    const read = await readChatFile(file)
    await expect(uploadChatFile({ userId: SOMEONE, conversation: conv, file, kind: read.kind, client: fx.client })).rejects.toThrow(uploadFailedWords('cues.csv'))
    for (let i = 0; i < CHAT_FILE_LIMITS.dayFiles; i += 1) await uploadChatFile({ userId: ME, conversation: conv, file, kind: read.kind, client: fx.client })
    await expect(uploadChatFile({ userId: ME, conversation: conv, file, kind: read.kind, client: fx.client })).rejects.toThrow(chatFileWords().dayFull)
  })

  it('the sweep takes the files a day old, and only those', async () => {
    let now = Date.parse('2026-12-09T10:00:00Z')
    const { fx } = fixtures({ clock: () => now })
    const conv = conversation()
    const old = await attach(fx, csv('old\n', 'old.csv'), conv)
    now += 23 * 60 * 60 * 1000
    const fresh = await attach(fx, csv('new\n', 'new.csv'), conv)
    now += 2 * 60 * 60 * 1000
    expect(pingChatFilesSweep({ now: 50 * 60 * 60 * 1000, call: fx.call })).toBe(true)
    await new Promise((r) => setTimeout(r, 0))
    const body = (f) => turnBody('', { conversation: conv, message: f.name, files: [f] })
    expect((await sendTurn(body(old), { call: fx.call })).code).toBe('file_not_found')
    expect((await sendTurn(body(fresh), { call: fx.call })).ok).toBe(true)
  })
})

describe('the reminders the pet shows, from the fixtures\' store', () => {
  it('answers the hook\'s questions: no Slack link; the person\'s due ones, oldest first; Done writes', async () => {
    const rows = [
      { id: 'r2', body: 'Send the cut', due_at: '2026-12-09T09:00:00Z', done_at: null },
      { id: 'r1', body: 'Call Lee', due_at: '2026-12-08T09:00:00Z', done_at: null },
      { id: 'r3', body: 'Later', due_at: '2026-12-12T09:00:00Z', done_at: null },
      { id: 'r4', body: 'Done already', due_at: '2026-12-07T09:00:00Z', done_at: '2026-12-07T10:00:00Z' },
    ]
    const marked = []
    const { fx } = fixtures({ reminders: () => rows, markReminderDone: (id, at) => { marked.push([id, at]); return true } })
    expect(await fx.client.rpc('slack_identity_mine')).toEqual({ data: [], error: null })
    const { data, error } = await fx.client.from('reminders').select('id, body, due_at').is('done_at', null)
      .lte('due_at', '2026-12-09T12:00:00.000Z').order('due_at', { ascending: true }).limit(5)
    expect(error).toBe(null)
    expect(data.map((r) => r.id)).toEqual(['r1', 'r2'])
    await fx.client.from('reminders').update({ done_at: '2026-12-09T12:00:00.000Z' }).eq('id', 'r1')
    expect(marked).toEqual([['r1', '2026-12-09T12:00:00.000Z']])
  })
})

describe('the seams: with the fixtures on, the canned assistant answers and the server\'s caller is never used', () => {
  beforeEach(() => { edge.calls.length = 0 })
  afterEach(() => { installDevFixtures(null); vi.unstubAllEnvs() })

  it('on: a turn, Undo, an upload and the sweep go to the fixtures; the control: off, the server is asked', async () => {
    const { fx, pipe } = fixtures()
    vi.stubEnv('VITE_DEV_FIXTURES', '1')
    installDevFixtures({ assistant: fx })
    const r = await sendTurn(turnBody('move Salt Hours to the next stage'))
    expect(r.ok).toBe(true)
    expect((await pipe.getProjectSales(SALT)).sales_stage).toBe('active')
    expect((await undoTurn(r.done.turn)).ok).toBe(true)
    const file = csv('a\n')
    const read = await readChatFile(file)
    expect(await uploadChatFile({ userId: ME, conversation: conversation(), file, kind: read.kind })).toMatch(new RegExp(`^${ME}/`))
    pingChatFilesSweep({ now: 400 * 60 * 60 * 1000 })
    expect(edge.calls).toEqual([])

    // The control: with the fixtures off the same call goes to the server's caller.
    vi.unstubAllEnvs()
    const off = await sendTurn(turnBody('hello'))
    expect(off).toMatchObject({ ok: false, code: 'network' })
    expect(edge.calls.map((c) => c[0])).toEqual(['assistant-chat'])
  })

  it('over the fixtures as installed: the admin\'s change reaches the Pipeline\'s stand-in, its live signal fires, and Undo puts it back', async () => {
    const built = buildDevFixtures({})
    vi.stubEnv('VITE_DEV_FIXTURES', '1')
    installDevFixtures(built)
    const api = built.pipeline.api
    const events = []
    const stop = api.subscribePipeline(WORKSPACE_ID, (e) => events.push(e))
    const before = (await api.getProjectSales(PROJECT.id)).sales_stage
    const chanceBefore = (await api.getDeal(PROJECT.id))?.award_chance ?? null
    const to = nextStage(before)
    expect(to).not.toBe(null)
    const hello = await sendTurn(turnBody('hello'))
    expect(hello.done.text).toContain(`[[nav:project:${PROJECT.id}|Salt Hours]] to `)
    const r = await sendTurn(turnBody('move Salt Hours to the next stage and set the award chance to 61%'))
    expect(r.done.changes).toHaveLength(2)
    expect((await api.getProjectSales(PROJECT.id)).sales_stage).toBe(to)
    expect((await api.getDeal(PROJECT.id)).award_chance).toBe(61)
    // The deal's change is on the Pipeline's topic, as the database broadcasts it (a project's stage is not).
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(events.some((e) => e.table === 'project_deals' && e.projectId === PROJECT.id)).toBe(true)
    expect((await undoTurn(r.done.turn)).data.text).toBe('Took back 2 changes.')
    expect((await api.getProjectSales(PROJECT.id)).sales_stage).toBe(before)
    expect((await api.getDeal(PROJECT.id)).award_chance).toBe(chanceBefore)
    stop()
    expect(edge.calls).toEqual([])
  })

  it('over the fixtures as installed: the manager changes the project they manage, and is refused by role on another', async () => {
    const built = buildDevFixtures({ variant: 'manager' })
    vi.stubEnv('VITE_DEV_FIXTURES', '1')
    installDevFixtures(built)
    const api = built.pipeline.api
    const launch = built.store.projects.find((p) => p.title === 'Acme spring launch')
    const launchBefore = (await api.getProjectSales(launch.id)).sales_stage
    const saltBefore = (await api.getProjectSales(PROJECT.id)).sales_stage
    const mine = await sendTurn(turnBody('move Acme spring launch to the next stage'))
    expect(mine.done.changes).toHaveLength(1)
    expect((await api.getProjectSales(launch.id)).sales_stage).toBe(nextStage(launchBefore))
    const theirs = await sendTurn(turnBody('move Salt Hours to the next stage'))
    expect(theirs.done.changes).toEqual([])
    expect(theirs.done.text).toContain(`${TOOL_REFUSALS.not_allowed} ${WHO_CAN.money}`)
    expect((await api.getProjectSales(PROJECT.id)).sales_stage).toBe(saltBefore)
  })

  it('over the fixtures as installed: a basic user is refused by role on the stage and on the award chance, and nothing changes', async () => {
    const built = buildDevFixtures({ variant: 'member' })
    vi.stubEnv('VITE_DEV_FIXTURES', '1')
    installDevFixtures(built)
    const api = built.pipeline.api
    const saltBefore = (await api.getProjectSales(PROJECT.id)).sales_stage
    for (const ask of ['move Salt Hours to the next stage', 'set the award chance of Salt Hours to 60%']) {
      const r = await sendTurn(turnBody(ask))
      expect(r.done.changes, ask).toEqual([])
      expect(r.done.undo, ask).toBe(null)
      expect(r.done.refusals, ask).toEqual([{ code: 'not_allowed', kind: 'projects', id: PROJECT.id }])
    }
    expect((await api.getProjectSales(PROJECT.id)).sales_stage).toBe(saltBefore)
    expect(edge.calls).toEqual([])
  })

  it('the road\'s switch is on with the fixtures, and off without them (a dev build, no VITE_ASSISTANT_CHAT)', async () => {
    vi.resetModules()
    expect((await import('../../agent/assistantSwitch.js')).ASSISTANT_CHAT).toBe(false)
    vi.stubEnv('VITE_DEV_FIXTURES', '1')
    vi.resetModules()
    expect((await import('../../agent/assistantSwitch.js')).ASSISTANT_CHAT).toBe(true)
  })
})
