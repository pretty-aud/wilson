/** @vitest-environment jsdom */
// =============================================================================
// RecentActivity.test.jsx — the Pipeline Overview's latest changes (build 5):
// six entries in words with who made each and from where, the thing each
// changed named, the fold remembered per device, and no read while folded.
// Mounted with a stand-in provider and a fake data module that records calls.
// =============================================================================

import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest'
import { render, screen, cleanup, waitFor, fireEvent } from '@testing-library/react'

vi.mock('../../cloud/auth/supabaseClient', () => ({ supabase: {} }))
const rabbit = vi.hoisted(() => ({ current: null }))
vi.mock('../../tools/rabbit_v0.1.0/state/RabbitProvider', () => ({ useRabbit: () => rabbit.current }))
const perms = vi.hoisted(() => ({ current: null }))
vi.mock('../../permissions/usePermissions', () => ({ usePermissions: () => perms.current }))

const { RecentActivity, RECENT_ACTIVITY_FOLD_KEY } = await import('./RecentActivity')

const P1 = '11111111-1111-4111-8111-111111111111'
const C1 = '22222222-2222-4222-8222-222222222222'
const W1 = '33333333-3333-4333-8333-333333333333'

const ROWS = [
  { id: 'h1', entity_type: 'project_payments', entity_id: 'pay1', project_id: P1, action: 'update', via: 'assistant', actor_label: 'Sam', created_at: '2026-12-09T09:04:00Z', diff: { paid_on: { old: null, new: '2026-12-09' } } },
  { id: 'h2', entity_type: 'projects', entity_id: P1, project_id: P1, action: 'update', via: 'assistant_slack', actor_label: 'Lee', created_at: '2026-12-09T09:00:00Z', diff: { sales_stage: { old: 'bidding', new: 'active' } } },
  { id: 'h3', entity_type: 'clients', entity_id: C1, action: 'create', via: 'app', actor_label: 'Dana', created_at: '2026-12-08T15:00:00Z', diff: { new: { name: 'Acme', industry: 'Retail' } } },
  { id: 'h4', entity_type: 'project_notes', entity_id: 'n1', project_id: P1, action: 'update', via: 'scheduled', actor_label: null, actor_user_id: null, created_at: '2026-12-08T09:00:00Z', diff: { body: { old: 'Kickoff done', new: 'Kickoff done\n\nCut due Friday\nSound mix next' }, revision: { old: 3, new: 4 } } },
]

function api(rows = ROWS, kinds = new Map([['n1', 'memory']])) {
  return { listRecentActivity: vi.fn(async () => rows), listNoteKinds: vi.fn(async () => kinds) }
}

beforeEach(() => {
  localStorage.clear()
  rabbit.current = { adapterMode: 'supabase', projectsIndex: { [P1]: { id: P1, title: 'Zenith launch' } } }
  perms.current = { ready: true, role: 'admin', workspaceId: W1, userId: 'u1', can: () => true }
})
afterEach(() => { cleanup(); rabbit.current = null; perms.current = null })

