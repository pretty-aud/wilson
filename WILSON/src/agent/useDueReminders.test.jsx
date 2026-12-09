/** @vitest-environment jsdom */
// The pet's due reminders: the person's own, due and not done, unless their
// Slack is linked; Done writes done_at; a person who left takes theirs along;
// a store without the table shows nothing. Against a fake client.
import { describe, it, expect, vi, afterEach } from 'vitest'
import { renderHook, act, waitFor, cleanup } from '@testing-library/react'

// The cloud client: every test here gives its own, so any use of this one is counted.
const cloud = vi.hoisted(() => ({ touched: [] }))
vi.mock('../cloud/auth/supabaseClient', () => ({
  supabase: new Proxy({}, { get: (_t, prop) => { if (typeof prop !== 'symbol') cloud.touched.push(prop); return undefined } }),
}))

import { useDueReminders } from './useDueReminders'
import { installDevFixtures } from '../dev/devFixtures'
import { createAssistantFixtures } from '../dev/fixtures/assistantFixtures'

afterEach(() => { cleanup(); installDevFixtures(null); vi.unstubAllEnvs(); cloud.touched.length = 0 })

const NOW = Date.parse('2026-12-09T12:00:00Z')

function fakeClient({ rows = [], linked = [], linkError = null, readError = null, holdRead = false } = {}) {
  const calls = { reads: [], updates: [] }
  let release
  const read = {
    _q: {},
    select(cols) { this._q.cols = cols; return this },
    is(c, v) { this._q.is = [c, v]; return this },
    lte(c, v) { this._q.lte = [c, v]; return this },
    order(c, o) { this._q.order = [c, o]; return this },
    limit(n) {
      this._q.limit = n
      calls.reads.push({ ...this._q })
      const answer = { data: readError ? null : rows, error: readError }
      return holdRead ? new Promise((r) => { release = () => r(answer) }) : Promise.resolve(answer)
    },
  }
  const client = {
    rpc: vi.fn(async () => ({ data: linkError ? null : linked, error: linkError })),
    from: vi.fn((t) => {
      expect(t).toBe('reminders')
      return {
        select: (c) => { read._q = {}; return read.select(c) },
        update: (patch) => ({ eq: async (col, id) => { calls.updates.push({ patch, col, id }); return { error: null } } }),
      }
    }),
  }
  return { client, calls, release: () => release?.() }
}

