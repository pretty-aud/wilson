/** @vitest-environment jsdom */
// =============================================================================
// timelineReviewerBars.test.jsx — build 6 (0150/0151): a task's bar on the
// Timeline follows that task's own gate.
//
// The database's rule (0151): a REVIEWER seat works on its own task (one whose
// assignee is the reviewer), its dates included (tasks_update's own-task arm),
// but not on another person's, and not on a phase. The gantt and the minimap
// greyed every task bar for a reviewer (the bar's drag asked the entity gate),
// though the task window let them change the same dates. Pinned here, the
// real Timeline over a mocked provider and the real gate (useProjectAccess):
//   · a reviewer's own task bar moves and resizes (it is written); another
//     person's and every phase bar stay read only, saying why;
//   · dragged outside its phase, their own task may be clamped, but widening
//     the phase (a phase write) is greyed with the entity sentence;
//   · CONTROL: a member seat moves another person's task, and may widen the
//     phase.
// Names are made up (Sam, Lee).
// =============================================================================

import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest'
import { render, cleanup, fireEvent, screen, act } from '@testing-library/react'
import { projectActionDeniedReason } from '../../../permissions/projectRoleMatrix'

const rabbit = vi.hoisted(() => ({ current: {} }))
const perms = vi.hoisted(() => ({ current: null }))
vi.mock('../../../cloud/auth/supabaseClient', () => ({ supabase: {}, hydrateSupabase: async () => {} }))
vi.mock('../state/RabbitProvider', () => ({ useRabbit: () => rabbit.current }))
vi.mock('../../../permissions/usePermissions', () => ({ usePermissions: () => perms.current }))
vi.mock('../../../components/TeamMembers/useRosterMembers', () => ({ useRosterMembers: () => ({ members: [] }) }))
vi.mock('../components/FileManager', () => ({ default: () => null }))
vi.mock('../components/TaskDetailPopup', () => ({ default: () => null }))
vi.mock('../../../components/TaskTemplates/TaskTemplateManager', () => ({ default: () => null }))
if (typeof globalThis.ResizeObserver === 'undefined') {
  globalThis.ResizeObserver = class { observe() {} unobserve() {} disconnect() {} }
}

const { default: TimelineView, loadRabbitSettings } = await import('./TimelineView.jsx')

// A task bar dragged by a seat that may move it to another row asks the page
// which row is under the cursor; jsdom draws nothing, so nothing is.
beforeEach(() => { document.elementFromPoint = () => null })
afterEach(() => { cleanup(); vi.restoreAllMocks(); delete document.elementFromPoint })

const REVIEWER_ENTITY = projectActionDeniedReason({ appRole: 'user', projectRole: 'reviewer', isStaffed: true }, 'project.entity.write')
const NOT_YOURS = 'Reviewers can change only the tasks assigned to them. Ask a project manager to assign it to you.'

const P1 = { id: 'P1', name: 'Build', start_date: '2026-10-01', end_date: '2026-10-31' }
const MINE = { id: 't1', title: 'Rig the storm lantern', phase_id: 'P1', assignee_id: 'u-sam', start_date: '2026-10-05', end_date: '2026-10-08' }
const THEIRS = { id: 't2', title: 'Paint the harbour wall', phase_id: 'P1', assignee_id: 'u-lee', start_date: '2026-10-12', end_date: '2026-10-15' }

