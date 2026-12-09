/** @vitest-environment jsdom */
// =============================================================================
// DashboardTasksView.test.jsx — UI overhaul C2, 2026-09-11.
//
// 🚨 WHY THIS FILE EXISTS. The dev server's tester mode signs in with NO
// session by design, so every RLS-gated query returns nothing and the running
// app can only ever show this surface's EMPTY states. The chrome, the type
// and the empty states are verified in the browser and screenshotted; the
// populated table is verified here, with fixture rows, because otherwise the
// central claim of this bundle — that the eight-column table is now the
// shared `Table` and declares its own grid — would rest on nobody having
// looked at it.
//
// It mounts the real component against F1's render harness. The three hooks
// it reaches for are mocked at the module boundary; nothing about the view's
// own logic is stubbed.
// =============================================================================

import { describe, it, expect, afterEach, vi } from 'vitest'
import { render, screen, cleanup, within, fireEvent } from '@testing-library/react'

// The Supabase client is constructed at module load and throws
// 'supabaseUrl is required' without a .env.local, which is every CI run
// (pages.test.js carries the same mock and the same note).
vi.mock('../../cloud/auth/supabaseClient', () => ({
  supabase: {},
  hydrateSupabase: async () => {},
}))
// RABBIT's, 680 lines, and not this session's to mount (review D31). The
// stand-in reproduces the ONE thing the real popup does with this session's
// ctx that matters: it calls `ctx.deleteTask(id)` and reads the return value,
// closing itself unless the answer is exactly `false`
// (TaskDetailPopup.jsx:568). `vetoed` records that answer so the test can
// assert the contract rather than the implementation.
// Build 6: `seen.ctx` is the context the window was last handed (its
// `projectAccess` is the task's own project's gate).
const vetoed = vi.hoisted(() => ({ value: null, closed: false }))
const seen = vi.hoisted(() => ({ ctx: null }))
vi.mock('../../tools/rabbit_v0.1.0/components/TaskDetailPopup', () => ({
  default: ({ taskId, ctx, onClose }) => {
    seen.ctx = ctx
    return (
      <button
        type="button"
        data-testid="popup-delete"
        onClick={() => {
          vetoed.value = ctx.deleteTask(taskId)
          if (vetoed.value !== false) { vetoed.closed = true; onClose() }
        }}
      >
        Delete task
      </button>
    )
  },
}))
// Build 6: the R.A.B.B.I.T. provider's context — null (no provider) unless a
// test sets one (the Local Server's adapterMode).
const rabbitCtx = vi.hoisted(() => ({ current: null }))
vi.mock('../../tools/rabbit_v0.1.0/state/RabbitProvider', () => ({ useRabbit: () => rabbitCtx.current }))

const myTasks = vi.hoisted(() => ({ current: null }))
vi.mock('./useMyTasks', () => ({ useMyTasks: () => myTasks.current }))
// Varied by the write-gate test: an admin may write anywhere, so a
// read-only row needs the app role to come down too.
const perms = vi.hoisted(() => ({ current: { role: 'admin', ready: true } }))
vi.mock('../../permissions/usePermissions', () => ({
  usePermissions: () => perms.current,
}))

const { default: DashboardTasksView } = await import('./DashboardTasksView')
const { TASK_COLUMNS } = await import('./dashboardTaskModel')
const { projectActionDeniedReason } = await import('../../permissions/projectRoleMatrix')

afterEach(() => { cleanup(); rabbitCtx.current = null; seen.ctx = null })

const task = (over = {}) => ({
  id: 't1',
  title: 'Model the fox',
  status: 'in_progress',
  priority: 'urgent',
  project_id: 'p1',
  project: { id: 'p1', title: 'Alpha' },
  asset: { id: 'a1', name: 'Fox', phase_id: 'ph1' },
  assignee_id: 'me',
  reviewer_id: null,
  start_date: '2026-09-03',
  end_date: '2026-09-14',
  ...over,
})

const hook = (over = {}) => ({
  cloudReady: true,
  loading: false,
  error: null,
  tasks: [task()],
  userId: 'me',
  projectsById: { p1: { id: 'p1', title: 'Alpha' } },
  phasesById: {},
  myRoleByProject: { p1: 'producer' },
  staffedByProject: { p1: true },
  patchTask: vi.fn(async () => {}),
  deleteTask: vi.fn(async () => {}),
  reload: vi.fn(),
  ...over,
})

