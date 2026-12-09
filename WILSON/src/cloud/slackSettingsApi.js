// =============================================================================
// slackSettingsApi — Slack, from the app's side (cloud only).
//
//   slack-settings   the server function behind the Admin terminal's Slack
//                    card. Workspace admins only: the function checks the
//                    caller, and may ask for a fresh two-factor sign-in.
//   slack_channels   the channels WILSON is in, as the last sync saw them
//                    (read as the signed-in person; the database decides).
//   slack_identity_* a person's own Slack account, proposed by an email match
//                    and confirmed once by that person.
//
// 🚨 THE TWO SECRETS. The bot token and the signing secret appear exactly once
// in this file: in flight, inside slackSaveSecrets' request body, to this one
// function. They are never logged, never stored and never returned: the
// function answers with the last four characters only.
//
// Every call answers { ok: true, data } or { ok: false, status, code, words }:
// a screen renders sentences, never a raw error.
// =============================================================================

import { callEdgeFunction } from './edgeFunctions'
import { supabase } from './auth/supabaseClient'
import { devFixtures } from '../dev/devFixtures'

// Dev fixtures (dev builds only): a connected, not live Slack in memory answers in place of the server.
const fixtureSlack = () => (import.meta.env.DEV && devFixtures()?.assistantAdmin?.slack) || null

const FN = 'slack-settings'
const CEILING_MS = 30000

/** Slack's own reasons (lastError.code), in words. */
export const SLACK_REASONS = Object.freeze({
  not_live: 'This server is not allowed to talk to Slack yet.',
  invalid_auth: 'Slack did not accept the bot token. Copy the Bot User OAuth Token again (it starts with xoxb-).',
  token_revoked: 'The bot token was revoked in Slack. Reinstall the app in Slack and paste the new bot token.',
  account_inactive: 'The Slack app or its workspace is no longer active.',
  missing_scope: 'The Slack app is missing a permission it needs. Add it in Slack (OAuth and Permissions), reinstall the app, and keep the same token.',
  ratelimited: 'Slack asked WILSON to slow down. Try again in a minute.',
  uninstalled: 'The app was removed from the Slack workspace. Install it again in Slack.',
  network: 'Could not reach Slack.',
  other: 'Slack refused the request.',
})

// Read before the server's own sentence: the sign-in refusals read the same across the Admin terminal.
const WORDS = {
  unauthorized: 'Session expired. Sign in again.',
  forbidden: 'Only an active admin of this company can change Slack.',
  mfa_required: 'This needs a fresh sign-in with your authenticator code. Sign out and back in, then try again.',
  mfa_check_failed: 'Could not check your two-factor sign-in. Try again in a moment.',
  rate_limited: 'Too many requests at once. Try again in a minute.',
  http_404: 'Slack is not set up on this server yet.',
}
// Used only when the server sent no sentence of its own.
const FALLBACK = {
  not_live: 'This server is not allowed to talk to Slack yet, so nothing was sent to Slack.',
  crypto_unavailable: 'This server has no key to seal Slack’s secrets with, so nothing was saved.',
  not_connected: 'Slack is not connected yet. Paste the bot token and the signing secret first.',
  unreachable: 'Could not reach Slack.',
  slack_refused: 'Slack refused the request.',
  other_company: 'This Slack workspace is already connected to another WILSON company, so it was not saved.',
  unknown_channel: 'WILSON is not in that channel. Invite WILSON to it in Slack, then press Sync.',
  not_member: 'That WILSON account is not an active member of this company.',
  not_full_member: 'That Slack person is a guest, a bot, deactivated or from another Slack workspace, so WILSON will not act for them.',
  already_linked: 'That Slack person or that WILSON account is already linked. Unlink first.',
}

async function call(body) {
  const r = await callEdgeFunction(FN, body, { timeoutMs: CEILING_MS })
  if (r.ok) return { ok: true, data: r.data }
  // The server's own sentence is trusted for its 4xx and 502/503 refusals; any other 5xx text is never shown.
  const trusted = r.status < 500 || r.status === 502 || r.status === 503
  const detail = trusted && typeof r.data?.detail === 'string' && r.data.detail.trim() ? r.data.detail.trim() : null
  const words = WORDS[r.code] || detail || FALLBACK[r.code] || r.words
    || `Slack’s settings could not be reached (${r.status || 'no answer'}). Try again.`
  return { ok: false, status: r.status, code: r.code, words }
}

/** WILSON's own record of the connection (never calls Slack, never a secret). */
export function slackStatus() {
  const fx = fixtureSlack()
  if (fx) return fx.slackStatus()
  return call({ action: 'status' })
}

