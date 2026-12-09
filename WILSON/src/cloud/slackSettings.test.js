// =============================================================================
// slackSettings.test.js: the Admin terminal's Slack card on the server
// (supabase/functions/slack-settings/index.ts), run whole through edgeHarness
// with a fake Slack behind the environment switch.
//
// The secrets are never returned, logged or echoed in an error: every answer
// of every test below is checked for the token, the signing secret and their
// sealed forms (afterEach).
// =============================================================================

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { loadFunction, seatCaller, post, answerOf, SUPABASE_URL, VERIFIED_TOTP } from './edgeHarness.js'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { sealSlackSecret } from '../../supabase/functions/_shared/slackSecretCrypto.ts'
import { SLACK_BOT_SCOPES, SLACK_BOT_EVENTS } from '../../supabase/functions/_shared/slackManifest.ts'
import { WS, TEAM, BOT, SIGNING, TOKEN, MASTER, PEOPLE, LEADS, fakeSlack, slackUser, acmeWorld } from './slackTestKit.js'

vi.mock('https://esm.sh/@supabase/supabase-js@2.45.4', async () => ({
  createClient: (await import('./edgeHarness.js')).createClient,
}))

let answers
let logged
let worlds
let sealedToken, sealedSigning
beforeEach(async () => {
  answers = []
  logged = []
  worlds = []
  vi.stubEnv('WILSON_SLACK_KEY_SECRET', MASTER)
  sealedToken = await sealSlackSecret(TOKEN)
  sealedSigning = await sealSlackSecret(SIGNING)
  vi.unstubAllEnvs()
  for (const m of ['error', 'warn', 'log', 'info', 'debug']) {
    vi.spyOn(console, m).mockImplementation((...a) => { logged.push(a.map((x) => (typeof x === 'string' ? x : JSON.stringify(x))).join(' ')) })
  }
})
afterEach(() => {
  // Every answer, every console line, every log row's context: no secret, and no sealed form,
  // neither the test's nor any the function itself sealed during the test.
  const sealedNow = worlds.flatMap((s) => s.state.secrets.flatMap((r) => [r.bot_token_ciphertext, r.signing_secret_ciphertext])).filter(Boolean)
  const contexts = worlds.flatMap((s) => s.events.map((e) => JSON.stringify(e)))
  for (const text of [...answers, ...logged, ...contexts]) {
    for (const secret of [TOKEN, SIGNING, sealedToken, sealedSigning, ...sealedNow]) expect(text).not.toContain(secret)
  }
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
  vi.restoreAllMocks()
})

const ADMIN_ROW = { user_id: PEOPLE.sam.user, app_role: 'admin', display_name: 'Sam' }

/** A company, its admin signed in, and a fake Slack behind the switch. */
async function setUp({ live = true, world = {}, slack = fakeSlack(), role = 'admin', crypto = true, seat = null } = {}) {
  const { w, state } = acmeWorld({
    ...world,
    members: [ADMIN_ROW, ...(world.members ?? [])],
  })
  const events = []
  w.table('app_events', (q) => { events.push(q.values); return { data: null, error: null } })
  const { token } = seatCaller(w, { userId: PEOPLE.sam.user, workspaceId: WS, role, ...(seat ?? {}) })
  worlds.push({ state, events })
  const fetch = vi.fn(async (url, init) => slack.http({ url: String(url), ...init }))
  vi.stubGlobal('fetch', fetch)
  const env = { ...(crypto ? { WILSON_SLACK_KEY_SECRET: MASTER } : {}), ...(live ? { WILSON_SLACK_LIVE: '1' } : {}) }
  const { handler } = await loadFunction(vi, 'slack-settings', env)
  const call = async (body) => {
    const a = await answerOf(await handler(post(body, { token })))
    answers.push(a.text)
    return a
  }
  return { call, w, state, slack, fetch, events }
}