const mount = (over = {}, role = { role: 'admin', ready: true }) => {
  myTasks.current = hook(over)
  perms.current = role
  return render(<DashboardTasksView />)
}

describe('the task table is the shared Table', () => {
  it('renders a REAL <table> with a thead, a tbody and th scope="col"', () => {
    const { container } = mount()
    const t = container.querySelector('table.ui-table')
    expect(t).not.toBeNull()
    expect(t.querySelector('thead')).not.toBeNull()
    expect(t.querySelector('tbody')).not.toBeNull()
    for (const th of t.querySelectorAll('th')) expect(th.getAttribute('scope')).toBe('col')
  })

  it('🚨 the fifth copy of ThLight is gone', () => {
    const { container } = mount()
    // The local component rendered `th.px-3.py-2.text-[10px]`; every header
    // cell is the kit's `.ui-th` now.
    for (const th of container.querySelectorAll('th')) {
      expect(th.className).toContain('ui-th')
    }
  })

  it('declares every column width on the header row, which is what fixed layout reads', () => {
    const { container } = mount()
    const ths = [...container.querySelectorAll('thead th')]
    expect(ths).toHaveLength(TASK_COLUMNS.length)
    ths.forEach((th, i) => expect(th.style.width).toBe(TASK_COLUMNS[i].width))
  })

  it('right-aligns the two date columns with tabular figures', () => {
    const { container } = mount()
    const heads = [...container.querySelectorAll('thead th')]
    const start = heads.find((th) => th.textContent.startsWith('Start'))
    const due = heads.find((th) => th.textContent.startsWith('Due'))
    for (const th of [start, due]) expect(th.getAttribute('data-align')).toBe('right')
    // …and the body cells follow, which is the half that was left-aligned
    // `toLocaleDateString` output before (review alignment 5).
    const cells = [...container.querySelectorAll('tbody td[data-numeric]')]
    expect(cells).toHaveLength(2)
    for (const td of cells) expect(td.getAttribute('data-align')).toBe('right')
  })

  it('a data row is interactive, so the hover fill and the pointer appear where a click does something', () => {
    const { container } = mount()
    const rows = [...container.querySelectorAll('tbody tr')]
    const dataRow = rows.find((r) => !r.className.includes('dash-group-row'))
    expect(dataRow.getAttribute('data-interactive')).toBe('true')
  })
})

describe('the row carries its content at three levels', () => {
  it('the title takes the weight and the due date takes the other', () => {
    const { container } = mount()
    expect(container.querySelector('td.dash-cell-title').textContent).toBe('Model the fox')
    expect(container.querySelector('td.dash-cell-due')).not.toBeNull()
  })

  it('status and priority are in-cell editors with no native caret', () => {
    const { container } = mount()
    const selects = [...container.querySelectorAll('tbody select.dash-cell-select')]
    expect(selects).toHaveLength(2)
    // Every one is wrapped by the element that draws the caret, so the caret
    // can be revealed on hover instead of painted on every row forever.
    for (const s of selects) expect(s.parentElement.className).toContain('dash-cell-editor')
    // And each carries a name, because a <select> hard-clips instead of
    // eliding (F2 §5 trap 15).
    expect(selects.map((s) => s.getAttribute('aria-label'))).toEqual(['Status', 'Priority'])
  })

  it('priority carries a tone only for urgent and high', () => {
    const { container } = mount()
    expect(container.querySelectorAll('select.dash-cell-select')[1].getAttribute('data-tone')).toBe('danger')
    cleanup()
    const low = mount({ tasks: [task({ priority: 'low' })] })
    expect(low.container.querySelectorAll('select.dash-cell-select')[1].getAttribute('data-tone')).toBe('neutral')
  })

  it('the status vocabulary comes from the kit, in sentence case', () => {
    const { container } = mount()
    const opts = [...container.querySelectorAll('select.dash-cell-select')[0].options].map((o) => o.textContent)
    expect(opts).toContain('In progress')
    expect(opts).toContain('Waiting to start')
    expect(opts).not.toContain('in progress')
  })

  it('the role marker is the inert Badge, not a filled pill', () => {
    const { container } = mount()
    const badge = [...container.querySelectorAll('tbody .ui-badge')].find((b) => b.textContent === 'Assigned')
    expect(badge).not.toBeNull()
  })
})

