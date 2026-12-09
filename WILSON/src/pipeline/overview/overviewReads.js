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
//   quietDays(workspaceId)      the company's quiet-days setting, through the
//                               Admin terminal's settings module.
//   setReminderDone(id, at)     a reminder done (at) or open again (null).
//   saveQuietDays(ws, days)     the quiet-days setting (a live admin), through
//                               the same module, its one writer.
//
// A table, column or function this server does not have yet is `absent`
// ("... is not on this server yet"), never an outage. An UPDATE the database
// refuses changes nothing and says nothing, so the reminder's write chains
// .select() and reads an empty answer as refused.
// =============================================================================

import { supabase } from '../../cloud/auth/supabaseClient'
import { loadAssistantSettings, saveAssistantSettings } from '../../cloud/assistantSettingsApi'

// Not on this server yet: a missing table (42P01, PGRST205), function
// (PGRST202, 42883) or column (42703, PGRST204).
const ABSENT_CODES = new Set(['42P01', 'PGRST205', 'PGRST202', '42883', '42703', 'PGRST204'])

// project_last_activity takes at most 500 projects a call.
export const LAST_ACTIVITY_BATCH = 500
// A list of ids rides in the address of a read: 200 keep it well under what a gateway takes.
export const IDS_PER_READ = 200

/** The distinct ids, in batches of at most `size`. */
function batchesOf(ids, size) {
  const unique = [...new Set((ids || []).filter(Boolean))]
  const out = []
  for (let i = 0; i < unique.length; i += size) out.push(unique.slice(i, i + size))
  return out
}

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

// The database's own message is not for people: the words name what failed.
function readError(error, what, verb = 'read') {
  const code = error?.code ?? null
  if (ABSENT_CODES.has(code)) return new OverviewReadError(`${what} is not on this server yet.`, { absent: true, code })
  return new OverviewReadError(`${what} could not be ${verb}.`, { code })
}

async function answer(query, what, verb = 'read') {
  const { data, error } = await query
  if (error) throw readError(error, what, verb)
  return data
}

export function createOverviewReads(getClient = () => supabase, settings = { loadAssistantSettings, saveAssistantSettings }) {
  return {
    // A personal space is never a project of the Pipeline, though its owner
    // holds its manager seat (can_open_pipeline leaves it out the same way).
    async managesAnyProject(userId) {
      if (!userId) return false
      const rows = await answer(
        getClient().from('project_members').select('project_id, projects!inner(id)')
          .eq('user_id', userId).eq('project_role', 'manager').is('projects.personal_owner_id', null).limit(1),
        'Your projects',
      )
      return Array.isArray(rows) && rows.length > 0
    },

    async lastActivity(projectIds) {
      const answers = await Promise.all(batchesOf(projectIds, LAST_ACTIVITY_BATCH).map((p_projects) =>
        answer(getClient().rpc('project_last_activity', { p_projects }), 'When projects last changed')))
      return answers.flatMap((rows) => (Array.isArray(rows) ? rows : []))
    },

    async nextStepsFor(projectIds) {
      const batches = batchesOf(projectIds, IDS_PER_READ)
      const answers = await Promise.all(batches.map((ids) =>
        answer(getClient().from('project_next_steps').select('project_id, items, written_at').in('project_id', ids), "The assistant's next steps")))
      return answers.flatMap((rows) => (Array.isArray(rows) ? rows : []))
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

    // The setting is read and saved through the Admin terminal's own module, so
    // the company's settings row has one writer.
    async quietDays(workspaceId) {
      const answered = await settings.loadAssistantSettings(workspaceId)
      if (!answered?.ok) throw new OverviewReadError(answered?.words || 'The quiet-days setting could not be read.', { absent: !!answered?.missing })
      return answered.settings?.quiet_days ?? null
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

    async saveQuietDays(workspaceId, days) {
      const answered = await settings.saveAssistantSettings(workspaceId, { quiet_days: days })
      if (!answered?.ok) throw new OverviewReadError(answered?.words || 'The quiet-days setting could not be saved.')
      return answered.settings?.quiet_days ?? days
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