const notConnected = { conn: { team_id: null, team_name: null, bot_user_id: null, enabled: false } }
const connected = () => ({ secrets: { bot_token_ciphertext: sealedToken, bot_token_hint: '0000', signing_secret_ciphertext: sealedSigning, signing_secret_hint: '6789' } })

describe('who may ask', () => {
  it('a company member who is not an admin is refused, and Slack is never asked', async () => {
    const { call, fetch } = await setUp({ role: 'user', world: { members: [{ ...ADMIN_ROW, app_role: 'user' }] } })
    const a = await call({ action: 'status' })
    expect(a.status).toBe(403)
    expect(fetch).not.toHaveBeenCalled()
  })
  it('an unknown action is 400 and names the ten', async () => {
    const { call } = await setUp()
    const a = await call({ action: 'probe' })
    expect(a.status).toBe(400)
    expect(a.json.detail).toBe('action must be one of status, set, clear, test, enable, sync, people, link, unlink, set_leads')
  })
})

describe('status', () => {
  it('not connected: the line, the switches, the address and the manifest; nothing asked of Slack', async () => {
    const { call, fetch } = await setUp({ live: false, world: notConnected })
    const a = await call({ action: 'status' })
    expect(a.status).toBe(200)
    expect(a.json).toMatchObject({
      ok: true, state: 'not_connected', enabled: false, live: false, cryptoConfigured: true,
      teamName: null, tokenHint: null, signingSecretHint: null, leads: null,
      eventsUrl: `${SUPABASE_URL}/functions/v1/slack-events`,
    })
    expect(a.json.manifest.display_information.name).toBe('WILSON')
    expect(a.json.manifest.oauth_config.scopes.bot).toEqual([...SLACK_BOT_SCOPES])
    expect(a.json.manifest.settings.event_subscriptions).toEqual({ request_url: `${SUPABASE_URL}/functions/v1/slack-events`, bot_events: [...SLACK_BOT_EVENTS] })
    expect(a.json.manifestUrl.startsWith('https://api.slack.com/apps?new_app=1&manifest_json=')).toBe(true)
    expect(JSON.parse(decodeURIComponent(a.json.manifestUrl.split('manifest_json=')[1]))).toEqual(a.json.manifest)
    expect(fetch).not.toHaveBeenCalled()
  })
  it.each([
    ['connected', {}],
    ['refusing', { last_delivery_at: '2026-12-09T09:00:00Z', last_refused_at: '2026-12-09T09:05:00Z' }],
    ['connected', { last_delivery_at: '2026-12-09T09:06:00Z', last_refused_at: '2026-12-09T09:05:00Z' }],
    ['unreachable', { last_error_code: 'token_revoked', last_error_at: '2026-12-09T09:05:00Z' }],
  ])('%s, from the stamps', async (state, conn) => {
    const { call } = await setUp({ world: { ...connected(), conn } })
    const a = await call({ action: 'status' })
    expect(a.json.state).toBe(state)
    expect([a.json.tokenHint, a.json.signingSecretHint]).toEqual(['0000', '6789'])
  })
})

