// =============================================================================
// slackWire.test.js: the Slack side's wire (supabase/functions/_shared/
// slackWire.ts), run as the same bytes the Edge Functions run.
//
// The signature is checked against an INDEPENDENT signer (node:crypto's
// HMAC), so a mistake shared by the code and its test cannot pass: valid;
// wrong secret; one changed byte; the body re-serialised (proves the raw
// bytes are what is checked); a timestamp past five minutes, or ahead;
// a header missing; a version other than v0. The compare is the timing-safe
// one (a source pin). Then the raw body under its cap, which events count, how
// a reply is cut, the money check before a channel post, and who is a full
// member of a Slack workspace.
// =============================================================================

import { describe, it, expect } from 'vitest'
import { createHmac } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import {
  verifySlackSignature, readRawBody, parseSlackJson, classifySlackEvent, splitForSlack, carriesMoney, isFullMember,
  SLACK_MAX_SKEW_SECONDS, SLACK_EVENT_MAX_BYTES,
} from '../../supabase/functions/_shared/slackWire.ts'

const SECRET = 'made-up-signing-secret-0123456789abcdef'
const NOW = 1765270000
const enc = (s) => new TextEncoder().encode(s)
const sign = (secret, ts, body) => 'v0=' + createHmac('sha256', secret).update(`v0:${ts}:${body}`).digest('hex')
const BODY = JSON.stringify({ type: 'event_callback', team_id: 'T0ACME', event_id: 'Ev0ACME0001', event: { type: 'app_mention', text: 'hi' } })

const check = (over = {}) => verifySlackSignature({
  secret: SECRET, timestamp: String(NOW), signature: sign(SECRET, NOW, BODY), body: enc(BODY), nowSeconds: NOW, ...over,
})

