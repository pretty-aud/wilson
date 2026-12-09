// =============================================================================
// slack-events/turn.ts: what happens after Slack has its answer. One message
// from one person: who they are in WILSON, where they asked, the turn, and
// where the reply may go.
//
// In order:
//   1. Slack's own record of the person (users.info). A guest, a bot, a
//      deactivated person or someone of another Slack workspace gets no answer
//      at all, not even a reaction, and causes nothing else.
//   2. The link. A confirmed link wins. With none, the email match only
//      PROPOSES (the person confirms once in WILSON, signed in). An unlinked or
//      unconfirmed person gets one polite line, at most once an hour, and
//      nothing else: no model call, no WILSON data read.
//   3. The claims, made live by assistant_claims_for (0162): no claims (Slack
//      switched off, a company suspended, a person deactivated, removed,
//      banned), no turn.
//   (Before 2: the message itself, confirmed with Slack: that message, in that
//      conversation, by that person, with those words. The signature proves
//      Slack sent the event; this proves the person wrote it, so even someone
//      holding the signing secret cannot speak for another. A message is taken
//      once whatever event carries it. Nothing is written or said before.)
//   4. The eyes reaction.
//   5. The burst guard: 30 turns a person an hour, refusing when it cannot count.
//   6. The place: a direct message, the leads channel (open or not, asked
//      live), a channel linked to projects or clients, or an unlinked one. A
//      channel shared with another organisation gets one line and nothing else;
//      a links read that fails stops the turn.
//   7. The turn, with two Slack tools of this entry's: link_channel and
//      answer_in_dm. History: the asker's own earlier messages, and WILSON's
//      replies to the asker; nobody else's words, not even through WILSON.
//   8. Before anything composed under the claims is sent, the claims are made
//      again: changed claims get one line, not the reply; no claims, nothing.
//   9. The post. A leads channel that is not open never gets the model's text:
//      one line (naming what was saved, if anything), the rest by direct
//      message. Elsewhere in a channel, a reply that carries an amount goes by
//      direct message with one line in the channel; and an open leads channel
//      is asked again before the post. answer_in_dm runs the question again in
//      the asker's direct messages: counted by the burst guard, under claims
//      made again, and, when the first turn already changed something, told so
//      and with every write refused.
//
// Nothing here calls fetch: Slack is reached through slackApi.ts alone.
// =============================================================================

import type { ServiceClient } from '../_shared/adminGuard.ts'
import { DbRefused } from '../_shared/assistant/door.ts'
import { sha256Hex } from '../_shared/gatewayWire.ts'
import { isRateLimited } from '../_shared/rateLimit.ts'
import { makeSlackApi, SlackCallError, type SlackApi, type SlackHttp } from '../_shared/slackApi.ts'
import { noteSlackOutcome } from '../_shared/slackConnection.ts'
import { leadsOpen } from '../_shared/slackLeads.ts'
import { carriesMoney, isFullMember, splitForSlack, SLACK_MESSAGE_MAX_CHARS, type SlackEvent } from '../_shared/slackWire.ts'
import type { AssistantForSlack, Done, ExtraTool, Place, PersonDb, Who } from './assistantPort.ts'

/** Every line WILSON says in Slack on its own. */
export const LINES = {
  noAccount: 'I am WILSON. I could not match your Slack account to a WILSON account, so I did nothing. A WILSON admin can link you.',
  confirm: 'I am WILSON. Before I act for you, confirm your Slack account once in WILSON, signed in.',
  burst: 'You have asked me 30 times in the last hour, which is my limit for now. Ask again a little later.',
  channelDm: 'I answered you in a direct message, because money and notes are not shown in this channel.',
  leadsDm: 'I answered you in a direct message, because not everyone in this channel is an admin.',
  join: 'Hello, I am WILSON. To link this channel, mention me and name the project or the client, for example: link this channel to Zenith. A project\'s channel can be linked by admins and that project\'s manager; a client\'s by admins.',
  notReady: 'I am WILSON. I am not ready to answer in Slack on this server yet.',
  help: 'Hello, I am WILSON. Ask me about your projects, here or in a direct message.',
  tooLong: 'That message is too long for me. Keep it under 20,000 characters.',
  files: '(I do not read files sent in Slack yet. Attach them in the WILSON app.)',
  shared: 'I do not answer in a channel shared with another organisation. Ask me in a direct message.',
  notChecked: 'I could not check this channel just now, so I did nothing. Ask again in a moment.',
  changed: 'Your access in WILSON changed while I was answering, so I did not send the answer. Ask again.',
  unchecked: 'I could not check your access just now, so I did not send the answer. Ask again in a moment.',
} as const

