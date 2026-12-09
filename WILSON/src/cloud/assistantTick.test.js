// =============================================================================
// assistantTick.test.js: the assistant's hourly tick, with fakes only (no
// database, no Slack, no model, no network: fetch is a trap).
//
//   1. The door (assistant-tick/handler.ts): only a live ticket gets in, the
//      flood guard fails closed, the caller gives no other input.
//   2. When a brief is due: no time zone, no brief; the hour; weekly replaces
//      daily; once a day (the save decides, and nothing is sent without it).
//   3. The brief's words take every figure from pipelineCompute.
//   4. Reminders: to their owner by direct message, never a channel; nothing
//      claimed or sent with Slack off or without a confirmed link; claim
//      first, release when Slack refuses, so two runs never send twice.
//   5. Each step on its own: one failing does not stop the others.
// Each guard has a control: a copy of the guard's input that only it refuses.
// =============================================================================

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { handleTick, ticketOf, TICK_BODY_MAX } from '../../supabase/functions/assistant-tick/handler.ts'
import { briefDue, buildBrief, startOfLocalDay, plain } from '../../supabase/functions/_shared/assistantTick/brief.ts'
import { runTick, sendReminders, makeBrief, reminderText } from '../../supabase/functions/_shared/assistantTick/run.ts'
import { tickDb } from '../../supabase/functions/_shared/assistantTick/db.ts'
import { pipelineOverview } from '../../supabase/functions/_shared/pipelineCompute.ts'

const FN = join(__dirname, '..', '..', 'supabase', 'functions')

beforeEach(() => {
  vi.stubGlobal('fetch', vi.fn(async () => { throw new Error('no network in this test') }))
})
afterEach(() => { vi.unstubAllGlobals() })

const T1 = '18200000-0000-4000-8000-000000000001'

// ── 1. The door ─────────────────────────────────────────────────────────────

function door(over = {}) {
  const ran = []
  const deps = {
    flooded: async () => false,
    claim: async (t) => t === T1,
    address: () => '203.0.113.7',
    waitUntil: (p) => { ran.push(p) },
    work: async () => 'worked',
    ...over,
  }
  return { deps, ran }
}
const knock = (body, init = {}) => new Request('https://x.example.invalid/functions/v1/assistant-tick', {
  method: 'POST', body: typeof body === 'string' ? body : JSON.stringify(body), ...init,
})

describe('the door', () => {
  it('a live ticket: 202, and the work runs after the answer', async () => {
    const { deps, ran } = door()
    const res = await handleTick(knock({ ticket: T1 }), deps)
    expect(res.status).toBe(202)
    expect(ran).toHaveLength(1)
  })

  it('a ticket the database refuses (invented, replayed, old): 403 and nothing runs', async () => {
    const { deps, ran } = door()
    const res = await handleTick(knock({ ticket: '18200000-0000-4000-8000-0000000000ff' }), deps)
    expect(res.status).toBe(403)
    expect(ran).toHaveLength(0)
  })

  it('a claim that throws is a refusal', async () => {
    const { deps, ran } = door({ claim: async () => { throw new Error('db down') } })
    expect((await handleTick(knock({ ticket: T1 }), deps)).status).toBe(403)
    expect(ran).toHaveLength(0)
  })

  it('the flood guard fails closed: over the limit, or not askable, refuses before the claim', async () => {
    const claim = vi.fn(async () => true)
    for (const flooded of [async () => true, async () => { throw new Error('limiter down') }]) {
      const { deps, ran } = door({ flooded, claim })
      expect((await handleTick(knock({ ticket: T1 }), deps)).status).toBe(429)
      expect(ran).toHaveLength(0)
    }
    expect(claim).not.toHaveBeenCalled()
  })

  it('only POST', async () => {
    const { deps } = door()
    expect((await handleTick(new Request('https://x.example.invalid/', { method: 'GET' }), deps)).status).toBe(405)
  })

  it('the body is exactly a ticket: anything more, less or else is refused before the claim', async () => {
    const claim = vi.fn(async () => true)
    const { deps } = door({ claim })
    for (const body of [{}, { ticket: 'not-a-uuid' }, { ticket: T1, workspace: 'x' }, [T1], 'null', 'nope']) {
      expect((await handleTick(knock(body), deps)).status).toBe(400)
    }
    expect((await handleTick(knock('x'.repeat(TICK_BODY_MAX + 1)), deps)).status).toBe(413)
    expect(claim).not.toHaveBeenCalled()
    expect(ticketOf(JSON.stringify({ ticket: T1 }))).toBe(T1)
  })

  it('the work takes no input from the request', () => {
    const src = readFileSync(join(FN, 'assistant-tick', 'handler.ts'), 'utf8')
    expect(src).toMatch(/work: \(\) => Promise<unknown>/)
    expect(src).toMatch(/deps\.work\(\)/)
  })
})

