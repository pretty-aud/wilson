/** @vitest-environment jsdom */
// =============================================================================
// Lane B4c, surface 6 (step A), mounted: LevelsView and ExperiencesView are
// ONE component now — EntityListView, each page a thin file with its own
// `entity` config (review R4-11: the two were a verbatim twin). What each
// page DOES with its config, not how the source reads: its own words on
// screen, its own ctx writers (never the other entity's), its own default
// name, its own saved-views storage key, both delete questions (the row's
// ConfirmDialog and the bulk one, W9's kit Dialog since step B), and a new
// task linked by its own key. The DOM is unchanged by the fold; the DOM
// fingerprints prove that, this file proves the wiring.
//
// Step B (the restyle onto the kit) changed three interactions here and no
// assertion: a row is its <tr> (the kit Table's), a row's checkbox is a named
// button, and the bulk question is a kit Dialog, not window.confirm. The
// create popup's title and button are in sentence case (Q2): "New level",
// "Confirm & create". Its second describe block pins the kit itself.
//
// Step C put the detail popup on the kit, and changed one assertion above:
// the popup is found as the kit Dialog named by its row (it was the
// hand-rolled `.max-w-4xl` box), and its two date fields, which carried R4-11's
// drift (ring-2 in Levels, ring-1 in Experiences) until then, carry no ring
// utility at all — the drift is the thing step C removed. The third describe
// block pins the popup: the kit Dialog in <body>, W2 in its text fields, the
// status CellSelect, the task form INSIDE the Dialog as its first column,
// and a task opened from the sidebar as a kit Dialog over it, whose Escape is
// its own.
// =============================================================================

import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest'
import { render, screen, cleanup, fireEvent, within, waitFor } from '@testing-library/react'
import { _resetOverlaysForTests, focusableWithin } from '../../../ui/overlay'
import { statusMeta } from '../../../ui/StatusDot'

vi.mock('../../../cloud/auth/supabaseClient', () => ({ supabase: {}, hydrateSupabase: async () => {} }))
vi.mock('../state/RabbitProvider', () => ({ useRabbit: () => rabbit.current }))
// The context and the view's two hooks each return ONE object for the whole
// test: a new one per render would re-key every memo that reads them.
const rabbit = vi.hoisted(() => ({ current: null }))
const team = vi.hoisted(() => ({ current: { members: [] } }))
const rates = vi.hoisted(() => ({ current: { entries: [] } }))
vi.mock('../../../components/TeamMembers/useTeamMembers', () => ({ useTeamMembers: () => team.current }))
vi.mock('../../../components/RateCard/useRateCard', () => ({ useRateCard: () => rates.current }))
// A task opened from the popup's sidebar is TaskDetailPopup, which reads the
// roster and the app role (rabbitTasksFilesRender.test.jsx's stand-ins).
const roster = vi.hoisted(() => ({ current: { members: [], mode: 'supabase' } }))
vi.mock('../../../components/TeamMembers/useRosterMembers', () => ({ useRosterMembers: () => roster.current }))
vi.mock('../../../permissions/usePermissions', () => ({ usePermissions: () => ({ role: 'admin', ready: true }) }))

const { default: LevelsView } = await import('./LevelsView')
const { default: ExperiencesView } = await import('./ExperiencesView')

afterEach(() => { cleanup(); _resetOverlaysForTests(); vi.restoreAllMocks(); localStorage.clear() })

const LEVEL_WRITERS = ['addLevel', 'updateLevel', 'deleteLevel']
const EXPERIENCE_WRITERS = ['addExperience', 'updateExperience', 'deleteExperience']

const PAGES = [
  {
    page: 'LevelsView', View: LevelsView,
    noun: 'level', nouns: 'levels', Noun: 'Level',
    ids: ['l1', 'l2'], names: ['Harbour Approach', 'Cliff Path'], others: ['First Light', 'Night Market'],
    counts: [['1', '2'], ['0', '0']],
    add: 'addLevel', update: 'updateLevel', remove: 'deleteLevel', otherWriters: EXPERIENCE_WRITERS,
    key: 'rabbit_level_saved_views', otherKey: 'rabbit_experience_saved_views',
    link: 'level_id', otherLink: 'experience_id', glyph: /lucide-gamepad/,
    // Grouped by status, in the STATUSES order: each band's words and count.
    bands: ['In progress1', 'Blocked1'],
  },
  {
    page: 'ExperiencesView', View: ExperiencesView,
    noun: 'experience', nouns: 'experiences', Noun: 'Experience',
    ids: ['e1', 'e2'], names: ['First Light', 'Night Market'], others: ['Harbour Approach', 'Cliff Path'],
    counts: [['0', '1'], ['1', '0']],
    add: 'addExperience', update: 'updateExperience', remove: 'deleteExperience', otherWriters: LEVEL_WRITERS,
    key: 'rabbit_experience_saved_views', otherKey: 'rabbit_level_saved_views',
    link: 'experience_id', otherLink: 'level_id', glyph: /lucide-sparkles/,
    bands: ['Not started1', 'Approved1'],
  },
]

// Both entities' rows are in the context, so a page that read the other's
// list would show them; every writer of both is a spy. The asset and the
// tasks link to rows of both, each by its entity's key. `extra` replaces
// parts of the context (step C's popup tests give the tasks titles).
function mount(View, extra = {}) {
  const ctx = {
    project: { id: 'p1', name: 'Salt Hours', levels_enabled: true, experiences_enabled: true },
    levels: [
      { id: 'l1', name: 'Harbour Approach', status: 'in_progress', sort_order: 0 },
      { id: 'l2', name: 'Cliff Path', status: 'blocked', sort_order: 1 },
    ],
    experiences: [
      { id: 'e1', name: 'First Light', status: 'approved', sort_order: 0 },
      { id: 'e2', name: 'Night Market', status: 'not_started', sort_order: 1 },
    ],
    // VW1b: an asset's links are the arrays the Assets tab writes. a2 carries
    // only single fields no asset really has: a CONTROL the count must not read.
    assets: [{ id: 'a1', level_ids: ['l1'], experience_ids: ['e2'] }, { id: 'a2', level_id: 'l2', experience_id: 'e1' }],
    tasks: [{ id: 't1', level_id: 'l1', experience_id: 'e1' }, { id: 't2', level_id: 'l1' }],
    phases: [], teamAssignments: [],
    addLevel: vi.fn(async () => {}), updateLevel: vi.fn(), deleteLevel: vi.fn(async () => {}),
    addExperience: vi.fn(async () => {}), updateExperience: vi.fn(), deleteExperience: vi.fn(async () => {}),
    addTask: vi.fn(async () => {}),
    ...extra,
  }
  rabbit.current = ctx
  return { ctx, ...render(<View />) }
}

/** A table row, by the name it shows: the kit Table's <tr>. */
const row = (name) => screen.getByText(name).closest('tr')
/** Tick a row's checkbox: the named button in its first cell. */
const tick = (name) => fireEvent.click(within(row(name)).getByRole('button', { name: `Select ${name}` }))
// A row's cells: the checkbox, the name (its buttons after its words, FX8),
// the status, Assigned to (build 6, 0150: the context keeps assignees, as a
// backend without `assigneesAvailable` does), the two counts, the description.
const ASSETS_CELL = 4
const TASKS_CELL = 5

// VW1b (2026-10-17; her Q12, "Fix counts, no new columns"; the design's
// §4.7; OUTSTANDING P1-26's assets half): a level's (an experience's) Assets
// count counts the assets whose level_ids (experience_ids) hold it — what the
// Assets tab writes and the window's Assets list reads; the window's Linked
// counts line reads the same number. It read `level_id`, which no asset
// carries, so every level read 0 assets while its window listed them.
describe.each(PAGES)('VW1b: $page counts its assets by the arrays an asset carries', (p) => {
  const arrays = p.noun === 'level' ? 'level_ids' : 'experience_ids'
  it('an asset in two rows counts in both; one naming a row twice counts once; the stale single field counts nowhere', () => {
    mount(p.View, {
      assets: [
        { id: 'a1', [arrays]: [p.ids[0], p.ids[1]] },
        { id: 'a2', [arrays]: [p.ids[0], p.ids[0]] },
        { id: 'a3', [p.link]: p.ids[1] },
      ],
    })
    expect(row(p.names[0]).children[ASSETS_CELL].textContent).toBe('2')
    expect(row(p.names[1]).children[ASSETS_CELL].textContent).toBe('1')
  })
  it('the window\'s Linked counts line reads the same number as the row', () => {
    mount(p.View, { assets: [{ id: 'a1', [arrays]: [p.ids[0]] }, { id: 'a2', [arrays]: [p.ids[0]] }] })
    expect(row(p.names[0]).children[ASSETS_CELL].textContent).toBe('2')
    fireEvent.click(within(row(p.names[0])).getByRole('button', { name: `Open ${p.names[0]}` }))
    expect(screen.getByRole('dialog').textContent.replace(/\s+/g, ' ')).toMatch(/Linked counts ?2 assets \/ /)
  })
})