/** In a leads channel that is not open: the project saved (its name only), and the rest by direct message. */
export function leadsSavedLine(labels: string[]): string {
  return `Saved in WILSON: ${labels.join(', ')}. I sent you the rest in a direct message, because not everyone in this channel is an admin.`
}

/** The burst guard (a safety bound, not a usage limit). */
const TURNS_PER_PERSON_PER_HOUR = 30
/** No new step after this much of the instance's life (it lives about 400 s after answering). */
const TURN_BUDGET_MS = 300_000
/** The functions a re-run that only reads may call: none of them writes. */
const READ_RPCS = new Set([
  'project_access_verdict', 'can_open_pipeline', 'is_own_item', 'my_turn_changes', 'otter_course_index',
  'project_last_activity', 'is_live_workspace_admin', 'assistant_request_marks',
])
/** Slack's own reasons that say the connection itself is wrong (the card's line); anything else is one message's. */
const CONNECTION_ERRORS = new Set(['not_live', 'invalid_auth', 'token_revoked', 'account_inactive', 'missing_scope', 'ratelimited', 'uninstalled', 'network'])

type TurnEvent = Extract<SlackEvent, { kind: 'turn' }>

export type WorkDeps = {
  admin: ServiceClient
  http: SlackHttp
  nowMs: () => number
  assistant: AssistantForSlack
}

export type SlackConn = { workspaceId: string; teamId: string; botUserId: string | null; leadsChannelId: string | null }

type TurnState = { dm: boolean; linked: { channel: string; name: string; isPrivate: boolean } | null }
type Claims = Record<string, unknown>

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/
const MISSING_TABLE = new Set(['42P01', 'PGRST205'])

function stripMention(text: string, botUserId: string | null): string {
  return (botUserId ? text.split(`<@${botUserId}>`).join(' ') : text).replace(/\s+/g, ' ').trim()
}

async function postIn(api: SlackApi, channel: string, text: string, threadTs?: string): Promise<void> {
  for (const piece of splitForSlack(text)) await api.post(channel, piece, threadTs)
}

type Identity = { userId: string; state: 'linked' | 'waiting' | 'declined' }

async function identityOf(admin: ServiceClient, conn: SlackConn, slackUser: string): Promise<Identity | null> {
  const { data, error } = await admin.from('slack_identities').select('user_id, confirmed_at, declined_at')
    .eq('workspace_id', conn.workspaceId).eq('team_id', conn.teamId).eq('slack_user_id', slackUser).maybeSingle()
  if (error) throw new Error('slack_identities could not be read')
  if (!data) return null
  const row = data as { user_id: string; confirmed_at: string | null; declined_at: string | null }
  return { userId: row.user_id, state: row.declined_at ? 'declined' : row.confirmed_at ? 'linked' : 'waiting' }
}

/** The email match proposes a link (never confirms one). True when a proposal now waits for the person. */
async function proposeByEmail(admin: ServiceClient, conn: SlackConn, slackUser: string, person: Record<string, unknown>): Promise<boolean> {
  const email = (person.profile as { email?: unknown } | undefined)?.email
  if (person.is_email_confirmed !== true || typeof email !== 'string' || !email) return false
  const { data, error } = await admin.rpc('slack_match_members', {
    p_workspace: conn.workspaceId, p_people: [{ slack: slackUser, email }],
  })
  if (error || !Array.isArray(data) || data.length !== 1) return false
  const m = data[0] as { slack_user_id?: unknown; user_id?: unknown }
  if (m.slack_user_id !== slackUser || typeof m.user_id !== 'string') return false
  const { error: insertErr } = await admin.from('slack_identities').insert({
    workspace_id: conn.workspaceId, team_id: conn.teamId, slack_user_id: slackUser, user_id: m.user_id, via: 'email',
  })
  return !insertErr
}

