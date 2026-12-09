/** @vitest-environment jsdom */
// =============================================================================
// taskWindowGate.test.jsx — build 6 (0150/0151): the task window's gate, and
// its web links.
//
// The database's rule (0151): a REVIEWER seat works on its own task (one whose
// assignee is the reviewer) — its fields and its links — but may not hand it
// to someone else, put it in the Trash or delete it; a project with NO team is
// closed to company users; the Local Server has no roles at all. The window
// (TaskDetailPopup) used to build its gate context by hand, without `noRoles`,
// and its fields wrote through a funnel that checked nothing. Pinned here, the
// window mounted for real:
//   · a reviewer's own task: every field theirs (a change writes), its
//     Assignee and Delete greyed with the entity sentence, and a web link
//     added and removed;
//   · another person's task: every field greyed with "Reviewers can change
//     only the tasks assigned to them…", and nothing written;
//   · a company user with no seat on a project with no team: everything
//     greyed with the no-team sentence;
//   · the Local Server (no roles, no roster): everything open; an unloaded
//     roster reads as loading, never as denied;
//   · the web-link form refuses a javascript: address and a spaced one in
//     plain words, and draws only http(s) addresses as links;
//   · the Dashboard's window takes the task's own project's gate
//     (ctx.projectAccess), not the one open in R.A.B.B.I.T.
// =============================================================================

import { describe, it, expect, afterEach, vi } from 'vitest'
import { render, screen, cleanup, fireEvent, within, waitFor } from '@testing-library/react'
import { _resetOverlaysForTests } from '../../../ui/overlay'
import { projectActionDeniedReason } from '../../../permissions/projectRoleMatrix'

const holder = vi.hoisted(() => ({ rabbit: null, perms: null }))
vi.mock('../../../cloud/auth/supabaseClient', () => ({ supabase: {}, hydrateSupabase: async () => {} }))
vi.mock('../state/RabbitProvider', () => ({ useRabbit: () => holder.rabbit }))
vi.mock('../../../permissions/usePermissions', () => ({ usePermissions: () => holder.perms }))
vi.mock('../../../components/TeamMembers/useRosterMembers', () => ({
  useRosterMembers: () => ({ members: [{ id: 'u-sam', name: 'Sam' }, { id: 'u-lee', name: 'Lee' }], mode: 'supabase' }),
}))
vi.mock('../../../components/RateCard/useRateCard', () => ({ useRateCard: () => ({ entries: [] }) }))
vi.mock('./FileManager', () => ({ default: () => null }))

const { default: TaskDetailPopup } = await import('./TaskDetailPopup')
const { webLinkProblem, webLinkHref, WEB_LINK_URL_MAX, WEB_LINK_LABEL_MAX } = await import('./TaskLinksList')

afterEach(() => { cleanup(); _resetOverlaysForTests(); holder.rabbit = null; holder.perms = null })

// The sentences, from the rule itself (projectRoleMatrix.js), never retyped.
const REVIEWER_ENTITY = projectActionDeniedReason({ appRole: 'user', projectRole: 'reviewer', isStaffed: true }, 'project.entity.write')
const NOT_YOURS = 'Reviewers can change only the tasks assigned to them. Ask a project manager to assign it to you.'
const NO_TEAM = projectActionDeniedReason({ appRole: 'user', projectRole: null, isStaffed: false }, 'project.entity.write')

const LINKS = () => [
  { id: 'l1', task_id: 't1', label: 'Reference board', url: 'https://example.com/board', created_at: '2026-12-01T09:00:00Z' },
  { id: 'l2', task_id: 't1', label: null, url: 'http://example.com/notes', created_at: '2026-12-02T09:00:00Z' },
  { id: 'l9', task_id: 't9', label: 'Another task\'s', url: 'https://example.com/other', created_at: '2026-12-01T09:00:00Z' },
]

/**
 * The window over one task, as the Tasks tab opens it: the provider's context
 * is the window's (`useRabbit()` and the `ctx` prop are one object).
 */
