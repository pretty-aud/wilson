// =============================================================================
// overviewFixtures.test.js — the Overview's stand-in in the dev fixtures
// (overviewFixtures.js) against the module it stands in for
// (src/pipeline/overview/overviewReads.js):
//   * the contract: every function the cloud module has is on the stand-in,
//     with the same number of arguments, and nothing else;
//   * the rules the database applies, per person: an admin sees every
//     project's last change and written next steps, and the brief; a company
//     manager only the projects they hold the manager seat on, and no brief;
//     a basic user none; reminders are the person's own, and anyone else's is
//     refused, unchanged;
//   * edits in memory: Done and Undo on a reminder; the quiet-days number
//     through the Admin terminal's settings stand-in (one writer), or a value
//     kept here while that stand-in is not installed.
// Made-up company: Acme, Billboard, Zenith; Dana (admin), Lee (manager), Sam.
// =============================================================================

import { describe, it, expect, vi } from 'vitest'

vi.mock('../../cloud/auth/supabaseClient', () => ({ supabase: {}, hydrateSupabase: async () => {} }))

const { createOverviewFixtures, fixtureBrief } = await import('./overviewFixtures')
const { createOverviewReads } = await import('../../pipeline/overview/overviewReads')

const DANA = 'u-dana'
const LEE = 'u-lee'
const SAM = 'u-sam'
const PROJECTS = ['tour', 'spot', 'film']
const SEATS = { [LEE]: ['tour'], [SAM]: [] }

function dataset() {
  return {
    reminders: [
      { id: 'r-1', user_id: DANA, body: 'Call Acme about the spot', due_at: '2026-12-10T14:00:00Z', done_at: null, project_id: 'spot', client_id: null },
      { id: 'r-2', user_id: DANA, body: 'Send Zenith the treatment', due_at: '2026-12-08T09:00:00Z', done_at: null, project_id: null, client_id: 'zenith' },
      { id: 'r-3', user_id: DANA, body: 'Book the grade', due_at: '2026-12-07T09:00:00Z', done_at: '2026-12-07T10:00:00Z', project_id: 'tour', client_id: null },
      { id: 'r-4', user_id: LEE, body: 'Chase Billboard for the midpoint', due_at: '2026-12-09T15:00:00Z', done_at: null, project_id: 'tour', client_id: null },
    ],
    nextSteps: [
      { project_id: 'tour', items: [{ text: 'Ask Billboard about the next payment.' }], written_at: '2026-12-09T08:00:00Z' },
      { project_id: 'spot', items: [{ text: 'Send Acme the revised bid.' }], written_at: '2026-12-09T08:00:00Z' },
    ],
    lastChanges: [
      { project_id: 'tour', last_change_at: '2026-12-08T09:30:00Z' },
      { project_id: 'spot', last_change_at: '2026-11-15T15:00:00Z' },
      { project_id: 'film', last_change_at: '2026-12-01T12:00:00Z' },
    ],
  }
}

/** The stand-in for one person: the money gate as the dataset answers it (an admin, or the manager seat). */
function standIn(me, { isAdmin = me === DANA, data = dataset(), settings = () => null, mayOpen = () => true, ...rest } = {}) {
  const mayMoney = (projectId) => isAdmin || (SEATS[me] || []).includes(projectId)
  return {
    data,
    reads: createOverviewFixtures({
      me, isAdmin, mayMoney, mayOpen,
      reminders: () => data.reminders, nextSteps: () => data.nextSteps, lastChanges: () => data.lastChanges,
      brief: { at: '2026-12-09T07:00:00Z', text: '# Pipeline\nTwo bids are waiting on Acme.' },
      settings, ...rest,
    }),
  }
}

/** The Admin terminal's settings stand-in, as build 7 installs it: the same names and answers as assistantSettingsApi. */
function settingsStandIn({ admin = true } = {}) {
  const row = { quiet_days: 14 }
  return {
    row,
    loadAssistantSettings: vi.fn(async () => ({ ok: true, settings: { ...row } })),
    saveAssistantSettings: vi.fn(async (ws, patch) => {
      if (!admin) return { ok: false, words: 'Only an admin of this company can change the assistant’s settings.' }
      Object.assign(row, patch)
      return { ok: true, settings: { ...row } }
    }),
  }
}

