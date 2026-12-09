// =============================================================================
// slackEventsWiring.test.js: slack-events/index.ts as deployed, run whole
// through edgeHarness: the real service client, the real transport behind the
// environment switch, EdgeRuntime.waitUntil, and no assistant yet.
//
// With WILSON_SLACK_LIVE unset (as on every environment until the owner sets
// it), a valid delivery is answered and the work stops at the first call to
// Slack: fetch is never reached, and the card is stamped not_live. With it set,
// a linked person is told in one line that WILSON is not ready in Slack yet.
// =============================================================================

import { describe, it, expect, vi, afterEach } from 'vitest'
import { loadFunction } from './edgeHarness.js'
import { sealSlackSecret } from '../../supabase/functions/_shared/slackSecretCrypto.ts'
import { LINES } from '../../supabase/functions/slack-events/turn.ts'
import { SIGNING, TOKEN, MASTER, PEOPLE, WS, slackRequest, direct, fakeSlack, slackUser, acmeWorld } from './slackTestKit.js'

vi.mock('https://esm.sh/@supabase/supabase-js@2.45.4', async () => ({
  createClient: (await import('./edgeHarness.js')).createClient,
}))

afterEach(() => {
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
})

async function run({ live }) {
  vi.stubEnv('WILSON_SLACK_KEY_SECRET', MASTER)
  const secrets = {
    signing_secret_ciphertext: await sealSlackSecret(SIGNING), signing_secret_hint: '6789',
    bot_token_ciphertext: await sealSlackSecret(TOKEN), bot_token_hint: '0000',
  }
  vi.unstubAllEnvs()
  const { w, state } = acmeWorld({
    secrets,
    identities: [{ slack_user_id: PEOPLE.sam.slack, user_id: PEOPLE.sam.user }],
    members: [{ user_id: PEOPLE.sam.user, app_role: 'user', display_name: 'Sam' }],
    claims: { [PEOPLE.sam.user]: { sub: PEOPLE.sam.user, aal: 'aal1', app_metadata: { workspace_id: WS } } },
  })
  const slack = fakeSlack({ users: { U0SAM: slackUser(PEOPLE.sam) } })
  const fetch = vi.fn(async (url, init) => slack.http({ url: String(url), ...init }))
  vi.stubGlobal('fetch', fetch)
  const pending = []
  vi.stubGlobal('EdgeRuntime', { waitUntil: (p) => pending.push(p) })
  const { handler } = await loadFunction(vi, 'slack-events', {
    WILSON_SLACK_KEY_SECRET: MASTER, ...(live ? { WILSON_SLACK_LIVE: '1' } : {}),
  })
  vi.useFakeTimers({ now: 1765270000 * 1000, toFake: ['Date'] })
  try {
    const res = await handler(slackRequest(direct()))
    await Promise.all(pending)
    return { res, w, state, slack, fetch }
  } finally {
    vi.useRealTimers()
  }
}

describe('slack-events as deployed', () => {
  it('Slack switched off on this server: answered, then nothing reaches Slack, and the card says why', async () => {
    const { res, state, fetch } = await run({ live: false })
    expect(res.status).toBe(200)
    expect(fetch).not.toHaveBeenCalled()
    expect(state.conn[0].last_error_code).toBe('not_live')
  })
  it('switched on, with no assistant on this server yet: one line to the person, and no turn', async () => {
    const { res, slack, w } = await run({ live: true })
    expect(res.status).toBe(200)
    expect(slack.posts()).toEqual([{ channel: 'D0SAM', text: LINES.notReady, thread: undefined }])
    expect(w.clients.every((c) => c.by === 'service')).toBe(true)
  })
})
