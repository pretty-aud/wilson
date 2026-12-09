/** @vitest-environment jsdom */
// =============================================================================
// ItemNotesTabs.test.jsx — only the tabs a person may read are drawn, and
// nothing is asked for the others (build 5; her answers Q1 and Q7). The
// in-memory store records every call, so "no request" is read off it.
//
//   a project:  Notes and AI memory for its money audience (an admin, or the
//               project's manager), asked of the database first; My notes for
//               everyone; History for company admins and managers and the
//               money audience
//   a client:   Notes for admins and its projects' managers, AI memory for
//               admins, History for admins; no My notes
// =============================================================================

import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest'
import { render, screen, cleanup, waitFor, fireEvent } from '@testing-library/react'

vi.mock('../../cloud/auth/supabaseClient', () => ({ supabase: {} }))
const rabbit = vi.hoisted(() => ({ current: null }))
vi.mock('../../tools/rabbit_v0.1.0/state/RabbitProvider', () => ({ useRabbit: () => rabbit.current }))
const perms = vi.hoisted(() => ({ current: null }))
vi.mock('../../permissions/usePermissions', () => ({ usePermissions: () => perms.current }))
const roster = vi.hoisted(() => ({ current: null }))
vi.mock('../../components/TeamMembers/useWorkspaceMembers', () => ({
  useWorkspaceMembers: () => roster.current ?? ({ members: [{ user_id: 'u-me', display_name: 'Sam' }, { user_id: 'u-lee', display_name: 'Lee' }] }),
}))

const { ItemNotesTabs } = await import('./ItemNotesTabs')
const { createMemoryNotesApi } = await import('./memoryNotesApi')
const { __resetNotesDrafts } = await import('./useNotesPage')

const P = '11111111-1111-4111-8111-111111111111'
const C = '22222222-2222-4222-8222-222222222222'

const who = (role, extra = {}) => ({ ready: true, userId: 'u-me', role, workspaceId: 'w', can: (a) => role !== 'user' && a.startsWith('rabbit.history'), ...extra })
const tabNames = () => screen.queryAllByRole('tab').map((t) => t.textContent)
const settled = () => new Promise((r) => setTimeout(r, 20))
// What a person who may not read the shared pages must never ask for.
const notesReads = (store) => store.calls.filter((c) => (c[0] === 'readPage' && c[1] !== 'company') || c[0] === 'listPageIds')

beforeEach(() => {
  __resetNotesDrafts()
  rabbit.current = { adapterMode: 'supabase', revertHistoryEntry: vi.fn(async () => {}) }
})
afterEach(() => { cleanup(); rabbit.current = null; perms.current = null; roster.current = null })

