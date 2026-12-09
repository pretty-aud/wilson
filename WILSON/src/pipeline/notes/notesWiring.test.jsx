/** @vitest-environment jsdom */
// =============================================================================
// notesWiring.test.jsx — the notes pieces are mounted where her plan puts
// them, not only built (build 5; "a feature with no caller has no symptom"),
// and the panels behave: the "My notes" card on R.A.B.B.I.T.'s Summary and the
// "Notes" buttons open the project's panel, only for that project; the
// Pipeline's panels carry the tabs; "Company notes" is one of the pane's
// panels; the Admin terminal's card carries the company page. The mounts are
// read from the callers' own source with comments taken out, so a comment
// cannot pass for a mount; the panels are drawn.
// =============================================================================

import { describe, it, expect, afterEach, vi } from 'vitest'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { dirname, resolve } from 'node:path'
import { useState } from 'react'
import { render, screen, cleanup, fireEvent, waitFor } from '@testing-library/react'

vi.mock('../../cloud/auth/supabaseClient', () => ({ supabase: {} }))
const rabbit = vi.hoisted(() => ({ current: null }))
vi.mock('../../tools/rabbit_v0.1.0/state/RabbitProvider', () => ({ useRabbit: () => rabbit.current }))
const perms = vi.hoisted(() => ({ current: null }))
vi.mock('../../permissions/usePermissions', () => ({ usePermissions: () => perms.current }))
vi.mock('../../components/TeamMembers/useWorkspaceMembers', () => ({
  useWorkspaceMembers: () => ({ members: [{ user_id: 'u-me', display_name: 'Sam' }], loading: false }),
}))

// Imported here, outside any test's time: their trees are large.
const { NotesPanel, CompanyNotesPanel, CompanyNotesButton } = await import('./NotesPanel')
const { CompanyNotes } = await import('./CompanyNotes')
const { MyNotesCard } = await import('./MyNotesCard')
const { createMemoryNotesApi } = await import('./memoryNotesApi')
const { __resetNotesDrafts } = await import('./useNotesPage')
await import('./ItemNotesTabs')

