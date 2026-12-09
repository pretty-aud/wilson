/** @vitest-environment jsdom */
// =============================================================================
// The Pipeline pane and the rest of the app:
//   * wilson:open-pipeline opens a client's or a project's panel, from
//     openPipeline() or dispatched directly ({ client } / { project }, the chat
//     box's links), the shell noting the request so it waits for the pane;
//   * wilson:open-item says which client or project is on screen, and null
//     when its panel closes or the tab is hidden.
// =============================================================================

import { describe, it, expect, afterEach, vi } from 'vitest'
import { render, cleanup, screen, waitFor, act, fireEvent } from '@testing-library/react'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { dirname, join } from 'node:path'

const perms = vi.hoisted(() => ({ current: null }))
vi.mock('../cloud/auth/supabaseClient', () => ({ supabase: {}, hydrateSupabase: async () => {} }))
vi.mock('../permissions/usePermissions', () => ({ usePermissions: () => perms.current }))
vi.mock('../components/TeamMembers/useWorkspaceMembers', () => ({ useWorkspaceMembers: () => ({ members: [] }), isOwnAvatarUrl: () => false }))
vi.mock('../tools/rabbit_v0.1.0/state/RabbitProvider', () => ({ useRabbit: () => null }))

const { createFakePipelineData } = await import('./data/fakePipelineData')
const { PipelineDataProvider } = await import('./data/PipelineDataContext')
const { default: PipelinePane, OPEN_ITEM } = await import('./PipelinePane')
const { OPEN_PIPELINE, notePipelineRequest, takePendingPipeline } = await import('./openPipeline')

const items = []
const hear = (e) => items.push(e.detail)
afterEach(() => {
  cleanup()
  window.removeEventListener(OPEN_ITEM, hear)
  items.length = 0
  takePendingPipeline()
})

perms.current = { ready: true, role: 'admin', userId: 'u-dana', workspaceId: 'ws-1', can: () => true }
const world = () => createFakePipelineData({
  clients: [{ id: 'c-acme', name: 'Acme' }],
  projects: [{ id: 'p-1', title: 'Spring launch', client_id: 'c-acme', client_name: 'Acme', sales_stage: null }],
})
// What the shell does with the event (App.jsx), then the event itself.
const askFromChat = (detail) => act(() => {
  notePipelineRequest(detail)
  window.dispatchEvent(new CustomEvent(OPEN_PIPELINE, { detail }))
})

describe('wilson:open-pipeline opens a panel, however it was sent', () => {
  it('{ client }: the client\'s panel', async () => {
    render(<PipelineDataProvider value={world()}><PipelinePane shown /></PipelineDataProvider>)
    await askFromChat({ client: 'c-acme' })
    await screen.findByRole('complementary', { name: 'Client Acme' })
  })

  it('{ project }: the project\'s panel', async () => {
    render(<PipelineDataProvider value={world()}><PipelinePane shown /></PipelineDataProvider>)
    await askFromChat({ project: 'p-1' })
    await screen.findByRole('complementary', { name: 'Project Spring launch' })
  })

  it('a request made before the pane was on screen is taken when it mounts', async () => {
    notePipelineRequest({ client: 'c-acme' })
    render(<PipelineDataProvider value={world()}><PipelinePane shown /></PipelineDataProvider>)
    await screen.findByRole('complementary', { name: 'Client Acme' })
  })

  it('the shell notes every request before it goes to the Dashboard', () => {
    const here = dirname(fileURLToPath(import.meta.url))
    const app = readFileSync(join(here, '../App.jsx'), 'utf8')
    expect(app).toMatch(/const toPipeline = \(e\) => \{ notePipelineRequest\(e\?\.detail\); navigateToRef\.current\('dashboard', false, false, takePendingPipeline\); \};/)
    expect(app).toMatch(/window\.addEventListener\('wilson:open-pipeline', toPipeline\)/)
    // A navigation that does not happen (a transition running, Keep editing)
    // tells its asker, so the waiting request is dropped, not kept for later.
    // A second request for the page a running transition is going to is no
    // "stay" (an assistant link, a double click): only another page's is.
    expect(app).toMatch(/if \(transitionRef\.current\) \{ if \(transitionTargetRef\.current !== targetPage\) onStay\?\.\(\); return; \}/)
    expect(app).toMatch(/transitionRef\.current = true;\n\s*transitionTargetRef\.current = targetPage;/)
    expect(app).toMatch(/if \(go\) \{ navigateToRef\.current\(targetPage, fromHistory, true, onStay\); return; \}\n\s*onStay\?\.\(\);/)
    // The Dashboard is told whether it is the page on screen.
    expect(app).toMatch(/<DashboardPage pageActive=\{currentPage === 'dashboard'\} \/>/)
  })
})

