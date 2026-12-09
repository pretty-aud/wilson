// =============================================================================
// slackEvents.test.js: the one Slack endpoint (supabase/functions/
// slack-events/handler.ts and turn.ts), with a fake Slack, a scripted
// database and a scripted assistant. No request leaves the test, no model is
// called, and every secret is made up.
//
// A. The gate: only POST; the flood guard refuses when it cannot count; the
//    address check is the only thing answered unsigned; a wrong secret, a
//    changed body and an old timestamp are refused with no model call and no
//    row but the card's stamp; a replay and Slack's retries run nothing twice;
//    a body past the cap; the switch off; an event that does not count.
// B. Who is asking: guests, bots and strangers get silence; no account and an
//    unconfirmed link get one polite line and no turn; an email match only
//    proposes; no claims, no turn; the burst guard.
// C. Where: a direct message; money asked in a project's channel answered in
//    the asker's direct messages with one line in the channel; the last check
//    holds back an amount the turn put in a channel reply.
// D. The leads channel: a member who is not an admin, a
//    member who is not linked, an admin demoted between the turn and the post.
// E. link_channel: a private project and a manager of another project refused.
// F. No log line carries a secret, a token or the message.
// =============================================================================

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { handleSlackEvents } from '../../supabase/functions/slack-events/handler.ts'
import { LINES } from '../../supabase/functions/slack-events/turn.ts'
import { sealSlackSecret } from '../../supabase/functions/_shared/slackSecretCrypto.ts'
import {
  NOW, WS, TEAM, BOT, SIGNING, TOKEN, MASTER, PEOPLE, ZENITH, LEADS,
  slackRequest, mention, direct, fakeSlack, slackUser, acmeWorld, serviceAdmin, fakeAssistant, fakeDb,
} from './slackTestKit.js'

let sealed
let logged
beforeEach(async () => {
  vi.stubEnv('WILSON_SLACK_KEY_SECRET', MASTER)
  sealed = {
    signing_secret_ciphertext: await sealSlackSecret(SIGNING), signing_secret_hint: '6789',
    bot_token_ciphertext: await sealSlackSecret(TOKEN), bot_token_hint: '0000',
  }
  logged = []
  vi.spyOn(console, 'error').mockImplementation((...a) => { logged.push(a.join(' ')) })
})
afterEach(() => {
  vi.unstubAllEnvs()
  vi.restoreAllMocks()
  // F. Whatever the test did, no log line carried a secret, the token or a message's words.
  for (const line of logged) {
    for (const bad of [SIGNING, TOKEN, 'how is Zenith', 'budget', '$']) expect(line).not.toContain(bad)
  }
})

const SAM_LINKED = { slack_user_id: PEOPLE.sam.slack, user_id: PEOPLE.sam.user }
const CLAIMS = (who, role = 'user') => ({ [who.user]: { sub: who.user, role: 'authenticated', aal: 'aal1', app_metadata: { workspace_id: WS, app_role: role } } })

/** One delivery through the handler; the work after the answer is awaited before returning. */
async function deliver(req, { world = {}, slack = fakeSlack({ users: { U0SAM: slackUser(PEOPLE.sam) } }), assistant = fakeAssistant() } = {}) {
  const { w, state } = acmeWorld({ secrets: sealed, ...world })
  const pending = []
  const res = await handleSlackEvents(req, {
    admin: serviceAdmin(), http: slack.http, nowMs: () => NOW * 1000,
    waitUntil: (p) => pending.push(p), assistant: assistant?.assistant ?? null,
  })
  await Promise.all(pending)
  return { res, w, state, slack, assistant }
}

const linked = (extra = {}) => ({ identities: [SAM_LINKED], claims: CLAIMS(PEOPLE.sam), members: [{ user_id: PEOPLE.sam.user, app_role: 'user', display_name: 'Sam' }], ...extra })

// ── A. The gate ─────────────────────────────────────────────────────────────

