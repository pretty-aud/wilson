// =============================================================================
// assistantSettingsApi — the Admin terminal's Assistant section, its reads and
// writes to the database (cloud only).
//
//   workspace_assistant_settings  one row per company. Every active member
//     reads it; only a live admin changes it, and the database may ask that
//     admin for a fresh two-factor sign-in. No row means every default: every
//     switch off.
//   app_events                    one usage row per model call, written by the
//     server, readable by admins only. The assistant's rows carry the tool tag
//     `assistant.app`, `assistant.slack` or `assistant.scheduled`.
//
// The database decides who may do what. These functions only say it in words:
// a refused change comes back as { ok: false, words }, never as a raw error.
// =============================================================================

import { supabase } from './auth/supabaseClient'
import { devFixtures } from '../dev/devFixtures'

// Dev fixtures (dev builds only): the fixtures' in-memory settings and usage answer in place of the database.
const fixtureSettings = () => (import.meta.env.DEV && devFixtures()?.assistantAdmin?.settings) || null

/** The columns this screen reads. `workspace_id` is filtered on, never sent. */
const SETTINGS_COLUMNS = [
  'assistant_on', 'assistant_on_by', 'assistant_on_at',
  'allow_money', 'allow_notes', 'allow_client_records', 'allow_files', 'allow_slack_text',
  'brief_daily', 'brief_weekly', 'brief_hour', 'brief_weekday', 'brief_timezone',
  'memory_projects', 'memory_clients', 'memory_read_channels',
  'quiet_days', 'updated_at', 'updated_by',
]

/** What the screen may send. The database stamps the rest (who turned it on, when, who saved). */
const WRITABLE = new Set([
  'assistant_on', 'allow_money', 'allow_notes', 'allow_client_records', 'allow_files', 'allow_slack_text',
  'brief_daily', 'brief_weekly', 'brief_hour', 'brief_weekday', 'brief_timezone',
  'memory_projects', 'memory_clients', 'memory_read_channels', 'quiet_days',
])

/** The database's own defaults: what a company with no row has. */
export const DEFAULT_SETTINGS = Object.freeze({
  assistant_on: false, assistant_on_by: null, assistant_on_at: null,
  allow_money: false, allow_notes: false, allow_client_records: false, allow_files: false, allow_slack_text: false,
  brief_daily: false, brief_weekly: false, brief_hour: 8, brief_weekday: 1, brief_timezone: null,
  memory_projects: 'off', memory_clients: 'off', memory_read_channels: false,
  quiet_days: 14, updated_at: null, updated_by: null,
})

export const QUIET_DAYS_MIN = 1
export const QUIET_DAYS_MAX = 90

/** A whole number of days from 1 to 90, or false. */
export function validQuietDays(n) {
  return Number.isInteger(n) && n >= QUIET_DAYS_MIN && n <= QUIET_DAYS_MAX
}

// The table, or a column of it, is not on this server yet (42703: a newer column).
const MISSING = new Set(['42P01', 'PGRST205', 'PGRST204', '42703'])
export const NOT_ON_SERVER = 'The assistant’s settings are not on this server yet.'
const REFUSED = 'Only an admin of this company can change the assistant’s settings.'
const STEP_UP = 'This change needs a fresh sign-in with your authenticator code. Sign out and back in, then try again.'
const NETWORK = 'Could not reach the server. Check your connection and try again.'

/**
 * A database refusal, in words a person can act on. A raw error ("new row
 * violates row-level security policy ...") is never shown: a sentence the
 * database wrote for people is.
 */
export function settingsRefusalWords(error) {
  if (!error) return REFUSED
  const code = error.code || ''
  const msg = String(error.message || '')
  if (MISSING.has(code)) return NOT_ON_SERVER
  if (/aal2|two[- ]factor|authenticator|\bmfa\b/i.test(msg)) return STEP_UP
  if (code === '42501') {
    const raw = /row-level security|violates|permission denied|policy|relation|column|function/i.test(msg)
    return !raw && msg.trim() ? msg.trim() : REFUSED
  }
  if (code === '23514' || code === '22023') return 'That value is not allowed. Nothing was changed.'
  if (/fetch|network/i.test(msg)) return NETWORK
  return 'The change could not be saved. Nothing was changed.'
}

/**
 * The company's settings: { ok: true, settings } (every default when there is
 * no row), or { ok: false, words, missing }.
 */
export async function loadAssistantSettings(workspaceId) {
  const fx = fixtureSettings()
  if (fx) return fx.loadAssistantSettings(workspaceId)
  try {
    const { data, error } = await supabase
      .from('workspace_assistant_settings')
      .select(SETTINGS_COLUMNS.join(', '))
      .eq('workspace_id', workspaceId)
      .maybeSingle()
    if (error) {
      return { ok: false, missing: MISSING.has(error.code), words: MISSING.has(error.code) ? NOT_ON_SERVER : 'The assistant’s settings could not be read.' }
    }
    return { ok: true, settings: { ...DEFAULT_SETTINGS, ...(data || {}) } }
  } catch {
    return { ok: false, missing: false, words: NETWORK }
  }
}

/**
 * Change some settings. An UPDATE that changes no row is either "no row yet"
 * or "refused" (row security refuses an UPDATE silently), so it is followed by
 * an INSERT of the same fields, which the database refuses out loud when it
 * must. Answers { ok: true, settings } or { ok: false, words }.
 */