describe('wilson:open-item: the client or project on screen', () => {
  it('opened, then closed', async () => {
    window.addEventListener(OPEN_ITEM, hear)
    render(<PipelineDataProvider value={world()}><PipelinePane shown /></PipelineDataProvider>)
    expect(items).toEqual([])
    await askFromChat({ client: 'c-acme' })
    await waitFor(() => expect(items).toEqual([{ kind: 'clients', id: 'c-acme' }]))
    await screen.findByRole('complementary', { name: 'Client Acme' })
    fireEvent.keyDown(window, { key: 'Escape' })
    await waitFor(() => expect(items).toEqual([{ kind: 'clients', id: 'c-acme' }, null]))
  })

  it('a project\'s panel, and null once the tab is hidden', async () => {
    window.addEventListener(OPEN_ITEM, hear)
    const fake = world()
    const view = render(<PipelineDataProvider value={fake}><PipelinePane shown /></PipelineDataProvider>)
    await askFromChat({ project: 'p-1' })
    await waitFor(() => expect(items).toEqual([{ kind: 'projects', id: 'p-1' }]))
    view.rerender(<PipelineDataProvider value={fake}><PipelinePane shown={false} /></PipelineDataProvider>)
    await waitFor(() => expect(items).toEqual([{ kind: 'projects', id: 'p-1' }, null]))
  })
})

describe('closing a panel: a visible Close, and focus back where it was opened from', () => {
  // A pointer's click focuses the button it lands on; fireEvent.click alone
  // does not, so each press here focuses first, as the app's would.
  const press = (button) => { button.focus(); fireEvent.click(button) }
  const openFromTable = async () => {
    // The pane opens on the Overview (build 4); the clients are the next tab.
    fireEvent.click(screen.getByRole('tab', { name: 'Clients' }))
    press(await screen.findByRole('button', { name: 'Acme' }))
    await screen.findByRole('complementary', { name: 'Client Acme' })
  }

  it('the client\'s panel: Close closes it, and the client\'s name in the table has focus again', async () => {
    render(<PipelineDataProvider value={world()}><PipelinePane shown /></PipelineDataProvider>)
    await openFromTable()
    const close = screen.getByRole('button', { name: 'Close' })
    press(close)
    await waitFor(() => expect(screen.queryByRole('complementary', { name: 'Client Acme' })).toBeNull())
    expect(close.isConnected).toBe(false)
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Acme' }))
  })

  it('a project\'s panel opened from inside the client\'s: Close goes back to the name in the table', async () => {
    render(<PipelineDataProvider value={world()}><PipelinePane shown /></PipelineDataProvider>)
    await openFromTable()
    press(await screen.findByRole('button', { name: 'Spring launch' }))
    await screen.findByRole('complementary', { name: 'Project Spring launch' })
    press(screen.getByRole('button', { name: 'Close' }))
    await waitFor(() => expect(screen.queryByRole('complementary')).toBeNull())
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Acme' }))
  })

  it('Escape pressed on a button inside the panel closes it the same way', async () => {
    render(<PipelineDataProvider value={world()}><PipelinePane shown /></PipelineDataProvider>)
    await openFromTable()
    const panel = screen.getByRole('complementary', { name: 'Client Acme' })
    const inside = panel.querySelector('button')
    inside.focus()
    // Pressed where focus is, and carried up to the window as a key is.
    fireEvent.keyDown(inside, { key: 'Escape' })
    await waitFor(() => expect(screen.queryByRole('complementary', { name: 'Client Acme' })).toBeNull())
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Acme' }))
  })

  it('a panel left open in a hidden pane does not close on an Escape meant for another page', async () => {
    const fake = world()
    const pane = (shown) => <PipelineDataProvider value={fake}><PipelinePane shown={shown} /></PipelineDataProvider>
    const view = render(pane(true))
    await openFromTable()
    view.rerender(pane(false))
    fireEvent.keyDown(window, { key: 'Escape' })
    view.rerender(pane(true))
    expect(screen.getByRole('complementary', { name: 'Client Acme' })).toBeTruthy()
  })
})

describe('a pane that is not on screen (review round 1)', () => {
  const pane = (fake, shown) => <PipelineDataProvider value={fake}><PipelinePane shown={shown} /></PipelineDataProvider>

  it('takes no request while hidden; the request is taken when it is shown', async () => {
    const fake = world()
    const view = render(pane(fake, false))
    act(() => { notePipelineRequest({ client: 'c-acme' }); window.dispatchEvent(new CustomEvent(OPEN_PIPELINE, { detail: { client: 'c-acme' } })) })
    await act(async () => { await Promise.resolve() })
    expect(screen.queryByRole('complementary')).toBeNull()
    view.rerender(pane(fake, true))
    await screen.findByRole('complementary', { name: 'Client Acme' })
  })

  it('an open panel reads again when the pane comes back (the live topic was closed meanwhile)', async () => {
    const fake = world()
    notePipelineRequest({ client: 'c-acme' })
    const view = render(pane(fake, true))
    await screen.findByRole('complementary', { name: 'Client Acme' })
    const reads = () => fake.calls.filter(c => c.method === 'listClients').length
    const before = reads()
    view.rerender(pane(fake, false))
    view.rerender(pane(fake, true))
    await waitFor(() => expect(reads()).toBeGreaterThan(before))
  })
})