function timeline({ seat = 'reviewer' } = {}) {
  perms.current = { role: 'user', ready: true, userId: 'u-sam', can: () => false }
  rabbit.current = {
    project: { id: 'p1' }, activeProjectId: 'p1',
    phases: [P1], assets: [], tasks: [{ ...MINE }, { ...THEIRS }], dependencies: [],
    scenes: [], shots: [], levels: [], experiences: [], milestones: [],
    teamAssignments: [], taskItems: [], taskItemsAvailable: true,
    shotLists: [], shotListItems: [], edits: [], activeShotList: null, formatShotListLabel: () => '',
    myProjectRole: seat, projectIsStaffed: true, projectRosterReady: true,
    adapterMode: 'supabase', authUserId: 'u-sam',
    undo: vi.fn(), redo: vi.fn(), canUndo: false, canRedo: false,
    updateTask: vi.fn(async () => ({})),
    updatePhase: vi.fn(async () => ({})),
    runBatch: vi.fn(async (fn) => fn()),
  }
  render(<TimelineView settings={loadRabbitSettings()} patchSettings={() => {}} holidays={new Map()} pageActive />)
  return rabbit.current
}
const barOf = (key) => document.querySelector(`[data-row-bar="${key}"]`)
/** A bar dragged from its middle by `dx` pixels (the bars measure 200px here). */
async function drag(bar, dx) {
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue({ left: 0, top: 0, right: 200, bottom: 20, width: 200, height: 20, x: 0, y: 0 })
  fireEvent.mouseDown(bar, { button: 0, clientX: 100 })
  fireEvent.mouseMove(window, { clientX: 100 + dx })
  await act(async () => { fireEvent.mouseUp(window, { clientX: 100 + dx }) })
}

describe('a reviewer\'s bars follow each task\'s own gate', () => {
  it('their own task\'s bar moves and is written; another person\'s and the phase\'s stay read only, saying why', async () => {
    const ctx = timeline()
    const mine = barOf('task:t1')
    expect(mine.getAttribute('data-writable')).toBe('true')
    expect(mine.getAttribute('title')).toMatch(/· drag to move · drag edges to resize · click to edit$/)
    const theirs = barOf('task:t2')
    expect(theirs.getAttribute('data-writable')).toBe('false')
    expect(theirs.getAttribute('title')).toMatch(new RegExp(`· ${NOT_YOURS.replace(/[.]/g, '\\.')}$`))
    expect(barOf('phase:P1').getAttribute('data-writable')).toBe('false')
    expect(barOf('phase:P1').getAttribute('title')).toMatch(new RegExp(`${REVIEWER_ENTITY.slice(0, 40)}`))

    await drag(mine, 44) // two days, inside the phase
    expect(ctx.updateTask).toHaveBeenCalledWith('t1', { start_date: '2026-10-07', end_date: '2026-10-10' })
    ctx.updateTask.mockClear()
    await drag(barOf('task:t2'), 44)
    expect(ctx.updateTask).not.toHaveBeenCalled()
    await drag(barOf('phase:P1'), 44)
    expect(ctx.updatePhase).not.toHaveBeenCalled()
    expect(ctx.runBatch).not.toHaveBeenCalled()
  })

  it('their own task dragged past its phase: Clamp task is theirs, Extend phase is greyed with the entity sentence', async () => {
    const ctx = timeline()
    await drag(barOf('task:t1'), 660) // thirty days: past the phase's end
    const extend = screen.getByRole('button', { name: 'Extend phase' })
    expect(extend.closest('[aria-disabled="true"]')?.getAttribute('title')).toBe(REVIEWER_ENTITY)
    fireEvent.click(extend) // jsdom lets a click through the greyed wrapper: the handler refuses it
    expect(ctx.updatePhase).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', { name: 'Clamp task' }))
    // Clamped at the phase's end (the clamp is the Timeline's own, unchanged).
    expect(ctx.updateTask).toHaveBeenCalledWith('t1', expect.objectContaining({ end_date: '2026-10-31' }))
    expect(ctx.updatePhase).not.toHaveBeenCalled()
  })
})

describe('CONTROL: a member seat', () => {
  it('moves another person\'s task, and may widen the phase', async () => {
    const ctx = timeline({ seat: 'member' })
    expect(barOf('task:t2').getAttribute('data-writable')).toBe('true')
    expect(barOf('task:t2').getAttribute('title')).toMatch(/drag the right-edge dot to link a dependency$/)
    await drag(barOf('task:t2'), 44)
    expect(ctx.updateTask).toHaveBeenCalledWith('t2', { start_date: '2026-10-14', end_date: '2026-10-17' })
    await drag(barOf('task:t1'), 660)
    const extend = screen.getByRole('button', { name: 'Extend phase' })
    expect(extend.closest('[aria-disabled="true"]')).toBeNull()
    fireEvent.click(extend)
    expect(ctx.updatePhase).toHaveBeenCalledWith('P1', { start_date: '2026-10-01', end_date: '2026-11-07' })
  })
})