describe('A. the gate', () => {
  it('only POST: a GET is 405 and reads nothing', async () => {
    const { res, w } = await deliver(slackRequest(mention(), { method: 'GET' }))
    expect(res.status).toBe(405)
    expect(w.calls).toEqual([])
  })

  it('the flood guard refuses, and refuses when it cannot count, before anything is read', async () => {
    const a = await deliver(slackRequest(mention()), { world: { limited: new Set(['slack-events']) } })
    expect(a.res.status).toBe(429)
    const { w } = acmeWorld({ secrets: sealed })
    w.rpc('fn_rate_limit_hit', () => ({ data: null, error: { message: 'down' } }))
    const res = await handleSlackEvents(slackRequest(mention()), {
      admin: serviceAdmin(), http: fakeSlack().http, nowMs: () => NOW * 1000, waitUntil: () => {}, assistant: null,
    })
    expect(res.status).toBe(429)
    expect(w.calls.map((c) => c.name)).toEqual(['fn_rate_limit_hit'])
  })

  it('the address check is answered with its challenge, unsigned, and reads no company', async () => {
    const { res, w } = await deliver(slackRequest({ type: 'url_verification', challenge: 'c0ffee-123' }, { secret: 'no-secret-at-all-000000' }))
    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({ challenge: 'c0ffee-123' })
    expect(w.calls.map((c) => c.name)).toEqual(['fn_rate_limit_hit'])
    const bad = await deliver(slackRequest({ type: 'url_verification', challenge: '<script>' }))
    expect(bad.res.status).toBe(400)
  })

  it('a valid delivery: 200, the card stamped, the event claimed, one turn', async () => {
    const assistant = fakeAssistant()
    const { res, state } = await deliver(slackRequest(mention()), { world: linked(), assistant })
    expect(res.status).toBe(200)
    expect(state.stamps).toEqual([true])
    expect(state.seen.has(`${WS}:Ev0ACME0001`)).toBe(true)
    expect(assistant.turns).toHaveLength(1)
  })

  it.each([
    ['another company\'s secret', { secret: 'made-up-signing-secret-zenith-98765' }],
    ['a timestamp past five minutes', { ts: NOW - 301 }],
    ['a timestamp ahead by more than five minutes', { ts: NOW + 301 }],
  ])('refuses %s: 401, the card stamped refusing, nothing claimed, nobody asked', async (_, opts) => {
    const assistant = fakeAssistant()
    const { res, state, slack, w } = await deliver(slackRequest(mention(), opts), { world: linked(), assistant })
    expect(res.status).toBe(401)
    expect(state.stamps).toEqual([false])
    expect(state.seen.size).toBe(0)
    expect(assistant.turns).toHaveLength(0)
    expect(slack.calls).toEqual([])
    expect(w.calls.filter((c) => c.kind === 'table').map((c) => c.name)).toEqual(['workspace_slack', 'workspace_slack_secrets'])
  })

  it('refuses one changed byte of the body', async () => {
    const assistant = fakeAssistant()
    const signed = slackRequest(mention())
    const raw = JSON.stringify(mention()).replace('how is Zenith', 'how is Zenitj')
    const req = new Request(signed.url, { method: 'POST', headers: signed.headers, body: raw })
    const { res, state } = await deliver(req, { world: linked(), assistant })
    expect(res.status).toBe(401)
    expect(state.stamps).toEqual([false])
    expect(assistant.turns).toHaveLength(0)
  })

  it('an unknown Slack workspace is 401 with no stamp; a malformed team id is 401 with no lookup', async () => {
    const other = { ...mention(), team_id: 'T0ZENITH' }
    const a = await deliver(slackRequest(other))
    expect(a.res.status).toBe(401)
    expect(a.state.stamps).toEqual([])
    const b = await deliver(slackRequest({ ...mention(), team_id: 'nope' }))
    expect(b.res.status).toBe(401)
    expect(b.w.calls.filter((c) => c.kind === 'table')).toEqual([])
  })

  it('a replay, and Slack\'s own retry, answer 200 and run nothing twice', async () => {
    const assistant = fakeAssistant()
    const slack = fakeSlack({ users: { U0SAM: slackUser(PEOPLE.sam) } })
    const { w, state } = acmeWorld({ secrets: sealed, ...linked() })
    const run = async (req) => {
      const pending = []
      const res = await handleSlackEvents(req, { admin: serviceAdmin(), http: slack.http, nowMs: () => NOW * 1000, waitUntil: (p) => pending.push(p), assistant: assistant.assistant })
      await Promise.all(pending)
      return res
    }
    expect((await run(slackRequest(mention()))).status).toBe(200)
    expect((await run(slackRequest(mention(), { headers: { 'x-slack-retry-num': '1', 'x-slack-retry-reason': 'http_timeout' } }))).status).toBe(200)
    expect((await run(slackRequest(mention(), { ts: NOW - 60 }))).status).toBe(200)
    expect(assistant.turns).toHaveLength(1)
    // The event id once, and the message itself once (whatever event carries it).
    expect(state.seen.size).toBe(2)
    expect(w.count((c) => c.name === 'slack_event_claim')).toBe(4)
  })

  it('a body past the cap is 413 and reads no company', async () => {
    const big = JSON.stringify({ ...mention(), pad: 'x'.repeat(1024 * 1024) })
    const { res, w } = await deliver(slackRequest(null, { raw: big }))
    expect(res.status).toBe(413)
    expect(w.calls.filter((c) => c.kind === 'table')).toEqual([])
  })

  it('with the company\'s Slack switched off: 200, stamped, nothing claimed, nothing run', async () => {
    const assistant = fakeAssistant()
    const { res, state, slack } = await deliver(slackRequest(mention()), { world: linked({ conn: { enabled: false } }), assistant })
    expect(res.status).toBe(200)
    expect(state.stamps).toEqual([true])
    expect(state.seen.size).toBe(0)
    expect(slack.calls).toEqual([])
    expect(assistant.turns).toHaveLength(0)
  })

  it('an event that does not count (a bot\'s message) is 200 and claims nothing', async () => {
    const { res, state } = await deliver(slackRequest(mention({}, { bot_id: 'B0OTHER' })), { world: linked() })
    expect(res.status).toBe(200)
    expect(state.seen.size).toBe(0)
  })

  it('the app removed from Slack is stamped on the card, even with the switch off', async () => {
    const payload = { type: 'event_callback', team_id: TEAM, event_id: 'Ev0UNINSTALL', event: { type: 'app_uninstalled' } }
    const { state } = await deliver(slackRequest(payload), { world: { conn: { enabled: false } } })
    expect(state.conn[0].last_error_code).toBe('uninstalled')
  })
})

// ── B. Who is asking ────────────────────────────────────────────────────────