const here = dirname(fileURLToPath(import.meta.url))
const read = (rel) => readFileSync(resolve(here, rel), 'utf8').replace(/\r\n/g, '\n')
// JSX comments, block comments, then `//` comments that start a line or
// follow a space (an address's `://` is code): what is left is code.
const code = (src) => src
  .replace(/\{\/\*[\s\S]*?\*\/\}/g, '')
  .replace(/\/\*[\s\S]*?\*\//g, '')
  .replace(/(^|\s)\/\/[^\n]*/gm, '$1')
const squash = (s) => s.replace(/\s+/g, ' ')

const summary = squash(code(read('../../tools/rabbit_v0.1.0/views/ProjectSummaryView.jsx')))
const projectsPage = squash(code(read('../../components/Projects/ProjectsPage.jsx')))
const notesSlot = squash(code(read('../panels/NotesSlot.jsx')))
const pane = squash(code(read('../PipelinePane.jsx')))
const assistantSection = squash(code(read('../../components/AdminTerminal/AssistantSection.jsx')))

const P = '11111111-1111-4111-8111-111111111111'
const W = '33333333-3333-4333-8333-333333333333'

afterEach(() => { cleanup(); __resetNotesDrafts(); rabbit.current = null; perms.current = null })

describe('where the notes are mounted', () => {
  it('Summary: the My notes card and the Control panel\'s "Notes" open the panel on their own tab', () => {
    expect(summary).toContain("<Card title=\"My notes\" icon={NotebookPen}> <MyNotesCard onOpen={() => openNotes('mine')} /> </Card>")
    expect(summary).toMatch(/\{notesHere\(ctx, perms\) && \( <Button variant="secondary" size="sm" Icon=\{NotebookPen\} onClick=\{\(\) => openNotes\('notes'\)\}> Notes <\/Button> \)\}/)
    expect(summary).toContain('const openNotes = (tab) => setNotesFor((p) => ({ projectId: project?.id, tab, seq: (p?.seq ?? 0) + 1 }))')
  })
  it('Summary draws the panel only for the project it opened for, and shuts it when another opens', () => {
    expect(summary).toContain('{notesFor?.projectId === project.id && ( <NotesPanel id={project.id} name={project.title} initialTab={notesFor.tab} openKey={notesFor.seq} onClose={() => setNotesFor(null)} /> )}')
    expect(summary).toContain('useEffect(() => { setNotesFor(null) }, [project?.id])')
  })
  it('Resources > Projects: "Notes" only where notes can be kept, the panel for the open project with its current name, shut on delete', () => {
    expect(projectsPage).toContain('onOpenNotes={notesHere(ctx, perms) ? () => setNotesFor(activeProject.id) : null}')
    expect(projectsPage).toContain('{notesFor === activeProject.id && ( <NotesPanel id={activeProject.id} name={activeProject.title} onClose={() => setNotesFor(null)} /> )}')
    expect(projectsPage).toContain('if (notesFor === id) setNotesFor(null)')
  })
  it('the Pipeline\'s client and project panels: the tabs in build 3\'s slot, refreshed by the page\'s own live number', () => {
    expect(notesSlot).toContain("<ItemNotesTabs key={`${kind}:${id}`} kind={kind} id={id} live={(kind === 'project' ? live.project_notes : live.client_notes) || 0} />")
    expect(notesSlot).toContain('const live = usePipelineLive()')
  })
  it('the Pipeline pane: "Company notes" in its bar opens one of its panels', () => {
    // (Build 3: the opener is remembered for focus, and a hidden pane's panel
    // has no close, so an Escape on another page leaves it open.)
    expect(pane).toContain("<div className=\"ml-auto\"><CompanyNotesButton onOpen={() => { rememberOpener(); setPanel({ kind: 'company' }) }} /></div>")
    expect(pane).toContain("{panel?.kind === 'company' && <CompanyNotesPanel onClose={onClose} />}")
    expect(pane).toContain('const onClose = shown ? closePanel : undefined')
  })
  it('the Admin terminal\'s Assistant section: the company page in its card, loaded on first draw, without a second description', () => {
    expect(assistantSection).toMatch(/<Card title="Company notes"> <p className="at-card-desc">[^<]*<\/p> \{opened && \( <LazyPart load=\{loadCompanyNotes\} title="Company notes" waiting="Opening notes…"> \{\(\{ CompanyNotes \}\) => \( <CompanyNotes describe=\{false\} nameOf=\{[^}]*\}[^>]*\/> \)\} <\/LazyPart> \)\} <\/Card>/)
    // Loaded on the section's first opening, as every card there.
    expect(assistantSection).toContain('const [opened, setOpened] = useState(!!isActive)')
    expect(assistantSection).toContain('if (isActive && !opened) setOpened(true)')
    // The project loading again shuts the panel; it is never reopened on its own.
    expect(summary).toContain('useEffect(() => { if (loading) setNotesFor(null) }, [loading])')
    expect(assistantSection).toContain("const loadCompanyNotes = () => import('../../pipeline/notes/CompanyNotes')")
  })
  it('CONTROL: a mount left in a comment is no mount, whether a JSX, block, whole-line or trailing one', () => {
    const commented = squash(code([
      "{/* <MyNotesCard onOpen={() => openNotes('mine')} /> */}",
      "// <MyNotesCard onOpen={() => openNotes('mine')} />",
      "/* <MyNotesCard onOpen={() => openNotes('mine')} /> */",
      "const x = 1 // <MyNotesCard onOpen={() => openNotes('mine')} />",
      "const url = 'https://example.com/x'",
    ].join('\n')))
    expect(commented).not.toContain('<MyNotesCard')
    expect(commented).toContain("'https://example.com/x'")
  })
})

// An opener and the panel it opens, as Summary does.
function Opener({ api, initialTab }) {
  const [open, setOpen] = useState(null)
  return (
    <>
      <button type="button" onClick={() => setOpen((n) => (n ?? 0) + 1)}>Open my notes</button>
      {open != null && <NotesPanel id={P} name="Zenith launch" initialTab={initialTab} openKey={open} onClose={() => setOpen(null)} api={api} />}
    </>
  )
}

