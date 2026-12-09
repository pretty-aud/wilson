// =============================================================================
// slack-events/handler.ts: the one Slack endpoint, for every company.
//
// Slack wants an answer within three seconds, so this checks the request,
// answers, and hands the work to the runtime to finish after the answer
// (EdgeRuntime.waitUntil). In order, nothing believed before it is checked:
//
//   1. POST only.
//   2. A flood guard keyed on the caller's address (Cloudflare's
//      cf-connecting-ip, gatewayShapes.clientAddress), FAILING CLOSED: no
//      person is known yet, so the limiter is the only volume control.
//   3. The raw body, as the bytes Slack signed, under a 1 MiB cap.
//   4. Slack's address check (url_verification) is answered with its
//      challenge: the one thing answered unsigned, because Slack sends it when
//      the app is created, before any secret is saved; it names no company
//      and returns only what was sent.
//   5. The company, found by the body's team id, which until step 7 is only a
//      lookup key: nothing else in the body is believed.
//   6. That company's own signing secret, unsealed.
//   7. The signature over the raw bytes, five minutes either way. Refused:
//      401, and the company's card stamped "refusing" (at most once a minute).
//   8. Which events count (slackWire.classifySlackEvent). Ignored ones, and
//      everything while the company's Slack switch is off (except Slack
//      saying the app was removed), are answered 200 and do nothing.
//   9. The event id, claimed once (slack_event_claim): Slack's retries and a
//      replayed request answer 200 and run nothing twice.
//  10. 200, empty; the work (turn.ts) after the answer.
//
// No log line carries a body, a header value, a token or a secret.
// =============================================================================

import type { ServiceClient } from '../_shared/adminGuard.ts'
import { isRateLimited } from '../_shared/rateLimit.ts'
import { clientAddress } from '../_shared/gatewayShapes.ts'
import { readEnv } from '../_shared/keyVersions.ts'
import { type SlackHttp } from '../_shared/slackApi.ts'
import { connectionByTeam, secretsOf, type SlackConnectionRow, type SlackSecretsRow } from '../_shared/slackConnection.ts'
import { openSlackSecret } from '../_shared/slackSecretCrypto.ts'
import {
  CHALLENGE_RE, classifySlackEvent, EVENT_ID_RE, parseSlackJson, readRawBody, TEAM_ID_RE, verifySlackSignature,
  type SlackEvent,
} from '../_shared/slackWire.ts'
import type { AssistantForSlack } from './assistantPort.ts'
import { runSlackJoin, runSlackTurn, type SlackConn } from './turn.ts'

export type EventsDeps = {
  admin: ServiceClient
  http: SlackHttp
  nowMs: () => number
  waitUntil: (p: Promise<unknown>) => void
  assistant: AssistantForSlack
}

/** Requests a minute from one address before the endpoint refuses. Every company's Slack traffic shares Slack's
 * sending addresses, so the bound is far above one Slack app's own delivery limit. */
const SLACK_EVENTS_PER_MINUTE = 3000

function perMinute(): number {
  const n = Number(readEnv('SLACK_EVENTS_PER_MINUTE'))
  return Number.isFinite(n) && n > 0 ? n : SLACK_EVENTS_PER_MINUTE
}

