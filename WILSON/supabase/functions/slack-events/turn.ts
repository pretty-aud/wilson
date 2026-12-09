// =============================================================================
// slack-events/turn.ts: what happens after Slack has its answer. One message
// from one person: who they are in WILSON, where they asked, the turn, and
// where the reply may go.
//
// In order:
//   1. Slack's own record of the person (users.info). A guest, a bot, a
//      deactivated person or someone of another Slack workspace gets no answer
//      at all and causes nothing else (PLAN_PART_3 3.1, PLAN_PART_5 3.5).
//   2. The link. A confirmed link wins. With none, the email match only
//      PROPOSES (the person confirms once in WILSON, signed in). An unlinked or
//      unconfirmed person gets one polite line, at most once an hour, and
//      nothing else: no model call, no WILSON data read.
//   3. The claims, made live by assistant_claims_for (0162): no claims (Slack
//      switched off, a person deactivated or removed), no turn.
//   4. The burst guard: 30 turns a person an hour.
//   5. The place: a direct message, the leads channel (open or not, asked
//      live), a channel linked to projects or clients, or an unlinked one.
//   6. The turn, with two Slack tools of this entry's: link_channel and
//      answer_in_dm. Only the asker's own earlier messages and WILSON's
//      replies are given as history; nobody else's words are taken in.
//   7. The post, with the last check: in a channel where money may not be
//      shown, a reply that carries an amount goes to the asker's direct
//      messages instead, with one line in the channel; in the leads channel
//      the open check is asked AGAIN before the post, and a channel that has
//      closed since the turn began gets the line, the asker the reply.
//
// Nothing here calls fetch: Slack is reached through slackApi.ts alone.
// =============================================================================

import type { ServiceClient } from '../_shared/adminGuard.ts'
import { isRateLimited } from '../_shared/rateLimit.ts'
import { makeSlackApi, SlackCallError, type SlackApi, type SlackHttp } from '../_shared/slackApi.ts'
import { noteSlackOutcome } from '../_shared/slackConnection.ts'
import { leadsOpen } from '../_shared/slackLeads.ts'
import { carriesMoney, isFullMember, splitForSlack, SLACK_MESSAGE_MAX_CHARS, type SlackEvent } from '../_shared/slackWire.ts'
import type { AssistantForSlack, Done, ExtraTool, Place, PersonDb, Who } from './assistantPort.ts'

/** Every line WILSON says in Slack on its own (CONTRACT_SLACK section 8). */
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
} as const

/** The burst guard (amendments F): a safety bound, not a usage limit. */
export const TURNS_PER_PERSON_PER_HOUR = 30
/** No new step after this much of the instance's life (PLAN_PART_3 section 2). */
export const TURN_BUDGET_MS = 300_000

type TurnEvent = Extract<SlackEvent, { kind: 'turn' }>

export type WorkDeps = {
  admin: ServiceClient
  http: SlackHttp
  nowMs: () => number
  assistant: AssistantForSlack
}

export type SlackConn = { workspaceId: string; teamId: string; botUserId: string | null; leadsChannelId: string | null }

type TurnState = { dm: boolean; linked: { channel: string; name: string; isPrivate: boolean } | null }

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/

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

async function placeOf(admin: ServiceClient, api: SlackApi, conn: SlackConn, ev: TurnEvent): Promise<Place> {
  if (ev.where === 'dm') return { kind: 'dm' }
  if (conn.leadsChannelId && ev.channel === conn.leadsChannelId) {
    return { kind: 'leads', open: await leadsOpen(api, admin, conn, ev.channel) }
  }
  const { data, error } = await admin.from('slack_channel_links').select('project_id, client_id')
    .eq('workspace_id', conn.workspaceId).eq('slack_channel_id', ev.channel)
  if (error || !Array.isArray(data) || data.length === 0) return { kind: 'unlinked' }
  const rows = data as Array<{ project_id: unknown; client_id: unknown }>
  return {
    kind: 'channel',
    projects: rows.map((r) => r.project_id).filter((x): x is string => typeof x === 'string'),
    clients: rows.map((r) => r.client_id).filter((x): x is string => typeof x === 'string'),
  }
}

