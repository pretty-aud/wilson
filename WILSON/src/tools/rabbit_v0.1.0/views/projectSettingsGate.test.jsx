/** @vitest-environment jsdom */
// =============================================================================
// projectSettingsGate.test.jsx — 0151 (build 6): the project row is the
// entity gate's.
//
// The database's rule: projects_update asks can_write_project, which a
// reviewer seat never satisfied and which, since 0151, a company user does not
// satisfy on a project with no team. The Control panel still OPENS for both
// (project.settings.open: reviewers by the owner's ruling, and the no-team line
// on purpose), but every field wrote through ctx.updateProject with no gate,
// as did the Summary's status: the value snapped back with nothing said.
// Pinned here, the real Summary over a mocked provider:
//   · a reviewer: the status greyed with the entity sentence; the panel opens,
//     every field greyed with it, and nothing is written;
//   · a company user on a project with no team: the same, in the no-team
//     sentence;
//   · CONTROL: a project manager's status and fields are live and write.
// The notes and the Pipeline card are their own surfaces with their own
// rules, stubbed here. Names are made up (Sam; Billboard launch).
// =============================================================================

import { describe, it, expect, afterEach, vi } from 'vitest'
import { render, screen, cleanup, fireEvent } from '@testing-library/react'
import { _resetOverlaysForTests } from '../../../ui/overlay'
import { projectActionDeniedReason } from '../../../permissions/projectRoleMatrix'

const rabbit = vi.hoisted(() => ({ current: null }))
const perms = vi.hoisted(() => ({ current: null }))
vi.mock('../../../cloud/auth/supabaseClient', () => ({ supabase: {}, hydrateSupabase: async () => {} }))
vi.mock('../state/RabbitProvider', () => ({ useRabbit: () => rabbit.current }))
vi.mock('../../../permissions/usePermissions', () => ({ usePermissions: () => perms.current }))
vi.mock('../../../components/TeamMembers/useTeamMembers', () => ({ useTeamMembers: () => ({ members: [] }) }))
vi.mock('../../../pipeline/notes/MyNotesCard', () => ({ MyNotesCard: () => null }))
vi.mock('../../../pipeline/notes/NotesPanel', () => ({ NotesPanel: () => null }))
vi.mock('../../../pipeline/deal/ClientField', () => ({ ClientField: ({ fallback }) => fallback }))
vi.mock('../../../pipeline/deal/ProjectCommercialFields', () => ({ ProjectCommercialFields: () => null }))
vi.mock('../../../pipeline/deal/useMoneyAccess', () => ({ useMoneyAccess: () => ({ state: 'denied' }) }))

const { default: ProjectSummaryView } = await import('./ProjectSummaryView')

afterEach(() => { cleanup(); _resetOverlaysForTests() })

const REVIEWER = projectActionDeniedReason({ appRole: 'user', projectRole: 'reviewer', isStaffed: true }, 'project.entity.write')
const NO_TEAM = projectActionDeniedReason({ appRole: 'user', projectRole: null, isStaffed: false }, 'project.entity.write')
const PROJECT = { id: 'p1', title: 'Billboard launch', status: 'active', project_type: 'commercial', scenes_enabled: true }

/** The Summary of one open project on the cloud, for Sam with `seat` (null: none). */
function summary({ seat = 'reviewer', staffed = true } = {}) {
  perms.current = { role: 'user', ready: true, userId: 'u-sam', workspaceId: 'ws-acme', can: () => false }
  const ctx = {
    project: { ...PROJECT }, phases: [], assets: [], tasks: [],
    projectsIndex: { p1: { ...PROJECT } }, activeProjectId: 'p1',
    myProjectRole: seat, projectIsStaffed: staffed, projectRosterReady: true,
    adapterMode: 'supabase', budgetVersions: [],
    updateProject: vi.fn(async () => ({})),
  }
  rabbit.current = ctx
  render(<ProjectSummaryView />)
  return ctx
}
const greyed = (el) => el.closest('[aria-disabled="true"]')?.getAttribute('title') ?? null
const statusSelect = () => document.querySelector('select.rb-status-select')
const openPanel = () => fireEvent.click(screen.getByRole('button', { name: 'Control panel' }))
/** The panel's own fields: every input, select and textarea, and every switch. */
const panelFields = () => [...document.querySelectorAll('input.ui-input, select.ui-input:not(.rb-status-select), textarea.ui-input, [role="switch"]')]

describe('a reviewer: the project row is not theirs to change', () => {
  it('the status is greyed with the entity sentence, and a change is not written', () => {
    const ctx = summary()
    expect(greyed(statusSelect())).toBe(REVIEWER)
    fireEvent.change(statusSelect(), { target: { value: 'wrapped' } }) // jsdom lets it through the greyed wrapper
    expect(ctx.updateProject).not.toHaveBeenCalled()
  })

  it('the Control panel opens read-only: every field greyed with the entity sentence, and nothing written', () => {
    const ctx = summary()
    openPanel()
    const fields = panelFields()
    expect(fields.length).toBeGreaterThan(10)
    for (const f of fields) expect(greyed(f), f.getAttribute('aria-label') || f.getAttribute('placeholder') || f.tagName).toBe(REVIEWER)
    fireEvent.change(screen.getByPlaceholderText('Project title'), { target: { value: 'Billboard relaunch' } })
    fireEvent.change(screen.getByDisplayValue('commercial'), { target: { value: 'film' } })
    fireEvent.click(screen.getByRole('switch', { name: 'Scenes and shots' }))
    expect(ctx.updateProject).not.toHaveBeenCalled()
  })
})

describe('a company user on a project with no team (0151)', () => {
  it('the status and the panel are greyed with the no-team sentence; the panel still opens', () => {
    const ctx = summary({ seat: null, staffed: false })
    expect(greyed(statusSelect())).toBe(NO_TEAM)
    openPanel()
    for (const f of panelFields()) expect(greyed(f)).toBe(NO_TEAM)
    fireEvent.change(screen.getByPlaceholderText('Project title'), { target: { value: 'Billboard relaunch' } })
    expect(ctx.updateProject).not.toHaveBeenCalled()
  })
})

describe('CONTROL: a project manager changes the project', () => {
  it('the status and every panel field are live, and each change is written', () => {
    const ctx = summary({ seat: 'manager' })
    expect(greyed(statusSelect())).toBeNull()
    fireEvent.change(statusSelect(), { target: { value: 'wrapped' } })
    expect(ctx.updateProject).toHaveBeenCalledWith('p1', { status: 'wrapped' })
    openPanel()
    for (const f of panelFields()) expect(greyed(f)).toBeNull()
    fireEvent.change(screen.getByPlaceholderText('Project title'), { target: { value: 'Billboard relaunch' } })
    expect(ctx.updateProject).toHaveBeenCalledWith('p1', { title: 'Billboard relaunch' })
  })
})