function open({ role = 'user', userId = 'u-sam', ready = true, task = {}, ...over } = {}) {
  holder.perms = { role, ready, userId, can: () => false }
  const ctx = {
    tasks: [{ id: 't1', title: 'Rig the storm lantern', status: 'in_progress', priority: 'high', assignee_id: 'u-sam', reviewer_id: null, phase_id: null, ...task }],
    assets: [], phases: [{ id: 'ph1', name: 'Build' }], project: { id: 'p1' },
    scenes: [], shots: [], levels: [], experiences: [],
    taskItems: [], taskItemsAvailable: true,
    taskLinks: LINKS(),
    teamAssignments: [], managedFiles: [],
    updateTask: vi.fn(), deleteTask: vi.fn(),
    addTaskItem: vi.fn(async () => ({})), removeTaskItem: vi.fn(async () => {}),
    addTaskLink: vi.fn(async () => ({})), removeTaskLink: vi.fn(async () => {}),
    myProjectRole: 'reviewer', projectIsStaffed: true, projectRosterReady: true,
    adapterMode: 'supabase', authUserId: userId, activeProjectId: 'p1',
    ...over,
  }
  holder.rabbit = ctx
  render(<TaskDetailPopup taskId="t1" ctx={ctx} onClose={() => {}} />)
  return ctx
}

/** The greyed wrapper around a control (GatedAction), or null when it is live. */
const greyed = (el) => el.closest('[aria-disabled="true"]')
const reasonOf = (el) => greyed(el)?.getAttribute('title') ?? null
const field = (label) => screen.getByLabelText(label)
const webLinks = () => screen.getByRole('region', { name: 'Web links' })
const addLink = () => within(webLinks()).getByRole('button', { name: 'Add link' })

describe('a reviewer on their own task (its assignee is them)', () => {
  it('changes its fields: each is live and writes', () => {
    const ctx = open()
    for (const label of ['Status', 'Priority', 'Phase', 'Reviewer', 'Role', 'Bid days', 'Start date', 'End date']) {
      expect(greyed(field(label)), label).toBeNull()
    }
    fireEvent.change(field('Status'), { target: { value: 'pending_review' } })
    expect(ctx.updateTask).toHaveBeenCalledWith('t1', { status: 'pending_review' })
    fireEvent.change(field('End date'), { target: { value: '2026-12-18' } })
    expect(ctx.updateTask).toHaveBeenCalledWith('t1', { end_date: '2026-12-18' })
    // The title and the description open their editors.
    expect(document.querySelector('.rb-task-textblock[data-size="line"]').tagName).toBe('BUTTON')
    expect(screen.getByRole('button', { name: 'Click to add a description…' })).toBeTruthy()
  })

  it('cannot hand it to someone else or delete it: the Assignee and Delete are greyed with the entity sentence, and the assignee is not written', () => {
    const ctx = open()
    expect(reasonOf(field('Assignee'))).toBe(REVIEWER_ENTITY)
    fireEvent.change(field('Assignee'), { target: { value: 'u-lee' } })
    expect(ctx.updateTask).not.toHaveBeenCalled()
    expect(reasonOf(screen.getByRole('button', { name: 'Delete task' }))).toBe(REVIEWER_ENTITY)
    // Its items are the entity gate's too (0151: a task's attachments).
    expect(greyed(screen.getByRole('button', { name: 'Add an item' }))).not.toBeNull()
  })

  it('lists its web links (only its own), adds one and removes one', async () => {
    const ctx = open()
    const region = webLinks()
    // Oldest first; a label, or the address when there is none.
    expect(within(region).getAllByRole('link').map(a => a.textContent)).toEqual(['Reference board', 'http://example.com/notes'])
    expect(within(region).queryByText('Another task\'s')).toBeNull()
    const board = within(region).getByRole('link', { name: 'Reference board' })
    expect(board.getAttribute('href')).toBe('https://example.com/board')
    expect(board.getAttribute('target')).toBe('_blank')
    expect(board.getAttribute('rel')).toBe('noopener noreferrer')
    expect(greyed(addLink())).toBeNull()

    fireEvent.change(within(region).getByLabelText('Address'), { target: { value: '  https://example.com/spec  ' } })
    fireEvent.change(within(region).getByLabelText('Label (optional)'), { target: { value: 'Spec' } })
    fireEvent.click(addLink())
    await waitFor(() => expect(ctx.addTaskLink).toHaveBeenCalledWith({ task_id: 't1', url: 'https://example.com/spec', label: 'Spec' }))
    // The form empties once the link is in.
    await waitFor(() => expect(within(region).getByLabelText('Address').value).toBe(''))

    fireEvent.click(within(region).getByRole('button', { name: 'Remove the link Reference board' }))
    await waitFor(() => expect(ctx.removeTaskLink).toHaveBeenCalledWith('l1'))
  })

  it('a link with no label is added with a null label, and a refused write is said in the provider\'s words', async () => {
    const ctx = open()
    ctx.addTaskLink.mockRejectedValueOnce(new Error('new row violates check constraint'))
    fireEvent.change(within(webLinks()).getByLabelText('Address'), { target: { value: 'https://example.com/x' } })
    fireEvent.click(addLink())
    await waitFor(() => expect(within(webLinks()).getByRole('alert').textContent).toBe('The link was not added: new row violates check constraint'))
    expect(ctx.addTaskLink).toHaveBeenCalledWith({ task_id: 't1', url: 'https://example.com/x', label: null })
    // The address stays, to be corrected.
    expect(within(webLinks()).getByLabelText('Address').value).toBe('https://example.com/x')
  })
})

