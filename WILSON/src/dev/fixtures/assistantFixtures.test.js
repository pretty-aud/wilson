// =============================================================================
// assistantFixtures.test.js — the chat box's canned assistant on the dev
// fixtures (build 8). The chat box's own code (sendTurn, undoTurn, the
// upload, the delete, the sweep) runs over the stand-in exactly as it runs
// over the server, so these tests drive that code, not the stand-in alone:
// a plain answer; a change made through the Pipeline's stand-in with "N
// changes saved. Undo" and an Undo that really puts the values back; a
// refusal by role, with its control; the file flow. Then the seams: with the
// fixtures on, nothing reaches the server's caller or the cloud client; off,
// the server is asked.
// =============================================================================

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'

const edge = vi.hoisted(() => ({ calls: [] }))
vi.mock('../../cloud/edgeFunctions', () => ({
  callEdgeFunction: async (...args) => { edge.calls.push(args); return { ok: false, status: 0, code: 'network', data: null, words: null } },
}))
// The cloud client, as a thing that must never be used here: any use of it is counted, and throws.
const cloud = vi.hoisted(() => ({ touched: [] }))
vi.mock('../../cloud/auth/supabaseClient', () => ({
  supabase: new Proxy({}, { get: (_t, prop) => { if (typeof prop === 'symbol') return undefined; cloud.touched.push(prop); throw new Error('the cloud client was used') } }),
}))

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

// The off halves must not depend on a checkout's .env.local (Vitest copies its VITE_ values in).
const fixturesOff = () => { vi.stubEnv('VITE_DEV_FIXTURES', ''); vi.stubEnv('VITE_ASSISTANT_CHAT', '') }
const fixturesOn = () => { vi.stubEnv('VITE_DEV_FIXTURES', '1'); vi.stubEnv('VITE_ASSISTANT_CHAT', '') }

