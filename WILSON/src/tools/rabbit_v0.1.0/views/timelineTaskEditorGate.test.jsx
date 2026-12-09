/** @vitest-environment jsdom */
// =============================================================================
// timelineTaskEditorGate.test.jsx — build 6 (0150/0151): the Timeline's task
// editor takes two gates.
//
//   canWrite / writeReason      the FORM's: its fields, Save, the read-only
//                               strip. For ONE existing task the Timeline
//                               hands canWorkOnTask for it (a reviewer's own
//                               task is theirs to change); for a new task and
//                               every other mode, the entity gate.
//   entityWrite / entityReason  the entity gate alone: Delete, and an existing
//                               task's Assigned To (handing it to someone
//                               else), which a reviewer may not do even on
//                               their own task.
// Existing tasks open the task window today, so the editor is mounted here by
// itself (TaskEditor is exported for this), with the gates as the Timeline
// computes them.
// =============================================================================

import { describe, it, expect, afterEach, vi } from 'vitest'
import { render, screen, cleanup, fireEvent, waitFor } from '@testing-library/react'
import { _resetOverlaysForTests } from '../../../ui/overlay'
import { projectActionDeniedReason } from '../../../permissions/projectRoleMatrix'

const rabbit = vi.hoisted(() => ({ current: {} }))
vi.mock('../../../cloud/auth/supabaseClient', () => ({ supabase: {}, hydrateSupabase: async () => {} }))
vi.mock('../state/RabbitProvider', () => ({ useRabbit: () => rabbit.current }))
const roster = vi.hoisted(() => ({ members: [{ id: 'u-sam', name: 'Sam' }, { id: 'u-lee', name: 'Lee' }], mode: 'supabase' }))
vi.mock('../../../components/TeamMembers/useRosterMembers', () => ({ useRosterMembers: () => roster }))
vi.mock('../state/useProjectAccess', () => ({ useProjectAccess: () => ({ canWrite: true, writeReason: null }) }))
vi.mock('../components/FileManager', () => ({ default: () => null }))
vi.mock('../components/TaskDetailPopup', () => ({ default: () => null }))
vi.mock('../../../components/TaskTemplates/TaskTemplateManager', () => ({ default: () => null }))
const rates = vi.hoisted(() => ({ card: { entries: [], rateCards: [], settled: true, loading: false }, overrides: { overrides: [], loading: false } }))
vi.mock('../../../components/RateCard/useRateCard', () => ({ useRateCard: () => rates.card }))
vi.mock('../../../components/Budget/useProjectRateOverrides', () => ({ useProjectRateOverrides: () => rates.overrides }))
globalThis.ResizeObserver ??= class { observe() {} unobserve() {} disconnect() {} }

const { TaskEditor } = await import('./TimelineView.jsx')

afterEach(() => { cleanup(); _resetOverlaysForTests() })

const REVIEWER_ENTITY = projectActionDeniedReason({ appRole: 'user', projectRole: 'reviewer', isStaffed: true }, 'project.entity.write')
const NOT_YOURS = 'Reviewers can change only the tasks assigned to them. Ask a project manager to assign it to you.'

const DRAFT = {
  title: 'Rig the storm lantern', asset_id: '', scene_id: '', shot_id: '', level_id: '', experience_id: '', items: null,
  phase_id: '', start_date: '2026-12-01', end_date: '2026-12-05', bid_days: '2', role: '',
  assignee_id: 'u-sam', priority: 'medium', status: 'in_progress',
}

function editorOn({ taskId = 't1', project = { id: 'p1' }, ...gates } = {}) {
  const ctx = {
    project, scenes: [], shots: [], levels: [], experiences: [], tasks: [], taskItems: [],
    teamAssignments: [], projectIsStaffed: true,
    projectMembers: [{ user_id: 'u-sam', project_role: 'reviewer' }, { user_id: 'u-lee', project_role: 'member' }],
    updateTask: vi.fn(async () => ({})), addTask: vi.fn(async () => ({})), deleteTask: vi.fn(async () => {}),
  }
  rabbit.current = ctx
  const onClose = vi.fn()
  render(<TaskEditor editor={{ mode: 'task', taskId, draft: { ...DRAFT } }} assets={[]} phases={[]} ctx={ctx} onClose={onClose} {...gates} />)
  return { ctx, onClose }
}
const greyed = (el) => el.closest('[aria-disabled="true"]')
/** A field's control: the editor's own Field draws its label beside it, unassociated. */
const control = (label) => {
  const caption = [...document.querySelectorAll('label')].find((l) => l.textContent === label)
  if (!caption) throw new Error(`no field labelled ${label}`)
  return caption.parentElement.querySelector('select, input, textarea')
}
const save = () => screen.getByRole('button', { name: /Save/ })
const del = () => screen.getByRole('button', { name: /Delete/ })

