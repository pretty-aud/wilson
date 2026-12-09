/** @vitest-environment jsdom */
// =============================================================================
// MyNotesTab.test.jsx — a person's own page on a project (build 5). The
// standing line is always there, word for word (her answer Q12). The logged
// door is called on an admin's explicit choice of another person, and on
// nothing else: never for one's own page, never by anyone who is not an
// admin, never on opening the tab.
// =============================================================================

import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest'
import { render, screen, cleanup, waitFor, fireEvent } from '@testing-library/react'

vi.mock('../../cloud/auth/supabaseClient', () => ({ supabase: {} }))

const { MyNotesTab, STANDING_LINE } = await import('./MyNotesTab')
const { createMemoryNotesApi } = await import('./memoryNotesApi')
const { __resetNotesDrafts } = await import('./useNotesPage')

const P = '11111111-1111-4111-8111-111111111111'
const NAMES = { 'u-me': 'Sam', 'u-lee': 'Lee', 'u-kim': 'Kim' }
const nameOf = (id) => NAMES[id] || null
const LINE = 'Admins of your company can read this page. Each time one does, it is logged.'
const doorCalls = (store) => store.calls.filter((c) => c[0] === 'readPageAsAdmin')
const settled = () => new Promise((r) => setTimeout(r, 20))

beforeEach(() => { __resetNotesDrafts() })
afterEach(cleanup)

describe('My notes — the standing line', () => {
  it('is her words, exactly', () => {
    expect(STANDING_LINE).toBe(LINE)
  })
  it('is on the page for a basic user, and the page is theirs to write', async () => {
    const store = createMemoryNotesApi({ role: 'user' })
    render(<MyNotesTab projectId={P} perms={{ userId: 'u-me', role: 'user' }} nameOf={nameOf} api={store.api} />)
    expect(screen.getByText(LINE)).toBeTruthy()
    await waitFor(() => expect(screen.getByRole('textbox', { name: 'My notes' })).toBeTruthy())
    fireEvent.change(screen.getByRole('textbox', { name: 'My notes' }), { target: { value: 'Ask Lee about the grade' } })
    fireEvent.blur(screen.getByRole('textbox', { name: 'My notes' }))
    await waitFor(() => expect(store.myText(P)).toBe('Ask Lee about the grade'))
    expect(store.called()).toContain('saveMyPage')
    expect(store.called()).not.toContain('savePage')
  })
})