// 0151: a task's asset_id, scene_id and shot_id become its items in the
// database (fn_tasks_sync_items), which only can_write_project writes. Where
// the window shows the Placement pickers (a backend that keeps no items), a
// reviewer's own task is refused them as its assignee is.
describe('a reviewer\'s own task, where the window shows the Placement pickers (no items kept)', () => {
  const PLACED = {
    taskItemsAvailable: false, taskItems: undefined,
    project: { id: 'p1', scenes_enabled: true, levels_enabled: true },
    assets: [{ id: 'a1', name: 'Storm Lantern' }],
    scenes: [{ id: 's1', name: 'The storm' }], shots: [{ id: 'h1', scene_id: 's1', name: 'Rain on the glass' }],
    levels: [{ id: 'l1', name: 'Harbour' }],
  }
  it('the Asset, Scene, Shot and Level pickers are greyed with the entity sentence, and a change is not written', () => {
    const ctx = open(PLACED)
    for (const label of ['Asset', 'Scene', 'Shot', 'Level']) expect(reasonOf(field(label)), label).toBe(REVIEWER_ENTITY)
    // jsdom lets a change through the greyed wrapper; the window's funnel refuses it.
    fireEvent.change(field('Asset'), { target: { value: 'a1' } })
    fireEvent.change(field('Scene'), { target: { value: 's1' } })
    fireEvent.change(field('Level'), { target: { value: 'l1' } })
    expect(ctx.updateTask).not.toHaveBeenCalled()
    // Its own fields stay theirs.
    expect(greyed(field('Status'))).toBeNull()
    fireEvent.change(field('Status'), { target: { value: 'pending_review' } })
    expect(ctx.updateTask).toHaveBeenCalledWith('t1', { status: 'pending_review' })
  })

  it('CONTROL: a member seat places the task', () => {
    const ctx = open({ ...PLACED, myProjectRole: 'member' })
    for (const label of ['Asset', 'Scene', 'Shot', 'Level']) expect(greyed(field(label)), label).toBeNull()
    fireEvent.change(field('Asset'), { target: { value: 'a1' } })
    expect(ctx.updateTask).toHaveBeenCalledWith('t1', { asset_id: 'a1' })
    fireEvent.change(field('Scene'), { target: { value: 's1' } })
    expect(ctx.updateTask).toHaveBeenCalledWith('t1', { scene_id: 's1', shot_id: null })
  })
})

describe('a reviewer on another person\'s task', () => {
  it('every field is greyed with the reviewer sentence, and nothing is written', () => {
    const ctx = open({ task: { assignee_id: 'u-lee' } })
    for (const label of ['Status', 'Priority', 'Phase', 'Reviewer', 'Role', 'Bid days', 'Start date', 'End date', 'Assignee']) {
      expect(reasonOf(field(label)), label).toBe(NOT_YOURS)
    }
    fireEvent.change(field('Status'), { target: { value: 'final' } })
    fireEvent.change(field('Priority'), { target: { value: 'low' } })
    expect(ctx.updateTask).not.toHaveBeenCalled()
    // The title and the words are read-only, the reason on hover.
    expect(document.querySelector('.rb-task-textblock[data-size="line"]')).toBeNull()
    expect(document.querySelector('.rb-task-readout[title]').getAttribute('title')).toBe(NOT_YOURS)
    expect(screen.queryByRole('button', { name: 'Click to add a description…' })).toBeNull()
    expect(screen.getByText('No description').getAttribute('title')).toBe(NOT_YOURS)
    // Delete is the entity gate's.
    expect(reasonOf(screen.getByRole('button', { name: 'Delete task' }))).toBe(REVIEWER_ENTITY)
  })

  it('its web links are listed, and adding or removing one is greyed with the reviewer sentence', async () => {
    const ctx = open({ task: { assignee_id: 'u-lee' } })
    expect(within(webLinks()).getByRole('link', { name: 'Reference board' })).toBeTruthy()
    expect(reasonOf(addLink())).toBe(NOT_YOURS)
    const remove = within(webLinks()).getByRole('button', { name: 'Remove the link Reference board' })
    expect(reasonOf(remove)).toBe(NOT_YOURS)
    // Refused in the handlers as well as greyed (a click jsdom lets through).
    fireEvent.change(within(webLinks()).getByLabelText('Address'), { target: { value: 'https://example.com/y' } })
    fireEvent.click(addLink())
    fireEvent.click(remove)
    await Promise.resolve()
    expect(ctx.addTaskLink).not.toHaveBeenCalled()
    expect(ctx.removeTaskLink).not.toHaveBeenCalled()
  })

  it('CONTROL: the same task with a member seat is the member\'s to change', () => {
    const ctx = open({ task: { assignee_id: 'u-lee' }, myProjectRole: 'member' })
    for (const label of ['Status', 'Assignee']) expect(greyed(field(label)), label).toBeNull()
    expect(greyed(screen.getByRole('button', { name: 'Delete task' }))).toBeNull()
    fireEvent.change(field('Assignee'), { target: { value: 'u-sam' } })
    expect(ctx.updateTask).toHaveBeenCalledWith('t1', { assignee_id: 'u-sam' })
  })
})

