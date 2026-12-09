/** @vitest-environment jsdom */
// =============================================================================
// scenesViews.test.jsx — VW1e step 2 (2026-10-25): the custom views on the
// Scenes and Shots tables, mounted inside the REAL provider over the dev
// fixtures (the cloud's twin in memory; assetsViews.test.jsx's harness), as a
// person uses them. docs/design/CUSTOM_VIEWS_DESIGN.md §4.1, §4.3, §4.8 and
// §6 (the Scenes step), as VW1e's step 0 review corrected them (§11 round 6);
// her answers by number: Q5 (the bookmark becomes the Views button), Q16 (two
// lists, one per table), Q17 (the old saved views are not carried over),
// Q-J (the columns in front of the name), defect 3 (each table keeps its own
// filters, sorts and grouping). Each rule has a CONTROL its absence fails.
// =============================================================================
import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest'
import { render, screen, cleanup, act, waitFor, fireEvent, within } from '@testing-library/react'
import { mountRabbit } from '../../state/mountRabbit'
import { _resetOverlaysForTests } from '../../../../ui/overlay'
import { ToastProvider } from '../../../../ui/Toast'

const holder = vi.hoisted(() => ({ adapter: null, projectId: null }))
const seat = vi.hoisted(() => ({ canWrite: true }))
// The company's roster (0150's "Assigned to" picker reads it): one person
// unless a test names others.
const ROSTER = [{ id: 'teammate-mara', name: 'Mara Okonkwo' }]
const roster = vi.hoisted(() => ({ members: null }))
// The real provider and the whole Scenes page: the Tasks harness's 20 s.
vi.setConfig({ testTimeout: 20_000 })

vi.mock('../../adapters', () => ({
  selectAdapter: () => holder.adapter,
  ADAPTER_MODES: ['supabase', 'local_server', 'google_drive'],
  adapterSupportsWrites: () => true,
}))
vi.mock('../../adapters/supabaseAdapter', () => ({ resetSupabaseAdapter: () => {} }))
vi.mock('../../../../cloud/auth/supabaseClient', () => ({
  supabase: {
    auth: {
      onAuthStateChange: () => ({ data: { subscription: { unsubscribe() {} } } }),
      getSession: async () => ({ data: { session: null } }),
    },
  },
  hydrateSupabase: async () => {},
}))
vi.mock('../../../../lib/localData', () => ({
  hasLocalServer: () => false,
  loadOtterSettings: async () => ({ rabbit: { adapterMode: 'supabase', activeProjectId: holder.projectId } }),
  saveOtterSettings: async () => {},
}))
vi.mock('../../../../dev/devFixtures', async (importOriginal) => ({ ...(await importOriginal()), devFixtures: () => null }))
vi.mock('../../intake/pipeline', () => ({ runIngestion: vi.fn() }))
vi.mock('../../../../permissions/usePermissions', () => ({ usePermissions: () => ({ can: () => true, role: 'admin', ready: true }) }))
vi.mock('../../../../permissions/projectRoleMatrix', async (importOriginal) => ({
  ...(await importOriginal()),
  canOnProject: () => seat.canWrite,
  projectActionDeniedReason: () => (seat.canWrite ? null : 'Only the project\'s editors can change this.'),
}))
vi.mock('../../../../components/TeamMembers/useRosterMembers', () => ({
  useRosterMembers: () => ({ members: roster.members, mode: 'supabase' }),
}))
vi.mock('../../components/EditHistoryDrawer', () => ({ default: () => null }))

const { buildDevFixtures } = await import('../../../../dev/fixtures/install')
const { PROJECT_ID } = await import('../../../../dev/fixtures/data/project')
holder.projectId = PROJECT_ID
const { RabbitProvider, useRabbit } = await import('../../state/RabbitProvider')
const { default: ScenesView } = await import('../ScenesView')
const { scenesDescription, shotsDescription, scenesTableColumns, sceneTableMin, nestColumnsOf } = await import('./scenesTableView')

let ctx = null
function Probe() { ctx = useRabbit(); return null }
let fx = null

