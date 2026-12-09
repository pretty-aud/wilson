// =============================================================================
// slack-settings: the Admin terminal's Slack card, on the server
// (CONTRACT_SLACK section 2). storage-secret's shape: a live admin with the
// two-factor step-up (adminGuard), a per-admin limiter, a capped JSON body,
// and one action a call.
//
//   status     the card's facts: the four-state line, the hints, the switch,
//              the leads channel, the manifest. Reads WILSON's rows only.
//   set        saves the bot token and/or the signing secret, sealed under
//              WILSON_SLACK_KEY_SECRET. A token is tested with Slack first
//              (auth.test, which also names its Slack workspace) and saved only
//              if it passes. Nothing is ever returned but the last four
//              characters; no answer, error or log line carries a value.
//   clear      disconnects: secrets deleted, the connection's facts emptied,
//              the switch off. People's and channels' links are kept.
//   test       tests the saved token again.
//   enable     the company's Slack switch.
//   sync       reads from Slack the channels WILSON is in and the Slack
//              workspace's people; PROPOSES a link for each person whose
//              confirmed email is one active member's (the person confirms in
//              WILSON); checks the leads channel.
//   people     the Slack workspace's full members with each one's state.
//   link       an admin links a Slack person to a WILSON account by hand.
//   unlink     removes a link.
//   set_leads  chooses the leads channel among the synced channels.
//
// Slack is reached through _shared/slackApi.ts alone, and only where the owner
// has set WILSON_SLACK_LIVE to 1: elsewhere the actions that need Slack answer
// not_live and change nothing.
// =============================================================================

import { corsHeaders, logAdminEvent, reply, requireWorkspaceAdmin, type AdminContext } from '../_shared/adminGuard.ts'
import { envInt, isRateLimited } from '../_shared/rateLimit.ts'
import { readBodyJson, SMALL_JSON_MAX_BYTES, TOO_LARGE, UUID_RE } from '../_shared/gatewayWire.ts'
import {
  liveSlackHttp, makeSlackApi, nextCursor, SlackCallError, slackLive, type SlackApi, type SlackErrorCode, type SlackHttp,
} from '../_shared/slackApi.ts'
import { openSlackSecret, sealSlackSecret, slackSecretCryptoConfigured, slackSecretHint } from '../_shared/slackSecretCrypto.ts'
import { slackManifest, slackManifestUrl } from '../_shared/slackManifest.ts'
import {
  connectionOf, noteSlackOutcome, secretsOf, slackState, type SlackConnectionRow, type SlackSecretsRow,
} from '../_shared/slackConnection.ts'
import { checkLeads, channelName } from '../_shared/slackLeads.ts'
import { CHANNEL_ID_RE, isFullMember, TEAM_ID_RE, USER_ID_RE } from '../_shared/slackWire.ts'

/** People read from Slack at most; channels at most. Past either, `cut` says so. */
export const PEOPLE_MAX = 2000
export const CHANNELS_MAX = 1000

const SAY = {
  notLive: 'This server is not allowed to talk to Slack yet, so nothing was sent to Slack.',
  noCrypto: 'This server has no key to seal Slack\'s secrets with, so nothing was saved.',
  notConnected: 'Slack is not connected yet. Paste the bot token and the signing secret first.',
  unreachable: 'Could not reach Slack.',
  otherCompany: 'This Slack workspace is already connected to another WILSON company, so it was not saved.',
  notMember: 'That WILSON account is not an active member of this company.',
  notFullMember: 'That Slack person is a guest, a bot, deactivated or from another Slack workspace, so WILSON will not act for them.',
  alreadyLinked: 'That Slack person or that WILSON account is already linked. Unlink first.',
  unknownChannel: 'WILSON is not in that channel. Invite WILSON to it in Slack, then press Sync.',
  readFailed: 'WILSON could not read its Slack settings just now. Nothing was changed.',
  writeFailed: 'WILSON could not save that just now. Nothing was half saved; try again.',
} as const