describe('the group band', () => {
  it('is one full-width cell spanning every column', () => {
    const { container } = mount()
    const band = container.querySelector('tr.dash-group-row td')
    expect(band.getAttribute('colspan')).toBe(String(TASK_COLUMNS.length))
  })

  it('marks a band with nothing under it, so it can recede instead of reading as content', () => {
    const { container } = mount()
    const bands = [...container.querySelectorAll('tr.dash-group-row')]
    // The status grouping keeps every status group on purpose, so opening the
    // page used to show nine filled bands reading "waiting to start 0".
    expect(bands.length).toBeGreaterThan(1)
    const empty = bands.filter((b) => b.getAttribute('data-empty') === 'true')
    expect(empty.length).toBeGreaterThan(0)
    const filled = bands.filter((b) => b.getAttribute('data-empty') === null)
    expect(filled).toHaveLength(1)
    expect(within(filled[0]).getByText('In progress')).toBeTruthy()
  })

  it('🚨 keeps its drag-over branch', () => {
    const { container } = mount()
    for (const b of container.querySelectorAll('tr.dash-group-row')) {
      expect(b.getAttribute('data-dragover')).toBe('false')
    }
  })
})

describe('loading, empty and cloud-gated are three different pictures', () => {
  it('loading renders skeleton ROWS, not the table and not an empty state', () => {
    const { container } = mount({ loading: true, tasks: [] })
    expect(container.querySelector('.ui-skeleton-rows')).not.toBeNull()
    expect(container.querySelector('table')).toBeNull()
    expect(container.querySelector('.ui-empty')).toBeNull()
    expect(screen.getByRole('status').getAttribute('aria-label')).toBe('Loading your tasks')
  })

  it('empty renders EmptyState, and says which kind of empty it is', () => {
    const { container } = mount({ tasks: [] })
    expect(container.querySelector('.ui-empty')).not.toBeNull()
    expect(screen.getByText('Nothing assigned to you yet')).toBeTruthy()
    cleanup()
    mount({ tasks: [task()], loading: false })
  })

  it('🚨 no empty state ever carries a loading string', () => {
    const { container } = mount({ tasks: [] })
    expect(container.querySelector('.ui-empty').textContent).not.toMatch(/loading/i)
  })

  it('the cloud gate is an EmptyState too, not a fourth composition', () => {
    const { container } = mount({ cloudReady: false })
    expect(container.querySelector('.ui-empty')).not.toBeNull()
    expect(screen.getByText('Dashboard needs the cloud')).toBeTruthy()
  })
})

describe('C1: the control count is unchanged', () => {
  // The review's Hick's-law findings shipped as grouping, not as disclosure.
  // D1's round-1 audit method: enumerate the controls and compare.
  it('the toolbar still exposes all nine controls, in the same order', () => {
    const { container } = mount()
    const bar = container.querySelector('.ui-toolbar')
    const controls = [...bar.querySelectorAll('button, input, select')]
    // The accessible name, in the order a screen reader resolves it. The two
    // view selects take theirs from the VISIBLE <label> beside them — the
    // review's alignment-3 complaint was that the word sat three pixels off
    // the control's baseline, not that it should stop existing — so a naive
    // title-or-aria-label read would report their option lists instead.
    const name = (c) => c.getAttribute('aria-label')
      || c.getAttribute('title')
      || [...(c.labels || [])].map((l) => l.textContent).join('')
      || c.textContent
    expect(controls.map(name)).toEqual([
      'Table', 'Board', 'Gallery', 'Search tasks',
      'Group', 'Sort', 'Ascending', 'Filter tasks',
      'Refresh',
    ])
  })

  it('a separator is decorative — it adds grouping, never a target', () => {
    const { container } = mount()
    const sep = container.querySelector('.dash-toolbar-sep')
    expect(sep).not.toBeNull()
    expect(sep.getAttribute('aria-hidden')).toBe('true')
    expect(sep.tagName).toBe('SPAN')
  })
})

