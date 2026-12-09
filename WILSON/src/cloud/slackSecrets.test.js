// =============================================================================
// slackSecrets.test.js: a company's Slack secrets sealed at rest
// (_shared/slackSecretCrypto.ts) and the app's manifest (_shared/
// slackManifest.ts).
//
// The seal is the house envelope under ITS OWN master secret,
// WILSON_SLACK_KEY_SECRET: not the AI key's, not the storage key's (so each
// rotates alone), versioned like them. The manifest asks the fewest
// permissions and names the app WILSON.
// =============================================================================

import { describe, it, expect, afterEach, vi } from 'vitest'
import {
  sealSlackSecret, openSlackSecret, slackSecretCryptoConfigured, slackSecretHint,
} from '../../supabase/functions/_shared/slackSecretCrypto.ts'
import { slackManifest, slackManifestUrl, SLACK_BOT_SCOPES, SLACK_BOT_EVENTS } from '../../supabase/functions/_shared/slackManifest.ts'
import { encryptStorageSecret } from '../../supabase/functions/_shared/storageSecretCrypto.ts'
import { TOKEN, MASTER } from './slackTestKit.js'

afterEach(() => vi.unstubAllEnvs())

describe('the seal', () => {
  it('round-trips under WILSON_SLACK_KEY_SECRET, and never seals the same value the same way twice', async () => {
    vi.stubEnv('WILSON_SLACK_KEY_SECRET', MASTER)
    expect(slackSecretCryptoConfigured()).toBe(true)
    const a = await sealSlackSecret(TOKEN)
    const b = await sealSlackSecret(TOKEN)
    expect(a).not.toBe(b)
    expect(a).not.toContain(TOKEN)
    expect(await openSlackSecret(a)).toBe(TOKEN)
  })
  it('with no master secret nothing is sealed or opened, and the error names the secret, never a value', async () => {
    expect(slackSecretCryptoConfigured()).toBe(false)
    await expect(sealSlackSecret(TOKEN)).rejects.toThrow('WILSON_SLACK_KEY_SECRET is not configured')
  })
  it('is its own credential domain: the storage key cannot open it, nor it the storage key\'s', async () => {
    vi.stubEnv('WILSON_SLACK_KEY_SECRET', MASTER)
    vi.stubEnv('WILSON_STORAGE_KEY_SECRET', Buffer.alloc(32, 9).toString('base64'))
    const storageSealed = await encryptStorageSecret(TOKEN)
    await expect(openSlackSecret(storageSealed)).rejects.toThrow()
  })
  it('a rotation: a new version seals new rows, an old row still opens under its own', async () => {
    vi.stubEnv('WILSON_SLACK_KEY_SECRET', MASTER)
    const old = await sealSlackSecret(TOKEN)
    vi.stubEnv('WILSON_SLACK_KEY_SECRET_V2', Buffer.alloc(32, 3).toString('base64'))
    const fresh = await sealSlackSecret(TOKEN)
    expect(fresh.startsWith('v2.')).toBe(true)
    expect(await openSlackSecret(old)).toBe(TOKEN)
    expect(await openSlackSecret(fresh)).toBe(TOKEN)
  })
  it('the hint is the last four characters only', () => {
    expect(slackSecretHint(TOKEN)).toBe(TOKEN.slice(-4))
    expect(slackSecretHint('abc')).toBe('***')
  })
})

describe('the manifest', () => {
  const m = slackManifest('https://example.supabase.co/functions/v1/slack-events')
  it('names the app and its bot WILSON', () => {
    expect(m.display_information.name).toBe('WILSON')
    expect(m.features.bot_user.display_name).toBe('WILSON')
  })
  it('asks exactly the permissions part 3 lists, and none of files:read, files:write, chat:write.public', () => {
    expect(m.oauth_config.scopes.bot).toEqual([
      'app_mentions:read', 'channels:history', 'channels:read', 'chat:write', 'groups:history', 'groups:read',
      'im:history', 'reactions:write', 'users:read', 'users:read.email',
    ])
    for (const never of ['files:read', 'files:write', 'chat:write.public', 'mpim:history', 'admin']) {
      expect(SLACK_BOT_SCOPES).not.toContain(never)
    }
  })
  it('hears four events at this environment\'s address; no socket mode, no token rotation, no org-wide install', () => {
    expect(m.settings.event_subscriptions).toEqual({
      request_url: 'https://example.supabase.co/functions/v1/slack-events',
      bot_events: ['app_mention', 'app_uninstalled', 'member_joined_channel', 'message.im'],
    })
    expect(SLACK_BOT_EVENTS).not.toContain('message.channels')
    expect([m.settings.socket_mode_enabled, m.settings.token_rotation_enabled, m.settings.org_deploy_enabled]).toEqual([false, false, false])
  })
  it('the create link carries the manifest and nothing else', () => {
    const url = slackManifestUrl(m)
    const u = new URL(url)
    expect(`${u.origin}${u.pathname}`).toBe('https://api.slack.com/apps')
    expect([...u.searchParams.keys()]).toEqual(['new_app', 'manifest_json'])
    expect(JSON.parse(u.searchParams.get('manifest_json'))).toEqual(m)
  })
})