describe('B. who is asking', () => {
  it.each([
    ['a guest', { is_restricted: true }], ['a single-channel guest', { is_ultra_restricted: true }],
    ['a bot', { is_bot: true }], ['a person of another organisation', { is_stranger: true }],
    ['a deactivated person', { deleted: true }], ['a person of another Slack workspace', { team_id: 'T0ZENITH' }],
  ])('%s gets no answer at all, and nothing of WILSON is read', async (_, over) => {
    const assistant = fakeAssistant()
    const slack = fakeSlack({ users: { U0SAM: slackUser(PEOPLE.sam, over) } })
    const { w } = await deliver(slackRequest(mention()), { world: linked(), slack, assistant })
    expect(slack.posts()).toEqual([])
    expect(slack.notes()).toEqual([])
    expect(assistant.turns).toHaveLength(0)
    expect(w.calls.filter((c) => c.name === 'slack_identities')).toEqual([])
  })

  it('no account: one polite line only they see, no turn, and an unconfirmed Slack email is never matched', async () => {
    const assistant = fakeAssistant()
    const slack = fakeSlack({ users: { U0SAM: slackUser(PEOPLE.sam, { is_email_confirmed: false }) } })
    const { state } = await deliver(slackRequest(mention()), { world: { claims: CLAIMS(PEOPLE.sam) }, slack, assistant })
    expect(slack.notes()).toEqual([{ channel: 'C0ZENITH', user: 'U0SAM', text: LINES.noAccount }])
    expect(slack.posts()).toEqual([])
    expect(assistant.turns).toHaveLength(0)
    expect(state.rpcs.filter((r) => r.name === 'slack_match_members')).toEqual([])
  })

  it('an email match only proposes: the person is asked to confirm in WILSON, and no turn runs', async () => {
    const assistant = fakeAssistant()
    const slack = fakeSlack({ users: { U0SAM: slackUser(PEOPLE.sam) } })
    const { state } = await deliver(slackRequest(mention()), {
      world: { matches: [{ slack_user_id: 'U0SAM', user_id: PEOPLE.sam.user }], claims: CLAIMS(PEOPLE.sam) }, slack, assistant,
    })
    expect(state.identities).toEqual([expect.objectContaining({ slack_user_id: 'U0SAM', user_id: PEOPLE.sam.user, via: 'email' })])
    expect(state.identities[0].confirmed_at).toBeUndefined()
    expect(slack.notes().map((n) => n.text)).toEqual([LINES.confirm])
    expect(assistant.turns).toHaveLength(0)
    expect(state.rpcs.filter((r) => r.name === 'assistant_claims_for')).toEqual([])
  })

  it('a link not yet confirmed gets the same line, never a turn or claims', async () => {
    const assistant = fakeAssistant()
    const { slack, state } = await deliver(slackRequest(mention()), {
      world: { identities: [{ ...SAM_LINKED, via: 'email', confirmed_at: null }], claims: CLAIMS(PEOPLE.sam) }, assistant,
    })
    expect(slack.notes().map((n) => n.text)).toEqual([LINES.confirm])
    expect(assistant.turns).toHaveLength(0)
    expect(state.rpcs.filter((r) => r.name === 'assistant_claims_for')).toEqual([])
  })

  it('a declined link is no account', async () => {
    const { slack } = await deliver(slackRequest(mention()), {
      world: { identities: [{ ...SAM_LINKED, confirmed_at: null, declined_at: '2026-12-02T00:00:00Z' }] },
    })
    expect(slack.notes().map((n) => n.text)).toEqual([LINES.noAccount])
  })

  it('no claims (a person deactivated or removed in WILSON): the polite line, no turn', async () => {
    const assistant = fakeAssistant()
    const { slack } = await deliver(slackRequest(mention()), { world: { ...linked(), claims: {} }, assistant })
    expect(slack.notes().map((n) => n.text)).toEqual([LINES.noAccount])
    expect(assistant.turns).toHaveLength(0)
  })

  it('the polite line is said at most once an hour', async () => {
    const { slack } = await deliver(slackRequest(mention()), { world: { limited: new Set(['slack-polite']) } })
    expect(slack.notes()).toEqual([])
    expect(slack.posts()).toEqual([])
  })

  it('the burst guard: past 30 turns an hour, one line and no turn', async () => {
    const assistant = fakeAssistant()
    const { slack } = await deliver(slackRequest(mention()), { world: linked({ limited: new Set(['slack-turn']) }), assistant })
    expect(slack.notes().map((n) => n.text)).toEqual([LINES.burst])
    expect(assistant.turns).toHaveLength(0)
  })

  it('a linked person: the turn runs as them, with Slack claims, in Slack, with only their own words as history', async () => {
    const assistant = fakeAssistant()
    const slack = fakeSlack({
      users: { U0SAM: slackUser(PEOPLE.sam) },
      messages: { C0ZENITH: [
        { ts: '1765260000.000001', user: 'U0SAM', text: 'Earlier question' },
        { ts: '1765260000.000002', user: BOT, bot_id: 'B0WILSON', text: 'An earlier answer' },
        { ts: '1765260000.000003', user: 'U0LEE', text: 'A colleague\'s words' },
        { ts: '1765260000.000004', user: BOT, bot_id: 'B0WILSON', text: 'An answer to the colleague' },
        { ts: '1765260000.000005', user: 'U0OTHERBOT', bot_id: 'B0OTHER', text: 'Another bot' },
        { ts: '1765280000.000009', user: 'U0SAM', text: 'Written after the question' },
      ] },
    })
    await deliver(slackRequest(mention({}, { thread_ts: '1765260000.000001' })), { world: linked(), slack, assistant })
    const t = assistant.turns[0]
    expect(t.who).toMatchObject({ userId: PEOPLE.sam.user, workspaceId: WS, surface: 'slack', name: 'Sam', place: { kind: 'unlinked' }, conversation: `slack:${TEAM}:C0ZENITH:1765260000.000001` })
    expect(t.who.claims.aal).toBe('aal1')
    expect(t.who.turn).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/)
    expect(t.input.history).toEqual([{ role: 'user', text: 'Earlier question' }, { role: 'assistant', text: 'An earlier answer' }])
    expect(t.input).toMatchObject({ message: 'how is Zenith?', files: [], fileRefs: [] })
    expect(t.tools).toEqual(['link_channel', 'answer_in_dm'])
    // The person checked, then the message confirmed with Slack, then the eyes; the reply in the same thread.
    const order = slack.calls.map((c) => c.method)
    expect(order.indexOf('users.info')).toBeLessThan(order.indexOf('reactions.add'))
    expect(order.indexOf('conversations.replies')).toBeLessThan(order.indexOf('reactions.add'))
    expect(slack.posts()).toEqual([{ channel: 'C0ZENITH', text: 'Zenith is in Bidding.', thread: '1765260000.000001' }])
  })

  it('with no assistant on this server: one line, and no turn', async () => {
    const slack = fakeSlack({ users: { U0SAM: slackUser(PEOPLE.sam) } })
    const { w, state } = acmeWorld({ secrets: sealed, ...linked() })
    const pending = []
    await handleSlackEvents(slackRequest(direct()), { admin: serviceAdmin(), http: slack.http, nowMs: () => NOW * 1000, waitUntil: (p) => pending.push(p), assistant: null })
    await Promise.all(pending)
    expect(slack.posts()).toEqual([{ channel: 'D0SAM', text: LINES.notReady, thread: undefined }])
    expect(state.rpcs.filter((r) => r.name === 'assistant_claims_for')).toHaveLength(1)
    expect(w.count((c) => c.name === 'fn_rate_limit_hit')).toBe(2)
  })
})

