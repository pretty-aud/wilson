// =============================================================================
// overviewFixtures.js — the Pipeline Overview's own reads in the dev fixtures
// (the assistant's track, build 4): what src/pipeline/overview/overviewReads.js
// answers while the fixtures are on. Every function of that module is here,
// with the same arguments (overviewFixtures.test.js holds the two lists
// equal), and each applies the rule the database applies:
//
//   lastActivity, nextStepsFor  only the projects whose money the person may
//                               see (the pipeline dataset's own gate: an
//                               admin, or that project's manager seat). The
//                               last change: project_last_activity counts a
//                               person's or the assistant's edits, else the
//                               row's own update time; the fixtures keep no
//                               history of edits, so the later of the
//                               project's last edit and its row's update
//                               time stands in for it;
//   latestBrief                 an admin only (the company's assistant row);
//   myOpenReminders             the reminders row security lets the person
//                               read (0146): their own, in this company, about
//                               a project they can open or a client they can
//                               see; by due time;
//   setReminderDone             only such a reminder; any other is refused,
//                               unchanged, as row security refuses it;
//   quietDays, saveQuietDays    through the Admin terminal's settings
//                               stand-in (build 7's, assistantAdmin.settings),
//                               so the two screens share one number with one
//                               writer. Without it there is no settings row:
//                               "not on this server yet", as the settings
//                               module answers, never a number of our own.
//
// The rows are the pipeline dataset's own (reminders change in place), so an
// edit lasts until the page reloads. The database broadcasts no reminder
// change on the pipeline's topic, so neither does this. Nothing here reaches
// the network: devFixtures.test.js holds every file under src/dev to that.
// =============================================================================

import { devFixtures } from '../devFixtures'

const REFUSED_REMINDER = 'The reminder could not be changed: it is gone, or it is not yours.'
// The settings module's own words when the company's settings row is not there.
const SETTINGS_NOT_HERE = 'The assistant’s settings are not on this server yet.'

const copy = (v) => (v == null ? v : JSON.parse(JSON.stringify(v)))

function refused(message) {
  const err = new Error(message)
  err.code = 'refused'
  return err
}

function notHere() {
  const err = new Error(SETTINGS_NOT_HERE)
  err.absent = true
  return err
}

/** The later of two times, or the one there is. */
function later(a, b) {
  if (!a) return b || null
  if (!b) return a
  return Date.parse(a) >= Date.parse(b) ? a : b
}

/** The Admin terminal's settings stand-in (build 7's), when the fixtures carry one. */
const adminSettings = () => devFixtures()?.assistantAdmin?.settings ?? null
/** The pipeline dataset and its gates (build 3's pipelineFixtures.js), read at each call. */
const pipeline = () => devFixtures()?.pipeline ?? null

/**
 * The latest brief, as the timer writes it each morning; an admin reads it.
 * Dated three hours before the page loaded (the pipeline dataset dates its
 * rows from the load), and saying no day count and no time of day, so it
 * holds whenever the page is opened. overviewOnFixtures.test.jsx holds what
 * it says to the figures on screen.
 */
export function fixtureBrief(nowMs = Date.now()) {
  return {
    at: new Date(nowMs - 3 * 3600_000).toISOString(),
    text: [
      '# Pipeline',
      'Three bids are open, with Acme and Billboard.',
      '',
      '- Billboard rebrand has gone quiet.',
      '- Salt Hours’ delivery payment is past its due date and not invoiced yet.',
    ].join('\n'),
  }
}

/**
 * @param {object} o
 * @param {string} o.me                         the fixture person's user id
 * @param {boolean} o.isAdmin                   the person's company role is admin
 * @param {string} [o.companyId]                the company the fixtures sign in to (default: the fixture person's)
 * @param {() => object[]} [o.projects]         the shared store's project rows
 * @param {(projectId: string) => boolean} [o.mayMoney]  the money gate (default: the dataset's)
 * @param {(projectId: string) => boolean} [o.mayOpen]   the project gate (default: the dataset's projects)
 * @param {() => Promise<Set<string>>} [o.clientIds]     the clients the person can see (default: the dataset's own read)
 * @param {() => object[]} [o.reminders]        { id, workspace_id, user_id, body, due_at, done_at, project_id, client_id } (default: the dataset's)
 * @param {() => object[]} [o.nextSteps]        { project_id, items, written_at } (default: the dataset's)
 * @param {() => object[]} [o.lastChanges]      { project_id, last_change_at } (default: from the project rows)
 * @param {{ at: string, text: string } | null} [o.brief]   the latest brief
 * @param {() => object | null} [o.settings]    the settings stand-in (default: the installed one)
 */
export function createOverviewFixtures({
  me, isAdmin, companyId, projects = () => [],
  mayMoney = (id) => !!pipeline()?.mayAccessProjectMoney?.(id),
  mayOpen = (id) => (pipeline()?.projects?.() ?? []).some((p) => (p?.id ?? p) === id),
  clientIds = async () => new Set(((await pipeline()?.api?.listClients?.()) ?? []).map((c) => c?.id).filter(Boolean)),
  reminders = () => pipeline()?.world?.reminders ?? [],
  nextSteps = () => pipeline()?.world?.nextSteps ?? [],
  lastChanges = () => projects()
    .map((p) => ({ project_id: p?.id, last_change_at: later(p?.last_change_at, p?.updated_at) }))
    .filter((r) => r.project_id && r.last_change_at),
  brief = fixtureBrief(), settings = adminSettings,
}) {
  const moneyIds = (projectIds) => new Set([...new Set((projectIds || []).filter(Boolean))].filter((id) => mayMoney(id)))
  // The company the person is signed in to; none known, none matches.
  const company = () => (companyId !== undefined ? companyId : devFixtures()?.permissions?.workspaceId) ?? null
  // Row security on reminders (0146): the person's own, in this company, about
  // a project they can open, about a client they can see.
  const readable = (r, clients) => r.user_id === me
    && r.workspace_id != null && r.workspace_id === company()
    && (!r.project_id || mayOpen(r.project_id))
    && (!r.client_id || clients.has(r.client_id))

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
      const clients = await clientIds()
      return copy(reminders()
        .filter((r) => readable(r, clients) && r.done_at == null)
        .sort((a, b) => String(a.due_at).localeCompare(String(b.due_at)))
        .map((r) => ({ id: r.id, body: r.body, due_at: r.due_at, done_at: r.done_at, project_id: r.project_id ?? null, client_id: r.client_id ?? null })))
    },

    async quietDays(workspaceId) {
      const s = settings()
      if (!s) throw notHere()
      const answered = await s.loadAssistantSettings(workspaceId)
      if (!answered?.ok) {
        const err = new Error(answered?.words || 'The quiet-days setting could not be read.')
        err.absent = !!answered?.missing
        throw err
      }
      return answered.settings?.quiet_days ?? null
    },

    async setReminderDone(id, at) {
      const clients = await clientIds()
      const row = reminders().find((r) => r.id === id)
      if (!row || !readable(row, clients)) throw refused(REFUSED_REMINDER)
      row.done_at = at
      return { id: row.id, done_at: row.done_at }
    },

    async saveQuietDays(workspaceId, days) {
      const s = settings()
      if (!s) throw refused(SETTINGS_NOT_HERE)
      const answered = await s.saveAssistantSettings(workspaceId, { quiet_days: days })
      if (!answered?.ok) throw new Error(answered?.words || 'The quiet-days setting could not be saved.')
      return answered.settings?.quiet_days ?? days
    },
  }
}
