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
//   · grouped by phase, their own task drops on another phase's row, by its
//     bar or its grip (its phase_id, one of its fields); another person's does
//     not, nor their own on an asset's row (its items stay the entity gate's).
//     CONTROL: a member drops either, on either.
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

function timeline({ seat = 'reviewer', phases = [P1], assets = [] } = {}) {
  perms.current = { role: 'user', ready: true, userId: 'u-sam', can: () => false }
  rabbit.current = {
    project: { id: 'p1' }, activeProjectId: 'p1',
    phases, assets, tasks: [{ ...MINE }, { ...THEIRS }], dependencies: [],
    scenes: [], shots: [], levels: [], experiences: [], milestones: [],
    teamAssignments: [], taskItems: [], taskItemsAvailable: true,
    shotLists: [], shotListItems: [], edits: [], activeShotList: null, formatShotListLabel: () => '',
    myProjectRole: seat, projectIsStaffed: true, projectRosterReady: true,
    adapterMode: 'supabase', authUserId: 'u-sam',
    undo: vi.fn(), redo: vi.fn(), canUndo: false, canRedo: false,
    updateTask: vi.fn(async () => ({})),
    updatePhase: vi.fn(async () => ({})),
    setTaskItemsOfKinds: vi.fn(async () => []),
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

// Build 6 (0150/0151): a drop on another row. Grouped by phase it writes the
// task's phase_id alone, one of its own fields, which tasks_update's own-task
// arm lets a reviewer change on their own task; grouped by an item kind it
// writes the task's items, which stay the entity gate's (task_items' rules ask
// can_write_project).
const P2 = { id: 'P2', name: 'Shoot', start_date: '2026-11-01', end_date: '2026-11-30' }
const LANTERN = { id: 'A1', name: 'Storm lantern', phase_id: 'P1', status: 'in_progress', start_date: '2026-10-01', due_date: '2026-10-20' }
const rowOf = (target) => document.querySelector(`.rb-tl-row[data-phase-drop-target="${target}"]`)
const labelRowOf = (title) => [...document.querySelectorAll('.rb-tl-row-label')].find(n => n.textContent === title)?.parentElement
const groupBy = (name) => fireEvent.click(screen.getByRole('tab', { name }))
/** The point resolves to `target`'s row (jsdom has no layout) while `gesture` runs. */
async function over(target, gesture) {
  const at = vi.spyOn(document, 'elementFromPoint').mockReturnValue(target)
  await gesture()
  at.mockRestore()
}
/** The grip in the label column: mousedown, a move past 3px, mouseup over the target row. */
async function gripDrag(title) {
  fireEvent.mouseDown(labelRowOf(title), { button: 0, clientX: 10, clientY: 10 })
  fireEvent.mouseMove(window, { clientX: 40, clientY: 40 })
  await act(async () => { fireEvent.mouseUp(window, { clientX: 40, clientY: 40 }) })
}

describe('grouped by phase, a reviewer drops their own task on another phase\'s row', () => {
  it('by its bar and by its grip, its phase_id alone is written; another person\'s task is not', async () => {
    const ctx = timeline({ phases: [P1, P2] })
    expect(labelRowOf(MINE.title).getAttribute('data-grab')).toBe('true')
    expect(labelRowOf(MINE.title).getAttribute('title')).toBe('Click to edit · drag to move to another row')
    expect(labelRowOf(THEIRS.title).getAttribute('data-grab')).toBe('false')
    expect(labelRowOf(THEIRS.title).getAttribute('title')).toBe('Click to view')
    await over(rowOf('P2'), () => drag(barOf('task:t1'), 44))
    expect(ctx.updateTask.mock.calls).toEqual([['t1', { phase_id: 'P2' }]])
    ctx.updateTask.mockClear()
    await over(rowOf('P2'), () => gripDrag(MINE.title))
    expect(ctx.updateTask.mock.calls).toEqual([['t1', { phase_id: 'P2' }]])
    ctx.updateTask.mockClear()
    // Another person's task: its bar stays put, and its grip starts nothing.
    await over(rowOf('P2'), () => drag(barOf('task:t2'), 44))
    await over(rowOf('P2'), () => gripDrag(THEIRS.title))
    expect(ctx.updateTask).not.toHaveBeenCalled()
  })

  it('grouped by asset, their own task\'s drop on an asset\'s row writes nothing (its items are the entity gate\'s)', async () => {
    const ctx = timeline({ assets: [LANTERN] })
    groupBy('Group by asset')
    expect(labelRowOf(MINE.title).getAttribute('data-grab')).toBe('false')
    await over(rowOf('A1'), () => gripDrag(MINE.title))
    // Its bar still moves its own dates there; the drop takes no items.
    await over(rowOf('A1'), () => drag(barOf('task:t1'), 44))
    expect(ctx.setTaskItemsOfKinds).not.toHaveBeenCalled()
    expect(ctx.updateTask.mock.calls).toEqual([['t1', { start_date: '2026-10-07', end_date: '2026-10-10' }]])
  })
})

describe('CONTROL: a member seat drops any task on another row', () => {
  it('grouped by phase, another person\'s task takes the phase; grouped by asset, a task takes the asset', async () => {
    const ctx = timeline({ seat: 'member', phases: [P1, P2], assets: [LANTERN] })
    expect(labelRowOf(THEIRS.title).getAttribute('data-grab')).toBe('true')
    await over(rowOf('P2'), () => drag(barOf('task:t2'), 44))
    expect(ctx.updateTask.mock.calls).toEqual([['t2', { phase_id: 'P2' }]])
    groupBy('Group by asset')
    await over(rowOf('A1'), () => gripDrag(MINE.title))
    expect(ctx.setTaskItemsOfKinds).toHaveBeenCalledWith('t1', [['asset', ['A1']]])
  })
})