describe.each(PAGES)('$page — EntityListView with its own config', (p) => {
  it('shows its own noun and its own rows, none of the other entity\'s, counted by its own link key', () => {
    mount(p.View)
    expect(screen.getByRole('button', { name: `New ${p.noun}` })).toBeTruthy()
    expect(screen.queryByRole('button', { name: `New ${p.noun === 'level' ? 'experience' : 'level'}` })).toBeNull()
    for (const name of p.names) expect(within(row(name)).getByRole('button', { name: `Delete ${name}` })).toBeTruthy()
    for (const name of p.others) expect(screen.queryByText(name)).toBeNull()
    // A row's cells: checkbox, name (its buttons after its words, FX8), status, Assigned to, assets, tasks, description.
    p.names.forEach((name, i) => {
      const cells = row(name).children
      expect([cells[ASSETS_CELL].textContent, cells[TASKS_CELL].textContent]).toEqual(p.counts[i])
    })
    expect(screen.getByText('2/2')).toBeTruthy()
    fireEvent.change(screen.getByPlaceholderText('Search…'), { target: { value: 'zzz' } })
    expect(screen.getByText(`No ${p.nouns} yet`)).toBeTruthy()
  })

  // VW1m (2026-10-16): a task counts under every level (or experience) it is
  // about, not only its first: OUTSTANDING P1-26's tasks half, the fixtures'
  // task 18 that names "Cliff Path" second. Where items are kept the screen
  // reads them (ctx.tasks carries no link field there); each task's stale
  // copy below is a CONTROL the old count read. The Assets count is VW1b's.
  it('VW1m: the Tasks count reads every item — a task about two counts under both, and the stale copy is not read', () => {
    const [first, second] = p.ids
    const kind = p.link.replace(/_id$/, '')
    const ti = (id, task, entity, position) => ({ id, task_id: task, entity_type: kind, entity_id: entity, position })
    mount(p.View, {
      taskItemsAvailable: true,
      tasks: [{ id: 't1', [p.link]: first }, { id: 't2', [p.link]: first }],
      taskItems: [ti('i1', 't1', first, 0), ti('i2', 't1', second, 1), ti('i3', 't2', second, 0)],
    })
    // t1 is about both; t2 only the second (its copy says the first).
    expect(row(p.names[0]).children[TASKS_CELL].textContent).toBe('1')
    expect(row(p.names[1]).children[TASKS_CELL].textContent).toBe('2')
  })

  it('a row\'s status change calls its own update method with { status }', () => {
    const { ctx } = mount(p.View)
    p.names.forEach((name, i) => {
      // Build 6: the row's second select is its Assigned to; the status by its name.
      fireEvent.change(within(row(name)).getByRole('combobox', { name: `Status for ${name}` }), { target: { value: 'final' } })
      expect(ctx[p.update]).toHaveBeenLastCalledWith(p.ids[i], { status: 'final' })
    })
    expect(ctx[p.update]).toHaveBeenCalledTimes(2)
    for (const m of p.otherWriters) expect(ctx[m]).not.toHaveBeenCalled()
  })

  it(`the create popup opens on the default name and creates by its own add method`, async () => {
    const { ctx } = mount(p.View)
    fireEvent.click(screen.getByRole('button', { name: `New ${p.noun}` }))
    // Titled in sentence case (Q2): "New level", as its button says.
    expect(screen.getByRole('dialog', { name: `New ${p.noun}` })).toBeTruthy()
    // Two rows, so the next is the third.
    expect(screen.getByDisplayValue(`${p.Noun} 3`)).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Confirm & create' }))
    await waitFor(() => expect(screen.queryByRole('dialog', { name: `New ${p.noun}` })).toBeNull())
    expect(ctx[p.add]).toHaveBeenCalledTimes(1)
    // S4c: the picked files no longer ride into the row (nothing read them);
    // they are uploaded to the created row (the next case).
    expect(ctx[p.add]).toHaveBeenCalledWith({ name: `${p.Noun} 3`, status: 'not_started', description: '' })
    for (const m of p.otherWriters) expect(ctx[m]).not.toHaveBeenCalled()
  })

  // ── Post-overhaul S4c: files on levels and experiences ───────────────────
  it('the create popup uploads the picked files to the CREATED row, into its own folder, after creating it (S4c)', async () => {
    const uploadFile = vi.fn(async () => ({ id: 'file-new' }))
    const { ctx } = mount(p.View, { [p.add]: vi.fn(async () => ({ id: 'new-row', name: `${p.Noun} 3` })), uploadFile })
    fireEvent.click(screen.getByRole('button', { name: `New ${p.noun}` }))
    const dialog = screen.getByRole('dialog', { name: `New ${p.noun}` })
    const picked = new File(['x'], 'ref.png', { type: 'image/png' })
    const input = dialog.querySelector('input[type="file"]')
    Object.defineProperty(input, 'files', { value: [picked] })
    fireEvent.change(input)
    expect(within(dialog).getByText('ref.png')).toBeTruthy()
    fireEvent.click(within(dialog).getByRole('button', { name: 'Confirm & create' }))
    await waitFor(() => expect(uploadFile).toHaveBeenCalledTimes(1))
    expect(ctx[p.add]).toHaveBeenCalledWith({ name: `${p.Noun} 3`, status: 'not_started', description: '' })
    expect(uploadFile).toHaveBeenCalledWith(picked, { [p.noun === 'level' ? 'levelId' : 'experienceId']: 'new-row' })
    // The add came first: the row has to exist for the file to belong to it.
    expect(ctx[p.add].mock.invocationCallOrder[0]).toBeLessThan(uploadFile.mock.invocationCallOrder[0])
  })

  it('Confirm & create is ONE press: a second press, Escape and Cancel do nothing while it runs; a file that was not added is said, the dialog staying open with Close (S4c review round 1, item 8)', async () => {
    let release
    const add = vi.fn(() => new Promise(r => { release = r }))
    let failUpload
    const uploadFile = vi.fn(() => new Promise((_resolve, reject) => { failUpload = reject }))
    mount(p.View, { [p.add]: add, uploadFile })
    fireEvent.click(screen.getByRole('button', { name: `New ${p.noun}` }))
    const dialog = screen.getByRole('dialog', { name: `New ${p.noun}` })
    const input = dialog.querySelector('input[type="file"]')
    Object.defineProperty(input, 'files', { value: [new File(['x'], 'ref.png', { type: 'image/png' })] })
    fireEvent.change(input)
    fireEvent.click(within(dialog).getByRole('button', { name: 'Confirm & create' }))
    const creating = await within(dialog).findByRole('button', { name: 'Creating…' })
    expect(creating.disabled).toBe(true)
    expect(within(dialog).getByRole('button', { name: 'Cancel' }).disabled).toBe(true)
    // A second press lands on a disabled button (React drops it); Escape
    // meets the dialog's close, which stands down while busy: one create.
    fireEvent.click(creating)
    fireEvent.keyDown(dialog, { key: 'Escape' })
    expect(add).toHaveBeenCalledTimes(1)
    expect(screen.getByRole('dialog', { name: `New ${p.noun}` })).toBeTruthy()
    release({ id: 'new-row', name: `${p.Noun} 3` })
    await waitFor(() => expect(uploadFile).toHaveBeenCalledTimes(1))
    // While a file is added the button names it and a line says the dialog
    // closes when they are all added (round 2, item 9: minutes of "Creating…").
    await within(dialog).findByRole('button', { name: 'Adding ref.png (1 of 1)…' })
    expect(within(dialog).getByText('Adding 1 of 1 file; this closes when they are all added.')).toBeTruthy()
    failUpload(new Error('quota reached'))
    await within(dialog).findByText(`${p.Noun} created. One file was not added: ref.png: quota reached`)
    expect(add).toHaveBeenCalledTimes(1)
    expect(within(dialog).queryByRole('button', { name: 'Confirm & create' })).toBeNull()
    // The footer's Close (the kit Dialog's own ✕ is named Close too, first in the DOM).
    fireEvent.click(within(dialog).getAllByRole('button', { name: 'Close' }).at(-1))
    await waitFor(() => expect(screen.queryByRole('dialog', { name: `New ${p.noun}` })).toBeNull())
  })

  it('CONTROL: a create that answers no row uploads nothing; a form with no files uploads nothing', async () => {
    const uploadFile = vi.fn(async () => ({}))
    mount(p.View, { [p.add]: vi.fn(async () => undefined), uploadFile })
    fireEvent.click(screen.getByRole('button', { name: `New ${p.noun}` }))
    const dialog = screen.getByRole('dialog', { name: `New ${p.noun}` })
    const input = dialog.querySelector('input[type="file"]')
    Object.defineProperty(input, 'files', { value: [new File(['x'], 'a.png', { type: 'image/png' })] })
    fireEvent.change(input)
    fireEvent.click(within(dialog).getByRole('button', { name: 'Confirm & create' }))
    await waitFor(() => expect(screen.queryByRole('dialog', { name: `New ${p.noun}` })).toBeNull())
    expect(uploadFile).not.toHaveBeenCalled()
  })

  it('the detail popup has a Files section (FileManager, "Files (N)"), and Linked counts count the files too (S4c)', () => {
    const own = p.ids[0]
    mount(p.View, {
      files: [
        { id: 'fa', name: 'a.png', [p.link]: own, uploaded_at: '2026-10-01T10:00:00Z' },
        { id: 'fb', name: 'b.pdf', [p.link]: own, uploaded_at: '2026-10-02T10:00:00Z' },
        { id: 'fc', name: 'other.pdf', [p.link]: p.ids[1], uploaded_at: '2026-10-03T10:00:00Z' },
        { id: 'fd', name: 'gone.pdf', [p.link]: own, deleted_at: '2026-10-03T10:00:00Z' },
        { id: 'fe', name: 'inv.pdf', [p.link]: own, is_financial: true },
        { id: 'ff', name: 'theirs.pdf', [p.otherLink]: own },
      ],
      uploadFile: vi.fn(),
    })
    fireEvent.click(within(row(p.names[0])).getByRole('button', { name: `Open ${p.names[0]}` }))
    const popup = screen.getByRole('dialog', { name: p.names[0] })
    const counts = [...popup.querySelectorAll('.rb-ent-prop-value')].map(el => el.textContent).find(t => /files?$/.test(t))
    expect(counts).toBe(`${p.counts[0][0]} assets / ${p.counts[0][1]} tasks / 2 files`)
    const section = popup.querySelector('.rb-ent-detail-files')
    expect(section).toBeTruthy()
    expect(section.querySelector('.rb-fm-title').textContent.trim()).toBe('Files (2)')
    expect([...section.querySelectorAll('.rb-fm-name')].map(n => n.textContent)).toEqual(['b.pdf', 'a.png'])
    expect(within(section).getByRole('button', { name: 'Add files' })).toBeTruthy()
  })

  // VW1e (2026-10-25), her Q17 ("Start fresh"): the browser's old saved views
  // are removed on the first load; the project's views replace them (the
  // Views button names the view on screen; views/tableViews/ tests them).
  it('Q17: its own old saved views are removed on the first load, and only those; the Views button names the view on screen', () => {
    localStorage.setItem(p.key, JSON.stringify([{ id: 'v1', name: 'By status', groupBy: 'status' }]))
    localStorage.setItem(p.otherKey, JSON.stringify([{ id: 'v2', name: 'Theirs' }]))
    mount(p.View)
    expect(localStorage.getItem(p.key)).toBeNull()
    // CONTROL: the other entity's key stays until its own page loads.
    expect(JSON.parse(localStorage.getItem(p.otherKey)).map((v) => v.name)).toEqual(['Theirs'])
    const views = screen.getByRole('button', { name: 'Views: All' })
    expect(views.getAttribute('data-table')).toBe(p.nouns)
    expect(screen.queryByRole('button', { name: 'Views' })).toBeNull()
  })

  it('deleting a row asks first (the ConfirmDialog), then calls its own delete method', async () => {
    const { ctx } = mount(p.View)
    const ask = () => fireEvent.click(within(row(p.names[1])).getByRole('button', { name: `Delete ${p.names[1]}` }))
    ask()
    expect(screen.getByText(`Delete ${p.noun}?`)).toBeTruthy()
    expect(screen.getByText(`This will permanently delete "${p.names[1]}".`)).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))
    expect(screen.queryByText(`Delete ${p.noun}?`)).toBeNull()
    expect(ctx[p.remove]).not.toHaveBeenCalled()
    ask()
    fireEvent.click(screen.getByRole('button', { name: 'Delete' }))
    await waitFor(() => expect(screen.queryByText(`Delete ${p.noun}?`)).toBeNull())
    expect(ctx[p.remove]).toHaveBeenCalledTimes(1)
    expect(ctx[p.remove]).toHaveBeenCalledWith(p.ids[1])
    for (const m of p.otherWriters) expect(ctx[m]).not.toHaveBeenCalled()
  })

  it('a bulk delete asks on the kit Dialog in its own noun: Cancel deletes nothing, Delete deletes each selected row', () => {
    const { ctx } = mount(p.View)
    const confirm = vi.spyOn(window, 'confirm')
    // W9: the question is the kit Dialog's; `Delete` opens it, Cancel answers no.
    const ask = () => {
      fireEvent.click(screen.getByRole('button', { name: 'Delete' }))
      return screen.getByRole('dialog', { name: `Delete ${p.nouns}` })
    }
    tick(p.names[0])
    let dialog = ask()
    expect(within(dialog).getByText(`Delete 1 ${p.noun}?`)).toBeTruthy()
    fireEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }))
    tick(p.names[1])
    dialog = ask()
    expect(within(dialog).getByText(`Delete 2 ${p.nouns}?`)).toBeTruthy()
    fireEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }))
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(ctx[p.remove]).not.toHaveBeenCalled()
    expect(screen.getByText('2 selected')).toBeTruthy()
    fireEvent.click(within(ask()).getByRole('button', { name: 'Delete' }))
    expect(ctx[p.remove].mock.calls).toEqual([[p.ids[0]], [p.ids[1]]])
    expect(screen.queryByText('2 selected')).toBeNull()
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(confirm).not.toHaveBeenCalled()
    for (const m of p.otherWriters) expect(ctx[m]).not.toHaveBeenCalled()
  })

  it('the detail popup is its own: its noun, its update method, a new task linked by its key, and its date fields on the kit\'s one focus treatment', async () => {
    const { ctx } = mount(p.View)
    fireEvent.click(within(row(p.names[0])).getByRole('button', { name: `Open ${p.names[0]}` }))
    // Step C: the kit Dialog, named by its row (it was the `.max-w-4xl` box).
    const popup = screen.getByRole('dialog', { name: p.names[0] })
    expect(within(popup).getByText(`${p.Noun} name`)).toBeTruthy()
    expect(within(popup).getByRole('button', { name: `Delete ${p.noun}` })).toBeTruthy()
    fireEvent.change(within(popup).getByRole('combobox', { name: 'Status' }), { target: { value: 'approved' } })
    expect(ctx[p.update]).toHaveBeenCalledWith(p.ids[0], { status: 'approved' })
    // R4-11's one drift — ring-2 in Levels, ring-1 in Experiences, carried in
    // the config until step C — is gone: both pages' two date fields carry
    // the same classes and no ring or focus utility (the kit's own :focus-visible).
    const dates = popup.querySelectorAll('input[type="date"]')
    expect(dates).toHaveLength(2)
    for (const d of dates) {
      expect(d.className.split(' ').filter((c) => /ring|focus:/.test(c))).toEqual([])
      expect(d.className).toBe('rb-ent-date')
    }
    // + in its Tasks group: the new task carries this row's id under its own key.
    fireEvent.click(within(popup).getByRole('button', { name: 'Add new task' }))
    fireEvent.change(screen.getByPlaceholderText('Task title…'), { target: { value: 'Blockout' } })
    fireEvent.click(screen.getByRole('button', { name: 'Create task' }))
    fireEvent.click(screen.getByRole('button', { name: 'Create' }))
    await waitFor(() => expect(screen.queryByPlaceholderText('Task title…')).toBeNull())
    expect(ctx.addTask).toHaveBeenCalledTimes(1)
    expect(ctx.addTask.mock.calls[0][0]).toMatchObject({ title: 'Blockout', [p.link]: p.ids[0], [p.otherLink]: null })
    for (const m of p.otherWriters) expect(ctx[m]).not.toHaveBeenCalled()
  })
})

