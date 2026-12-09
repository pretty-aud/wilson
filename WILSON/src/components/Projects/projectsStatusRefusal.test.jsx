/** @vitest-environment jsdom */
// =============================================================================
// projectsStatusRefusal.test.jsx — 0151 (build 6): the Projects list's status
// select, refused.
//
// The select writes the project row (ctx.updateProject), which the database
// lets only a person who may write the project change (can_write_project:
// since 0151 a project with no team is the admins' and company managers'
// alone, and a reviewer never could). The list holds no project's seat, so it
// cannot grey the select ahead of time. The write was not awaited: a refusal
// was an unhandled rejection and the select snapped back with nothing said.
// Pinned here, the real page over a mocked provider:
//   · a refusal (the row hidden from the UPDATE, as PostgREST answers it) is
//     said in the page's banner in plain words;
//   · another failure is said in its own words, without the adapter's tag;
//   · CONTROL: a status that lands is written and says nothing.
// Names are made up (Billboard launch).
// =============================================================================

import { describe, it, expect, afterEach, vi } from 'vitest'
import { render, screen, cleanup, fireEvent, waitFor } from '@testing-library/react'

const rabbit = vi.hoisted(() => ({ current: null }))
const perms = vi.hoisted(() => ({ role: 'user', ready: true, userId: 'u-sam', can: () => false }))
vi.mock('../../cloud/auth/supabaseClient', () => ({ supabase: {}, hydrateSupabase: async () => {} }))
vi.mock('../../tools/rabbit_v0.1.0/state/RabbitProvider', () => ({ useRabbit: () => rabbit.current }))
vi.mock('../../permissions/usePermissions', () => ({ usePermissions: () => perms }))
// Its own surface, with its own reads.
vi.mock('./ProjectsWithoutTeamPanel', () => ({ default: () => null }))

const { default: ProjectsPage } = await import('./ProjectsPage')

afterEach(cleanup)

const PROJECT = { id: 'p1', title: 'Billboard launch', status: 'active', updated_at: '2026-12-01T09:00:00Z' }

function list(updateProject) {
  rabbit.current = { adapterMode: 'supabase', projectsIndex: { p1: { ...PROJECT } }, updateProject, setActiveProject: vi.fn() }
  render(<ProjectsPage />)
  fireEvent.change(screen.getByRole('combobox', { name: 'Status of Billboard launch' }), { target: { value: 'inactive' } })
}

describe('the Projects list\'s status, when the database says no', () => {
  it('a refusal is said in the page\'s banner in plain words, and nothing is left unhandled', async () => {
    const updateProject = vi.fn(async () => { throw new Error('[supabase] Cannot coerce the result to a single JSON object') })
    list(updateProject)
    await waitFor(() => expect(screen.getByText(/^The status of “Billboard launch” was not changed\. Only an admin, a company manager, or one of the project's managers or members can change it/)).toBeTruthy())
    expect(updateProject).toHaveBeenCalledWith('p1', { status: 'inactive' })
    expect(document.body.textContent).not.toMatch(/\[supabase\]|JSON object/)
  })

  it('another failure is said in its own words, without the adapter\'s tag', async () => {
    list(vi.fn(async () => { throw new Error('[supabase] Failed to fetch') }))
    await waitFor(() => expect(screen.getByText('The status of “Billboard launch” was not changed: Failed to fetch')).toBeTruthy())
  })

  it('CONTROL: a status that lands is written and says nothing', async () => {
    const updateProject = vi.fn(async () => ({ ...PROJECT, status: 'inactive' }))
    list(updateProject)
    await waitFor(() => expect(updateProject).toHaveBeenCalledWith('p1', { status: 'inactive' }))
    await Promise.resolve()
    expect(screen.queryByText(/was not changed/)).toBeNull()
  })
})