const run = (fn) => act(async () => { await fn() })
const sceneRows = () => [...document.querySelectorAll('table.rb-scene-table-scenes > tbody > tr .rb-scene-check')]
// mount() goes through state/mountRabbit.js, the gap-safe render and waits (N1; OUTSTANDING FX14-01).
async function mount(adapter = fx.rabbitAdapter()) {
  holder.adapter = adapter
  await mountRabbit(<ToastProvider><RabbitProvider><Probe /><ScenesView pageActive /></RabbitProvider></ToastProvider>, { adapter, ctx: () => ctx, until: [
    () => expect(ctx?.project?.id).toBe(PROJECT_ID),
    () => expect(screen.getByRole('button', { name: /^Views: / })).toBeTruthy(),
    () => expect(sceneRows().length).toBeGreaterThan(0),
  ] })
}
const viewsButton = () => screen.getByRole('button', { name: /^Views: / })
const openViews = () => fireEvent.click(viewsButton())
const dropdown = () => screen.queryByRole('dialog', { name: /^Views/ })
const bar = () => document.querySelector('.rb-tv-bar')
const count = () => document.querySelector('.rb-scene-count').textContent
const toShots = () => fireEvent.click(screen.getByRole('tab', { name: 'Shots' }))
const toScenes = () => fireEvent.click(screen.getByRole('tab', { name: 'Scenes' }))
const groupBy = (value) => fireEvent.change(screen.getByRole('combobox', { name: 'Group' }), { target: { value } })
const sortBy = (value) => fireEvent.change(screen.getByRole('combobox', { name: 'Sort' }), { target: { value } })
const escape = () => fireEvent.keyDown(document.activeElement || document.body, { key: 'Escape' })
const liveScenes = () => fx.store.scenes.filter(s => s.project_id === PROJECT_ID && !s.deleted_at)
const liveShots = () => fx.store.shots.filter(s => s.project_id === PROJECT_ID && !s.deleted_at)
const firstSceneName = () => sceneRows()[0].getAttribute('aria-label').replace(/^Select /, '')
const menuItems = () => [...document.querySelectorAll('.ui-menu .ui-menu-item')].map(b => b.textContent)
function openCard(name) {
  openViews()
  fireEvent.click(within(dropdown()).getByRole('button', { name: new RegExp(`^${name}:`) }))
}
async function saveAsNew(name) {
  fireEvent.click(within(bar()).getByRole('button', { name: 'Save as new view' }))
  const field = within(bar()).getByRole('textbox', { name: 'View name' })
  fireEvent.change(field, { target: { value: name } })
  await run(async () => { fireEvent.keyDown(field, { key: 'Enter' }) })
}

beforeEach(() => { fx = buildDevFixtures(); seat.canWrite = true; roster.members = ROSTER })
afterEach(() => { cleanup(); _resetOverlaysForTests(); ctx = null; fx = null; localStorage.clear(); vi.restoreAllMocks() })

describe('two lists, one per table (Q5, Q16, Q17)', () => {
  it('the Views button is the list of the table on screen; a view saved on Scenes is on the Scenes list only', async () => {
    await mount()
    expect([viewsButton().textContent, viewsButton().getAttribute('data-table')]).toEqual(['All', 'scenes'])
    groupBy('status')
    expect(bar().textContent).toContain('All: changed for now')
    await saveAsNew('By status')
    const stored = fx.store.tableViews.find(v => v.name === 'By status')
    expect(stored).toMatchObject({ table_key: 'scenes', project_id: PROJECT_ID })
    expect(stored.config.group).toMatchObject({ field: 'status' })
    expect(viewsButton().textContent).toBe('By status')
    // The Shots table: its own list, its own view on screen, no change of its own.
    toShots()
    expect([viewsButton().textContent, viewsButton().getAttribute('data-table')]).toEqual(['All', 'shots'])
    expect(bar()).toBeNull()
    openViews()
    expect(within(dropdown()).getByRole('grid').textContent).not.toContain('By status')
    escape()
    // CONTROL: back on Scenes, its view is still the one on screen.
    toScenes()
    expect(viewsButton().textContent).toBe('By status')
  })
  it('Q17: the browser\'s old Scenes views are removed on the first load; CONTROL: the Assets table\'s key stays until its table loads', async () => {
    localStorage.setItem('rabbit_scene_saved_views', '[{"id":"1","name":"Old"}]')
    localStorage.setItem('rabbit_asset_saved_views', '[]')
    await mount()
    expect(localStorage.getItem('rabbit_scene_saved_views')).toBeNull()
    expect(localStorage.getItem('rabbit_asset_saved_views')).toBe('[]')
    openViews()
    expect(within(dropdown()).getByRole('grid').textContent).not.toContain('Old')
  })
})

