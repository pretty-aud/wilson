// =============================================================================
// assistantAdminFixtures.js — the Admin terminal's "Assistant" section on the
// dev fixtures: the company's assistant settings, the usage card, and a Slack
// that is connected and NOT live, all in memory.
//
// What the two cloud modules answer from on the fixtures:
// src/cloud/assistantSettingsApi.js reads `assistantAdmin.settings`, and
// src/cloud/slackSettingsApi.js reads `assistantAdmin.slack`. Each stand-in
// has the module's names, arguments and answers, and the server's rules:
// any active member reads the settings; only an admin saves them, sees the
// usage, or changes Slack; a private Slack channel is an admin's to see; a
// person answers only their own Slack proposal.
//
// Slack here is "connected, not live": the server may not talk to Slack, so
// Save with a bot token, Test and Sync answer as such a server does
// (not_live); Test and Sync also leave the card's "Could not reach Slack"
// mark, as the server does, until Disconnect (a refused token does not). ONE difference, asked for by the preview's
// brief: People and Link answer as if Slack had answered (made-up people, so
// Link and Unlink can be tried); a real not-live server refuses both with
// not_live. Unlink, Disconnect, the switch and the leads channel change memory
// only, as the server does. Nothing
// leaves the page: no Slack, no token (the hints are four made-up
// characters), no model, no link to Slack's site. Made-up names only: Acme
// Studio's Slack; Sam, Lee, Kim, Dana; channels zenith, billboard, leads,
// acme-bids.
// =============================================================================

const clone = (v) => JSON.parse(JSON.stringify(v))
const minutesAgo = (n) => new Date(Date.now() - n * 60000).toISOString()
const last4 = (s) => String(s).slice(-4)

// ── The settings (workspace_assistant_settings) ──────────────────────────────

/** The database's defaults, as the cloud module states them (a test keeps the two equal). */
export const FIXTURE_DEFAULT_SETTINGS = Object.freeze({
  assistant_on: false, assistant_on_by: null, assistant_on_at: null,
  allow_money: false, allow_notes: false, allow_client_records: false, allow_files: false, allow_slack_text: false,
  brief_daily: false, brief_weekly: false, brief_hour: 8, brief_weekday: 1, brief_timezone: null,
  memory_projects: 'off', memory_clients: 'off', memory_read_channels: false,
  quiet_days: 14, updated_at: null, updated_by: null,
})

const WRITABLE = new Set([
  'assistant_on', 'allow_money', 'allow_notes', 'allow_client_records', 'allow_files', 'allow_slack_text',
  'brief_daily', 'brief_weekly', 'brief_hour', 'brief_weekday', 'brief_timezone',
  'memory_projects', 'memory_clients', 'memory_read_channels', 'quiet_days',
])
const SETTINGS_REFUSED = 'Only an admin of this company can change the assistant’s settings.'

/** Requests the usage card adds up: a month of them, by three people, on the three surfaces. */
function seedUsage(peopleIds) {
  const tools = ['assistant.app', 'assistant.app', 'assistant.slack', 'assistant.scheduled']
  const rows = []
  for (let day = 0; day < 28; day++) {
    peopleIds.forEach((userId, p) => {
      const count = (day + p) % 3
      for (let i = 0; i < count; i++) {
        const tool = tools[(day + p + i) % tools.length]
        rows.push({
          actor_user_id: tool === 'assistant.scheduled' ? null : userId,
          created_at: new Date(Date.now() - (day * 24 + p * 3 + i) * 3600000).toISOString(),
          tool,
          input_tokens: String(1200 + 137 * ((day * 7 + p * 3 + i) % 11)),
          output_tokens: String(300 + 53 * ((day * 5 + p + i) % 7)),
        })
      }
    })
  }
  return rows.sort((a, b) => b.created_at.localeCompare(a.created_at))
}

