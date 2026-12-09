/** @vitest-environment jsdom */
// =============================================================================
// Who gets the Dashboard's Pipeline tab: admins, company managers, and anyone
// who manages at least one project. The database answers (can_open_pipeline);
// the screen draws exactly what it answered, never before permissions are
// ready, never while the answer is on its way, and sends a person back to My
// tasks the moment access is lost. A request from elsewhere opens it.
//
// The fake database below answers by that rule for a small company: the
// tests name the people, and the screen must follow the answer.
// =============================================================================

import { describe, it, expect, afterEach, vi } from 'vitest'
import { render, cleanup, screen, waitFor, act } from '@testing-library/react'
import { useState } from 'react'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { dirname, join } from 'node:path'

const perms = vi.hoisted(() => ({ current: null }))
vi.mock('../cloud/auth/supabaseClient', () => ({ supabase: {}, hydrateSupabase: async () => {} }))
vi.mock('../permissions/usePermissions', () => ({ usePermissions: () => perms.current }))

const { createFakePipelineData } = await import('./data/fakePipelineData')
const { PipelineDataProvider } = await import('./data/PipelineDataContext')
const { usePipelineTab, withPipelineTab, PIPELINE_TAB } = await import('./PipelineTab')
const { openPipeline, takePendingPipeline } = await import('./openPipeline')
const { Tabs } = await import('../ui')

afterEach(() => { cleanup(); takePendingPipeline() })

// The company: who holds which role, and who holds a manager seat on a project.
const PEOPLE = {
  dana: { role: 'admin', managerSeats: 0 },
  lee: { role: 'manager', managerSeats: 0 },
  sam: { role: 'user', managerSeats: 1 },
  kim: { role: 'user', managerSeats: 0 },
  // A reviewer seat is not a manager seat.
  riley: { role: 'user', managerSeats: 0, reviewerSeats: 1 },
}
// can_open_pipeline() as the contract states it.
const opensPipeline = (p) => p.role === 'admin' || p.role === 'manager' || p.managerSeats > 0
const permsOf = (name) => ({ ready: true, role: PEOPLE[name].role, userId: `u-${name}`, workspaceId: 'ws-1', can: () => false })

const TABS = [{ id: 'tasks', label: 'My tasks' }, { id: 'notes', label: 'Notes' }, { id: 'profile', label: 'Profile' }]
function Dashboard({ pageActive = true }) {
  const [tab, setTab] = useState('tasks')
  const pipeline = usePipelineTab({ tab, setTab, tabs: TABS, pageActive })
  return (
    <>
      <Tabs label="Dashboard views" panelId="dash" items={pipeline.items} value={tab} onChange={setTab} />
      <p data-testid="tab">{tab}</p>
      {pipeline.opened && <p>pipeline pane mounted</p>}
      <p data-testid="shown">{pipeline.shown ? 'shown' : 'hidden'}</p>
    </>
  )
}
const tabNames = () => screen.getAllByRole('tab').map(t => t.textContent)
const settle = () => act(async () => { for (let i = 0; i < 5; i++) await Promise.resolve() })

function renderAs(name, fake = createFakePipelineData({ pipeline: opensPipeline(PEOPLE[name]) })) {
  perms.current = permsOf(name)
  const view = render(<PipelineDataProvider value={fake}><Dashboard /></PipelineDataProvider>)
  return { fake, view }
}