// ── C. Where: money by direct message ───────────────────────────────────────

const zenithChannel = { links: [{ slack_channel_id: 'C0ZENITH', project_id: ZENITH, client_id: null }] }
const moneyScript = async (who, input, deps, call) => {
  if (who.place.kind === 'dm') return 'The bid budget of Zenith is $80,000.'
  await call('answer_in_dm')
  return 'I will answer you privately.'
}

describe('C. money asked in a project\'s channel', () => {
  it('a direct message is answered there', async () => {
    const { slack, assistant } = await deliver(slackRequest(direct()), { world: linked() })
    expect(assistant.turns[0].who.place).toEqual({ kind: 'dm' })
    expect(slack.posts()).toEqual([{ channel: 'D0SAM', text: 'Zenith is in Bidding.', thread: undefined }])
  })

  it('is answered in the asker\'s direct messages at once, with one line in the channel and nothing else there', async () => {
    const assistant = fakeAssistant(moneyScript)
    const { slack } = await deliver(slackRequest(mention({}, { text: `<@${BOT}> what is the budget of Zenith?` })), { world: linked(zenithChannel), assistant })
    expect(assistant.turns.map((t) => t.who.place)).toEqual([{ kind: 'channel', projects: [ZENITH], clients: [] }, { kind: 'dm' }])
    // Nothing crosses but the question.
    expect(assistant.turns[1].input.history).toEqual([])
    expect(assistant.turns[1].tools).toEqual([])
    expect(slack.posts()).toEqual([
      { channel: 'C0ZENITH', text: LINES.channelDm, thread: '1765270000.000100' },
      { channel: 'U0SAM', text: 'The bid budget of Zenith is $80,000.', thread: undefined },
    ])
  })

  it('the same in a client\'s channel: the place names the client, and the answer goes to the asker', async () => {
    const CLIENT = 'c7000000-0000-4000-8000-000000000001'
    const assistant = fakeAssistant(moneyScript)
    const { slack } = await deliver(slackRequest(mention({}, { text: `<@${BOT}> what has Acme paid so far?` })), {
      world: linked({ links: [{ slack_channel_id: 'C0ZENITH', project_id: null, client_id: CLIENT }] }), assistant,
    })
    expect(assistant.turns[0].who.place).toEqual({ kind: 'channel', projects: [], clients: [CLIENT] })
    expect(slack.posts()).toEqual([
      { channel: 'C0ZENITH', text: LINES.channelDm, thread: '1765270000.000100' },
      { channel: 'U0SAM', text: 'The bid budget of Zenith is $80,000.', thread: undefined },
    ])
  })

  it('the last check: a channel reply that carries an amount goes to the asker instead', async () => {
    const assistant = fakeAssistant(() => 'Zenith is in Bidding at $80,000.')
    const { slack } = await deliver(slackRequest(mention()), { world: linked(zenithChannel), assistant })
    expect(slack.posts()).toEqual([
      { channel: 'C0ZENITH', text: LINES.channelDm, thread: '1765270000.000100' },
      { channel: 'U0SAM', text: 'Zenith is in Bidding at $80,000.', thread: undefined },
    ])
  })

  it('answer_in_dm is refused where the answer may already be given', async () => {
    let said = null
    const assistant = fakeAssistant(async (who, input, deps, call) => { said = await call('answer_in_dm'); return 'ok' })
    await deliver(slackRequest(direct()), { world: linked(), assistant })
    // In a direct message the Slack tools are still offered; answer_in_dm refuses.
    expect(said).toMatchObject({ refusal: 'not_here' })
  })
})

// ── D. The leads channel ────────────────────────────────────────────────────

const ADMINS = ['sam', 'lee']
function leadsWorld({ channelMembers, identities, members, extra = {} }) {
  return {
    world: {
      conn: { leads_channel_id: LEADS },
      identities, members,
      claims: CLAIMS(PEOPLE.sam, 'admin'),
      channelRows: [{ slack_channel_id: LEADS, name: 'leads', is_private: true }],
      ...extra,
    },
    slack: fakeSlack({ users: { U0SAM: slackUser(PEOPLE.sam) }, members: { [LEADS]: [BOT, ...channelMembers] }, channels: { [LEADS]: { id: LEADS, name: 'leads', is_private: true } } }),
  }
}
const adminRows = ADMINS.map((k) => ({ user_id: PEOPLE[k].user, app_role: 'admin', display_name: PEOPLE[k].name }))
const adminLinks = ADMINS.map((k) => ({ slack_user_id: PEOPLE[k].slack, user_id: PEOPLE[k].user }))
const dealScript = async (who, input, deps, call) => {
  if (who.place.kind === 'dm') return 'Zenith (client Acme) is at $80,000; next step: send the bid.'
  if (who.place.kind === 'leads' && who.place.open) return 'Zenith (client Acme) is at $80,000; next step: send the bid.'
  await call('answer_in_dm')
  return 'I will answer you privately.'
}

