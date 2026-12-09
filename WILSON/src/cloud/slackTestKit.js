// =============================================================================
// slackTestKit.js: stand-ins for the Slack side's tests. A Slack that records
// every call and answers from a script (and fails the test if anything asks
// another host), a database world whose tables filter like the real ones, a
// signer that is NOT the code under test (node:crypto), and an assistant whose
// turn the test scripts. Nothing here is a secret: every token, key and secret
// is a made-up word, and every name is made up (Acme, Zenith; Sam, Lee, Kim, Dana).
// =============================================================================

import { createHmac } from 'node:crypto'
import { newWorld, createClient, SUPABASE_URL, SERVICE_KEY } from './edgeHarness.js'

export const NOW = 1765270000
export const WS = '11111111-1111-4111-8111-111111111111'
export const TEAM = 'T0ACME'
export const BOT = 'U0WILSON'
export const SIGNING = 'made-up-signing-secret-acme-0123456789'
export const TOKEN = 'xoxb-made-up-acme-token-0000'
/** 32 bytes, base64: a made-up master key for sealing in tests only. */
export const MASTER = Buffer.alloc(32, 7).toString('base64')
export const PEOPLE = {
  sam: { slack: 'U0SAM', user: 'a7000000-0000-4000-8000-000000000001', name: 'Sam' },
  lee: { slack: 'U0LEE', user: 'a7000000-0000-4000-8000-000000000002', name: 'Lee' },
  kim: { slack: 'U0KIM', user: 'a7000000-0000-4000-8000-000000000003', name: 'Kim' },
  dana: { slack: 'U0DANA', user: 'a7000000-0000-4000-8000-000000000004', name: 'Dana' },
}
export const ZENITH = 'b7000000-0000-4000-8000-000000000001'
export const LEADS = 'C0LEADS'

export const sign = (secret, ts, body) => 'v0=' + createHmac('sha256', secret).update(`v0:${ts}:${body}`).digest('hex')

/** A request as Slack would send it, signed (or not) as asked. */
export function slackRequest(payload, { secret = SIGNING, ts = NOW, raw, headers = {}, method = 'POST' } = {}) {
  const body = raw ?? JSON.stringify(payload)
  const h = {
    'content-type': 'application/json',
    'x-slack-request-timestamp': String(ts),
    'x-slack-signature': sign(secret, ts, body),
    'cf-connecting-ip': '203.0.113.7',
    ...headers,
  }
  return new Request('https://edge.test/functions/v1/slack-events', method === 'GET' ? { method, headers: h } : { method, headers: h, body })
}

export const mention = (over = {}, eventOver = {}) => ({
  type: 'event_callback', team_id: TEAM, event_id: over.eventId ?? 'Ev0ACME0001',
  event: { type: 'app_mention', user: 'U0SAM', channel: 'C0ZENITH', ts: '1765270000.000100', text: `<@${BOT}> how is Zenith?`, ...eventOver },
})
export const direct = (eventOver = {}, eventId = 'Ev0ACME0002') => ({
  type: 'event_callback', team_id: TEAM, event_id: eventId,
  event: { type: 'message', channel_type: 'im', user: 'U0SAM', channel: 'D0SAM', ts: '1765270000.000200', text: 'how is Zenith?', ...eventOver },
})

function applyFilters(rows, filters) {
  return rows.filter((r) => filters.every(({ f, column, value }) => {
    const v = r[column]
    switch (f) {
      case 'eq': return v === value
      case 'neq': return v !== value
      case 'in': return value.includes(v)
      case 'is': return value === null ? v == null : v === value
      case 'not.is': return value === null ? v != null : v !== value
      case 'lt': return v < value
      default: return true
    }
  }))
}

