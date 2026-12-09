/** @vitest-environment jsdom */
// =============================================================================
// rabbitTasksGate.test.jsx — build 6 (0150/0151): the Tasks tab's gate, per
// task.
//
// The database's rule (0151): a REVIEWER seat works on its own task (one whose
// assignee is the reviewer) — its fields — but may not create a task, hand
// one to someone else, change its items, or delete it; a project with NO team
// is closed to company users; the Local Server has no roles. The tab built its
// context by hand (with `ready`, without `noRoles`) and gated every row cell on
// the entity gate. Pinned here, the real view over a mocked provider:
//   · a reviewer's own row: its cells live (a change writes), its Assignee
//     greyed with the entity sentence, no Delete; another person's row greyed
//     with "Reviewers can change only the tasks assigned to them…";
//   · grouped by status, the reviewer drags their own task to another status
//     (it lands) and not another's; grouped by assignee, nothing lands;
//   · the bulk bar: Status / Priority / Phase follow every ticked task's own
//     gate, Assignee and Delete the entity gate; New stays the entity gate's;
//   · a company user with no seat on a project with no team: greyed with the
//     no-team sentence; the Local Server: everything open.
// =============================================================================

import { describe, it, expect, afterEach, vi } from 'vitest'
import { render, screen, cleanup, fireEvent, within } from '@testing-library/react'
import { _resetOverlaysForTests } from '../../../ui/overlay'
import { projectActionDeniedReason } from '../../../permissions/projectRoleMatrix'

vi.mock('../../../cloud/auth/supabaseClient', () => ({ supabase: {}, hydrateSupabase: async () => {} }))
vi.mock('../state/RabbitProvider', () => ({ useRabbit: () => rabbit.current }))
vi.mock('../../../permissions/usePermissions', () => ({ usePermissions: () => perms.current }))
vi.mock('../../../components/TeamMembers/useRosterMembers', () => ({
  useRosterMembers: () => roster,
}))
vi.mock('../components/TaskDetailPopup', () => ({
  default: ({ taskId }) => <div role="dialog" aria-label={`task window ${taskId}`} />,
}))
vi.mock('../components/EditHistoryDrawer', () => ({ default: () => null }))
const rabbit = vi.hoisted(() => ({ current: null }))
const perms = vi.hoisted(() => ({ current: null }))
// One object for the whole file (a new one each render would re-key every memo).
const roster = vi.hoisted(() => ({ members: [{ id: 'u-sam', name: 'Sam' }, { id: 'u-lee', name: 'Lee' }], mode: 'supabase' }))

const { default: ProjectTasksView } = await import('./ProjectTasksView')

afterEach(() => { cleanup(); _resetOverlaysForTests(); localStorage.clear() })

const REVIEWER_ENTITY = projectActionDeniedReason({ appRole: 'user', projectRole: 'reviewer', isStaffed: true }, 'project.entity.write')
const NOT_YOURS = 'Reviewers can change only the tasks assigned to them. Ask a project manager to assign it to you.'
const NO_TEAM = projectActionDeniedReason({ appRole: 'user', projectRole: null, isStaffed: false }, 'project.entity.write')

const MINE = 'Rig the storm lantern'
const THEIRS = 'Paint the harbour wall'

function page({ role = 'user', userId = 'u-sam', ...over } = {}) {
  perms.current = { role, ready: true, userId, can: () => false }
  const ctx = {
    project: { id: 'p1', name: 'Salt Hours' },
    tasks: [
      { id: 't1', title: MINE, status: 'in_progress', priority: 'high', phase_id: null, assignee_id: 'u-sam' },
      { id: 't2', title: THEIRS, status: 'waiting_to_start', priority: 'medium', phase_id: null, assignee_id: 'u-lee' },
    ],
    assets: [], phases: [{ id: 'ph1', name: 'Build' }], teamAssignments: [], milestones: [],
    taskItems: [], taskItemsAvailable: true,
    projectMembers: [{ user_id: 'u-sam', project_role: 'reviewer' }, { user_id: 'u-lee', project_role: 'member' }],
    myProjectRole: 'reviewer', projectIsStaffed: true, projectRosterReady: true,
    adapterMode: 'supabase', authUserId: userId,
    updateTask: vi.fn(), deleteTask: vi.fn(), deleteTasks: vi.fn(async () => {}), addTask: vi.fn(async () => ({ id: 'new' })),
    setTaskItemsOfKind: vi.fn(async () => {}), runWithUndoToast: vi.fn(async (run) => run()),
    ...over,
  }
  rabbit.current = ctx
  render(<ProjectTasksView />)
  return ctx
}

