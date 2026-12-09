// =============================================================================
// The Overview's own reads: what the Pipeline's Overview needs beyond the
// deals and payments that src/pipeline/data/ reads for every Pipeline screen.
//
//   managesAnyProject(userId)   whether the person holds the manager seat on
//                               a project they can open. The roster, no money:
//                               a company manager who manages nothing is
//                               asked for no money at all.
//   lastActivity(projectIds)    each project's last-change time, from the
//                               database's project_last_activity (the money
//                               rule decides which projects answer).
//   nextStepsFor(projectIds)    the assistant's next steps, per project
//                               (the money rule).
//   latestBrief(workspaceId)    the latest brief. It covers every deal, so
//                               only admins read it; the caller asks only for
//                               an admin.
//   myOpenReminders()           the person's own open reminders.
//   quietDays(workspaceId)      the company's quiet-days setting.
//   setReminderDone(id, at)     a reminder done (at) or open again (null).
//   saveQuietDays(ws, days)     the quiet-days setting (a live admin).
//
// A table, column or function this server does not have yet is `absent`
// ("... is not on this server yet"), never an outage. An UPDATE the database
// refuses changes nothing and says nothing, so each write chains .select()
// and reads an empty answer as refused.
// =============================================================================

import { supabase } from '../../cloud/auth/supabaseClient'

// Not on this server yet: a missing table (42P01, PGRST205), function
// (PGRST202, 42883) or column (42703, PGRST204).
const ABSENT_CODES = new Set(['42P01', 'PGRST205', 'PGRST202', '42883', '42703', 'PGRST204'])

// project_last_activity takes at most 500 projects a call.
export const LAST_ACTIVITY_BATCH = 500

/** The methods that are asked only of a person in some project's money audience. */
export const OVERVIEW_MONEY_READS = Object.freeze(['lastActivity', 'nextStepsFor', 'latestBrief'])

export class OverviewReadError extends Error {
  constructor(message, { absent = false, code = null } = {}) {
    super(message)
    this.name = 'OverviewReadError'
    this.absent = absent
    this.code = code
  }
}

function readError(error, what, verb = 'read') {
  const code = error?.code ?? null
  if (ABSENT_CODES.has(code)) return new OverviewReadError(`${what} is not on this server yet.`, { absent: true, code })
  return new OverviewReadError(`${what} could not be ${verb}: ${error?.message || 'no answer'}.`, { code })
}

async function answer(query, what, verb = 'read') {
  const { data, error } = await query
  if (error) throw readError(error, what, verb)
  return data
}

export function createOverviewReads(getClient = () => supabase) {
  return {
    async managesAnyProject(userId) {
      if (!userId) return false
      const rows = await answer(
        getClient().from('project_members').select('project_id').eq('user_id', userId).eq('project_role', 'manager').limit(1),
        'Your projects',
      )
      return Array.isArray(rows) && rows.length > 0
    },

    async lastActivity(projectIds) {
      const ids = [...new Set((projectIds || []).filter(Boolean))]
      const batches = []
      for (let i = 0; i < ids.length; i += LAST_ACTIVITY_BATCH) batches.push(ids.slice(i, i + LAST_ACTIVITY_BATCH))
      const answers = await Promise.all(batches.map((p_projects) =>
        answer(getClient().rpc('project_last_activity', { p_projects }), 'When projects last changed')))
      return answers.flatMap((rows) => (Array.isArray(rows) ? rows : []))
    },

    async nextStepsFor(projectIds) {
      const ids = [...new Set((projectIds || []).filter(Boolean))]
      if (ids.length === 0) return []
      const rows = await answer(
        getClient().from('project_next_steps').select('project_id, items, written_at').in('project_id', ids),
        "The assistant's next steps",
      )
      return Array.isArray(rows) ? rows : []
    },

    async latestBrief(workspaceId) {
      const row = await answer(
        getClient().from('workspace_assistant_state').select('last_brief_at, last_brief').eq('workspace_id', workspaceId).maybeSingle(),
        'The latest brief',
      )
      const text = briefText(row?.last_brief)
      return row?.last_brief_at && text ? { at: row.last_brief_at, text } : null
    },

    async myOpenReminders() {
      const rows = await answer(
        getClient().from('reminders').select('id, body, due_at, done_at, project_id, client_id').is('done_at', null).order('due_at'),
        'Your reminders',
      )
      return Array.isArray(rows) ? rows : []
    },

    async quietDays(workspaceId) {
      const row = await answer(
        getClient().from('workspace_assistant_settings').select('quiet_days').eq('workspace_id', workspaceId).maybeSingle(),
        'The quiet-days setting',
      )
      return row?.quiet_days ?? null
    },

    async setReminderDone(id, at) {
      const rows = await answer(
        getClient().from('reminders').update({ done_at: at }).eq('id', id).select('id, done_at'),
        'The reminder',
        'changed',
      )
      if (!Array.isArray(rows) || rows.length === 0) throw new OverviewReadError('The reminder could not be changed: it is gone, or it is not yours.')
      return rows[0]
    },

    // The company's row is changed if it exists, else made; workspace_id is
    // never sent (the database fills it from the token). Two first saves at
    // once: the second insert is a duplicate (23505), and changes the row the
    // first one made.
    async saveQuietDays(workspaceId, days) {
      const what = 'The quiet-days setting'
      const table = () => getClient().from('workspace_assistant_settings')
      const changed = await answer(table().update({ quiet_days: days }).eq('workspace_id', workspaceId).select('quiet_days'), what, 'saved')
      if (Array.isArray(changed) && changed.length > 0) return changed[0].quiet_days
      const { data, error } = await table().insert({ quiet_days: days }).select('quiet_days')
      if (error?.code === '23505') {
        const again = await answer(table().update({ quiet_days: days }).eq('workspace_id', workspaceId).select('quiet_days'), what, 'saved')
        if (Array.isArray(again) && again.length > 0) return again[0].quiet_days
      } else if (error) {
        if (error.code === '42501') throw new OverviewReadError(`${what} could not be saved: only an admin of the company may change it.`, { code: error.code })
        throw readError(error, what, 'saved')
      } else if (Array.isArray(data) && data.length > 0) {
        return data[0].quiet_days
      }
      throw new OverviewReadError(`${what} could not be saved: only an admin of the company may change it.`)
    },
  }
}

/** A brief's text, whether the server stored it as text or as { text } / { markdown }. */
export function briefText(brief) {
  if (typeof brief === 'string') return brief.trim()
  if (brief && typeof brief === 'object') {
    const t = typeof brief.text === 'string' ? brief.text : typeof brief.markdown === 'string' ? brief.markdown : ''
    return t.trim()
  }
  return ''
}

export const overviewReads = createOverviewReads()