describe('D. the leads channel', () => {
  it('every person a linked admin: open, and a deal question is answered there', async () => {
    const { world, slack } = leadsWorld({ channelMembers: ['U0SAM', 'U0LEE'], identities: adminLinks, members: adminRows })
    const assistant = fakeAssistant(dealScript)
    await deliver(slackRequest(mention({}, { channel: LEADS })), { world, slack, assistant })
    expect(assistant.turns[0].who.place).toEqual({ kind: 'leads', open: true })
    expect(slack.posts()).toEqual([{ channel: LEADS, text: 'Zenith (client Acme) is at $80,000; next step: send the bid.', thread: '1765270000.000100' }])
  })

  it('one member who is a company manager: not open; the question is answered in the asker\'s direct messages, and the channel gets one line with no client, no amount, no next step', async () => {
    const kimManager = { user_id: PEOPLE.kim.user, app_role: 'manager', display_name: 'Kim' }
    const { world, slack } = leadsWorld({
      channelMembers: ['U0SAM', 'U0LEE', 'U0KIM'],
      identities: [...adminLinks, { slack_user_id: 'U0KIM', user_id: PEOPLE.kim.user }],
      members: [...adminRows, kimManager],
    })
    const assistant = fakeAssistant(dealScript)
    await deliver(slackRequest(mention({}, { channel: LEADS })), { world, slack, assistant })
    expect(assistant.turns[0].who.place).toEqual({ kind: 'leads', open: false })
    const inChannel = slack.posts().filter((p) => p.channel === LEADS)
    expect(inChannel).toEqual([{ channel: LEADS, text: LINES.leadsDm, thread: '1765270000.000100' }])
    for (const p of inChannel) for (const word of ['Acme', '$', '80,000', 'next step']) expect(p.text).not.toContain(word)
    expect(slack.posts().filter((p) => p.channel === 'U0SAM')).toEqual([
      { channel: 'U0SAM', text: 'Zenith (client Acme) is at $80,000; next step: send the bid.', thread: undefined },
    ])
  })

  it('a member who is not linked counts as not an admin', async () => {
    const { world, slack } = leadsWorld({ channelMembers: ['U0SAM', 'U0LEE', 'U0DANA'], identities: adminLinks, members: adminRows })
    const assistant = fakeAssistant(dealScript)
    await deliver(slackRequest(mention({}, { channel: LEADS })), { world, slack, assistant })
    expect(assistant.turns[0].who.place).toEqual({ kind: 'leads', open: false })
  })

  it('an admin demoted between the turn and the post: the check before the post catches it', async () => {
    const { world, slack } = leadsWorld({ channelMembers: ['U0SAM', 'U0LEE'], identities: adminLinks, members: adminRows })
    let rows = null
    const assistant = fakeAssistant(async (who) => {
      // Lee is demoted while the turn works.
      rows.members.find((m) => m.user_id === PEOPLE.lee.user).app_role = 'user'
      return 'Zenith (client Acme) is at $80,000.'
    })
    const { state } = acmeWorld({ secrets: sealed, ...world })
    rows = state
    const pending = []
    await handleSlackEvents(slackRequest(mention({}, { channel: LEADS })), {
      admin: serviceAdmin(), http: slack.http, nowMs: () => NOW * 1000, waitUntil: (p) => pending.push(p), assistant: assistant.assistant,
    })
    await Promise.all(pending)
    expect(assistant.turns[0].who.place).toEqual({ kind: 'leads', open: true })
    expect(slack.posts()).toEqual([
      { channel: LEADS, text: LINES.leadsDm, thread: '1765270000.000100' },
      { channel: 'U0SAM', text: 'Zenith (client Acme) is at $80,000.', thread: undefined },
    ])
  })
})

// ── E. link_channel ─────────────────────────────────────────────────────────

describe('E. linking a channel', () => {
  const linkScript = (projectId) => async (who, input, deps, call) => (await call('link_channel', { project_id: projectId })).text
  it('the project\'s own manager links it, as themself, through their own door', async () => {
    const db = fakeDb({ verdicts: { [ZENITH]: { can_open: true, can_access_deal: true, is_private: false, is_personal_space: false } }, titles: { [ZENITH]: 'Zenith' } })
    const assistant = fakeAssistant(linkScript(ZENITH), { db })
    const { slack, state } = await deliver(slackRequest(mention()), { world: linked(), assistant })
    expect(db.calls.filter((c) => c.op === 'insert')).toEqual([{ op: 'insert', table: 'slack_channel_links', row: { slack_channel_id: 'C0ZENITH', project_id: ZENITH } }])
    expect(slack.posts().map((p) => p.text)).toEqual(['Linked this channel to Zenith.'])
    expect(state.channels).toEqual([expect.objectContaining({ slack_channel_id: 'C0ZENITH', name: 'zenith' })])
  })
  it.each([
    ['a private project', { can_open: true, can_access_deal: true, is_private: true, is_personal_space: false }],
    ['a personal space', { can_open: true, can_access_deal: true, is_private: false, is_personal_space: true }],
    ['a project the person does not manage', { can_open: true, can_access_deal: false, is_private: false, is_personal_space: false }],
    ['a project the person cannot open', { can_open: false }],
  ])('is refused for %s, and nothing is written', async (_, verdict) => {
    const db = fakeDb({ verdicts: { [ZENITH]: verdict } })
    let said = null
    const assistant = fakeAssistant(async (who, input, deps, call) => { said = await call('link_channel', { project_id: ZENITH }); return said.text }, { db })
    await deliver(slackRequest(mention()), { world: linked(), assistant })
    expect(said.refusal).toMatch(/^(not_allowed|not_found)$/)
    expect(db.calls.filter((c) => c.op === 'insert')).toEqual([])
  })
  it('a client\'s channel is an admin\'s to link', async () => {
    const db = fakeDb({ isAdmin: false })
    let said = null
    const assistant = fakeAssistant(async (who, input, deps, call) => { said = await call('link_channel', { client_id: ZENITH }); return said.text }, { db })
    await deliver(slackRequest(mention()), { world: linked(), assistant })
    expect(said.refusal).toBe('not_allowed')
    expect(db.calls.filter((c) => c.op === 'insert')).toEqual([])
  })
  it('a channel already linked is not linked again', async () => {
    const db = fakeDb({ verdicts: { [ZENITH]: { can_open: true, can_access_deal: true } } })
    let said = null
    const assistant = fakeAssistant(async (who, input, deps, call) => { said = await call('link_channel', { project_id: ZENITH }); return said.text }, { db })
    await deliver(slackRequest(mention()), { world: linked(zenithChannel), assistant })
    expect(said.refusal).toBe('not_here')
    expect(db.calls).toEqual([])
  })
})