/** Slack's reasons, in words (CONTRACT_SLACK 3.3). */
export const SLACK_WORDS: Record<SlackErrorCode, string> = {
  not_live: 'This server is not allowed to talk to Slack yet.',
  invalid_auth: 'Slack did not accept the bot token. Copy the Bot User OAuth Token again (it starts with xoxb-).',
  token_revoked: 'The bot token was revoked in Slack. Reinstall the app in Slack and paste the new bot token.',
  account_inactive: 'The Slack app or its workspace is no longer active.',
  missing_scope: 'The Slack app is missing a permission it needs. Add it in Slack (OAuth and Permissions), reinstall the app, and keep the same token.',
  ratelimited: 'Slack asked WILSON to slow down. Try again in a minute.',
  uninstalled: 'The app was removed from the Slack workspace. Install it again in Slack.',
  network: 'Could not reach Slack.',
  other: 'Slack refused the request.',
}

const BOT_TOKEN_RE = /^xoxb-[A-Za-z0-9-]{10,507}$/
const SIGNING_SECRET_RE = /^[A-Za-z0-9]{20,128}$/

type Ctx = AdminContext & { http: SlackHttp }
type Body = Record<string, unknown>

function slackRefusal(err: unknown): Response {
  if (err instanceof SlackCallError) {
    if (err.code === 'not_live') return reply({ error: 'not_live', detail: SAY.notLive }, 503)
    if (err.code === 'network') return reply({ error: 'unreachable', detail: SAY.unreachable }, 502)
    return reply({ error: 'slack_refused', code: err.code, detail: SLACK_WORDS[err.code] }, 502)
  }
  return reply({ error: 'unreachable', detail: SAY.unreachable }, 502)
}

const readFailed = () => reply({ error: 'server_error', detail: SAY.readFailed }, 500)
const writeFailed = () => reply({ error: 'server_error', detail: SAY.writeFailed }, 500)
const notConnected = () => reply({ error: 'not_connected', detail: SAY.notConnected }, 409)

async function load(ctx: Ctx): Promise<{ conn: SlackConnectionRow | null; secrets: SlackSecretsRow | null } | null> {
  try {
    return { conn: await connectionOf(ctx.admin, ctx.workspaceId), secrets: await secretsOf(ctx.admin, ctx.workspaceId) }
  } catch {
    return null
  }
}

/** The saved token, opened, as a Slack API; or the refusal to answer. */
async function apiFor(ctx: Ctx): Promise<{ api: SlackApi; conn: SlackConnectionRow } | { res: Response }> {
  const got = await load(ctx)
  if (!got) return { res: readFailed() }
  const { conn, secrets } = got
  if (!conn?.team_id || !secrets?.bot_token_ciphertext) return { res: notConnected() }
  let token: string
  try {
    token = await openSlackSecret(secrets.bot_token_ciphertext)
  } catch {
    return { res: reply({ error: 'server_error', detail: 'The saved bot token cannot be opened on this server. Paste it again.' }, 500) }
  }
  return { api: makeSlackApi(token, ctx.http), conn }
}

function leadsOf(conn: SlackConnectionRow | null, name: string | null) {
  if (!conn?.leads_channel_id) return null
  return {
    channelId: conn.leads_channel_id, name, open: conn.leads_open, notAdmins: conn.leads_not_admins, checkedAt: conn.leads_checked_at,
  }
}

async function leadsName(ctx: Ctx, conn: SlackConnectionRow | null): Promise<string | null> {
  if (!conn?.leads_channel_id) return null
  const { data } = await ctx.admin.from('slack_channels').select('name')
    .eq('workspace_id', ctx.workspaceId).eq('slack_channel_id', conn.leads_channel_id).maybeSingle()
  const name = (data as { name?: unknown } | null)?.name
  return typeof name === 'string' ? name : null
}

