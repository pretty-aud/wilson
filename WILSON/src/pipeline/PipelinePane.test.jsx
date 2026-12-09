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
    expect(app).toMatch(/const toPipeline = \(e\) => \{ notePipelineRequest\(e\?\.detail\); navigateToRef\.current\('dashboard'\); \};/)
    expect(app).toMatch(/window\.addEventListener\('wilson:open-pipeline', toPipeline\)/)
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
