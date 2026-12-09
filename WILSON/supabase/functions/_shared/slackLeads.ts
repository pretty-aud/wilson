// =============================================================================
// _shared/slackLeads.ts: the leads channel's one rule, and the brief's way
// there (the owner's answers on who sees the deals and who reads the brief).
//
// The leads channel is OPEN only while it is a private channel shared with
// no other organisation, and every person in it, WILSON itself aside, is a
// linked, live admin of the company: a confirmed link in the
// company's connected Slack workspace, to a member whose live row says admin.
// A person who is not linked counts as not an admin, and so does any other
// bot (it is nobody's account, and it can carry what it reads elsewhere). A
// channel with nobody in it, one too large to read whole, or one that cannot
// be read at all is NOT open: when WILSON cannot vouch for a channel, the
// channel is closed.
//
// It is asked LIVE, never from a stored copy: before every turn there and
// again before every post there (the stored leads_open is only the card's).
//
// The brief (the scheduler's, a later build) goes through deliverLeadsBrief:
// open, it is posted in the channel; not open, it is not posted there in any
// form, and each linked admin gets it by direct message, its first line
// naming the channel.
// =============================================================================

import type { ServiceClient } from './adminGuard.ts'
import { type SlackApi, nextCursor } from './slackApi.ts'
import { splitForSlack } from './slackWire.ts'

/** More people than this and the channel is not vouched for (not open). */
export const LEADS_MEMBERS_MAX = 1000
const IN_CHUNK = 150
const PAGE = 1000

export type LeadsConnection = { workspaceId: string; teamId: string; botUserId: string | null }
export type LeadsVerdict = { open: boolean; people: number; notAdmins: number }

/** The Slack ids of the company's linked, live admins in its connected Slack workspace. */
async function linkedAdmins(admin: ServiceClient, conn: LeadsConnection, among?: string[]): Promise<Map<string, string>> {
  const links: Array<{ slack_user_id: string; user_id: string }> = []
  const chunks = among ? Array.from({ length: Math.ceil(among.length / IN_CHUNK) }, (_, i) => among.slice(i * IN_CHUNK, (i + 1) * IN_CHUNK)) : [null]
  for (const chunk of chunks) {
    // Paged: PostgREST answers at most 1,000 rows a request.
    for (let from = 0; ; from += PAGE) {
      let q = admin.from('slack_identities').select('slack_user_id, user_id')
        .eq('workspace_id', conn.workspaceId).eq('team_id', conn.teamId)
        .not('confirmed_at', 'is', null).is('declined_at', null)
      if (chunk) q = q.in('slack_user_id', chunk)
      const { data, error } = await q.order('slack_user_id').range(from, from + PAGE - 1)
      if (error) throw new Error('slack_identities could not be read')
      const rows = (data ?? []) as Array<{ slack_user_id: string; user_id: string }>
      links.push(...rows)
      if (rows.length < PAGE) break
    }
  }
  const out = new Map<string, string>()
  if (links.length === 0) return out
  const userIds = [...new Set(links.map((l) => l.user_id))]
  const admins = new Set<string>()
  for (let i = 0; i < userIds.length; i += IN_CHUNK) {
    const { data, error } = await admin.from('workspace_members').select('user_id')
      .eq('workspace_id', conn.workspaceId).eq('is_active', true).eq('app_role', 'admin')
      .in('user_id', userIds.slice(i, i + IN_CHUNK))
    if (error) throw new Error('workspace_members could not be read')
    for (const r of (data ?? []) as Array<{ user_id: string }>) admins.add(r.user_id)
  }
  for (const l of links) if (admins.has(l.user_id)) out.set(l.slack_user_id, l.user_id)
  return out
}

/** Is the channel open: every person in it a linked, live admin? Throws when it cannot be read. */
export async function checkLeads(api: SlackApi, admin: ServiceClient, conn: LeadsConnection, channel: string): Promise<LeadsVerdict> {
  // A public channel can be joined, and read back, by anyone later; a shared one is read by another
  // organisation: neither is ever open, whoever is in it now.
  const info = ((await api.channelInfo(channel)).channel ?? {}) as Record<string, unknown>
  if (info.is_private !== true || info.is_ext_shared === true || info.is_shared === true || info.is_org_shared === true) {
    return { open: false, people: 0, notAdmins: 0 }
  }
  const people: string[] = []
  let cursor: string | undefined
  do {
    const page = await api.channelMembers(channel, cursor)
    const ids = Array.isArray(page.members) ? page.members.filter((m): m is string => typeof m === 'string') : []
    for (const id of ids) if (id !== conn.botUserId) people.push(id)
    if (people.length > LEADS_MEMBERS_MAX) return { open: false, people: people.length, notAdmins: people.length }
    cursor = nextCursor(page)
  } while (cursor)
  if (people.length === 0) return { open: false, people: 0, notAdmins: 0 }
  const admins = await linkedAdmins(admin, conn, people)
  const notAdmins = people.filter((p) => !admins.has(p)).length
  return { open: notAdmins === 0, people: people.length, notAdmins }
}

/** The same question, answered closed whenever it cannot be answered. */
export async function leadsOpen(api: SlackApi, admin: ServiceClient, conn: LeadsConnection, channel: string): Promise<boolean> {
  try {
    return (await checkLeads(api, admin, conn, channel)).open
  } catch {
    return false
  }
}

/** The channel's name as the last sync saw it, else as Slack says, else "leads". */
async function channelName(api: SlackApi, admin: ServiceClient, workspaceId: string, channel: string): Promise<string> {
  const { data } = await admin.from('slack_channels').select('name')
    .eq('workspace_id', workspaceId).eq('slack_channel_id', channel).maybeSingle()
  const stored = (data as { name?: unknown } | null)?.name
  if (typeof stored === 'string' && stored) return stored
  try {
    const info = await api.channelInfo(channel)
    const name = (info.channel as { name?: unknown } | undefined)?.name
    if (typeof name === 'string' && name) return name
  } catch {
    // the name is a courtesy
  }
  return 'leads'
}

export type BriefDelivery = { to: 'channel' } | { to: 'admins'; count: number } | { to: 'nobody' }

/**
 * The brief's way to Slack. Open: in the leads channel. Not open: never there,
 * in any form; to each linked, live admin by direct message, first line
 * "Sent to you directly because not everyone in #<name> is an admin.".
 * The caller is the scheduler (a later build), which writes the brief.
 */
export async function deliverLeadsBrief(
  api: SlackApi, admin: ServiceClient, conn: LeadsConnection & { leadsChannelId: string | null }, brief: string,
): Promise<BriefDelivery> {
  if (!conn.leadsChannelId) return { to: 'nobody' }
  if (await leadsOpen(api, admin, conn, conn.leadsChannelId)) {
    for (const piece of splitForSlack(brief)) await api.post(conn.leadsChannelId, piece)
    return { to: 'channel' }
  }
  const name = await channelName(api, admin, conn.workspaceId, conn.leadsChannelId)
  const admins = await linkedAdmins(admin, conn)
  const text = `Sent to you directly because not everyone in #${name} is an admin.\n\n${brief}`
  let sent = 0
  for (const slackUser of admins.keys()) {
    // Each admin on their own: one who cannot be reached (deactivated in Slack) never stops the others.
    try {
      for (const piece of splitForSlack(text)) await api.post(slackUser, piece)
      sent++
    } catch {
      // the next admin still gets it
    }
  }
  return sent ? { to: 'admins', count: sent } : { to: 'nobody' }
}