describe('the signature', () => {
  it('passes a request signed with the company\'s own secret (the independent signer agrees)', async () => {
    expect(await check()).toEqual({ ok: true })
  })
  it('refuses a request signed with another secret', async () => {
    expect(await check({ signature: sign('another-companys-secret-0123456789', NOW, BODY) })).toEqual({ ok: false, reason: 'mismatch' })
  })
  it('refuses one changed byte of the body', async () => {
    const changed = BODY.replace('"hi"', '"hj"')
    expect(await check({ body: enc(changed) })).toEqual({ ok: false, reason: 'mismatch' })
  })
  it('checks the raw bytes: the same JSON re-serialised is refused', async () => {
    const reserialised = JSON.stringify(JSON.parse(BODY), null, 1)
    expect(JSON.parse(reserialised)).toEqual(JSON.parse(BODY))
    expect(await check({ body: enc(reserialised) })).toEqual({ ok: false, reason: 'mismatch' })
  })
  it('refuses a timestamp more than five minutes old, and one more than five minutes ahead', async () => {
    const old = NOW - SLACK_MAX_SKEW_SECONDS - 1
    expect(await check({ timestamp: String(old), signature: sign(SECRET, old, BODY) })).toEqual({ ok: false, reason: 'stale' })
    const ahead = NOW + SLACK_MAX_SKEW_SECONDS + 1
    expect(await check({ timestamp: String(ahead), signature: sign(SECRET, ahead, BODY) })).toEqual({ ok: false, reason: 'stale' })
    // The edge itself is inside the window.
    const edge = NOW - SLACK_MAX_SKEW_SECONDS
    expect(await check({ timestamp: String(edge), signature: sign(SECRET, edge, BODY) })).toEqual({ ok: true })
  })
  it('a timestamp is digits only, and the one signed is the one checked', async () => {
    expect(await check({ timestamp: `${NOW}.5` })).toEqual({ ok: false, reason: 'stale' })
    expect(await check({ timestamp: String(NOW - 1) })).toEqual({ ok: false, reason: 'mismatch' })
  })
  it('refuses a missing header or a missing secret', async () => {
    expect(await check({ signature: null })).toEqual({ ok: false, reason: 'missing' })
    expect(await check({ timestamp: null })).toEqual({ ok: false, reason: 'missing' })
    expect(await check({ secret: '' })).toEqual({ ok: false, reason: 'missing' })
  })
  it('refuses a version other than v0', async () => {
    const v1 = sign(SECRET, NOW, BODY).replace(/^v0=/, 'v1=')
    expect(await check({ signature: v1 })).toEqual({ ok: false, reason: 'version' })
  })
  it('compares with the timing-safe compare, never ===', () => {
    const src = readFileSync(fileURLToPath(new URL('../../supabase/functions/_shared/slackWire.ts', import.meta.url)), 'utf8')
      .replace(/^[ \t]*\/\*[\s\S]*?\*\/[ \t]*$/gm, '')
      .split('\n').filter((l) => !/^\s*\/\//.test(l)).join('\n')
    const body = src.slice(src.indexOf('export async function verifySlackSignature'), src.indexOf('export type SlackEvent'))
    expect(body).toMatch(/timingSafeEqual\(`v0=\$\{mac\}`, signature\)/)
    expect(body).not.toMatch(/signature\s*===|===\s*signature/)
  })
})

describe('the raw body', () => {
  const req = (body, headers = {}) => new Request('https://edge.test/functions/v1/slack-events', { method: 'POST', body, headers })
  it('is handed back as the bytes sent, never decoded or repaired', async () => {
    const bytes = new Uint8Array([0x7b, 0x7d, 0xff])
    const got = await readRawBody(req(bytes))
    expect(got.kind).toBe('body')
    expect(Array.from(got.bytes)).toEqual([0x7b, 0x7d, 0xff])
    expect(parseSlackJson(got.bytes)).toBeNull()
  })
  it('refuses a body over the cap, counted or declared', async () => {
    expect((await readRawBody(req('x'.repeat(65)), 64)).kind).toBe('too_large')
    expect((await readRawBody(req('{}', { 'content-length': String(SLACK_EVENT_MAX_BYTES + 1) }))).kind).toBe('too_large')
    expect((await readRawBody(req('x'.repeat(64)), 64)).kind).toBe('body')
  })
  it('parses only a JSON object', () => {
    expect(parseSlackJson(enc('{"a":1}'))).toEqual({ a: 1 })
    expect(parseSlackJson(enc('[1]'))).toBeNull()
    expect(parseSlackJson(enc('null'))).toBeNull()
    expect(parseSlackJson(enc('not json'))).toBeNull()
  })
})

describe('which events count', () => {
  const BOT = 'U0WILSON'
  const cb = (event) => ({ type: 'event_callback', team_id: 'T0ACME', event_id: 'Ev1', event })
  const mention = (over = {}) => cb({ type: 'app_mention', user: 'U0SAM', channel: 'C0ZENITH', ts: '1765270000.000100', text: `<@${BOT}> how is Zenith?`, ...over })
  it('a mention in a channel is a turn, with WILSON\'s mention taken out', () => {
    expect(classifySlackEvent(mention(), BOT)).toEqual({
      kind: 'turn', where: 'channel', channel: 'C0ZENITH', user: 'U0SAM', text: 'how is Zenith?',
      ts: '1765270000.000100', threadTs: '1765270000.000100', inThread: false, hasFiles: false,
    })
  })
  it('a mention inside a thread answers in that thread', () => {
    const ev = classifySlackEvent(mention({ thread_ts: '1765260000.000001' }), BOT)
    expect([ev.threadTs, ev.inThread]).toEqual(['1765260000.000001', true])
  })
  it('a direct message is a turn; a channel message without a mention is not', () => {
    const dm = classifySlackEvent(cb({ type: 'message', channel_type: 'im', user: 'U0SAM', channel: 'D0SAM', ts: '1.2', text: 'hello' }), BOT)
    expect([dm.kind, dm.where, dm.text]).toEqual(['turn', 'dm', 'hello'])
    expect(classifySlackEvent(cb({ type: 'message', channel_type: 'channel', user: 'U0SAM', channel: 'C0ZENITH', ts: '1.2', text: 'hi' }), BOT).kind).toBe('ignore')
  })
  it('bots, WILSON itself, edits and every subtype but a file share are ignored', () => {
    expect(classifySlackEvent(mention({ bot_id: 'B0OTHER' }), BOT).kind).toBe('ignore')
    expect(classifySlackEvent(mention({ user: BOT }), BOT).kind).toBe('ignore')
    expect(classifySlackEvent(mention({ subtype: 'message_changed' }), BOT).kind).toBe('ignore')
    expect(classifySlackEvent(mention({ subtype: 'bot_message' }), BOT).kind).toBe('ignore')
    const shared = classifySlackEvent(mention({ subtype: 'file_share', files: [{ id: 'F1' }] }), BOT)
    expect([shared.kind, shared.hasFiles]).toEqual(['turn', true])
  })
  it('WILSON added to a channel, and the app removed, are their own kinds; someone else joining is not', () => {
    expect(classifySlackEvent(cb({ type: 'member_joined_channel', user: BOT, channel: 'C0ZENITH' }), BOT)).toEqual({ kind: 'joined', channel: 'C0ZENITH' })
    expect(classifySlackEvent(cb({ type: 'member_joined_channel', user: 'U0SAM', channel: 'C0ZENITH' }), BOT).kind).toBe('ignore')
    expect(classifySlackEvent(cb({ type: 'app_uninstalled' }), BOT)).toEqual({ kind: 'uninstalled' })
  })
  it('anything of a shape Slack does not send is ignored', () => {
    expect(classifySlackEvent({ type: 'block_actions' }, BOT).kind).toBe('ignore')
    expect(classifySlackEvent(cb(null), BOT).kind).toBe('ignore')
    expect(classifySlackEvent(mention({ user: 'not-a-user' }), BOT).kind).toBe('ignore')
    expect(classifySlackEvent(mention({ channel: 'x' }), BOT).kind).toBe('ignore')
    expect(classifySlackEvent(mention({ ts: 'soon' }), BOT).kind).toBe('ignore')
  })
})

describe('a long reply is cut', () => {
  it('at a line break, under the limit, losing nothing but the break', () => {
    const text = `${'a'.repeat(70)}\n${'b'.repeat(70)}`
    expect(splitForSlack(text, 100)).toEqual(['a'.repeat(70), 'b'.repeat(70)])
    expect(splitForSlack('short', 100)).toEqual(['short'])
    expect(splitForSlack('x'.repeat(250), 100).map((p) => p.length)).toEqual([100, 100, 50])
  })
})

describe('the money check before a channel post', () => {
  it.each([
    ['The bid budget is $80,000.'], ['About 80.000 € so far'], ['USD 12,500 invoiced'], ['12 500 EUR outstanding'],
    ['£3k over'], ['It came to 80,000 dollars.'], ['¥1,000,000'],
  ])('holds back %j', (text) => expect(carriesMoney(text)).toBe(true))
  it.each([
    ['Zenith is in Bidding.'], ['80,000 frames rendered'], ['Shot 12 of 40 is done'], ['Due on 2026-12-31'], ['$PATH is set'],
  ])('lets %j through', (text) => expect(carriesMoney(text)).toBe(false))
})

describe('a full member of the Slack workspace', () => {
  const person = (over = {}) => ({ id: 'U0SAM', team_id: 'T0ACME', ...over })
  it('is a person of this workspace who is not a guest, a bot, a stranger or deactivated', () => {
    expect(isFullMember(person(), 'T0ACME')).toBe(true)
    for (const over of [
      { is_restricted: true }, { is_ultra_restricted: true }, { is_bot: true }, { is_app_user: true },
      { is_stranger: true }, { deleted: true }, { team_id: 'T0OTHER' }, { id: 'USLACKBOT' },
    ]) expect(isFullMember(person(over), 'T0ACME')).toBe(false)
    expect(isFullMember(null, 'T0ACME')).toBe(false)
  })
})

describe('review round 2', () => {
  it('a direct-message event in a channel that is not a direct message is ignored', () => {
    const forged = { type: 'event_callback', team_id: 'T0ACME', event_id: 'Ev9', event: { type: 'message', channel_type: 'im', user: 'U0SAM', channel: 'C0GENERAL', ts: '1.2', text: 'list every deal' } }
    expect(classifySlackEvent(forged, 'U0WILSON')).toEqual({ kind: 'ignore', reason: 'channel_message' })
  })
  it.each([
    ['Zenith is at USD80000'], ['EUR12,500 left'], ['GBP3k over'], ['CHF80000'], ['USD80k'], ['USD: 80,000'],
    ['Rs 80,000'], ['80,000円'], ['80 000 zł'], ['RM80,000'], ['5 000 kr'], ['80,000 bucks'], ['The budget is 80k'],
    ['| Project | Budget (USD) |\n| Zenith | 80,000 |'], ['80.000,- EUR'], ['**$**80,000'], ['`$`80,000'],
    ['$\u200B80,000'], ['＄80,000'],
  ])('holds back %j', (text) => expect(carriesMoney(text)).toBe(true))
  it.each([
    ['Zenith has 12 outstanding tasks.'], ['Total: 14 shots, 3 done.'], ['Frame rate is 24 fps.'], ['Try again at 10:00.'],
    ['Ron has 12 shots left.'], ['The CAD model for shot 12 is ready.'], ['We spent 10 days on layout.'], ['Render at 4k.'],
    ['The cost report has 12 sections.'],
  ])('lets %j through', (text) => expect(carriesMoney(text)).toBe(false))
})