describe('set: the secrets go in once and never come out', () => {
  it('with Slack switched off on this server: not_live, nothing saved, nothing sent', async () => {
    const { call, fetch, state } = await setUp({ live: false, world: notConnected })
    const a = await call({ action: 'set', botToken: TOKEN, signingSecret: SIGNING })
    expect(a.status).toBe(503)
    expect(a.json).toEqual({ error: 'not_live', detail: 'This server is not allowed to talk to Slack yet, so nothing was sent to Slack.' })
    expect(fetch).not.toHaveBeenCalled()
    expect(state.secrets[0].bot_token_ciphertext).toBeUndefined()
  })
  it('tests the token with Slack, then seals both and answers the hints only', async () => {
    const { call, slack, state, events } = await setUp({ world: notConnected })
    const a = await call({ action: 'set', botToken: TOKEN, signingSecret: SIGNING })
    expect(a.status).toBe(200)
    expect(a.json).toEqual({ ok: true, state: 'connected', teamName: 'Acme Studio', tokenHint: TOKEN.slice(-4), signingSecretHint: SIGNING.slice(-4) })
    expect(slack.calls).toEqual([{ method: 'auth.test', args: {}, auth: `Bearer ${TOKEN}` }])
    const row = state.secrets[0]
    expect(row.bot_token_ciphertext).not.toContain(TOKEN)
    expect(row.signing_secret_ciphertext).not.toContain(SIGNING)
    expect(state.conn[0]).toMatchObject({ team_id: TEAM, team_name: 'Acme Studio', bot_user_id: BOT })
    expect(events).toEqual([expect.objectContaining({ code: 'WIL-4140', context: { bot_token_hint: TOKEN.slice(-4), signing_secret_hint: SIGNING.slice(-4), team_id: TEAM } })])
  })
  it('refuses what is not a token or a signing secret, without echoing it', async () => {
    const { call, fetch } = await setUp({ world: notConnected })
    const a = await call({ action: 'set', botToken: 'xoxp-a-user-token-0000000' })
    expect(a.status).toBe(400)
    expect(a.text).not.toContain('xoxp-a-user-token')
    const b = await call({ action: 'set', signingSecret: 'short' })
    expect(b.status).toBe(400)
    expect(b.text).not.toContain('short"')
    expect(fetch).not.toHaveBeenCalled()
  })
  it('a token Slack refuses is not saved, and the reason is in words', async () => {
    const slack = fakeSlack({ errors: { 'auth.test': 'invalid_auth' } })
    const { call, state } = await setUp({ slack, world: notConnected })
    const a = await call({ action: 'set', botToken: TOKEN, signingSecret: SIGNING })
    expect(a.status).toBe(502)
    expect(a.json).toEqual({ error: 'slack_refused', code: 'invalid_auth', detail: 'Slack did not accept the bot token. Copy the Bot User OAuth Token again (it starts with xoxb-).' })
    expect(state.secrets[0].bot_token_ciphertext).toBeUndefined()
  })
  it('a Slack workspace already connected to another company is refused', async () => {
    const { call, w, state } = await setUp({ world: notConnected })
    state.conn.push({ workspace_id: '22222222-2222-4222-8222-222222222222', team_id: TEAM })
    const a = await call({ action: 'set', botToken: TOKEN, signingSecret: SIGNING })
    expect(a.status).toBe(409)
    expect(a.json.error).toBe('other_company')
    expect(state.secrets[0].bot_token_ciphertext).toBeUndefined()
    expect(w.count((c) => c.name === 'workspace_slack_secrets' && c.op === 'upsert')).toBe(0)
  })
  it('a signing secret alone needs a token saved first; once there, it replaces only itself and clears "refusing"', async () => {
    const a = await (await setUp({ world: notConnected })).call({ action: 'set', signingSecret: SIGNING })
    expect([a.status, a.json.error]).toEqual([409, 'not_connected'])
    const { call, state, fetch } = await setUp({ world: { ...connected(), conn: { last_refused_at: '2026-12-09T09:05:00Z' } } })
    const b = await call({ action: 'set', signingSecret: 'new0signing0secret0abcdef0123' })
    expect(b.status).toBe(200)
    expect(b.json.signingSecretHint).toBe('0123')
    expect(state.secrets[0].bot_token_ciphertext).toBe(sealedToken)
    expect(state.conn[0].last_refused_at).toBeNull()
    expect(fetch).not.toHaveBeenCalled()
  })
  it('with no master key on this server: nothing is saved', async () => {
    const { call, fetch } = await setUp({ crypto: false, world: notConnected })
    const a = await call({ action: 'set', botToken: TOKEN, signingSecret: SIGNING })
    expect([a.status, a.json.error]).toEqual([503, 'crypto_unavailable'])
    expect(fetch).not.toHaveBeenCalled()
  })
})

