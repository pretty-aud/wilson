// =============================================================================
// _shared/slackConnection.ts: a company's Slack connection as the server reads
// it (workspace_slack and workspace_slack_secrets, 0162), with the service
// role, which those tables give to nobody else. Shared by slack-settings (the
// admin's card) and slack-events (the endpoint).
//
// The status line's four states are decided here, once, so the card and the
// contract (CONTRACT_SLACK 3.2) can never disagree:
//   1. no token, no signing secret, or no Slack workspace: not_connected;
//   2. the last refused delivery is later than the last accepted one: refusing;
//   3. the last call to Slack failed: unreachable;
//   4. otherwise: connected.
// =============================================================================

import type { ServiceClient } from './adminGuard.ts'
import type { SlackCallError } from './slackApi.ts'

export type SlackConnectionRow = {
  workspace_id: string
  team_id: string | null
  team_name: string | null
  bot_user_id: string | null
  enabled: boolean
  leads_channel_id: string | null
  leads_open: boolean | null
  leads_not_admins: number | null
  leads_checked_at: string | null
  last_delivery_at: string | null
  last_refused_at: string | null
  last_error_code: string | null
  last_error_at: string | null
  last_ok_at: string | null
  synced_at: string | null
}

export type SlackSecretsRow = {
  bot_token_ciphertext: string | null
  bot_token_hint: string | null
  signing_secret_ciphertext: string | null
  signing_secret_hint: string | null
}

export const CONNECTION_COLUMNS =
  'workspace_id, team_id, team_name, bot_user_id, enabled, leads_channel_id, leads_open, leads_not_admins, ' +
  'leads_checked_at, last_delivery_at, last_refused_at, last_error_code, last_error_at, last_ok_at, synced_at'
const SECRET_COLUMNS = 'bot_token_ciphertext, bot_token_hint, signing_secret_ciphertext, signing_secret_hint'

/** Thrown when a read of these tables fails: the caller answers 500 or 503, never "not connected". */
export class SlackReadFailed extends Error {
  constructor(what: string) {
    super(`${what} could not be read`)
    this.name = 'SlackReadFailed'
  }
}

/** The company whose Slack workspace this is, or null. */
export async function connectionByTeam(admin: ServiceClient, teamId: string): Promise<SlackConnectionRow | null> {
  const { data, error } = await admin.from('workspace_slack').select(CONNECTION_COLUMNS).eq('team_id', teamId).maybeSingle()
  if (error) throw new SlackReadFailed('workspace_slack')
  return (data ?? null) as SlackConnectionRow | null
}

/** A company's connection row, or null when it never connected. */
export async function connectionOf(admin: ServiceClient, workspaceId: string): Promise<SlackConnectionRow | null> {
  const { data, error } = await admin.from('workspace_slack').select(CONNECTION_COLUMNS).eq('workspace_id', workspaceId).maybeSingle()
  if (error) throw new SlackReadFailed('workspace_slack')
  return (data ?? null) as SlackConnectionRow | null
}

/** A company's sealed secrets and their hints, or null. */
export async function secretsOf(admin: ServiceClient, workspaceId: string): Promise<SlackSecretsRow | null> {
  const { data, error } = await admin.from('workspace_slack_secrets').select(SECRET_COLUMNS).eq('workspace_id', workspaceId).maybeSingle()
  if (error) throw new SlackReadFailed('workspace_slack_secrets')
  return (data ?? null) as SlackSecretsRow | null
}

export type SlackState = 'not_connected' | 'connected' | 'refusing' | 'unreachable'

const at = (iso: string | null | undefined): number => (iso ? Date.parse(iso) : NaN)

/** The status line (CONTRACT_SLACK 3.2). */
export function slackState(conn: SlackConnectionRow | null, secrets: SlackSecretsRow | null): SlackState {
  if (!conn?.team_id || !conn.team_name || !secrets?.bot_token_ciphertext || !secrets.signing_secret_ciphertext) return 'not_connected'
  const refused = at(conn.last_refused_at)
  if (!Number.isNaN(refused)) {
    const delivered = at(conn.last_delivery_at)
    if (Number.isNaN(delivered) || refused > delivered) return 'refusing'
  }
  if (conn.last_error_code) return 'unreachable'
  return 'connected'
}

/**
 * Stamp the outcome of a call to Slack on the company's row: a failure sets the
 * last error, a success clears it. Best effort: a stamp that cannot be written
 * never changes what the caller answers.
 */
export async function noteSlackOutcome(admin: ServiceClient, workspaceId: string, err: SlackCallError | null): Promise<void> {
  const now = new Date().toISOString()
  const patch = err
    ? { last_error_code: err.code, last_error_at: now }
    : { last_ok_at: now, last_error_code: null, last_error_at: null }
  try {
    await admin.from('workspace_slack').update(patch).eq('workspace_id', workspaceId)
  } catch {
    // the stamp is the card's, never the caller's answer
  }
}