describe('a project: who gets which tab, and what is asked', () => {
  it('a basic user or a reviewer: My notes only; the notes and the history are never asked for', async () => {
    perms.current = who('user')
    const store = createMemoryNotesApi({ role: 'user', may: { projectNotes: false } })
    render(<ItemNotesTabs kind="project" id={P} api={store.api} />)
    await waitFor(() => expect(store.called()).toContain('readMyPage'))
    await settled()
    expect(tabNames()).toEqual(['My notes'])
    expect(store.called()).toContain('canReadProjectNotes')
    expect(notesReads(store)).toEqual([])
    expect(store.called()).not.toContain('listProjectHistory')
  })

  it('…even when the panel was opened on Notes: it falls to My notes once the database says no', async () => {
    perms.current = who('user')
    const store = createMemoryNotesApi({ role: 'user', may: { projectNotes: false } })
    render(<ItemNotesTabs kind="project" id={P} initialTab="notes" api={store.api} />)
    await waitFor(() => expect(tabNames()).toEqual(['My notes']))
    await settled()
    expect(notesReads(store)).toEqual([])
  })

  it('the project\'s own manager (a basic user in the company): Notes, AI memory and My notes; History is not theirs to read', async () => {
    perms.current = who('user')
    const store = createMemoryNotesApi({ role: 'user', may: { projectNotes: true } })
    store.otherSaves('project', P, 'memory', '2026-12-08: bid sent to Zenith.')
    render(<ItemNotesTabs kind="project" id={P} api={store.api} />)
    await waitFor(() => expect(tabNames()).toEqual(['Notes', 'AI memory', 'My notes']))
    await waitFor(() => expect(store.calls).toContainEqual(['readPage', 'project', P, 'shared']))
    fireEvent.click(screen.getByRole('tab', { name: 'AI memory' }))
    await waitFor(() => expect(screen.getByText('2026-12-08: bid sent to Zenith.')).toBeTruthy())
    expect(screen.queryByRole('textbox')).toBeNull()
    expect(screen.queryByRole('button', { name: 'Edit' })).toBeNull()
    expect(screen.getByText(/^Last updated by Lee, /)).toBeTruthy()
    await settled()
    expect(store.called()).not.toContain('listProjectHistory')
  })

  it('an admin, with no tab asked for: nothing but the question is asked until it is answered, then the first tab opens, no jump', async () => {
    perms.current = who('admin')
    const store = createMemoryNotesApi({ role: 'admin' })
    let answer
    const api = { ...store.api, canReadProjectNotes: (id) => { store.calls.push(['canReadProjectNotes', id]); return new Promise((r) => { answer = r }) } }
    render(<ItemNotesTabs kind="project" id={P} api={api} />)
    await waitFor(() => expect(answer).toBeTypeOf('function'))
    await settled()
    expect(store.called()).toEqual(['canReadProjectNotes'])
    expect(tabNames()).toEqual([])
    answer(true)
    await waitFor(() => expect(screen.getByRole('tab', { name: 'Notes' }).getAttribute('aria-selected')).toBe('true'))
    await settled()
    expect(store.called()).not.toContain('readMyPage')
  })

  it('a company manager who does not manage it: My notes and History; the notes are never asked for', async () => {
    perms.current = who('manager')
    const store = createMemoryNotesApi({ role: 'manager', may: { projectNotes: false } })
    render(<ItemNotesTabs kind="project" id={P} api={store.api} />)
    await waitFor(() => expect(store.called()).toContain('canReadProjectNotes'))
    await settled()
    expect(tabNames()).toEqual(['My notes', 'History'])
    fireEvent.click(screen.getByRole('tab', { name: 'History' }))
    await waitFor(() => expect(store.called()).toContain('listProjectHistory'))
    expect(notesReads(store)).toEqual([])
  })

  it('an admin, opened on My notes: every tab, My notes shown first', async () => {
    perms.current = who('admin')
    const store = createMemoryNotesApi({ role: 'admin' })
    render(<ItemNotesTabs kind="project" id={P} initialTab="mine" api={store.api} />)
    await waitFor(() => expect(tabNames()).toEqual(['Notes', 'AI memory', 'My notes', 'History']))
    expect(screen.getByRole('tab', { name: 'My notes' }).getAttribute('aria-selected')).toBe('true')
  })

  it('an admin whose team list could not be read: another person\'s page is not offered, since whose it is is not known', async () => {
    perms.current = who('admin')
    roster.current = { members: [], loading: false, error: 'The team could not be read.' }
    const store = createMemoryNotesApi({ role: 'admin' })
    store.ownPage(P, 'u-lee', 'Ask about the second camera.')
    render(<ItemNotesTabs kind="project" id={P} initialTab="mine" api={store.api} />)
    const select = await screen.findByRole('combobox', { name: 'Whose notes' })
    await waitFor(() => expect(store.called()).toContain('listPagesForAdmin'))
    await settled()
    expect(select.disabled).toBe(true)
  })

  it('no cloud: one sentence, and nothing is asked at all', async () => {
    perms.current = who('admin')
    rabbit.current = { adapterMode: 'local_server' }
    const store = createMemoryNotesApi()
    render(<ItemNotesTabs kind="project" id={P} api={store.api} />)
    expect(screen.getByText('Notes need the cloud: they are kept in your company\'s workspace.')).toBeTruthy()
    await settled()
    expect(store.calls).toEqual([])
  })

  it('a question that throws, even before it is sent, is a "no": the panel stays, and says what failed', async () => {
    perms.current = who('user')
    const store = createMemoryNotesApi({ role: 'user' })
    const api = { ...store.api, canReadProjectNotes: () => { throw new Error('That project has no valid id.') } }
    render(<ItemNotesTabs kind="project" id="p1" api={api} />)
    await waitFor(() => expect(screen.getByText('Could not ask who may read the notes: That project has no valid id.')).toBeTruthy())
    expect(tabNames()).toEqual(['My notes'])
    expect(notesReads(store)).toEqual([])
  })

  it('permissions still loading: nothing is drawn but the wait, and nothing at all is asked', async () => {
    perms.current = who('admin', { ready: false })
    const store = createMemoryNotesApi()
    render(<ItemNotesTabs kind="project" id={P} initialTab="mine" api={store.api} />)
    await settled()
    expect(store.calls).toEqual([])
    expect(tabNames()).toEqual([])
    expect(screen.getByRole('status', { name: 'Opening notes' })).toBeTruthy()
  })
})

describe('a client: who gets which tab', () => {
  it('an admin: Notes, AI memory, History; a client has no My notes', async () => {
    perms.current = who('admin')
    const store = createMemoryNotesApi({ role: 'admin' })
    render(<ItemNotesTabs kind="client" id={C} api={store.api} />)
    await waitFor(() => expect(tabNames()).toEqual(['Notes', 'AI memory', 'History']))
  })

  it('the manager of one of its projects: Notes only; its AI memory and history are never asked for', async () => {
    perms.current = who('user')
    const store = createMemoryNotesApi({ role: 'user', may: { clientShared: true, clientMemory: false } })
    render(<ItemNotesTabs kind="client" id={C} api={store.api} />)
    await waitFor(() => expect(tabNames()).toEqual(['Notes']))
    await waitFor(() => expect(store.calls).toContainEqual(['readPage', 'client', C, 'shared']))
    await settled()
    expect(store.calls).not.toContainEqual(['readPage', 'client', C, 'memory'])
    expect(store.called()).not.toContain('listClientHistory')
  })
})