// ── status ──────────────────────────────────────────────────────────────────
async function status(ctx: Ctx): Promise<Response> {
  const got = await load(ctx)
  if (!got) return readFailed()
  const { conn, secrets } = got
  const eventsUrl = `${Deno.env.get('SUPABASE_URL') ?? ''}/functions/v1/slack-events`
  const manifest = slackManifest(eventsUrl)
  return reply({
    ok: true,
    state: slackState(conn, secrets),
    enabled: conn?.enabled === true,
    live: slackLive(),
    cryptoConfigured: slackSecretCryptoConfigured(),
    teamName: conn?.team_name ?? null,
    tokenHint: secrets?.bot_token_hint ?? null,
    signingSecretHint: secrets?.signing_secret_hint ?? null,
    lastDeliveryAt: conn?.last_delivery_at ?? null,
    lastRefusedAt: conn?.last_refused_at ?? null,
    lastError: conn?.last_error_code ? { code: conn.last_error_code, at: conn.last_error_at } : null,
    syncedAt: conn?.synced_at ?? null,
    leads: leadsOf(conn, await leadsName(ctx, conn)),
    eventsUrl,
    manifest,
    manifestUrl: slackManifestUrl(manifest),
  })
}

// ── set ─────────────────────────────────────────────────────────────────────
async function set(ctx: Ctx, body: Body): Promise<Response> {
  const token = typeof body.botToken === 'string' ? body.botToken.trim() : undefined
  const signing = typeof body.signingSecret === 'string' ? body.signingSecret.trim() : undefined
  if (token === undefined && signing === undefined) {
    return reply({ error: 'bad_request', detail: 'Send the bot token, the signing secret, or both.' }, 400)
  }
  if (token !== undefined && !BOT_TOKEN_RE.test(token)) {
    return reply({ error: 'bad_request', detail: 'That is not a bot token: it starts with xoxb- and has no spaces.' }, 400)
  }
  if (signing !== undefined && !SIGNING_SECRET_RE.test(signing)) {
    return reply({ error: 'bad_request', detail: 'That is not a signing secret: it is 20 to 128 letters and digits.' }, 400)
  }
  if (!slackSecretCryptoConfigured()) return reply({ error: 'crypto_unavailable', detail: SAY.noCrypto }, 503)
  const got = await load(ctx)
  if (!got) return readFailed()
  const { conn, secrets } = got
  const now = new Date().toISOString()

  const patch: Record<string, unknown> = { workspace_id: ctx.workspaceId, updated_at: now, updated_by: ctx.callerId }
  if (token !== undefined) {
    let test: Record<string, unknown>
    try {
      test = await makeSlackApi(token, ctx.http).authTest()
    } catch (err) {
      if (conn && err instanceof SlackCallError) await noteSlackOutcome(ctx.admin, ctx.workspaceId, err)
      return slackRefusal(err)
    }
    const team = test.team_id, teamName = test.team, bot = test.user_id
    if (typeof team !== 'string' || !TEAM_ID_RE.test(team) || typeof bot !== 'string' || !USER_ID_RE.test(bot)) {
      return slackRefusal(new SlackCallError('other', 'auth_test_shape'))
    }
    const { data: other, error: otherErr } = await ctx.admin.from('workspace_slack').select('workspace_id')
      .eq('team_id', team).neq('workspace_id', ctx.workspaceId).maybeSingle()
    if (otherErr) return readFailed()
    if (other) return reply({ error: 'other_company', detail: SAY.otherCompany }, 409)
    Object.assign(patch, {
      team_id: team, team_name: typeof teamName === 'string' && teamName ? teamName.slice(0, 200) : team,
      bot_user_id: bot, last_ok_at: now, last_error_code: null, last_error_at: null,
    })
    if (conn?.team_id && conn.team_id !== team) {
      // Another Slack workspace: what was learnt of the old one goes, and the switch is off until an admin turns it on.
      Object.assign(patch, {
        enabled: false, leads_channel_id: null, leads_open: null, leads_not_admins: null, leads_checked_at: null,
        synced_at: null, last_delivery_at: null, last_refused_at: null,
      })
    }
  } else if (!conn?.team_id || !secrets?.bot_token_ciphertext) {
    return notConnected()
  }
  // A new signing secret starts the line afresh: the refusals were under the old one.
  if (signing !== undefined) patch.last_refused_at = null

  const sealed: Record<string, unknown> = { workspace_id: ctx.workspaceId, updated_at: now, updated_by: ctx.callerId }
  try {
    if (token !== undefined) Object.assign(sealed, { bot_token_ciphertext: await sealSlackSecret(token), bot_token_hint: slackSecretHint(token) })
    if (signing !== undefined) Object.assign(sealed, { signing_secret_ciphertext: await sealSlackSecret(signing), signing_secret_hint: slackSecretHint(signing) })
  } catch {
    return reply({ error: 'crypto_unavailable', detail: SAY.noCrypto }, 503)
  }

  const { error: connErr } = await ctx.admin.from('workspace_slack').upsert(patch, { onConflict: 'workspace_id' })
  if (connErr) {
    if ((connErr as { code?: string }).code === '23505') return reply({ error: 'other_company', detail: SAY.otherCompany }, 409)
    return writeFailed()
  }
  if (token !== undefined && conn?.team_id && conn.team_id !== patch.team_id) {
    await ctx.admin.from('slack_channels').delete().eq('workspace_id', ctx.workspaceId)
  }
  const { error: secretErr } = await ctx.admin.from('workspace_slack_secrets').upsert(sealed, { onConflict: 'workspace_id' })
  if (secretErr) return writeFailed()

  const after = await load(ctx)
  await logAdminEvent(ctx, {
    code: 'WIL-4140',
    message: 'Slack secrets saved',
    context: {
      ...(token !== undefined ? { bot_token_hint: sealed.bot_token_hint } : {}),
      ...(signing !== undefined ? { signing_secret_hint: sealed.signing_secret_hint } : {}),
      team_id: (patch.team_id ?? conn?.team_id) as string,
    },
  })
  return reply({
    ok: true,
    state: after ? slackState(after.conn, after.secrets) : 'connected',
    teamName: after?.conn?.team_name ?? null,
    tokenHint: after?.secrets?.bot_token_hint ?? null,
    signingSecretHint: after?.secrets?.signing_secret_hint ?? null,
  })
}