async function displayName(admin: ServiceClient, workspaceId: string, userId: string): Promise<string> {
  const { data } = await admin.from('workspace_members').select('display_name')
    .eq('workspace_id', workspaceId).eq('user_id', userId).maybeSingle()
  const name = (data as { display_name?: unknown } | null)?.display_name
  return typeof name === 'string' && name ? name : 'a WILSON member'
}

/** The claims, made now: null when the person may not act (no turn); 'failed' when they could not be read. */
async function claimsNow(admin: ServiceClient, conn: SlackConn, userId: string): Promise<Claims | null | 'failed'> {
  const { data, error } = await admin.rpc('assistant_claims_for', { p_user: userId, p_workspace: conn.workspaceId })
  if (error) return 'failed'
  return data && typeof data === 'object' ? data as Claims : null
}

/** One text for a claims object, its keys in order, so two reads compare whole. */
function canon(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map(canon).join(',')}]`
  if (v && typeof v === 'object') {
    return `{${Object.keys(v as Record<string, unknown>).sort().map((k) => `${JSON.stringify(k)}:${canon((v as Record<string, unknown>)[k])}`).join(',')}}`
  }
  return JSON.stringify(v ?? null)
}

/** That message really is in Slack: in that conversation, by that person, with those words. */
async function confirmMessage(api: SlackApi, ev: TurnEvent, botUserId: string | null): Promise<boolean> {
  let list: unknown
  try {
    list = ev.inThread
      ? (await api.replyAt(ev.channel, ev.threadTs, ev.ts)).messages
      : (await api.messageAt(ev.channel, ev.ts)).messages
  } catch (err) {
    if (err instanceof SlackCallError && CONNECTION_ERRORS.has(err.code)) throw err
    return false
  }
  return Array.isArray(list) && list.some((raw) => {
    const m = raw as Record<string, unknown>
    return m.ts === ev.ts && m.user === ev.user && !m.bot_id &&
      typeof m.text === 'string' && stripMention(m.text, botUserId) === ev.text
  })
}

/** The place, or null when the links could not be read (the turn stops: no guessing). */
async function placeOf(admin: ServiceClient, api: SlackApi, conn: SlackConn, ev: TurnEvent): Promise<Place | null> {
  if (ev.where === 'dm') return { kind: 'dm' }
  if (conn.leadsChannelId && ev.channel === conn.leadsChannelId) {
    return { kind: 'leads', open: await leadsOpen(api, admin, conn, ev.channel) }
  }
  const { data, error } = await admin.from('slack_channel_links').select('project_id, client_id')
    .eq('workspace_id', conn.workspaceId).eq('slack_channel_id', ev.channel)
  if (error) return MISSING_TABLE.has((error as { code?: string }).code ?? '') ? { kind: 'unlinked' } : null
  if (!Array.isArray(data) || data.length === 0) return { kind: 'unlinked' }
  const rows = data as Array<{ project_id: unknown; client_id: unknown }>
  return {
    kind: 'channel',
    projects: rows.map((r) => r.project_id).filter((x): x is string => typeof x === 'string'),
    clients: rows.map((r) => r.client_id).filter((x): x is string => typeof x === 'string'),
  }
}

/**
 * The asker's own earlier messages, and WILSON's replies TO THE ASKER: a reply of WILSON's is kept only when the
 * person's message before it was the asker's own. Nobody else's words, not even quoted back by WILSON.
 */
async function historyOf(api: SlackApi, conn: SlackConn, ev: TurnEvent): Promise<{ role: 'user' | 'assistant'; text: string }[]> {
  try {
    let messages: unknown[] = []
    if (ev.inThread) {
      const r = await api.replies(ev.channel, ev.threadTs, 200)
      messages = Array.isArray(r.messages) ? r.messages : []
    } else if (ev.where === 'dm') {
      const r = await api.history(ev.channel, 30)
      messages = Array.isArray(r.messages) ? [...r.messages].reverse() : []
    }
    const out: { role: 'user' | 'assistant'; text: string }[] = []
    let lastPerson: unknown = null
    for (const raw of messages) {
      const m = raw as Record<string, unknown>
      if (typeof m.ts !== 'string' || !(Number(m.ts) < Number(ev.ts))) continue
      const fromWilson = !!conn.botUserId && m.user === conn.botUserId
      if (!fromWilson && !m.bot_id) lastPerson = m.user
      const text = typeof m.text === 'string' ? stripMention(m.text, conn.botUserId).slice(0, SLACK_MESSAGE_MAX_CHARS) : ''
      if (!text) continue
      if (fromWilson) {
        if (lastPerson === ev.user) out.push({ role: 'assistant', text })
      } else if (m.user === ev.user && !m.bot_id && (m.subtype === undefined || m.subtype === 'file_share')) {
        out.push({ role: 'user', text })
      }
    }
    return out.slice(-30)
  } catch {
    return []
  }
}

/** The same door with every write refused: for a second run of a question that already changed something. */
function readOnly(db: PersonDb): PersonDb {
  const refuse = async (): Promise<never> => {
    throw new DbRefused('rls', 'This answer only reads: the change was already made in the channel.')
  }
  return {
    select: (t, q) => db.select(t, q),
    rpc: (f, a) => (READ_RPCS.has(f) ? db.rpc(f, a) : refuse()),
    insert: refuse, upsert: refuse, update: refuse, remove: refuse,
  }
}

const first = (v: unknown): Record<string, unknown> | null =>
  (Array.isArray(v) ? (v[0] ?? null) : v && typeof v === 'object' ? v : null) as Record<string, unknown> | null

/** S1: tie this channel to one project or one client, as the asker (the database decides who may). */
function linkChannelTool(api: SlackApi, channel: string, state: TurnState): ExtraTool {
  return {
    name: 'link_channel',
    description:
      'Link this Slack channel to one WILSON project or one client, so questions here are about it. Only in a channel ' +
      'that is not linked yet. Give exactly one of project_id or client_id, as ids found with list_items.',
    input_schema: {
      type: 'object',
      properties: {
        project_id: { type: 'string', description: 'The project\'s id.' },
        client_id: { type: 'string', description: 'The client\'s id.' },
      },
      additionalProperties: false,
    },
    surfaces: ['slack'],
    run: async (who: Who, input: Record<string, unknown>, db: PersonDb) => {
      if (state.linked) return { text: 'This channel was just linked.', refusal: 'duplicate' }
      if (who.place.kind !== 'unlinked') {
        return {
          text: who.place.kind === 'channel' ? 'This channel is already linked. It can be unlinked in WILSON.' : 'This conversation cannot be linked.',
          refusal: 'not_here',
        }
      }
      const projectId = typeof input.project_id === 'string' ? input.project_id : null
      const clientId = typeof input.client_id === 'string' ? input.client_id : null
      if ((projectId === null) === (clientId === null) || !UUID_RE.test((projectId ?? clientId) as string)) {
        return { text: 'Give exactly one project or one client to link.', refusal: 'bad_value' }
      }
      let info: Record<string, unknown>
      try {
        info = ((await api.channelInfo(channel)).channel ?? {}) as Record<string, unknown>
      } catch {
        return { text: 'I could not check this channel with Slack, so nothing was linked.', refusal: 'db_refused' }
      }
      if (info.is_im === true || info.is_mpim === true || info.is_archived === true || !/^[CG]/.test(channel)) {
        return { text: 'This conversation cannot be linked.', refusal: 'not_here' }
      }
      if (info.is_ext_shared === true || info.is_shared === true || info.is_org_shared === true) {
        return { text: 'A channel shared with another organisation is never linked.', refusal: 'not_allowed' }
      }
      let label: string
      if (projectId) {
        const v = first(await db.rpc('project_access_verdict', { p_project: projectId }))
        if (!v || v.can_open !== true) return { text: 'I found no such project.', refusal: 'not_found' }
        if (v.is_private === true || v.is_personal_space === true) {
          return { text: 'A private project or a personal space is never linked to a channel.', refusal: 'not_allowed' }
        }
        if (v.can_access_deal !== true) {
          return { text: 'Only an admin or this project\'s own manager can link its channel.', refusal: 'not_allowed' }
        }
        const rows = await db.select('projects', { columns: ['title'], where: [['id', 'eq', projectId]], limit: 1 })
        label = typeof rows[0]?.title === 'string' ? rows[0].title as string : 'the project'
      } else {
        if ((await db.rpc('is_live_workspace_admin', { ws: who.workspaceId })) !== true) {
          return { text: 'Only an admin can link a client\'s channel.', refusal: 'not_allowed' }
        }
        const rows = await db.select('clients', { columns: ['name'], where: [['id', 'eq', clientId]], limit: 1 })
        if (rows.length === 0) return { text: 'I found no such client.', refusal: 'not_found' }
        label = typeof rows[0].name === 'string' ? rows[0].name as string : 'the client'
      }
      try {
        await db.insert('slack_channel_links', projectId
          ? { slack_channel_id: channel, project_id: projectId }
          : { slack_channel_id: channel, client_id: clientId }, ['id'])
      } catch (err) {
        const code = (err as { code?: unknown } | null)?.code
        if (code === 'conflict') return { text: 'This channel is already linked.', refusal: 'duplicate' }
        if (code === 'rls' || code === 'check') return { text: 'You may not link this channel to that.', refusal: 'not_allowed' }
        return { text: 'The database refused the link, so this channel is not linked.', refusal: 'db_refused' }
      }
      state.linked = { channel, name: typeof info.name === 'string' ? info.name : '', isPrivate: info.is_private === true }
      return { text: `Linked this channel to ${label}.` }
    },
  }
}

/** S2: answer in the asker's direct messages instead of here (the owner's ruling on money in a channel). */
function answerInDmTool(state: TurnState): ExtraTool {
  return {
    name: 'answer_in_dm',
    description:
      'Answer in the asker\'s direct messages instead of in this channel. Call it FIRST, before any other tool, whenever the ' +
      'answer would show money, shared notes or AI memory, a client\'s record, deals, the Pipeline or next steps where they ' +
      'may not be shown, and then stop: make no change in this turn. WILSON posts one line here and answers the question ' +
      'again in private, within the asker\'s rights.',
    input_schema: { type: 'object', properties: {}, additionalProperties: false },
    surfaces: ['slack'],
    run: async (who: Who) => {
      const p = who.place
      if (p.kind === 'dm' || p.kind === 'app' || (p.kind === 'leads' && p.open)) {
        return { text: 'This is already a place where the answer can be given: answer here.', refusal: 'not_here' }
      }
      if (p.kind === 'unlinked') return { text: 'Link this channel first, or ask in a direct message.', refusal: 'not_here' }
      state.dm = true
      return { text: 'The answer will go to the asker by direct message, with one line here saying so. Do not answer the question here.' }
    },
  }
}

function replyOf(done: Done, hasFiles: boolean): string {
  const text = done.text || done.error?.message || 'Done.'
  return hasFiles ? `${text}\n\n${LINES.files}` : text
}

type ChangeSeen = { kind?: unknown; action?: unknown; label?: unknown }

/** What a turn changed, by name, for the asker's own direct messages. */
function changeLabels(done: Done): string[] {
  return (done.changes ?? []).map((c) => c as ChangeSeen)
    .map((c) => (typeof c.label === 'string' && c.label ? c.label.slice(0, 200) : 'one change'))
}

/** For a leads channel that is not open: the projects created or changed, by name only, never one with an amount. */
function projectLabels(done: Done): string[] {
  return (done.changes ?? []).map((c) => c as ChangeSeen)
    .filter((c) => c.kind === 'projects' && (c.action === 'created' || c.action === 'updated') && typeof c.label === 'string' && c.label)
    .map((c) => (c.label as string).slice(0, 200))
    .filter((l) => !carriesMoney(l))
}

/** A channel WILSON has just been linked to gets its name in the pickers' table at once. */
async function rememberChannel(admin: ServiceClient, workspaceId: string, linked: NonNullable<TurnState['linked']>): Promise<void> {
  if (!/^[CG][A-Z0-9]{2,30}$/.test(linked.channel) || !linked.name) return
  await admin.from('slack_channels').upsert({
    workspace_id: workspaceId, slack_channel_id: linked.channel, name: linked.name.slice(0, 100),
    is_private: linked.isPrivate, synced_at: new Date().toISOString(),
  }, { onConflict: 'workspace_id,slack_channel_id' })
}

/** One person's message, from the checks to the reply. */
export async function runSlackTurn(deps: WorkDeps, conn: SlackConn, token: string, ev: TurnEvent, startedMs: number): Promise<void> {
  const { admin } = deps
  const api = makeSlackApi(token, deps.http)
  const thread = ev.where === 'dm' ? (ev.inThread ? ev.threadTs : undefined) : ev.threadTs
  // A line only the asker sees: in a direct message as a reply, in a channel as a note to them alone.
  const note = async (text: string) => {
    if (ev.where === 'dm') await api.post(ev.channel, text, thread)
    else await api.postEphemeral(ev.channel, ev.user, text, thread)
  }
  const politeOnce = async (text: string) => {
    if (await isRateLimited(admin, 'slack-polite', `${conn.workspaceId}:${ev.user}`, 1, 3600)) return
    await note(text)
  }
  const burstSpent = (userId: string) =>
    isRateLimited(admin, 'slack-turn', userId, TURNS_PER_PERSON_PER_HOUR, 3600, { failOpen: false })
  try {
    const person = ((await api.usersInfo(ev.user)).user ?? null) as Record<string, unknown> | null
    if (!isFullMember(person, conn.teamId)) return
    // The message itself, before anything is written or said.
    if (!await confirmMessage(api, ev, conn.botUserId)) {
      console.error('slack-events: a message Slack does not show was not answered')
      return
    }
    // Taken once, whatever event carries it (a replayed message under a new event id runs nothing).
    const messageKey = 'M' + (await sha256Hex(`${conn.teamId}:${ev.channel}:${ev.ts}`)).slice(0, 40)
    const { data: firstTime, error: claimErr } = await admin.rpc('slack_event_claim', { p_workspace: conn.workspaceId, p_event_id: messageKey })
    if (claimErr || firstTime !== true) return

    let ident = await identityOf(admin, conn, ev.user)
    if (!ident && await proposeByEmail(admin, conn, ev.user, person as Record<string, unknown>)) ident = { userId: '', state: 'waiting' }
    if (!ident || ident.state !== 'linked') {
      await politeOnce(ident?.state === 'waiting' ? LINES.confirm : LINES.noAccount)
      return
    }
    const read = await claimsNow(admin, conn, ident.userId)
    if (read === 'failed') { await note(LINES.notChecked); return }
    if (!read) { await politeOnce(LINES.noAccount); return }
    const claims: Claims = read
    try { await api.react(ev.channel, ev.ts, 'eyes') } catch { /* a courtesy */ }
    if (await burstSpent(ident.userId)) { await note(LINES.burst); return }
    const assistant = deps.assistant
    if (!assistant) { await note(LINES.notReady); return }
    if (!ev.text) { await postIn(api, ev.channel, LINES.help, thread); return }
    if (ev.text.length > SLACK_MESSAGE_MAX_CHARS) { await note(LINES.tooLong); return }

    if (ev.where !== 'dm') {
      const info = ((await api.channelInfo(ev.channel)).channel ?? {}) as Record<string, unknown>
      if (info.is_ext_shared === true || info.is_shared === true || info.is_org_shared === true) { await note(LINES.shared); return }
    }
    const place = await placeOf(admin, api, conn, ev)
    if (!place) { await note(LINES.notChecked); return }
    const history = await historyOf(api, conn, ev)
    const who: Who = {
      userId: ident.userId,
      workspaceId: conn.workspaceId,
      name: await displayName(admin, conn.workspaceId, ident.userId),
      surface: 'slack',
      place,
      conversation: `slack:${conn.teamId}:${ev.channel}:${ev.threadTs}`,
      // Made here, so the assistant's record, the history marks and the answer all carry the same id.
      turn: crypto.randomUUID(),
      claims,
      timeZone: typeof person?.tz === 'string' ? person.tz : undefined,
      hasFiles: false,
    }
    const switches = await assistant.switches(conn.workspaceId)
    const turn = (w: Who, message: string, h: { role: 'user' | 'assistant'; text: string }[], tools: ExtraTool[], db: PersonDb) =>
      assistant.runTurn(w, { message, history: h, files: [], fileRefs: [] }, {
        db, model: assistant.model, switches,
        now: () => new Date(deps.nowMs()), elapsedMs: () => deps.nowMs() - startedMs,
        budgetMs: TURN_BUDGET_MS, extraTools: tools,
      })
    // Nothing composed under the turn's claims is sent once those claims no longer hold:
    // changed, one line; gone (Slack switched off, the person removed), nothing at all.
    const stillTheSame = async (): Promise<boolean> => {
      const again = await claimsNow(admin, conn, ident!.userId)
      if (again === 'failed') { await note(LINES.unchecked); return false }
      if (!again) return false
      if (canon(again) !== canon(claims)) { await note(LINES.changed); return false }
      return true
    }

    const state: TurnState = { dm: false, linked: null }
    const { done } = await turn(who, ev.text, history, [linkChannelTool(api, ev.channel, state), answerInDmTool(state)], assistant.db(who))
    if (state.linked) await rememberChannel(admin, conn.workspaceId, state.linked)
    const changed = (done.changes ?? []).length > 0
    // What the first run did, told to the asker alone whenever the answer itself cannot follow.
    const tellDone = async () => {
      if (changed) await postIn(api, ev.user, `Done: ${changeLabels(done).join('; ')}. Ask again for the rest.`)
    }
    if (!await stillTheSame()) { await tellDone(); return }
    const reply = replyOf(done, ev.hasFiles)

    if (place.kind === 'dm') {
      await postIn(api, ev.channel, reply, thread)
      return
    }
    const line = place.kind === 'leads' ? LINES.leadsDm : LINES.channelDm
    const projects = projectLabels(done)
    const channelLine = place.kind === 'leads' && projects.length ? leadsSavedLine(projects) : line
    if (state.dm) {
      // Answered again, privately: counted, under the same claims, and when the first run already changed
      // something, told so and with every write refused, so a change is never made twice.
      if (await burstSpent(ident.userId)) { await note(LINES.burst); await tellDone(); return }
      const dmWho: Who = { ...who, turn: crypto.randomUUID(), place: { kind: 'dm' }, conversation: `slack:${conn.teamId}:${ev.user}:${ev.ts}` }
      const db = assistant.db(dmWho)
      const message = changed
        ? `${ev.text}\n\n(Already done for this question, in the channel: ${changeLabels(done).join('; ')}. Do not do it again; answer the rest.)`
        : ev.text
      await postIn(api, ev.channel, channelLine, thread)
      const { done: private_ } = await turn(dmWho, message, [], [], changed ? readOnly(db) : db)
      if (!await stillTheSame()) { await tellDone(); return }
      await postIn(api, ev.user, replyOf(private_, ev.hasFiles))
      return
    }
    if (place.kind === 'leads') {
      // Not open at the start, or closed since: the model's own text never reaches this channel.
      if (!place.open || !await leadsOpen(api, admin, conn, ev.channel)) {
        await postIn(api, ev.channel, channelLine, thread)
        await postIn(api, ev.user, reply)
        return
      }
      await postIn(api, ev.channel, reply, thread)
      return
    }
    // A project's or a client's channel, or an unlinked one: the last check before the post.
    if (carriesMoney(reply)) {
      await postIn(api, ev.channel, line, thread)
      await postIn(api, ev.user, reply)
      return
    }
    await postIn(api, ev.channel, reply, thread)
  } catch (err) {
    // The card's line says when the connection itself is wrong; one message's trouble (a deleted thread) is not that.
    if (err instanceof SlackCallError && CONNECTION_ERRORS.has(err.code)) await noteSlackOutcome(admin, conn.workspaceId, err)
    else console.error(`slack-events: the turn stopped (${err instanceof Error ? err.name : 'error'})`)
  }
}

/** WILSON was added to a channel: one line saying how to link it. */
export async function runSlackJoin(deps: WorkDeps, conn: SlackConn, token: string, channel: string): Promise<void> {
  try {
    await makeSlackApi(token, deps.http).post(channel, LINES.join)
  } catch (err) {
    if (err instanceof SlackCallError) await noteSlackOutcome(deps.admin, conn.workspaceId, err)
  }
}