function createSettingsStandIn({ userId, appRole, peopleIds }) {
  const isAdmin = appRole === 'admin'
  let row = {
    ...FIXTURE_DEFAULT_SETTINGS,
    assistant_on: true, assistant_on_by: peopleIds[1] || userId, assistant_on_at: minutesAgo(60 * 24 * 6),
    allow_money: true, allow_notes: true, allow_client_records: true,
    brief_daily: true, brief_hour: 8, brief_timezone: 'Europe/London',
    updated_at: minutesAgo(60 * 24 * 2), updated_by: userId,
  }
  const usage = seedUsage(peopleIds)
  return {
    async loadAssistantSettings(workspaceId) { // eslint-disable-line no-unused-vars
      return { ok: true, settings: clone(row) }
    },
    async saveAssistantSettings(workspaceId, patch) { // eslint-disable-line no-unused-vars
      const body = {}
      for (const [k, v] of Object.entries(patch || {})) if (WRITABLE.has(k)) body[k] = v
      if (!Object.keys(body).length) return { ok: false, words: 'Nothing to save.' }
      if ('quiet_days' in body && !(Number.isInteger(body.quiet_days) && body.quiet_days >= 1 && body.quiet_days <= 90)) {
        return { ok: false, words: 'Quiet days must be a whole number from 1 to 90.' }
      }
      // The database: only a live admin of the company writes the row.
      if (!isAdmin) return { ok: false, words: SETTINGS_REFUSED }
      const now = new Date().toISOString()
      // The database stamps who switched the assistant on or off, and when, on any change of the switch.
      const switched = 'assistant_on' in body && body.assistant_on !== row.assistant_on
      row = {
        ...row, ...body, updated_at: now, updated_by: userId,
        ...(switched ? { assistant_on_by: userId, assistant_on_at: now } : {}),
      }
      return { ok: true, settings: clone(row) }
    },
    async loadAssistantUsage(workspaceId, since) { // eslint-disable-line no-unused-vars
      // The company's log is an admin's to read: anyone else is given no rows, as row security does.
      if (!isAdmin) return { ok: true, rows: [], capped: false }
      const from = since instanceof Date ? since.getTime() : 0
      return { ok: true, rows: clone(usage.filter((r) => Date.parse(r.created_at) >= from)), capped: false }
    },
  }
}

// ── Slack (the slack-settings function, slack_channels, slack_identity_*) ─────

const WORDS = {
  forbidden: 'Only an active admin of this company can change Slack.',
  notLive: 'This server is not allowed to talk to Slack yet, so nothing was sent to Slack.',
  notConnected: 'Slack is not connected yet. Paste the bot token and the signing secret first.',
  notMember: 'That WILSON account is not an active member of this company.',
  notFullMember: 'That Slack person is a guest, a bot, deactivated or from another Slack workspace, so WILSON will not act for them.',
  alreadyLinked: 'That Slack person or that WILSON account is already linked. Unlink first.',
  unknownChannel: 'WILSON is not in that channel. Invite WILSON to it in Slack, then press Sync.',
  leadsNotPrivate: 'The leads channel must be a private channel: anyone could join a public one later and read back what was said. Make it private in Slack, then press Sync.',
  badSecret: 'That is not a signing secret: it is 20 to 128 letters and digits.',
  badToken: 'That is not a bot token: it starts with xoxb- and has no spaces.',
  noProposal: 'That proposal is no longer there. An admin can link your Slack account by hand.',
}
const refused = (status, code, words) => ({ ok: false, status, code, words })

