/** @vitest-environment jsdom */
// =============================================================================
// HistoryTab.test.jsx — a project's or client's History (build 5): exactly
// the rows the database returned, in words, with who and from where; a row
// the server does not return is simply not there (no cache, no second read);
// Revert where this person may take the change back, carried out as a plan
// (historyRevert.js) or through R.A.B.B.I.T.'s own revert, then read again.
// =============================================================================

import { describe, it, expect, afterEach, vi } from 'vitest'
import { render, screen, cleanup, waitFor, fireEvent } from '@testing-library/react'

vi.mock('../../cloud/auth/supabaseClient', () => ({ supabase: {} }))
vi.mock('../../tools/rabbit_v0.1.0/state/RabbitProvider', () => ({ useRabbit: () => null }))
vi.mock('../../permissions/usePermissions', () => ({ usePermissions: () => ({ can: () => true }) }))

const { HistoryTab } = await import('./HistoryTab')

const P = '11111111-1111-4111-8111-111111111111'
const C = '22222222-2222-4222-8222-222222222222'

const PAYMENT = { id: 'h1', entity_type: 'project_payments', entity_id: 'pay1', project_id: P, action: 'update', via: 'app', actor_label: 'Sam', created_at: '2026-12-09T09:04:00Z', diff: { amount: { old: 1000, new: 1200 } } }
const NOTES = { id: 'h2', entity_type: 'project_notes', entity_id: 'n1', project_id: P, action: 'update', via: 'assistant', actor_label: 'Lee', created_at: '2026-12-09T09:00:00Z', diff: { body: { old: 'a', new: 'a\nCut due Friday' }, revision: { old: 1, new: 2 } } }
const TITLE = { id: 'h3', entity_type: 'projects', entity_id: P, project_id: P, action: 'update', via: 'app', actor_label: 'Kim', created_at: '2026-12-08T09:00:00Z', diff: { title: { old: 'Zenith', new: 'Zenith launch' } } }
const STAGE = { id: 'h4', entity_type: 'projects', entity_id: P, project_id: P, action: 'update', via: 'assistant_slack', actor_label: 'Sam', created_at: '2026-12-08T08:00:00Z', diff: { sales_stage: { old: 'bidding', new: 'active' }, title: { old: 'Z', new: 'Zenith' } } }
const CLIENT_MADE = { id: 'h5', entity_type: 'clients', entity_id: C, action: 'create', via: 'app', actor_label: 'Dana', created_at: '2026-12-07T09:00:00Z', diff: { new: { name: 'Acme' } } }

function fakeApi(rows) {
  return {
    listPageIds: vi.fn(async () => new Map([['n1', 'shared']])),
    listProjectHistory: vi.fn(async () => rows),
    listClientHistory: vi.fn(async () => rows),
    listClientLinkIds: vi.fn(async () => []),
    runRevert: vi.fn(async () => ({ changed: true })),
  }
}
const entries = () => [...document.querySelectorAll('.rb-hist-entry')]
const revertIn = (entry) => entry.querySelector('button[title]')

afterEach(cleanup)

describe('HistoryTab — what the database returned, and nothing else', () => {
  it('draws exactly the rows read, in words; a row the server did not return is not there', async () => {
    // The server returned two of the project's rows (the money rows are
    // refused to this person); the screen has no other source.
    const api = fakeApi([TITLE, STAGE])
    render(<HistoryTab kind="project" id={P} perms={{ role: 'manager', can: () => true }} api={api} />)
    await waitFor(() => expect(entries()).toHaveLength(2))
    expect(api.listProjectHistory).toHaveBeenCalledTimes(1)
    expect(api.listProjectHistory).toHaveBeenCalledWith(P)
    expect(screen.queryByText('Amount:')).toBeNull()
    expect(screen.queryByText(/Cut due Friday/)).toBeNull()
    expect(screen.getByText('Kim')).toBeTruthy()
    expect(screen.getByText('WILSON for Sam (Slack)')).toBeTruthy()
    expect(screen.getByText('Stage:')).toBeTruthy()
    // Not a notes reader: the page ids are not asked for.
    expect(api.listPageIds).not.toHaveBeenCalled()
  })

  it('an empty answer is an ordinary one, in its own words', async () => {
    render(<HistoryTab kind="project" id={P} perms={{ role: 'manager', can: () => true }} api={fakeApi([])} />)
    await waitFor(() => expect(screen.getByText('No changes you can see in the last 90 days.')).toBeTruthy())
  })

  it('a notes change reads as what it added, labelled by its page', async () => {
    render(<HistoryTab kind="project" id={P} perms={{ role: 'user', can: () => false }} readsNotes mayChangeDeal api={fakeApi([NOTES])} />)
    await waitFor(() => expect(screen.getByText('Cut due Friday')).toBeTruthy())
    expect(screen.getByText('notes')).toBeTruthy()
    expect(screen.getByText('WILSON for Lee')).toBeTruthy()
  })
})