// =============================================================================
// Step B, mounted: the page on the kit — what it DRAWS and how it asks, for
// both pages. The detail popup is step C's and is not pinned here.
// =============================================================================

/** Every inline style on the page is a kit header cell's width, never a colour
    or a state (the rows' status spine and every hex went with R4-05). */
const onlyWidths = (root) => [...root.querySelectorAll('[style]')]
  .filter((el) => !(el.tagName === 'TH' && /^width: var\(--rb-ent-[a-z]+\);$/.test(el.getAttribute('style'))))
  // VW1e (§4.10): the wrap's fixed sum from the columns on screen, a geometry.
  .filter((el) => !(el.classList.contains('rb-ent-table-wrap') && /^--rb-ent-fixed: calc\([^;]*\);$/.test(el.getAttribute('style'))))
  .map((el) => `${el.tagName} ${el.getAttribute('style')}`)

/** A kit Dialog raised into <body>, outside the page's own tree. */
const inBody = (dialog, container) => {
  expect(dialog.closest('.ui-dialog-backdrop').parentElement).toBe(document.body)
  expect(container.contains(dialog)).toBe(false)
}

describe.each(PAGES)('$page — on the kit (B4c surface 6, step B)', (p) => {
  it('the toolbar is the kit Toolbar at the small size, New the kit primary, Table / Gallery the kit Tabs over a named tabpanel', () => {
    const { container } = mount(p.View)
    const toolbar = container.querySelector('.ui-toolbar')
    for (const el of toolbar.querySelectorAll('.ui-btn, .ui-iconbtn, .ui-input')) expect(el.getAttribute('data-size')).toBe('sm')
    // The one filled button: the kit primary — white on the signal fill
    // (#c2410c, 5.17:1), the kit's own.
    expect(within(toolbar).getByRole('button', { name: `New ${p.noun}` }).getAttribute('data-variant')).toBe('primary')
    const tabs = within(toolbar).getAllByRole('tab')
    expect(tabs.map((t) => t.textContent)).toEqual(['Table', 'Gallery'])
    expect(tabs[0].getAttribute('aria-selected')).toBe('true')
    const panel = screen.getByRole('tabpanel')
    expect(panel.id).toBeTruthy()
    for (const t of tabs) expect(t.getAttribute('aria-controls')).toBe(panel.id)
    expect(panel.contains(container.querySelector('table.ui-table'))).toBe(true)
    // Filter, Sort and Group say when they are doing something (the sheet
    // draws the signal edge on it); Filter says whether its strip is open.
    const filter = within(toolbar).getByRole('button', { name: 'Filter' })
    expect([filter.getAttribute('data-active'), filter.getAttribute('aria-expanded')]).toEqual(['false', 'false'])
    fireEvent.click(filter)
    fireEvent.click(screen.getByRole('button', { name: 'Add filter' }))
    // VW1e (defect 1, Q21): a new row has no value yet, so it filters
    // nothing and Filter is not marked doing something.
    expect([filter.getAttribute('data-active'), filter.getAttribute('aria-expanded')]).toEqual(['false', 'true'])
    const sort = within(toolbar).getByRole('combobox', { name: 'Sort' })
    expect(sort.getAttribute('data-active')).toBe('false')
    fireEvent.change(sort, { target: { value: 'name' } })
    expect(sort.getAttribute('data-active')).toBe('true')
    const group = within(toolbar).getByRole('combobox', { name: 'Group' })
    fireEvent.change(group, { target: { value: 'status' } })
    expect(group.getAttribute('data-active')).toBe('true')
  })

  it('the table is the kit Table: its columns in their old order, the counts numeric cells, a status the kit\'s dot beside the kit\'s CellSelect', () => {
    const { container, ctx } = mount(p.View)
    const table = container.querySelector('table.ui-table')
    const heads = [...table.querySelectorAll('thead th')]
    // FX8: no actions column — a row's buttons sit in its name cell, right after the words.
    // Build 6 (0150): Assigned to after Status; the others in their old order.
    expect(heads.map((th) => th.textContent)).toEqual(['', 'Name', 'Status', 'Assigned to', 'Assets', 'Tasks', 'Description'])
    // R4-17: the two counts right-aligned and tabular, under numeric headers.
    expect(heads.filter((th) => th.getAttribute('data-numeric') === 'true').map((th) => th.textContent)).toEqual(['Assets', 'Tasks'])
    const rows = [...table.querySelectorAll('tbody tr.ui-tr')]
    expect(rows).toHaveLength(2)
    expect(rows.map((r) => [...r.querySelectorAll('td[data-numeric="true"]')].map((td) => td.textContent))).toEqual(p.counts)
    // The name is the row's anchor: its own button, whose text is the name.
    expect(within(rows[0]).getByRole('button', { name: p.names[0] }).getAttribute('data-quiet')).toBe('false')
    // P1-76: an empty description shows the one empty mark the other tables
    // print, and is named by its field, not read as a dash.
    const desc = within(rows[0]).getByRole('button', { name: 'Description, empty' })
    expect(desc.getAttribute('data-quiet')).toBe('true')
    expect(desc.textContent).toBe('—')
    expect(within(rows[0]).queryByText('No description')).toBeNull()
    // R4-05: the kit's words in a kit CellSelect with no colour of its own,
    // the kit's dot beside it, toned by the one STATUS map.
    const { status } = ctx[p.nouns][0]
    const select = screen.getByRole('combobox', { name: `Status for ${p.names[0]}` })
    expect(select.closest('.ui-cell-select')).not.toBeNull()
    expect(select.selectedOptions[0].textContent).toBe(statusMeta(status).label)
    expect([...select.options].map((o) => o.textContent)).toContain('Needs revisions')
    expect(select.closest('td').querySelector('.ui-status-dot').getAttribute('data-tone')).toBe(statusMeta(status).tone)
    // No row, cell or select carries a colour: the only styles are widths.
    expect(onlyWidths(container)).toEqual([])
  })

  it('every icon-only control is named — the sort direction for what a click does, each checkbox for its row, each card\'s delete for its card', () => {
    mount(p.View)
    // VW1e: the direction is the view's first sort's, so the button shows
    // with a sort (as on Assets and Tasks).
    expect(screen.queryByRole('button', { name: 'Sorted ascending — reverse' })).toBeNull()
    fireEvent.change(screen.getByRole('combobox', { name: 'Sort' }), { target: { value: 'name' } })
    const reverse = screen.getByRole('button', { name: 'Sorted ascending — reverse' })
    fireEvent.click(reverse)
    expect(screen.getByRole('button', { name: 'Sorted descending — reverse' })).toBeTruthy()
    expect(screen.getByRole('button', { name: `Select every ${p.noun}` })).toBeTruthy()
    for (const n of p.names) expect(screen.getByRole('button', { name: `Select ${n}` })).toBeTruthy()
    // FX8: a row's buttons are named for their row — Open (the page icon,
    // an eye named "View details" before) and Delete — right after its words.
    for (const n of p.names) {
      const open = within(row(n)).getByRole('button', { name: `Open ${n}` })
      expect(open.querySelector('svg').classList.contains('lucide-file-text')).toBe(true)
      expect(open.closest('.ui-row-title')).toBe(row(n).querySelector('.ui-row-title'))
      expect(within(row(n)).getByRole('button', { name: `Delete ${n}` }).closest('.ui-row-title-acts')).not.toBeNull()
    }
    expect(screen.queryByRole('button', { name: 'View details' })).toBeNull()
    const named = () => {
      for (const b of screen.getAllByRole('button')) {
        expect(b.getAttribute('aria-label') || b.title || b.textContent.trim(), b.outerHTML.slice(0, 90)).toBeTruthy()
      }
    }
    named()
    fireEvent.click(screen.getByRole('tab', { name: 'Gallery' }))
    for (const n of p.names) expect(screen.getByRole('button', { name: `Delete ${n}` })).toBeTruthy()
    for (const s of ['sm', 'md', 'lg']) expect(screen.getByRole('button', { name: `${s} cards` })).toBeTruthy()
    named()
  })

  it('the Gallery tab draws the kit Cards under data-entity-view="gallery": a status the kit StatusBadge, the size its data-card; a card opens its detail and its delete asks', () => {
    const { container, ctx } = mount(p.View)
    fireEvent.click(screen.getByRole('tab', { name: 'Gallery' }))
    expect(container.querySelector('table')).toBeNull()
    // The walk proves the gallery by this attribute.
    const gallery = container.querySelector('[data-entity-view="gallery"]')
    expect(screen.getByRole('tabpanel').contains(gallery)).toBe(true)
    const cards = [...gallery.querySelectorAll('.rb-ent-card')]
    expect(cards).toHaveLength(2)
    for (const c of cards) expect(c.classList.contains('ui-card')).toBe(true)
    expect(cards.map((c) => c.querySelector('.ui-status').textContent)).toEqual(ctx[p.nouns].map((i) => statusMeta(i.status).label))
    // The card sizes as they were, keyed on one attribute; the chosen size says so.
    expect(gallery.getAttribute('data-card')).toBe('md')
    fireEvent.click(screen.getByRole('button', { name: 'lg cards' }))
    expect(gallery.getAttribute('data-card')).toBe('lg')
    for (const s of ['sm', 'md', 'lg']) {
      expect(screen.getByRole('button', { name: `${s} cards` }).getAttribute('aria-pressed')).toBe(String(s === 'lg'))
    }
    expect(onlyWidths(container)).toEqual([])
    // A card's delete asks the row's question, and does not open the card.
    fireEvent.click(screen.getByRole('button', { name: `Delete ${p.names[1]}` }))
    expect(within(screen.getByRole('dialog', { name: `Delete ${p.noun}?` })).getByText(`This will permanently delete "${p.names[1]}".`)).toBeTruthy()
    expect(screen.queryByText(`${p.Noun} name`)).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))
    // The whole card opens the detail popup, as it did.
    fireEvent.click(cards[0])
    expect(screen.getByText(`${p.Noun} name`)).toBeTruthy()
  })

  it('grouped by status: a band per status — one button, the kit\'s StatusDot, the status in the kit\'s words, its count — then that group\'s own table', () => {
    const { container } = mount(p.View)
    fireEvent.change(screen.getByRole('combobox', { name: 'Group' }), { target: { value: 'status' } })
    const bands = [...container.querySelectorAll('.rb-ent-group-toggle')]
    expect(bands.map((b) => b.textContent)).toEqual(p.bands)
    for (const b of bands) {
      expect(b.tagName).toBe('BUTTON')
      expect(b.querySelector('.ui-status-dot')).not.toBeNull()
      expect(b.getAttribute('aria-expanded')).toBe('true')
    }
    // Each group keeps its own table, head and selection, as it did.
    expect(container.querySelectorAll('table.ui-table')).toHaveLength(2)
    fireEvent.click(bands[0])
    expect(bands[0].getAttribute('aria-expanded')).toBe('false')
    expect(container.querySelectorAll('table.ui-table')).toHaveLength(1)
    expect(onlyWidths(container)).toEqual([])
  })

  it('every question is the kit Dialog, portalled into <body>: the row\'s delete and the bulk one at the confirm width, New at the form width', () => {
    const confirm = vi.spyOn(window, 'confirm')
    const { container } = mount(p.View)
    fireEvent.click(within(row(p.names[0])).getByRole('button', { name: `Delete ${p.names[0]}` }))
    let dialog = screen.getByRole('dialog', { name: `Delete ${p.noun}?` })
    inBody(dialog, container)
    expect(dialog.getAttribute('data-width')).toBe('confirm')
    // Cancel takes focus first, and Escape closes it now (Q17).
    expect(document.activeElement.textContent).toBe('Cancel')
    fireEvent.keyDown(document.activeElement, { key: 'Escape' })
    expect(screen.queryByRole('dialog')).toBeNull()

    tick(p.names[0])
    fireEvent.click(screen.getByRole('button', { name: 'Delete' }))
    dialog = screen.getByRole('dialog', { name: `Delete ${p.nouns}` })
    inBody(dialog, container)
    expect(dialog.getAttribute('data-width')).toBe('confirm')
    fireEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }))

    fireEvent.click(screen.getByRole('button', { name: `New ${p.noun}` }))
    dialog = screen.getByRole('dialog', { name: `New ${p.noun}` })
    inBody(dialog, container)
    expect(dialog.getAttribute('data-width')).toBe('form')
    expect(confirm).not.toHaveBeenCalled()
  })

  it('a press on the backdrop answers the delete question and New as it always did: the row stays, nothing is created — and a press inside either keeps it open', () => {
    const { ctx } = mount(p.View)
    fireEvent.click(within(row(p.names[0])).getByRole('button', { name: `Delete ${p.names[0]}` }))
    const question = screen.getByRole('dialog', { name: `Delete ${p.noun}?` })
    // CONTROL: a press on the question itself is not a press on its backdrop.
    fireEvent.mouseDown(question)
    expect(screen.getByRole('dialog', { name: `Delete ${p.noun}?` })).toBe(question)
    fireEvent.mouseDown(question.parentElement)
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(ctx[p.remove]).not.toHaveBeenCalled()
    expect(row(p.names[0])).toBeTruthy()

    fireEvent.click(screen.getByRole('button', { name: `New ${p.noun}` }))
    const create = screen.getByRole('dialog', { name: `New ${p.noun}` })
    fireEvent.mouseDown(create)
    expect(screen.getByRole('dialog', { name: `New ${p.noun}` })).toBe(create)
    fireEvent.mouseDown(create.parentElement)
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(ctx[p.add]).not.toHaveBeenCalled()
  })

  it('New: the kit Fields, the status the kit\'s dot and words, the files picker with a named remove per file; Cancel creates nothing', () => {
    const { ctx } = mount(p.View)
    fireEvent.click(screen.getByRole('button', { name: `New ${p.noun}` }))
    const dialog = screen.getByRole('dialog', { name: `New ${p.noun}` })
    const name = within(dialog).getByRole('textbox', { name: 'Name *' })
    expect(name.value).toBe(`${p.Noun} 3`)
    expect(document.activeElement).toBe(name)
    const status = within(dialog).getByRole('combobox', { name: 'Status' })
    expect(status.selectedOptions[0].textContent).toBe('Not started')
    expect(status.getAttribute('style')).toBeNull()
    expect(status.parentElement.querySelector('.ui-status-dot[data-tone="neutral"]')).not.toBeNull()
    expect(within(dialog).getByRole('textbox', { name: 'Description' }).getAttribute('placeholder')).toBe('Description...')
    // Add files opens the picker; a picked file lists, and its remove is named for it.
    const picker = dialog.querySelector('input[type="file"]')
    expect(picker.multiple).toBe(true)
    const open = vi.spyOn(picker, 'click')
    fireEvent.click(within(dialog).getByRole('button', { name: 'Add files' }))
    expect(open).toHaveBeenCalledTimes(1)
    fireEvent.change(picker, { target: { files: [new File(['x'], 'blockout.uasset')] } })
    expect(within(dialog).getByText('blockout.uasset')).toBeTruthy()
    fireEvent.click(within(dialog).getByRole('button', { name: 'Remove blockout.uasset' }))
    expect(within(dialog).queryByText('blockout.uasset')).toBeNull()
    fireEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }))
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(ctx[p.add]).not.toHaveBeenCalled()
  })
})