// ── clear ───────────────────────────────────────────────────────────────────
async function clear(ctx: Ctx): Promise<Response> {
  const { error: secretErr } = await ctx.admin.from('workspace_slack_secrets').delete().eq('workspace_id', ctx.workspaceId)
  if (secretErr) return writeFailed()
  const { error: connErr } = await ctx.admin.from('workspace_slack').update({
    team_id: null, team_name: null, bot_user_id: null, enabled: false,
    leads_channel_id: null, leads_open: null, leads_not_admins: null, leads_checked_at: null,
    last_delivery_at: null, last_refused_at: null, last_error_code: null, last_error_at: null, last_ok_at: null,
    synced_at: null, updated_at: new Date().toISOString(), updated_by: ctx.callerId,
  }).eq('workspace_id', ctx.workspaceId)
  if (connErr) return writeFailed()
  await ctx.admin.from('slack_channels').delete().eq('workspace_id', ctx.workspaceId)
  await logAdminEvent(ctx, { code: 'WIL-4141', message: 'Slack disconnected' })
  return reply({ ok: true })
}

// ── test ────────────────────────────────────────────────────────────────────
async function test(ctx: Ctx): Promise<Response> {
  const a = await apiFor(ctx)
  if ('res' in a) return a.res
  let r: Record<string, unknown>
  try {
    r = await a.api.authTest()
  } catch (err) {
    if (err instanceof SlackCallError) await noteSlackOutcome(ctx.admin, ctx.workspaceId, err)
    return slackRefusal(err)
  }
  if (r.team_id !== a.conn.team_id) {
    const err = new SlackCallError('other', 'another_workspace')
    await noteSlackOutcome(ctx.admin, ctx.workspaceId, err)
    return reply({ error: 'slack_refused', code: 'other', detail: 'The saved token now belongs to another Slack workspace. Save it again to connect that one.' }, 502)
  }
  await noteSlackOutcome(ctx.admin, ctx.workspaceId, null)
  if (typeof r.team === 'string' && r.team) {
    await ctx.admin.from('workspace_slack').update({ team_name: r.team.slice(0, 200) }).eq('workspace_id', ctx.workspaceId)
  }
  const after = await load(ctx)
  return reply({ ok: true, state: after ? slackState(after.conn, after.secrets) : 'connected', teamName: after?.conn?.team_name ?? null })
}