describe('the tab is where the database says, and nowhere else', () => {
  it('present for an admin, a company manager, and a basic user who manages one project', async () => {
    for (const name of ['dana', 'lee', 'sam']) {
      renderAs(name)
      await waitFor(() => expect(tabNames()).toEqual(['My tasks', 'Pipeline', 'Notes', 'Profile']))
      cleanup()
    }
  })

  it('absent for a basic user and a reviewer who manage nothing', async () => {
    for (const name of ['kim', 'riley']) {
      const { fake } = renderAs(name)
      await waitFor(() => expect(fake.methodsCalled()).toContain('canOpenPipeline'))
      await settle()
      expect(tabNames()).toEqual(['My tasks', 'Notes', 'Profile'])
      cleanup()
    }
  })

  it('fails closed: no tab before permissions are ready, and no question asked', async () => {
    perms.current = { ready: false, role: null, userId: null, workspaceId: null, can: () => false }
    const fake = createFakePipelineData({ pipeline: true })
    render(<PipelineDataProvider value={fake}><Dashboard /></PipelineDataProvider>)
    await settle()
    expect(tabNames()).toEqual(['My tasks', 'Notes', 'Profile'])
    expect(fake.methodsCalled()).not.toContain('canOpenPipeline')
  })

  it('appears late, never flashes: no tab while the answer is on its way', async () => {
    const fake = createFakePipelineData({ pipeline: true })
    const held = fake.hold('canOpenPipeline')
    renderAs('dana', fake)
    await settle()
    expect(tabNames()).toEqual(['My tasks', 'Notes', 'Profile'])
    held.release()
    await waitFor(() => expect(tabNames()).toContain('Pipeline'))
  })

  it('a refusal or a server without the gate is no tab', async () => {
    const fake = createFakePipelineData({ pipeline: true })
    fake.refuseNext('canOpenPipeline', { code: 'PGRST202', message: 'Could not find the function' })
    renderAs('dana', fake)
    await waitFor(() => expect(fake.methodsCalled()).toContain('canOpenPipeline'))
    await settle()
    expect(tabNames()).toEqual(['My tasks', 'Notes', 'Profile'])
  })
})

describe('opening it, and losing it', () => {
  it('wilson:open-pipeline switches to it when allowed, and mounts the pane once shown', async () => {
    renderAs('lee')
    await waitFor(() => expect(tabNames()).toContain('Pipeline'))
    expect(screen.queryByText('pipeline pane mounted')).toBeNull()
    act(() => openPipeline({ clientId: 'c-acme' }))
    await waitFor(() => expect(screen.getByTestId('tab').textContent).toBe('pipeline'))
    expect(screen.getByText('pipeline pane mounted')).toBeTruthy()
  })

  it('a request made before the answer waits for it; a no drops it', async () => {
    openPipeline({ projectId: 'p-1' })
    const { fake } = renderAs('kim')
    await waitFor(() => expect(fake.methodsCalled()).toContain('canOpenPipeline'))
    await settle()
    expect(screen.getByTestId('tab').textContent).toBe('tasks')
    expect(takePendingPipeline()).toBeNull()
  })

  it('access lost while the tab is open: back to My tasks, the tab gone', async () => {
    const { view } = renderAs('lee')
    await waitFor(() => expect(tabNames()).toContain('Pipeline'))
    act(() => openPipeline({}))
    await waitFor(() => expect(screen.getByTestId('tab').textContent).toBe('pipeline'))
    // Demoted: the role changed, so the gate is asked again, and says no.
    perms.current = { ...permsOf('kim'), userId: 'u-lee' }
    const fake2 = createFakePipelineData({ pipeline: false })
    view.rerender(<PipelineDataProvider value={fake2}><Dashboard /></PipelineDataProvider>)
    await waitFor(() => expect(screen.getByTestId('tab').textContent).toBe('tasks'))
    expect(tabNames()).toEqual(['My tasks', 'Notes', 'Profile'])
  })
})

describe('the Dashboard page draws it through this hook', () => {
  it('the entry follows My tasks, once', () => {
    expect(withPipelineTab(TABS).map(t => t.id)).toEqual(['tasks', 'pipeline', 'notes', 'profile'])
    expect(withPipelineTab(withPipelineTab(TABS)).filter(t => t.id === PIPELINE_TAB.id)).toHaveLength(1)
  })
  it('DashboardPage calls usePipelineTab and draws its items and its pane', () => {
    const here = dirname(fileURLToPath(import.meta.url))
    const page = readFileSync(join(here, '../components/Dashboard/DashboardPage.jsx'), 'utf8')
    expect(page).toMatch(/export default function DashboardPage\(\{ pageActive = true \} = \{\}\)/)
    expect(page).toMatch(/const pipeline = usePipelineTab\(\{ tab, setTab, tabs: TABS, pageActive \}\)/)
    expect(page).toMatch(/items=\{pipeline\.items\}/)
    expect(page).toMatch(/\{pipeline\.opened && <PipelinePart shown=\{pipeline\.shown\} \/>\}/)
    // The page itself reads no R.A.B.B.I.T. state: its whole body, not only
    // the lines before the hook (its presence strip, a leaf below it, does).
    const start = page.indexOf('export default function DashboardPage')
    const body = page.slice(start, page.indexOf('\n}\n', start))
    expect(body).toMatch(/usePipelineTab/)
    expect(body).not.toMatch(/useRabbit/)
  })
})

