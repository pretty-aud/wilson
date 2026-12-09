/** @vitest-environment jsdom */
// =============================================================================
// overviewFixturesSeam.test.jsx — the two seams the Overview consults the dev
// fixtures through, each tested both ways:
//   * overviewReads.js: with the fixtures on, every one of its functions is
//     answered by the installed stand-in, with the same arguments, and the
//     database client is never asked; with them off, the client is asked as
//     before;
//   * viewerClock.js: with the fixtures on, the fixture person's own time
//     zone setting (or the computer's), and no request; with them off, the
//     person's setting is read from the database as before.
// =============================================================================

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { renderHook, waitFor, cleanup } from '@testing-library/react'

const fx = vi.hoisted(() => ({ api: null }))
const asked = vi.hoisted(() => ({ tables: [], rpcs: [] }))
vi.mock('../../dev/devFixtures', () => ({ devFixtures: () => fx.api }))
vi.mock('../../cloud/auth/supabaseClient', () => {
  // Every chained call returns the chain; awaiting it answers an empty list.
  const chain = new Proxy({}, {
    get: (target, key) => (key === 'then' ? (resolve) => resolve({ data: [], error: null }) : () => chain),
  })
  return {
    supabase: {
      from: (table) => { asked.tables.push(table); return chain },
      rpc: (name) => { asked.rpcs.push(name); return chain },
    },
    hydrateSupabase: async () => {},
  }
})
vi.mock('../../cloud/assistantSettingsApi', () => ({
  loadAssistantSettings: async () => { asked.tables.push('workspace_assistant_settings'); return { ok: true, settings: { quiet_days: 14 } } },
  saveAssistantSettings: async () => { asked.tables.push('workspace_assistant_settings'); return { ok: true, settings: { quiet_days: 14 } } },
}))
const perms = vi.hoisted(() => ({ current: { ready: true, userId: 'u-dana', role: 'admin', workspaceId: 'ws-1' } }))
vi.mock('../../permissions/usePermissions', () => ({ usePermissions: () => perms.current }))

const { overviewReads } = await import('./overviewReads')
const { useViewerClock, browserTimeZone, forgetTimeZoneSettings } = await import('../viewerClock')

/** A stand-in that records each call and answers a marker. */
function standIn() {
  const calls = []
  const names = ['lastActivity', 'nextStepsFor', 'latestBrief', 'myOpenReminders', 'quietDays', 'setReminderDone', 'saveQuietDays']
  return { calls, api: Object.fromEntries(names.map((name) => [name, async (...args) => { calls.push([name, ...args]); return `fixture ${name}` }])) }
}

/** The same calls, with the arguments the Overview passes. */
async function everyCall() {
  return [
    await overviewReads.lastActivity(['tour']),
    await overviewReads.nextStepsFor(['tour']),
    await overviewReads.latestBrief('ws-1'),
    await overviewReads.myOpenReminders(),
    await overviewReads.quietDays('ws-1'),
    await overviewReads.setReminderDone('r-1', '2026-12-09T15:00:00Z'),
    await overviewReads.saveQuietDays('ws-1', 30),
  ]
}

beforeEach(() => {
  fx.api = null
  asked.tables = []
  asked.rpcs = []
  forgetTimeZoneSettings()
})
afterEach(cleanup)

describe("the Overview's reads and the dev fixtures", () => {
  it('with the fixtures on, the stand-in answers every function, with the same arguments, and the database is never asked', async () => {
    const overview = standIn()
    fx.api = { overview: overview.api }
    const answers = await everyCall()
    expect(answers).toEqual(['lastActivity', 'nextStepsFor', 'latestBrief', 'myOpenReminders', 'quietDays', 'setReminderDone', 'saveQuietDays'].map((n) => `fixture ${n}`))
    expect(overview.calls).toEqual([
      ['lastActivity', ['tour']], ['nextStepsFor', ['tour']], ['latestBrief', 'ws-1'], ['myOpenReminders'],
      ['quietDays', 'ws-1'], ['setReminderDone', 'r-1', '2026-12-09T15:00:00Z'], ['saveQuietDays', 'ws-1', 30],
    ])
    expect(asked).toEqual({ tables: [], rpcs: [] })
  })

  it('the other half: with the fixtures off, the database is asked as before', async () => {
    await overviewReads.myOpenReminders()
    await overviewReads.lastActivity(['tour'])
    expect(asked.tables).toEqual(['reminders'])
    expect(asked.rpcs).toEqual(['project_last_activity'])
  })

  it('decides at each call, so the switch turned off reaches the database again', async () => {
    const overview = standIn()
    fx.api = { overview: overview.api }
    await overviewReads.myOpenReminders()
    fx.api = null
    await overviewReads.myOpenReminders()
    expect(overview.calls).toEqual([['myOpenReminders']])
    expect(asked.tables).toEqual(['reminders'])
  })
})

describe("the viewer's clock and the dev fixtures", () => {
  /** A client that counts the reads of user_settings. */
  function client() {
    const calls = []
    const query = { select: () => query, eq: () => query, maybeSingle: async () => ({ data: { timezone: 'Asia/Tokyo' }, error: null }) }
    return { calls, getClient: () => ({ from: (table) => { calls.push(table); return query } }) }
  }

  it("with the fixtures on, takes the fixture person's own setting, and asks nothing", async () => {
    fx.api = { userState: { getSettings: () => ({ timezone: 'Europe/London' }) } }
    const c = client()
    const { result } = renderHook(() => useViewerClock({ getClient: c.getClient }))
    await waitFor(() => expect(result.current.timeZone).toBe('Europe/London'))
    expect(c.calls).toEqual([])
  })

  it("with the fixtures on and no setting, the computer's zone, and asks nothing", async () => {
    fx.api = { userState: { getSettings: () => null } }
    const c = client()
    const { result } = renderHook(() => useViewerClock({ getClient: c.getClient }))
    await waitFor(() => expect(result.current.timeZone).toBe(browserTimeZone()))
    await Promise.resolve()
    expect(c.calls).toEqual([])
  })

  it('reads again once the settings are forgotten, even after an answer that came at once', async () => {
    let zone = 'Europe/London'
    fx.api = { userState: { getSettings: () => ({ timezone: zone }) } }
    const first = renderHook(() => useViewerClock({ getClient: client().getClient }))
    await waitFor(() => expect(first.result.current.timeZone).toBe('Europe/London'))
    first.unmount()
    forgetTimeZoneSettings()
    zone = 'Asia/Tokyo'
    const second = renderHook(() => useViewerClock({ getClient: client().getClient }))
    await waitFor(() => expect(second.result.current.timeZone).toBe('Asia/Tokyo'))
  })

  it('the other half: with the fixtures off, the setting is read from the database', async () => {
    const c = client()
    const { result } = renderHook(() => useViewerClock({ getClient: c.getClient }))
    await waitFor(() => expect(result.current.timeZone).toBe('Asia/Tokyo'))
    expect(c.calls).toEqual(['user_settings'])
  })
})
