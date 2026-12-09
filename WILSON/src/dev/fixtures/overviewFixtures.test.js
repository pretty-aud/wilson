// =============================================================================
// overviewFixtures.test.js — the Overview's stand-in in the dev fixtures
// (overviewFixtures.js) against the module it stands in for
// (src/pipeline/overview/overviewReads.js):
//   * the contract: every function the cloud module has is on the stand-in,
//     with the same number of arguments, and nothing else (the checker is run
//     on broken stand-ins too);
//   * the rules the database applies, per person: an admin sees every
//     project's last change and written next steps, and the brief; a company
//     manager only the projects they hold the manager seat on, and no brief;
//     a basic user none; reminders follow their row security (own, this
//     company, a project the person can open, a client they can see), and
//     any other is refused, unchanged;
//   * the defaults read the other builds' stand-ins by the agreed names (the
//     pipeline dataset; the Admin terminal's settings), so one rule and one
//     quiet-days number serve every screen;
//   * edits in memory: Done and Undo on a reminder.
// Made-up company: Acme, Billboard, Zenith; Dana (admin), Lee (manager), Sam.
// =============================================================================

import { describe, it, expect, vi, afterEach } from 'vitest'

const fx = vi.hoisted(() => ({ api: null }))
vi.mock('../devFixtures', () => ({ devFixtures: () => fx.api }))
vi.mock('../../cloud/auth/supabaseClient', () => ({ supabase: {}, hydrateSupabase: async () => {} }))

const { createOverviewFixtures, fixtureBrief } = await import('./overviewFixtures')
const { createOverviewReads } = await import('../../pipeline/overview/overviewReads')

afterEach(() => { fx.api = null })

const DANA = 'u-dana'
const LEE = 'u-lee'
const SAM = 'u-sam'
const PROJECTS = ['tour', 'spot', 'film']
const SEATS = { [LEE]: ['tour'], [SAM]: [] }
const CLIENTS = { [DANA]: ['acme', 'billboard', 'zenith'], [LEE]: ['billboard'], [SAM]: [] }