describe('the switch, test and clear', () => {
  it('cannot be turned on before Slack is connected; once connected it can, with a log line', async () => {
    const a = await (await setUp({ world: notConnected })).call({ action: 'enable', on: true })
    expect([a.status, a.json.error]).toEqual([409, 'not_connected'])
    const { call, state, events } = await setUp({ world: { ...connected(), conn: { enabled: false } } })
    const b = await call({ action: 'enable', on: true })
    expect(b.json).toEqual({ ok: true, enabled: true })
    expect(state.conn[0].enabled).toBe(true)
    expect(events.map((e) => e.code)).toEqual(['WIL-4142'])
  })
  it('test: asks Slack with the saved token and clears the last error', async () => {
    const { call, slack, state } = await setUp({ world: { ...connected(), conn: { last_error_code: 'network', last_error_at: '2026-12-09T09:00:00Z' } } })
    const a = await call({ action: 'test' })
    expect(a.json).toEqual({ ok: true, state: 'connected', teamName: 'Acme Studio' })
    expect(slack.calls.map((c) => [c.method, c.auth])).toEqual([['auth.test', `Bearer ${TOKEN}`]])
    expect(state.conn[0].last_error_code).toBeNull()
  })
  it('clear: secrets deleted, the connection emptied, the switch off, the people\'s links kept', async () => {
    const { call, state, events } = await setUp({
      world: { ...connected(), conn: { leads_channel_id: LEADS }, identities: [{ slack_user_id: 'U0SAM', user_id: PEOPLE.sam.user }], channelRows: [{ slack_channel_id: LEADS, name: 'leads' }] },
    })
    const a = await call({ action: 'clear' })
    expect(a.json).toEqual({ ok: true })
    expect(state.secrets).toEqual([])
    expect(state.conn[0]).toMatchObject({ team_id: null, enabled: false, leads_channel_id: null })
    expect(state.channels).toEqual([])
    expect(state.identities).toHaveLength(1)
    expect(events.map((e) => e.code)).toEqual(['WIL-4141'])
  })
})