describe('My notes — the door', () => {
  it('a basic user: no "Whose notes", and neither the list nor the door is ever called', async () => {
    const store = createMemoryNotesApi({ role: 'user' })
    render(<MyNotesTab projectId={P} perms={{ userId: 'u-me', role: 'user' }} nameOf={nameOf} api={store.api} />)
    await waitFor(() => expect(store.called()).toContain('readMyPage'))
    await settled()
    expect(screen.queryByRole('combobox', { name: 'Whose notes' })).toBeNull()
    expect(store.called()).not.toContain('listPagesForAdmin')
    expect(doorCalls(store)).toEqual([])
  })

  it('a company manager is not an admin: no choice, no door', async () => {
    const store = createMemoryNotesApi({ role: 'manager' })
    render(<MyNotesTab projectId={P} perms={{ userId: 'u-me', role: 'manager' }} nameOf={nameOf} api={store.api} />)
    await waitFor(() => expect(store.called()).toContain('readMyPage'))
    await settled()
    expect(screen.queryByRole('combobox', { name: 'Whose notes' })).toBeNull()
    expect(doorCalls(store)).toEqual([])
  })

  it('an admin: opening the tab reads their own page the ordinary way and lists who else keeps one, with no door', async () => {
    const store = createMemoryNotesApi({ role: 'admin' })
    store.ownPage(P, 'u-lee', 'Lee: rough cut notes')
    store.ownPage(P, 'u-me', 'Sam: my own')
    render(<MyNotesTab projectId={P} perms={{ userId: 'u-me', role: 'admin' }} nameOf={nameOf} api={store.api} />)
    await waitFor(() => expect(screen.getByText('Sam: my own')).toBeTruthy())
    await waitFor(() => expect(store.called()).toContain('listPagesForAdmin'))
    const select = screen.getByRole('combobox', { name: 'Whose notes' })
    // Their own page is not among the choices: it is "My notes".
    expect([...select.options].map((o) => o.textContent)).toEqual(['My notes', 'Lee'])
    expect(doorCalls(store)).toEqual([])
    expect(store.doorLog).toEqual([])
  })

  it('choosing a person in the list only chooses: arrow keys through every name open nobody\'s page', async () => {
    const store = createMemoryNotesApi({ role: 'admin' })
    store.ownPage(P, 'u-lee', 'Lee: rough cut notes')
    store.ownPage(P, 'u-kim', 'Kim: lens list')
    render(<MyNotesTab projectId={P} perms={{ userId: 'u-me', role: 'admin' }} nameOf={nameOf} api={store.api} />)
    await waitFor(() => expect(screen.getByRole('combobox', { name: 'Whose notes' }).disabled).toBe(false))
    const select = screen.getByRole('combobox', { name: 'Whose notes' })
    fireEvent.change(select, { target: { value: 'u-lee' } })
    fireEvent.change(select, { target: { value: 'u-kim' } })
    fireEvent.change(select, { target: { value: 'u-lee' } })
    await settled()
    expect(doorCalls(store)).toEqual([])
    expect(store.doorLog).toEqual([])
    expect(screen.queryByText('Lee: rough cut notes')).toBeNull()
    expect(screen.getByRole('button', { name: 'Read this page' })).toBeTruthy()
  })

  it('names not known yet: the list waits, so an admin never opens a page whose owner they cannot see', async () => {
    const store = createMemoryNotesApi({ role: 'admin' })
    store.ownPage(P, 'u-lee', 'Lee: rough cut notes')
    render(<MyNotesTab projectId={P} perms={{ userId: 'u-me', role: 'admin' }} nameOf={() => null} namesReady={false} api={store.api} />)
    await waitFor(() => expect(store.called()).toContain('listPagesForAdmin'))
    await settled()
    expect(screen.getByRole('combobox', { name: 'Whose notes' }).disabled).toBe(true)
  })

  it('"Read this page" calls the door once, logs it, and shows that page read only', async () => {
    const store = createMemoryNotesApi({ role: 'admin' })
    store.ownPage(P, 'u-lee', 'Lee: rough cut notes')
    render(<MyNotesTab projectId={P} perms={{ userId: 'u-me', role: 'admin' }} nameOf={nameOf} api={store.api} />)
    await waitFor(() => expect(screen.getByRole('combobox', { name: 'Whose notes' }).disabled).toBe(false))
    fireEvent.change(screen.getByRole('combobox', { name: 'Whose notes' }), { target: { value: 'u-lee' } })
    fireEvent.click(screen.getByRole('button', { name: 'Read this page' }))
    await waitFor(() => expect(screen.getByText('Lee: rough cut notes')).toBeTruthy())
    expect(doorCalls(store)).toEqual([['readPageAsAdmin', P, 'u-lee']])
    expect(screen.queryByRole('button', { name: 'Read this page' })).toBeNull()
    expect(store.doorLog).toEqual([{ projectId: P, owner: 'u-lee', by: 'u-me' }])
    expect(screen.getByText("You are reading Lee's page. Your reading is in the company log.")).toBeTruthy()
    expect(screen.getByText(LINE)).toBeTruthy()
    expect(screen.queryByRole('textbox')).toBeNull()
    // Back to their own page: the ordinary read, and no second door.
    fireEvent.change(screen.getByRole('combobox', { name: 'Whose notes' }), { target: { value: '' } })
    await waitFor(() => expect(screen.getByRole('textbox', { name: 'My notes' })).toBeTruthy())
    expect(doorCalls(store)).toHaveLength(1)
  })

  it('nobody else keeps a page: the choice says so and offers nothing', async () => {
    const store = createMemoryNotesApi({ role: 'admin' })
    render(<MyNotesTab projectId={P} perms={{ userId: 'u-me', role: 'admin' }} nameOf={nameOf} api={store.api} />)
    await waitFor(() => expect(screen.getByText('Nobody else keeps a page on this project.')).toBeTruthy())
    expect(screen.getByRole('combobox', { name: 'Whose notes' }).disabled).toBe(true)
  })
})