describe('each table keeps its own (defect 3)', () => {
  it('a filter on Shots leaves the Scenes table whole; the change for now is the Shots view\'s alone', async () => {
    await mount()
    const scenesAll = `${liveScenes().length}/${liveScenes().length}`
    expect(count()).toBe(scenesAll)
    toShots()
    fireEvent.click(screen.getByRole('button', { name: 'Filter' }))
    fireEvent.click(screen.getByRole('button', { name: 'Add filter' }))
    const row = document.querySelector('.rb-scene-filters .rb-tv-filter-row')
    fireEvent.change(within(row).getByRole('combobox', { name: 'Field' }), { target: { value: 'name' } })
    fireEvent.change(within(row).getByRole('textbox', { name: 'Value' }), { target: { value: 'no such shot anywhere' } })
    expect(count()).toBe(`0/${liveShots().length}`)
    expect(ctx.viewDraftOf('shots').config.filters).toEqual([{ field: 'name', op: 'contains', values: ['no such shot anywhere'] }])
    // CONTROL: the Scenes table shows every scene; its view has no change.
    toScenes()
    expect(count()).toBe(scenesAll)
    expect(ctx.viewDraftOf('scenes')).toBeFalsy()
    expect(screen.getByRole('button', { name: 'Filter' })).toBeTruthy()
  })
})

describe('List order and the view\'s sort (S3b; step 0 finding 2)', () => {
  it('with a list on screen the empty sort reads List order; a sort takes Move up and Move down out of the row\'s shot-list menu; CONTROL: Reset brings them back', async () => {
    await mount()
    const sort = screen.getByRole('combobox', { name: 'Sort' })
    expect([sort.value, sort.options[0].textContent]).toEqual(['', 'List order'])
    const name = firstSceneName()
    fireEvent.click(screen.getByRole('button', { name: `Shot list actions for ${name}` }))
    expect(menuItems()).toEqual(expect.arrayContaining(['Move up', 'Move down', 'Remove from this list']))
    escape()
    // The Sort card says what the empty sort is on this page.
    openCard('Sort')
    expect(dropdown().textContent).toContain('List order.')
    escape()
    escape()
    sortBy('name')
    expect(bar()).not.toBeNull()
    fireEvent.click(screen.getByRole('button', { name: `Shot list actions for ${firstSceneName()}` }))
    expect(menuItems()).toContain('Remove from this list')
    expect(menuItems()).not.toContain('Move up')
    escape()
    fireEvent.click(within(bar()).getByRole('button', { name: 'Reset' }))
    expect(bar()).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: `Shot list actions for ${name}` }))
    expect(menuItems()).toContain('Move up')
  })
})

describe('the columns in front of the name (Q-J; step 0 findings 1 and 7)', () => {
  it('hiding the Number on Scenes is a change kept in leading; the list drag\'s grip moves into the name cell', async () => {
    await mount()
    const body = 'table.rb-scene-table-scenes > tbody'
    expect(document.querySelector(`${body} td.rb-scene-num-cell[data-grip="true"]`)).not.toBeNull()
    expect(document.querySelector(`${body} td.rb-scene-name-cell[data-grip="true"]`)).toBeNull()
    openCard('Fields')
    const grid = within(dropdown()).getByRole('grid', { name: 'Fields' })
    fireEvent.click(within(grid).getByRole('switch', { name: 'Show Number' }))
    // The leading list in its one order (the arrow, the picture, the number).
    expect(ctx.viewDraftOf('scenes').config.leading).toEqual([
      { key: 'expand', visible: true }, { key: 'thumbnail', visible: true }, { key: 'scene_number', visible: false },
    ])
    expect(bar()).not.toBeNull()
    expect(document.querySelector(`${body} td.rb-scene-num-cell`)).toBeNull()
    // CONTROL: the grip is still there to drag, before the name's words.
    expect(document.querySelector(`${body} td.rb-scene-name-cell[data-grip="true"]`)).not.toBeNull()
  })
  it('on the Shots gallery the card\'s number is one of the card\'s lines (her Q-P2: one field list): the Card fields list it at its place on the card, and hiding it takes it off every card', async () => {
    await mount()
    toShots()
    fireEvent.click(screen.getByRole('tab', { name: 'Gallery' }))
    const nums = () => document.querySelectorAll('.rb-scene-gallery .rb-scene-card-num').length
    expect(nums()).toBeGreaterThan(0)
    openCard('Fields')
    const grid = within(dropdown()).getByRole('grid', { name: 'Card fields' })
    // The card's own order (code review round 1, R1-7): the number after the description.
    const names = within(grid).getAllByRole('row').map(r => r.querySelector('.rb-tv-field-name').textContent)
    expect(names.slice(0, 3)).toEqual(['Description', 'Number', 'Status'])
    const numberRow = within(grid).getAllByRole('row')[1]
    // A leading column keeps its place: no handle to move it.
    expect(numberRow.querySelector('.rb-tv-handle')).toBeNull()
    fireEvent.click(within(numberRow).getByRole('switch', { name: 'Show Number' }))
    expect(nums()).toBe(0)
    expect(ctx.viewDraftOf('shots').config.leading).toEqual(expect.arrayContaining([{ key: 'shot_number', visible: false }]))
    // CONTROL: the Scenes table's leading list is its own, untouched.
    expect(ctx.viewDraftOf('scenes')).toBeFalsy()
    // Show all and Hide all reach the card's number too (R1-7).
    fireEvent.click(within(dropdown()).getByRole('button', { name: 'Show all' }))
    expect(nums()).toBeGreaterThan(0)
    fireEvent.click(within(dropdown()).getByRole('button', { name: 'Hide all' }))
    expect(nums()).toBe(0)
  })
})

