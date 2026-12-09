// =============================================================================
// _shared/slackSecretCrypto.ts: a company's Slack bot token and signing
// secret, sealed at rest (public.workspace_slack_secrets, 0162). Written by
// slack-settings, opened by slack-settings and slack-events; nothing else.
//
// storageSecretCrypto.ts exactly, under its OWN master secret,
// WILSON_SLACK_KEY_SECRET (32 random bytes, base64; per environment;
// versioned as keyVersions.ts says: version n is WILSON_SLACK_KEY_SECRET_V<n>,
// a new row is sealed under the highest present). Its own so that rotating it
// costs nothing but Slack, and rotating the AI or the storage key costs Slack
// nothing (PLAN_PART_5 3.5). A nightly dump carries the ciphertext and never
// the key. No client ever reads a value back: only the last four characters.
// =============================================================================

import { lastFourHint, makeVersionedEnvelopeCrypto } from './envelopeCrypto.ts'

const SECRET_ENV = 'WILSON_SLACK_KEY_SECRET'

export class SlackSecretCryptoUnavailable extends Error {
  constructor(name: string = SECRET_ENV) {
    super(`${name} is not configured`)
    this.name = 'SlackSecretCryptoUnavailable'
  }
}

const envelope = makeVersionedEnvelopeCrypto(SECRET_ENV, {
  unavailable: (name) => new SlackSecretCryptoUnavailable(name),
  truncated: 'slack secret envelope is truncated',
  truncatedAtBytes: 12,
})

/** True when a master secret of some version is set on this environment. */
export function slackSecretCryptoConfigured(): boolean {
  return envelope.configured()
}

export async function sealSlackSecret(plaintext: string): Promise<string> {
  return await envelope.encrypt(plaintext)
}

export async function openSlackSecret(envelopeText: string): Promise<string> {
  return await envelope.decrypt(envelopeText)
}

/** The only part of a Slack secret any client sees: its last four characters. */
export function slackSecretHint(plaintext: string): string {
  return lastFourHint(plaintext)
}