describe('HistoryTab — taking a change back', () => {
  it('a payment\'s change: its old value written back as a plan, then the history read again', async () => {
    const api = fakeApi([PAYMENT])
    render(<HistoryTab kind="project" id={P} perms={{ role: 'user', can: () => false }} readsNotes mayChangeDeal api={api} />)
    await waitFor(() => expect(entries()).toHaveLength(1))
    const button = revertIn(entries()[0])
    expect(button.getAttribute('title')).toBe('Revert these field changes')
    fireEvent.click(button)
    await waitFor(() => expect(api.runRevert).toHaveBeenCalledWith({ kind: 'patch', table: 'project_payments', id: 'pay1', patch: { amount: 1000 } }))
    await waitFor(() => expect(api.listProjectHistory).toHaveBeenCalledTimes(2))
  })

  it('a notes change: taken out of the page by merge, never by writing an old page over a new one', async () => {
    const api = fakeApi([NOTES])
    render(<HistoryTab kind="project" id={P} perms={{ role: 'user', can: () => false }} readsNotes mayChangeDeal api={api} />)
    await waitFor(() => expect(entries()).toHaveLength(1))
    expect(revertIn(entries()[0]).getAttribute('title')).toBe('Take this change out of the page')
    fireEvent.click(revertIn(entries()[0]))
    await waitFor(() => expect(api.runRevert).toHaveBeenCalledWith({ kind: 'notes', table: 'project_notes', id: 'n1', before: 'a', after: 'a\nCut due Friday' }))
  })

  it('a project row\'s change goes through R.A.B.B.I.T.\'s own revert, for those its rule allows', async () => {
    const rabbitRevert = vi.fn(async () => {})
    render(<HistoryTab kind="project" id={P} perms={{ role: 'manager', can: (a) => a === 'rabbit.history.revert' }} rabbitRevert={rabbitRevert} api={fakeApi([TITLE])} />)
    await waitFor(() => expect(entries()).toHaveLength(1))
    fireEvent.click(revertIn(entries()[0]))
    await waitFor(() => expect(rabbitRevert).toHaveBeenCalledWith(TITLE))
  })

  it('…and for a basic user who manages the project, no Revert on the project row (R.A.B.B.I.T.\'s rule)', async () => {
    render(<HistoryTab kind="project" id={P} perms={{ role: 'user', can: () => false }} readsNotes mayChangeDeal rabbitRevert={vi.fn()} api={fakeApi([TITLE])} />)
    await waitFor(() => expect(entries()).toHaveLength(1))
    expect(revertIn(entries()[0])).toBeNull()
  })

  it('the stage goes straight to the row, the rest through R.A.B.B.I.T.; only for the money audience', async () => {
    const rabbitRevert = vi.fn(async () => {})
    const api = fakeApi([STAGE])
    render(<HistoryTab kind="project" id={P} perms={{ role: 'manager', can: () => true }} mayChangeDeal rabbitRevert={rabbitRevert} api={api} />)
    await waitFor(() => expect(entries()).toHaveLength(1))
    fireEvent.click(revertIn(entries()[0]))
    await waitFor(() => expect(rabbitRevert).toHaveBeenCalledTimes(1))
    expect(api.runRevert).toHaveBeenCalledWith(expect.objectContaining({ kind: 'project-sales', id: P, patch: { sales_stage: 'bidding' } }))
    expect(rabbitRevert.mock.calls[0][0].diff).toEqual({ title: { old: 'Z', new: 'Zenith' } })
    cleanup()
    render(<HistoryTab kind="project" id={P} perms={{ role: 'manager', can: () => true }} mayChangeDeal={false} rabbitRevert={rabbitRevert} api={fakeApi([STAGE])} />)
    await waitFor(() => expect(entries()).toHaveLength(1))
    expect(revertIn(entries()[0])).toBeNull()
  })

  it('a client made: moved to its Trash, offered to an admin only', async () => {
    const api = fakeApi([CLIENT_MADE])
    render(<HistoryTab kind="client" id={C} perms={{ role: 'admin', can: () => true }} readsNotes api={api} />)
    await waitFor(() => expect(entries()).toHaveLength(1))
    expect(api.listClientHistory).toHaveBeenCalledWith(C, ['n1'])
    fireEvent.click(revertIn(entries()[0]))
    await waitFor(() => expect(api.runRevert).toHaveBeenCalledWith({ kind: 'client', fn: 'client_trash', id: C }))
    cleanup()
    render(<HistoryTab kind="client" id={C} perms={{ role: 'manager', can: () => true }} api={fakeApi([CLIENT_MADE])} />)
    await waitFor(() => expect(entries()).toHaveLength(1))
    expect(revertIn(entries()[0])).toBeNull()
  })

  it('a refused revert says why, and the list stays', async () => {
    const api = fakeApi([PAYMENT])
    api.runRevert = vi.fn(async () => { throw new Error('That change could not be taken back: the row is gone, or you may not change it.') })
    render(<HistoryTab kind="project" id={P} perms={{ role: 'user', can: () => false }} readsNotes mayChangeDeal api={api} />)
    await waitFor(() => expect(entries()).toHaveLength(1))
    fireEvent.click(revertIn(entries()[0]))
    await waitFor(() => expect(screen.getByText(/Revert failed: That change could not be taken back/)).toBeTruthy())
    expect(entries()).toHaveLength(1)
  })
})
