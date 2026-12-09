// =============================================================================
// slackApi.test.js: the one way out to Slack (supabase/functions/_shared/
// slackApi.ts), and the proof that it IS the only one.
//
// 1. The environment switch: with WILSON_SLACK_LIVE unset (or anything but 1)
//    the real transport refuses before any network call: fetch is never
//    reached. Set, it asks https://slack.com/api/ only, with the token in the
//    Authorization header of that request only, and follows no redirect.
// 2. Slack's answers become WILSON's codes.
// 3. NOTHING ELSE CAN REACH THE NETWORK: every file of the Slack side is read
//    as text, and only slackApi.ts calls fetch or names Slack's API address;
//    none opens a socket, a WebSocket, an EventSource, an XMLHttpRequest, or
//    imports a module by URL.
// =============================================================================

import { describe, it, expect, vi, afterEach } from 'vitest'
import { readFileSync, readdirSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { join } from 'node:path'
import {
  liveSlackHttp, makeSlackApi, slackLive, SlackCallError, SLACK_API_BASE, nextCursor,
} from '../../supabase/functions/_shared/slackApi.ts'

const TOKEN = 'xoxb-made-up-test-token-0000'

afterEach(() => {
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
})

/** A fetch that answers like Slack, and records what it was asked; any other host fails the test. */
function fakeSlackFetch(answer = () => ({ ok: true })) {
  const asked = []
  const fn = vi.fn(async (url, init) => {
    if (!String(url).startsWith('https://slack.com/api/')) throw new Error(`a test reached ${url}`)
    asked.push({ url: String(url), init })
    const a = answer(String(url), init)
    const status = a.__status ?? 200
    return { status, json: async () => a }
  })
  return { fn, asked }
}

describe('the environment switch', () => {
  it('off by default: the real transport refuses and never calls fetch', async () => {
    const { fn } = fakeSlackFetch()
    vi.stubGlobal('fetch', fn)
    expect(slackLive()).toBe(false)
    const api = makeSlackApi(TOKEN, liveSlackHttp())
    await expect(api.authTest()).rejects.toMatchObject({ code: 'not_live' })
    expect(fn).not.toHaveBeenCalled()
  })
  it('only the exact value 1 switches it on, read at every call', async () => {
    const { fn } = fakeSlackFetch()
    vi.stubGlobal('fetch', fn)
    const http = liveSlackHttp()
    for (const v of ['true', 'yes', '0', ' ']) {
      vi.stubEnv('WILSON_SLACK_LIVE', v)
      await expect(makeSlackApi(TOKEN, http).authTest()).rejects.toMatchObject({ code: 'not_live' })
    }
    expect(fn).not.toHaveBeenCalled()
    vi.stubEnv('WILSON_SLACK_LIVE', '1')
    await expect(makeSlackApi(TOKEN, http).authTest()).resolves.toEqual({ ok: true })
    expect(fn).toHaveBeenCalledTimes(1)
  })
  it('on: one address, the token in that request\'s header only, no redirect followed', async () => {
    vi.stubEnv('WILSON_SLACK_LIVE', '1')
    const { fn, asked } = fakeSlackFetch()
    vi.stubGlobal('fetch', fn)
    await makeSlackApi(TOKEN, liveSlackHttp()).post('C0ZENITH', 'hello', '1.2')
    expect(asked).toHaveLength(1)
    expect(asked[0].url).toBe(`${SLACK_API_BASE}chat.postMessage`)
    expect(asked[0].init.redirect).toBe('manual')
    expect(asked[0].init.headers.authorization).toBe(`Bearer ${TOKEN}`)
    expect(asked[0].init.body).not.toContain(TOKEN)
    expect(Object.fromEntries(new URLSearchParams(asked[0].init.body))).toEqual({
      channel: 'C0ZENITH', markdown_text: 'hello', thread_ts: '1.2', unfurl_links: 'false', unfurl_media: 'false',
    })
    // A request built for any other address is refused before fetch.
    await expect(liveSlackHttp()({ ...asked[0].init, url: 'https://files.slack.com/x' })).rejects.toMatchObject({ code: 'other' })
    expect(fn).toHaveBeenCalledTimes(1)
  })
})

describe('Slack\'s answers', () => {
  const api = (answer) => makeSlackApi(TOKEN, async () => ({ status: answer.__status ?? 200, json: async () => answer }))
  it.each([
    ['invalid_auth', 'invalid_auth'], ['not_authed', 'invalid_auth'], ['token_revoked', 'token_revoked'],
    ['account_inactive', 'account_inactive'], ['missing_scope', 'missing_scope'], ['ratelimited', 'ratelimited'],
    ['channel_not_found', 'other'],
  ])('error %s is %s', async (error, code) => {
    await expect(api({ ok: false, error }).authTest()).rejects.toMatchObject({ code, slackError: error })
  })
  it('a 429, a redirect and a 5xx are refusals of their own', async () => {
    await expect(api({ __status: 429 }).authTest()).rejects.toMatchObject({ code: 'ratelimited' })
    await expect(api({ __status: 302 }).authTest()).rejects.toMatchObject({ code: 'other', slackError: 'redirect_refused' })
    await expect(api({ __status: 503 }).authTest()).rejects.toMatchObject({ code: 'network' })
  })
  it('a transport that throws is "network"; a refusal of its own is kept', async () => {
    await expect(makeSlackApi(TOKEN, async () => { throw new TypeError('fetch failed') }).authTest()).rejects.toMatchObject({ code: 'network' })
    await expect(makeSlackApi(TOKEN, async () => { throw new SlackCallError('not_live') }).authTest()).rejects.toMatchObject({ code: 'not_live' })
  })
  it('the next page', () => {
    expect(nextCursor({ response_metadata: { next_cursor: 'abc' } })).toBe('abc')
    expect(nextCursor({ response_metadata: { next_cursor: '' } })).toBeUndefined()
    expect(nextCursor({})).toBeUndefined()
  })
})

describe('nothing else of the Slack side can reach the network', () => {
  const FN = fileURLToPath(new URL('../../supabase/functions/', import.meta.url))
  const files = [
    ...readdirSync(join(FN, '_shared')).filter((f) => /^slack.*\.ts$/.test(f)).map((f) => join(FN, '_shared', f)),
    ...readdirSync(join(FN, 'slack-events')).filter((f) => f.endsWith('.ts')).map((f) => join(FN, 'slack-events', f)),
    ...readdirSync(join(FN, 'slack-settings')).filter((f) => f.endsWith('.ts')).map((f) => join(FN, 'slack-settings', f)),
  ]
  // Whole-line comments only (the house rule): a // inside a string, such as the
  // address itself, is code and must stay.
  const code = (f) => readFileSync(f, 'utf8')
    .replace(/^[ \t]*\/\*[\s\S]*?\*\/[ \t]*$/gm, '')
    .split('\n').filter((l) => !/^\s*\/\//.test(l)).join('\n')
  const name = (f) => f.split(/[\\/]/).slice(-2).join('/')

  it('reads every file it means to (the list is not empty by accident)', () => {
    expect(files.map(name).sort()).toEqual(expect.arrayContaining([
      '_shared/slackApi.ts', '_shared/slackWire.ts', '_shared/slackSecretCrypto.ts', '_shared/slackManifest.ts',
      '_shared/slackConnection.ts', '_shared/slackLeads.ts',
      'slack-events/index.ts', 'slack-events/handler.ts', 'slack-events/turn.ts', 'slack-events/assistantPort.ts',
      'slack-settings/index.ts',
    ]))
  })
  it('only slackApi.ts calls fetch, exactly once, and only it names Slack\'s API address', () => {
    for (const f of files) {
      const src = code(f)
      const fetches = (src.match(/\bfetch\s*\(/g) ?? []).length
      if (name(f) === '_shared/slackApi.ts') {
        expect(fetches).toBe(1)
        expect(src).toContain("'https://slack.com/api/'")
      } else {
        expect([name(f), fetches]).toEqual([name(f), 0])
        expect([name(f), src.includes('slack.com/api')]).toEqual([name(f), false])
      }
    }
  })
  it('no file opens a socket or a stream of its own, or imports a module by URL', () => {
    for (const f of files) {
      const src = code(f)
      for (const re of [/Deno\.connect/, /Deno\.connectTls/, /\bWebSocket\b/, /\bEventSource\b/, /\bXMLHttpRequest\b/, /sendBeacon/, /import\s*\(\s*['"`]https?:/]) {
        expect([name(f), re.test(src)]).toEqual([name(f), false])
      }
      for (const m of src.matchAll(/from\s+['"]([^'"]+)['"]/g)) {
        expect([name(f), m[1]]).toEqual([name(f), expect.stringMatching(/^\.\.?\//)])
      }
    }
  })
})

describe('review round 1: exactly 1', () => {
  it('" 1" and "1\n" do not switch Slack on', async () => {
    const { fn } = fakeSlackFetch()
    vi.stubGlobal('fetch', fn)
    for (const v of [' 1', '1\n', '1 ', '01']) {
      vi.stubEnv('WILSON_SLACK_LIVE', v)
      expect(slackLive()).toBe(false)
      await expect(makeSlackApi(TOKEN, liveSlackHttp()).authTest()).rejects.toMatchObject({ code: 'not_live' })
    }
    expect(fn).not.toHaveBeenCalled()
  })
})