describe('W9: the native confirm became the kit Dialog, and the veto survived', () => {
  const openPopupAndDelete = () => {
    const r = mount()
    // open a task, then press the popup's delete
    fireEvent.click(r.container.querySelector('td.dash-cell-title').closest('tr'))
    vetoed.value = null
    vetoed.closed = false
    fireEvent.click(screen.getByTestId('popup-delete'))
    return r
  }

  it('🚨 the ctx callback still answers `false` synchronously, so the popup stays open', () => {
    openPopupAndDelete()
    expect(vetoed.value).toBe(false)
    expect(vetoed.closed).toBe(false)
    // …and the popup is still mounted behind the dialog.
    expect(screen.queryByTestId('popup-delete')).not.toBeNull()
  })

  it('raises a confirm Dialog instead of window.confirm', () => {
    const { container } = openPopupAndDelete()
    const dialog = container.querySelector('.ui-dialog') || document.querySelector('.ui-dialog')
    expect(dialog, 'a Dialog is on screen').not.toBeNull()
    expect(screen.getByText('Delete this task?')).toBeTruthy()
    // 🚨 The old `window.confirm` string, word for word:
    //   'Delete this task? (30-day trash, admins can restore)'
    // The first cut of the Dialog rewrote it to "an admin can restore it" and
    // this assertion was written to the rewrite, so nothing guarded the drift
    // (review round 1, finding 3).
    expect(document.body.textContent).toMatch(/30-day trash/)
    expect(document.body.textContent).toMatch(/admins can restore/)
  })

  it('cancel deletes nothing and leaves the popup open, as a cancelled confirm did', () => {
    openPopupAndDelete()
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))
    expect(myTasks.current.deleteTask).not.toHaveBeenCalled()
    expect(screen.queryByTestId('popup-delete')).not.toBeNull()
    expect(screen.queryByText('Delete this task?')).toBeNull()
  })

  it('confirm deletes the task and closes the popup — what the old `true` return did', () => {
    openPopupAndDelete()
    // Scoped to the dialog: the popup's own trigger says "Delete task" too,
    // which is correct on screen (two layers) and ambiguous to a query.
    const dialog = document.querySelector('.ui-dialog')
    fireEvent.click(within(dialog).getByRole('button', { name: 'Delete task' }))
    expect(myTasks.current.deleteTask).toHaveBeenCalledWith('t1')
    expect(screen.queryByTestId('popup-delete')).toBeNull()
  })

  it('🚨 no window.confirm survives on this surface', () => {
    const spy = vi.spyOn(window, 'confirm')
    openPopupAndDelete()
    expect(spy).not.toHaveBeenCalled()
    spy.mockRestore()
  })
})

describe('🚨 drag feedback — the one state nothing else renders', () => {
  // The review named this a rework risk: the feedback lives in a dragCountRef
  // enter/leave counter, no test rendered it, and a restyle that drops a
  // branch loses it in silence. A source-text match on the JSX was not enough
  // — the handlers can be deleted with the attribute left behind (review
  // round 1, finding 13a), so this fires the events.
  const dt = () => ({ dataTransfer: { getData: () => 't1', setData: () => {}, effectAllowed: '' } })

  it('the group band takes and releases the drag state', () => {
    const { container } = mount()
    const band = container.querySelector('tr.dash-group-row')
    expect(band.getAttribute('data-dragover')).toBe('false')
    fireEvent.dragEnter(band, dt())
    expect(band.getAttribute('data-dragover')).toBe('true')
    fireEvent.dragLeave(band, dt())
    expect(band.getAttribute('data-dragover')).toBe('false')
  })

  it('the enter/leave counter survives a child crossing (why it is a ref, not a boolean)', () => {
    const { container } = mount()
    const band = container.querySelector('tr.dash-group-row')
    fireEvent.dragEnter(band, dt())   // onto the row
    fireEvent.dragEnter(band, dt())   // onto a child inside it
    fireEvent.dragLeave(band, dt())   // off that child, still inside the row
    expect(band.getAttribute('data-dragover'), 'still over the band').toBe('true')
    fireEvent.dragLeave(band, dt())
    expect(band.getAttribute('data-dragover')).toBe('false')
  })

  it('a drop onto a status band patches the dragged task to that status', () => {
    const { container } = mount()
    const band = [...container.querySelectorAll('tr.dash-group-row')]
      .find((b) => b.textContent.startsWith('Approved'))
    fireEvent.drop(band, dt())
    expect(myTasks.current.patchTask).toHaveBeenCalledWith('t1', { status: 'approved' })
  })

  it('the kanban column takes the drag state too', () => {
    const { container, getByTitle } = mount()
    fireEvent.click(getByTitle('Board'))
    const col = container.querySelector('.dash-kanban-col')
    expect(col.getAttribute('data-dragover')).toBe('false')
    fireEvent.dragEnter(col, dt())
    expect(col.getAttribute('data-dragover')).toBe('true')
  })

  it('a row is draggable only where the writer may write', () => {
    const { container } = mount()
    const row = container.querySelector('td.dash-cell-title').closest('tr')
    expect(row.getAttribute('draggable')).toBe('true')
    cleanup()
    // A plain member with no project role — the dashboard's primary persona
    // is a reviewer on someone else's project, and the DB will reject a write
    // it never should have offered (the `ready` flag next door is the other
    // half of that story).
    const ro = mount({ myRoleByProject: {}, staffedByProject: { p1: true } }, { role: 'user', ready: true })
    const roRow = ro.container.querySelector('td.dash-cell-title').closest('tr')
    expect(roRow.getAttribute('draggable')).toBe('false')
    expect(ro.container.querySelector('select.dash-cell-select').disabled).toBe(true)
  })
})

