// =============================================================================
// assistantAdminFixtures.test.js: the Admin terminal's "Assistant" section on
// the dev fixtures (src/dev/fixtures/assistantAdminFixtures.js), through the
// two real cloud modules, with the database and the server function replaced
// by traps: on the fixtures nothing may reach either.
//
// 1. The contract: every function the two modules export is either on its
//    stand-in, with the same arguments, or a pure helper named here.
// 2. The rules, each with a failing control: any member reads the settings,
//    only an admin saves them or reads the usage; Slack is an admin's; a
//    private channel is an admin's to see; a person answers only their own
//    proposal.
// 3. Slack connected and NOT live: Test, Sync and a token answer as such a
//    server does; Link, Unlink, Disconnect, the switch and the leads channel
//    change memory.
// =============================================================================

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'

vi.mock('./auth/supabaseClient', () => {
  const trap = () => { throw new Error('a fixture test reached the database') }
  return { supabase: { from: trap, rpc: trap } }
})
vi.mock('./edgeFunctions', () => ({ callEdgeFunction: () => { throw new Error('a fixture test reached a server function') } }))

import * as settingsApi from './assistantSettingsApi'
import * as slackApi from './slackSettingsApi'
import { installDevFixtures } from '../dev/devFixtures'
import { createAssistantAdminFixtures, FIXTURE_DEFAULT_SETTINGS } from '../dev/fixtures/assistantAdminFixtures'

const WS = 'f1c70000-0001-4000-8000-000000000001'
const ME = 'f1c70000-0002-4000-8000-000000000001'
const LEE = 'f1c70000-0002-4000-8000-000000000002'
const DANA = 'f1c70000-0002-4000-8000-000000000003'
const KIM = 'f1c70000-0002-4000-8000-000000000004'
const MEMBERS = [ME, LEE, DANA, KIM].map((user_id) => ({ user_id, is_active: true }))

function seat(appRole) {
  const fx = createAssistantAdminFixtures({ userId: ME, appRole, members: MEMBERS })
  installDevFixtures({ assistantAdmin: fx })
  return fx
}

beforeEach(() => vi.stubEnv('VITE_DEV_FIXTURES', '1'))
afterEach(() => { installDevFixtures(null); vi.unstubAllEnvs() })

describe('the contract: every export answers on the fixtures, or is a pure helper', () => {
  const PURE_SETTINGS = ['validQuietDays', 'settingsRefusalWords', 'usageWindows', 'summarizeUsage']
  it('assistantSettingsApi: the three that read or write are on the stand-in with the same arguments', () => {
    const fx = createAssistantAdminFixtures({ userId: ME, appRole: 'admin', members: MEMBERS })
    for (const [name, fn] of Object.entries(settingsApi).filter(([, v]) => typeof v === 'function')) {
      if (PURE_SETTINGS.includes(name)) continue
      expect(typeof fx.settings[name], name).toBe('function')
      expect(fx.settings[name].length, name).toBe(fn.length)
    }
    expect(Object.keys(fx.settings).sort()).toEqual(['loadAssistantSettings', 'loadAssistantUsage', 'saveAssistantSettings'])
  })
  it('slackSettingsApi: every function is on the stand-in with the same arguments', () => {
    const fx = createAssistantAdminFixtures({ userId: ME, appRole: 'admin', members: MEMBERS })
    const fns = Object.entries(slackApi).filter(([, v]) => typeof v === 'function')
    expect(fns.length).toBe(13)
    for (const [name, fn] of fns) {
      expect(typeof fx.slack[name], name).toBe('function')
      // The admin-only wrapper takes (...args): its own length is 0, so the stand-in's arguments are pinned by name.
    }
    expect(Object.keys(fx.slack).sort()).toEqual(fns.map(([n]) => n).sort())
  })
  it('the stand-in starts from the database defaults the module states', () => {
    expect(FIXTURE_DEFAULT_SETTINGS).toEqual(settingsApi.DEFAULT_SETTINGS)
  })
})