const rowOf = (title) => screen.getByRole('button', { name: `Select "${title}"` }).closest('tr')
const cell = (title, name) => within(rowOf(title)).getByRole('combobox', { name })
const heads = () => [...document.querySelectorAll('table.rb-task-table > thead > tr > th')].map((th) => th.textContent.trim())
/** A row's item cell, under its column's head ('Asset', 'Scene'…). */
const itemCell = (title, head) => rowOf(title).children[heads().indexOf(head)].firstElementChild
const greyed = (el) => el.closest('[aria-disabled="true"]')
const groupBy = (value) => fireEvent.change(screen.getByRole('combobox', { name: 'Group' }), { target: { value } })
const band = (label) => [...document.querySelectorAll('tr.rb-task-group-row')].find((r) => r.querySelector('.rb-task-group-label')?.textContent === label)
const dt = (id) => ({ dataTransfer: { getData: () => id, setData: () => {}, effectAllowed: '' } })
const bar = () => document.querySelector('.rb-task-bulk')
const tick = (title) => fireEvent.click(screen.getByRole('button', { name: `Select "${title}"` }))

describe('a reviewer: their own task is theirs to change, another person\'s is not', () => {
  it('their own row: its cells are live and write; its Assignee is greyed with the entity sentence; it has no Delete', () => {
    const ctx = page()
    expect(cell(MINE, 'Status').disabled).toBe(false)
    expect(cell(MINE, 'Priority').disabled).toBe(false)
    expect(cell(MINE, 'Phase').disabled).toBe(false)
    fireEvent.change(cell(MINE, 'Status'), { target: { value: 'pending_review' } })
    expect(ctx.updateTask).toHaveBeenCalledWith('t1', { status: 'pending_review' })
    // The title opens its editor (a button, not still words).
    expect(within(rowOf(MINE)).getByRole('button', { name: MINE })).toBeTruthy()
    expect(rowOf(MINE).getAttribute('title')).toBeNull()

    const assignee = cell(MINE, 'Assignee')
    expect(assignee.disabled).toBe(true)
    expect(assignee.getAttribute('title')).toBe(REVIEWER_ENTITY)
    fireEvent.change(assignee, { target: { value: 'u-lee' } })
    expect(ctx.updateTask).not.toHaveBeenCalledWith('t1', { assignee_id: 'u-lee' })
    expect(within(rowOf(MINE)).queryByRole('button', { name: `Delete ${MINE}` })).toBeNull()
  })

  it('another person\'s row: every cell greyed with the reviewer sentence, and nothing written', () => {
    const ctx = page()
    for (const name of ['Status', 'Priority', 'Phase']) {
      expect(cell(THEIRS, name).disabled, name).toBe(true)
      expect(cell(THEIRS, name).getAttribute('title'), name).toBe(NOT_YOURS)
    }
    expect(rowOf(THEIRS).getAttribute('title')).toBe(NOT_YOURS)
    fireEvent.change(cell(THEIRS, 'Status'), { target: { value: 'final' } })
    expect(ctx.updateTask).not.toHaveBeenCalled()
    // Its title is still words.
    expect(within(rowOf(THEIRS)).queryByRole('button', { name: THEIRS })).toBeNull()
  })

  // 0151: a task's items are the entity gate's even on a reviewer's own task
  // (task_items' rules, and fn_tasks_sync_items behind asset_id, scene_id and
  // shot_id, ask can_write_project). The cell is words, and says why.
  it('their own row\'s items: the cell is words, not a picker, and says why on hover', () => {
    page()
    const items = itemCell(MINE, 'Asset')
    expect(items.tagName).toBe('SPAN')
    expect(items.getAttribute('title')).toBe(`No asset. ${REVIEWER_ENTITY}`)
  })

  it('CONTROL: a member seat\'s item cell is the picker, its names alone on hover', () => {
    page({ myProjectRole: 'member' })
    const items = itemCell(MINE, 'Asset')
    expect(items.tagName).toBe('BUTTON')
    expect(items.getAttribute('title')).toBe('No asset')
  })

  it('creating stays the entity gate\'s: New is greyed with the entity sentence', () => {
    page()
    const newButton = screen.getByRole('button', { name: 'New' })
    expect(greyed(newButton)?.getAttribute('title')).toBe(REVIEWER_ENTITY)
  })

  it('CONTROL: a member seat changes both rows, hands them on and deletes them', () => {
    const ctx = page({ myProjectRole: 'member' })
    expect(cell(THEIRS, 'Status').disabled).toBe(false)
    expect(cell(MINE, 'Assignee').disabled).toBe(false)
    fireEvent.change(cell(MINE, 'Assignee'), { target: { value: 'u-lee' } })
    expect(ctx.updateTask).toHaveBeenCalledWith('t1', { assignee_id: 'u-lee' })
    expect(within(rowOf(THEIRS)).getByRole('button', { name: `Delete ${THEIRS}` })).toBeTruthy()
  })
})