describe('due reminders in the pet', () => {
  it('reads the person\'s due, undone reminders, at most five, oldest first', async () => {
    const f = fakeClient({ rows: [{ id: 'r1', body: 'Call Sam about Zenith', due_at: '2026-12-09T11:00:00Z' }] })
    const { result } = renderHook(() => useDueReminders({ enabled: true, userId: 'u', client: f.client, now: () => NOW }))
    await waitFor(() => expect(result.current.due).toHaveLength(1))
    expect(f.calls.reads[0]).toEqual({ cols: 'id, body, due_at', is: ['done_at', null], lte: ['due_at', '2026-12-09T12:00:00.000Z'], order: ['due_at', { ascending: true }], limit: 5 })
  })

  it('shows none while the person\'s Slack is linked: those come by direct message', async () => {
    const f = fakeClient({ rows: [{ id: 'r1', body: 'x', due_at: 'y' }], linked: [{ state: 'linked' }] })
    const { result } = renderHook(() => useDueReminders({ enabled: true, userId: 'u', client: f.client, now: () => NOW }))
    await waitFor(() => expect(f.client.rpc).toHaveBeenCalledWith('slack_identity_mine'))
    expect(result.current.due).toEqual([])
    expect(f.calls.reads).toHaveLength(0)
  })

  it('a link only proposed, or no Slack function yet, still shows them', async () => {
    const f = fakeClient({ rows: [{ id: 'r1', body: 'x', due_at: 'y' }], linkError: { code: 'PGRST202' } })
    const { result } = renderHook(() => useDueReminders({ enabled: true, userId: 'u', client: f.client, now: () => NOW }))
    await waitFor(() => expect(result.current.due).toHaveLength(1))
  })

  it('any other failure of the Slack call leaves the list as it was (a linked person gets no second copy)', async () => {
    const f = fakeClient({ rows: [{ id: 'r1', body: 'x', due_at: 'y' }], linkError: { code: '57014', message: 'canceling statement due to statement timeout' } })
    const { result } = renderHook(() => useDueReminders({ enabled: true, userId: 'u', client: f.client, now: () => NOW }))
    await waitFor(() => expect(f.client.rpc).toHaveBeenCalledTimes(1))
    await new Promise((r) => setTimeout(r, 20))
    expect(f.calls.reads).toHaveLength(0)
    expect(result.current.due).toEqual([])
  })

  it('a store without the table shows nothing', async () => {
    const f = fakeClient({ readError: { code: '42P01', message: 'relation "reminders" does not exist' } })
    const { result } = renderHook(() => useDueReminders({ enabled: true, userId: 'u', client: f.client, now: () => NOW }))
    await waitFor(() => expect(f.calls.reads).toHaveLength(1))
    expect(result.current.due).toEqual([])
  })

  it('Done takes it off at once and writes done_at on that reminder', async () => {
    const f = fakeClient({ rows: [{ id: 'r1', body: 'a', due_at: 'x' }, { id: 'r2', body: 'b', due_at: 'x' }] })
    const { result } = renderHook(() => useDueReminders({ enabled: true, userId: 'u', client: f.client, now: () => NOW }))
    await waitFor(() => expect(result.current.due).toHaveLength(2))
    await act(() => result.current.done('r1'))
    expect(result.current.due.map((r) => r.id)).toEqual(['r2'])
    expect(f.calls.updates).toEqual([{ patch: { done_at: '2026-12-09T12:00:00.000Z' }, col: 'id', id: 'r1' }])
  })

  it('a read that lands after the person signed out is dropped', async () => {
    const f = fakeClient({ rows: [{ id: 'r1', body: 'theirs', due_at: 'x' }], holdRead: true })
    const { result, rerender } = renderHook((p) => useDueReminders({ client: f.client, now: () => NOW, ...p }), { initialProps: { enabled: true, userId: 'u1' } })
    await waitFor(() => expect(f.calls.reads).toHaveLength(1))
    rerender({ enabled: false, userId: null })
    await act(async () => { f.release() })
    expect(result.current.due).toEqual([])
  })

  it('another person signing in takes the last one\'s reminders off at once', async () => {
    const f = fakeClient({ rows: [{ id: 'r1', body: 'A\'s own', due_at: 'x' }] })
    const { result, rerender } = renderHook((p) => useDueReminders({ client: f.client, now: () => NOW, enabled: true, ...p }), { initialProps: { userId: 'person-a' } })
    await waitFor(() => expect(result.current.due).toHaveLength(1))
    f.client.rpc.mockImplementation(() => new Promise(() => {})) // B's read never lands
    rerender({ userId: 'person-b' })
    expect(result.current.due).toEqual([])
  })

  it('signed out or off the cloud: nothing is read', async () => {
    const f = fakeClient({ rows: [{ id: 'r1', body: 'x', due_at: 'y' }] })
    const { result } = renderHook(() => useDueReminders({ enabled: false, userId: 'u', client: f.client, now: () => NOW }))
    await act(async () => {})
    expect(f.client.rpc).not.toHaveBeenCalled()
    expect(result.current.due).toEqual([])
  })
})

describe('on the dev fixtures (build 8)', () => {
  it('with no client given, the fixtures\' own answers: the person\'s due reminder shows, and Done writes there', async () => {
    vi.stubEnv('VITE_DEV_FIXTURES', '1')
    const rows = [
      { id: 'r1', body: 'Call Lee', due_at: '2026-12-09T09:00:00Z', done_at: null },
      { id: 'r2', body: 'Later', due_at: '2026-12-12T09:00:00Z', done_at: null },
    ]
    const markReminderDone = (id, at) => { const r = rows.find((x) => x.id === id); if (!r) return false; r.done_at = at; return true }
    installDevFixtures({ assistant: createAssistantFixtures({ userId: 'u', reminders: () => rows, markReminderDone }) })
    const { result } = renderHook(() => useDueReminders({ enabled: true, userId: 'u', now: () => NOW }))
    await waitFor(() => expect(result.current.due.map((r) => r.id)).toEqual(['r1']))
    await act(async () => { await result.current.done('r1') })
    expect(rows[0].done_at).toBe(new Date(NOW).toISOString())
    expect(cloud.touched).toEqual([])
  })

  it('on, but the fixtures failed to load: nothing is read, and the cloud client is not used', async () => {
    vi.stubEnv('VITE_DEV_FIXTURES', '1')
    installDevFixtures({})
    const { result } = renderHook(() => useDueReminders({ enabled: true, userId: 'u', now: () => NOW }))
    await act(async () => {})
    await act(async () => { await result.current.done('r1') })
    expect(result.current.due).toEqual([])
    expect(cloud.touched).toEqual([])
  })

  it('the control: off the fixtures, with no client given, it asks the cloud client', async () => {
    vi.stubEnv('VITE_DEV_FIXTURES', '')
    renderHook(() => useDueReminders({ enabled: true, userId: 'u', now: () => NOW }))
    await act(async () => {})
    expect(cloud.touched).toContain('rpc')
  })
})