describe('code review round 1', () => {
  const labels = () => [...document.querySelectorAll('.rb-scene-group-label')].map(n => n.textContent.trim())
  it('R1-1: a name being typed for the Scenes view stays with Scenes: the Shots bar opens without it', async () => {
    await mount()
    toShots()
    groupBy('status')
    expect(bar()).not.toBeNull()
    toScenes()
    groupBy('status')
    fireEvent.click(within(bar()).getByRole('button', { name: 'Save as new view' }))
    fireEvent.change(within(bar()).getByRole('textbox', { name: 'View name' }), { target: { value: 'Scenes by status' } })
    toShots()
    expect(bar()).not.toBeNull()
    expect(within(bar()).queryByRole('textbox', { name: 'View name' })).toBeNull()
    expect(within(bar()).getByRole('button', { name: 'Save as new view' })).toBeTruthy()
    expect(fx.store.tableViews.filter(v => v.name === 'Scenes by status')).toHaveLength(0)
  })
  it('R1-3: the Scenes table\'s nested-only columns keep the nest\'s order: a switch, no handle, no Move buttons; CONTROL: a column that moves has them, the last one stopping short of them', async () => {
    await mount()
    openCard('Fields')
    const grid = within(dropdown()).getByRole('grid', { name: 'Fields' })
    const rowOf = (label) => within(grid).getAllByRole('row').find(r => r.querySelector('.rb-tv-field-name')?.textContent === label)
    for (const label of ['Framing (shots)', 'Camera movement (shots)']) {
      const r = rowOf(label)
      expect(r, label).toBeTruthy()
      expect(r.querySelector('.rb-tv-handle'), label).toBeNull()
      expect(within(r).queryByRole('button', { name: /^Move / }), label).toBeNull()
      expect(within(r).getByRole('switch', { name: 'Show ' + label })).toBeTruthy()
    }
    const frames = rowOf('Frames')
    expect(frames.querySelector('.rb-tv-handle')).not.toBeNull()
    expect(within(frames).getByRole('button', { name: 'Move Frames down' }).disabled).toBe(true)
    expect(within(frames).getByRole('button', { name: 'Move Frames up' }).disabled).toBe(false)
  })
  it('R1-4: a scene and a shot with no status are grouped under Not started, as their dot reads them; no None or Unset group', async () => {
    fx.store.scenes.find(s => s.project_id === PROJECT_ID && !s.deleted_at).status = null
    fx.store.shots.find(s => s.project_id === PROJECT_ID && !s.deleted_at).status = null
    await mount()
    groupBy('status')
    expect(labels().some(l => l.startsWith('Not started'))).toBe(true)
    expect(labels().some(l => l.startsWith('None'))).toBe(false)
    toShots()
    groupBy('status')
    expect(labels().some(l => l.startsWith('Not started'))).toBe(true)
    expect(labels().some(l => l.startsWith('Unset'))).toBe(false)
  })
  it('R1-5: the Shots table sorts by Duration (its frames) and by Takes (how many), as numbers', async () => {
    await mount()
    toShots()
    groupBy('')
    const sort = screen.getByRole('combobox', { name: 'Sort' })
    const values = [...sort.options].map(o => o.value)
    expect(values).toContain('duration')
    const names = () => [...document.querySelectorAll('table.rb-scene-table-shots > tbody > tr .rb-scene-check')].map(b => b.getAttribute('aria-label').replace(/^Select /, ''))
    const shotNamed = (n) => ctx.shots.find(s => (s.name || '') === n)
    sortBy('duration')
    const frames = names().map(n => Number(shotNamed(n)?.frame_count) || 0)
    expect(new Set(frames).size).toBeGreaterThan(1)
    expect(frames).toEqual([...frames].sort((a, b) => a - b))
    // Takes, unconditionally where the backend keeps takes (code review
    // round 2, R2-1: the fixtures do), with its own control.
    expect(ctx.supportsBins).toBe(true)
    expect(values).toContain('takes')
    sortBy('takes')
    const takes = names().map(n => (ctx.shotTakes || []).filter(t => t.shot_id === shotNamed(n)?.id).length)
    expect(new Set(takes).size).toBeGreaterThan(1)
    expect(takes).toEqual([...takes].sort((a, b) => a - b))
  })
  it('R1-8: hiding the Shots arrow takes the nested ticks with the nests; showing it again brings no tick back', async () => {
    await mount()
    const name = firstSceneName()
    const scene = ctx.scenes.find(s => s.name === name)
    const shot = ctx.shots.find(s => s.scene_id === scene.id)
    const row = sceneRows()[0].closest('tr')
    fireEvent.click(within(row).getByRole('button', { name: 'Show shots' }))
    const tick = () => document.querySelector('table.rb-scene-table-scenes .rb-scene-nest-table [aria-label="Select ' + (shot.name || 'Untitled') + '"]')
    fireEvent.click(tick())
    expect(tick().getAttribute('aria-pressed')).toBe('true')
    openCard('Fields')
    fireEvent.click(screen.getByRole('switch', { name: 'Show Shots arrow' }))
    expect(tick()).toBeNull()
    fireEvent.click(screen.getByRole('switch', { name: 'Show Shots arrow' }))
    expect(tick().getAttribute('aria-pressed')).toBe('false')
  })
})