// ── enable ──────────────────────────────────────────────────────────────────
async function enable(ctx: Ctx, body: Body): Promise<Response> {
  if (typeof body.on !== 'boolean') return reply({ error: 'bad_request', detail: 'Send on: true or on: false.' }, 400)
  const got = await load(ctx)
  if (!got) return readFailed()
  const { conn, secrets } = got
  if (body.on && (!conn?.team_id || !secrets?.bot_token_ciphertext || !secrets.signing_secret_ciphertext)) return notConnected()
  if (!conn) return reply({ ok: true, enabled: false })
  const { error } = await ctx.admin.from('workspace_slack')
    .update({ enabled: body.on, updated_at: new Date().toISOString(), updated_by: ctx.callerId })
    .eq('workspace_id', ctx.workspaceId)
  if (error) return writeFailed()
  await logAdminEvent(ctx, { code: 'WIL-4142', message: body.on ? 'Slack switched on' : 'Slack switched off', context: { enabled: body.on } })
  return reply({ ok: true, enabled: body.on })
}

type SlackPerson = Record<string, unknown> & { id: string }

/** The Slack workspace's full members, at most PEOPLE_MAX. */
async function fullMembers(api: SlackApi, teamId: string): Promise<{ people: SlackPerson[]; cut: boolean }> {
  const people: SlackPerson[] = []
  let cursor: string | undefined
  let read = 0
  do {
    const page = await api.usersList(cursor)
    const members = Array.isArray(page.members) ? page.members as Record<string, unknown>[] : []
    for (const m of members) {
      read++
      if (typeof m.id === 'string' && USER_ID_RE.test(m.id) && isFullMember(m, teamId)) people.push(m as SlackPerson)
    }
    if (read >= PEOPLE_MAX) return { people, cut: nextCursor(page) !== undefined || read > PEOPLE_MAX }
    cursor = nextCursor(page)
  } while (cursor)
  return { people, cut: false }
}

type Link = { slack_user_id: string; user_id: string; via: string; confirmed_at: string | null; declined_at: string | null }

async function linksOf(ctx: Ctx, teamId: string): Promise<Map<string, Link> | null> {
  const { data, error } = await ctx.admin.from('slack_identities')
    .select('slack_user_id, user_id, via, confirmed_at, declined_at')
    .eq('workspace_id', ctx.workspaceId).eq('team_id', teamId)
  if (error) return null
  return new Map(((data ?? []) as Link[]).map((l) => [l.slack_user_id, l]))
}

const nameOf = (p: Record<string, unknown>): string => {
  const profile = (p.profile ?? {}) as Record<string, unknown>
  for (const v of [profile.display_name, profile.real_name, p.real_name, p.name]) if (typeof v === 'string' && v.trim()) return v.trim()
  return p.id as string
}