// VW1m (2026-10-16), Q-N6's interim ("Every asset, 'A, B'"): there is no first
// asset. The Asset column and the cards name every asset a row's `items`
// carry (listMyTasks'), A to Z; the old `asset` embed rode tasks.asset_id and
// is never read.
describe('VW1m: the Asset column and the cards name every asset of the task', () => {
  const two = () => task({
    asset: { id: 'a9', name: 'Old first asset', phase_id: 'ph1' },
    items: [
      { kind: 'asset', id: 'a2', name: 'Storm Lantern' },
      { kind: 'asset', id: 'a1', name: 'Lighthouse Interior' },
      { kind: 'scene', id: 's1', name: 'The cove' },
    ],
  })
  const assetCell = (container) => container.querySelector('td.dash-cell-title').closest('tr').querySelectorAll('td')[2]

  it('the cell reads "A, B" with the whole list as its title; the old embed is not read', () => {
    const { container } = mount({ tasks: [two()] })
    const cell = assetCell(container)
    expect(cell.textContent).toBe('Lighthouse Interior, Storm Lantern')
    expect(cell.getAttribute('title')).toBe('Lighthouse Interior, Storm Lantern')
    expect(container.textContent).not.toContain('Old first asset')
  })

  it('a task with no asset reads the dash, with no title', () => {
    const { container } = mount({ tasks: [task({ items: [{ kind: 'scene', id: 's1', name: 'The cove' }] })] })
    const cell = assetCell(container)
    expect(cell.textContent).toBe('—')
    expect(cell.getAttribute('title')).toBeNull()
  })

  it('the Board\'s and the Gallery\'s cards name every asset after the project', () => {
    const { container, getByTitle } = mount({ tasks: [two()] })
    fireEvent.click(getByTitle('Board'))
    expect(container.querySelector('.dash-card-meta').textContent).toBe('Alpha · Lighthouse Interior, Storm Lantern')
    fireEvent.click(getByTitle('Gallery'))
    expect(container.querySelector('.dash-card-meta').textContent).toBe('Alpha · Lighthouse Interior, Storm Lantern')
  })
})

// ── S2 (night 3, 2026-10-27; docs/design/RECONNECT_DESIGN.md §11.8) ─────────
// Her ruling: "One offline sentence on each screen, no empty-state words".
describe('S2 — a sign-in held at an offline launch', () => {
  const SENTENCE = 'Could not reach the database — your tasks appear when the connection returns.'
  it('one sentence in place of the refusal banner and "Nothing assigned to you yet"', () => {
    mount({ offline: true, tasks: [], error: '[supabase] no active session. Sign in via the login screen.' })
    expect(screen.getByText(SENTENCE)).toBeTruthy()
    expect(screen.queryByText('Nothing assigned to you yet')).toBeNull()
    expect(screen.queryByText(/no active session/)).toBeNull()
  })
  it('CONTROL: the same empty list online keeps its empty state', () => {
    mount({ offline: false, tasks: [] })
    expect(screen.queryByText(SENTENCE)).toBeNull()
    expect(screen.getByText('Nothing assigned to you yet')).toBeTruthy()
  })
})