// ── 2. When a brief is due ─────────────────────────────────────────────────

const BASE = { brief_daily: true, brief_weekly: false, brief_hour: 8, brief_weekday: 1, brief_timezone: 'Europe/London', assistant_on: true, allow_money: true }
// 2026-12-09 is a Wednesday (weekday 3). London is UTC+0 in December.
const AT = (iso) => new Date(iso)

describe('when a brief is due', () => {
  it('no time zone, no brief (and a control: the same settings with one are due)', () => {
    expect(briefDue({ ...BASE, brief_timezone: null }, AT('2026-12-09T09:00:00Z'))).toEqual({ due: false, why: 'no_time_zone' })
    expect(briefDue({ ...BASE, brief_timezone: '' }, AT('2026-12-09T09:00:00Z')).due).toBe(false)
    expect(briefDue(BASE, AT('2026-12-09T09:00:00Z')).due).toBe(true)
  })

  it('a zone that does not exist is no brief', () => {
    expect(briefDue({ ...BASE, brief_timezone: 'Mars/Olympus' }, AT('2026-12-09T09:00:00Z'))).toEqual({ due: false, why: 'bad_time_zone' })
  })

  it('both off: none', () => {
    expect(briefDue({ ...BASE, brief_daily: false }, AT('2026-12-09T09:00:00Z'))).toEqual({ due: false, why: 'off' })
  })

  it('the first tick at or after the hour, in the company zone', () => {
    expect(briefDue(BASE, AT('2026-12-09T07:59:00Z')).due).toBe(false)
    expect(briefDue(BASE, AT('2026-12-09T08:00:00Z')).due).toBe(true)
    // New York is UTC-5: 08:00 there is 13:00 UTC.
    const ny = { ...BASE, brief_timezone: 'America/New_York' }
    expect(briefDue(ny, AT('2026-12-09T12:00:00Z')).due).toBe(false)
    const d = briefDue(ny, AT('2026-12-09T13:00:00Z'))
    expect(d).toMatchObject({ due: true, kind: 'daily', day: '2026-12-09', since: '2026-12-09T05:00:00.000Z' })
  })

  it('the weekly brief replaces the daily one on its weekday, and only then', () => {
    const both = { ...BASE, brief_weekly: true, brief_weekday: 3 }
    expect(briefDue(both, AT('2026-12-09T09:00:00Z'))).toMatchObject({ due: true, kind: 'weekly' })
    expect(briefDue(both, AT('2026-12-10T09:00:00Z'))).toMatchObject({ due: true, kind: 'daily' })
    const weeklyOnly = { ...both, brief_daily: false }
    expect(briefDue(weeklyOnly, AT('2026-12-10T09:00:00Z')).due).toBe(false)
  })

  it('the start of a local day across a clock change', () => {
    expect(startOfLocalDay(2026, 3, 29, 'Europe/London').toISOString()).toBe('2026-03-29T00:00:00.000Z')
    expect(startOfLocalDay(2026, 3, 30, 'Europe/London').toISOString()).toBe('2026-03-29T23:00:00.000Z')
    expect(startOfLocalDay(2026, 12, 9, 'Asia/Tokyo').toISOString()).toBe('2026-12-08T15:00:00.000Z')
    // Santiago skips midnight on 2026-09-06: the day starts at 01:00 there (UTC-3), 04:00 UTC.
    expect(startOfLocalDay(2026, 9, 6, 'America/Santiago').toISOString()).toBe('2026-09-06T04:00:00.000Z')
    expect(startOfLocalDay(2026, 9, 7, 'America/Santiago').toISOString()).toBe('2026-09-07T03:00:00.000Z')
  })
})