export async function saveAssistantSettings(workspaceId, patch) {
  const fx = fixtureSettings()
  if (fx) return fx.saveAssistantSettings(workspaceId, patch)
  const body = {}
  for (const [k, v] of Object.entries(patch || {})) if (WRITABLE.has(k)) body[k] = v
  if (!Object.keys(body).length) return { ok: false, words: 'Nothing to save.' }
  if ('quiet_days' in body && !validQuietDays(body.quiet_days)) {
    return { ok: false, words: `Quiet days must be a whole number from ${QUIET_DAYS_MIN} to ${QUIET_DAYS_MAX}.` }
  }
  try {
    const cols = SETTINGS_COLUMNS.join(', ')
    const up = await supabase
      .from('workspace_assistant_settings')
      .update(body)
      .eq('workspace_id', workspaceId)
      .select(cols)
    if (up.error) return { ok: false, words: settingsRefusalWords(up.error) }
    if (Array.isArray(up.data) && up.data.length) return { ok: true, settings: { ...DEFAULT_SETTINGS, ...up.data[0] } }
    const ins = await supabase
      .from('workspace_assistant_settings')
      .insert(body)
      .select(cols)
    if (ins.error?.code === '23505') {
      // Another change made the row first: the UPDATE now has a row to change.
      const again = await supabase
        .from('workspace_assistant_settings')
        .update(body)
        .eq('workspace_id', workspaceId)
        .select(cols)
      if (again.error) return { ok: false, words: settingsRefusalWords(again.error) }
      if (Array.isArray(again.data) && again.data.length) return { ok: true, settings: { ...DEFAULT_SETTINGS, ...again.data[0] } }
      return { ok: false, words: REFUSED }
    }
    if (ins.error) return { ok: false, words: settingsRefusalWords(ins.error) }
    if (Array.isArray(ins.data) && ins.data.length) return { ok: true, settings: { ...DEFAULT_SETTINGS, ...ins.data[0] } }
    return { ok: false, words: REFUSED }
  } catch {
    return { ok: false, words: NETWORK }
  }
}

// ── Usage ────────────────────────────────────────────────────────────────────

export const USAGE_SURFACES = Object.freeze([
  { key: 'app', tag: 'assistant.app', label: 'App' },
  { key: 'slack', tag: 'assistant.slack', label: 'Slack' },
  { key: 'scheduled', tag: 'assistant.scheduled', label: 'Scheduled' },
])
const USAGE_PAGE = 1000
const USAGE_PAGES = 20

/** The two windows the card shows: from the 1st of this month, and the last 30 days. */
export function usageWindows(now = new Date()) {
  const month = new Date(now.getFullYear(), now.getMonth(), 1)
  const last30 = new Date(now.getTime() - 30 * 86400000)
  return { month, last30, since: month < last30 ? month : last30 }
}

/**
 * The assistant's usage rows since `since`: { ok: true, rows, capped } or
 * { ok: false, words }. Only the four values the card adds up are read: never
 * a message, never the whole context.
 */
export async function loadAssistantUsage(workspaceId, since) {
  const fx = fixtureSettings()
  if (fx) return fx.loadAssistantUsage(workspaceId, since)
  const rows = []
  try {
    for (let page = 0; page < USAGE_PAGES; page++) {
      const { data, error } = await supabase
        .from('app_events')
        .select('actor_user_id, created_at, tool:context->>tool, input_tokens:context->>input_tokens, output_tokens:context->>output_tokens')
        .eq('workspace_id', workspaceId)
        .like('context->>tool', 'assistant.%')
        .gte('created_at', since.toISOString())
        .order('created_at', { ascending: false })
        .range(page * USAGE_PAGE, page * USAGE_PAGE + USAGE_PAGE - 1)
      if (error) return { ok: false, words: 'The assistant’s usage could not be read.' }
      const got = Array.isArray(data) ? data : []
      rows.push(...got)
      if (got.length < USAGE_PAGE) return { ok: true, rows, capped: false }
    }
    return { ok: true, rows, capped: true }
  } catch {
    return { ok: false, words: NETWORK }
  }
}

const num = (v) => {
  const n = Number(v)
  return Number.isFinite(n) && n > 0 ? n : 0
}

/**
 * Adds the rows up for one window: totals, by surface (always all three), and
 * by person (most requests first).
 */
export function summarizeUsage(rows, from) {
  const t = from.getTime()
  const blank = () => ({ requests: 0, tokensIn: 0, tokensOut: 0 })
  const total = blank()
  const bySurface = Object.fromEntries(USAGE_SURFACES.map((s) => [s.key, blank()]))
  const byPerson = new Map()
  for (const r of rows || []) {
    if (!(Date.parse(r.created_at) >= t)) continue
    const surface = USAGE_SURFACES.find((s) => s.tag === r.tool)
    if (!surface) continue
    const add = (b) => { b.requests += 1; b.tokensIn += num(r.input_tokens); b.tokensOut += num(r.output_tokens) }
    add(total)
    add(bySurface[surface.key])
    const who = r.actor_user_id || ''
    if (!byPerson.has(who)) byPerson.set(who, blank())
    add(byPerson.get(who))
  }
  const people = [...byPerson.entries()]
    .map(([userId, b]) => ({ userId, ...b }))
    .sort((a, b) => b.requests - a.requests)
  return { total, bySurface, people }
}