const plain = (status: number, code: string) =>
  new Response(code, { status, headers: { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store' } })
const accepted = () => new Response(null, { status: 200, headers: { 'cache-control': 'no-store' } })

async function noteDelivery(admin: ServiceClient, workspaceId: string, ok: boolean): Promise<void> {
  try {
    await admin.rpc('slack_note_delivery', { p_workspace: workspaceId, p_ok: ok })
  } catch {
    // the card's stamp, never the answer
  }
}

export async function handleSlackEvents(req: Request, deps: EventsDeps): Promise<Response> {
  const startedMs = deps.nowMs()
  if (req.method !== 'POST') return plain(405, 'method_not_allowed')

  const address = clientAddress(req.headers) ?? 'unknown'
  if (await isRateLimited(deps.admin, 'slack-events', address, perMinute(), 60, { failOpen: false })) {
    return plain(429, 'rate_limited')
  }

  const raw = await readRawBody(req)
  if (raw.kind === 'too_large') return plain(413, 'too_large')
  if (raw.kind === 'failed') return plain(400, 'bad_request')
  const payload = parseSlackJson(raw.bytes)
  if (!payload) return plain(400, 'bad_request')

  if (payload.type === 'url_verification') {
    const challenge = payload.challenge
    if (typeof challenge !== 'string' || !CHALLENGE_RE.test(challenge)) return plain(400, 'bad_request')
    return new Response(JSON.stringify({ challenge }), {
      status: 200, headers: { 'content-type': 'application/json', 'cache-control': 'no-store' },
    })
  }

  const teamId = typeof payload.team_id === 'string' ? payload.team_id : ''
  if (!TEAM_ID_RE.test(teamId)) return plain(401, 'unauthorized')
  let conn: SlackConnectionRow | null
  let secrets: SlackSecretsRow | null
  try {
    conn = await connectionByTeam(deps.admin, teamId)
    secrets = conn ? await secretsOf(deps.admin, conn.workspace_id) : null
  } catch {
    return plain(503, 'unavailable')
  }
  // One answer for an unknown Slack workspace, one not set up, and a wrong signature: the endpoint is no
  // oracle of who is a WILSON customer.
  if (!conn || !secrets?.signing_secret_ciphertext) return plain(401, 'unauthorized')

  let signingSecret: string
  try {
    signingSecret = await openSlackSecret(secrets.signing_secret_ciphertext)
  } catch {
    return plain(503, 'unavailable')
  }
  const verdict = await verifySlackSignature({
    secret: signingSecret,
    timestamp: req.headers.get('x-slack-request-timestamp'),
    signature: req.headers.get('x-slack-signature'),
    body: raw.bytes,
    nowSeconds: Math.floor(deps.nowMs() / 1000),
  })
  if (!verdict.ok) {
    deps.waitUntil(noteDelivery(deps.admin, conn.workspace_id, false))
    console.error(`slack-events: a delivery was refused (${verdict.reason})`)
    return plain(401, 'unauthorized')
  }
  deps.waitUntil(noteDelivery(deps.admin, conn.workspace_id, true))

  const event = classifySlackEvent(payload, conn.bot_user_id)
  if (event.kind === 'ignore') return accepted()
  if (event.kind !== 'uninstalled' && !conn.enabled) return accepted()

  const eventId = typeof payload.event_id === 'string' ? payload.event_id : ''
  if (!EVENT_ID_RE.test(eventId)) return accepted()
  const { data: fresh, error } = await deps.admin.rpc('slack_event_claim', { p_workspace: conn.workspace_id, p_event_id: eventId })
  if (error) return plain(503, 'unavailable')
  if (fresh !== true) return accepted()

  deps.waitUntil(runEvent(deps, conn, secrets, event, startedMs))
  return accepted()
}

/** The work after the answer. Never throws: what fails is stamped on the card or logged by its name alone. */
async function runEvent(deps: EventsDeps, row: SlackConnectionRow, secrets: SlackSecretsRow, event: SlackEvent, startedMs: number): Promise<void> {
  try {
    if (event.kind === 'uninstalled') {
      await deps.admin.from('workspace_slack')
        .update({ last_error_code: 'uninstalled', last_error_at: new Date(deps.nowMs()).toISOString() })
        .eq('workspace_id', row.workspace_id)
      return
    }
    if (!row.team_id || !secrets.bot_token_ciphertext) return
    const token = await openSlackSecret(secrets.bot_token_ciphertext)
    const conn: SlackConn = {
      workspaceId: row.workspace_id, teamId: row.team_id, botUserId: row.bot_user_id, leadsChannelId: row.leads_channel_id,
    }
    const work = { admin: deps.admin, http: deps.http, nowMs: deps.nowMs, assistant: deps.assistant }
    if (event.kind === 'joined') await runSlackJoin(work, conn, token, event.channel)
    else if (event.kind === 'turn') await runSlackTurn(work, conn, token, event, startedMs)
  } catch (err) {
    console.error(`slack-events: the work stopped (${err instanceof Error ? err.name : 'error'})`)
  }
}
