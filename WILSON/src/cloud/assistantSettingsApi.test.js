// =============================================================================
// assistantSettingsApi.test.js — the Assistant section's reads and writes.
//
// The database is a fake that records every call (no network). What is pinned:
// a refusal is said in words and never as the raw error; the screen never
// sends a column the database stamps (or the company id); quiet days outside
// 1 to 90 never reach the database; an UPDATE that changes no row is followed
// by an INSERT (no row yet), and a refused INSERT is a refusal; usage reads
// only the four values it adds up, and adds them up per window, surface and
// person.
// =============================================================================

import { describe, it, expect, beforeEach, vi } from 'vitest'

const calls = vi.hoisted(() => ({ list: [], answers: [] }))

function builder(table) {
  const rec = { table, ops: [] }
  calls.list.push(rec)
  const b = {}
  for (const op of ['select', 'update', 'insert', 'eq', 'like', 'gte', 'order', 'range']) {
    b[op] = (...args) => { rec.ops.push([op, ...args]); return b }
  }
  const settle = () => Promise.resolve(calls.answers.shift() ?? { data: null, error: null })
  b.maybeSingle = () => { rec.ops.push(['maybeSingle']); return settle() }
  b.then = (res, rej) => settle().then(res, rej)
  return b
}

vi.mock('./auth/supabaseClient', () => ({ supabase: { from: (t) => builder(t) } }))

const api = await import('./assistantSettingsApi.js')
const {
  settingsRefusalWords, saveAssistantSettings, loadAssistantSettings, validQuietDays,
  summarizeUsage, usageWindows, loadAssistantUsage, DEFAULT_SETTINGS, NOT_ON_SERVER,
} = api

beforeEach(() => { calls.list.length = 0; calls.answers.length = 0 })

const RLS = { code: '42501', message: 'new row violates row-level security policy for table "workspace_assistant_settings"' }

describe('a refusal, in words', () => {
  it('never shows the raw row-security error', () => {
    const w = settingsRefusalWords(RLS)
    expect(w).toBe('Only an admin of this company can change the assistant’s settings.')
    expect(w).not.toMatch(/row-level|violates|policy/)
  })
  it('a fresh two-factor sign-in is asked for in words', () => {
    expect(settingsRefusalWords({ code: '42501', message: 'aal2 required' })).toMatch(/authenticator code/)
  })
  it('a sentence the database wrote for people is shown as it is', () => {
    expect(settingsRefusalWords({ code: '42501', message: 'Only a live admin may switch the assistant on.' }))
      .toBe('Only a live admin may switch the assistant on.')
  })
  it('a missing table says the settings are not on this server yet', () => {
    expect(settingsRefusalWords({ code: '42P01', message: 'relation does not exist' })).toBe(NOT_ON_SERVER)
  })
  it('a bad value, and anything else, is a plain sentence', () => {
    expect(settingsRefusalWords({ code: '23514', message: 'violates check constraint x' })).toMatch(/not allowed/)
    expect(settingsRefusalWords({ code: 'XX000', message: 'internal' })).toMatch(/could not be saved/)
  })
})

describe('reading the settings', () => {
  it('no row means every default: every switch off, quiet days 14', async () => {
    calls.answers.push({ data: null, error: null })
    const r = await loadAssistantSettings('w-1')
    expect(r.ok).toBe(true)
    expect(r.settings).toEqual(DEFAULT_SETTINGS)
    expect(Object.entries(r.settings).filter(([k, v]) => /^(assistant_on|allow_)/.test(k) && v === true)).toEqual([])
    expect(calls.list[0].ops).toContainEqual(['eq', 'workspace_id', 'w-1'])
  })
  it('a missing table is a state, not a crash', async () => {
    calls.answers.push({ data: null, error: { code: 'PGRST205', message: 'not found' } })
    const r = await loadAssistantSettings('w-1')
    expect(r).toMatchObject({ ok: false, missing: true, words: NOT_ON_SERVER })
  })
  it('🚨 a table without a newer column yet (42703) is also not on this server yet', async () => {
    calls.answers.push({ data: null, error: { code: '42703', message: 'column workspace_assistant_settings.quiet_days does not exist' } })
    const r = await loadAssistantSettings('w-1')
    expect(r).toMatchObject({ ok: false, missing: true, words: NOT_ON_SERVER })
    expect(settingsRefusalWords({ code: '42703', message: 'column x does not exist' })).toBe(NOT_ON_SERVER)
  })
})