function createSlackStandIn({ userId, appRole, members }) {
  const isAdmin = appRole === 'admin'
  const active = members.filter((m) => m.is_active !== false)
  const others = active.filter((m) => m.user_id !== userId)
  // The Slack workspace's full members as the last sync saw them (guests and bots are never listed).
  const slackPeople = [
    { slackUserId: 'U0ACMESAM', slackName: 'Sam' },
    { slackUserId: 'U0ACMELEE', slackName: 'Lee' },
    { slackUserId: 'U0ACMEDANA', slackName: 'Dana' },
    { slackUserId: 'U0ACMEKIM', slackName: 'Kim' },
  ]
  // slack_identities: Sam is the viewer, matched by email and waiting for their own yes; Lee and Dana
  // are linked (by an admin, and by email then confirmed); Kim has no account.
  const identities = [
    { slackUserId: 'U0ACMESAM', userId, via: 'email', state: 'waiting', proposedAt: minutesAgo(60 * 5) },
    ...(others[0] ? [{ slackUserId: 'U0ACMELEE', userId: others[0].user_id, via: 'admin', state: 'linked', proposedAt: minutesAgo(60 * 24 * 3) }] : []),
    ...(others[1] ? [{ slackUserId: 'U0ACMEDANA', userId: others[1].user_id, via: 'email', state: 'linked', proposedAt: minutesAgo(60 * 24 * 4) }] : []),
  ]
  const allChannels = [
    { slack_channel_id: 'C0ACMEZEN1', name: 'zenith', is_private: false },
    { slack_channel_id: 'C0ACMEBIL1', name: 'billboard', is_private: false },
    { slack_channel_id: 'G0ACMELEAD', name: 'leads', is_private: true },
    { slack_channel_id: 'G0ACMEBIDS', name: 'acme-bids', is_private: true },
  ]
  const manifest = {
    display_information: { name: 'WILSON' },
    features: { bot_user: { display_name: 'WILSON', always_online: true } },
    oauth_config: { scopes: { bot: ['app_mentions:read', 'channels:history', 'channels:read', 'chat:write', 'groups:history', 'groups:read', 'im:history', 'reactions:write', 'users:read', 'users:read.email'] } },
    settings: { event_subscriptions: { request_url: 'https://fixtures.invalid/functions/v1/slack-events', bot_events: ['app_mention', 'app_uninstalled', 'member_joined_channel', 'message.im'] } },
  }
  let conn = {
    connected: true, enabled: true, teamName: 'Acme Studio', tokenHint: 'k7Qe', signingSecretHint: '4d1a',
    lastDeliveryAt: minutesAgo(20), lastRefusedAt: null, syncedAt: minutesAgo(65),
    leads: { channelId: 'G0ACMELEAD', name: 'leads', open: false, notAdmins: 1, checkedAt: minutesAgo(65) },
  }
  let channels = clone(allChannels)

  const state = () => (!conn.connected || !conn.tokenHint || !conn.signingSecretHint ? 'not_connected'
    : conn.lastRefusedAt && (!conn.lastDeliveryAt || conn.lastRefusedAt > conn.lastDeliveryAt) ? 'refusing'
    : conn.lastError ? 'unreachable' : 'connected')
  /** A call that needed Slack: refused, and stamped on the card as the server stamps it (nothing clears it here). */
  const notLive = () => {
    if (conn.connected) conn = { ...conn, lastError: { code: 'not_live', at: new Date().toISOString() } }
    return refused(503, 'not_live', WORDS.notLive)
  }
  const status = () => ({
    ok: true, state: state(), enabled: conn.connected && conn.enabled, live: false, cryptoConfigured: true,
    teamName: conn.connected ? conn.teamName : null, tokenHint: conn.connected ? conn.tokenHint : null,
    signingSecretHint: conn.connected ? conn.signingSecretHint : null,
    lastDeliveryAt: conn.connected ? conn.lastDeliveryAt : null, lastRefusedAt: conn.connected ? conn.lastRefusedAt : null,
    lastError: conn.connected && conn.lastError ? clone(conn.lastError) : null, syncedAt: conn.connected ? conn.syncedAt : null, leads: conn.connected ? clone(conn.leads) : null,
    eventsUrl: 'https://fixtures.invalid/functions/v1/slack-events', manifest: clone(manifest), manifestUrl: null,
  })
  /** Every action of the slack-settings function: a live admin only. */
  const adminOnly = (fn) => async (...args) => (isAdmin ? fn(...args) : refused(403, 'forbidden', WORDS.forbidden))
  const live = (i) => i.state !== 'declined'

  return {
    slackStatus: adminOnly(async () => ({ ok: true, data: status() })),
    slackSaveSecrets: adminOnly(async ({ botToken, signingSecret } = {}) => {
      // As the server: the shapes first, then a token is tested with Slack, which this server may not reach.
      if (botToken === undefined && signingSecret === undefined) return refused(400, 'bad_request', 'Send the bot token, the signing secret, or both.')
      if (botToken !== undefined && !/^xoxb-[A-Za-z0-9-]{15,507}$/.test(String(botToken).trim())) return refused(400, 'bad_request', WORDS.badToken)
      if (signingSecret !== undefined && !/^[A-Za-z0-9]{20,128}$/.test(String(signingSecret).trim())) return refused(400, 'bad_request', WORDS.badSecret)
      // Refused, and NOT marked on the card: the server does not stamp a token it could not test.
      if (botToken !== undefined) return refused(503, 'not_live', WORDS.notLive)
      if (!conn.connected) return refused(409, 'not_connected', WORDS.notConnected)
      conn = { ...conn, signingSecretHint: last4(String(signingSecret).trim()), lastRefusedAt: null }
      return { ok: true, data: { ok: true, state: state(), teamName: conn.teamName, tokenHint: conn.tokenHint, signingSecretHint: conn.signingSecretHint } }
    }),
    slackTest: adminOnly(async () => (conn.connected ? notLive() : refused(409, 'not_connected', WORDS.notConnected))),
    slackEnable: adminOnly(async (on) => {
      if (on && state() === 'not_connected') return refused(409, 'not_connected', WORDS.notConnected)
      if (conn.connected) conn = { ...conn, enabled: !!on }
      return { ok: true, data: { ok: true, enabled: conn.connected && conn.enabled } }
    }),
    slackSync: adminOnly(async () => (conn.connected ? notLive() : refused(409, 'not_connected', WORDS.notConnected))),
    slackSetLeadsChannel: adminOnly(async (channelId) => {
      if (!conn.connected) return refused(409, 'not_connected', WORDS.notConnected)
      if (channelId == null) { conn = { ...conn, leads: null }; return { ok: true, data: { ok: true, leads: null } } }
      const c = channels.find((x) => x.slack_channel_id === channelId)
      if (!c) return refused(404, 'unknown_channel', WORDS.unknownChannel)
      if (!c.is_private) return refused(409, 'leads_not_private', WORDS.leadsNotPrivate)
      conn = { ...conn, leads: { channelId, name: c.name, open: null, notAdmins: null, checkedAt: null } }
      return { ok: true, data: { ok: true, leads: clone(conn.leads) } }
    }),
    slackPeople: adminOnly(async () => {
      if (!conn.connected) return refused(409, 'not_connected', WORDS.notConnected)
      return {
        ok: true,
        data: {
          ok: true,
          cut: false,
          people: slackPeople.map((p) => {
            const i = identities.find((x) => x.slackUserId === p.slackUserId && live(x))
            return { ...p, state: i ? i.state : 'not_linked', userId: i ? i.userId : null, via: i ? i.via : null }
          }),
        },
      }
    }),
    slackLink: adminOnly(async (slackUserId, linkUserId) => {
      if (!active.some((m) => m.user_id === linkUserId)) return refused(404, 'not_member', WORDS.notMember)
      if (!conn.connected) return refused(409, 'not_connected', WORDS.notConnected)
      if (!slackPeople.some((p) => p.slackUserId === slackUserId)) return refused(409, 'not_full_member', WORDS.notFullMember)
      const mine = identities.find((x) => x.slackUserId === slackUserId && live(x))
      if (mine && !(mine.userId === linkUserId && mine.state === 'waiting')) return refused(409, 'already_linked', WORDS.alreadyLinked)
      if (identities.some((x) => x.userId === linkUserId && live(x) && x.slackUserId !== slackUserId)) return refused(409, 'already_linked', WORDS.alreadyLinked)
      const old = identities.findIndex((x) => x.slackUserId === slackUserId)
      const row = { slackUserId, userId: linkUserId, via: 'admin', state: 'linked', proposedAt: new Date().toISOString() }
      if (old >= 0) identities[old] = row
      else identities.push(row)
      return { ok: true, data: { ok: true } }
    }),
    slackUnlink: adminOnly(async (slackUserId) => {
      const i = identities.findIndex((x) => x.slackUserId === slackUserId && live(x))
      if (i < 0 || !conn.connected) return { ok: true, data: { ok: true, removed: false } }
      // A waiting proposal is set aside for good; a confirmed link is removed. A person's own "no" stays.
      if (identities[i].state === 'waiting') identities[i] = { ...identities[i], state: 'declined' }
      else identities.splice(i, 1)
      return { ok: true, data: { ok: true, removed: true } }
    }),
    slackDisconnect: adminOnly(async () => {
      conn = { ...conn, connected: false, enabled: false, teamName: null, tokenHint: null, signingSecretHint: null, leads: null, lastDeliveryAt: null, lastRefusedAt: null, lastError: null, syncedAt: null }
      channels = []
      return { ok: true, data: { ok: true } }
    }),
    async slackChannels() {
      // slack_channels: active members read the public channels; a private one is a live admin's to see.
      return { ok: true, channels: clone(channels.filter((c) => isAdmin || !c.is_private).sort((a, b) => a.name.localeCompare(b.name))) }
    },
    async slackIdentityMine() {
      if (!conn.connected) return { ok: true, rows: [] }
      return {
        ok: true,
        rows: identities.filter((x) => x.userId === userId && live(x)).map((x) => ({
          slack_user_id: x.slackUserId, team_name: conn.teamName, state: x.state, proposed_at: x.proposedAt,
        })),
      }
    },
    async slackIdentityAnswer(slackUserId, yes) {
      const i = identities.findIndex((x) => x.slackUserId === slackUserId && x.userId === userId && live(x))
      if (i < 0 || !conn.connected || (yes && identities[i].state !== 'waiting')) return { ok: false, words: WORDS.noProposal }
      identities[i] = { ...identities[i], state: yes ? 'linked' : 'declined' }
      return { ok: true, answer: yes ? 'linked' : 'declined' }
    },
  }
}

/** The Assistant section's stand-ins: `settings` for assistantSettingsApi.js, `slack` for slackSettingsApi.js. */
export function createAssistantAdminFixtures({ userId, appRole, members = [] }) {
  const peopleIds = [userId, ...members.filter((m) => m.user_id !== userId && m.is_active !== false).map((m) => m.user_id)].slice(0, 3)
  return {
    settings: createSettingsStandIn({ userId, appRole, peopleIds }),
    slack: createSlackStandIn({ userId, appRole, members }),
  }
}