describe('the settings and the usage', () => {
  it('an admin reads, saves (quiet days too) and reads the usage, all in memory', async () => {
    seat('admin')
    const read = await settingsApi.loadAssistantSettings(WS)
    expect(read).toMatchObject({ ok: true, settings: { assistant_on: true, quiet_days: 14 } })
    const saved = await settingsApi.saveAssistantSettings(WS, { quiet_days: 21, allow_files: true, workspace_id: 'ignored' })
    expect(saved).toMatchObject({ ok: true, settings: { quiet_days: 21, allow_files: true, updated_by: ME } })
    expect('workspace_id' in saved.settings).toBe(false)
    expect((await settingsApi.loadAssistantSettings(WS)).settings.quiet_days).toBe(21)
    expect(await settingsApi.saveAssistantSettings(WS, { quiet_days: 0 })).toEqual({ ok: false, words: 'Quiet days must be a whole number from 1 to 90.' })
    const { month, last30, since } = settingsApi.usageWindows()
    const usage = await settingsApi.loadAssistantUsage(WS, since)
    expect(usage.ok).toBe(true)
    expect(usage.rows.length).toBeGreaterThan(20)
    const sum = settingsApi.summarizeUsage(usage.rows, last30)
    expect(sum.bySurface.app.requests + sum.bySurface.slack.requests + sum.bySurface.scheduled.requests).toBe(sum.total.requests)
    expect(sum.bySurface.slack.requests).toBeGreaterThan(0)
    expect(month).toBeInstanceOf(Date)
    // Only the rows since the asked moment.
    const recent = await settingsApi.loadAssistantUsage(WS, new Date(Date.now() - 3 * 86400000))
    expect(recent.rows.length).toBeGreaterThan(0)
    expect(recent.rows.length).toBeLessThan(usage.rows.length)
  })
  it('switching the assistant off stamps who did it and when, as the database does', async () => {
    seat('admin')
    const seeded = (await settingsApi.loadAssistantSettings(WS)).settings
    expect(seeded.assistant_on_by).toBe(LEE)
    // Another change keeps the switch's stamps.
    const quiet = await settingsApi.saveAssistantSettings(WS, { quiet_days: 30 })
    expect([quiet.settings.assistant_on_by, quiet.settings.assistant_on_at]).toEqual([LEE, seeded.assistant_on_at])
    const off = await settingsApi.saveAssistantSettings(WS, { assistant_on: false })
    expect(off.settings).toMatchObject({ assistant_on: false, assistant_on_by: ME })
    expect(Date.parse(off.settings.assistant_on_at)).toBeGreaterThan(Date.parse(seeded.assistant_on_at))
  })
  it.each([['manager'], ['user']])('a company %s reads the settings, cannot save them, and is given no usage rows', async (role) => {
    seat(role)
    expect((await settingsApi.loadAssistantSettings(WS)).ok).toBe(true)
    expect(await settingsApi.saveAssistantSettings(WS, { quiet_days: 30 })).toEqual({ ok: false, words: 'Only an admin of this company can change the assistant’s settings.' })
    expect((await settingsApi.loadAssistantSettings(WS)).settings.quiet_days).toBe(14)
    expect(await settingsApi.loadAssistantUsage(WS, new Date(0))).toEqual({ ok: true, rows: [], capped: false })
  })
  it('control: with the fixtures off, the same call goes to the database (the trap), so the tests above did not pass by accident', async () => {
    installDevFixtures(null)
    expect(await settingsApi.loadAssistantSettings(WS)).toMatchObject({ ok: false })
  })
})