describe('RecentActivity — the latest changes, in words', () => {
  it('reads the company\'s latest six, and names who, from where, what and which thing', async () => {
    const a = api()
    render(<RecentActivity api={a} />)
    await waitFor(() => expect(screen.getByText('WILSON for Sam')).toBeTruthy())
    expect(a.listRecentActivity).toHaveBeenCalledWith(W1, 6)
    expect(screen.getByText('WILSON for Lee (Slack)')).toBeTruthy()
    expect(screen.getByText('Dana')).toBeTruthy()
    expect(screen.getByText('WILSON (scheduled)')).toBeTruthy()
    // The thing each changed: a project from R.A.B.B.I.T.'s list, a client by its snapshot.
    expect(screen.getByText('Zenith launch · payment')).toBeTruthy()
    expect(screen.getByText('Zenith launch · project')).toBeTruthy()
    expect(screen.getByText('Acme · client')).toBeTruthy()
    // Fields in words, not column names; a page's revision is not a line.
    expect(screen.getByText('Paid on:')).toBeTruthy()
    expect(screen.getByText('Stage:')).toBeTruthy()
    expect(screen.queryByText('revision:')).toBeNull()
    // A notes page reads as what was added, never the page twice, and is named by its page.
    expect(screen.getByText('Cut due Friday (+1 more)')).toBeTruthy()
    expect(screen.getByText('Zenith launch · AI memory')).toBeTruthy()
    expect(a.listNoteKinds).toHaveBeenCalledWith(['n1'])
    // No Revert in the Overview's list.
    expect(screen.queryByRole('button', { name: /Revert|Restore|Delete/ })).toBeNull()
  })

  it('a name from the Overview\'s own rows wins', async () => {
    render(<RecentActivity api={api()} nameOf={(e) => (e.entity_type === 'clients' ? 'Acme Studios' : null)} />)
    await waitFor(() => expect(screen.getByText('Acme Studios · client')).toBeTruthy())
  })

  it('loading until the first answer, never "nothing changed"; then an empty answer says so in its own words', async () => {
    let answer
    const a = { listRecentActivity: vi.fn(() => new Promise((r) => { answer = r })), listNoteKinds: vi.fn(async () => new Map()) }
    render(<RecentActivity api={a} />)
    expect(screen.getByRole('status', { name: 'Loading history' })).toBeTruthy()
    expect(screen.queryByText('No changes you can see in the last 90 days.')).toBeNull()
    await waitFor(() => expect(a.listRecentActivity).toHaveBeenCalledWith(W1, 6))
    answer([])
    await waitFor(() => expect(screen.getByText('No changes you can see in the last 90 days.')).toBeTruthy())
  })

  it('no company yet (permissions still loading): loading, and nothing asked', async () => {
    perms.current = { ready: false, role: null, workspaceId: null, userId: null, can: () => false }
    const a = api()
    render(<RecentActivity api={a} />)
    await new Promise((r) => setTimeout(r, 20))
    expect(screen.getByRole('status', { name: 'Loading history' })).toBeTruthy()
    expect(a.listRecentActivity).not.toHaveBeenCalled()
  })

  it('a failed read says what failed', async () => {
    const a = { listRecentActivity: vi.fn(async () => { throw new Error('Could not reach the database, so the request was not sent.') }) }
    render(<RecentActivity api={a} />)
    await waitFor(() => expect(screen.getByText(/Could not load history: Could not reach the database/)).toBeTruthy())
  })

  it('folds, remembers it on this device, and reads nothing while folded', async () => {
    const a = api()
    const { unmount } = render(<RecentActivity api={a} />)
    await waitFor(() => expect(screen.getByText('WILSON for Sam')).toBeTruthy())
    fireEvent.click(screen.getByRole('button', { name: 'Hide recent activity' }))
    expect(localStorage.getItem(RECENT_ACTIVITY_FOLD_KEY)).toBe('1')
    expect(screen.queryByText('WILSON for Sam')).toBeNull()
    unmount()
    const b = api()
    render(<RecentActivity api={b} />)
    expect(screen.getByRole('button', { name: 'Show recent activity' }).getAttribute('aria-expanded')).toBe('false')
    await new Promise((r) => setTimeout(r, 20))
    expect(b.listRecentActivity).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', { name: 'Show recent activity' }))
    await waitFor(() => expect(b.listRecentActivity).toHaveBeenCalledTimes(1))
    expect(localStorage.getItem(RECENT_ACTIVITY_FOLD_KEY)).toBeNull()
  })

  it('a new refreshKey reads again', async () => {
    const a = api()
    const { rerender } = render(<RecentActivity api={a} refreshKey={1} />)
    await waitFor(() => expect(a.listRecentActivity).toHaveBeenCalledTimes(1))
    rerender(<RecentActivity api={a} refreshKey={2} />)
    await waitFor(() => expect(a.listRecentActivity).toHaveBeenCalledTimes(2))
  })
})