/** Send the two secrets; the server tests the token with Slack and keeps them. Hints come back, never a secret. */
export function slackSaveSecrets({ botToken, signingSecret }) {
  const fx = fixtureSlack()
  if (fx) return fx.slackSaveSecrets({ botToken, signingSecret })
  return call({ action: 'set', botToken, signingSecret })
}

/** Test the saved token with Slack again. */
export function slackTest() {
  const fx = fixtureSlack()
  if (fx) return fx.slackTest()
  return call({ action: 'test' })
}

/** The company's Slack switch. */
export function slackEnable(on) {
  const fx = fixtureSlack()
  if (fx) return fx.slackEnable(on)
  return call({ action: 'enable', on: !!on })
}

/** Read Slack's people and channels again: { channels, proposed, linked, waiting, notMatched, cut }. */
export function slackSync() {
  const fx = fixtureSlack()
  if (fx) return fx.slackSync()
  return call({ action: 'sync' })
}

/** Choose the leads channel (null for none): { leads }. */
export function slackSetLeadsChannel(channelId) {
  const fx = fixtureSlack()
  if (fx) return fx.slackSetLeadsChannel(channelId)
  return call({ action: 'set_leads', channelId: channelId ?? null })
}

/**
 * The Slack workspace's people, read from Slack at the call: { people: [{ slackUserId, slackName, state, userId, via }], cut }.
 * 🚨 Never stored by the app (no storage, no module cache): Slack's names are read each time they are shown.
 */
export function slackPeople() {
  const fx = fixtureSlack()
  if (fx) return fx.slackPeople()
  return call({ action: 'people' })
}

/** Link a Slack person to a WILSON account by hand; confirmed at once. */
export function slackLink(slackUserId, userId) {
  const fx = fixtureSlack()
  if (fx) return fx.slackLink(slackUserId, userId)
  return call({ action: 'link', slackUserId, userId })
}

/** Remove a Slack person's link: { removed }. */
export function slackUnlink(slackUserId) {
  const fx = fixtureSlack()
  if (fx) return fx.slackUnlink(slackUserId)
  return call({ action: 'unlink', slackUserId })
}

/** Disconnect (the contract's `clear`): the two secrets are deleted and the switch goes off; links are kept. */
export function slackDisconnect() {
  const fx = fixtureSlack()
  if (fx) return fx.slackDisconnect()
  return call({ action: 'clear' })
}

const MISSING = new Set(['42P01', 'PGRST205', 'PGRST202', '42883'])

/** The channels WILSON is in: { ok: true, channels: [{ slack_channel_id, name, is_private }] } or { ok: false, words }. */
export async function slackChannels() {
  const fx = fixtureSlack()
  if (fx) return fx.slackChannels()
  try {
    const { data, error } = await supabase
      .from('slack_channels')
      .select('slack_channel_id, name, is_private')
      .order('name')
    if (error) {
      return { ok: false, words: MISSING.has(error.code) ? 'Slack is not set up on this server yet.' : 'The channels could not be read.' }
    }
    return { ok: true, channels: Array.isArray(data) ? data : [] }
  } catch {
    return { ok: false, words: 'Could not reach the server. Check your connection and try again.' }
  }
}

// ── A person's own Slack account ─────────────────────────────────────────────

/** The caller's own proposals: { ok: true, rows } (empty when none, or when this server has no Slack yet). */
export async function slackIdentityMine() {
  const fx = fixtureSlack()
  if (fx) return fx.slackIdentityMine()
  try {
    const { data, error } = await supabase.rpc('slack_identity_mine')
    if (error) return MISSING.has(error.code) ? { ok: true, rows: [] } : { ok: false, words: 'Your Slack account could not be checked.' }
    return { ok: true, rows: Array.isArray(data) ? data : [] }
  } catch {
    return { ok: true, rows: [] }
  }
}

/** Yes or no to one's own proposal: { ok: true, answer: 'linked' | 'declined' } or { ok: false, words }. */
export async function slackIdentityAnswer(slackUserId, yes) {
  const fx = fixtureSlack()
  if (fx) return fx.slackIdentityAnswer(slackUserId, yes)
  try {
    const { data, error } = await supabase.rpc('slack_identity_answer', { p_slack_user_id: slackUserId, p_yes: !!yes })
    if (error) {
      return { ok: false, words: error.code === '42501' ? 'Only you can answer for your own Slack account, while you are an active member.' : 'Your answer could not be saved. Try again.' }
    }
    if (data === 'not_found') return { ok: false, words: 'That proposal is no longer there. An admin can link your Slack account by hand.' }
    return { ok: true, answer: data }
  } catch {
    return { ok: false, words: 'Could not reach the server. Check your connection and try again.' }
  }
}