function dataset() {
  return {
    reminders: [
      { id: 'r-1', workspace_id: 'ws-1', user_id: DANA, body: 'Call Acme about the spot', due_at: '2026-12-10T14:00:00Z', done_at: null, project_id: 'spot', client_id: null },
      { id: 'r-2', workspace_id: 'ws-1', user_id: DANA, body: 'Send Zenith the treatment', due_at: '2026-12-08T09:00:00Z', done_at: null, project_id: null, client_id: 'zenith' },
      { id: 'r-3', workspace_id: 'ws-1', user_id: DANA, body: 'Book the grade', due_at: '2026-12-07T09:00:00Z', done_at: '2026-12-07T10:00:00Z', project_id: 'tour', client_id: null },
      { id: 'r-4', workspace_id: 'ws-1', user_id: LEE, body: 'Chase Billboard for the midpoint', due_at: '2026-12-09T15:00:00Z', done_at: null, project_id: 'tour', client_id: null },
      { id: 'r-5', workspace_id: 'ws-1', user_id: LEE, body: 'Ask Zenith for their logo files', due_at: '2026-12-09T16:00:00Z', done_at: null, project_id: null, client_id: 'zenith' },
      { id: 'r-6', workspace_id: 'ws-2', user_id: DANA, body: 'Another company’s reminder', due_at: '2026-12-09T08:00:00Z', done_at: null, project_id: null, client_id: null },
      { id: 'r-7', workspace_id: 'ws-1', user_id: LEE, body: 'Send Billboard the new rates', due_at: '2026-12-09T17:00:00Z', done_at: null, project_id: null, client_id: 'billboard' },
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

/** The stand-in for one person, its gates injected as the dataset answers them. */
function standIn(me, { isAdmin = me === DANA, data = dataset(), settings = () => null, mayOpen = () => true, ...rest } = {}) {
  const mayMoney = (projectId) => isAdmin || (SEATS[me] || []).includes(projectId)
  return {
    data,
    reads: createOverviewFixtures({
      me, isAdmin, companyId: 'ws-1', mayMoney, mayOpen,
      clientIds: async () => new Set(CLIENTS[me] || []),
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

/** What a stand-in lacks, has over, or takes differently from the cloud module: empty when they agree. */
function contractGaps(cloud, stand) {
  const gaps = []
  for (const name of Object.keys(cloud)) {
    if (typeof stand[name] !== 'function') gaps.push(`missing ${name}`)
    else if (stand[name].length !== cloud[name].length) gaps.push(`${name} takes ${stand[name].length}, not ${cloud[name].length}`)
  }
  for (const name of Object.keys(stand)) if (!(name in cloud)) gaps.push(`extra ${name}`)
  return gaps
}

const cloudReads = () => createOverviewReads(() => ({}), { loadAssistantSettings: async () => ({}), saveAssistantSettings: async () => ({}) })

describe('the contract: the stand-in has every function of the cloud module, with the same arguments', () => {
  it('the same names, and the same number of arguments each', () => {
    expect(contractGaps(cloudReads(), standIn(DANA).reads)).toEqual([])
    expect(Object.keys(cloudReads())).toHaveLength(7)
  })

  it('the control: the checker finds a stand-in short of a function, with another arity, or with one too many', () => {
    const { reads } = standIn(DANA)
    const short = { ...reads }
    delete short.saveQuietDays
    expect(contractGaps(cloudReads(), short)).toEqual(['missing saveQuietDays'])
    expect(contractGaps(cloudReads(), { ...reads, setReminderDone: async (id) => id })).toEqual(['setReminderDone takes 1, not 2'])
    expect(contractGaps(cloudReads(), { ...reads, everything: async () => [] })).toEqual(['extra everything'])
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

describe("reminders: their row security, and Done and Undo in memory", () => {
  it("lists the person's own open reminders in this company, earliest first", async () => {
    expect((await standIn(DANA).reads.myOpenReminders()).map((r) => r.id)).toEqual(['r-2', 'r-1'])
    expect(await standIn(SAM).reads.myOpenReminders()).toEqual([])
  })

  it('hides a reminder about a client the person cannot see, and refuses its Done, unchanged', async () => {
    const { reads, data } = standIn(LEE)
    expect((await reads.myOpenReminders()).map((r) => r.id)).toEqual(['r-4', 'r-7'])
    await expect(reads.setReminderDone('r-5', '2026-12-09T15:00:00Z')).rejects.toThrow('it is gone, or it is not yours')
    expect(data.reminders.find((r) => r.id === 'r-5').done_at).toBeNull()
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

  it("refuses anyone else's reminder, another company's, and a gone one, and changes nothing", async () => {
    const { reads, data } = standIn(DANA)
    for (const id of ['r-4', 'r-6', 'r-none']) {
      await expect(reads.setReminderDone(id, '2026-12-09T15:00:00Z')).rejects.toThrow('it is gone, or it is not yours')
    }
    expect(data.reminders.filter((r) => r.done_at).map((r) => r.id)).toEqual(['r-3'])
  })
})

describe('the quiet-days number: one writer, the Admin terminal’s', () => {
  it("reads and saves through the Admin terminal's settings stand-in", async () => {
    const admin = settingsStandIn()
    const { reads } = standIn(DANA, { settings: () => admin })
    expect(await reads.quietDays('ws-1')).toBe(14)
    expect(await reads.saveQuietDays('ws-1', 30)).toBe(30)
    expect(admin.saveAssistantSettings).toHaveBeenCalledWith('ws-1', { quiet_days: 30 })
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

  it('without the settings stand-in there is no number of its own: not on this server yet, and no save', async () => {
    const { reads } = standIn(DANA)
    await expect(reads.quietDays('ws-1')).rejects.toMatchObject({ absent: true, message: 'The assistant’s settings are not on this server yet.' })
    await expect(reads.saveQuietDays('ws-1', 30)).rejects.toThrow('not on this server yet')
  })
})

describe("the defaults read the other builds' stand-ins by the agreed names", () => {
  /** A pipeline dataset shaped as build 3's createPipelineFixtures returns it. */
  function pipelineLike() {
    const data = dataset()
    return {
      data,
      pipeline: {
        world: { reminders: data.reminders, nextSteps: data.nextSteps },
        mayAccessProjectMoney: (id) => id === 'tour',
        projects: () => [{ id: 'tour' }, { id: 'spot' }],
        api: { listClients: async () => [{ id: 'billboard' }] },
      },
    }
  }

  it("the pipeline dataset's rows and gates: reminders, written next steps, the money gate, the projects, the clients", async () => {
    const { pipeline } = pipelineLike()
    const admin = settingsStandIn()
    fx.api = { pipeline, assistantAdmin: { settings: admin } }
    const projects = [
      { id: 'tour', last_change_at: '2026-12-01T09:00:00Z', updated_at: '2026-12-08T09:00:00Z' },
      { id: 'spot', last_change_at: '2026-12-05T09:00:00Z', updated_at: '2026-11-01T09:00:00Z' },
      { id: 'film', updated_at: '2026-12-02T09:00:00Z' },
    ]
    const reads = createOverviewFixtures({ me: LEE, isAdmin: false, companyId: 'ws-1', projects: () => projects })
    // The money gate: tour only. The last change: the later of the edit and the row's own update.
    expect(await reads.lastActivity(['tour', 'spot', 'film'])).toEqual([{ project_id: 'tour', last_change_at: '2026-12-08T09:00:00Z' }])
    expect((await reads.nextStepsFor(['tour', 'spot'])).map((r) => r.project_id)).toEqual(['tour'])
    // Row security: Lee's own, about a project in the dataset's list, or a client its read gives.
    expect((await reads.myOpenReminders()).map((r) => r.id)).toEqual(['r-4', 'r-7'])
    // Quiet days through the Admin terminal's stand-in, found by its name.
    expect(await reads.quietDays('ws-1')).toBe(14)
    expect(admin.loadAssistantSettings).toHaveBeenCalledWith('ws-1')
  })

  it('a project with no last edit answers with its own update time, as project_last_activity does', async () => {
    fx.api = { pipeline: { mayAccessProjectMoney: () => true } }
    const reads = createOverviewFixtures({ me: DANA, isAdmin: true, projects: () => [{ id: 'film', updated_at: '2026-12-02T09:00:00Z' }] })
    expect(await reads.lastActivity(['film'])).toEqual([{ project_id: 'film', last_change_at: '2026-12-02T09:00:00Z' }])
  })

  it('without the pipeline dataset or a company it fails closed: no money, no reminder at all', async () => {
    const data = dataset()
    const reads = createOverviewFixtures({ me: DANA, isAdmin: false, reminders: () => data.reminders, nextSteps: () => data.nextSteps, projects: () => [{ id: 'tour', last_change_at: '2026-12-08T09:30:00Z' }] })
    expect(await reads.lastActivity(PROJECTS)).toEqual([])
    expect(await reads.nextStepsFor(PROJECTS)).toEqual([])
    expect(await reads.myOpenReminders()).toEqual([])
    expect(await reads.latestBrief('ws-1')).toBeNull()
  })

  it("the company is the fixture person's own when none is given, and only its reminders are read", async () => {
    const data = dataset()
    fx.api = { permissions: { workspaceId: 'ws-2' } }
    const reads = createOverviewFixtures({ me: DANA, isAdmin: true, reminders: () => data.reminders, mayOpen: () => true, clientIds: async () => new Set(['zenith']) })
    expect((await reads.myOpenReminders()).map((r) => r.id)).toEqual(['r-6'])
    fx.api = { permissions: { workspaceId: 'ws-1' } }
    expect((await reads.myOpenReminders()).map((r) => r.id)).toEqual(['r-2', 'r-1'])
  })

  it('sends no live signal for a reminder: the database broadcasts none', async () => {
    const { pipeline } = pipelineLike()
    pipeline.emit = vi.fn()
    fx.api = { pipeline, permissions: { workspaceId: 'ws-1' } }
    const reads = createOverviewFixtures({ me: LEE, isAdmin: false })
    await reads.setReminderDone('r-4', '2026-12-09T15:00:00Z')
    await reads.setReminderDone('r-4', null)
    expect(pipeline.emit).not.toHaveBeenCalled()
  })

  it("an admin's own brief: dated three hours before the page loaded, with no day count and no time of day", async () => {
    const nowMs = Date.parse('2026-12-09T15:00:00Z')
    const reads = createOverviewFixtures({ me: DANA, isAdmin: true, brief: fixtureBrief(nowMs) })
    const brief = await reads.latestBrief('ws-1')
    expect(brief.at).toBe('2026-12-09T12:00:00.000Z')
    expect(brief.text).toContain('Billboard rebrand has gone quiet.')
    expect(brief.text).not.toMatch(/\d+ days|morning|afternoon|evening|today/)
  })
})