describe('the contract: the stand-in has every function of the cloud module, with the same arguments', () => {
  it('the same names, and the same number of arguments each', () => {
    const cloud = createOverviewReads(() => ({}), { loadAssistantSettings: async () => ({}), saveAssistantSettings: async () => ({}) })
    const { reads } = standIn(DANA)
    expect(Object.keys(reads).sort()).toEqual(Object.keys(cloud).sort())
    for (const name of Object.keys(cloud)) expect(reads[name].length, name).toBe(cloud[name].length)
  })

  it('the control: a stand-in short of one function, or with another arity, is caught', () => {
    const cloud = createOverviewReads(() => ({}), {})
    const { reads } = standIn(DANA)
    const short = { ...reads }
    delete short.saveQuietDays
    expect(Object.keys(short).sort()).not.toEqual(Object.keys(cloud).sort())
    expect(((id) => id).length).not.toBe(cloud.setReminderDone.length)
  })
})

describe('the money rule: last changes, written next steps and the brief', () => {
  it('an admin gets every project asked for, and the brief', async () => {
    const { reads } = standIn(DANA)
    expect((await reads.lastActivity(PROJECTS)).map((r) => r.project_id).sort()).toEqual(['film', 'spot', 'tour'])
    expect((await reads.nextStepsFor(PROJECTS)).map((r) => r.project_id).sort()).toEqual(['spot', 'tour'])
    expect(await reads.latestBrief('ws-1')).toEqual({ at: '2026-12-09T07:00:00Z', text: '# Pipeline\nTwo bids are waiting on Acme.' })
  })

  it('a company manager gets only the projects they hold the manager seat on, and no brief', async () => {
    const { reads } = standIn(LEE)
    expect(await reads.lastActivity(PROJECTS)).toEqual([{ project_id: 'tour', last_change_at: '2026-12-08T09:30:00Z' }])
    expect((await reads.nextStepsFor(PROJECTS)).map((r) => r.project_id)).toEqual(['tour'])
    expect(await reads.latestBrief('ws-1')).toBeNull()
  })

  it('a basic user with no manager seat gets nothing', async () => {
    const { reads } = standIn(SAM)
    expect(await reads.lastActivity(PROJECTS)).toEqual([])
    expect(await reads.nextStepsFor(PROJECTS)).toEqual([])
    expect(await reads.latestBrief('ws-1')).toBeNull()
  })

  it('answers only for the projects asked about, and hands out copies', async () => {
    const { reads, data } = standIn(DANA)
    const rows = await reads.nextStepsFor(['tour'])
    expect(rows.map((r) => r.project_id)).toEqual(['tour'])
    rows[0].items[0].text = 'changed by a screen'
    expect(data.nextSteps[0].items[0].text).toBe('Ask Billboard about the next payment.')
  })
})

describe('without the pipeline dataset installed, it fails closed', () => {
  it('no money, no reminder about a project, and the brief still for an admin only', async () => {
    const reads = createOverviewFixtures({ me: DANA, isAdmin: false, reminders: () => dataset().reminders })
    expect(await reads.lastActivity(PROJECTS)).toEqual([])
    expect(await reads.nextStepsFor(PROJECTS)).toEqual([])
    expect((await reads.myOpenReminders()).map((r) => r.id)).toEqual(['r-2'])
    expect(await reads.latestBrief('ws-1')).toBeNull()
  })

  it("an admin's own brief says what the dataset holds, dated three hours before the page loaded", async () => {
    const nowMs = Date.parse('2026-12-09T15:00:00Z')
    const reads = createOverviewFixtures({ me: DANA, isAdmin: true, brief: fixtureBrief(nowMs) })
    const brief = await reads.latestBrief('ws-1')
    expect(brief.at).toBe('2026-12-09T12:00:00.000Z')
    expect(brief.text).toContain('Billboard rebrand has had no change for 27 days.')
  })
})