describe('a company user with no seat on a project with no team (0151)', () => {
  it('everything is greyed with the no-team sentence — even their own task', () => {
    const ctx = open({ myProjectRole: null, projectIsStaffed: false })
    for (const label of ['Status', 'Priority', 'Assignee', 'Start date']) expect(reasonOf(field(label)), label).toBe(NO_TEAM)
    expect(reasonOf(screen.getByRole('button', { name: 'Delete task' }))).toBe(NO_TEAM)
    expect(reasonOf(addLink())).toBe(NO_TEAM)
    fireEvent.change(field('Status'), { target: { value: 'final' } })
    expect(ctx.updateTask).not.toHaveBeenCalled()
  })

  it('an unloaded roster is "loading", never "no team": nothing is greyed until it arrives', () => {
    open({ myProjectRole: null, projectIsStaffed: false, projectRosterReady: false })
    for (const label of ['Status', 'Assignee']) expect(greyed(field(label)), label).toBeNull()
    expect(greyed(screen.getByRole('button', { name: 'Delete task' }))).toBeNull()
  })
})

describe('the Local Server (adapterMode local_server: no roles, no roster)', () => {
  it('keeps every control open, whoever the task is assigned to', () => {
    const ctx = open({ role: null, userId: null, adapterMode: 'local_server', myProjectRole: null, projectIsStaffed: false, task: { assignee_id: 'u-lee' } })
    for (const label of ['Status', 'Priority', 'Phase', 'Assignee', 'Start date']) expect(greyed(field(label)), label).toBeNull()
    expect(greyed(screen.getByRole('button', { name: 'Delete task' }))).toBeNull()
    expect(greyed(addLink())).toBeNull()
    fireEvent.change(field('Assignee'), { target: { value: 'u-sam' } })
    expect(ctx.updateTask).toHaveBeenCalledWith('t1', { assignee_id: 'u-sam' })
  })

  it('CONTROL: the same reader on the cloud is shut out by the no-team rule', () => {
    open({ role: 'user', userId: null, adapterMode: 'supabase', myProjectRole: null, projectIsStaffed: false, task: { assignee_id: 'u-lee' } })
    expect(reasonOf(field('Status'))).toBe(NO_TEAM)
  })
})

