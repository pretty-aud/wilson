// =============================================================================
// assistant-tick/slackPort.ts: the tick's way to Slack, for one company,
// built on the Slack side's one module (_shared/slackApi.ts: the environment
// switch WILSON_SLACK_LIVE, one address, no redirects) and its neighbours.
//
// Null for a company (so nothing is claimed and nothing is sent) when:
//   * this server may not talk to Slack (WILSON_SLACK_LIVE is not 1);
//   * the company never connected Slack, or its Slack switch is off;
//   * its bot token is missing or cannot be opened.
// A reminder goes to ONE person by direct message (their Slack user id) and
// only when that person holds a CONFIRMED, not declined, link in the
// company's connected Slack workspace. The brief goes through
// deliverLeadsBrief: the leads channel only while it is open, else each
// linked admin by direct message.
// =============================================================================

import type { ServiceClient } from '../_shared/adminGuard.ts'
import type { CompanySlack, TickSlack } from '../_shared/assistantTick/run.ts'
import { liveSlackHttp, makeSlackApi, slackLive, type SlackCallError } from '../_shared/slackApi.ts'
import { connectionOf, noteSlackOutcome, secretsOf } from '../_shared/slackConnection.ts'
import { deliverLeadsBrief } from '../_shared/slackLeads.ts'
import { openSlackSecret } from '../_shared/slackSecretCrypto.ts'

const SLACK_USER_RE = /^[UW][A-Z0-9]{2,30}$/

export function tickSlack(admin: ServiceClient): TickSlack {
  return {
    async slackFor(workspaceId: string): Promise<CompanySlack | null> {
      if (!slackLive()) return null
      const conn = await connectionOf(admin, workspaceId)
      if (!conn || !conn.enabled || !conn.team_id) return null
      const secrets = await secretsOf(admin, workspaceId)
      if (!secrets?.bot_token_ciphertext) return null
      const token = await openSlackSecret(secrets.bot_token_ciphertext)
      const api = makeSlackApi(token, liveSlackHttp())
      const teamId = conn.team_id
      return {
        async slackUserOf(userId: string) {
          const { data, error } = await admin.from('slack_identities').select('slack_user_id')
            .eq('workspace_id', workspaceId).eq('team_id', teamId).eq('user_id', userId)
            .not('confirmed_at', 'is', null).is('declined_at', null).limit(2)
          if (error) throw new Error('slack_identities could not be read')
          const rows = (data ?? []) as Array<{ slack_user_id: string }>
          if (rows.length !== 1) return null
          const id = rows[0].slack_user_id
          return SLACK_USER_RE.test(id) ? id : null
        },
        async directMessage(slackUserId: string, text: string) {
          if (!SLACK_USER_RE.test(slackUserId)) throw new Error('not a person')
          try {
            await api.post(slackUserId, text)
            await noteSlackOutcome(admin, workspaceId, null)
          } catch (err) {
            await noteSlackOutcome(admin, workspaceId, err as SlackCallError)
            throw err
          }
        },
        async deliverBrief(text: string) {
          const r = await deliverLeadsBrief(api, admin,
            { workspaceId, teamId, botUserId: conn.bot_user_id, leadsChannelId: conn.leads_channel_id }, text)
          return r.to
        },
      }
    },
  }
}