describe('code review round 2', () => {
  it('R2-3: a save that lands after the content tab changed gives the keyboard to no other table\'s Views button; CONTROL: on its own table, to its Views button', async () => {
    await mount()
    groupBy('status')
    fireEvent.click(within(bar()).getByRole('button', { name: 'Save as new view' }))
    const field = within(bar()).getByRole('textbox', { name: 'View name' })
    fireEvent.change(field, { target: { value: 'Scenes by status' } })
    fireEvent.keyDown(field, { key: 'Enter' })
    toShots()
    await run(async () => {})
    await waitFor(() => expect(fx.store.tableViews.find(v => v.name === 'Scenes by status')).toBeTruthy())
    await run(async () => {})
    expect(fx.store.tableViews.find(v => v.name === 'Scenes by status').table_key).toBe('scenes')
    expect(viewsButton().getAttribute('data-table')).toBe('shots')
    expect(document.activeElement).not.toBe(viewsButton())
    // CONTROL: the same on Scenes, staying there.
    toScenes()
    groupBy('type')
    fireEvent.click(within(bar()).getByRole('button', { name: 'Save as new view' }))
    const again = within(bar()).getByRole('textbox', { name: 'View name' })
    fireEvent.change(again, { target: { value: 'Scenes by type' } })
    await run(async () => { fireEvent.keyDown(again, { key: 'Enter' }) })
    await waitFor(() => expect(document.activeElement).toBe(viewsButton()))
    expect(viewsButton().getAttribute('data-table')).toBe('scenes')
  })
  it('R2-6: the Shots table\'s status groups come in the status list\'s order, Not started first, as on Scenes', async () => {
    await mount()
    toShots()
    groupBy('status')
    openCard('Group')
    fireEvent.click(screen.getByRole('switch', { name: 'Hide empty groups' }))
    escape()
    escape()
    const labels = [...document.querySelectorAll('.rb-scene-group-label')].map(n => n.textContent.trim())
    const order = ['Not started', 'In progress', 'Pending review', 'Needs revisions', 'Approved', 'Final', 'Blocked', 'On hold', 'Omitted']
    expect(labels.map(l => order.find(o => l.startsWith(o)))).toEqual(order)
  })
})