describe('sync, people, link', () => {
  const lee = slackUser(PEOPLE.lee)
  const kim = slackUser(PEOPLE.kim, { is_email_confirmed: false })
  const guest = slackUser(PEOPLE.dana, { is_restricted: true })
  const slackWithPeople = () => {
    const slack = fakeSlack({ users: { U0LEE: lee, U0DANA: guest } })
    const base = slack.http
    slack.http = async (req) => {
      const method = req.url.split('/api/')[1]
      if (method === 'users.list') {
        slack.calls.push({ method, args: {} })
        return { status: 200, json: async () => ({ ok: true, members: [slackUser(PEOPLE.sam), lee, kim, guest, { id: BOT, is_bot: true, team_id: TEAM }] }) }
      }
      if (method === 'users.conversations') {
        slack.calls.push({ method, args: {} })
        return { status: 200, json: async () => ({ ok: true, channels: [{ id: 'C0ZENITH', name: 'zenith' }, { id: LEADS, name: 'leads', is_private: true }, { id: 'D0X', name: 'dm', is_im: true }] }) }
      }
      return base(req)
    }
    return slack
  }

  it('sync: the channels WILSON is in; a proposal (never a link) for a confirmed email; the leads channel checked', async () => {
    const slack = slackWithPeople()
    const { call, state } = await setUp({
      slack,
      world: {
        ...connected(), conn: { leads_channel_id: LEADS },
        identities: [{ slack_user_id: 'U0SAM', user_id: PEOPLE.sam.user }],
        matches: [{ slack_user_id: 'U0LEE', user_id: PEOPLE.lee.user }],
        members: [{ user_id: PEOPLE.lee.user, app_role: 'user' }],
      },
    })
    const a = await call({ action: 'sync' })
    expect(a.json).toMatchObject({ ok: true, channels: 2, proposed: 1, linked: 1, waiting: 1, notMatched: 1, cut: false })
    expect(state.channels.map((c) => [c.slack_channel_id, c.name, c.is_private])).toEqual([['C0ZENITH', 'zenith', false], [LEADS, 'leads', true]])
    // Asked only about the person with no link and a confirmed email; the guest and the unconfirmed are not asked.
    expect(state.rpcs.find((r) => r.name === 'slack_match_members').args.p_people).toEqual([{ slack: 'U0LEE', email: 'lee@acme.test' }])
    expect(state.identities.find((i) => i.slack_user_id === 'U0LEE')).toMatchObject({ via: 'email', user_id: PEOPLE.lee.user })
    expect(state.identities.find((i) => i.slack_user_id === 'U0LEE').confirmed_at).toBeUndefined()
    // The leads channel: nobody is in it in this Slack, so it is not open.
    expect(state.conn[0]).toMatchObject({ leads_open: false })
  })
  it('people: names from Slack at the call, each one\'s state, no email anywhere', async () => {
    const slack = slackWithPeople()
    const { call } = await setUp({ slack, world: { ...connected(), identities: [{ slack_user_id: 'U0SAM', user_id: PEOPLE.sam.user }, { slack_user_id: 'U0LEE', user_id: PEOPLE.lee.user, via: 'email', confirmed_at: null }] } })
    const a = await call({ action: 'people' })
    expect(a.json.people).toEqual([
      { slackUserId: 'U0SAM', slackName: 'Sam', state: 'linked', userId: PEOPLE.sam.user, via: 'admin' },
      { slackUserId: 'U0LEE', slackName: 'Lee', state: 'waiting', userId: PEOPLE.lee.user, via: 'email' },
      { slackUserId: 'U0KIM', slackName: 'Kim', state: 'not_linked', userId: null, via: null },
    ])
    expect(a.text).not.toContain('@acme.test')
  })
  it('link: a guest is refused; a non-member is refused; a link that exists is refused; else confirmed at once, with a log line', async () => {
    const slack = slackWithPeople()
    const { call, state, events } = await setUp({ slack, world: { ...connected(), members: [{ user_id: PEOPLE.lee.user, app_role: 'user' }, { user_id: PEOPLE.dana.user, app_role: 'user' }] } })
    expect((await call({ action: 'link', slackUserId: 'U0DANA', userId: PEOPLE.dana.user })).json.error).toBe('not_full_member')
    expect((await call({ action: 'link', slackUserId: 'U0LEE', userId: PEOPLE.kim.user })).json.error).toBe('not_member')
    const ok = await call({ action: 'link', slackUserId: 'U0LEE', userId: PEOPLE.lee.user })
    expect(ok.json).toEqual({ ok: true })
    expect(state.identities).toEqual([expect.objectContaining({ slack_user_id: 'U0LEE', user_id: PEOPLE.lee.user, via: 'admin', declined_at: null, linked_by: PEOPLE.sam.user })])
    expect(state.identities[0].confirmed_at).toEqual(expect.any(String))
    expect((await call({ action: 'link', slackUserId: 'U0LEE', userId: PEOPLE.lee.user })).json.error).toBe('already_linked')
    expect(events.map((e) => e.code)).toEqual(['WIL-4143'])
    const un = await call({ action: 'unlink', slackUserId: 'U0LEE' })
    expect(un.json).toEqual({ ok: true, removed: true })
    expect(state.identities).toEqual([])
  })
  it('set_leads: only a channel WILSON is in', async () => {
    const { call, state } = await setUp({ world: { ...connected(), channelRows: [{ slack_channel_id: LEADS, name: 'leads', is_private: true }, { slack_channel_id: 'C0OPEN', name: 'general', is_private: false }] } })
    expect((await call({ action: 'set_leads', channelId: 'C0NOTHERE' })).json.error).toBe('unknown_channel')
    expect((await call({ action: 'set_leads', channelId: 'C0OPEN' })).json.error).toBe('leads_not_private')
    const a = await call({ action: 'set_leads', channelId: LEADS })
    expect(a.json.leads).toEqual({ channelId: LEADS, name: 'leads', open: null, notAdmins: null, checkedAt: null })
    expect(state.conn[0].leads_channel_id).toBe(LEADS)
    await call({ action: 'set_leads', channelId: null })
    expect(state.conn[0].leads_channel_id).toBeNull()
  })
})

