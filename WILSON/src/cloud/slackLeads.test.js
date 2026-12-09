// =============================================================================
// slackLeads.test.js: the leads channel's rule and the brief's way to Slack
// (supabase/functions/_shared/slackLeads.ts).
//
// Open only while every person in the channel (WILSON aside) is a linked,
// live admin of the company. Not open: the brief never reaches the channel in
// any form, and each linked admin, and nobody else, gets it by direct message
// with the first line naming the channel. A person not linked, another bot, a
// channel too large or unreadable: not open.
// =============================================================================

import { describe, it, expect } from 'vitest'
import { makeSlackApi } from '../../supabase/functions/_shared/slackApi.ts'
import { checkLeads, deliverLeadsBrief, LEADS_MEMBERS_MAX } from '../../supabase/functions/_shared/slackLeads.ts'
import { WS, TEAM, BOT, TOKEN, PEOPLE, LEADS, fakeSlack, acmeWorld, serviceAdmin } from './slackTestKit.js'

const BRIEF = 'Daily brief. Zenith (client Acme): bid budget $80,000, next step: send the bid.'
const conn = { workspaceId: WS, teamId: TEAM, botUserId: BOT, leadsChannelId: LEADS }
const link = (k) => ({ slack_user_id: PEOPLE[k].slack, user_id: PEOPLE[k].user })
const row = (k, app_role = 'admin', over = {}) => ({ user_id: PEOPLE[k].user, app_role, display_name: PEOPLE[k].name, ...over })

function setUp({ inChannel, identities, members, errors = {} }) {
  const { state } = acmeWorld({ identities, members, channelRows: [{ slack_channel_id: LEADS, name: 'leads', is_private: true }] })
  const slack = fakeSlack({ members: { [LEADS]: [BOT, ...inChannel] }, errors, channels: { [LEADS]: { id: LEADS, name: 'leads', is_private: true } } })
  return { state, slack, api: makeSlackApi(TOKEN, slack.http), admin: serviceAdmin() }
}

describe('the brief in the leads channel', () => {
  it('one member is a company manager: no brief text reaches the channel; each linked admin gets it directly; nobody else does', async () => {
    const { slack, api, admin } = setUp({
      inChannel: ['U0SAM', 'U0LEE', 'U0KIM'],
      identities: [link('sam'), link('lee'), link('kim')],
      members: [row('sam'), row('lee'), row('kim', 'manager')],
    })
    const out = await deliverLeadsBrief(api, admin, conn, BRIEF)
    expect(out).toEqual({ to: 'admins', count: 2 })
    const posts = slack.posts()
    expect(posts.filter((p) => p.channel === LEADS)).toEqual([])
    for (const p of posts) expect(p.text).not.toBe(BRIEF)
    expect(posts.map((p) => p.channel).sort()).toEqual(['U0LEE', 'U0SAM'])
    for (const p of posts) {
      expect(p.text.split('\n')[0]).toBe('Sent to you directly because not everyone in #leads is an admin.')
      expect(p.text.endsWith(BRIEF)).toBe(true)
    }
  })
  it('every person a linked admin: the brief is posted in the channel, and only there', async () => {
    const { slack, api, admin } = setUp({ inChannel: ['U0SAM', 'U0LEE'], identities: [link('sam'), link('lee')], members: [row('sam'), row('lee')] })
    expect(await deliverLeadsBrief(api, admin, conn, BRIEF)).toEqual({ to: 'channel' })
    expect(slack.posts()).toEqual([{ channel: LEADS, text: BRIEF, thread: undefined }])
  })
  it('a deactivated admin, and an admin whose link is only proposed, are not admins here', async () => {
    for (const [identities, members] of [
      [[link('sam'), link('lee')], [row('sam'), row('lee', 'admin', { is_active: false })]],
      [[link('sam'), { ...link('lee'), confirmed_at: null }], [row('sam'), row('lee')]],
    ]) {
      const { api, admin } = setUp({ inChannel: ['U0SAM', 'U0LEE'], identities, members })
      expect((await checkLeads(api, admin, conn, LEADS)).open).toBe(false)
    }
  })
})