// 0150 (build 6): "Assigned to", one person or nobody, on scenes and shots —
// the Tasks table's Assignee field (tasksTableView.js) in each description,
// while the backend keeps it.
describe('0150: "Assigned to" in the Scenes and Shots descriptions', () => {
  const members = [{ id: 'u-sam', name: 'Sam' }, { id: 'u-lee', name: 'Lee' }]
  const allMembers = [...members, { id: 'u-kim', name: 'Kim' }]
  it('a column after Status, a choice to filter by the people offered, a sort by name with nobody last, a grouping; CONTROL: none without it', () => {
    for (const make of [scenesDescription, shotsDescription]) {
      const on = make({ assignees: true, members, allMembers })
      const keys = on.fieldKeys.filter((k) => k !== 'takes')
      expect(keys.indexOf('assignee_id'), make.name).toBe(keys.indexOf('status') + 1)
      expect(on.field('assignee_id'), make.name).toMatchObject({ label: 'Assigned to', filter: 'choice', sortable: true, groupable: true, column: true })
      expect(on.filterFields.map((f) => f.key), make.name).toContain('assignee_id')
      expect(on.sortFields.map((f) => f.key), make.name).toContain('assignee_id')
      expect(on.groupFields.map((f) => f.key), make.name).toContain('assignee_id')
      expect(on.filterOps(on.field('assignee_id')).map((o) => o.value)).toEqual(['is', 'is_not', 'is_empty', 'is_not_empty'])
      // Its choices: the people the picker offers, in their order.
      expect(on.options('assignee_id')).toEqual([{ value: 'u-sam', label: 'Sam' }, { value: 'u-lee', label: 'Lee' }])
      expect(on.valuesOf({ assignee_id: 'u-kim' }, 'assignee_id')).toEqual(['u-kim'])
      expect(on.valuesOf({ assignee_id: null }, 'assignee_id')).toEqual([])
      // By the person's name — Kim, no longer offered, named from the roster — nobody last.
      const rows = [{ id: 1, assignee_id: null }, { id: 2, assignee_id: 'u-sam' }, { id: 3, assignee_id: 'u-kim' }, { id: 4, assignee_id: 'u-lee' }]
      expect([...rows].sort((a, b) => on.compare('assignee_id', a, b)).map((r) => r.id), make.name).toEqual([3, 4, 2, 1])
      const off = make({ assignees: false, members, allMembers })
      expect(off.field('assignee_id'), make.name).toBeNull()
      expect(off.fieldKeys, make.name).not.toContain('assignee_id')
      expect(off.filterFields.map((f) => f.key), make.name).not.toContain('assignee_id')
      expect(off.options('assignee_id'), make.name).toEqual([])
    }
  })
  it('the column takes Status\'s width in the table\'s least width; the nested shot rows do not show it', () => {
    const lead = new Set(['expand', 'thumbnail', 'scene_number'])
    expect(sceneTableMin(scenesTableColumns({ assignees: true }), lead).min).toMatch(/var\(--rb-scene-col-status\) \+ var\(--rb-scene-col-status\) \+ var\(--rb-scene-col-time\)/)
    expect(sceneTableMin(scenesTableColumns(), lead).min).not.toMatch(/var\(--rb-scene-col-status\) \+ var\(--rb-scene-col-status\)/)
    expect(nestColumnsOf(scenesTableColumns({ assignees: true }).map((c) => c.key))).not.toContain('assignee_id')
  })
})

describe('0150: "Assigned to" through the real provider', () => {
  it('a scene row\'s choice writes assignee_id to the scene; the Shots table has the column too', async () => {
    // One person who holds a seat on the fixtures' project: the picker offers them.
    const seated = fx.store.projectMembers.find((m) => m.project_id === PROJECT_ID).user_id
    roster.members = [{ id: seated, name: 'Sam' }, { id: 'u-off-team', name: 'Dana' }]
    await mount()
    const name = firstSceneName()
    const id = ctx.scenes.find((s) => (s.name || 'Untitled') === name).id
    const select = screen.getByRole('combobox', { name: `Assigned to for ${name}` })
    expect([...select.options].map((o) => o.textContent)).toEqual(['—', 'Sam'])
    await run(async () => { fireEvent.change(select, { target: { value: seated } }) })
    await waitFor(() => expect(fx.store.scenes.find((s) => s.id === id).assignee_id).toBe(seated))
    expect(ctx.sceneById(id).assignee_id).toBe(seated)
    expect(select.value).toBe(seated)
    toShots()
    expect([...document.querySelectorAll('table.rb-scene-table-shots thead th')].map((th) => th.textContent)).toContain('Assigned to')
  })
})