describe('the project\'s notes panel', () => {
  it('opens on the tab asked for, takes focus to its Close, shuts on Escape and gives focus back to its opener', async () => {
    rabbit.current = { adapterMode: 'supabase' }
    perms.current = { ready: true, userId: 'u-me', role: 'admin', workspaceId: W, can: () => true }
    const store = createMemoryNotesApi({ role: 'admin' })
    render(<Opener api={store.api} initialTab="mine" />)
    const opener = screen.getByRole('button', { name: 'Open my notes' })
    opener.focus()
    fireEvent.click(opener)
    const close = await screen.findByRole('button', { name: 'Close' })
    expect(document.activeElement).toBe(close)
    expect(screen.getByRole('complementary', { name: 'Notes: Zenith launch' })).toBeTruthy()
    await waitFor(() => expect(screen.getByRole('tab', { name: 'My notes' }).getAttribute('aria-selected')).toBe('true'))
    fireEvent.keyDown(window, { key: 'Escape' })
    await waitFor(() => expect(screen.queryByRole('complementary')).toBeNull())
    expect(document.activeElement).toBe(opener)
  })

  it('pressed again from another opener, it shows that opener\'s tab', async () => {
    rabbit.current = { adapterMode: 'supabase' }
    perms.current = { ready: true, userId: 'u-me', role: 'admin', workspaceId: W, can: () => true }
    const store = createMemoryNotesApi({ role: 'admin' })
    const { rerender } = render(<Opener api={store.api} initialTab="notes" />)
    fireEvent.click(screen.getByRole('button', { name: 'Open my notes' }))
    await waitFor(() => expect(screen.getByRole('tab', { name: 'Notes' }).getAttribute('aria-selected')).toBe('true'))
    fireEvent.click(screen.getByRole('tab', { name: 'History' }))
    rerender(<Opener api={store.api} initialTab="mine" />)
    fireEvent.click(screen.getByRole('button', { name: 'Open my notes' }))
    await waitFor(() => expect(screen.getByRole('tab', { name: 'My notes' }).getAttribute('aria-selected')).toBe('true'))
  })
})

describe('the My notes card', () => {
  it('on the cloud: one line and "Open my notes", which opens', () => {
    rabbit.current = { adapterMode: 'supabase' }
    perms.current = { ready: true, userId: 'u-me', role: 'user' }
    const onOpen = vi.fn()
    render(<MyNotesCard onOpen={onOpen} />)
    fireEvent.click(screen.getByRole('button', { name: 'Open my notes' }))
    expect(onOpen).toHaveBeenCalledTimes(1)
  })
  it('a project kept on this computer: one sentence, no button', () => {
    rabbit.current = { adapterMode: 'local_server' }
    perms.current = { ready: true, userId: null, role: null }
    render(<MyNotesCard onOpen={() => {}} />)
    expect(screen.getByText('Notes need the cloud: they are kept in your company\'s workspace.')).toBeTruthy()
    expect(screen.queryByRole('button')).toBeNull()
  })
})

