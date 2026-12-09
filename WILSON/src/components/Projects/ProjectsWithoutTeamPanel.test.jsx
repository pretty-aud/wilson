/** @vitest-environment jsdom */
// 0150/0151 (build 6): the admins' list of projects with no team.
import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest'
import { render, cleanup, act, fireEvent, screen } from '@testing-library/react'

const state = { rabbit: null, perms: null }
vi.mock('../../tools/rabbit_v0.1.0/state/RabbitProvider', () => ({ useRabbit: () => state.rabbit }))
vi.mock('../../permissions/usePermissions', () => ({ usePermissions: () => state.perms }))

import ProjectsWithoutTeamPanel from './ProjectsWithoutTeamPanel'

const ROWS = [
  { id: 'p-acme', title: 'Acme launch', status: 'active', is_private: false },
  { id: 'p-zen', title: 'Zenith teaser', status: 'active', is_private: true },
]

function cloudWith(list) {
  const adapter = { listProjectsWithoutTeam: vi.fn(list) }
  state.rabbit = { adapterMode: 'supabase', projectsIndex: { a: {}, b: {} }, getAdapter: () => adapter }
  return adapter
}

async function mount() {
  await act(async () => { render(<ProjectsWithoutTeamPanel />) })
}

beforeEach(() => { state.perms = { role: 'admin', ready: true } })
afterEach(() => cleanup())

describe('ProjectsWithoutTeamPanel', () => {
  it('an admin on the cloud sees each project with no team and a way to set its team', async () => {
    const adapter = cloudWith(async () => ROWS)
    await mount()
    expect(adapter.listProjectsWithoutTeam).toHaveBeenCalledTimes(1)
    expect(screen.getByText(/2 projects have no team/)).toBeTruthy()
    expect(screen.getByText('Acme launch')).toBeTruthy()
    expect(screen.getByText('Zenith teaser (private)')).toBeTruthy()
    expect(screen.getAllByRole('button', { name: 'Set team' })).toHaveLength(2)
  })

  it('"Set team" asks R.A.B.B.I.T. to open the project at its Team tab', async () => {
    cloudWith(async () => ROWS)
    const heard = []
    const onOpen = (e) => heard.push(e.detail)
    window.addEventListener('wilson:open-rabbit-item', onOpen)
    await mount()
    fireEvent.click(screen.getAllByRole('button', { name: 'Set team' })[0])
    window.removeEventListener('wilson:open-rabbit-item', onOpen)
    expect(heard).toEqual([{ projectId: 'p-acme', kind: 'team', id: 'p-acme' }])
  })

  it('says nothing when every project has a team', async () => {
    cloudWith(async () => [])
    await mount()
    expect(screen.queryByTestId('projects-without-team')).toBeNull()
  })

  it('a company manager or a company user is never shown it, and the database is not asked', async () => {
    for (const role of ['manager', 'user']) {
      state.perms = { role, ready: true }
      const adapter = cloudWith(async () => ROWS)
      await mount()
      expect(adapter.listProjectsWithoutTeam).not.toHaveBeenCalled()
      expect(screen.queryByTestId('projects-without-team')).toBeNull()
      cleanup()
    }
  })

  it('the Local Server has no teams to list: nothing is asked or shown', async () => {
    const adapter = { listProjectsWithoutTeam: vi.fn(async () => ROWS) }
    state.rabbit = { adapterMode: 'local_server', projectsIndex: {}, getAdapter: () => adapter }
    await mount()
    expect(adapter.listProjectsWithoutTeam).not.toHaveBeenCalled()
    expect(screen.queryByTestId('projects-without-team')).toBeNull()
  })

  it('a cloud without 0150 (no such function) shows nothing, not a warning', async () => {
    cloudWith(async () => { throw Object.assign(new Error('Could not find the function'), { code: 'PGRST202' }) })
    await mount()
    expect(screen.queryByTestId('projects-without-team')).toBeNull()
    expect(screen.queryByText(/could not be read/)).toBeNull()
  })

  it('reads again when the open project’s team changes (after "Set team")', async () => {
    const adapter = cloudWith(async () => ROWS)
    let rerender
    await act(async () => { ({ rerender } = render(<ProjectsWithoutTeamPanel />)) })
    expect(adapter.listProjectsWithoutTeam).toHaveBeenCalledTimes(1)
    state.rabbit = { ...state.rabbit, projectMembers: [{ user_id: 'u-kim', project_role: 'member' }] }
    await act(async () => { rerender(<ProjectsWithoutTeamPanel />) })
    expect(adapter.listProjectsWithoutTeam).toHaveBeenCalledTimes(2)
  })

  it('a refused read says so instead of showing an empty list', async () => {
    cloudWith(async () => { throw new Error('[supabase] Only an admin of this company can list its projects with no team.') })
    await mount()
    expect(screen.getByText(/could not be read: .*Only an admin/)).toBeTruthy()
  })
})