// ── Build 6 (0150/0151): the per-task gate ──────────────────────────────────
// The database lets a REVIEWER work on their own task (its assignee is them)
// and nothing else of the project's; a project with no team is closed to
// company users; the Local Server has no roles. The page built each row's
// context by hand without `noRoles` and asked the entity gate, so a reviewer
// — the page's primary persona — could change none of their own tasks here.
describe('build 6: each row follows canWorkOnTask, with `ready` and `noRoles`', () => {
  const NOT_YOURS = 'Reviewers can change only the tasks assigned to them. Ask a project manager to assign it to you.'
  const NO_TEAM = projectActionDeniedReason({ appRole: 'user', projectRole: null, isStaffed: false }, 'project.entity.write')
  const REVIEWER_ENTITY = projectActionDeniedReason({ appRole: 'user', projectRole: 'reviewer', isStaffed: true }, 'project.entity.write')
  const mine = task({ id: 't1', title: 'Model the fox', assignee_id: 'me' })
  const reviewing = task({ id: 't2', title: 'Rig the fox', assignee_id: 'lee', reviewer_id: 'me' })
  const rowOf = (container, title) => [...container.querySelectorAll('td.dash-cell-title')].find((td) => td.textContent === title).closest('tr')
  const statusOf = (row) => row.querySelector('select.dash-cell-select')
  const dt = (id) => ({ dataTransfer: { getData: () => id, setData: () => {}, effectAllowed: '' } })
  const approvedBand = (container) => [...container.querySelectorAll('tr.dash-group-row')].find((b) => b.textContent.startsWith('Approved'))

  it('a reviewer\'s own task is theirs to change here; one they only review is greyed with the reviewer sentence', () => {
    const { container } = mount({ tasks: [mine, reviewing], myRoleByProject: { p1: 'reviewer' }, staffedByProject: { p1: true } }, { role: 'user', ready: true })
    const own = rowOf(container, 'Model the fox')
    const theirs = rowOf(container, 'Rig the fox')
    expect(own.getAttribute('draggable')).toBe('true')
    expect(statusOf(own).disabled).toBe(false)
    expect(theirs.getAttribute('draggable')).toBe('false')
    expect(statusOf(theirs).disabled).toBe(true)
    expect(statusOf(theirs).getAttribute('title')).toBe(NOT_YOURS)
    fireEvent.change(statusOf(theirs), { target: { value: 'final' } })
    expect(myTasks.current.patchTask).not.toHaveBeenCalled()
    fireEvent.change(statusOf(own), { target: { value: 'final' } })
    expect(myTasks.current.patchTask).toHaveBeenCalledWith('t1', { status: 'final' })
  })

  it('a drop lands for their own task, never for another person\'s', () => {
    const { container } = mount({ tasks: [mine, reviewing], myRoleByProject: { p1: 'reviewer' }, staffedByProject: { p1: true } }, { role: 'user', ready: true })
    fireEvent.drop(approvedBand(container), dt('t2'))
    expect(myTasks.current.patchTask).not.toHaveBeenCalled()
    fireEvent.drop(approvedBand(container), dt('t1'))
    expect(myTasks.current.patchTask).toHaveBeenCalledWith('t1', { status: 'approved' })
  })

  it('the window is handed its task\'s project\'s gate, in useProjectAccess()\'s shape', () => {
    const { container } = mount({ tasks: [mine, reviewing], myRoleByProject: { p1: 'reviewer' }, staffedByProject: { p1: true } }, { role: 'user', ready: true })
    fireEvent.click(rowOf(container, 'Rig the fox'))
    expect(seen.ctx.projectAccess).toEqual({
      gateCtx: { appRole: 'user', projectRole: 'reviewer', isStaffed: true, ready: true, noRoles: false },
      canWrite: false,
      writeReason: REVIEWER_ENTITY,
    })
  })

  it('the Local Server (no roles, no roster) keeps every row open; the same rows on the cloud are closed by the no-team rule', () => {
    rabbitCtx.current = { adapterMode: 'local_server' }
    const local = mount({ tasks: [mine, reviewing], myRoleByProject: {}, staffedByProject: {} }, { role: null, ready: true })
    for (const title of ['Model the fox', 'Rig the fox']) {
      expect(statusOf(rowOf(local.container, title)).disabled, title).toBe(false)
      expect(rowOf(local.container, title).getAttribute('draggable'), title).toBe('true')
    }
    cleanup()
    rabbitCtx.current = { adapterMode: 'supabase' }
    const cloud = mount({ tasks: [mine, reviewing], myRoleByProject: {}, staffedByProject: {} }, { role: 'user', ready: true })
    expect(statusOf(rowOf(cloud.container, 'Rig the fox')).disabled).toBe(true)
    expect(statusOf(rowOf(cloud.container, 'Rig the fox')).getAttribute('title')).toBe(NO_TEAM)
  })

  it('before the permissions are known nothing is greyed (loading is never denied)', () => {
    const { container } = mount({ tasks: [reviewing], myRoleByProject: {}, staffedByProject: { p1: true } }, { role: null, ready: false })
    expect(statusOf(rowOf(container, 'Rig the fox')).disabled).toBe(false)
  })
})