// ── sync ────────────────────────────────────────────────────────────────────
async function sync(ctx: Ctx): Promise<Response> {
  const a = await apiFor(ctx)
  if ('res' in a) return a.res
  const { api, conn } = a
  const teamId = conn.team_id as string
  const now = new Date().toISOString()
  let cut = false
  try {
    // The channels WILSON is in.
    const channels: Array<{ workspace_id: string; slack_channel_id: string; name: string; is_private: boolean; synced_at: string }> = []
    let cursor: string | undefined
    do {
      const page = await api.botChannels(cursor)
      for (const c of (Array.isArray(page.channels) ? page.channels : []) as Record<string, unknown>[]) {
        if (typeof c.id !== 'string' || !/^[CG][A-Z0-9]{2,30}$/.test(c.id) || typeof c.name !== 'string' || !c.name) continue
        if (c.is_im === true || c.is_mpim === true || c.is_archived === true) continue
        channels.push({ workspace_id: ctx.workspaceId, slack_channel_id: c.id, name: c.name.slice(0, 100), is_private: c.is_private === true, synced_at: now })
      }
      cursor = nextCursor(page)
      if (channels.length >= CHANNELS_MAX) { cut = cut || cursor !== undefined; break }
    } while (cursor)
    if (channels.length) {
      const { error } = await ctx.admin.from('slack_channels').upsert(channels, { onConflict: 'workspace_id,slack_channel_id' })
      if (error) return writeFailed()
    }
    // What the sync did not see again is gone from the pickers.
    await ctx.admin.from('slack_channels').delete().eq('workspace_id', ctx.workspaceId).lt('synced_at', now)

    // The people: PROPOSE a link for each one whose confirmed email is one active member's.
    const { people, cut: peopleCut } = await fullMembers(api, teamId)
    cut = cut || peopleCut
    const links = await linksOf(ctx, teamId)
    if (!links) return readFailed()
    const linkedUsers = new Set([...links.values()].filter((l) => !l.declined_at).map((l) => l.user_id))
    const asked = people
      .filter((p) => !links.has(p.id) && p.is_email_confirmed === true)
      .map((p) => ({ slack: p.id, email: (p.profile as { email?: unknown } | undefined)?.email }))
      .filter((p): p is { slack: string; email: string } => typeof p.email === 'string' && p.email !== '')
    let proposed = 0
    if (asked.length) {
      const { data, error } = await ctx.admin.rpc('slack_match_members', { p_workspace: ctx.workspaceId, p_people: asked })
      if (error) return readFailed()
      const rows = ((data ?? []) as Array<{ slack_user_id: string; user_id: string }>)
        .filter((m) => !linkedUsers.has(m.user_id))
        .map((m) => ({ workspace_id: ctx.workspaceId, team_id: teamId, slack_user_id: m.slack_user_id, user_id: m.user_id, via: 'email' }))
      if (rows.length) {
        const { error: insertErr } = await ctx.admin.from('slack_identities').insert(rows)
        if (insertErr) return writeFailed()
        proposed = rows.length
      }
    }
    let linked = 0, waiting = 0
    for (const p of people) {
      const l = links.get(p.id)
      if (!l || l.declined_at) continue
      if (l.confirmed_at) linked++
      else waiting++
    }
    waiting += proposed
    const notMatched = people.length - linked - waiting

    // The leads channel, checked now for the card (and again before every post).
    const leadsPatch: Record<string, unknown> = {}
    if (conn.leads_channel_id) {
      try {
        const v = await checkLeads(api, ctx.admin, { workspaceId: ctx.workspaceId, teamId, botUserId: conn.bot_user_id }, conn.leads_channel_id)
        Object.assign(leadsPatch, { leads_open: v.open, leads_not_admins: v.notAdmins, leads_checked_at: now })
      } catch (err) {
        if (err instanceof SlackCallError && err.code !== 'other') throw err
        Object.assign(leadsPatch, { leads_open: false, leads_not_admins: null, leads_checked_at: now })
      }
    }
    await ctx.admin.from('workspace_slack').update({
      ...leadsPatch, synced_at: now, last_ok_at: now, last_error_code: null, last_error_at: null,
    }).eq('workspace_id', ctx.workspaceId)
    return reply({ ok: true, channels: channels.length, proposed, linked, waiting, notMatched, syncedAt: now, cut })
  } catch (err) {
    if (err instanceof SlackCallError) {
      await noteSlackOutcome(ctx.admin, ctx.workspaceId, err)
      return slackRefusal(err)
    }
    return writeFailed()
  }
}