describe('who counts', () => {
  it('a person who is not linked counts as not an admin', async () => {
    const { api, admin } = setUp({ inChannel: ['U0SAM', 'U0DANA'], identities: [link('sam')], members: [row('sam')] })
    expect(await checkLeads(api, admin, conn, LEADS)).toEqual({ open: false, people: 2, notAdmins: 1 })
  })
  it('WILSON itself is not counted; another bot is a person who is not an admin', async () => {
    const a = setUp({ inChannel: ['U0SAM'], identities: [link('sam')], members: [row('sam')] })
    expect(await checkLeads(a.api, a.admin, conn, LEADS)).toEqual({ open: true, people: 1, notAdmins: 0 })
    const b = setUp({ inChannel: ['U0SAM', 'U0OTHERBOT'], identities: [link('sam')], members: [row('sam')] })
    expect((await checkLeads(b.api, b.admin, conn, LEADS)).open).toBe(false)
  })
  it('nobody in the channel, a channel too large to vouch for, or one Slack will not show: not open', async () => {
    const empty = setUp({ inChannel: [], identities: [], members: [] })
    expect((await checkLeads(empty.api, empty.admin, conn, LEADS)).open).toBe(false)
    const many = Array.from({ length: LEADS_MEMBERS_MAX + 1 }, (_, i) => `U0P${i}`)
    const big = setUp({ inChannel: many, identities: [], members: [] })
    expect((await checkLeads(big.api, big.admin, conn, LEADS)).open).toBe(false)
    const hidden = setUp({ inChannel: ['U0SAM'], identities: [link('sam')], members: [row('sam')], errors: { 'conversations.members': 'not_in_channel' } })
    expect(await deliverLeadsBrief(hidden.api, hidden.admin, conn, BRIEF)).toEqual({ to: 'admins', count: 1 })
    expect(hidden.slack.posts().map((p) => p.channel)).toEqual(['U0SAM'])
  })
  it('no leads channel chosen: the brief goes nowhere', async () => {
    const { slack, api, admin } = setUp({ inChannel: [], identities: [], members: [] })
    expect(await deliverLeadsBrief(api, admin, { ...conn, leadsChannelId: null }, BRIEF)).toEqual({ to: 'nobody' })
    expect(slack.calls).toEqual([])
  })
})

describe('review round 1: the guards added', () => {
  it('a public channel, or a private one shared with another organisation, is never open, whoever is in it', async () => {
    for (const info of [{ is_private: false }, { is_private: true, is_ext_shared: true }, { is_private: true, is_shared: true }]) {
      acmeWorld({ identities: [link('sam')], members: [row('sam')] })
      const slack = fakeSlack({ members: { [LEADS]: [BOT, 'U0SAM'] }, channels: { [LEADS]: { id: LEADS, name: 'leads', ...info } } })
      expect((await checkLeads(makeSlackApi(TOKEN, slack.http), serviceAdmin(), conn, LEADS)).open).toBe(false)
    }
  })
  it('one admin who cannot be reached never stops the brief reaching the others', async () => {
    const { slack, admin } = setUp({ inChannel: ['U0SAM', 'U0KIM'], identities: [link('sam'), link('lee'), link('kim')], members: [row('sam'), row('lee'), row('kim', 'manager')] })
    const base = slack.http
    const http = async (req) => {
      const args = Object.fromEntries(new URLSearchParams(req.body))
      if (req.url.endsWith('chat.postMessage') && args.channel === 'U0SAM') return { status: 200, json: async () => ({ ok: false, error: 'user_not_found' }) }
      return base(req)
    }
    const out = await deliverLeadsBrief(makeSlackApi(TOKEN, http), admin, conn, BRIEF)
    expect(out).toEqual({ to: 'admins', count: 1 })
    expect(slack.posts().map((p) => p.channel)).toEqual(['U0LEE'])
  })
})
