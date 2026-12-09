// =============================================================================
// assistantTickSlack.test.js: the tick's way to Slack (assistant-tick/
// slackPort.ts) over the Slack side's own module, with a fake database and a
// trapped fetch that records every request and answers like Slack. No request
// reaches a real host.
//
//   * not live (WILSON_SLACK_LIVE unset): no company gets Slack, and the
//     database is not even asked;
//   * the company's Slack switch off, or no token: no Slack;
//   * a reminder goes to a person id only, never a channel id;
//   * a person counts as linked only with exactly one confirmed, not declined
//     link in the company's connected Slack workspace;
//   * the file never calls fetch and never names Slack's address itself.
// =============================================================================

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { randomBytes } from 'node:crypto'
import { tickSlack } from '../../supabase/functions/assistant-tick/slackPort.ts'
import { sealSlackSecret } from '../../supabase/functions/_shared/slackSecretCrypto.ts'

const WS = '11111111-1111-1111-1111-111111111111'

/** A supabase-js stand-in: every chain ends in the rows the test set for that table, filtered by its eq/is/not calls. */
function fakeAdmin(tables) {
  const asked = []
  const from = (table) => {
    const filters = []
    const q = {
      select() { return q }, update(patch) { asked.push(['update', table, patch]); return q },
      eq(c, v) { filters.push((r) => r[c] === v); return q },
      is(c, v) { filters.push((r) => (r[c] ?? null) === v); return q },
      not(c, op, v) { filters.push((r) => (r[c] ?? null) !== v); return q },
      in(c, vs) { filters.push((r) => vs.includes(r[c])); return q },
      limit() { return q },
      maybeSingle() { return Promise.resolve({ data: rows()[0] ?? null, error: null }) },
      then(ok, bad) { return Promise.resolve({ data: rows(), error: null }).then(ok, bad) },
    }
    const rows = () => (tables[table] ?? []).filter((r) => filters.every((f) => f(r)))
    asked.push(['from', table])
    return q
  }
  return { admin: { from }, asked }
}

let sent
beforeEach(() => {
  sent = []
  vi.stubEnv('WILSON_SLACK_KEY_SECRET', randomBytes(32).toString('base64'))
  vi.stubGlobal('fetch', vi.fn(async (url, init) => {
    sent.push({ url, body: Object.fromEntries(new URLSearchParams(init.body)) })
    if (!String(url).startsWith('https://slack.com/api/')) throw new Error('a test reached a host that is not Slack')
    return new Response(JSON.stringify({ ok: true, members: [] }), { status: 200 })
  }))
})
afterEach(() => { vi.unstubAllEnvs(); vi.unstubAllGlobals() })

async function world({ enabled = true, links } = {}) {
  return fakeAdmin({
    workspace_slack: [{ workspace_id: WS, team_id: 'T0ACME', team_name: 'Acme Studio', bot_user_id: 'U0BOT', enabled, leads_channel_id: null }],
    workspace_slack_secrets: [{ workspace_id: WS, bot_token_ciphertext: await sealSlackSecret('xoxb-made-up-for-this-test-only'), signing_secret_ciphertext: 'x' }],
    slack_identities: links ?? [
      { workspace_id: WS, team_id: 'T0ACME', slack_user_id: 'U0ACME0SAM', user_id: 'u-sam', confirmed_at: '2026-12-09T08:00:00Z', declined_at: null },
      { workspace_id: WS, team_id: 'T0ACME', slack_user_id: 'U0ACME0LEE', user_id: 'u-lee', confirmed_at: null, declined_at: null },
      { workspace_id: WS, team_id: 'T0OTHER', slack_user_id: 'U0OTHER0KIM', user_id: 'u-kim', confirmed_at: '2026-12-09T08:00:00Z', declined_at: null },
    ],
  })
}

describe('the tick\'s Slack port', () => {
  it('not live: no Slack for anyone, and the database is not asked', async () => {
    const w = await world()
    expect(await tickSlack(w.admin).slackFor(WS)).toBeNull()
    expect(w.asked).toEqual([])
    expect(sent).toEqual([])
  })

  it('live, but the company\'s Slack switch is off: no Slack (control: on, Slack)', async () => {
    vi.stubEnv('WILSON_SLACK_LIVE', '1')
    expect(await tickSlack((await world({ enabled: false })).admin).slackFor(WS)).toBeNull()
    expect(await tickSlack((await world()).admin).slackFor(WS)).not.toBeNull()
  })

  it('only a confirmed link in the connected Slack workspace counts', async () => {
    vi.stubEnv('WILSON_SLACK_LIVE', '1')
    const s = await tickSlack((await world()).admin).slackFor(WS)
    expect(await s.slackUserOf('u-sam')).toBe('U0ACME0SAM')
    expect(await s.slackUserOf('u-lee')).toBeNull() // proposed, not confirmed
    expect(await s.slackUserOf('u-kim')).toBeNull() // another Slack workspace
    expect(await s.slackUserOf('u-dana')).toBeNull() // no link
  })

  it('a direct message goes to the person, and never to a channel', async () => {
    vi.stubEnv('WILSON_SLACK_LIVE', '1')
    const s = await tickSlack((await world()).admin).slackFor(WS)
    await s.directMessage('U0ACME0SAM', 'Reminder: Call Acme')
    expect(sent).toHaveLength(1)
    expect(sent[0].url).toBe('https://slack.com/api/chat.postMessage')
    expect(sent[0].body.channel).toBe('U0ACME0SAM')
    await expect(s.directMessage('C0ACMELEADS', 'Reminder: x')).rejects.toThrow(/not a person/)
    expect(sent).toHaveLength(1)
  })

  it('the port itself never calls fetch nor names Slack\'s address', () => {
    const src = readFileSync(join(__dirname, '..', '..', 'supabase', 'functions', 'assistant-tick', 'slackPort.ts'), 'utf8')
      .split('\n').filter((l) => !/^\s*\/\//.test(l)).join('\n')
    expect(src).not.toMatch(/\bfetch\s*\(/)
    expect(src).not.toContain('slack.com')
    expect(src).toMatch(/makeSlackApi\(token, liveSlackHttp\(\)\)/)
  })
})