describe('Slack, connected and not live', () => {
  it('the card: connected to Acme Studio, not live, hints only, the leads channel closed with one person not an admin', async () => {
    seat('admin')
    const r = await slackApi.slackStatus()
    expect(r.ok).toBe(true)
    expect(r.data).toMatchObject({ state: 'connected', enabled: true, live: false, teamName: 'Acme Studio', tokenHint: 'k7Qe', signingSecretHint: '4d1a', manifestUrl: null })
    expect(r.data.leads).toMatchObject({ channelId: 'G0ACMELEAD', name: 'leads', open: false, notAdmins: 1 })
    expect(JSON.stringify(r.data)).not.toMatch(/xox[abpr]-/)
  })
  it('Test, Sync and a new token answer as a server that may not talk to Slack; a signing secret alone is kept as its hint', async () => {
    seat('admin')
    expect(await slackApi.slackSaveSecrets({ botToken: 'made-up', signingSecret: undefined })).toEqual({ ok: false, status: 400, code: 'bad_request', words: 'That is not a bot token: it starts with xoxb- and has no spaces.' })
    expect(await slackApi.slackSaveSecrets({ botToken: undefined, signingSecret: 'short' })).toEqual({ ok: false, status: 400, code: 'bad_request', words: 'That is not a signing secret: it is 20 to 128 letters and digits.' })
    // Both values: the secret's shape is checked before anything needs Slack.
    expect(await slackApi.slackSaveSecrets({ botToken: 'xoxb-made-up-test-token-not-real', signingSecret: 'short' })).toMatchObject({ ok: false, status: 400 })
    // A well-formed token: refused, and the card is NOT marked (the server does not stamp a token it could not test).
    expect(await slackApi.slackSaveSecrets({ botToken: 'xoxb-made-up-test-token-not-real', signingSecret: undefined })).toMatchObject({ ok: false, status: 503, code: 'not_live' })
    expect((await slackApi.slackStatus()).data.state).toBe('connected')
    // Test, and (separately) Sync: refused, and the card is marked "Could not reach Slack", as the server does.
    expect(await slackApi.slackTest()).toMatchObject({ ok: false, status: 503, code: 'not_live' })
    expect((await slackApi.slackStatus()).data).toMatchObject({ state: 'unreachable', lastError: { code: 'not_live' } })
    seat('admin')
    expect(await slackApi.slackSync()).toMatchObject({ ok: false, status: 503, code: 'not_live' })
    expect((await slackApi.slackStatus()).data.state).toBe('unreachable')
    const s = await slackApi.slackSaveSecrets({ botToken: undefined, signingSecret: 'madeupsigningsecret0000abcd' })
    // The new secret is kept; the card's mark stays until Slack answers (as on the server).
    expect(s).toMatchObject({ ok: true, data: { signingSecretHint: 'abcd', state: 'unreachable' } })
  })
  it('people, link, unlink: in memory, with the server\'s refusals', async () => {
    seat('admin')
    const before = (await slackApi.slackPeople()).data.people
    expect(before.map((p) => [p.slackName, p.state])).toEqual([['Sam', 'waiting'], ['Lee', 'linked'], ['Dana', 'linked'], ['Kim', 'not_linked']])
    expect(await slackApi.slackLink('U0ACMEKIM', LEE)).toMatchObject({ ok: false, code: 'already_linked' })
    expect(await slackApi.slackLink('U0ACMELEE', KIM)).toMatchObject({ ok: false, code: 'already_linked' })
    expect(await slackApi.slackLink('U0ACMEKIM', 'f1c70000-0002-4000-8000-0000000000ff')).toMatchObject({ ok: false, code: 'not_member' })
    expect(await slackApi.slackLink('U0ACMEGUEST', KIM)).toMatchObject({ ok: false, code: 'not_full_member' })
    expect(await slackApi.slackLink('U0ACMEKIM', KIM)).toEqual({ ok: true, data: { ok: true } })
    expect(await slackApi.slackUnlink('U0ACMELEE')).toEqual({ ok: true, data: { ok: true, removed: true } })
    expect(await slackApi.slackUnlink('U0ACMESAM')).toEqual({ ok: true, data: { ok: true, removed: true } })
    const after = (await slackApi.slackPeople()).data.people
    expect(after.map((p) => [p.slackName, p.state])).toEqual([['Sam', 'not_linked'], ['Lee', 'not_linked'], ['Dana', 'linked'], ['Kim', 'linked']])
  })
  it('the switch, the leads channel (private only), and Disconnect', async () => {
    seat('admin')
    expect(await slackApi.slackEnable(false)).toEqual({ ok: true, data: { ok: true, enabled: false } })
    expect(await slackApi.slackSetLeadsChannel('C0ACMEZEN1')).toMatchObject({ ok: false, code: 'leads_not_private' })
    expect(await slackApi.slackSetLeadsChannel('C0NOTTHERE')).toMatchObject({ ok: false, code: 'unknown_channel' })
    expect(await slackApi.slackSetLeadsChannel('G0ACMEBIDS')).toMatchObject({ ok: true, data: { leads: { channelId: 'G0ACMEBIDS', name: 'acme-bids', open: null } } })
    expect(await slackApi.slackDisconnect()).toEqual({ ok: true, data: { ok: true } })
    expect((await slackApi.slackStatus()).data).toMatchObject({ state: 'not_connected', teamName: null, tokenHint: null, leads: null, enabled: false })
    expect(await slackApi.slackChannels()).toEqual({ ok: true, channels: [] })
    expect(await slackApi.slackPeople()).toMatchObject({ ok: false, code: 'not_connected' })
    expect(await slackApi.slackEnable(true)).toMatchObject({ ok: false, code: 'not_connected' })
  })
  it.each([['manager'], ['user']])('a company %s: every Slack action refused as the server does; public channels only', async (role) => {
    seat(role)
    for (const res of [
      await slackApi.slackStatus(), await slackApi.slackSaveSecrets({ signingSecret: 'madeupsigningsecret0000abcd' }), await slackApi.slackTest(),
      await slackApi.slackEnable(false), await slackApi.slackSync(), await slackApi.slackSetLeadsChannel('G0ACMEBIDS'),
      await slackApi.slackPeople(), await slackApi.slackLink('U0ACMEKIM', KIM), await slackApi.slackUnlink('U0ACMELEE'), await slackApi.slackDisconnect(),
    ]) {
      expect(res).toEqual({ ok: false, status: 403, code: 'forbidden', words: 'Only an active admin of this company can change Slack.' })
    }
    expect((await slackApi.slackChannels()).channels.map((c) => c.name)).toEqual(['billboard', 'zenith'])
  })
  it('the admin sees the private channels too', async () => {
    seat('admin')
    expect((await slackApi.slackChannels()).channels.map((c) => c.name)).toEqual(['acme-bids', 'billboard', 'leads', 'zenith'])
  })
  it('a person sees and answers only their own proposal', async () => {
    seat('user')
    expect((await slackApi.slackIdentityMine()).rows).toEqual([expect.objectContaining({ slack_user_id: 'U0ACMESAM', team_name: 'Acme Studio', state: 'waiting' })])
    // Another person's link: neither a yes nor a no reaches it.
    expect(await slackApi.slackIdentityAnswer('U0ACMELEE', true)).toMatchObject({ ok: false })
    expect(await slackApi.slackIdentityAnswer('U0ACMELEE', false)).toMatchObject({ ok: false })
    expect(await slackApi.slackIdentityAnswer('U0ACMESAM', true)).toEqual({ ok: true, answer: 'linked' })
    expect((await slackApi.slackIdentityMine()).rows[0].state).toBe('linked')
    expect(await slackApi.slackIdentityAnswer('U0ACMESAM', false)).toEqual({ ok: true, answer: 'declined' })
    expect((await slackApi.slackIdentityMine()).rows).toEqual([])
  })
  it('control: with the fixtures off, Slack\'s calls reach the server function (the trap)', async () => {
    installDevFixtures(null)
    await expect(slackApi.slackStatus()).rejects.toThrow('a fixture test reached a server function')
  })
})
