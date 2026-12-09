/** @vitest-environment jsdom */
// =============================================================================
// notesWiring.test.jsx — the notes pieces are mounted where her plan puts
// them, not only built (build 5; "a feature with no caller has no symptom"):
// the "My notes" card on R.A.B.B.I.T.'s Summary and the "Notes" button on its
// Control panel open the project's notes panel, and Resources > Projects
// passes its detail panel a "Notes" only where notes can be kept. Read from
// the callers' own source with comments taken out, so a comment cannot pass
// for a mount; and the card and the company page, drawn.
// =============================================================================

import { describe, it, expect, afterEach, vi } from 'vitest'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { dirname, resolve } from 'node:path'
import { render, screen, cleanup, fireEvent, waitFor } from '@testing-library/react'

vi.mock('../../cloud/auth/supabaseClient', () => ({ supabase: {} }))
const rabbit = vi.hoisted(() => ({ current: null }))
vi.mock('../../tools/rabbit_v0.1.0/state/RabbitProvider', () => ({ useRabbit: () => rabbit.current }))
const perms = vi.hoisted(() => ({ current: null }))
vi.mock('../../permissions/usePermissions', () => ({ usePermissions: () => perms.current }))

const here = dirname(fileURLToPath(import.meta.url))
const read = (rel) => readFileSync(resolve(here, rel), 'utf8').replace(/\r\n/g, '\n')
// JSX comments, block comments, then whole-line comments: what is left is code.
const code = (src) => src
  .replace(/\{\/\*[\s\S]*?\*\/\}/g, '')
  .replace(/\/\*[\s\S]*?\*\//g, '')
  .replace(/^\s*\/\/.*$/gm, '')
const squash = (s) => s.replace(/\s+/g, ' ')

const summary = squash(code(read('../../tools/rabbit_v0.1.0/views/ProjectSummaryView.jsx')))
const projectsPage = squash(code(read('../../components/Projects/ProjectsPage.jsx')))
const notesSlot = squash(code(read('../panels/NotesSlot.jsx')))
const pane = squash(code(read('../PipelinePane.jsx')))
const assistantSection = squash(code(read('../../components/AdminTerminal/AssistantSection.jsx')))

afterEach(() => { cleanup(); rabbit.current = null; perms.current = null })

describe('where the notes are mounted', () => {
  it('Summary: the My notes card opens the panel on My notes', () => {
    expect(summary).toContain("<Card title=\"My notes\" icon={NotebookPen}> <MyNotesCard onOpen={() => setNotesTab('mine')} /> </Card>")
  })
  it('the Control panel: "Notes" opens the panel on Notes, drawn only where notes can be kept', () => {
    expect(summary).toMatch(/\{notesHere\(ctx, perms\) && \( <Button variant="secondary" size="sm" Icon=\{NotebookPen\} onClick=\{\(\) => setNotesTab\('notes'\)\}> Notes <\/Button> \)\}/)
  })
  it('Summary draws the panel, loaded on first use, for the open project and the tab asked for', () => {
    expect(summary).toMatch(/\{notesTab && \( <LazyPart load=\{loadNotesPanel\} title="Notes" waiting="Opening notes…"> \{\(\{ NotesPanel \}\) => \( <NotesPanel id=\{project\.id\} name=\{project\.title\} initialTab=\{notesTab\} onClose=\{\(\) => setNotesTab\(null\)\} \/> \)\} <\/LazyPart> \)\}/)
    // A switch of project shuts it.
    expect(summary).toContain('useEffect(() => { setNotesTab(null) }, [project?.id])')
  })
  it('Resources > Projects: "Notes" is passed only where notes can be kept, and opens the panel for that project', () => {
    expect(projectsPage).toContain('onOpenNotes={notesHere(ctx, perms) ? () => setNotesFor({ id: activeProject.id, title: activeProject.title }) : null}')
    expect(projectsPage).toMatch(/\{notesFor\?\.id === activeProject\.id && \( <LazyPart load=\{loadNotesPanel\}[^>]*> \{\(\{ NotesPanel \}\) => <NotesPanel id=\{notesFor\.id\} name=\{notesFor\.title\} onClose=\{\(\) => setNotesFor\(null\)\} \/>\}/)
  })
  it('the Pipeline\'s client and project panels: the tabs in build 3\'s slot, refreshed by the page\'s own live number', () => {
    expect(notesSlot).toContain("<ItemNotesTabs key={`${kind}:${id}`} kind={kind} id={id} live={(kind === 'project' ? live.project_notes : live.client_notes) || 0} />")
    expect(notesSlot).toContain('const live = usePipelineLive()')
  })
  it('the Pipeline pane: "Company notes" in its bar', () => {
    expect(pane).toContain('<div className="ml-auto"><CompanyNotesButton /></div>')
  })
  it('the Admin terminal\'s Assistant section: the company page in its card, without a second description', () => {
    expect(assistantSection).toMatch(/<Card title="Company notes"> <p className="at-card-desc">[^<]*<\/p> <CompanyNotes describe=\{false\} nameOf=\{[^}]*\}[^>]*\/> <\/Card>/)
  })
  // A first import of the panel's whole tree: slow on a loaded machine, so it has room.
  it('the loader brings the panel', async () => {
    const { loadNotesPanel } = await import('./notesHere')
    const loaded = await loadNotesPanel()
    expect(typeof loaded.NotesPanel).toBe('function')
  }, 30000)
  it('CONTROL: a mount left in a comment is no mount', () => {
    const commented = squash(code("{/* <MyNotesCard onOpen={() => setNotesTab('mine')} /> */}\n// <MyNotesCard onOpen={() => setNotesTab('mine')} />"))
    expect(commented).not.toContain('<MyNotesCard')
  })
})

describe('the My notes card', () => {
  it('on the cloud: one line and "Open my notes", which opens', async () => {
    rabbit.current = { adapterMode: 'supabase' }
    perms.current = { ready: true, userId: 'u-me', role: 'user' }
    const { MyNotesCard } = await import('./MyNotesCard')
    const onOpen = vi.fn()
    render(<MyNotesCard onOpen={onOpen} />)
    fireEvent.click(screen.getByRole('button', { name: 'Open my notes' }))
    expect(onOpen).toHaveBeenCalledTimes(1)
  })
  it('a project kept on this computer: one sentence, no button', async () => {
    rabbit.current = { adapterMode: 'local_server' }
    perms.current = { ready: true, userId: null, role: null }
    const { MyNotesCard } = await import('./MyNotesCard')
    render(<MyNotesCard onOpen={() => {}} />)
    expect(screen.getByText('Notes need the cloud: they are kept in your company\'s workspace.')).toBeTruthy()
    expect(screen.queryByRole('button')).toBeNull()
  })
})

describe('company notes (her answer Q9: admins and company managers)', () => {
  const W = '33333333-3333-4333-8333-333333333333'
  it('a basic user: no button, no page, nothing asked', async () => {
    rabbit.current = { adapterMode: 'supabase' }
    perms.current = { ready: true, userId: 'u-me', role: 'user', workspaceId: W }
    const { CompanyNotes, CompanyNotesButton } = await import('./CompanyNotes')
    const { createMemoryNotesApi } = await import('./memoryNotesApi')
    const store = createMemoryNotesApi({ role: 'user' })
    const { container } = render(<><CompanyNotesButton api={store.api} /><CompanyNotes api={store.api} /></>)
    expect(container.textContent).toBe('')
    expect(store.calls).toEqual([])
  })
  it('a company manager: "Company notes" opens the company\'s page, which they can write', async () => {
    rabbit.current = { adapterMode: 'supabase' }
    perms.current = { ready: true, userId: 'u-me', role: 'manager', workspaceId: W }
    const { CompanyNotesButton } = await import('./CompanyNotes')
    const { createMemoryNotesApi } = await import('./memoryNotesApi')
    const store = createMemoryNotesApi({ role: 'manager' })
    render(<CompanyNotesButton api={store.api} />)
    fireEvent.click(screen.getByRole('button', { name: 'Company notes' }))
    await waitFor(() => expect(screen.getByRole('textbox', { name: 'Company notes' })).toBeTruthy())
    expect(store.calls).toContainEqual(['readPage', 'company', W, null])
    fireEvent.change(screen.getByRole('textbox', { name: 'Company notes' }), { target: { value: 'We bid in USD and GBP.' } })
    fireEvent.blur(screen.getByRole('textbox', { name: 'Company notes' }))
    await waitFor(() => expect(store.pageText('company', W)).toBe('We bid in USD and GBP.'))
  })
})
