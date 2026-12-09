/** @vitest-environment jsdom */
// =============================================================================
// viewerClock.test.jsx: the one clock every Pipeline screen hands the
// Pipeline's calculations: the person's own time zone setting when set, else
// the computer's.
// =============================================================================

import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest'
import { renderHook, waitFor, cleanup } from '@testing-library/react'

vi.mock('../cloud/auth/supabaseClient', () => ({ supabase: {}, hydrateSupabase: async () => {} }))
const perms = vi.hoisted(() => ({ current: { ready: true, userId: 'u-sam', role: 'manager', workspaceId: 'w1' } }))
vi.mock('../permissions/usePermissions', () => ({ usePermissions: () => perms.current }))

const { useViewerClock, viewerClock, browserTimeZone, knownTimeZone, forgetTimeZoneSettings } = await import('./viewerClock')

/** A client whose user_settings read answers `answer`, counting the reads. */
function client(answer) {
  const calls = []
  const query = {
    select: () => query,
    eq: (col, val) => { calls.push([col, val]); return query },
    maybeSingle: async () => answer,
  }
  return { calls, getClient: () => ({ from: (table) => { calls.push(['from', table]); return query } }) }
}

beforeEach(() => { forgetTimeZoneSettings(); perms.current = { ready: true, userId: 'u-sam', role: 'manager', workspaceId: 'w1' } })
afterEach(cleanup)

describe('the viewer clock', () => {
  it('knows a real time zone and refuses anything else', () => {
    expect(knownTimeZone('Europe/London')).toBe('Europe/London')
    expect([knownTimeZone('Mars/Olympus'), knownTimeZone(''), knownTimeZone(null), knownTimeZone(42)]).toEqual([null, null, null, null])
    expect(knownTimeZone(browserTimeZone())).toBe(browserTimeZone())
  })

  it('gives now and a time zone in the shape the calculations take', () => {
    const before = Date.now()
    const clock = viewerClock('Asia/Tokyo')
    expect(clock.timeZone).toBe('Asia/Tokyo')
    expect(clock.now.getTime()).toBeGreaterThanOrEqual(before)
    expect(viewerClock('Mars/Olympus').timeZone).toBe(browserTimeZone())
    expect(viewerClock().timeZone).toBe(browserTimeZone())
  })

  it("uses the person's own setting once it has been read, and reads it once per person", async () => {
    const c = client({ data: { timezone: 'Asia/Tokyo' }, error: null })
    const first = renderHook(() => useViewerClock({ getClient: c.getClient }))
    expect(first.result.current.timeZone).toBe(browserTimeZone())
    await waitFor(() => expect(first.result.current.timeZone).toBe('Asia/Tokyo'))
    expect(c.calls).toEqual([['from', 'user_settings'], ['user_id', 'u-sam']])
    const second = renderHook(() => useViewerClock({ getClient: c.getClient }))
    expect(second.result.current.timeZone).toBe('Asia/Tokyo')
    expect(c.calls.length).toBe(2)
  })

  it("keeps the computer's zone when the setting is empty, unknown, or not on this server yet", async () => {
    for (const answer of [
      { data: { timezone: null }, error: null },
      { data: null, error: null },
      { data: { timezone: 'Mars/Olympus' }, error: null },
      { data: null, error: { code: '42703', message: 'column user_settings.timezone does not exist' } },
    ]) {
      forgetTimeZoneSettings()
      const c = client(answer)
      const { result } = renderHook(() => useViewerClock({ getClient: c.getClient }))
      await waitFor(() => expect(c.calls.length).toBe(2))
      expect(result.current.timeZone).toBe(browserTimeZone())
      cleanup()
    }
  })

  it('asks again after a read that failed, rather than keeping the failure for the session', async () => {
    const failing = client({ data: null, error: { code: '08006', message: 'connection failure' } })
    const first = renderHook(() => useViewerClock({ getClient: failing.getClient }))
    await waitFor(() => expect(failing.calls.length).toBe(2))
    expect(first.result.current.timeZone).toBe(browserTimeZone())
    cleanup()
    const working = client({ data: { timezone: 'Asia/Tokyo' }, error: null })
    const second = renderHook(() => useViewerClock({ getClient: working.getClient }))
    await waitFor(() => expect(second.result.current.timeZone).toBe('Asia/Tokyo'))
    expect(working.calls.length).toBe(2)
  })

  it('reads nothing for a person who is not signed in', () => {
    perms.current = { ready: true, userId: null }
    const c = client({ data: { timezone: 'Asia/Tokyo' }, error: null })
    const { result } = renderHook(() => useViewerClock({ getClient: c.getClient }))
    expect(result.current.timeZone).toBe(browserTimeZone())
    expect(c.calls).toEqual([])
  })
})