describe('only while the Dashboard page is on screen (review round 1)', () => {
  const page = (fake, pageActive) => <PipelineDataProvider value={fake}><Dashboard pageActive={pageActive} /></PipelineDataProvider>

  it('a request made on another page waits for the Dashboard, and is honoured when it comes', async () => {
    perms.current = permsOf('lee')
    const fake = createFakePipelineData({ pipeline: true })
    const view = render(page(fake, false))
    await waitFor(() => expect(tabNames()).toContain('Pipeline'))
    act(() => openPipeline({ clientId: 'c-acme' }))
    await settle()
    expect(screen.getByTestId('tab').textContent).toBe('tasks')
    expect(screen.queryByText('pipeline pane mounted')).toBeNull()
    view.rerender(page(fake, true))
    await waitFor(() => expect(screen.getByTestId('tab').textContent).toBe('pipeline'))
    expect(screen.getByTestId('shown').textContent).toBe('shown')
  })

  it('the Pipeline tab is not shown while the page is hidden, and is again when it comes back', async () => {
    perms.current = permsOf('lee')
    const fake = createFakePipelineData({ pipeline: true })
    const view = render(page(fake, true))
    await waitFor(() => expect(tabNames()).toContain('Pipeline'))
    act(() => openPipeline({}))
    await waitFor(() => expect(screen.getByTestId('shown').textContent).toBe('shown'))
    view.rerender(page(fake, false))
    expect(screen.getByTestId('shown').textContent).toBe('hidden')
    view.rerender(page(fake, true))
    expect(screen.getByTestId('shown').textContent).toBe('shown')
  })

  it('a request the shell dropped (it stayed on its page: Keep editing) is not honoured on a later visit', async () => {
    perms.current = permsOf('lee')
    const fake = createFakePipelineData({ pipeline: true })
    const view = render(page(fake, false))
    await waitFor(() => expect(tabNames()).toContain('Pipeline'))
    act(() => openPipeline({ clientId: 'c-acme' }))
    takePendingPipeline()
    view.rerender(page(fake, true))
    await settle()
    expect(screen.getByTestId('tab').textContent).toBe('tasks')
  })

  it('a request made before the answer is honoured when a late yes comes', async () => {
    perms.current = permsOf('lee')
    const fake = createFakePipelineData({ pipeline: true })
    const held = fake.hold('canOpenPipeline')
    render(page(fake, true))
    act(() => openPipeline({ projectId: 'p-1' }))
    await settle()
    expect(screen.getByTestId('tab').textContent).toBe('tasks')
    held.release()
    await waitFor(() => expect(screen.getByTestId('tab').textContent).toBe('pipeline'))
  })

  it('a question the connection dropped is no "no": the request waits, and the gate is asked again when the window comes back', async () => {
    perms.current = permsOf('lee')
    const fake = createFakePipelineData({ pipeline: true })
    fake.refuseNext('canOpenPipeline', { code: '08006', message: 'connection failure' })
    render(page(fake, true))
    act(() => openPipeline({ clientId: 'c-acme' }))
    await waitFor(() => expect(fake.methodsCalled()).toContain('canOpenPipeline'))
    await settle()
    expect(tabNames()).toEqual(['My tasks', 'Notes', 'Profile'])
    act(() => { window.dispatchEvent(new Event('focus')) })
    await waitFor(() => expect(screen.getByTestId('tab').textContent).toBe('pipeline'))
  })
})