// ── people ──────────────────────────────────────────────────────────────────
async function people(ctx: Ctx): Promise<Response> {
  const a = await apiFor(ctx)
  if ('res' in a) return a.res
  const teamId = a.conn.team_id as string
  let read: { people: SlackPerson[]; cut: boolean }
  try {
    read = await fullMembers(a.api, teamId)
  } catch (err) {
    if (err instanceof SlackCallError) await noteSlackOutcome(ctx.admin, ctx.workspaceId, err)
    return slackRefusal(err)
  }
  const links = await linksOf(ctx, teamId)
  if (!links) return readFailed()
  return reply({
    ok: true,
    people: read.people.map((p) => {
      const l = links.get(p.id)
      const live = l && !l.declined_at ? l : null
      return {
        slackUserId: p.id,
        slackName: nameOf(p),
        state: !live ? 'not_linked' : live.confirmed_at ? 'linked' : 'waiting',
        userId: live?.user_id ?? null,
        via: live?.via ?? null,
      }
    }),
    cut: read.cut,
  })
}

// ── link and unlink ─────────────────────────────────────────────────────────
async function link(ctx: Ctx, body: Body): Promise<Response> {
  const slackUserId = typeof body.slackUserId === 'string' ? body.slackUserId : ''
  const userId = typeof body.userId === 'string' ? body.userId : ''
  if (!USER_ID_RE.test(slackUserId) || !UUID_RE.test(userId)) {
    return reply({ error: 'bad_request', detail: 'Send a Slack person (slackUserId) and a WILSON account (userId).' }, 400)
  }
  const { data: member, error: memberErr } = await ctx.admin.from('workspace_members').select('user_id')
    .eq('workspace_id', ctx.workspaceId).eq('user_id', userId).eq('is_active', true).maybeSingle()
  if (memberErr) return readFailed()
  if (!member) return reply({ error: 'not_member', detail: SAY.notMember }, 404)
  const a = await apiFor(ctx)
  if ('res' in a) return a.res
  const teamId = a.conn.team_id as string
  let person: Record<string, unknown> | null
  try {
    person = ((await a.api.usersInfo(slackUserId)).user ?? null) as Record<string, unknown> | null
  } catch (err) {
    if (err instanceof SlackCallError && err.slackError === 'user_not_found') {
      return reply({ error: 'not_full_member', detail: SAY.notFullMember }, 409)
    }
    if (err instanceof SlackCallError) await noteSlackOutcome(ctx.admin, ctx.workspaceId, err)
    return slackRefusal(err)
  }
  if (!isFullMember(person, teamId) || person?.id !== slackUserId) {
    return reply({ error: 'not_full_member', detail: SAY.notFullMember }, 409)
  }
  for (const [column, value] of [['slack_user_id', slackUserId], ['user_id', userId]] as const) {
    const { data, error } = await ctx.admin.from('slack_identities').select('slack_user_id')
      .eq('workspace_id', ctx.workspaceId).eq('team_id', teamId).eq(column, value).is('declined_at', null)
    if (error) return readFailed()
    if (Array.isArray(data) && data.length) return reply({ error: 'already_linked', detail: SAY.alreadyLinked }, 409)
  }
  const now = new Date().toISOString()
  const { error } = await ctx.admin.from('slack_identities').upsert({
    workspace_id: ctx.workspaceId, team_id: teamId, slack_user_id: slackUserId, user_id: userId, via: 'admin',
    proposed_at: now, confirmed_at: now, declined_at: null, linked_by: ctx.callerId,
  }, { onConflict: 'workspace_id,team_id,slack_user_id' })
  if (error) {
    if ((error as { code?: string }).code === '23505') return reply({ error: 'already_linked', detail: SAY.alreadyLinked }, 409)
    return writeFailed()
  }
  await logAdminEvent(ctx, { code: 'WIL-4143', message: 'Slack person linked by an admin', context: { slack_user_id: slackUserId, user_id: userId } })
  return reply({ ok: true })
}