// ── 3. The brief's words ───────────────────────────────────────────────────

const DEALS = [
  { project_id: 'p1', bid_budget: 80000, actual_budget: null, award_chance: 60,
    projects: { id: 'p1', title: 'Zenith spot', sales_stage: 'bidding', budget_currency: 'USD', client_id: null, start_date: '2026-12-11', end_date: null } },
  { project_id: 'p2', bid_budget: 25000.5, actual_budget: null, award_chance: null,
    projects: { id: 'p2', title: 'Billboard launch', sales_stage: 'active', budget_currency: 'EUR', client_id: 'c1', start_date: '2026-02-01', end_date: '2026-12-31' } },
]
const PAYMENTS = [{ id: 'pay1', project_id: 'p2', label: 'Deposit', amount: 5000, due: '2026-12-01', invoiced_on: '2026-11-20', paid_on: null }]

describe('the brief\'s words', () => {
  it('every figure is pipelineCompute\'s', () => {
    const now = AT('2026-12-09T09:00:00Z')
    const due = briefDue(BASE, now)
    const brief = buildBrief({ deals: DEALS, payments: PAYMENTS, lastChanges: [] }, due, now, 14, true)
    const o = pipelineOverview({ deals: DEALS, payments: PAYMENTS, lastChanges: [], reminders: [], quietDays: 14 }, { now, timeZone: 'Europe/London' })
    expect(brief.figures).toEqual(o.headline)
    expect(brief.text).toContain('Bid pipeline: $80,000.00.')
    expect(brief.text).toContain('Revenue this year: €25,000.50.')
    expect(brief.text).toContain('Overdue: 1 (€5,000.00).')
    expect(brief.text).toMatch(/^Daily brief for 2026-12-09/)
  })

  it('the weekly one lists the open bids', () => {
    const now = AT('2026-12-09T09:00:00Z')
    const due = briefDue({ ...BASE, brief_weekly: true, brief_weekday: 3 }, now)
    const brief = buildBrief({ deals: DEALS, payments: [], lastChanges: [] }, due, now, 14, true)
    expect(brief.text).toContain('Open bids, largest first:')
    expect(brief.text).toContain('- Zenith spot (Bidding): $80,000.00, 60%')
  })

  it('with the money switch off, no amount, total or payment is in it (control: on, they are)', () => {
    const now = AT('2026-12-09T09:00:00Z')
    const due = briefDue({ ...BASE, brief_weekly: true, brief_weekday: 3 }, now)
    const off = buildBrief({ deals: DEALS, payments: PAYMENTS, lastChanges: [] }, due, now, 14, false)
    expect(off.text).not.toMatch(/[0-9],[0-9]{3}|[0-9][.][0-9]{2}|Bid pipeline|Revenue|Outstanding|Overdue|Deposit|Invoice|Chase/)
    expect(off.figures).toBeNull()
    expect(off.text).toContain('- Zenith spot (Bidding)')
    expect(off.text).not.toContain('60%')
    const on = buildBrief({ deals: DEALS, payments: PAYMENTS, lastChanges: [] }, due, now, 14, true)
    expect(on.text).toMatch(/[0-9],[0-9]{3}[.][0-9]{2}/)
  })

  it('a title is put in as plain words, never markup or a new line', () => {
    expect(plain('*Acme*\n<!channel> `x`')).toBe('Acme !channel x')
  })

  it('no stage anywhere: one plain line', () => {
    const now = AT('2026-12-09T09:00:00Z')
    const brief = buildBrief({ deals: [], payments: [], lastChanges: [] }, briefDue(BASE, now), now, 14, true)
    expect(brief.text).toContain('nothing in the pipeline')
  })

  it('brief.ts imports pipelineCompute and nothing else (no model, no network)', () => {
    const src = readFileSync(join(FN, '_shared', 'assistantTick', 'brief.ts'), 'utf8')
    const imports = [...src.matchAll(/^import .* from '([^']+)'/gm)].map((m) => m[1])
    expect(imports).toEqual(['../pipelineCompute.ts'])
    expect(src).not.toMatch(/fetch\(|anthropic|ModelCall|api\.anthropic|x-api-key/i)
  })
})

// ── A fake database and a fake Slack ────────────────────────────────────────

function fakeDb(over = {}) {
  const state = {
    reminders: [
      { id: 'r1', user_id: 'u-sam', body: 'Call Acme', due_at: '2026-12-09T08:00:00Z', project_id: null, client_id: null, claimed: false, sent: false },
      { id: 'r2', user_id: 'u-lee', body: 'Chase Zenith', due_at: '2026-12-09T08:00:00Z', project_id: null, client_id: null, claimed: false, sent: false },
    ],
    lastBriefAt: null,
    briefs: [],
    calls: [],
  }
  const db = {
    companies: async () => [{ workspace_id: 'ws-acme', settings: { ...BASE } }],
    tidy: async (ws) => { state.calls.push(['tidy', ws]); return 0 },
    dueReminders: async (ws) => { state.calls.push(['due', ws]); return state.reminders.filter((r) => !r.claimed && !r.sent) },
    claimReminder: async (ws, id) => {
      state.calls.push(['claim', ws, id])
      const r = state.reminders.find((x) => x.id === id)
      if (!r || r.claimed || r.sent) return false
      r.claimed = true
      return true
    },
    releaseReminder: async (ws, id) => { state.calls.push(['release', ws, id]); const r = state.reminders.find((x) => x.id === id); if (r && !r.sent) r.claimed = false; return true },
    reminderSent: async (ws, id) => { state.calls.push(['sent', ws, id]); const r = state.reminders.find((x) => x.id === id); r.sent = true; return true },
    briefData: async () => ({ deals: DEALS, payments: PAYMENTS, lastChanges: [] }),
    saveBrief: async (ws, brief, since) => {
      state.calls.push(['saveBrief', ws])
      if (state.lastBriefAt !== null && state.lastBriefAt >= since) return false
      state.lastBriefAt = since
      state.briefs.push(brief)
      return true
    },
    ...over,
  }
  return { db, state }
}

function fakeSlack(over = {}) {
  const sent = []
  const links = { 'u-sam': 'U0ACME0SAM', 'u-lee': 'U0ACME0LEE' }
  const company = {
    slackUserOf: async (u) => links[u] ?? null,
    directMessage: async (to, text) => { sent.push({ to, text }) },
    deliverBrief: async (text) => { sent.push({ to: 'brief', text }); return 'channel' },
    ...over,
  }
  return { company, sent, links }
}

// ── 4. Reminders ───────────────────────────────────────────────────────────

describe('reminders', () => {
  it('each goes to its owner by direct message, to a person id, never a channel', async () => {
    const { db, state } = fakeDb()
    const { company, sent } = fakeSlack()
    expect(await sendReminders(db, company, 'ws-acme')).toBe(2)
    expect(sent.map((s) => s.to)).toEqual(['U0ACME0SAM', 'U0ACME0LEE'])
    for (const s of sent) expect(s.to).toMatch(/^[UW]/)
    expect(state.reminders.every((r) => r.sent)).toBe(true)
  })

  it('the port offers a direct message only: there is no way to post a reminder in a channel', () => {
    const src = readFileSync(join(FN, '_shared', 'assistantTick', 'run.ts'), 'utf8')
    const body = src.slice(src.indexOf('export async function sendReminders'), src.indexOf('export async function makeBrief'))
    expect(body).toMatch(/slack\.directMessage\(to, /)
    expect(body).not.toMatch(/deliverBrief|post\(|channel/i)
  })

  it('Slack off: nothing is claimed and nothing is sent (control: on, both go)', async () => {
    const { db, state } = fakeDb()
    expect(await sendReminders(db, null, 'ws-acme')).toBe(0)
    expect(state.calls.filter((c) => c[0] === 'claim' || c[0] === 'due')).toEqual([])
    const { company } = fakeSlack()
    expect(await sendReminders(db, company, 'ws-acme')).toBe(2)
  })

  it('a person with no confirmed link: not claimed, left for the pet', async () => {
    const { db, state } = fakeDb()
    const { company, sent, links } = fakeSlack()
    delete links['u-lee']
    expect(await sendReminders(db, company, 'ws-acme')).toBe(1)
    expect(sent.map((s) => s.to)).toEqual(['U0ACME0SAM'])
    expect(state.calls.filter((c) => c[0] === 'claim').map((c) => c[2])).toEqual(['r1'])
    expect(state.reminders.find((r) => r.id === 'r2')).toMatchObject({ claimed: false, sent: false })
  })

  it('Slack refuses: the claim is released, and the next tick sends it', async () => {
    const { db, state } = fakeDb()
    let fail = true
    const { company, sent } = fakeSlack({ directMessage: async (to, text) => { if (fail) throw new Error('slack: ratelimited'); sent.push({ to, text }) } })
    expect(await sendReminders(db, company, 'ws-acme')).toBe(0)
    expect(state.reminders.every((r) => !r.claimed && !r.sent)).toBe(true)
    fail = false
    expect(await sendReminders(db, company, 'ws-acme')).toBe(2)
  })

  it('two runs at once never send one reminder twice: the claim decides', async () => {
    const { db } = fakeDb()
    const { company, sent } = fakeSlack()
    await Promise.all([sendReminders(db, company, 'ws-acme'), sendReminders(db, company, 'ws-acme')])
    expect(sent).toHaveLength(2)
    // Control: without the claim's answer being heeded, the second run sends again.
    const { db: db2 } = fakeDb({ claimReminder: async () => true })
    const { company: c2, sent: sent2 } = fakeSlack()
    await Promise.all([sendReminders(db2, c2, 'ws-acme'), sendReminders(db2, c2, 'ws-acme')])
    expect(sent2.length).toBeGreaterThan(2)
  })

  it('the words are the reminder\'s own, on one line', () => {
    expect(reminderText({ body: 'Call\nAcme ' })).toBe('Reminder: Call Acme')
  })
})

// ── The brief, end to end with fakes ───────────────────────────────────────

describe('the brief, once a day', () => {
  it('made, saved and delivered once; a second run that day neither saves nor sends', async () => {
    const { db, state } = fakeDb()
    const { company, sent } = fakeSlack()
    const row = { workspace_id: 'ws-acme', settings: BASE }
    expect(await makeBrief(db, company, row, AT('2026-12-09T08:00:00Z'))).toBe(1)
    expect(await makeBrief(db, company, row, AT('2026-12-09T09:00:00Z'))).toBe(0)
    expect(state.briefs).toHaveLength(1)
    expect(state.briefs[0]).toMatchObject({ kind: 'daily', day: '2026-12-09' })
    expect(typeof state.briefs[0].text).toBe('string')
    expect(sent.filter((s) => s.to === 'brief')).toHaveLength(1)
    // the next day it is made again
    expect(await makeBrief(db, company, row, AT('2026-12-10T08:00:00Z'))).toBe(1)
  })

  it('control: a save that always says yes would send twice in a day', async () => {
    const { db } = fakeDb({ saveBrief: async () => true })
    const { company, sent } = fakeSlack()
    const row = { workspace_id: 'ws-acme', settings: BASE }
    await makeBrief(db, company, row, AT('2026-12-09T08:00:00Z'))
    await makeBrief(db, company, row, AT('2026-12-09T09:00:00Z'))
    expect(sent.filter((s) => s.to === 'brief')).toHaveLength(2)
  })

  it('no time zone: no data read, nothing saved', async () => {
    const briefData = vi.fn()
    const { db, state } = fakeDb({ briefData })
    await makeBrief(db, null, { workspace_id: 'ws-acme', settings: { ...BASE, brief_timezone: null } }, AT('2026-12-09T09:00:00Z'))
    expect(briefData).not.toHaveBeenCalled()
    expect(state.briefs).toHaveLength(0)
  })

  it('the money switch reaches the brief from the company settings', async () => {
    const { db, state } = fakeDb()
    await makeBrief(db, null, { workspace_id: 'ws-acme', settings: { ...BASE, allow_money: false } }, AT('2026-12-09T09:00:00Z'))
    expect(state.briefs[0].text).not.toMatch(/Bid pipeline/)
  })

  it('Slack off: the brief is only saved', async () => {
    const { db, state } = fakeDb()
    expect(await makeBrief(db, null, { workspace_id: 'ws-acme', settings: BASE }, AT('2026-12-09T09:00:00Z'))).toBe(1)
    expect(state.briefs).toHaveLength(1)
  })
})

// ── 5. One tick ────────────────────────────────────────────────────────────

describe('one tick', () => {
  it('a failing step is written down and the others still run', async () => {
    const { db, state } = fakeDb({ tidy: async () => { throw new Error('boom') } })
    const { company } = fakeSlack()
    const out = await runTick({ db, slack: { slackFor: async () => company }, now: () => AT('2026-12-09T09:00:00Z') })
    expect(out.map((o) => [o.step, o.ok])).toEqual([['tidy', false], ['reminders', true], ['brief', true]])
    expect(state.briefs).toHaveLength(1)
  })

  it('a company whose assistant is off: only tidy runs; nothing read for Slack, claimed or saved', async () => {
    const { db, state } = fakeDb({ companies: async () => [{ workspace_id: 'ws-acme', settings: { ...BASE, assistant_on: false } }] })
    const slackFor = vi.fn(async () => fakeSlack().company)
    const out = await runTick({ db, slack: { slackFor }, now: () => AT('2026-12-09T09:00:00Z') })
    expect(out.map((o) => o.step)).toEqual(['tidy'])
    expect(slackFor).not.toHaveBeenCalled()
    expect(state.calls.filter((c) => c[0] !== 'tidy')).toEqual([])
    // Control: switched on, the other steps run.
    const { db: db2 } = fakeDb()
    const out2 = await runTick({ db: db2, slack: { slackFor }, now: () => AT('2026-12-09T09:00:00Z') })
    expect(out2.map((o) => o.step)).toEqual(['tidy', 'reminders', 'brief'])
  })

  it('a Slack port that cannot be read sends nothing', async () => {
    const { db, state } = fakeDb()
    await runTick({ db, slack: { slackFor: async () => { throw new Error('x') } }, now: () => AT('2026-12-09T09:00:00Z') })
    expect(state.calls.filter((c) => c[0] === 'claim')).toEqual([])
  })

  it('every database call names one company', async () => {
    const calls = []
    const client = { rpc: async (fn, args) => { calls.push([fn, args]); return { data: fn === 'assistant_tick_companies' ? [] : null, error: null } } }
    const db = tickDb(client)
    await db.tidy('ws-1'); await db.dueReminders('ws-1'); await db.claimReminder('ws-1', 'r'); await db.releaseReminder('ws-1', 'r')
    await db.reminderSent('ws-1', 'r'); await db.briefData('ws-1'); await db.saveBrief('ws-1', {}, 'x')
    expect(calls).toHaveLength(7)
    for (const [fn, args] of calls) {
      expect(fn).toMatch(/^assistant_tick_/)
      expect(args.p_workspace).toBe('ws-1')
    }
  })

  it('a refused database call throws (fetch-like answers resolve for every status)', async () => {
    const db = tickDb({ rpc: async () => ({ data: true, error: { code: '42501', message: 'no' } }) })
    await expect(db.claimReminder('ws-1', 'r')).rejects.toThrow(/42501/)
  })
})