/** The asker's own earlier messages and WILSON's replies; nobody else's words (PLAN_PART_5 part 4, item 13). */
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
    for (const raw of messages) {
      const m = raw as Record<string, unknown>
      if (typeof m.ts !== 'string' || !(Number(m.ts) < Number(ev.ts))) continue
      const text = typeof m.text === 'string' ? stripMention(m.text, conn.botUserId).slice(0, SLACK_MESSAGE_MAX_CHARS) : ''
      if (!text) continue
      if (conn.botUserId && m.user === conn.botUserId) out.push({ role: 'assistant', text })
      else if (m.user === ev.user && !m.bot_id && (m.subtype === undefined || m.subtype === 'file_share')) out.push({ role: 'user', text })
    }
    return out.slice(-30)
  } catch {
    return []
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
      'Answer in the asker\'s direct messages instead of in this channel. Use it, instead of answering, whenever the answer ' +
      'would show money, shared notes or AI memory, a client\'s record, deals, the Pipeline or next steps where they may not ' +
      'be shown. WILSON then posts one line here saying so and answers the question again in private, within the asker\'s rights.',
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

/** A channel WILSON has just been linked to gets its name in the pickers' table at once. */
async function rememberChannel(admin: ServiceClient, workspaceId: string, linked: NonNullable<TurnState['linked']>): Promise<void> {
  if (!/^[CG][A-Z0-9]{2,30}$/.test(linked.channel) || !linked.name) return
  await admin.from('slack_channels').upsert({
    workspace_id: workspaceId, slack_channel_id: linked.channel, name: linked.name.slice(0, 100),
    is_private: linked.isPrivate, synced_at: new Date().toISOString(),
  }, { onConflict: 'workspace_id,slack_channel_id' })
}

/** One person's message, from the eyes to the reply. */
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
  try {
    try { await api.react(ev.channel, ev.ts, 'eyes') } catch { /* a courtesy */ }

    const person = ((await api.usersInfo(ev.user)).user ?? null) as Record<string, unknown> | null
    if (!isFullMember(person, conn.teamId)) return

    let ident = await identityOf(admin, conn, ev.user)
    if (!ident && await proposeByEmail(admin, conn, ev.user, person as Record<string, unknown>)) ident = { userId: '', state: 'waiting' }
    if (!ident || ident.state !== 'linked') {
      await politeOnce(ident?.state === 'waiting' ? LINES.confirm : LINES.noAccount)
      return
    }
    const { data: claims, error: claimsErr } = await admin.rpc('assistant_claims_for', {
      p_user: ident.userId, p_workspace: conn.workspaceId,
    })
    if (claimsErr || !claims || typeof claims !== 'object') {
      await politeOnce(LINES.noAccount)
      return
    }
    if (await isRateLimited(admin, 'slack-turn', ident.userId, TURNS_PER_PERSON_PER_HOUR, 3600)) {
      await note(LINES.burst)
      return
    }
    const assistant = deps.assistant
    if (!assistant) { await note(LINES.notReady); return }
    if (!ev.text) { await postIn(api, ev.channel, LINES.help, thread); return }
    if (ev.text.length > SLACK_MESSAGE_MAX_CHARS) { await note(LINES.tooLong); return }

    const place = await placeOf(admin, api, conn, ev)
    const history = await historyOf(api, conn, ev)
    const who: Who = {
      userId: ident.userId,
      workspaceId: conn.workspaceId,
      name: await displayName(admin, conn.workspaceId, ident.userId),
      surface: 'slack',
      place,
      conversation: `slack:${conn.teamId}:${ev.channel}:${ev.threadTs}`,
      turn: '',
      claims: claims as Record<string, unknown>,
      timeZone: typeof person?.tz === 'string' ? person.tz : undefined,
      hasFiles: false,
    }
    const switches = await assistant.switches(conn.workspaceId)
    const turn = (w: Who, h: { role: 'user' | 'assistant'; text: string }[], tools: ExtraTool[]) =>
      assistant.runTurn(w, { message: ev.text, history: h, files: [], fileRefs: [] }, {
        db: assistant.db(w), model: assistant.model, switches,
        now: () => new Date(deps.nowMs()), elapsedMs: () => deps.nowMs() - startedMs,
        budgetMs: TURN_BUDGET_MS, extraTools: tools,
      })

    const state: TurnState = { dm: false, linked: null }
    const { done } = await turn(who, history, [linkChannelTool(api, ev.channel, state), answerInDmTool(state)])
    if (state.linked) await rememberChannel(admin, conn.workspaceId, state.linked)
    const reply = replyOf(done, ev.hasFiles)

    if (place.kind === 'dm') {
      await postIn(api, ev.channel, reply, thread)
      return
    }
    const line = place.kind === 'leads' ? LINES.leadsDm : LINES.channelDm
    if (state.dm) {
      // Answered again, privately: a fresh turn in the asker's direct messages; nothing crosses but the question.
      await postIn(api, ev.channel, line, thread)
      const dmWho: Who = { ...who, place: { kind: 'dm' }, conversation: `slack:${conn.teamId}:${ev.user}:${ev.ts}` }
      const { done: private_ } = await turn(dmWho, [], [])
      await postIn(api, ev.user, replyOf(private_, ev.hasFiles))
      return
    }
    // The last check before the post.
    const stillOpen = place.kind === 'leads' && place.open && await leadsOpen(api, admin, conn, ev.channel)
    const closedSince = place.kind === 'leads' && place.open && !stillOpen
    if (closedSince || (!stillOpen && carriesMoney(reply))) {
      await postIn(api, ev.channel, line, thread)
      await postIn(api, ev.user, reply)
      return
    }
    await postIn(api, ev.channel, reply, thread)
  } catch (err) {
    if (err instanceof SlackCallError) await noteSlackOutcome(admin, conn.workspaceId, err)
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