describe('the web-link form says what is wrong, before anything is sent', () => {
  const tryAdd = async (url, label = '') => {
    fireEvent.change(within(webLinks()).getByLabelText('Address'), { target: { value: url } })
    fireEvent.change(within(webLinks()).getByLabelText('Label (optional)'), { target: { value: label } })
    fireEvent.click(addLink())
    await Promise.resolve()
    return within(webLinks()).queryByRole('alert')?.textContent ?? null
  }

  it('refuses a javascript: address and a spaced one in plain words, and writes nothing', async () => {
    const ctx = open()
    expect(await tryAdd('javascript:alert(1)')).toBe('The address must start with https:// or http://.')
    expect(await tryAdd('https://example.com/a b')).toBe('An address cannot have spaces in it.')
    expect(await tryAdd('')).toBe('Type the address of the page, starting with https:// or http://.')
    expect(await tryAdd('https://')).toBe('Type the rest of the address after https://')
    expect(await tryAdd(`https://example.com/${'a'.repeat(WEB_LINK_URL_MAX)}`)).toBe(`The address is too long: it can have at most ${WEB_LINK_URL_MAX} characters.`)
    expect(await tryAdd('https://example.com', 'x'.repeat(WEB_LINK_LABEL_MAX + 1))).toBe(`The label is too long: it can have at most ${WEB_LINK_LABEL_MAX} characters.`)
    expect(ctx.addTaskLink).not.toHaveBeenCalled()
    // Typing again clears the words.
    fireEvent.change(within(webLinks()).getByLabelText('Address'), { target: { value: 'https://example.com/z' } })
    expect(within(webLinks()).queryByRole('alert')).toBeNull()
  })

  it('the rule is the database\'s (0150\'s task_links_url_chk): http or https in any case, no space anywhere, at most 2000 characters', () => {
    expect(webLinkProblem('HTTPS://Example.com/Path?q=1')).toBeNull()
    expect(webLinkProblem('http://x')).toBeNull()
    expect(webLinkProblem(`https://${'a'.repeat(WEB_LINK_URL_MAX - 'https://'.length)}`)).toBeNull()
    expect(webLinkProblem(`https://${'a'.repeat(WEB_LINK_URL_MAX - 'https://'.length + 1)}`)).toMatch(/too long/)
    expect(webLinkProblem('https://example.com/\ttab')).toMatch(/spaces/)
    expect(webLinkProblem('ftp://example.com')).toMatch(/must start with/)
    expect(webLinkProblem('data:text/html,hi')).toMatch(/must start with/)
    expect(webLinkProblem('example.com')).toMatch(/must start with/)
    // A label of 200 characters is allowed, counted as characters (an emoji is one).
    expect(webLinkProblem('https://example.com', '🙂'.repeat(WEB_LINK_LABEL_MAX))).toBeNull()
  })
})

describe('a stored address is a link only when it is http:// or https://', () => {
  it('an old row with any other address (before 0150\'s check) is its words, never a live anchor', () => {
    open({ taskLinks: [
      { id: 'b1', task_id: 't1', label: 'Old script', url: 'javascript:alert(1)', created_at: '2026-01-01T00:00:00Z' },
      { id: 'b2', task_id: 't1', label: null, url: 'file:///C:/notes.txt', created_at: '2026-01-02T00:00:00Z' },
    ] })
    expect(within(webLinks()).queryAllByRole('link')).toEqual([])
    expect(within(webLinks()).getByText('Old script').tagName).toBe('SPAN')
    expect(within(webLinks()).getByText('file:///C:/notes.txt').tagName).toBe('SPAN')
    expect(webLinkHref('javascript:alert(1)')).toBeNull()
    expect(webLinkHref(' https://example.com')).toBeNull()
    expect(webLinkHref('https://example.com')).toBe('https://example.com')
  })

  it('a task with no links says so', () => {
    open({ taskLinks: [] })
    expect(within(webLinks()).getByText('No web links yet')).toBeTruthy()
  })
})

describe('the Dashboard\'s window (a task of any project)', () => {
  it('takes its task\'s project\'s gate from ctx.projectAccess, not the open project\'s, and shows no web links (it holds none)', () => {
    holder.perms = { role: 'user', ready: true, userId: 'u-sam', can: () => false }
    // R.A.B.B.I.T. has another project open, where this person is a manager.
    holder.rabbit = { myProjectRole: 'manager', projectIsStaffed: true, projectRosterReady: true, adapterMode: 'supabase', authUserId: 'u-sam' }
    const gateCtx = { appRole: 'user', projectRole: 'reviewer', isStaffed: true, ready: true, noRoles: false }
    const ctx = {
      tasks: [{ id: 't1', title: 'Rig the storm lantern', status: 'in_progress', priority: 'high', assignee_id: 'u-lee', project_id: 'p2' }],
      assets: [], phases: [], project: { id: 'p2', title: 'Zenith' }, scenes: [], shots: [], levels: [], experiences: [],
      teamAssignments: [], managedFiles: [], refreshManagedFiles: () => {},
      myProjectRole: 'reviewer', projectIsStaffed: true, activeProjectId: 'p2',
      projectAccess: { gateCtx, canWrite: false, writeReason: REVIEWER_ENTITY },
      updateTask: vi.fn(), deleteTask: vi.fn(() => false),
    }
    render(<TaskDetailPopup taskId="t1" ctx={ctx} onClose={() => {}} />)
    expect(reasonOf(field('Status'))).toBe(NOT_YOURS)
    expect(reasonOf(screen.getByRole('button', { name: 'Delete task' }))).toBe(REVIEWER_ENTITY)
    fireEvent.change(field('Status'), { target: { value: 'final' } })
    expect(ctx.updateTask).not.toHaveBeenCalled()
    expect(screen.queryByRole('region', { name: 'Web links' })).toBeNull()
  })
})