async function unlink(ctx: Ctx, body: Body): Promise<Response> {
  const slackUserId = typeof body.slackUserId === 'string' ? body.slackUserId : ''
  if (!USER_ID_RE.test(slackUserId)) return reply({ error: 'bad_request', detail: 'Send the Slack person (slackUserId).' }, 400)
  const got = await load(ctx)
  if (!got) return readFailed()
  if (!got.conn?.team_id) return reply({ ok: true, removed: false })
  const { data, error } = await ctx.admin.from('slack_identities').delete()
    .eq('workspace_id', ctx.workspaceId).eq('team_id', got.conn.team_id).eq('slack_user_id', slackUserId).select('slack_user_id')
  if (error) return writeFailed()
  const removed = Array.isArray(data) && data.length > 0
  if (removed) await logAdminEvent(ctx, { code: 'WIL-4144', message: 'Slack person unlinked by an admin', context: { slack_user_id: slackUserId } })
  return reply({ ok: true, removed })
}

// ── set_leads ───────────────────────────────────────────────────────────────
async function setLeads(ctx: Ctx, body: Body): Promise<Response> {
  const channelId = body.channelId === null ? null : typeof body.channelId === 'string' ? body.channelId : undefined
  if (channelId === undefined || (channelId !== null && !CHANNEL_ID_RE.test(channelId))) {
    return reply({ error: 'bad_request', detail: 'Send a channel (channelId), or null for none.' }, 400)
  }
  const got = await load(ctx)
  if (!got) return readFailed()
  if (!got.conn?.team_id) return notConnected()
  let name: string | null = null
  if (channelId !== null) {
    const { data, error } = await ctx.admin.from('slack_channels').select('name')
      .eq('workspace_id', ctx.workspaceId).eq('slack_channel_id', channelId).maybeSingle()
    if (error) return readFailed()
    if (!data) return reply({ error: 'unknown_channel', detail: SAY.unknownChannel }, 404)
    name = (data as { name: string }).name
  }
  const { error } = await ctx.admin.from('workspace_slack').update({
    leads_channel_id: channelId, leads_open: null, leads_not_admins: null, leads_checked_at: null,
    updated_at: new Date().toISOString(), updated_by: ctx.callerId,
  }).eq('workspace_id', ctx.workspaceId)
  if (error) return writeFailed()
  return reply({
    ok: true,
    leads: channelId === null ? null : { channelId, name, open: null, notAdmins: null, checkedAt: null },
  })
}

const ACTIONS: Record<string, (ctx: Ctx, body: Body) => Promise<Response>> = {
  status, set, clear, test, enable, sync, people, link, unlink, set_leads: setLeads,
}

Deno.serve(async (req: Request) => {
  if (req.method === 'OPTIONS') return new Response(null, { headers: corsHeaders })
  if (req.method !== 'POST') return reply({ error: 'method_not_allowed' }, 405)

  const guard = await requireWorkspaceAdmin(req)
  if (!guard.ok) return guard.res

  if (await isRateLimited(guard.ctx.admin, 'slack-settings', guard.ctx.callerId, envInt('SLACK_SETTINGS_RPM', 20), 60)) {
    return reply({ error: 'rate_limited', detail: 'Too many requests: wait a minute and try again.' }, 429)
  }

  const sent = await readBodyJson(req, SMALL_JSON_MAX_BYTES)
  if (sent.kind === 'too_large') return reply({ ...TOO_LARGE }, 413)
  if (sent.kind === 'not_json' || !sent.value || typeof sent.value !== 'object' || Array.isArray(sent.value)) {
    return reply({ error: 'bad_request', detail: 'The request body is not a JSON object.' }, 400)
  }
  const body = sent.value as Body
  const run = typeof body.action === 'string' ? ACTIONS[body.action] : undefined
  if (!run) {
    return reply({ error: 'bad_request', detail: `action must be one of ${Object.keys(ACTIONS).join(', ')}` }, 400)
  }
  return await run({ ...guard.ctx, http: liveSlackHttp() }, body)
})