describe('company notes (her answer Q9: admins and company managers; asked of the database first)', () => {
  it('a basic user: no button, no page, nothing asked', async () => {
    rabbit.current = { adapterMode: 'supabase' }
    perms.current = { ready: true, userId: 'u-me', role: 'user', workspaceId: W }
    const store = createMemoryNotesApi({ role: 'user' })
    const { container } = render(<><CompanyNotesButton onOpen={() => {}} /><CompanyNotes api={store.api} /></>)
    await new Promise((r) => setTimeout(r, 20))
    expect(container.textContent).toBe('')
    expect(store.calls).toEqual([])
  })
  it('with no names from its caller (the Pipeline pane), the page names who saved it from the company\'s team list', async () => {
    rabbit.current = { adapterMode: 'supabase' }
    perms.current = { ready: true, userId: 'u-me', role: 'admin', workspaceId: W }
    const store = createMemoryNotesApi({ role: 'admin' })
    store.otherSaves('company', W, 'shared', 'We bid in the project\'s own currency.', 'u-me')
    render(<CompanyNotes api={store.api} />)
    await waitFor(() => expect(screen.getByText(/^Saved by Sam/)).toBeTruthy())
  })

  it('another company chosen under an open page: its page is read only once the database answers for it', async () => {
    rabbit.current = { adapterMode: 'supabase' }
    perms.current = { ready: true, userId: 'u-me', role: 'admin', workspaceId: W }
    const store = createMemoryNotesApi({ role: 'admin' })
    const W2 = '44444444-4444-4444-8444-444444444444'
    let answer = null
    const api = {
      ...store.api,
      canKeepCompanyNotes: vi.fn((ws) => (ws === W ? Promise.resolve(true) : new Promise((r) => { answer = r }))),
      readPage: vi.fn((args) => store.api.readPage(args)),
    }
    const view = render(<CompanyNotes api={api} />)
    await waitFor(() => expect(api.readPage).toHaveBeenCalledWith({ page: 'company', id: W }))
    perms.current = { ...perms.current, workspaceId: W2 }
    view.rerender(<CompanyNotes api={api} />)
    await waitFor(() => expect(api.canKeepCompanyNotes).toHaveBeenCalledWith(W2))
    await new Promise((r) => setTimeout(r, 20))
    expect(api.readPage).not.toHaveBeenCalledWith({ page: 'company', id: W2 })
    answer(true)
    await waitFor(() => expect(api.readPage).toHaveBeenCalledWith({ page: 'company', id: W2 }))
  })

  it('a company manager the database agrees is one: the page, which they can write', async () => {
    rabbit.current = { adapterMode: 'supabase' }
    perms.current = { ready: true, userId: 'u-me', role: 'manager', workspaceId: W }
    const store = createMemoryNotesApi({ role: 'manager' })
    const onOpen = vi.fn()
    render(<CompanyNotesButton onOpen={onOpen} />)
    fireEvent.click(screen.getByRole('button', { name: 'Company notes' }))
    expect(onOpen).toHaveBeenCalledTimes(1)
    cleanup()
    render(<CompanyNotesPanel api={store.api} onClose={() => {}} />)
    await waitFor(() => expect(screen.getByRole('textbox', { name: 'Company notes' })).toBeTruthy())
    expect(store.called().slice(0, 2)).toEqual(['canKeepCompanyNotes', 'readPage'])
    fireEvent.change(screen.getByRole('textbox', { name: 'Company notes' }), { target: { value: 'We bid in USD and GBP.' } })
    fireEvent.blur(screen.getByRole('textbox', { name: 'Company notes' }))
    await waitFor(() => expect(store.pageText('company', W)).toBe('We bid in USD and GBP.'))
  })
  it('a manager demoted within the hour (the token says manager, the database no): no page to write in, and the page is never read', async () => {
    rabbit.current = { adapterMode: 'supabase' }
    perms.current = { ready: true, userId: 'u-me', role: 'manager', workspaceId: W }
    const store = createMemoryNotesApi({ role: 'manager', may: { companyNotes: false } })
    render(<CompanyNotes api={store.api} />)
    await waitFor(() => expect(screen.getByText('Only admins and company managers keep the company notes.')).toBeTruthy())
    expect(screen.queryByRole('textbox')).toBeNull()
    expect(store.called()).not.toContain('readPage')
  })
})

describe('the dev fixtures', () => {
  it('name the pages in their history by the ids the store gave them: the AI memory reads as the AI memory', async () => {
    const { createNotesFixtures } = await import('../../dev/fixtures/notesFixtures')
    const members = [{ user_id: 'u-me', app_role: 'admin' }, { user_id: 'u-lee', app_role: 'manager' }, { user_id: 'u-kim', app_role: 'user' }]
    const store = createNotesFixtures({ userId: 'u-me', appRole: 'admin', projectId: P, workspaceId: W, members })
    const kinds = await store.api.listPageIds({ page: 'project', id: P })
    const pages = (await store.api.listProjectHistory(P)).filter((h) => h.entity_type === 'project_notes')
    expect(pages.map((h) => kinds.get(h.entity_id))).toEqual(['shared', 'memory'])
  })
})