describe('the editor on one existing task', () => {
  it('a reviewer\'s own task: the fields and Save are theirs; Assigned To and Delete are the entity gate\'s', async () => {
    const { ctx, onClose } = editorOn({ canWrite: true, writeReason: null, entityWrite: false, entityReason: REVIEWER_ENTITY })
    const title = control('Title')
    expect(title.closest('[inert]')).toBeNull()
    expect(screen.queryByText(/Read only/)).toBeNull()
    const assignee = control('Assigned To')
    expect(assignee.disabled).toBe(true)
    expect(assignee.getAttribute('title')).toBe(REVIEWER_ENTITY)
    expect(greyed(del())?.getAttribute('title')).toBe(REVIEWER_ENTITY)
    expect(greyed(save())).toBeNull()

    fireEvent.change(title, { target: { value: 'Rig the storm lantern, v2' } })
    fireEvent.click(save())
    await waitFor(() => expect(ctx.updateTask).toHaveBeenCalledTimes(1))
    const [id, payload] = ctx.updateTask.mock.calls[0]
    expect(id).toBe('t1')
    expect(payload.title).toBe('Rig the storm lantern, v2')
    // Its own fields only: the assignee is not sent without the entity gate.
    expect(payload).not.toHaveProperty('assignee_id')
    await waitFor(() => expect(onClose).toHaveBeenCalled())

    // And a Delete pressed anyway (jsdom lets a click through the greyed
    // wrapper) is refused in the editor's words, not sent.
    fireEvent.click(del())
    expect(ctx.deleteTask).not.toHaveBeenCalled()
  })

  it('another person\'s task: the form is read-only, saying why, and nothing is sent', async () => {
    const { ctx } = editorOn({ canWrite: false, writeReason: NOT_YOURS, entityWrite: false, entityReason: REVIEWER_ENTITY })
    expect(control('Title').closest('[inert]')).not.toBeNull()
    expect(screen.getByText(NOT_YOURS)).toBeTruthy()
    expect(greyed(save())?.getAttribute('title')).toBe(NOT_YOURS)
    expect(greyed(del())?.getAttribute('title')).toBe(REVIEWER_ENTITY)
    fireEvent.click(save())
    await Promise.resolve()
    expect(ctx.updateTask).not.toHaveBeenCalled()
  })

  it('CONTROL: with the entity gate, the assignee is live, sent with the rest, and Delete asks', async () => {
    const { ctx } = editorOn({ canWrite: true, writeReason: null, entityWrite: true, entityReason: null })
    expect(control('Assigned To').disabled).toBe(false)
    expect(greyed(del())).toBeNull()
    fireEvent.change(control('Assigned To'), { target: { value: 'u-lee' } })
    fireEvent.click(save())
    await waitFor(() => expect(ctx.updateTask).toHaveBeenCalledWith('t1', expect.objectContaining({ assignee_id: 'u-lee' })))
  })
})

// 0151: a task's asset_id, scene_id and shot_id become its items in the
// database (fn_tasks_sync_items), which only can_write_project writes.
describe('an existing task\'s Placement pickers are the entity gate\'s, as its Assigned To is', () => {
  const EVERY_KIND = { id: 'p1', scenes_enabled: true, levels_enabled: true, experiences_enabled: true }
  const PICKERS = ['Asset (optional — narrows the task to one deliverable)', 'Scene', 'Shot', 'Level', 'Experience']

  it('a reviewer\'s own task: the five pickers are greyed with the entity sentence; the title stays theirs', () => {
    editorOn({ project: EVERY_KIND, canWrite: true, writeReason: null, entityWrite: false, entityReason: REVIEWER_ENTITY })
    for (const label of PICKERS) {
      expect(control(label).disabled, label).toBe(true)
      expect(control(label).getAttribute('title'), label).toBe(REVIEWER_ENTITY)
    }
    expect(control('Title').disabled).toBe(false)
  })

  it('CONTROL: with the entity gate the five pickers are live, and on a new task too', () => {
    editorOn({ project: EVERY_KIND, canWrite: true, writeReason: null, entityWrite: true, entityReason: null })
    for (const label of PICKERS) {
      expect(control(label).disabled, label).toBe(false)
      expect(control(label).getAttribute('title'), label).toBeNull()
    }
    cleanup()
    editorOn({ taskId: null, project: EVERY_KIND, canWrite: true, writeReason: null })
    for (const label of PICKERS) expect(control(label).disabled, label).toBe(false)
  })
})

describe('a new task (creation is the entity gate\'s)', () => {
  it('its Assigned To is live with the form: the entity gate is the form\'s here', () => {
    editorOn({ taskId: null, canWrite: true, writeReason: null })
    expect(control('Assigned To').disabled).toBe(false)
    expect(screen.queryByRole('button', { name: /Delete/ })).toBeNull()
  })
})