describe('review round 1: what was not pinned', () => {
  it('the admin guard: a token that says admin while the live row says user is refused; an enrolled admin needs the step-up', async () => {
    const a = await setUp({ world: { members: [] } })
    // The token says admin; the only row says user.
    a.state.members.find((m) => m.user_id === PEOPLE.sam.user).app_role = 'user'
    expect((await a.call({ action: 'status' })).status).toBe(403)
    const b = await setUp({ seat: { factors: VERIFIED_TOTP, aal: 'aal1' } })
    expect((await b.call({ action: 'status' })).json).toEqual({ error: 'mfa_required' })
  })
  it('a new token for the SAME Slack workspace (a rotation) is saved, not refused as another company\'s', async () => {
    const { call, state } = await setUp({ world: connected() })
    const a = await call({ action: 'set', botToken: 'xoxb-rotated-made-up-token-9999' })
    expect([a.status, a.json.tokenHint, a.json.state]).toEqual([200, '9999', 'connected'])
    expect(state.secrets[0].signing_secret_ciphertext).toBe(sealedSigning)
  })
  it('a token of ANOTHER Slack workspace forgets the old one: switch, leads, channels, and the old app\'s signing secret', async () => {
    const slack = fakeSlack()
    const base = slack.http
    slack.http = async (req) => (req.url.endsWith('auth.test')
      ? { status: 200, json: async () => ({ ok: true, team_id: 'T0ZENITH', team: 'Zenith Studio', user_id: 'U0WILSONZ' }) }
      : base(req))
    const { call, state } = await setUp({ slack, world: { ...connected(), conn: { enabled: true, leads_channel_id: LEADS }, channelRows: [{ slack_channel_id: LEADS, name: 'leads' }] } })
    const a = await call({ action: 'set', botToken: TOKEN })
    expect(a.json).toMatchObject({ ok: true, state: 'not_connected', teamName: 'Zenith Studio', signingSecretHint: null })
    expect(state.conn[0]).toMatchObject({ team_id: 'T0ZENITH', enabled: false, leads_channel_id: null })
    expect(state.channels).toEqual([])
  })
  it('a token Slack refuses leaves the working connection\'s line alone', async () => {
    const slack = fakeSlack({ errors: { 'auth.test': 'invalid_auth' } })
    const { call, state } = await setUp({ slack, world: connected() })
    expect((await call({ action: 'set', botToken: TOKEN })).status).toBe(502)
    expect(state.conn[0].last_error_code).toBeNull()
  })
  it('a token shorter than 20 characters is refused before Slack is asked', async () => {
    const { call, fetch } = await setUp({ world: notConnected })
    expect((await call({ action: 'set', botToken: 'xoxb-short-tok' })).status).toBe(400)
    expect(fetch).not.toHaveBeenCalled()
  })
  it('the switch needs the signing secret too', async () => {
    const { call } = await setUp({ world: { secrets: { bot_token_ciphertext: sealedToken, bot_token_hint: '0000' } } })
    expect((await call({ action: 'enable', on: true })).json.error).toBe('not_connected')
  })
  it('link refuses a bot, a deactivated person and a person of another Slack workspace', async () => {
    const slack = fakeSlack({ users: {
      U0BOT: { id: 'U0BOT', team_id: TEAM, is_bot: true }, U0GONE: { id: 'U0GONE', team_id: TEAM, deleted: true },
      U0OUT: { id: 'U0OUT', team_id: 'T0OTHER' },
    } })
    const { call } = await setUp({ slack, world: { ...connected(), members: [{ user_id: PEOPLE.lee.user, app_role: 'user' }] } })
    for (const slackUserId of ['U0BOT', 'U0GONE', 'U0OUT']) {
      expect((await call({ action: 'link', slackUserId, userId: PEOPLE.lee.user })).json.error).toBe('not_full_member')
    }
  })
  it('link: a Slack person linked to someone else is not moved; unlink keeps a "no"', async () => {
    const slack = fakeSlack({ users: { U0LEE: slackUser(PEOPLE.lee) } })
    const { call, state } = await setUp({ slack, world: {
      ...connected(),
      members: [{ user_id: PEOPLE.lee.user, app_role: 'user' }, { user_id: PEOPLE.kim.user, app_role: 'user' }],
      identities: [{ slack_user_id: 'U0LEE', user_id: PEOPLE.kim.user }, { slack_user_id: 'U0KIM', user_id: PEOPLE.kim.user, confirmed_at: null, declined_at: '2026-12-01T00:00:00Z' }],
    } })
    expect((await call({ action: 'link', slackUserId: 'U0LEE', userId: PEOPLE.lee.user })).json.error).toBe('already_linked')
    expect(state.identities.find((i) => i.slack_user_id === 'U0LEE').user_id).toBe(PEOPLE.kim.user)
    expect((await call({ action: 'unlink', slackUserId: 'U0KIM' })).json).toEqual({ ok: true, removed: false })
    expect(state.identities.some((i) => i.slack_user_id === 'U0KIM')).toBe(true)
  })
  it('the made-up email domains the matcher leaves out are exactly the ones WILSON synthesizes', () => {
    const fn = fileURLToPath(new URL('../../supabase/', import.meta.url))
    const ts = readFileSync(fn + 'functions/operator-workspaces/index.ts', 'utf8')
    const listed = JSON.parse(/SYNTHESIZED_SUFFIXES = (\[[^\]]*\])/.exec(ts)[1].replace(/'/g, '"'))
    const sql = readFileSync(fn + 'migrations/0162_slack_connection.sql', 'utf8')
    const body = sql.slice(sql.indexOf('FUNCTION public.slack_match_members'), sql.indexOf('REVOKE ALL ON FUNCTION public.slack_match_members'))
    const inSql = [...body.matchAll(/<> '(@[^']+)'/g)].map((m) => m[1])
    expect(inSql.sort()).toEqual([...listed].sort())
    // And the admin-create-user domain is among them.
    expect(readFileSync(fn + 'functions/admin-create-user/index.ts', 'utf8')).toContain('@mail.petalstudios.co')
  })
})

describe('review round 2', () => {
  it('unlinking a waiting proposal sets it aside for good; unlinking a confirmed link removes it', async () => {
    const { call, state } = await setUp({ world: { ...connected(),
      members: [{ user_id: PEOPLE.lee.user, app_role: 'user' }, { user_id: PEOPLE.kim.user, app_role: 'user' }],
      identities: [{ slack_user_id: 'U0LEE', user_id: PEOPLE.lee.user, via: 'email', confirmed_at: null }, { slack_user_id: 'U0KIM', user_id: PEOPLE.kim.user }] } })
    expect((await call({ action: 'unlink', slackUserId: 'U0LEE' })).json).toEqual({ ok: true, removed: true })
    expect(state.identities.find((i) => i.slack_user_id === 'U0LEE').declined_at).toEqual(expect.any(String))
    expect((await call({ action: 'unlink', slackUserId: 'U0KIM' })).json).toEqual({ ok: true, removed: true })
    expect(state.identities.some((i) => i.slack_user_id === 'U0KIM')).toBe(false)
  })
  it('the switch is turned on only on the connection that was checked', async () => {
    const { call, w, state } = await setUp({ world: { ...connected(), conn: { enabled: false } } })
    // Between the check and the write, the company moves to another Slack workspace.
    const base = w.tables.get('workspace_slack')
    let reads = 0
    w.table('workspace_slack', (q) => {
      if (q.op === 'select' && ++reads === 1) { const r = base(q); state.conn[0].team_id = 'T0ZENITH'; return r }
      return base(q)
    })
    const a = await call({ action: 'enable', on: true })
    expect(a.json.error).toBe('not_connected')
    expect(state.conn[0].enabled).toBe(false)
  })
})