describe('a reviewer\'s drags follow the task and the grouping', () => {
  it('grouped by status, their own task moves to another status, another person\'s does not', () => {
    const ctx = page()
    groupBy('status')
    expect(rowOf(MINE).getAttribute('draggable')).toBe('true')
    expect(rowOf(THEIRS).getAttribute('draggable')).toBe('false')
    fireEvent.drop(band('Pending review'), dt('t1'))
    expect(ctx.updateTask).toHaveBeenCalledWith('t1', { status: 'pending_review' })
    fireEvent.drop(band('Pending review'), dt('t2'))
    expect(ctx.updateTask).not.toHaveBeenCalledWith('t2', expect.anything())
  })

  // Lee's task is about the lantern; Sam's about nothing yet.
  const WITH_ITEMS = {
    assets: [{ id: 'a1', name: 'Storm Lantern', sort_order: 0 }],
    taskItems: [{ id: 'i1', task_id: 't2', entity_type: 'asset', entity_id: 'a1', position: 0, created_at: '2026-12-01T09:00:00Z' }],
  }
  it('grouped by assignee (handing a task on) or by an item kind (its items), nothing of theirs moves', async () => {
    const ctx = page(WITH_ITEMS)
    groupBy('assignee')
    expect(rowOf(MINE).getAttribute('draggable')).toBe('false')
    fireEvent.drop(band('Lee'), dt('t1'))
    expect(ctx.updateTask).not.toHaveBeenCalled()
    groupBy('asset')
    fireEvent.drop(band('Storm Lantern'), dt('t1'))
    await Promise.resolve()
    expect(ctx.setTaskItemsOfKind).not.toHaveBeenCalled()
  })

  it('CONTROL: the same two drops land for a member seat', async () => {
    const ctx = page({ ...WITH_ITEMS, myProjectRole: 'member' })
    groupBy('assignee')
    fireEvent.drop(band('Lee'), dt('t1'))
    expect(ctx.updateTask).toHaveBeenCalledWith('t1', { assignee_id: 'u-lee' })
    groupBy('asset')
    fireEvent.drop(band('Storm Lantern'), dt('t1'))
    await Promise.resolve()
    expect(ctx.setTaskItemsOfKind).toHaveBeenCalledWith('t1', 'asset', ['a1'])
  })
})

describe('the bulk bar: the ticked tasks\' own fields, then handing them on and deleting them', () => {
  it('their own task ticked: Status writes; Assignee and Delete are greyed with the entity sentence', () => {
    const ctx = page()
    tick(MINE)
    const status = within(bar()).getByRole('combobox', { name: 'Status' })
    expect(greyed(status)).toBeNull()
    expect(greyed(within(bar()).getByRole('combobox', { name: 'Assignee' }))?.getAttribute('title')).toBe(REVIEWER_ENTITY)
    expect(greyed(within(bar()).getByRole('button', { name: 'Delete' }))?.getAttribute('title')).toBe(REVIEWER_ENTITY)
    fireEvent.change(status, { target: { value: 'blocked' } })
    expect(ctx.updateTask).toHaveBeenCalledWith('t1', { status: 'blocked' })
  })

  it('another person\'s task ticked too: the bulk Status is greyed with the reviewer sentence and writes nothing', () => {
    const ctx = page()
    tick(MINE)
    tick(THEIRS)
    const status = within(bar()).getByRole('combobox', { name: 'Status' })
    expect(greyed(status)?.getAttribute('title')).toBe(NOT_YOURS)
    fireEvent.change(status, { target: { value: 'blocked' } })
    expect(ctx.updateTask).not.toHaveBeenCalled()
  })
})

describe('a company user with no seat on a project with no team (0151)', () => {
  it('every row and New are greyed with the no-team sentence — their own task too', () => {
    page({ myProjectRole: null, projectIsStaffed: false, projectMembers: [] })
    expect(rowOf(MINE).getAttribute('title')).toBe(NO_TEAM)
    expect(cell(MINE, 'Status').disabled).toBe(true)
    expect(greyed(screen.getByRole('button', { name: 'New' }))?.getAttribute('title')).toBe(NO_TEAM)
  })
})

describe('the Local Server (adapterMode local_server: no roles, no roster)', () => {
  it('keeps every row open, its Assignee and Delete, and New', () => {
    const ctx = page({ role: null, userId: null, adapterMode: 'local_server', myProjectRole: null, projectIsStaffed: false, projectMembers: [] })
    for (const title of [MINE, THEIRS]) {
      expect(cell(title, 'Status').disabled, title).toBe(false)
      expect(cell(title, 'Assignee').disabled, title).toBe(false)
      expect(within(rowOf(title)).getByRole('button', { name: `Delete ${title}` })).toBeTruthy()
    }
    expect(greyed(screen.getByRole('button', { name: 'New' }))).toBeNull()
    fireEvent.change(cell(THEIRS, 'Status'), { target: { value: 'final' } })
    expect(ctx.updateTask).toHaveBeenCalled()
  })
})