// =============================================================================
// Step C, mounted: the detail popup on the kit — for both pages. What it IS
// (the kit Dialog in <body>, named by its row, its title, badge and footer),
// how it closes (Escape now, the backdrop and Close as before), W2 in its
// three text fields, the status the kit's CellSelect calling the page's own
// writer, the task form inside it and a task opened from it over it.
// =============================================================================

describe.each(PAGES)('$page — the detail popup on the kit (B4c surface 6, step C)', (p) => {
  const openPopup = (name = p.names[0]) => {
    fireEvent.click(within(row(name)).getByRole('button', { name: `Open ${name}` }))
    return screen.getByRole('dialog', { name })
  }
  const escape = () => fireEvent.keyDown(document.activeElement || document.body, { key: 'Escape' })

  /* FX3 (Audrey, 2026-10-11: "right below the title of the item you had a
     color banner/bar that was the color of the status ... lets add the back
     in"): the kit's StatusBanner, one component for every item popup. */
  it('FX3: the status banner sits directly under the title, across the popup, in the row\'s tone, and follows the status live (a change, then an undo)', () => {
    const { ctx, rerender } = mount(p.View)
    const theRow = row(p.names[0])  // before the popup repeats the name
    const dialog = openPopup()
    const band = dialog.querySelector(':scope > .ui-dialog-band')
    // Under the title row, above the details: between the head and the body.
    expect(band.previousElementSibling.classList.contains('ui-dialog-head')).toBe(true)
    expect(band.nextElementSibling.classList.contains('ui-dialog-body')).toBe(true)
    const read = () => {
      const b = dialog.querySelector('.ui-dialog-band > .ui-status-banner')
      const rowDot = theRow.querySelector('.ui-status-dot')
      return [b.dataset.status, b.dataset.tone, b.textContent, rowDot.dataset.tone]
    }
    const was = ctx[p.nouns][0].status
    const m = statusMeta(was)
    expect(read()).toEqual([was, m.tone, m.label, m.tone])
    // The status changes (the popup's own field, the row, another user): it
    // recolours with the row.
    const next = m.tone === 'danger' ? 'final' : 'blocked'
    const n = statusMeta(next)
    rabbit.current = { ...ctx, [p.nouns]: ctx[p.nouns].map((x, i) => (i === 0 ? { ...x, status: next } : x)) }
    rerender(<p.View />)
    expect(read()).toEqual([next, n.tone, n.label, n.tone])
    // Undo writes the old status back: the banner follows it.
    rabbit.current = ctx
    rerender(<p.View />)
    expect(read()).toEqual([was, m.tone, m.label, m.tone])
    // CONTROL: the two statuses really differ in tone, so the middle step
    // proves a recolour.
    expect(n.tone).not.toBe(m.tone)
  })

  it('is the kit Dialog in <body>, 896px and named by its row: the glyph and name its H2 title, its status the kit StatusBadge, every control named, Delete the kit danger at the footer\'s left; Escape, the backdrop and Close close it', () => {
    const { container, ctx } = mount(p.View)
    const dialog = openPopup()
    inBody(dialog, container)
    expect(dialog.classList.contains('ui-dialog')).toBe(true)
    expect(dialog.classList.contains('rb-ent-detail')).toBe(true)
    expect(dialog.style.width).toBe('896px')
    // The title: the entity's glyph and the name, read-only — the "<Noun>
    // name" field is still where the name is edited (C1: the two stay two).
    const title = dialog.querySelector('.ui-dialog-title')
    expect(title.textContent).toBe(p.names[0])
    expect(title.querySelector('svg').getAttribute('class')).toMatch(p.glyph)
    expect(within(title).queryByRole('button')).toBeNull()
    const main = dialog.querySelector('.rb-ent-detail-main')
    expect(within(main).getByText(`${p.Noun} name`)).toBeTruthy()
    expect(within(main).getByRole('button', { name: p.names[0] })).toBeTruthy()
    // The status: the kit's StatusBanner under the title (FX3), not a badge in it.
    const { status } = ctx[p.nouns][0]
    expect(dialog.querySelector('.ui-dialog-band > .ui-status-banner').textContent).toBe(statusMeta(status).label)
    expect(dialog.querySelector('.ui-dialog-subtitle')).toBeNull()
    // The kit's ✕ is named (the old one was not); so is every other control.
    expect(within(dialog.querySelector('.ui-dialog-head')).getByRole('button', { name: 'Close' })).toBeTruthy()
    for (const b of within(dialog).getAllByRole('button')) {
      expect(b.getAttribute('aria-label') || b.title || b.textContent.trim(), b.outerHTML.slice(0, 90)).toBeTruthy()
    }
    const foot = dialog.querySelector('.ui-dialog-foot')
    const del = within(foot).getByRole('button', { name: `Delete ${p.noun}` })
    expect(del.getAttribute('data-variant')).toBe('danger')
    expect(foot.firstElementChild).toBe(del)
    expect(within(foot).getByRole('button', { name: 'Close' }).getAttribute('data-variant')).toBe('secondary')
    // No inline style inside it: every colour and every state is the sheet's.
    expect([...dialog.querySelectorAll('[style]')].map((el) => el.outerHTML.slice(0, 90))).toEqual([])
    // Escape closes it now (Q17); the backdrop and Close close it as before.
    escape()
    expect(screen.queryByRole('dialog')).toBeNull()
    fireEvent.mouseDown(openPopup().parentElement)
    expect(screen.queryByRole('dialog')).toBeNull()
    fireEvent.click(within(openPopup().querySelector('.ui-dialog-foot')).getByRole('button', { name: 'Close' }))
    expect(screen.queryByRole('dialog')).toBeNull()
    // Delete closes it and asks the row's question, as it did.
    fireEvent.click(within(openPopup()).getByRole('button', { name: `Delete ${p.noun}` }))
    expect(screen.queryByRole('dialog', { name: p.names[0] })).toBeNull()
    expect(within(screen.getByRole('dialog', { name: `Delete ${p.noun}?` })).getByText(`This will permanently delete "${p.names[0]}".`)).toBeTruthy()
  })

  it('its Delete asks with focus on Cancel, as a row\'s Delete does — not on the question\'s ✕, where the popup\'s own close used to send it', () => {
    const { ctx } = mount(p.View)
    // Opened from the keyboard's place, so closing the popup hands focus back
    // to the row's Open — in the same commit the question opens.
    const view = within(row(p.names[0])).getByRole('button', { name: `Open ${p.names[0]}` })
    view.focus()
    fireEvent.click(view)
    const dialog = screen.getByRole('dialog', { name: p.names[0] })
    fireEvent.click(within(dialog.querySelector('.ui-dialog-foot')).getByRole('button', { name: `Delete ${p.noun}` }))
    const question = screen.getByRole('dialog', { name: `Delete ${p.noun}?` })
    const cancel = within(question.querySelector('.ui-dialog-foot')).getByRole('button', { name: 'Cancel' })
    expect(document.activeElement).toBe(cancel)
    // …and Cancel answers as it always did: nothing deleted.
    fireEvent.click(document.activeElement)
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(ctx[p.remove]).not.toHaveBeenCalled()
  })

  it('its Delete question hands focus back to the row\'s Open that opened the popup, every way it closes (B4c review round two: it fell to <body>)', () => {
    const { ctx } = mount(p.View)
    const view = within(row(p.names[0])).getByRole('button', { name: `Open ${p.names[0]}` })
    const closes = {
      Cancel: (q) => fireEvent.click(within(q.querySelector('.ui-dialog-foot')).getByRole('button', { name: 'Cancel' })),
      Escape: () => fireEvent.keyDown(document.activeElement, { key: 'Escape' }),
      '✕': (q) => fireEvent.click(within(q.querySelector('.ui-dialog-head')).getByRole('button', { name: 'Close' })),
      backdrop: (q) => fireEvent.mouseDown(q.parentElement),
    }
    for (const [way, close] of Object.entries(closes)) {
      view.focus()
      fireEvent.click(view)
      fireEvent.click(within(screen.getByRole('dialog', { name: p.names[0] })).getByRole('button', { name: `Delete ${p.noun}` }))
      const question = screen.getByRole('dialog', { name: `Delete ${p.noun}?` })
      close(question)
      expect(screen.queryByRole('dialog'), way).toBeNull()
      expect(document.activeElement, way).toBe(view)
    }
    expect(ctx[p.remove]).not.toHaveBeenCalled()
  })

  it('W2: the name field edits in place — Enter commits by the page\'s own writer; Escape reverts it and the popup stays, and the next Escape closes it', () => {
    const { ctx } = mount(p.View)
    const dialog = openPopup()
    const main = dialog.querySelector('.rb-ent-detail-main')
    fireEvent.click(within(main).getByRole('button', { name: p.names[0] }))
    let field = within(main).getByRole('textbox', { name: `${p.Noun} name` })
    expect(document.activeElement).toBe(field)
    expect(field.className).toBe('ui-input rb-ent-name-input')
    fireEvent.change(field, { target: { value: `${p.names[0]} II` } })
    fireEvent.keyDown(field, { key: 'Enter' })
    expect(ctx[p.update]).toHaveBeenCalledWith(p.ids[0], { name: `${p.names[0]} II` })

    fireEvent.click(within(main).getByRole('button', { name: p.names[0] }))
    field = within(main).getByRole('textbox', { name: `${p.Noun} name` })
    fireEvent.change(field, { target: { value: 'Oops' } })
    fireEvent.keyDown(field, { key: 'Escape' })
    expect(screen.getByRole('dialog', { name: p.names[0] })).toBe(dialog)
    expect(within(main).queryByRole('textbox')).toBeNull()
    expect(ctx[p.update]).not.toHaveBeenCalledWith(p.ids[0], { name: 'Oops' })
    escape()
    expect(screen.queryByRole('dialog')).toBeNull()
    for (const m of p.otherWriters) expect(ctx[m]).not.toHaveBeenCalled()
  })

  it('W2: Description and Notes open the kit\'s well, Save the kit primary and Cancel the kit ghost; Escape and Cancel drop the edit and the popup stays; Save writes by the page\'s own writer', () => {
    const { ctx } = mount(p.View)
    const dialog = openPopup()
    for (const [key, label, prompt] of [['description', 'Description', 'Click to add a description...'], ['notes', 'Notes', 'Click to add notes...']]) {
      const open = () => {
        const words = within(dialog).getByRole('button', { name: prompt })
        expect(words.getAttribute('data-empty')).toBe('true')
        fireEvent.click(words)
        const box = within(dialog).getByRole('textbox', { name: label })
        expect(document.activeElement).toBe(box)
        return box
      }
      let box = open()
      expect(box.className).toBe('ui-input rb-ent-textarea')
      expect(within(dialog).getByRole('button', { name: 'Save' }).getAttribute('data-variant')).toBe('primary')
      expect(within(dialog).getByRole('button', { name: 'Cancel' }).getAttribute('data-variant')).toBe('ghost')
      fireEvent.change(box, { target: { value: 'Draft' } })
      fireEvent.keyDown(box, { key: 'Escape' })
      expect(screen.getByRole('dialog', { name: p.names[0] })).toBe(dialog)
      expect(within(dialog).queryByRole('textbox', { name: label })).toBeNull()
      box = open()
      expect(box.value).toBe('')
      fireEvent.change(box, { target: { value: 'Draft' } })
      fireEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }))
      expect(within(dialog).queryByRole('textbox', { name: label })).toBeNull()
      expect(ctx[p.update]).not.toHaveBeenCalled()
      box = open()
      fireEvent.change(box, { target: { value: `A ${key}` } })
      fireEvent.click(within(dialog).getByRole('button', { name: 'Save' }))
      expect(ctx[p.update]).toHaveBeenLastCalledWith(p.ids[0], { [key]: `A ${key}` })
      ctx[p.update].mockClear()
    }
    for (const m of p.otherWriters) expect(ctx[m]).not.toHaveBeenCalled()
  })

  it('the status is the kit\'s StatusDot beside the kit CellSelect, no colour of its own, and calls the page\'s own writer; the counts a value in the mono; the dates on the kit\'s one focus treatment write theirs', () => {
    const { ctx } = mount(p.View)
    const dialog = openPopup()
    const { status } = ctx[p.nouns][0]
    const select = within(dialog).getByRole('combobox', { name: 'Status' })
    expect(select.closest('.ui-cell-select')).not.toBeNull()
    expect(select.getAttribute('style')).toBeNull()
    for (const o of select.options) expect(o.getAttribute('style')).toBeNull()
    // The kit's words (Q2), where they were lower-case with underscores gone.
    expect(select.selectedOptions[0].textContent).toBe(statusMeta(status).label)
    expect([...select.options].map((o) => o.textContent)).toContain('Needs revisions')
    expect(select.closest('.rb-ent-status').querySelector('.ui-status-dot').getAttribute('data-tone')).toBe(statusMeta(status).tone)
    fireEvent.change(select, { target: { value: 'final' } })
    expect(ctx[p.update]).toHaveBeenLastCalledWith(p.ids[0], { status: 'final' })
    // The linked counts: a value, not a label — no capitals (Q2).
    // S4c: the files the row owns are counted too (none here).
    expect(dialog.querySelector('.rb-ent-prop-value').textContent).toBe(`${p.counts[0][0]} assets / ${p.counts[0][1]} tasks / 0 files`)
    // The dates, named for their labels; no ring utility on either (R4-11).
    for (const [label, key] of [['Start date', 'start_date'], ['Due date', 'end_date']]) {
      const date = within(dialog).getByLabelText(label)
      expect(date.getAttribute('type')).toBe('date')
      expect(date.className).toBe('rb-ent-date')
      expect(date.getAttribute('data-empty')).toBe('true')
      fireEvent.change(date, { target: { value: '2026-10-01' } })
      expect(ctx[p.update]).toHaveBeenLastCalledWith(p.ids[0], { [key]: '2026-10-01' })
    }
    for (const m of p.otherWriters) expect(ctx[m]).not.toHaveBeenCalled()
  })

  it('the thumbnail: none, the whole well is "Set thumbnail"; a picture, the kit\'s HoverActions over it with Change and Remove named, and Remove writes null by the page\'s own writer', () => {
    let { ctx } = mount(p.View)
    let dialog = openPopup()
    const set = within(dialog).getByRole('button', { name: 'Set thumbnail' })
    expect(set.closest('.rb-ent-thumb')).not.toBeNull()
    expect(set.querySelector('svg.rb-ent-thumb-glyph').getAttribute('class')).toMatch(p.glyph)
    cleanup(); _resetOverlaysForTests()

    const [first, ...rest] = ctx[p.nouns]
    ;({ ctx } = mount(p.View, { [p.nouns]: [{ ...first, thumbnail_image: 'C:/thumbs/a.png' }, ...rest] }))
    dialog = openPopup()
    const img = dialog.querySelector('.rb-ent-thumb img')
    expect(img.getAttribute('src')).toBe(`/api/rabbit/projects/p1/${p.nouns}/${p.ids[0]}/thumbnail?r=0`)
    const acts = dialog.querySelector('.rb-ent-thumb .ui-hover-actions')
    expect(within(acts).getByRole('button', { name: 'Change thumbnail' })).toBeTruthy()
    const remove = within(acts).getByRole('button', { name: 'Remove thumbnail' })
    expect(remove.getAttribute('data-danger')).toBe('true')
    // Both on the raised paper over any picture (the sheet's `.rb-ent-thumb-act`):
    // through the scrim alone they measured 2.54 and 2.76:1 over a light one.
    expect(within(acts).getAllByRole('button').map((b) => b.className)).toEqual(['ui-iconbtn rb-ent-thumb-act', 'ui-iconbtn rb-ent-thumb-act'])
    fireEvent.click(remove)
    expect(ctx[p.update]).toHaveBeenCalledWith(p.ids[0], { thumbnail_image: null })
  })

  it('"Add new task" opens the task form INSIDE the Dialog as its first column, in its focus trap, the Dialog wider by it; the form\'s own Close closes only the form', () => {
    mount(p.View)
    const dialog = openPopup()
    fireEvent.click(within(dialog).getByRole('button', { name: 'Add new task' }))
    const title = screen.getByPlaceholderText('Task title…')
    const form = title.closest('.rb-rel-task')
    expect(dialog.contains(form)).toBe(true)
    // The first of three columns: the form, the sidebar, the properties.
    const cols = [...dialog.querySelector('.rb-ent-detail-body').children]
    expect(cols.map((c) => c.className)).toEqual(['rb-ent-detail-task', 'rb-ent-detail-side', 'rb-ent-detail-main'])
    expect(cols[0].firstElementChild).toBe(form)
    // 896 + the form's 400 + its hairline; the Dialog's Tab trap holds the form.
    expect(dialog.style.width).toBe('1297px')
    expect(document.activeElement).toBe(title)
    expect(focusableWithin(dialog)).toContain(title)
    // The form's own Close closes the form; the Dialog stays, at its width.
    fireEvent.click(within(form).getByRole('button', { name: 'Close' }))
    expect(screen.queryByPlaceholderText('Task title…')).toBeNull()
    expect(screen.getByRole('dialog', { name: p.names[0] })).toBe(dialog)
    expect(dialog.style.width).toBe('896px')
  })

  it('the task form hands focus back to "Add new task" when its Cancel, its ✕ or Create closes it, and the in-panel picker to "Add asset relation" when its Close does (B4c review round two: it fell to <body>)', async () => {
    const { ctx } = mount(p.View)
    const dialog = openPopup()
    const addTask = within(dialog).getByRole('button', { name: 'Add new task' })
    const openForm = () => {
      addTask.focus()
      fireEvent.click(addTask)
      const title = screen.getByPlaceholderText('Task title…')
      // The form takes focus while it is up, as before.
      expect(document.activeElement).toBe(title)
      return title.closest('.rb-rel-task')
    }
    fireEvent.click(within(openForm().querySelector('.rb-rel-task-foot')).getByRole('button', { name: 'Cancel' }))
    expect(document.activeElement).toBe(addTask)
    fireEvent.click(within(openForm().querySelector('.rb-rel-task-head')).getByRole('button', { name: 'Close' }))
    expect(document.activeElement).toBe(addTask)
    // Create: through its question, then the task lands and the form closes.
    const form = openForm()
    fireEvent.change(screen.getByPlaceholderText('Task title…'), { target: { value: 'Focus back' } })
    fireEvent.click(within(form).getByRole('button', { name: 'Create task' }))
    fireEvent.click(within(screen.getByRole('dialog', { name: 'Create task' })).getByRole('button', { name: 'Create' }))
    await waitFor(() => expect(screen.queryByPlaceholderText('Task title…')).toBeNull())
    expect(ctx.addTask).toHaveBeenCalledWith(expect.objectContaining({ title: 'Focus back', [p.link]: p.ids[0] }))
    // The form closes when addTask RESOLVES, outside any event, so React runs
    // its effects (the hand-back among them) on the scheduler. A loaded runner
    // can settle waitFor first, and this read <body> one tick early: measured
    // red in 4 of 20 full-suite runs by post-overhaul S4a, never alone. Wait
    // for the hand-back itself. Without it (the hook removed) this still fails.
    await waitFor(() => expect(document.activeElement).toBe(addTask))
    // The in-panel picker's Close.
    const addRelation = within(dialog).getByRole('button', { name: 'Add asset relation' })
    addRelation.focus()
    fireEvent.click(addRelation)
    const picker = screen.getByPlaceholderText('Search assets…').closest('.rb-rel-pick')
    fireEvent.click(within(picker.querySelector('.rb-rel-pick-head')).getByRole('button', { name: 'Close' }))
    expect(dialog.querySelector('.rb-rel-pick')).toBeNull()
    expect(document.activeElement).toBe(addRelation)
  })

  it('an Escape pressed inside the task form or the in-panel asset picker is theirs: it does nothing, as before the kit, and the draft stays; outside them the popup\'s own Escape closes it', () => {
    mount(p.View)
    const dialog = openPopup()
    fireEvent.click(within(dialog).getByRole('button', { name: 'Add new task' }))
    const title = screen.getByPlaceholderText('Task title…')
    fireEvent.change(title, { target: { value: 'Draft kept' } })
    fireEvent.keyDown(title, { key: 'Escape' })
    expect(screen.getByRole('dialog', { name: p.names[0] })).toBe(dialog)
    expect(screen.getByPlaceholderText('Task title…').value).toBe('Draft kept')
    fireEvent.click(within(dialog).getByRole('button', { name: 'Add asset relation' }))
    const search = screen.getByPlaceholderText('Search assets…')
    fireEvent.keyDown(search, { key: 'Escape' })
    expect(screen.getByRole('dialog', { name: p.names[0] })).toBe(dialog)
    expect(screen.getByPlaceholderText('Search assets…')).toBe(search)
    // Outside both layers the popup's own Escape (Q17) still closes it.
    fireEvent.keyDown(dialog.querySelector('.rb-ent-detail-main'), { key: 'Escape' })
    expect(screen.queryByRole('dialog', { name: p.names[0] })).toBeNull()
  })

  it('a task opened from the sidebar is its own kit Dialog in <body>, over this one: one Escape closes only the task; the next closes the popup', () => {
    const task = { id: 't9', title: 'Light pass', status: 'in_progress', [p.link]: p.ids[0] }
    mount(p.View, { tasks: [task] })
    const dialog = openPopup()
    fireEvent.click(within(dialog.querySelector('.rb-ent-detail-side')).getByText('Light pass'))
    const taskDialog = screen.getByRole('dialog', { name: 'Light pass' })
    expect(taskDialog.closest('.ui-dialog-backdrop').parentElement).toBe(document.body)
    expect(dialog.contains(taskDialog)).toBe(false)
    // Over it: later in <body>, as it is later on the modal stack.
    expect(dialog.closest('.ui-dialog-backdrop').compareDocumentPosition(taskDialog) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    escape()
    expect(screen.queryByRole('dialog', { name: 'Light pass' })).toBeNull()
    expect(screen.getByRole('dialog', { name: p.names[0] })).toBe(dialog)
    escape()
    expect(screen.queryByRole('dialog')).toBeNull()
  })
})