// ── WILSON added to a channel ───────────────────────────────────────────────

describe('WILSON added to a channel', () => {
  it('says how to link it, once', async () => {
    const payload = { type: 'event_callback', team_id: TEAM, event_id: 'Ev0JOIN', event: { type: 'member_joined_channel', user: BOT, channel: 'C0ZENITH' } }
    const { slack } = await deliver(slackRequest(payload), { world: linked() })
    expect(slack.posts()).toEqual([{ channel: 'C0ZENITH', text: LINES.join, thread: undefined }])
  })
})

// ── Review round 1: the guards added ────────────────────────────────────────

describe('review round 1', () => {
  it('a message Slack does not show (forged with the signing secret) is not answered, not even with a reaction', async () => {
    const assistant = fakeAssistant()
    const slack = fakeSlack({ users: { U0SAM: slackUser(PEOPLE.sam) }, authors: {} })
    await deliver(slackRequest(mention()), { world: linked(), slack, assistant })
    expect(assistant.turns).toHaveLength(0)
    expect(slack.calls.map((c) => c.method)).not.toContain('reactions.add')
    expect(slack.posts()).toEqual([])
  })
  it('a guest gets no reaction either', async () => {
    const slack = fakeSlack({ users: { U0SAM: slackUser(PEOPLE.sam, { is_restricted: true }) } })
    await deliver(slackRequest(mention()), { world: linked(), slack })
    expect(slack.calls.map((c) => c.method)).toEqual(['users.info'])
  })
  it('a channel shared with another organisation: one line, no turn', async () => {
    const assistant = fakeAssistant()
    const slack = fakeSlack({ users: { U0SAM: slackUser(PEOPLE.sam) }, channels: { C0ZENITH: { id: 'C0ZENITH', name: 'zenith', is_ext_shared: true } } })
    await deliver(slackRequest(mention()), { world: linked(), slack, assistant })
    expect(slack.notes().map((n) => n.text)).toEqual([LINES.shared])
    expect(assistant.turns).toHaveLength(0)
  })
  it('a links read that fails stops the turn with one line (no guessing "unlinked")', async () => {
    const assistant = fakeAssistant()
    const { w } = acmeWorld({ secrets: sealed, ...linked() })
    w.table('slack_channel_links', () => ({ data: null, error: { code: '57014', message: 'timeout' } }))
    const slack = fakeSlack({ users: { U0SAM: slackUser(PEOPLE.sam) } })
    const pending = []
    await handleSlackEvents(slackRequest(mention()), { admin: serviceAdmin(), http: slack.http, nowMs: () => NOW * 1000, waitUntil: (p) => pending.push(p), assistant: assistant.assistant })
    await Promise.all(pending)
    expect(slack.notes().map((n) => n.text)).toEqual([LINES.notChecked])
    expect(assistant.turns).toHaveLength(0)
  })
  it('an asker demoted while the turn worked gets one line, not the reply composed under their old rights', async () => {
    const { w, state } = acmeWorld({ secrets: sealed, ...linked({ claims: CLAIMS(PEOPLE.sam, 'admin') }) })
    let calls = 0
    w.rpc('assistant_claims_for', () => ({ data: ++calls === 1 ? CLAIMS(PEOPLE.sam, 'admin')[PEOPLE.sam.user] : CLAIMS(PEOPLE.sam, 'user')[PEOPLE.sam.user] }))
    const slack = fakeSlack({ users: { U0SAM: slackUser(PEOPLE.sam) } })
    const assistant = fakeAssistant(() => 'Every deal: Zenith at $80,000.')
    const pending = []
    await handleSlackEvents(slackRequest(direct()), { admin: serviceAdmin(), http: slack.http, nowMs: () => NOW * 1000, waitUntil: (p) => pending.push(p), assistant: assistant.assistant })
    await Promise.all(pending)
    expect(slack.posts()).toEqual([{ channel: 'D0SAM', text: LINES.changed, thread: undefined }])
    expect(state.stamps).toEqual([true])
  })
  it('a leads channel that is not open never gets the model\'s own words, even when it answers in place', async () => {
    const { world, slack } = leadsWorld({ channelMembers: ['U0SAM', 'U0DANA'], identities: adminLinks, members: adminRows })
    const assistant = fakeAssistant(() => 'Zenith (client Acme), Negotiation, worth 80k; next step: send the bid Friday.')
    await deliver(slackRequest(mention({}, { channel: LEADS })), { world, slack, assistant })
    expect(slack.posts().filter((p) => p.channel === LEADS)).toEqual([{ channel: LEADS, text: LINES.leadsDm, thread: '1765270000.000100' }])
    expect(slack.posts().filter((p) => p.channel === 'U0SAM')).toHaveLength(1)
  })
  it('the direct-message re-run after a change: counted, fresh claims, writes refused, told what was done; nothing else crosses', async () => {
    const db = fakeDb()
    const seen = []
    const assistant = fakeAssistant(async (who, input, deps, call) => {
      seen.push({ place: who.place.kind, history: input.history, message: input.message })
      if (who.place.kind === 'dm') {
        let refused = null
        try { await deps.db.insert('project_payments', { amount: 2000 }, ['id']) } catch (err) { refused = err.code }
        return `total sent; write ${refused}`
      }
      await deps.db.insert('project_payments', { amount: 2000 }, ['id'])
      await call('answer_in_dm')
      return 'Logged.'
    }, { db })
    const original = assistant.assistant.runTurn
    assistant.assistant.runTurn = async (...a) => {
      const r = await original(...a)
      if (a[0].place.kind !== 'dm') r.done.changes = [{ kind: 'project_payments', action: 'created', label: 'Payment 2' }]
      return r
    }
    const { slack, state } = await deliver(slackRequest(mention({}, { thread_ts: '1765260000.000001' })), {
      world: linked(zenithChannel), assistant,
      slack: fakeSlack({ users: { U0SAM: slackUser(PEOPLE.sam) }, messages: { C0ZENITH: [{ ts: '1765260000.000001', user: 'U0SAM', text: 'Earlier' }] } }),
    })
    expect(seen[0].history).toEqual([{ role: 'user', text: 'Earlier' }])
    expect(seen[1]).toEqual({ place: 'dm', history: [], message: 'how is Zenith?\n\n(Already done for this question, in the channel: Payment 2. Do not do it again; answer the rest.)' })
    expect(db.calls.filter((c) => c.op === 'insert')).toHaveLength(1)
    expect(slack.posts().at(-1)).toEqual({ channel: 'U0SAM', text: 'total sent; write rls', thread: undefined })
    expect(state.rpcs.filter((r) => r.name === 'assistant_claims_for').length).toBeGreaterThanOrEqual(3)
  })
  it('one answer for every refused request: no oracle of who is a customer', async () => {
    const unknown = await deliver(slackRequest({ ...mention(), team_id: 'T0ZENITH' }))
    const forged = await deliver(slackRequest(mention(), { secret: 'madeupwrongsecretzenith0123456789' }), { world: linked() })
    expect([await unknown.res.text(), await forged.res.text()]).toEqual(['unauthorized', 'unauthorized'])
  })
  it('answer_in_dm refuses in an unlinked channel; a malformed event id runs nothing', async () => {
    let said = null
    const assistant = fakeAssistant(async (who, input, deps, call) => { said = await call('answer_in_dm'); return 'ok' })
    await deliver(slackRequest(mention()), { world: linked(), assistant })
    expect(said).toMatchObject({ refusal: 'not_here' })
    const quiet = fakeAssistant()
    const { state } = await deliver(slackRequest(mention({ eventId: 'bad id!' })), { world: linked(), assistant: quiet })
    expect([state.seen.size, quiet.turns.length]).toEqual([0, 0])
  })
})

