// =============================================================================
// _shared/slackWire.ts: the Slack side's wire. What Slack sends WILSON and how
// WILSON believes it: the raw body read under a cap, the signature checked over
// those exact bytes, which events count, and how a reply is cut and checked
// before it is posted.
//
// Runtime-agnostic on purpose (WebCrypto, TextEncoder and TextDecoder only), so
// the Edge Functions (Deno) and vitest (Node) run the same bytes. Nothing here
// reaches the network: the one module that does is slackApi.ts.
//
// The signature (Slack's "verifying requests"): HMAC-SHA256, keyed by the
// company's own signing secret, over the bytes `v0:` + the timestamp header +
// `:` + the raw body; sent as `v0=` + 64 lower-case hex characters in
// X-Slack-Signature, the timestamp in X-Slack-Request-Timestamp. A request
// more than five minutes from now, either way, is refused, so a captured
// request cannot be replayed later; within the five minutes the event id claim
// (slack_event_claim, 0162) refuses it. The compare is gatewayWire's
// timing-safe one.
// =============================================================================

import { timingSafeEqual, toHex } from './gatewayWire.ts'

/** Five minutes either way, as Slack recommends. */
export const SLACK_MAX_SKEW_SECONDS = 300
/** A Slack event's body. A message is at most 40,000 characters; with its blocks it stays far under this. */
export const SLACK_EVENT_MAX_BYTES = 1024 * 1024
/**
 * How much of a body past the cap is read and dropped before the 413 (the
 * hosted relay delivers no answer before it has the body: gatewayWire.ts,
 * DRAIN_MAX_BYTES). This reader runs before anything is checked, so it is
 * gateway-enrol's pre-authentication bound, not the 64 MiB default.
 */
export const SLACK_DRAIN_MAX_BYTES = 2 * 1024 * 1024
/** Where a long reply is cut (chat.postMessage takes more; 12,000 reads well). */
export const SLACK_REPLY_MAX_CHARS = 12000
/** A message to the assistant is 1 to 20,000 characters (CONTRACT_ASSISTANT 2.1). */
export const SLACK_MESSAGE_MAX_CHARS = 20000

export const TEAM_ID_RE = /^T[A-Z0-9]{2,30}$/
export const USER_ID_RE = /^[UW][A-Z0-9]{2,30}$/
export const CHANNEL_ID_RE = /^[CGD][A-Z0-9]{2,30}$/
export const EVENT_ID_RE = /^[A-Za-z0-9]{4,64}$/
/** Slack's challenge is a short token; anything else is not an address check. */
export const CHALLENGE_RE = /^[A-Za-z0-9_-]{1,200}$/

export type RawBody =
  | { kind: 'body'; bytes: Uint8Array }
  | { kind: 'too_large' }
  | { kind: 'failed' }

/** Past the cap: read and drop, chunk by chunk, up to `drainMax` in all; then cancel. */
async function drain(reader: ReadableStreamDefaultReader<Uint8Array>, alreadyRead: number, drainMax: number): Promise<void> {
  let total = alreadyRead
  try {
    while (total < drainMax) {
      const { value, done } = await reader.read()
      if (done) return
      if (value) total += value.length
    }
  } catch {
    return
  }
  try { await reader.cancel() } catch { /* already done */ }
}

/**
 * The request's body as the BYTES Slack signed, under a cap. Never decoded
 * here: the signature is over the bytes, and a body that is not UTF-8 must
 * fail the signature or the parse, never be quietly repaired first.
 */
export async function readRawBody(
  req: Request, maxBytes: number = SLACK_EVENT_MAX_BYTES, drainMax: number = SLACK_DRAIN_MAX_BYTES,
): Promise<RawBody> {
  if (!req.body) return { kind: 'body', bytes: new Uint8Array(0) }
  let reader: ReadableStreamDefaultReader<Uint8Array>
  try { reader = req.body.getReader() } catch { return { kind: 'failed' } }
  const declared = Number(req.headers.get('content-length') ?? '')
  if (Number.isFinite(declared) && declared > maxBytes) {
    await drain(reader, 0, drainMax)
    return { kind: 'too_large' }
  }
  const chunks: Uint8Array[] = []
  let total = 0
  try {
    for (;;) {
      const { value, done } = await reader.read()
      if (done) break
      if (!value) continue
      total += value.length
      if (total > maxBytes) {
        chunks.length = 0
        await drain(reader, total, drainMax)
        return { kind: 'too_large' }
      }
      chunks.push(value)
    }
  } catch {
    return { kind: 'failed' }
  }
  const bytes = new Uint8Array(total)
  let at = 0
  for (const c of chunks) { bytes.set(c, at); at += c.length }
  return { kind: 'body', bytes }
}