describe('Levels and Experiences are one component', () => {
  it('render the same DOM apart from their nouns and their icon — the table, the gallery and the New dialog', () => {
    // The same two rows, linked the same way, under both entities.
    const rows = () => [
      { id: 'r1', name: 'Harbour Approach', status: 'in_progress', description: 'Blockout, then the light pass', sort_order: 0 },
      { id: 'r2', name: 'Cliff Path', status: 'blocked', sort_order: 1 },
    ]
    const shots = (View) => {
      rabbit.current = {
        project: { id: 'p1', name: 'Salt Hours', levels_enabled: true, experiences_enabled: true },
        levels: rows(), experiences: rows(),
        assets: [{ id: 'a1', level_ids: ['r1'], experience_ids: ['r1'] }],
        tasks: [{ id: 't1', level_id: 'r2', experience_id: 'r2' }],
        phases: [], teamAssignments: [],
      }
      render(<View />)
      const out = [document.body.innerHTML]
      fireEvent.click(screen.getByRole('tab', { name: 'Gallery' }))
      out.push(document.body.innerHTML)
      fireEvent.click(screen.getByRole('button', { name: /^New / }))
      out.push(document.body.innerHTML)
      cleanup(); _resetOverlaysForTests()
      return out
    }
    const icon = /<svg[^>]*lucide-(?:gamepad[\w-]*|sparkles)[^>]*>[\s\S]*?<\/svg>/g
    const norm = (html) => html.replace(icon, '<ENTITY-ICON>')
      .replace(/experiences|levels/g, 'NOUNS').replace(/experience|level/g, 'NOUN').replace(/Experience|Level/g, 'Noun')
      // S4c: the Files section's tab panel takes a React-generated id (useId),
      // which counts on across the two renders; the id is not the shape.
      .replace(/_r_[0-9a-z]+_/g, '_r_N_')
    const levels = shots(LevelsView)
    const experiences = shots(ExperiencesView)
    expect(levels.map(norm)).toEqual(experiences.map(norm))
    // CONTROL: each drew its own glyph, and the words really differed.
    expect(levels[1]).toMatch(/lucide-gamepad/)
    expect(experiences[1]).toMatch(/lucide-sparkles/)
    expect(levels[2]).toContain('New level')
    expect(experiences[2]).toContain('New experience')
  })

  it('render the detail popup the same apart from their nouns and their icon — at rest, and with the task form open', () => {
    // The same rows, relations and task under both entities; each project
    // switches on its own entity only, so the task form's one locked field
    // is the page's own (the level on Levels, the experience on Experiences).
    const rows = () => [
      { id: 'r1', name: 'Harbour Approach', status: 'in_progress', description: 'Blockout, then the light pass', sort_order: 0 },
      { id: 'r2', name: 'Cliff Path', status: 'blocked', sort_order: 1 },
    ]
    const shots = (View, flag) => {
      rabbit.current = {
        project: { id: 'p1', name: 'Salt Hours', [flag]: true },
        levels: rows(), experiences: rows(),
        assets: [{ id: 'a1', name: 'Mara', status: 'approved', level_ids: ['r1'], experience_ids: ['r1'] }],
        tasks: [{ id: 't1', title: 'Light pass', status: 'in_progress', level_id: 'r1', experience_id: 'r1' }],
        phases: [], teamAssignments: [],
      }
      render(<View />)
      fireEvent.click(within(screen.getByText('Harbour Approach').closest('tr')).getByRole('button', { name: 'Open Harbour Approach' }))
      const out = [document.body.innerHTML]
      fireEvent.click(screen.getByRole('button', { name: 'Add new task' }))
      out.push(document.body.innerHTML)
      cleanup(); _resetOverlaysForTests()
      return out
    }
    const icon = /<svg[^>]*lucide-(?:gamepad[\w-]*|sparkles)[^>]*>[\s\S]*?<\/svg>/g
    const norm = (html) => html.replace(icon, '<ENTITY-ICON>')
      .replace(/experiences|levels/g, 'NOUNS').replace(/experience|level/g, 'NOUN').replace(/Experience|Level/g, 'Noun')
      // S4c: the Files section's tab panel takes a React-generated id (useId),
      // which counts on across the two renders; the id is not the shape.
      .replace(/_r_[0-9a-z]+_/g, '_r_N_')
    const levels = shots(LevelsView, 'levels_enabled')
    const experiences = shots(ExperiencesView, 'experiences_enabled')
    expect(levels.map(norm)).toEqual(experiences.map(norm))
    // CONTROL: the popup was open, then its form; each drew its own glyph
    // in the title, and the words really differed.
    for (const shot of [...levels, ...experiences]) expect(shot).toContain('rb-ent-detail-body')
    expect(levels[1]).toContain('rb-ent-detail-task')
    expect(levels[0]).toMatch(/<svg[^>]*lucide-gamepad[^>]*rb-ent-detail-icon/)
    expect(experiences[0]).toMatch(/<svg[^>]*lucide-sparkles[^>]*rb-ent-detail-icon/)
    expect(levels[0]).toContain('Level name')
    expect(experiences[0]).toContain('Experience name')
  })
})