describe("reminders: the person's own, and Done and Undo in memory", () => {
  it("lists the person's own open reminders, earliest first", async () => {
    const { reads } = standIn(DANA)
    expect((await reads.myOpenReminders()).map((r) => r.id)).toEqual(['r-2', 'r-1'])
    expect((await standIn(LEE).reads.myOpenReminders()).map((r) => r.id)).toEqual(['r-4'])
    expect(await standIn(SAM).reads.myOpenReminders()).toEqual([])
  })

  it('hides a reminder about a project the person can no longer open', async () => {
    const { reads } = standIn(DANA, { mayOpen: (id) => id !== 'spot' })
    expect((await reads.myOpenReminders()).map((r) => r.id)).toEqual(['r-2'])
  })

  it('marks one done and opens it again, in memory', async () => {
    const { reads, data } = standIn(DANA)
    expect(await reads.setReminderDone('r-1', '2026-12-09T15:00:00Z')).toEqual({ id: 'r-1', done_at: '2026-12-09T15:00:00Z' })
    expect((await reads.myOpenReminders()).map((r) => r.id)).toEqual(['r-2'])
    await reads.setReminderDone('r-1', null)
    expect((await reads.myOpenReminders()).map((r) => r.id)).toEqual(['r-2', 'r-1'])
    expect(data.reminders.find((r) => r.id === 'r-1').done_at).toBeNull()
  })

  it("refuses anyone else's reminder, and a gone one, and changes nothing", async () => {
    const { reads, data } = standIn(DANA)
    await expect(reads.setReminderDone('r-4', '2026-12-09T15:00:00Z')).rejects.toThrow('it is gone, or it is not yours')
    await expect(reads.setReminderDone('r-none', '2026-12-09T15:00:00Z')).rejects.toThrow('it is gone, or it is not yours')
    expect(data.reminders.find((r) => r.id === 'r-4').done_at).toBeNull()
  })
})

describe('the quiet-days number: one writer', () => {
  it("reads and saves through the Admin terminal's settings stand-in when it is installed", async () => {
    const admin = settingsStandIn()
    const { reads } = standIn(DANA, { settings: () => admin })
    expect(await reads.quietDays('ws-1')).toBe(14)
    expect(await reads.saveQuietDays('ws-1', 30)).toBe(30)
    expect(admin.saveAssistantSettings).toHaveBeenCalledWith('ws-1', { quiet_days: 30 })
    // The Admin terminal reads the same number.
    expect(admin.row.quiet_days).toBe(30)
    expect(await reads.quietDays('ws-1')).toBe(30)
  })

  it("says the settings stand-in's own words when it refuses", async () => {
    const admin = settingsStandIn({ admin: false })
    const { reads } = standIn(LEE, { settings: () => admin })
    await expect(reads.saveQuietDays('ws-1', 30)).rejects.toThrow('Only an admin of this company can change')
    expect(admin.row.quiet_days).toBe(14)
  })

  it('reads as not on this server yet when the settings stand-in says so', async () => {
    const missing = { loadAssistantSettings: async () => ({ ok: false, missing: true, words: 'The assistant’s settings are not on this server yet.' }) }
    const { reads } = standIn(DANA, { settings: () => missing })
    await expect(reads.quietDays('ws-1')).rejects.toMatchObject({ absent: true })
  })

  it('without a settings stand-in, keeps a value here: an admin saves 1 to 90, nobody else saves', async () => {
    const { reads } = standIn(DANA)
    expect(await reads.quietDays('ws-1')).toBe(14)
    await expect(reads.saveQuietDays('ws-1', 0)).rejects.toThrow('from 1 to 90')
    await expect(reads.saveQuietDays('ws-1', 91)).rejects.toThrow('from 1 to 90')
    await expect(reads.saveQuietDays('ws-1', 2.5)).rejects.toThrow('from 1 to 90')
    expect(await reads.saveQuietDays('ws-1', 30)).toBe(30)
    expect(await reads.quietDays('ws-1')).toBe(30)
    const manager = standIn(LEE).reads
    await expect(manager.saveQuietDays('ws-1', 30)).rejects.toThrow('Only an admin')
    expect(await manager.quietDays('ws-1')).toBe(14)
  })
})