describe('saving the settings', () => {
  it('sends only what the screen may change: never the company id or a stamped column', async () => {
    calls.answers.push({ data: [{ ...DEFAULT_SETTINGS, assistant_on: true }], error: null })
    await saveAssistantSettings('w-1', {
      assistant_on: true, workspace_id: 'w-2', assistant_on_by: 'u-x', assistant_on_at: 'now', updated_by: 'u-x',
    })
    const update = calls.list[0].ops.find((o) => o[0] === 'update')
    expect(update[1]).toEqual({ assistant_on: true })
  })
  it('an UPDATE that changed no row is followed by an INSERT of the same fields', async () => {
    calls.answers.push({ data: [], error: null })
    calls.answers.push({ data: [{ ...DEFAULT_SETTINGS, quiet_days: 30 }], error: null })
    const r = await saveAssistantSettings('w-1', { quiet_days: 30 })
    expect(r).toMatchObject({ ok: true, settings: { quiet_days: 30 } })
    expect(calls.list).toHaveLength(2)
    expect(calls.list[1].ops.find((o) => o[0] === 'insert')[1]).toEqual({ quiet_days: 30 })
  })
  it('a refused INSERT is a refusal in words', async () => {
    calls.answers.push({ data: [], error: null })
    calls.answers.push({ data: null, error: RLS })
    const r = await saveAssistantSettings('w-1', { allow_money: true })
    expect(r.ok).toBe(false)
    expect(r.words).toMatch(/Only an admin/)
  })
  it('two first changes at once: the INSERT that loses the race updates the new row instead', async () => {
    calls.answers.push({ data: [], error: null })
    calls.answers.push({ data: null, error: { code: '23505', message: 'duplicate key value violates unique constraint' } })
    calls.answers.push({ data: [{ ...DEFAULT_SETTINGS, brief_daily: true }], error: null })
    const r = await saveAssistantSettings('w-1', { brief_daily: true })
    expect(r).toMatchObject({ ok: true, settings: { brief_daily: true } })
    expect(calls.list.map((c) => c.ops.find((o) => o[0] === 'update' || o[0] === 'insert')[0])).toEqual(['update', 'insert', 'update'])
  })
  it('quiet days refuses 0 and 91 (and a fraction) without asking the database', async () => {
    for (const n of [0, 91, 2.5, -1, '14']) {
      const r = await saveAssistantSettings('w-1', { quiet_days: n })
      expect(r.ok).toBe(false)
      expect(r.words).toMatch(/1 to 90/)
    }
    expect(calls.list).toHaveLength(0)
    expect(validQuietDays(1)).toBe(true)
    expect(validQuietDays(90)).toBe(true)
    expect(validQuietDays(0)).toBe(false)
    expect(validQuietDays(91)).toBe(false)
  })
})

describe('usage', () => {
  const now = new Date(2026, 11, 20, 12)
  const days = (n) => new Date(now.getTime() - n * 86400000).toISOString()
  const rows = [
    { actor_user_id: 'u-sam', created_at: days(1), tool: 'assistant.app', input_tokens: '100', output_tokens: '20' },
    { actor_user_id: 'u-sam', created_at: days(2), tool: 'assistant.slack', input_tokens: 50, output_tokens: 5 },
    { actor_user_id: 'u-lee', created_at: days(25), tool: 'assistant.app', input_tokens: 10, output_tokens: 1 },
    { actor_user_id: null, created_at: days(3), tool: 'assistant.scheduled', input_tokens: 7, output_tokens: 3 },
    { actor_user_id: 'u-kim', created_at: days(1), tool: 'deck.generate', input_tokens: 999, output_tokens: 999 },
  ]

  it('the two windows: from the 1st of this month, and the last 30 days', () => {
    const w = usageWindows(now)
    expect(w.month).toEqual(new Date(2026, 11, 1))
    expect(w.since).toEqual(w.last30)
  })
  it('adds up requests and tokens by surface and by person, inside the window only', () => {
    const month = summarizeUsage(rows, usageWindows(now).month)
    expect(month.total).toEqual({ requests: 3, tokensIn: 157, tokensOut: 28 })
    expect(month.bySurface.slack).toEqual({ requests: 1, tokensIn: 50, tokensOut: 5 })
    expect(month.people[0]).toMatchObject({ userId: 'u-sam', requests: 2 })
    expect(month.people.find((p) => p.userId === 'u-lee')).toBeUndefined()
    const last30 = summarizeUsage(rows, usageWindows(now).last30)
    expect(last30.total.requests).toBe(4)
  })
  it('reads only the four values it adds up, this company, the assistant\'s rows only', async () => {
    calls.answers.push({ data: rows.slice(0, 2), error: null })
    const r = await loadAssistantUsage('w-1', usageWindows(now).since)
    expect(r).toMatchObject({ ok: true, capped: false })
    const ops = calls.list[0].ops
    const select = ops.find((o) => o[0] === 'select')[1]
    expect(select).not.toMatch(/message|\*|context(?!->>)/)
    expect(ops).toContainEqual(['eq', 'workspace_id', 'w-1'])
    expect(ops).toContainEqual(['like', 'context->>tool', 'assistant.%'])
  })
  it('a full page asks for the next one', async () => {
    calls.answers.push({ data: Array.from({ length: 1000 }, () => rows[0]), error: null })
    calls.answers.push({ data: [rows[1]], error: null })
    const r = await loadAssistantUsage('w-1', usageWindows(now).since)
    expect(r.rows).toHaveLength(1001)
    expect(calls.list[1].ops).toContainEqual(['range', 1000, 1999])
  })
})