// =============================================================================
// Build 6 (0150): Assigned to, drawn — a row's cell and the window's field are
// AssigneeSelect in the kit's cell-select look (`.ui-cell-select`, as the
// status's CellSelect is), offering the people the picker offers (here the
// roster: a project with no team on the cloud), and writing assignee_id by the
// page's own writer. An assignee off that list keeps their name — the
// company's roster, the view's useTeamMembers — so a row never shows a blank
// for them, and grouped by Assigned to they have their own band. A backend
// that keeps no assignees draws none of it. Names here are invented.
// =============================================================================
describe.each(PAGES)('$page — Assigned to (build 6, 0150)', (p) => {
  const PEOPLE = [{ id: 'u-sam', name: 'Sam' }, { id: 'u-lee', name: 'Lee' }]
  // The company: the two above, and Kim, off the project's list.
  const COMPANY = [...PEOPLE, { id: 'u-kim', name: 'Kim' }]
  const rows = (first = {}) => [
    { id: p.ids[0], name: p.names[0], status: 'in_progress', sort_order: 0, ...first },
    { id: p.ids[1], name: p.names[1], status: 'blocked', sort_order: 1 },
  ]
  const picker = (name) => screen.getByRole('combobox', { name: `Assigned to for ${name}` })
  const words = (select) => [...select.options].map((o) => o.textContent)
  beforeEach(() => {
    roster.current = { members: PEOPLE, mode: 'supabase' }
    team.current = { members: COMPANY }
  })
  afterEach(() => {
    roster.current = { members: [], mode: 'supabase' }
    team.current = { members: [] }
  })

  it('a row\'s cell: the kit\'s cell select after Status, its people, writing { assignee_id } by the page\'s own writer; "—" writes null', () => {
    const { ctx } = mount(p.View, { [p.nouns]: rows({ assignee_id: 'u-sam' }) })
    const select = picker(p.names[0])
    expect(select.parentElement.className).toBe('ui-cell-select')
    expect(select.closest('td')).toBe(row(p.names[0]).children[3])
    expect([select.value, select.getAttribute('data-empty'), words(select)]).toEqual(['u-sam', 'false', ['—', 'Sam', 'Lee']])
    expect(picker(p.names[1]).getAttribute('data-empty')).toBe('true')
    fireEvent.change(select, { target: { value: 'u-lee' } })
    expect(ctx[p.update]).toHaveBeenLastCalledWith(p.ids[0], { assignee_id: 'u-lee' })
    fireEvent.change(select, { target: { value: '' } })
    expect(ctx[p.update]).toHaveBeenLastCalledWith(p.ids[0], { assignee_id: null })
    for (const m of p.otherWriters) expect(ctx[m]).not.toHaveBeenCalled()
  })

  it('an assignee off the list keeps their name, from the company\'s roster, and nothing is written; grouped by Assigned to they have their own band, Unassigned last', () => {
    const { ctx, container } = mount(p.View, { [p.nouns]: rows({ assignee_id: 'u-kim' }) })
    const select = picker(p.names[0])
    expect([select.value, words(select)]).toEqual(['u-kim', ['—', 'Kim', 'Sam', 'Lee']])
    expect(ctx[p.update]).not.toHaveBeenCalled()
    fireEvent.change(screen.getByRole('combobox', { name: 'Group' }), { target: { value: 'assignee_id' } })
    const bands = [...container.querySelectorAll('.rb-ent-group-toggle')]
    expect(bands.map((b) => b.textContent)).toEqual(['Kim1', 'Unassigned1'])
    // No status dot: the bands are people.
    for (const b of bands) expect(b.querySelector('.ui-status-dot')).toBeNull()
  })

  it('the window: Assigned to after its four properties, in the status\'s shape, writing by the page\'s own writer', () => {
    const { ctx } = mount(p.View)
    fireEvent.click(within(row(p.names[0])).getByRole('button', { name: `Open ${p.names[0]}` }))
    const dialog = screen.getByRole('dialog', { name: p.names[0] })
    expect([...dialog.querySelectorAll('.rb-ent-prop-grid .rb-ent-label')].map((l) => l.textContent))
      .toEqual(['Status', 'Linked counts', 'Start date', 'Due date', 'Assigned to'])
    const select = within(dialog).getByRole('combobox', { name: 'Assigned to' })
    expect(select.parentElement.className).toBe('ui-cell-select rb-ent-status-select')
    expect(select.parentElement.parentElement.className).toBe('rb-ent-status')
    fireEvent.change(select, { target: { value: 'u-sam' } })
    expect(ctx[p.update]).toHaveBeenLastCalledWith(p.ids[0], { assignee_id: 'u-sam' })
  })

  it('CONTROL: a backend that keeps no assignees draws no column, no cell and no window field', () => {
    mount(p.View, { assigneesAvailable: false })
    const heads = [...document.querySelectorAll('table.ui-table thead th')].map((th) => th.textContent)
    expect(heads).toEqual(['', 'Name', 'Status', 'Assets', 'Tasks', 'Description'])
    expect(screen.queryByRole('combobox', { name: /^Assigned to/ })).toBeNull()
    // The counts back in their old cells.
    expect([row(p.names[0]).children[3].textContent, row(p.names[0]).children[4].textContent]).toEqual(p.counts[0])
    fireEvent.click(within(row(p.names[0])).getByRole('button', { name: `Open ${p.names[0]}` }))
    const dialog = screen.getByRole('dialog', { name: p.names[0] })
    expect([...dialog.querySelectorAll('.rb-ent-prop-grid .rb-ent-label')].map((l) => l.textContent))
      .toEqual(['Status', 'Linked counts', 'Start date', 'Due date'])
  })
})