/** A table over an array of rows: select, insert, update, upsert and delete, filtered like PostgREST. */
export function tableOf(rows, { key = null } = {}) {
  return (q) => {
    if (q.op === 'select') {
      const hit = applyFilters(rows, q.filters)
      return { data: q.terminal ? (hit[0] ?? null) : hit, error: null }
    }
    const values = Array.isArray(q.values) ? q.values : [q.values]
    if (q.op === 'insert') {
      if (key) {
        for (const v of values) {
          if (rows.some((r) => key.every((k) => r[k] === v[k]))) return { data: null, error: { code: '23505', message: 'duplicate key' } }
        }
      }
      rows.push(...values.map((v) => ({ ...v })))
      return { data: null, error: null }
    }
    if (q.op === 'update') {
      for (const r of applyFilters(rows, q.filters)) Object.assign(r, q.values)
      return { data: null, error: null }
    }
    if (q.op === 'upsert') {
      const on = (q.options?.onConflict ?? '').split(',').filter(Boolean)
      for (const v of values) {
        const at = on.length ? rows.find((r) => on.every((k) => r[k] === v[k])) : null
        if (at) Object.assign(at, v)
        else rows.push({ ...v })
      }
      return { data: null, error: null }
    }
    if (q.op === 'delete') {
      const gone = applyFilters(rows, q.filters)
      for (const g of gone) rows.splice(rows.indexOf(g), 1)
      return { data: q.returning ? gone : null, error: null }
    }
    return { data: null, error: null }
  }
}

/** A Slack that answers from a script and records every call; any other host fails the test. */
export function fakeSlack({ users = {}, members = {}, channels = {}, messages = {}, errors = {} } = {}) {
  const calls = []
  const http = async (req) => {
    if (!req.url.startsWith('https://slack.com/api/')) throw new Error(`a test reached ${req.url}`)
    const method = req.url.slice('https://slack.com/api/'.length)
    const args = Object.fromEntries(new URLSearchParams(req.body))
    calls.push({ method, args, auth: req.headers.authorization })
    let out = { ok: true }
    if (errors[method]) out = { ok: false, error: errors[method] }
    else if (method === 'users.info') out = users[args.user] ? { ok: true, user: users[args.user] } : { ok: false, error: 'user_not_found' }
    else if (method === 'conversations.members') out = { ok: true, members: members[args.channel] ?? [] }
    else if (method === 'conversations.info') out = { ok: true, channel: channels[args.channel] ?? { id: args.channel, name: 'zenith', is_channel: true } }
    else if (method === 'conversations.replies' || method === 'conversations.history') out = { ok: true, messages: messages[args.channel] ?? [] }
    else if (method === 'auth.test') out = { ok: true, team_id: TEAM, team: 'Acme Studio', user_id: BOT }
    return { status: 200, json: async () => out }
  }
  return {
    http,
    calls,
    /** Every chat.postMessage: where, what, in which thread. */
    posts: () => calls.filter((c) => c.method === 'chat.postMessage').map((c) => ({ channel: c.args.channel, text: c.args.markdown_text, thread: c.args.thread_ts })),
    /** Every note only one person sees. */
    notes: () => calls.filter((c) => c.method === 'chat.postEphemeral').map((c) => ({ channel: c.args.channel, user: c.args.user, text: c.args.text })),
  }
}

/** A Slack person record: a full member of Acme's Slack unless told otherwise. */
export const slackUser = (who, over = {}) => ({
  id: who.slack, team_id: TEAM, name: who.name.toLowerCase(), tz: 'Europe/London',
  is_email_confirmed: true, profile: { display_name: who.name, email: `${who.name.toLowerCase()}@acme.test` }, ...over,
})

/**
 * The database world for Acme. `identities` are slack_identities rows;
 * `members` workspace_members rows; `limited` the limiter buckets that refuse;
 * `claims` what assistant_claims_for answers per user id (null: no claims).
 */
