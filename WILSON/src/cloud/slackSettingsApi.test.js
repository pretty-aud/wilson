// =============================================================================
// slackSettingsApi.test.js — what the Slack calls send, and which words a
// refusal reaches the screen in. callEdgeFunction is a fake that records each
// call; nothing here reaches a network.
//
// 🚨 The trust rule: the server's own sentence is shown only for its 4xx, 502
// and 503 answers. Any other 5xx text never reaches the screen, and the
// sign-in refusals keep the Admin terminal's fixed words.
// =============================================================================

import { describe, it, expect, beforeEach, vi } from 'vitest'

vi.mock('./auth/supabaseClient', () => ({ supabase: {} }))
const fake = vi.hoisted(() => ({ calls: [], answer: null }))
vi.mock('./edgeFunctions', () => ({
  callEdgeFunction: async (name, body, opts) => {
    fake.calls.push({ name, body: JSON.parse(JSON.stringify(body)), opts })
    return fake.answer
  },
}))

const api = await import('./slackSettingsApi.js')

const refusal = (status, error, detail) => ({ ok: false, status, code: error, data: { error, ...(detail ? { detail } : {}) }, words: null })
const SERVER = 'A sentence written by the server.'

beforeEach(() => {
  fake.calls.length = 0
  fake.answer = { ok: true, status: 200, data: { ok: true } }
})

describe('🚨 which words a refusal reaches the screen in', () => {
  it('a 500 that carries a sentence never shows it', async () => {
    fake.answer = refusal(500, 'server_error', SERVER)
    const r = await api.slackPeople()
    expect(r).toMatchObject({ ok: false, status: 500, code: 'server_error' })
    expect(r.words).not.toContain(SERVER)
    expect(r.words).toBe('Slack’s settings could not be reached (500). Try again.')
  })

  it('a 409 and a 503 with a sentence show it', async () => {
    fake.answer = refusal(409, 'already_linked', SERVER)
    expect((await api.slackLink('U0ACME0KIM', 'u-kim')).words).toBe(SERVER)
    fake.answer = refusal(503, 'not_live', SERVER)
    expect((await api.slackPeople()).words).toBe(SERVER)
    fake.answer = refusal(502, 'unreachable', SERVER)
    expect((await api.slackTest()).words).toBe(SERVER)
  })

  it('with no sentence, the contract\'s own words', async () => {
    fake.answer = refusal(503, 'not_live')
    expect((await api.slackPeople()).words).toBe('This server is not allowed to talk to Slack yet, so nothing was sent to Slack.')
    fake.answer = refusal(404, 'not_member')
    expect((await api.slackLink('U0ACME0KIM', 'u-kim')).words).toBe('That WILSON account is not an active member of this company.')
    fake.answer = refusal(409, 'not_full_member')
    expect((await api.slackLink('U0ACME0KIM', 'u-kim')).words).toMatch(/^That Slack person is a guest, a bot, deactivated/)
  })

  it('a known code keeps its fixed words even when the server sent a sentence', async () => {
    for (const [status, code, words] of [
      [403, 'forbidden', 'Only an active admin of this company can change Slack.'],
      [403, 'mfa_required', 'This needs a fresh sign-in with your authenticator code. Sign out and back in, then try again.'],
      [404, 'http_404', 'Slack is not set up on this server yet.'],
    ]) {
      fake.answer = refusal(status, code, SERVER)
      expect((await api.slackDisconnect()).words).toBe(words)
    }
  })
})

describe('the four new calls send the contract\'s actions', () => {
  it('people, link, unlink and clear, to slack-settings, with exactly their fields', async () => {
    fake.answer = { ok: true, status: 200, data: { ok: true, people: [], cut: false } }
    expect(await api.slackPeople()).toEqual({ ok: true, data: { ok: true, people: [], cut: false } })
    await api.slackLink('U0ACME0KIM', 'u-kim')
    await api.slackUnlink('U0ACME0SAM')
    await api.slackDisconnect()
    expect(fake.calls.map((c) => [c.name, c.body])).toEqual([
      ['slack-settings', { action: 'people' }],
      ['slack-settings', { action: 'link', slackUserId: 'U0ACME0KIM', userId: 'u-kim' }],
      ['slack-settings', { action: 'unlink', slackUserId: 'U0ACME0SAM' }],
      ['slack-settings', { action: 'clear' }],
    ])
    expect(fake.calls.every((c) => c.opts?.timeoutMs === 30000)).toBe(true)
  })
})