describe('review round 1: the burst guard', () => {
  it('refuses when it cannot count: no turn', async () => {
    const assistant = fakeAssistant()
    const { w } = acmeWorld({ secrets: sealed, ...linked() })
    w.rpc('fn_rate_limit_hit', (a) => (a.p_bucket === 'slack-turn' ? { data: null, error: { message: 'down' } } : { data: false }))
    const slack = fakeSlack({ users: { U0SAM: slackUser(PEOPLE.sam) } })
    const pending = []
    await handleSlackEvents(slackRequest(direct()), { admin: serviceAdmin(), http: slack.http, nowMs: () => NOW * 1000, waitUntil: (p) => pending.push(p), assistant: assistant.assistant })
    await Promise.all(pending)
    expect(assistant.turns).toHaveLength(0)
    expect(slack.posts()).toEqual([{ channel: 'D0SAM', text: LINES.burst, thread: undefined }])
  })
})

describe('review round 2', () => {
  const run = async ({ authors, payload = mention(), world = linked(), assistant = fakeAssistant() } = {}) => {
    const slack = fakeSlack({ users: { U0SAM: slackUser(PEOPLE.sam) }, ...(authors ? { authors } : {}) })
    const r = await deliver(slackRequest(payload), { world, slack, assistant })
    return { ...r, assistant }
  }
  it('a real message\'s ts with other words, by another person, or in another conversation is not answered', async () => {
    for (const authors of [
      { '1765270000.000100': { user: 'U0SAM', text: `<@${BOT}> something else`, channel: 'C0ZENITH' } },
      { '1765270000.000100': { user: 'U0LEE', text: `<@${BOT}> how is Zenith?`, channel: 'C0ZENITH' } },
      { '1765270000.000100': { user: 'U0SAM', text: `<@${BOT}> how is Zenith?`, channel: 'C0GENERAL' } },
    ]) {
      const { assistant, slack, state } = await run({ authors })
      expect([assistant.turns.length, slack.posts().length, slack.notes().length]).toEqual([0, 0, 0])
      expect(state.identities.filter((i) => i.via === 'email')).toEqual([])
    }
  })
  it('one message carried by two events runs once', async () => {
    const assistant = fakeAssistant()
    const slack = fakeSlack({ users: { U0SAM: slackUser(PEOPLE.sam) } })
    const { state } = acmeWorld({ secrets: sealed, ...linked() })
    for (const eventId of ['Ev0FIRST', 'Ev0SECOND']) {
      const pending = []
      await handleSlackEvents(slackRequest(mention({ eventId })), { admin: serviceAdmin(), http: slack.http, nowMs: () => NOW * 1000, waitUntil: (p) => pending.push(p), assistant: assistant.assistant })
      await Promise.all(pending)
    }
    expect(assistant.turns).toHaveLength(1)
    expect(state.seen.size).toBe(3)
  })
  it.each([['is_shared'], ['is_org_shared']])('a channel with %s gets one line and no turn', async (flag) => {
    const assistant = fakeAssistant()
    const slack = fakeSlack({ users: { U0SAM: slackUser(PEOPLE.sam) }, channels: { C0ZENITH: { id: 'C0ZENITH', name: 'zenith', [flag]: true } } })
    await deliver(slackRequest(mention()), { world: linked(), slack, assistant })
    expect([slack.notes().map((n) => n.text), assistant.turns.length]).toEqual([[LINES.shared], 0])
  })
  it('a second link in the same turn is refused', async () => {
    const db = fakeDb({ verdicts: { [ZENITH]: { can_open: true, can_access_deal: true } } })
    const said = []
    const assistant = fakeAssistant(async (who, input, deps, call) => {
      said.push(await call('link_channel', { project_id: ZENITH }))
      said.push(await call('link_channel', { project_id: ZENITH }))
      return 'ok'
    }, { db })
    await deliver(slackRequest(mention()), { world: linked(), assistant })
    expect(said.map((r) => r.refusal ?? 'linked')).toEqual(['linked', 'duplicate'])
    expect(db.calls.filter((c) => c.op === 'insert')).toHaveLength(1)
  })
  it('the re-run that only reads: a writing function is refused, a reading one is not', async () => {
    const db = fakeDb()
    const asked = []
    const assistant = fakeAssistant(async (who, input, deps, call) => {
      if (who.place.kind === 'dm') {
        for (const fn of ['note_append', 'soft_delete_row', 'project_access_verdict']) {
          try { await deps.db.rpc(fn, {}); asked.push(`${fn}:ok`) } catch (err) { asked.push(`${fn}:${err.code}`) }
        }
        try { await deps.db.upsert('reminders', {}, 'id', ['id']); asked.push('upsert:ok') } catch (err) { asked.push(`upsert:${err.code}`) }
        return 'read'
      }
      await call('answer_in_dm')
      return 'Logged.'
    }, { db })
    const original = assistant.assistant.runTurn
    assistant.assistant.runTurn = async (...a) => {
      const r = await original(...a)
      if (a[0].place.kind !== 'dm') r.done.changes = [{ kind: 'reminders', action: 'created', label: 'Chase Acme' }]
      return r
    }
    await deliver(slackRequest(mention()), { world: linked(zenithChannel), assistant })
    expect(asked).toEqual(['note_append:rls', 'soft_delete_row:rls', 'project_access_verdict:ok', 'upsert:rls'])
  })
  it('the re-run is counted: past the limit, one line, and the asker is told what was already done', async () => {
    const { w } = acmeWorld({ secrets: sealed, ...linked(zenithChannel) })
    let turnsCounted = 0
    w.rpc('fn_rate_limit_hit', (a) => ({ data: a.p_bucket === 'slack-turn' ? ++turnsCounted > 1 : false }))
    const assistant = fakeAssistant(async (who, input, deps, call) => { await call('answer_in_dm'); return 'x' })
    const original = assistant.assistant.runTurn
    assistant.assistant.runTurn = async (...a) => {
      const r = await original(...a)
      r.done.changes = [{ kind: 'reminders', action: 'created', label: 'Chase Acme' }]
      return r
    }
    const slack = fakeSlack({ users: { U0SAM: slackUser(PEOPLE.sam) } })
    const pending = []
    await handleSlackEvents(slackRequest(mention()), { admin: serviceAdmin(), http: slack.http, nowMs: () => NOW * 1000, waitUntil: (p) => pending.push(p), assistant: assistant.assistant })
    await Promise.all(pending)
    expect(assistant.turns).toHaveLength(1)
    expect(slack.notes().map((n) => n.text)).toEqual([LINES.burst])
    expect(slack.posts()).toEqual([{ channel: 'U0SAM', text: 'Done: Chase Acme. Ask again for the rest.', thread: undefined }])
  })
  it('claims that change in any part (not only the role) stop the reply', async () => {
    const { w } = acmeWorld({ secrets: sealed, ...linked() })
    let calls = 0
    const base = CLAIMS(PEOPLE.sam)[PEOPLE.sam.user]
    w.rpc('assistant_claims_for', () => ({ data: ++calls === 1 ? base : { ...base, app_metadata: { ...base.app_metadata, workspace_ids: ['another'] } } }))
    const slack = fakeSlack({ users: { U0SAM: slackUser(PEOPLE.sam) } })
    const assistant = fakeAssistant()
    const pending = []
    await handleSlackEvents(slackRequest(direct()), { admin: serviceAdmin(), http: slack.http, nowMs: () => NOW * 1000, waitUntil: (p) => pending.push(p), assistant: assistant.assistant })
    await Promise.all(pending)
    expect(slack.posts()).toEqual([{ channel: 'D0SAM', text: LINES.changed, thread: undefined }])
  })
  it('a closed leads channel: the saved line names a project, never a payment\'s label or an amount', async () => {
    for (const [changes, want] of [
      [[{ kind: 'projects', action: 'created', label: 'Zenith' }], 'Saved in WILSON: Zenith. I sent you the rest in a direct message, because not everyone in this channel is an admin.'],
      [[{ kind: 'payments', action: 'created', label: 'Deposit' }, { kind: 'projects', action: 'created', label: 'Zenith $80k' }], LINES.leadsDm],
    ]) {
      const { world, slack } = leadsWorld({ channelMembers: ['U0SAM', 'U0DANA'], identities: adminLinks, members: adminRows })
      const assistant = fakeAssistant(() => 'Saved.')
      const original = assistant.assistant.runTurn
      assistant.assistant.runTurn = async (...a) => { const r = await original(...a); r.done.changes = changes; return r }
      await deliver(slackRequest(mention({}, { channel: LEADS })), { world, slack, assistant })
      expect(slack.posts().filter((p) => p.channel === LEADS).map((p) => p.text)).toEqual([want])
    }
  })
})

describe('review round 2: the card', () => {
  it('one message\'s trouble (a channel Slack will not show) does not mark the connection unreachable', async () => {
    const slack = fakeSlack({ users: { U0SAM: slackUser(PEOPLE.sam) }, errors: { 'conversations.info': 'channel_not_found' } })
    const { state } = await deliver(slackRequest(mention()), { world: linked(), slack })
    expect(state.conn[0].last_error_code).toBeNull()
  })
})