export function acmeWorld({
  conn = {}, secrets = {}, identities = [], members = [], links = [], channelRows = [],
  limited = new Set(), claims = null, matches = [], claimsError = false,
} = {}) {
  const w = newWorld()
  const state = {
    conn: [{
      workspace_id: WS, team_id: TEAM, team_name: 'Acme Studio', bot_user_id: BOT, enabled: true,
      leads_channel_id: null, leads_open: null, leads_not_admins: null, leads_checked_at: null,
      last_delivery_at: null, last_refused_at: null, last_error_code: null, last_error_at: null, last_ok_at: null, synced_at: null,
      ...conn,
    }],
    secrets: [],
    identities: identities.map((r) => ({ workspace_id: WS, team_id: TEAM, via: 'admin', confirmed_at: '2026-12-01T00:00:00Z', declined_at: null, ...r })),
    members: members.map((r) => ({ workspace_id: WS, is_active: true, ...r })),
    links: links.map((r) => ({ workspace_id: WS, ...r })),
    channels: channelRows.map((r) => ({ workspace_id: WS, ...r })),
    seen: new Set(),
    stamps: [],
    rpcs: [],
  }
  w.table('workspace_slack', tableOf(state.conn))
  w.table('workspace_slack_secrets', tableOf(state.secrets))
  w.table('slack_identities', tableOf(state.identities, { key: ['workspace_id', 'team_id', 'slack_user_id'] }))
  w.table('workspace_members', tableOf(state.members))
  w.table('slack_channel_links', tableOf(state.links))
  w.table('slack_channels', tableOf(state.channels))
  w.rpc('fn_rate_limit_hit', (a) => ({ data: limited.has(a.p_bucket) }))
  w.rpc('slack_note_delivery', (a) => { state.stamps.push(a.p_ok); return { data: null } })
  w.rpc('slack_event_claim', (a) => {
    const k = `${a.p_workspace}:${a.p_event_id}`
    if (state.seen.has(k)) return { data: false }
    state.seen.add(k)
    return { data: true }
  })
  w.rpc('slack_match_members', (a) => { state.rpcs.push({ name: 'slack_match_members', args: a }); return { data: matches } })
  w.rpc('assistant_claims_for', (a) => {
    state.rpcs.push({ name: 'assistant_claims_for', args: a })
    if (claimsError) return { data: null, error: { message: 'down' } }
    const c = claims?.[a.p_user] ?? null
    return { data: c }
  })
  state.secrets.push({ workspace_id: WS, ...secrets })
  return { w, state }
}

/** The service client over the current world, as the functions make it. */
export const serviceAdmin = () => createClient(SUPABASE_URL, SERVICE_KEY)

/**
 * An assistant whose turn the test scripts. `script(who, input, deps, call)` answers
 * the done text; `call(name, input)` runs one of the extra tools as the executor would.
 */
export function fakeAssistant(script = () => 'Zenith is in Bidding.', { db = fakeDb() } = {}) {
  const turns = []
  return {
    turns,
    db,
    assistant: {
      runTurn: async (who, input, deps) => {
        turns.push({ who, input, tools: (deps.extraTools ?? []).map((t) => t.name) })
        const call = async (name, toolInput = {}) => {
          const tool = (deps.extraTools ?? []).find((t) => t.name === name)
          if (!tool) throw new Error(`the tool ${name} was not offered`)
          return await tool.run(who, toolInput, deps.db)
        }
        const text = await script(who, input, deps, call)
        return {
          done: { turn: `turn-${turns.length}`, text, changes: [], undo: null, refusals: [], warnings: [], actions: [], pending: null, reload: [], more: false, error: null },
          stats: { tools: [], classes: [], items: [], steps: 0 },
        }
      },
      db: () => db,
      model: null,
      switches: async () => ({}),
    },
  }
}

/** A person's database door that records and answers from a script. */
export function fakeDb({ verdicts = {}, isAdmin = false, titles = {}, insertError = null } = {}) {
  const calls = []
  return {
    calls,
    select: async (table, q) => {
      calls.push({ op: 'select', table, q })
      if (table === 'projects') {
        const id = q.where?.find((w) => w[0] === 'id')?.[2]
        return titles[id] ? [{ title: titles[id] }] : []
      }
      return []
    },
    insert: async (table, row) => {
      calls.push({ op: 'insert', table, row })
      if (insertError) throw insertError
      return { id: 'link-1' }
    },
    update: async () => null,
    remove: async () => false,
    rpc: async (fn, args) => {
      calls.push({ op: 'rpc', fn, args })
      if (fn === 'project_access_verdict') return verdicts[args.p_project] ? [verdicts[args.p_project]] : []
      if (fn === 'is_live_workspace_admin') return isAdmin
      return null
    },
  }
}

export { newWorld }