beforeEach(() => { edge.calls.length = 0; cloud.touched.length = 0 })
afterEach(() => { installDevFixtures(null); vi.unstubAllEnvs() })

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

  it('a change through the Pipeline\'s stand-in, two changes recorded as the server records them, and Undo puts both back', async () => {
    const { fx, pipe } = fixtures()
    const r = await sendTurn(turnBody('Move Salt Hours to the next stage and set the award chance to 60%'), { call: fx.call })
    expect(r.ok).toBe(true)
    // A deal's figures are recorded on the project, as an update (the server's items.ts); a project is live, so no reload.
    expect(r.done.changes.map((c) => [c.kind, c.id, c.action, c.fields[0]])).toEqual([['projects', SALT, 'updated', 'sales_stage'], ['projects', SALT, 'updated', 'award_chance']])
    expect(r.done.undo).toEqual({ turn: r.done.turn, count: 2 })
    expect(r.done.reload).toEqual([])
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

  it('Undo after the values were put back by hand is the server\'s 409, not "Took back 0 changes"', async () => {
    const { fx, pipe } = fixtures()
    const r = await sendTurn(turnBody('move Salt Hours to the next stage and set the award chance to 60%'), { call: fx.call })
    await pipe.setProjectStage(SALT, 'bidding')
    await pipe.saveDeal(SALT, { award_chance: 40 })
    expect(await undoTurn(r.done.turn, { call: fx.call })).toMatchObject({ ok: false, status: 409, code: 'already_undone' })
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

  it('the project named in the message wins over the one open on screen; else the open one; else it asks which, and changes nothing', async () => {
    const { fx, pipe } = fixtures()
    await sendTurn(turnBody('move Billboard teaser to the next stage', { open: { kind: 'projects', id: SALT } }), { call: fx.call })
    expect((await pipe.getProjectSales(TEASER)).sales_stage).toBe('bidding')
    expect((await pipe.getProjectSales(SALT)).sales_stage).toBe('bidding')
    await sendTurn(turnBody('move this to delivered', { open: { kind: 'projects', id: TEASER } }), { call: fx.call })
    expect((await pipe.getProjectSales(TEASER)).sales_stage).toBe('delivered')
    const which = await sendTurn(turnBody('move the Acme launch to the next stage'), { call: fx.call })
    expect(which.done.text).toBe('Which project? Name it as it is written (for example Salt Hours), or open it, and ask again.')
    expect(which.done.changes).toEqual([])
    // With a project open, a name that matches nothing still asks: the open one is taken only for "it" or "this".
    const notThat = await sendTurn(turnBody('move the Acme launch to the next stage', { open: { kind: 'projects', id: SALT } }), { call: fx.call })
    expect(notThat.done.text).toBe(which.done.text)
    expect((await pipe.getProjectSales(SALT)).sales_stage).toBe('bidding')
  })

  it('Undo of a project gone from the person\'s sight keeps it, as not found: "Took back 0 changes", not 409', async () => {
    let hidden = false
    const p = { id: SALT, title: 'Salt Hours', sales_stage: null }
    const vanishing = {
      getProjectSales: async () => (hidden ? null : { ...p }),
      canAccessProjectDeal: async () => true,
      setProjectStage: async (_id, s) => { p.sales_stage = s; return { ...p } },
      getDeal: async () => null,
      saveDeal: async () => ({}),
    }
    const { fx } = fixtures({ pipe: vanishing })
    const r = await sendTurn(turnBody('move Salt Hours to the next stage'), { call: fx.call })
    expect(r.done.changes).toHaveLength(1)
    hidden = true
    const u = await undoTurn(r.done.turn, { call: fx.call })
    expect(u).toMatchObject({ ok: true, data: { text: 'Took back 0 changes. 1 could not be taken back: they were changed since, or need someone else.' } })
    expect(u.data.kept).toEqual([{ kind: 'projects', id: SALT, project: SALT, reason: 'not_found' }])
  })

  it('the company\'s switches, as the server reads them: the assistant off, attached files off, money off', async () => {
    let row = { assistant_on: false, allow_money: true, allow_files: true }
    const settings = { loadAssistantSettings: async () => ({ ok: true, settings: { ...row } }) }
    const { fx, pipe } = fixtures({ settings: () => settings })
    expect(await sendTurn(turnBody('hello'), { call: fx.call })).toMatchObject({ ok: false, status: 403, code: 'assistant_off', message: BEFORE_TURN.assistant_off.sentence })
    expect(await undoTurn(globalThis.crypto.randomUUID(), { call: fx.call })).toMatchObject({ ok: false, status: 403, code: 'assistant_off' })
    row = { assistant_on: true, allow_money: true, allow_files: false }
    const conv = conversation()
    const f = await attach(fx, csv('a\n'), conv)
    expect(await sendTurn(turnBody('', { conversation: conv, message: 'a', files: [f] }), { call: fx.call })).toMatchObject({ ok: false, status: 403, code: 'files_off', message: BEFORE_TURN.files_off.sentence })
    expect((await sendTurn(turnBody('hello'), { call: fx.call })).ok).toBe(true)
    row = { assistant_on: true, allow_money: false, allow_files: true }
    const r = await sendTurn(turnBody('move Salt Hours to the next stage'), { call: fx.call })
    expect(r.done.text).toBe(TOOL_REFUSALS.switched_off)
    expect(r.done.changes).toEqual([])
    expect((await pipe.getProjectSales(SALT)).sales_stage).toBe('bidding')
    // The control: all on, the same ask changes it.
    row = { assistant_on: true, allow_money: true, allow_files: true }
    expect((await sendTurn(turnBody('move Salt Hours to the next stage'), { call: fx.call })).done.changes).toHaveLength(1)
  })

  it('a question is answered, never acted on', async () => {
    const { fx, pipe } = fixtures()
    const r = await sendTurn(turnBody('What stage is Salt Hours at?'), { call: fx.call })
    expect(r.done.changes).toEqual([])
    expect((await pipe.getProjectSales(SALT)).sales_stage).toBe('bidding')
  })

  it('no Pipeline stand-in yet: the server\'s "not here yet", and nothing else', async () => {
    const { fx } = fixtures({ pipeline: () => null })
    const r = await sendTurn(turnBody('move Salt Hours to the next stage'), { call: fx.call })
    expect(r.done.text).toBe(TOOL_REFUSALS.not_ready)
    expect(r.done.changes).toEqual([])
  })

  it('the script: an ask starts with its verb and is no question; the stage is the one after "to"; a chance is a whole number with its %', () => {
    expect(parseAsk('Move Salt Hours to active')).toEqual({ stage: 'active', chance: null })
    expect(parseAsk('move it to the next stage')).toEqual({ stage: 'next', chance: null })
    expect(parseAsk('please move Salt Hours to active')).toEqual({ stage: 'active', chance: null })
    expect(parseAsk('can you move it to the next stage')).toEqual({ stage: 'next', chance: null })
    expect(parseAsk('move Billboard teaser from bidding to active')).toEqual({ stage: 'active', chance: null })
    expect(parseAsk('move Salt Hours to bidding, not active')).toEqual({ stage: 'bidding', chance: null })
    expect(parseAsk('move it to the inactive pile')).toBe(null)
    expect(parseAsk('set the award chance to 75%')).toEqual({ stage: null, chance: 75 })
    expect(parseAsk('set the award chance of Acme spring launch to 60%')).toEqual({ stage: null, chance: 60 })
    expect(parseAsk('set the award chance of Acme storefront film to 70% before it goes active')).toEqual({ stage: null, chance: 70 })
    for (const none of ['next stage', 'What stage is Salt Hours at?', 'what changed', 'Remind me to move Salt Hours to Delivered on Friday',
      "Don't move Salt Hours to delivered", 'should we move Salt Hours to active', 'set the award chance to 0.6',
      'set the award chance to 62.5%', 'set the award chance to -5%', 'set the award chance for phase 2 to 60%']) {
      expect(parseAsk(none), none).toBe(null)
    }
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

  it('a refused kind is refused when it is read, before any upload, with the chip\'s sentence', async () => {
    const read = await readChatFile(new File(['MZ'], 'setup.exe', { type: 'application/octet-stream' }))
    expect(read.refused?.message).toBe(chatFileWords().wrongKind('setup.exe'))
  })

  it('a reference deleted, in another person\'s folder, or a day old is the server\'s file_not_found', async () => {
    let now = Date.parse('2026-12-09T10:00:00Z')
    const { fx } = fixtures({ clock: () => now })
    const conv = conversation()
    const ask = (f) => sendTurn(turnBody('', { conversation: conv, message: f.name, files: [f] }), { call: fx.call })
    const kept = await attach(fx, csv('k\n', 'kept.csv'), conv)
    const gone = await attach(fx, csv('a\n'), conv)
    await deleteChatFiles([gone.ref], fx.client)
    // At the same moment: the one deleted is not found, the one kept is read (the delete is what did it).
    expect(await ask(gone)).toMatchObject({ ok: false, status: 400, code: 'file_not_found', message: BEFORE_TURN.file_not_found.sentence })
    expect((await ask(kept)).ok).toBe(true)
    const theirs = { ref: `${SOMEONE}/${conv}/${conversation()}.csv`, name: 'theirs.csv', type: 'text/csv', size: 2 }
    expect((await ask(theirs)).code).toBe('file_not_found')
    now += 25 * 60 * 60 * 1000 // a day and an hour: unswept, but past the read rule's day
    expect((await ask(kept)).code).toBe('file_not_found')
  })

  it('the bucket keeps the write rule: another person\'s folder, an empty file and a picture over 7 MB are refused; the day\'s 51st file says the day is full', async () => {
    const { fx } = fixtures()
    const conv = conversation()
    const file = csv('x\n')
    const read = await readChatFile(file)
    await expect(uploadChatFile({ userId: SOMEONE, conversation: conv, file, kind: read.kind, client: fx.client })).rejects.toThrow(uploadFailedWords('cues.csv'))
    const empty = new File([], 'empty.csv', { type: 'text/csv' })
    await expect(uploadChatFile({ userId: ME, conversation: conv, file: empty, kind: read.kind, client: fx.client })).rejects.toThrow(uploadFailedWords('empty.csv'))
    const png = (await readChatFile(new File([new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])], 'a.png', { type: 'image/png' }))).kind
    const big = new File([new Uint8Array(CHAT_FILE_LIMITS.imageBytes + 1)], 'big.png', { type: 'image/png' })
    await expect(uploadChatFile({ userId: ME, conversation: conv, file: big, kind: png, client: fx.client })).rejects.toThrow(uploadFailedWords('big.png'))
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
    expect(await fx.call('assistant-files-sweep', {})).toEqual({ ok: true, status: 200, data: { removed: 1 } })
    now -= 2 * 60 * 60 * 1000 // back inside the read rule's day for the fresh one: what is left is what the sweep left
    expect((await sendTurn(turnBody('', { conversation: conv, message: fresh.name, files: [fresh] }), { call: fx.call })).ok).toBe(true)
    expect((await sendTurn(turnBody('', { conversation: conv, message: old.name, files: [old] }), { call: fx.call })).code).toBe('file_not_found')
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

describe('the seams: with the fixtures on, the canned assistant answers and neither the server\'s caller nor the cloud client is used', () => {
  it('on: a turn, Undo, an upload, a delete and the sweep go to the fixtures; the control: off, the server is asked', async () => {
    let now = Date.parse('2026-12-09T10:00:00Z')
    const { fx, pipe } = fixtures({ clock: () => now })
    fixturesOn()
    installDevFixtures({ assistant: fx })
    const r = await sendTurn(turnBody('move Salt Hours to the next stage'))
    expect(r.ok).toBe(true)
    expect((await pipe.getProjectSales(SALT)).sales_stage).toBe('active')
    expect((await undoTurn(r.done.turn)).ok).toBe(true)
    const conv = conversation()
    const file = csv('a\n')
    const read = await readChatFile(file)
    const ref = await uploadChatFile({ userId: ME, conversation: conv, file, kind: read.kind })
    expect(ref).toMatch(new RegExp(`^${ME}/`))
    const old = await uploadChatFile({ userId: ME, conversation: conv, file, kind: read.kind })
    const ask = (r) => sendTurn(turnBody('', { conversation: conv, message: 'a.csv', files: [{ ref: r, name: 'a.csv', type: 'text/csv', size: 2 }] }))
    await deleteChatFiles([ref])
    // The delete through the seam, at the same moment as the control that was not deleted.
    expect((await ask(ref)).code).toBe('file_not_found')
    expect((await ask(old)).ok).toBe(true)
    now += 25 * 60 * 60 * 1000
    // The only ping in this file, so the hour's throttle cannot have spent it.
    expect(pingChatFilesSweep({ now })).toBe(true)
    await new Promise((resolve) => setTimeout(resolve, 0))
    now -= 25 * 60 * 60 * 1000
    // Back inside the day: only the sweep through the seam can have taken it.
    expect((await ask(old)).code).toBe('file_not_found')
    expect(edge.calls).toEqual([])
    expect(cloud.touched).toEqual([])

    // The control: with the fixtures off the same call goes to the server's caller.
    fixturesOff()
    const off = await sendTurn(turnBody('hello'))
    expect(off).toMatchObject({ ok: false, code: 'network' })
    expect(edge.calls.map((c) => c[0])).toEqual(['assistant-chat'])
  })

  it('on, but the canned assistant missing (the fixtures failed to load): nothing is sent, and the cloud client is not used', async () => {
    fixturesOn()
    installDevFixtures({})
    expect(await sendTurn(turnBody('hello'))).toMatchObject({ ok: false, code: 'network' })
    expect(await undoTurn(globalThis.crypto.randomUUID())).toMatchObject({ ok: false, code: 'network' })
    const file = csv('a\n')
    const read = await readChatFile(file)
    await expect(uploadChatFile({ userId: ME, conversation: conversation(), file, kind: read.kind })).rejects.toThrow(uploadFailedWords('cues.csv'))
    await deleteChatFiles([`${ME}/${conversation()}/${conversation()}.csv`])
    expect(edge.calls).toEqual([])
    expect(cloud.touched).toEqual([])
  })

  it('over the fixtures as installed: the admin\'s change reaches the Pipeline\'s stand-in, its live signal fires, and Undo puts it back', async () => {
    const built = buildDevFixtures({})
    fixturesOn()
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
    expect(cloud.touched).toEqual([])
  })

  it('over the fixtures as installed: the manager changes the project they manage, and is refused by role on another', async () => {
    const built = buildDevFixtures({ variant: 'manager' })
    fixturesOn()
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
    fixturesOn()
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

  it('over the fixtures as installed: attached files are off in the company\'s settings, so a file is refused; switched on by the admin, it goes through', async () => {
    const built = buildDevFixtures({})
    fixturesOn()
    installDevFixtures(built)
    const conv = conversation()
    const file = csv('shot,cue\n1,open\n')
    const read = await readChatFile(file)
    const ref = await uploadChatFile({ userId: built.permissions.userId, conversation: conv, file, kind: read.kind })
    const f = { ref, name: 'cues.csv', type: 'text/csv', size: file.size }
    expect(await sendTurn(turnBody('', { conversation: conv, message: 'cues.csv', files: [f] }))).toMatchObject({ ok: false, status: 403, code: 'files_off', message: BEFORE_TURN.files_off.sentence })
    expect((await built.assistantAdmin.settings.saveAssistantSettings(WORKSPACE_ID, { allow_files: true })).ok).toBe(true)
    const r = await sendTurn(turnBody('', { conversation: conv, message: 'cues.csv', files: [f] }))
    expect(r.ok).toBe(true)
    expect(r.done.text).toContain('cues.csv: 2 lines of text')
    expect(edge.calls).toEqual([])
    expect(cloud.touched).toEqual([])
  })

  it('the road\'s switch is on with the fixtures, and off without them (a dev build, no VITE_ASSISTANT_CHAT)', async () => {
    fixturesOff()
    vi.resetModules()
    expect((await import('../../agent/assistantSwitch.js')).ASSISTANT_CHAT).toBe(false)
    fixturesOn()
    vi.resetModules()
    expect((await import('../../agent/assistantSwitch.js')).ASSISTANT_CHAT).toBe(true)
  })
})