/** The body as JSON, or null when it is not UTF-8 or not a JSON object. */
export function parseSlackJson(bytes: Uint8Array): Record<string, unknown> | null {
  let text: string
  try {
    text = new TextDecoder('utf-8', { fatal: true }).decode(bytes)
  } catch {
    return null
  }
  try {
    const v = JSON.parse(text)
    return v && typeof v === 'object' && !Array.isArray(v) ? v as Record<string, unknown> : null
  } catch {
    return null
  }
}

export type SignatureVerdict = { ok: true } | { ok: false; reason: 'missing' | 'stale' | 'version' | 'mismatch' }

/**
 * Slack's signature over the raw bytes, with the company's signing secret.
 * `nowSeconds` is the server's clock (a parameter so a test can hold it).
 */
export async function verifySlackSignature(input: {
  secret: string
  timestamp: string | null
  signature: string | null
  body: Uint8Array
  nowSeconds: number
}): Promise<SignatureVerdict> {
  const { secret, timestamp, signature, body, nowSeconds } = input
  if (!secret || !timestamp || !signature) return { ok: false, reason: 'missing' }
  if (!/^[0-9]{1,12}$/.test(timestamp)) return { ok: false, reason: 'stale' }
  if (Math.abs(nowSeconds - Number(timestamp)) > SLACK_MAX_SKEW_SECONDS) return { ok: false, reason: 'stale' }
  if (!signature.startsWith('v0=')) return { ok: false, reason: 'version' }
  const enc = new TextEncoder()
  const key = await crypto.subtle.importKey('raw', enc.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign'])
  const prefix = enc.encode(`v0:${timestamp}:`)
  const message = new Uint8Array(prefix.length + body.length)
  message.set(prefix, 0)
  message.set(body, prefix.length)
  const mac = toHex(new Uint8Array(await crypto.subtle.sign('HMAC', key, message)))
  return timingSafeEqual(`v0=${mac}`, signature) ? { ok: true } : { ok: false, reason: 'mismatch' }
}

/**
 * Slack's record of a person (users.info, users.list) is a FULL member of this
 * Slack workspace: not a guest (single- or multi-channel), a bot or an app, a
 * person of another organisation (a stranger), deactivated, or Slackbot.
 * Everyone else gets no answer at all (PLAN_PART_3 3.1, PLAN_PART_5 3.5).
 */
export function isFullMember(u: Record<string, unknown> | null | undefined, teamId: string): boolean {
  if (!u || typeof u !== 'object') return false
  if (u.deleted === true || u.is_bot === true || u.is_app_user === true) return false
  if (u.is_restricted === true || u.is_ultra_restricted === true || u.is_stranger === true) return false
  if (u.id === 'USLACKBOT') return false
  return u.team_id === teamId
}

export type SlackEvent =
  | { kind: 'ignore'; reason: string }
  | { kind: 'uninstalled' }
  | { kind: 'joined'; channel: string }
  | {
      kind: 'turn'
      where: 'dm' | 'channel'
      channel: string
      user: string
      /** The message with WILSON's own mention taken out, trimmed. May be ''. */
      text: string
      ts: string
      /** The thread the reply belongs to: the message's own thread, or the message itself. */
      threadTs: string
      /** True when the message was itself in a thread (so the thread has earlier messages). */
      inThread: boolean
      hasFiles: boolean
    }

/**
 * Which Slack events count, after the signature has passed. Counted: a mention
 * in a channel (`app_mention`), a direct message (`message` in an `im`), WILSON
 * being added to a channel, and the app being removed. Everything else is
 * ignored: bots (WILSON included), edits, deletions and every other subtype
 * but `file_share`, channel messages that do not mention WILSON, and anything
 * of a shape Slack does not send.
 */
export function classifySlackEvent(payload: Record<string, unknown>, botUserId: string | null): SlackEvent {
  if (payload.type !== 'event_callback') return { kind: 'ignore', reason: 'not_an_event' }
  const ev = payload.event as Record<string, unknown> | undefined
  if (!ev || typeof ev !== 'object') return { kind: 'ignore', reason: 'no_event' }
  const type = ev.type
  if (type === 'app_uninstalled') return { kind: 'uninstalled' }
  if (type === 'member_joined_channel') {
    const channel = typeof ev.channel === 'string' ? ev.channel : ''
    if (botUserId && ev.user === botUserId && CHANNEL_ID_RE.test(channel)) return { kind: 'joined', channel }
    return { kind: 'ignore', reason: 'someone_else_joined' }
  }
  if (type !== 'app_mention' && type !== 'message') return { kind: 'ignore', reason: 'other_type' }
  if (ev.bot_id || ev.bot_profile) return { kind: 'ignore', reason: 'bot' }
  const subtype = ev.subtype
  if (subtype !== undefined && subtype !== 'file_share') return { kind: 'ignore', reason: 'subtype' }
  const user = typeof ev.user === 'string' ? ev.user : ''
  if (!USER_ID_RE.test(user)) return { kind: 'ignore', reason: 'no_user' }
  if (botUserId && user === botUserId) return { kind: 'ignore', reason: 'self' }
  const channel = typeof ev.channel === 'string' ? ev.channel : ''
  if (!CHANNEL_ID_RE.test(channel)) return { kind: 'ignore', reason: 'no_channel' }
  const ts = typeof ev.ts === 'string' ? ev.ts : ''
  if (!/^[0-9]{1,12}\.[0-9]{1,12}$/.test(ts)) return { kind: 'ignore', reason: 'no_ts' }
  let where: 'dm' | 'channel'
  if (type === 'message') {
    // Direct messages only: channel messages reach WILSON as app_mention.
    if (ev.channel_type !== 'im') return { kind: 'ignore', reason: 'channel_message' }
    where = 'dm'
  } else {
    if (ev.channel_type === 'im' || channel.startsWith('D')) return { kind: 'ignore', reason: 'mention_in_dm' }
    where = 'channel'
  }
  const thread = typeof ev.thread_ts === 'string' && /^[0-9]{1,12}\.[0-9]{1,12}$/.test(ev.thread_ts) ? ev.thread_ts : null
  const raw = typeof ev.text === 'string' ? ev.text : ''
  const text = (botUserId ? raw.split(`<@${botUserId}>`).join(' ') : raw).replace(/\s+/g, ' ').trim()
  const files = ev.files
  return {
    kind: 'turn', where, channel, user, text, ts,
    threadTs: thread ?? ts,
    inThread: thread !== null && thread !== ts,
    hasFiles: subtype === 'file_share' || (Array.isArray(files) && files.length > 0),
  }
}

/**
 * A reply cut for Slack: at a line break when one falls in the second half of
 * a piece, else at a space, else hard; no piece over `max` characters.
 */
export function splitForSlack(text: string, max: number = SLACK_REPLY_MAX_CHARS): string[] {
  const out: string[] = []
  let rest = text
  while (rest.length > max) {
    let cut = rest.lastIndexOf('\n', max)
    if (cut < max / 2) cut = rest.lastIndexOf(' ', max)
    if (cut < max / 2) cut = max
    out.push(rest.slice(0, cut).trimEnd())
    rest = rest.slice(cut).replace(/^[\n ]+/, '')
  }
  if (rest.length > 0 || out.length === 0) out.push(rest)
  return out
}

const CURRENCY_SIGNS = '$€£¥₹₩₽₺₪₫₱฿₴₦₡₲₵₸₼₾'
const CURRENCY_CODES = 'USD|EUR|GBP|JPY|CAD|AUD|NZD|CHF|CNY|RMB|HKD|SGD|INR|KRW|SEK|NOK|DKK|PLN|CZK|HUF|MXN|BRL|ARS|CLP|COP|ZAR|AED|SAR|QAR|ILS|TRY|RUB|THB|IDR|MYR|PHP|TWD|VND|EGP|NGN|KES|ISK|RON|BGN'
const CURRENCY_WORDS = 'dollars?|euros?|pounds?|yen|yuan|rupees?|francs?|kronor|kroner|krona|zloty|pesos?|reais|real|rand|dirhams?|shekels?|lira'
const MONEY_RE = new RegExp(
  `[${CURRENCY_SIGNS}]\\s?-?\\d` +
  `|\\b(?:${CURRENCY_CODES})\\s?-?\\d` +
  `|\\d[\\d.,\\s]*(?:k|m|bn)?\\s?(?:[${CURRENCY_SIGNS}]|\\b(?:${CURRENCY_CODES})\\b|\\b(?:${CURRENCY_WORDS})\\b)`,
  'iu',
)

/**
 * The last check before a post where money may not be shown: true when the
 * text carries an amount of money, a currency sign or code (or word) beside a
 * number. A bare number ("80,000 frames") is not money to this check.
 */
export function carriesMoney(text: string): boolean {
  return MONEY_RE.test(text)
}
