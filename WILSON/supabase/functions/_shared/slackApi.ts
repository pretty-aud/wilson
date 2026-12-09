// =============================================================================
// _shared/slackApi.ts: THE ONE WAY OUT TO SLACK.
//
// Every request any of WILSON's Slack code makes to Slack goes through the
// transport this module hands out, and this is the only file of the Slack side
// that calls `fetch` (a source test, src/cloud/slackApi.test.js, pins that,
// and that nothing else names Slack's API address).
//
// Two locks, both here:
//
//   1. THE ENVIRONMENT SWITCH. The real transport refuses before any network
//      call unless the function secret WILSON_SLACK_LIVE is exactly `1` on
//      that environment. It is read at every call, never cached. Nobody sets it
//      but the owner: until she does, a deployed function cannot reach Slack
//      whatever it is asked, and answers `not_live`.
//   2. ONE ADDRESS. Only https://slack.com/api/ is ever asked, the bot token
//      rides in the Authorization header of those requests only, and a
//      redirect is refused, never followed: a fixed list of hosts, redirects
//      refused.
//
// Tests hand makeSlackApi a fake transport, or stub fetch behind the switch
// with a trap that fails the run if a test ever reaches a real host.
// =============================================================================

import { readEnv } from './keyVersions.ts'

export const SLACK_API_BASE = 'https://slack.com/api/'
const SLACK_LIVE_ENV = 'WILSON_SLACK_LIVE'

export type SlackHttpRequest = {
  url: string
  method: 'POST'
  headers: Record<string, string>
  body: string
  redirect: 'manual'
}
export type SlackHttpResponse = { status: number; json(): Promise<unknown> }
export type SlackHttp = (req: SlackHttpRequest) => Promise<SlackHttpResponse>

export type SlackErrorCode =
  | 'not_live' | 'invalid_auth' | 'token_revoked' | 'account_inactive' | 'missing_scope'
  | 'ratelimited' | 'uninstalled' | 'network' | 'other'

/** A Slack call that did not succeed. `code` is WILSON's word for it; `slackError` is Slack's own, when it gave one. */
export class SlackCallError extends Error {
  code: SlackErrorCode
  slackError: string | null
  constructor(code: SlackErrorCode, slackError: string | null = null) {
    super(`slack: ${code}${slackError ? ` (${slackError})` : ''}`)
    this.name = 'SlackCallError'
    this.code = code
    this.slackError = slackError
  }
}

/** True only when this environment's owner has switched Slack on. Read at every call. */
export function slackLive(): boolean {
  return readEnv(SLACK_LIVE_ENV) === '1'
}

/** The real transport: refuses unless switched on, asks one address, follows no redirect. */
export function liveSlackHttp(): SlackHttp {
  return async (req) => {
    if (!slackLive()) throw new SlackCallError('not_live')
    if (!req.url.startsWith(SLACK_API_BASE)) throw new SlackCallError('other', 'address_refused')
    return await fetch(req.url, { method: req.method, headers: req.headers, body: req.body, redirect: 'manual' })
  }
}

function codeOf(error: unknown): SlackErrorCode {
  switch (error) {
    case 'invalid_auth': case 'not_authed': return 'invalid_auth'
    case 'token_revoked': case 'token_expired': return 'token_revoked'
    case 'account_inactive': case 'team_disabled': return 'account_inactive'
    case 'missing_scope': case 'not_allowed_token_type': return 'missing_scope'
    case 'ratelimited': return 'ratelimited'
    default: return 'other'
  }
}

type Args = Record<string, string | number | boolean | null | undefined>
export type SlackResult = Record<string, unknown>

/** Slack's Web API for one bot token, over the given transport. */
export function makeSlackApi(token: string, http: SlackHttp) {
  async function call(method: string, args: Args = {}): Promise<SlackResult> {
    const form = new URLSearchParams()
    for (const [k, v] of Object.entries(args)) {
      if (v !== undefined && v !== null && v !== '') form.set(k, String(v))
    }
    let res: SlackHttpResponse
    try {
      res = await http({
        url: SLACK_API_BASE + method,
        method: 'POST',
        headers: {
          authorization: `Bearer ${token}`,
          'content-type': 'application/x-www-form-urlencoded; charset=utf-8',
        },
        body: form.toString(),
        redirect: 'manual',
      })
    } catch (err) {
      if (err instanceof SlackCallError) throw err
      throw new SlackCallError('network')
    }
    if (res.status === 429) throw new SlackCallError('ratelimited')
    if (res.status >= 300 && res.status < 400) throw new SlackCallError('other', 'redirect_refused')
    if (res.status < 200 || res.status >= 300) throw new SlackCallError(res.status >= 500 ? 'network' : 'other', `http_${res.status}`)
    let data: unknown
    try { data = await res.json() } catch { throw new SlackCallError('other', 'not_json') }
    if (!data || typeof data !== 'object') throw new SlackCallError('other', 'not_json')
    const d = data as SlackResult
    if (d.ok !== true) {
      const e = typeof d.error === 'string' ? d.error : 'unknown'
      throw new SlackCallError(codeOf(e), e)
    }
    return d
  }
  return {
    call,
    authTest: () => call('auth.test'),
    usersInfo: (user: string) => call('users.info', { user }),
    usersList: (cursor?: string) => call('users.list', { limit: 200, cursor }),
    /** The channels WILSON is a member of (not direct messages, not group DMs). */
    botChannels: (cursor?: string) =>
      call('users.conversations', { types: 'public_channel,private_channel', exclude_archived: true, limit: 200, cursor }),
    channelInfo: (channel: string) => call('conversations.info', { channel }),
    channelMembers: (channel: string, cursor?: string) => call('conversations.members', { channel, limit: 200, cursor }),
    replies: (channel: string, ts: string, limit: number) => call('conversations.replies', { channel, ts, limit }),
    history: (channel: string, limit: number) => call('conversations.history', { channel, limit }),
    /** The one reply at `ts` in the thread `threadTs` (Slack also returns the thread's first message), to confirm it. */
    replyAt: (channel: string, threadTs: string, ts: string) =>
      call('conversations.replies', { channel, ts: threadTs, latest: ts, oldest: ts, inclusive: true, limit: 1 }),
    /** The one message of a conversation at `ts` (not a thread reply), to confirm it. */
    messageAt: (channel: string, ts: string) =>
      call('conversations.history', { channel, latest: ts, oldest: ts, inclusive: true, limit: 1 }),
    /** A post; `channel` may be a person's user id, which posts in their direct messages with WILSON. */
    post: (channel: string, text: string, threadTs?: string) =>
      call('chat.postMessage', { channel, markdown_text: text, thread_ts: threadTs, unfurl_links: false, unfurl_media: false }),
    /** A note only `user` sees, in a channel. */
    postEphemeral: (channel: string, user: string, text: string, threadTs?: string) =>
      call('chat.postEphemeral', { channel, user, text, thread_ts: threadTs }),
    react: (channel: string, ts: string, name: string) => call('reactions.add', { channel, timestamp: ts, name }),
  }
}

export type SlackApi = ReturnType<typeof makeSlackApi>

/** The next page's cursor, or undefined at the end. */
export function nextCursor(result: SlackResult): string | undefined {
  const meta = result.response_metadata as { next_cursor?: unknown } | undefined
  const c = meta?.next_cursor
  return typeof c === 'string' && c !== '' ? c : undefined
}
