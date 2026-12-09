// =============================================================================
// overviewFixtures.js — the Pipeline Overview's own reads in the dev fixtures
// (the assistant's track, build 4): what src/pipeline/overview/overviewReads.js
// answers while the fixtures are on. Every function of that module is here,
// with the same arguments (overviewFixtures.test.js holds the two lists
// equal), and each applies the rule the database applies:
//
//   lastActivity, nextStepsFor  only the projects whose money the person may
//                               see (an admin: every one; anyone else: the
//                               projects they hold the manager seat on);
//   latestBrief                 an admin only (the company's assistant row);
//   myOpenReminders             the person's own open reminders, by due time;
//   setReminderDone             the person's own reminder only; anyone else's
//                               is refused, as row security refuses it;
//   quietDays, saveQuietDays    through the Admin terminal's settings
//                               stand-in (build 7's, assistantAdmin.settings),
//                               so the two screens share one number with one
//                               writer; a value kept here only while that
//                               stand-in is not installed.
//
// The rows are the pipeline dataset's own (reminders change in place), so an
// edit lasts until the page reloads. Nothing here reaches the network:
// devFixtures.test.js holds every file under src/dev to that.
// =============================================================================

import { devFixtures } from '../devFixtures'

const QUIET_MIN = 1
const QUIET_MAX = 90
const REFUSED_REMINDER = 'The reminder could not be changed: it is gone, or it is not yours.'

const copy = (v) => (v == null ? v : JSON.parse(JSON.stringify(v)))

function refused(message) {
  const err = new Error(message)
  err.code = 'refused'
  return err
}

/** The Admin terminal's settings stand-in (build 7's), when the fixtures carry one. */
const adminSettings = () => devFixtures()?.assistantAdmin?.settings ?? null
/** The pipeline dataset and its gates (build 3's pipelineFixtures.js), read at each call. */
const pipeline = () => devFixtures()?.pipeline ?? null

/**
 * The latest brief, as the timer writes it each morning; an admin reads it.
 * Written three hours before the page loaded, as the pipeline dataset dates
 * its rows from the page's load, so what it says stays true on any day.
 */
export function fixtureBrief(nowMs = Date.now()) {
  return {
    at: new Date(nowMs - 3 * 3600_000).toISOString(),
    text: [
      '# Pipeline this morning',
      'Three bids are open, with Acme and Billboard.',
      '',
      '- Billboard rebrand has had no change for 27 days.',
      '- Salt Hours’ delivery payment is past its due date and not invoiced yet.',
    ].join('\n'),
  }
}

/**
 * @param {object} o
 * @param {string} o.me                         the fixture person's user id
 * @param {boolean} o.isAdmin                   the person's company role is admin
 * @param {() => object[]} [o.projects]         the shared store's project rows (each carries last_change_at)
 * @param {(projectId: string) => boolean} [o.mayMoney]  the money gate (default: the dataset's)
 * @param {(projectId: string) => boolean} [o.mayOpen]   the project gate: a reminder about a project the person cannot open is hidden
 * @param {() => object[]} [o.reminders]        { id, user_id, body, due_at, done_at, project_id, client_id } (default: the dataset's)
 * @param {() => object[]} [o.nextSteps]        { project_id, items, written_at } (default: the dataset's)
 * @param {() => object[]} [o.lastChanges]      { project_id, last_change_at } (default: from the project rows)
 * @param {{ at: string, text: string } | null} [o.brief]   the latest brief
 * @param {() => object | null} [o.settings]    the settings stand-in (default: the installed one)
 * @param {(table: string, op: string, row: object) => void} [o.emit]  the dataset's live signal
 * @param {number} [o.quietDays]                the value kept here while no settings stand-in is installed
 */
export function createOverviewFixtures({
  me, isAdmin, projects = () => [],
  mayMoney = (id) => !!pipeline()?.mayAccessProjectMoney?.(id),
  mayOpen = (id) => (pipeline()?.projects?.() ?? []).some((p) => (p?.id ?? p) === id),
  reminders = () => pipeline()?.world?.reminders ?? [],
  nextSteps = () => pipeline()?.world?.nextSteps ?? [],
  lastChanges = () => projects().filter((p) => p?.last_change_at).map((p) => ({ project_id: p.id, last_change_at: p.last_change_at })),
  brief = fixtureBrief(), settings = adminSettings,
  emit = (table, op, row) => pipeline()?.emit?.(table, op, row),
  quietDays = 14,
}) {
  let quiet = quietDays
  const moneyIds = (projectIds) => new Set([...new Set((projectIds || []).filter(Boolean))].filter((id) => mayMoney(id)))
  const mine = (r) => r.user_id === me && (!r.project_id || mayOpen(r.project_id))

  return {
    async lastActivity(projectIds) {
      const ids = moneyIds(projectIds)
      return copy(lastChanges().filter((r) => ids.has(r.project_id)).map((r) => ({ project_id: r.project_id, last_change_at: r.last_change_at })))
    },

    async nextStepsFor(projectIds) {
      const ids = moneyIds(projectIds)
      return copy(nextSteps().filter((r) => ids.has(r.project_id)).map((r) => ({ project_id: r.project_id, items: r.items, written_at: r.written_at })))
    },

    async latestBrief(workspaceId) {
      void workspaceId
      return isAdmin && brief?.at && brief?.text ? copy(brief) : null
    },

    async myOpenReminders() {
      return copy(reminders()
        .filter((r) => mine(r) && r.done_at == null)
        .sort((a, b) => String(a.due_at).localeCompare(String(b.due_at)))
        .map((r) => ({ id: r.id, body: r.body, due_at: r.due_at, done_at: r.done_at, project_id: r.project_id ?? null, client_id: r.client_id ?? null })))
    },

    async quietDays(workspaceId) {
      const s = settings()
      if (!s) return quiet
      const answered = await s.loadAssistantSettings(workspaceId)
      if (!answered?.ok) {
        const err = new Error(answered?.words || 'The quiet-days setting could not be read.')
        err.absent = !!answered?.missing
        throw err
      }
      return answered.settings?.quiet_days ?? null
    },

    async setReminderDone(id, at) {
      const row = reminders().find((r) => r.id === id)
      if (!row || !mine(row)) throw refused(REFUSED_REMINDER)
      row.done_at = at
      // The dataset's live signal: ids only, as the database's topic carries.
      emit('reminders', 'UPDATE', { id: row.id })
      return { id: row.id, done_at: row.done_at }
    },

    async saveQuietDays(workspaceId, days) {
      const s = settings()
      if (s) {
        const answered = await s.saveAssistantSettings(workspaceId, { quiet_days: days })
        if (!answered?.ok) throw new Error(answered?.words || 'The quiet-days setting could not be saved.')
        return answered.settings?.quiet_days ?? days
      }
      if (!isAdmin) throw refused('Only an admin of this company can change the assistant’s settings.')
      if (!Number.isInteger(days) || days < QUIET_MIN || days > QUIET_MAX) throw refused('Enter a whole number of days from 1 to 90.')
      quiet = days
      return quiet
    },
  }
}
