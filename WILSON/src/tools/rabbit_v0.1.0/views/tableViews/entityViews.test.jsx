/** @vitest-environment jsdom */
// =============================================================================
// entityViews.test.jsx — VW1e (2026-10-25): the custom views on the Levels
// table (and through it Experiences: EntityListView renders both), mounted
// inside the REAL provider over the dev fixtures' game variant (levels and
// experiences on, five assets linked to them). docs/design/
// CUSTOM_VIEWS_DESIGN.md §4.3, §4.8, §4.11 as VW1e's step 0 review corrected
// them; her answers by number. Each rule with a CONTROL its absence fails.
// =============================================================================
import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest'
import { render, screen, cleanup, act, waitFor, fireEvent, within } from '@testing-library/react'
import { mountRabbit } from '../../state/mountRabbit'
import { _resetOverlaysForTests } from '../../../../ui/overlay'
import { ToastProvider } from '../../../../ui/Toast'
import { entityDescription, entityTableColumns } from './entityTableView'
import { applyViewFilters, applyViewSorts } from './viewScreenModel'

// `mode` (build 6): the backend the provider runs as — the cloud, or the
// desktop's Local Server, which has no roles (useProjectAccess's `noRoles`).
const holder = vi.hoisted(() => ({ adapter: null, projectId: null, mode: 'supabase' }))
// `canWrite` is the seat as a flag (VW1e's tests). `real` (R1, 2026-10-27):
// a person on the roster, { role, userId } — the session's user the provider
// reads its seat from, and the real matrix deciding (the write gate's tests).
const seat = vi.hoisted(() => ({ canWrite: true, real: null }))
// Build 6: the company's roster, as the roster hook hands it ({ id, name }):
// who the Assigned to picker offers (useAssignablePeople) and who changed a view.
const roster = vi.hoisted(() => ({ members: [] }))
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
      getSession: async () => ({ data: { session: seat.real ? { user: { id: seat.real.userId } } : null } }),
    },
  },
  hydrateSupabase: async () => {},
}))
vi.mock('../../../../lib/localData', () => ({
  // The provider runs as the Local Server only where one answers (the desktop).
  hasLocalServer: () => holder.mode === 'local_server',
  loadOtterSettings: async () => ({ rabbit: { adapterMode: holder.mode, activeProjectId: holder.projectId } }),
  saveOtterSettings: async () => {},
}))
vi.mock('../../../../dev/devFixtures', async (importOriginal) => ({ ...(await importOriginal()), devFixtures: () => null }))
vi.mock('../../intake/pipeline', () => ({ runIngestion: vi.fn() }))
vi.mock('../../../../permissions/usePermissions', () => ({
  usePermissions: () => (seat.real
    ? { can: () => false, role: seat.real.role, ready: true, userId: seat.real.userId }
    : { can: () => true, role: 'admin', ready: true }),
}))
vi.mock('../../../../permissions/projectRoleMatrix', async (importOriginal) => {
  const real = await importOriginal()
  return {
    ...real,
    canOnProject: (gate, action) => (seat.real ? real.canOnProject(gate, action) : seat.canWrite),
    projectActionDeniedReason: (gate, action) => (seat.real
      ? real.projectActionDeniedReason(gate, action)
      : (seat.canWrite ? null : 'Only the project\'s editors can change this.')),
  }
})
vi.mock('../../../../components/TeamMembers/useRosterMembers', () => ({
  useRosterMembers: () => ({ members: roster.members, mode: holder.mode }),
}))

const { buildDevFixtures } = await import('../../../../dev/fixtures/install')
const { PROJECT_ID } = await import('../../../../dev/fixtures/data/project')
const { fid } = await import('../../../../dev/fixtures/ids')
holder.projectId = PROJECT_ID
const { MEMBER_ID } = await import('../../../../dev/fixtures/data/workspace')
const { RabbitProvider, useRabbit } = await import('../../state/RabbitProvider')
const { default: LevelsView } = await import('../LevelsView')
const { default: ExperiencesView } = await import('../ExperiencesView')

let ctx = null
function Probe() { ctx = useRabbit(); return null }
let fx = null
const run = (fn) => act(async () => { await fn() })
// mount() goes through state/mountRabbit.js, the gap-safe render and waits (N1; OUTSTANDING FX14-01).
// `mountWith` below is the same mount for an adapter of a test's own. R1: the
// page and its row count may be given (Experiences: three rows).
async function mount(adapter = fx.rabbitAdapter(), View = LevelsView, rows = 4) {
  holder.adapter = adapter
  await mountRabbit(<ToastProvider><RabbitProvider><Probe /><View /></RabbitProvider></ToastProvider>, { adapter, ctx: () => ctx, until: [
    () => expect(ctx?.project?.id).toBe(PROJECT_ID),
    () => expect(document.querySelectorAll('tr.rb-ent-row').length).toBe(rows),
  ] })
}
const groupBy = (value) => fireEvent.change(screen.getByRole('combobox', { name: 'Group' }), { target: { value } })
const bands = () => [...document.querySelectorAll('.rb-ent-group-label')].map(n => n.textContent)
const levelsOf = (n) => fx.store.assets.find(a => a.id === fid('asset', n)).level_ids || []
const groupEl = (label) => [...document.querySelectorAll('.rb-ent-group')].find(g => g.querySelector('.rb-ent-group-label')?.textContent === label)

beforeEach(() => { fx = buildDevFixtures({ variant: 'game' }); seat.canWrite = true; seat.real = null; holder.mode = 'supabase'; roster.members = [] })
afterEach(() => { cleanup(); _resetOverlaysForTests(); ctx = null; fx = null; localStorage.clear(); vi.restoreAllMocks() })

describe('Levels grouped by asset (her Q-M3; §4.11)', () => {
  it('one group per combination of the assets that name a level, named in the display order', async () => {
    await mount()
    groupBy('asset')
    expect(bands()).toEqual(['Storyboards', 'Brass Compass', 'Cliff Path, Storm Lantern', 'Lighthouse Interior, Storm Lantern, Storyboards'])
    // Each level sits once: the groups' counts add up to the rows.
    expect(document.querySelectorAll('tr.rb-ent-row').length).toBe(4)
  })
  it('a level dropped on a group goes into those assets and out of every other: one batch, one Undo (step 0, finding 3)', async () => {
    await mount()
    groupBy('asset')
    const level1 = fid('level', 1)
    expect(levelsOf(4)).toContain(level1)
    await run(async () => { fireEvent.drop(groupEl('Cliff Path, Storm Lantern'), { dataTransfer: { getData: () => level1, setData() {} } }) })
    await waitFor(() => expect(levelsOf(8)).toContain(level1))
    expect(levelsOf(11)).toContain(level1)
    expect(levelsOf(4)).not.toContain(level1)
    expect(bands()).toContain('Cliff Path, Storm Lantern')
    // One toast takes the whole move back.
    await waitFor(() => expect(ctx.undoToast?.message).toBe('Moved "Harbour Approach" to Cliff Path, Storm Lantern'))
    await run(async () => { await ctx.undoToast.onUndo() })
    await waitFor(() => expect(levelsOf(4)).toContain(level1))
    expect(levelsOf(8)).not.toContain(level1)
    expect(levelsOf(11)).not.toContain(level1)
  })
  it('CONTROL: a drop on the level\'s own group writes nothing', async () => {
    await mount()
    groupBy('asset')
    const before = JSON.stringify(fx.store.assets.map(a => a.level_ids || []))
    const update = vi.spyOn(ctx, 'updateAsset')
    await run(async () => { fireEvent.drop(groupEl('Storyboards'), { dataTransfer: { getData: () => fid('level', 1), setData() {} } }) })
    expect(update).not.toHaveBeenCalled()
    expect(JSON.stringify(fx.store.assets.map(a => a.level_ids || []))).toBe(before)
  })
  it('Create grouping makes an empty asset group on the Levels table at once, in its words', async () => {
    await mount()
    groupBy('asset')
    fireEvent.click(screen.getByRole('button', { name: 'Create grouping' }))
    const dialog = screen.getByRole('dialog', { name: 'Create grouping' })
    expect(dialog.textContent).toContain('levels dragged into it take these assets')
    fireEvent.click(within(dialog).getByRole('checkbox', { name: /^Lookbook/ }))
    fireEvent.click(within(dialog).getByRole('checkbox', { name: /^Treatment/ }))
    await run(async () => { fireEvent.click(within(dialog).getByRole('button', { name: 'Create' })) })
    expect(fx.store.itemGroupings.find(g => g.table_key === 'levels' && g.kind === 'asset')).toBeTruthy()
    expect(bands()).toContain('Lookbook, Treatment')
  })
  it('CONTROL (step 0, finding 4; Q-F): a seat that cannot write sees no Create grouping and drags nothing', async () => {
    seat.canWrite = false
    await mount()
    groupBy('asset')
    expect(screen.queryByRole('button', { name: 'Create grouping' })).toBeNull()
    expect([...document.querySelectorAll('tr.rb-ent-row')].every(r => r.getAttribute('draggable') !== 'true')).toBe(true)
  })
})

describe('the views on the Levels table (Q17, Q3, defect 4)', () => {
  it('Q17: the old Levels views go on the first load; CONTROL: the Experiences key stays', async () => {
    localStorage.setItem('rabbit_level_saved_views', '[]')
    localStorage.setItem('rabbit_experience_saved_views', '[]')
    await mount()
    expect(localStorage.getItem('rabbit_level_saved_views')).toBeNull()
    expect(localStorage.getItem('rabbit_experience_saved_views')).toBe('[]')
  })
  it('a grouping is a change for now on the levels table; Save as new view keeps it there', async () => {
    await mount()
    groupBy('status')
    const bar = document.querySelector('.rb-tv-bar')
    expect(bar.textContent).toContain('All: changed for now')
    fireEvent.click(within(bar).getByRole('button', { name: 'Save as new view' }))
    const field = within(bar).getByRole('textbox', { name: 'View name' })
    fireEvent.change(field, { target: { value: 'Levels by status' } })
    await run(async () => { fireEvent.keyDown(field, { key: 'Enter' }) })
    expect(fx.store.tableViews.find(v => v.name === 'Levels by status')).toMatchObject({ table_key: 'levels' })
  })
  it('defect 4: a ticked level the search hides leaves the selection', async () => {
    await mount()
    fireEvent.click(screen.getByRole('button', { name: 'Select Lamp Room' }))
    fireEvent.click(screen.getByRole('button', { name: 'Select Cliff Path' }))
    expect(document.querySelector('.rb-ent-bulk-count').textContent).toBe('2 selected')
    fireEvent.change(screen.getByRole('textbox', { name: 'Search levels' }), { target: { value: 'lamp' } })
    expect(document.querySelector('.rb-ent-bulk-count').textContent).toBe('1 selected')
  })
})

describe('code review round 1', () => {
  // A backend that keeps no asset levels (a cloud without 0099), the rest the fixtures'.
  const withoutLinks = (base) => new Proxy(base, { get: (t, k) => (k === 'assetLevelLinksAvailable' ? () => false : Reflect.get(t, k)) })
  const mountWith = (adapter) => mount(adapter)
  const draggable = () => [...document.querySelectorAll('tr.rb-ent-row')].map(r => r.getAttribute('data-draggable'))
  const createButton = () => screen.getByRole('button', { name: 'Create grouping' })

  it('R1-9: on a cloud without 0099 the drag and Create grouping are greyed with the reason; CONTROL: kept, both live', async () => {
    await mountWith(withoutLinks(fx.rabbitAdapter()))
    expect(ctx.assetLevelLinksAvailable).toBe(false)
    groupBy('asset')
    expect(draggable().every(d => d === 'false')).toBe(true)
    const gate = createButton().closest('[aria-disabled="true"]')
    expect(gate?.getAttribute('title')).toBe('The cloud does not keep an asset\'s levels and experiences yet: it needs migration 0099.')
    fireEvent.click(createButton())
    expect(screen.queryByRole('dialog', { name: 'Create grouping' })).toBeNull()
    cleanup()
    fx = buildDevFixtures({ variant: 'game' })
    await mountWith(fx.rabbitAdapter())
    expect(ctx.assetLevelLinksAvailable).toBe(true)
    groupBy('asset')
    expect(draggable().every(d => d === 'true')).toBe(true)
    expect(createButton().closest('[aria-disabled="true"]')).toBeNull()
  })

  it('R1-6: with Hide empty groups off, every asset\'s own group comes in the Assets table\'s order (its sort_order), not the list\'s', async () => {
    await mount()
    groupBy('asset')
    fireEvent.click(screen.getByRole('button', { name: /^Views: / }))
    fireEvent.click(within(screen.getByRole('dialog', { name: /^Views/ })).getByRole('button', { name: /^Group:/ }))
    fireEvent.click(screen.getByRole('switch', { name: 'Hide empty groups' }))
    fireEvent.keyDown(document.activeElement || document.body, { key: 'Escape' })
    fireEvent.keyDown(document.activeElement || document.body, { key: 'Escape' })
    const last = ctx.assets[ctx.assets.length - 1]
    expect(bands()[0]).not.toBe(last.name)
    // A change of order that leaves the list as it was (a teammate's, say):
    // the last asset of the list is now the first of the table.
    await run(() => ctx.updateAsset(last.id, { sort_order: -1 }))
    expect(ctx.assets[ctx.assets.length - 1].id).toBe(last.id)
    expect(bands()[0]).toBe(last.name)
  })
})

describe('code review round 2', () => {
  const REASON = 'The cloud does not keep an asset\'s levels and experiences yet: it needs migration 0099.'
  const withoutLinks = (base) => new Proxy(base, { get: (t, k) => (k === 'assetLevelLinksAvailable' ? () => false : Reflect.get(t, k)) })
  const live = () => document.querySelector('p.sr-only[role="status"]')?.textContent || ''
  const mountWith = (adapter) => mount(adapter)
  it('R2-2, R2-5: on a cloud without 0099 a level\'s window cannot add or remove its assets, saying why, and the table says it when grouped by asset; CONTROL: kept, live', async () => {
    await mountWith(withoutLinks(fx.rabbitAdapter()))
    groupBy('asset')
    expect(live()).toBe(REASON)
    fireEvent.click(screen.getByRole('button', { name: 'Open Lamp Room' }))
    const dialog = screen.getByRole('dialog', { name: 'Lamp Room' })
    const add = within(dialog).getByRole('button', { name: 'Add asset relation', hidden: true })
    expect(add.closest('[aria-disabled="true"]')?.getAttribute('title')).toBe(REASON)
    const removes = within(dialog).getAllByRole('button', { name: 'Remove relation', hidden: true })
    expect(removes.length).toBeGreaterThan(0)
    for (const r of removes) expect(r.closest('[aria-disabled="true"]')?.getAttribute('title')).toBe(REASON)
    cleanup()
    fx = buildDevFixtures({ variant: 'game' })
    await mountWith(fx.rabbitAdapter())
    groupBy('asset')
    expect(live()).not.toBe(REASON)
    fireEvent.click(screen.getByRole('button', { name: 'Open Lamp Room' }))
    const kept = screen.getByRole('dialog', { name: 'Lamp Room' })
    expect(within(kept).getByRole('button', { name: 'Add asset relation' }).closest('[aria-disabled="true"]')).toBeNull()
  })
})

// =============================================================================
// R1 (2026-10-27, night 2): the write gate — docs/OUTSTANDING.md's "Levels and
// Experiences have no write gate". The seat is the roster's, as the provider
// reads it (the session's user on the fixtures' roster: MEMBER_ID.dev holds
// its reviewer seat, MEMBER_ID.priya a member's), decided by the real matrix
// through useProjectAccess. A control a seat may not use is greyed with the
// reason, as Scenes and Shots draw them (Session 29: a button in GatedAction,
// a cell's words plain, a select disabled), in the item's window as on the
// page; and the provider's deleteLevel is never reached, however the Delete
// is pressed (jsdom does not honour `inert`, so a click here reaches the
// greyed button: what stops it is the funnel's check).
// Build 6 (0150/0151) split the gate in two, as the database does: creating
// and changing a level or an experience is project.items.write, which a
// REVIEWER seat holds (can_write_production_items); every delete stays
// project.entity.write (can_write_project). So a reviewer creates, renames
// and re-statuses, and sees every Delete greyed with the delete's reason. A
// company user with no seat on a project with NO team (0151) is refused both,
// in the no-team sentence; on the desktop's Local Server (no roles) the same
// person on the same project writes everything.
// CONTROL: a member writes, every control live.
// =============================================================================
const greyed = (el) => el.closest('[aria-disabled="true"]')?.getAttribute('title') ?? null
const rowOf = (name) => screen.getByText(name, { selector: '.rb-ent-cell-text' }).closest('tr')
const storedLevel = (name) => fx.store.levels.find(l => l.name === name)
// The matrix's two sentences (projectRoleMatrix.js, 509b8f1d): a reviewer's
// refusal of project.entity.write, and 0151's no-team refusal of every write.
const REVIEWER_DELETE = 'Reviewers can create and change assets, scenes, shots, levels and experiences, work on their own tasks, and build shot lists and edits, but cannot delete them or change the project, its phases, milestones, budget or files. Ask a project manager for a member or manager seat.'
const NO_TEAM = 'This project has no team yet. Until an admin or company manager sets its team, only they can change it.'
const LEVEL_NAMES = ['Harbour Approach', 'Lamp Room', 'Cliff Path', 'Café at Dusk']
/** The fixtures' project with no team: no project_members row at all (0151). */
const withoutTeam = () => { fx.store.projectMembers = fx.store.projectMembers.filter(m => m.project_id !== PROJECT_ID) }

describe('R1: the write gate on Levels and Experiences', () => {
  let deletes = 0
  const counting = (adapter) => {
    const del = adapter.deleteLevel.bind(adapter)
    adapter.deleteLevel = async (...args) => { deletes += 1; return del(...args) }
    return adapter
  }
  beforeEach(() => { deletes = 0 })

  it('build 6: a reviewer (a reviewer seat, the company role user, a staffed project) creates and changes — New, the rename, the status and the description live — and sees every row\'s Delete greyed with the delete\'s reason; deleteLevel is never reached', async () => {
    seat.real = { role: 'user', userId: MEMBER_ID.dev }
    await mount(counting(fx.rabbitAdapter()))
    await waitFor(() => expect(ctx.myProjectRole).toBe('reviewer'))
    expect([seat.real.role, ctx.projectIsStaffed]).toEqual(['user', true])
    expect(greyed(screen.getByRole('button', { name: 'New level' }))).toBeNull()
    for (const name of LEVEL_NAMES) {
      const row = rowOf(name)
      expect(greyed(within(row).getByRole('button', { name: `Delete ${name}`, hidden: true }))).toBe(REVIEWER_DELETE)
      // The rename and the description: editable words (buttons), not plain ones.
      expect([...row.querySelectorAll('.rb-ent-cell-text')].map(w => w.tagName)).toEqual(['BUTTON', 'BUTTON'])
      const status = within(row).getByRole('combobox', { name: `Status for ${name}` })
      expect([status.disabled, status.title]).toEqual([false, ''])
    }
    // A reviewer's change lands, by the provider's writer.
    fireEvent.change(within(rowOf('Lamp Room')).getByRole('combobox', { name: 'Status for Lamp Room' }), { target: { value: 'approved' } })
    await waitFor(() => expect(storedLevel('Lamp Room').status).toBe('approved'))
    // New opens its window for a reviewer.
    fireEvent.click(screen.getByRole('button', { name: 'New level' }))
    const create = screen.getByRole('dialog', { name: 'New level' })
    fireEvent.click(within(create).getByRole('button', { name: 'Cancel' }))
    // The bulk bar: its Status live, its Delete greyed with the delete's reason.
    fireEvent.click(screen.getByRole('button', { name: 'Select Lamp Room' }))
    const bulk = document.querySelector('.rb-ent-bulk')
    expect(greyed(within(bulk).getByRole('combobox', { name: 'Status' }))).toBeNull()
    const bulkDelete = within(bulk).getByRole('button', { name: 'Delete', hidden: true })
    expect(greyed(bulkDelete)).toBe(REVIEWER_DELETE)
    // The funnels: a press that reaches a greyed Delete asks nothing and deletes nothing.
    fireEvent.click(bulkDelete)
    expect(screen.queryByRole('dialog', { name: 'Delete levels' })).toBeNull()
    fireEvent.click(within(rowOf('Lamp Room')).getByRole('button', { name: 'Delete Lamp Room', hidden: true }))
    expect(screen.queryByRole('dialog', { name: 'Delete level?' })).toBeNull()
    expect(deletes).toBe(0)
    expect(ctx.levels.map(l => l.name)).toContain('Lamp Room')
  })

  it('build 6: a reviewer\'s window — the name, description and notes editable, the status, both dates, the thumbnail and the asset relations live; the Delete greyed with the delete\'s reason, a press on it neither asks nor closes the window; no Add new task (a task is the entity gate\'s); deleteLevel never reached', async () => {
    seat.real = { role: 'user', userId: MEMBER_ID.dev }
    await mount(counting(fx.rabbitAdapter()))
    await waitFor(() => expect(ctx.myProjectRole).toBe('reviewer'))
    fireEvent.click(screen.getByRole('button', { name: 'Open Lamp Room' }))
    const dialog = screen.getByRole('dialog', { name: 'Lamp Room' })
    const del = within(dialog).getByRole('button', { name: 'Delete level', hidden: true })
    expect(greyed(del)).toBe(REVIEWER_DELETE)
    expect(within(dialog).getByRole('combobox', { name: 'Status' }).disabled).toBe(false)
    expect(within(dialog).getByLabelText('Start date').disabled).toBe(false)
    expect(within(dialog).getByLabelText('Due date').disabled).toBe(false)
    const words = [...dialog.querySelectorAll('.rb-ent-prop-text')]
    expect(words.map(w => w.tagName)).toEqual(['BUTTON', 'BUTTON', 'BUTTON'])
    for (const name of ['Change thumbnail', 'Remove thumbnail', 'Add asset relation']) {
      expect(greyed(within(dialog).getByRole('button', { name })), name).toBeNull()
    }
    expect(within(dialog).queryByRole('button', { name: 'Add new task', hidden: true })).toBeNull()
    fireEvent.click(del)
    expect(screen.queryByRole('dialog', { name: 'Delete level?' })).toBeNull()
    expect(screen.getByRole('dialog', { name: 'Lamp Room' })).toBe(dialog)
    expect(deletes).toBe(0)
    // A reviewer's change from the window lands.
    fireEvent.change(within(dialog).getByLabelText('Start date'), { target: { value: '2026-12-01' } })
    await waitFor(() => expect(storedLevel('Lamp Room').start_date).toBe('2026-12-01'))
  })

  // 0151: a reviewer creates a level, but a file is the project's (the files
  // rows, the bucket and the folder ask can_write_project): the window's Add
  // files is the entity gate's. It offered a picker whose files were then
  // refused, one by one, after the level was made ("Level created. 2 files
  // were not added").
  it('build 6: a reviewer\'s New level: Add files greyed with the entity sentence, a pick refused, and the level made with no file; CONTROL: a member\'s Add files lists a pick', async () => {
    const pick = (dialog) => fireEvent.change(dialog.querySelector('input[type="file"]'), { target: { files: [new File(['x'], 'harbour-plan.pdf')] } })
    seat.real = { role: 'user', userId: MEMBER_ID.dev }
    const adapter = fx.rabbitAdapter()
    const uploads = vi.spyOn(adapter, 'uploadFile')
    await mount(adapter)
    await waitFor(() => expect(ctx.myProjectRole).toBe('reviewer'))
    fireEvent.click(screen.getByRole('button', { name: 'New level' }))
    let create = screen.getByRole('dialog', { name: 'New level' })
    expect(greyed(within(create).getByRole('button', { name: 'Add files', hidden: true }))).toBe(REVIEWER_DELETE)
    pick(create) // jsdom lets a change through the greyed wrapper: the handler refuses it
    expect(create.querySelector('.rb-ent-file')).toBeNull()
    fireEvent.change(within(create).getByRole('textbox', { name: 'Name *' }), { target: { value: 'Breakwater' } })
    fireEvent.click(within(create).getByRole('button', { name: 'Confirm & create' }))
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'New level' })).toBeNull())
    expect(ctx.levels.map(l => l.name)).toContain('Breakwater')
    expect(uploads).not.toHaveBeenCalled()

    cleanup(); _resetOverlaysForTests()
    fx = buildDevFixtures({ variant: 'game' }) // the project as it was, without Breakwater
    seat.real = { role: 'user', userId: MEMBER_ID.priya }
    await mount(fx.rabbitAdapter())
    await waitFor(() => expect(ctx.myProjectRole).toBe('member'))
    fireEvent.click(screen.getByRole('button', { name: 'New level' }))
    create = screen.getByRole('dialog', { name: 'New level' })
    expect(greyed(within(create).getByRole('button', { name: 'Add files' }))).toBeNull()
    pick(create)
    expect([...create.querySelectorAll('.rb-ent-file-name')].map(n => n.textContent)).toEqual(['harbour-plan.pdf'])
  })

  it('Experiences, the same page: a reviewer\'s New experience is live and a Delete greyed with the delete\'s reason', async () => {
    seat.real = { role: 'user', userId: MEMBER_ID.dev }
    await mount(fx.rabbitAdapter(), ExperiencesView, 3)
    await waitFor(() => expect(ctx.myProjectRole).toBe('reviewer'))
    expect(greyed(screen.getByRole('button', { name: 'New experience' }))).toBeNull()
    expect(greyed(within(rowOf('The Storm')).getByRole('button', { name: 'Delete The Storm', hidden: true }))).toBe(REVIEWER_DELETE)
  })

  it('0151: a company user with no seat, on a project with no team, sees New greyed with the no-team sentence, and every other write control with it; New and Delete reach nothing', async () => {
    withoutTeam()
    seat.real = { role: 'user', userId: MEMBER_ID.priya }
    await mount(counting(fx.rabbitAdapter()))
    await waitFor(() => expect(ctx.projectRosterReady).toBe(true))
    expect([ctx.projectIsStaffed, ctx.myProjectRole]).toEqual([false, null])
    const newLevel = screen.getByRole('button', { name: 'New level', hidden: true })
    expect(greyed(newLevel)).toBe(NO_TEAM)
    for (const name of LEVEL_NAMES) {
      const row = rowOf(name)
      expect(greyed(within(row).getByRole('button', { name: `Delete ${name}`, hidden: true }))).toBe(NO_TEAM)
      expect([...row.querySelectorAll('.rb-ent-cell-text')].map(w => `${w.tagName}:${w.dataset.static}`)).toEqual(['SPAN:true', 'SPAN:true'])
      const status = within(row).getByRole('combobox', { name: `Status for ${name}` })
      expect([status.disabled, status.title]).toEqual([true, NO_TEAM])
    }
    fireEvent.click(newLevel)
    expect(screen.queryByRole('dialog', { name: 'New level' })).toBeNull()
    fireEvent.click(within(rowOf('Lamp Room')).getByRole('button', { name: 'Delete Lamp Room', hidden: true }))
    expect(screen.queryByRole('dialog', { name: 'Delete level?' })).toBeNull()
    expect(deletes).toBe(0)
  })

  it('CONTROL (the desktop\'s Local Server has no roles): the same person on the same project with no team writes — New, every Delete, the rename and the status live, and the question\'s Delete reaches deleteLevel', async () => {
    holder.mode = 'local_server'
    withoutTeam()
    seat.real = { role: 'user', userId: MEMBER_ID.priya }
    await mount(counting(fx.rabbitAdapter()))
    await waitFor(() => expect(ctx.projectRosterReady).toBe(true))
    expect([ctx.adapterMode, ctx.projectIsStaffed]).toEqual(['local_server', false])
    expect(greyed(screen.getByRole('button', { name: 'New level' }))).toBeNull()
    for (const name of LEVEL_NAMES) {
      const row = rowOf(name)
      expect(greyed(within(row).getByRole('button', { name: `Delete ${name}` }))).toBeNull()
      expect([...row.querySelectorAll('.rb-ent-cell-text')].map(w => w.tagName)).toEqual(['BUTTON', 'BUTTON'])
      expect(within(row).getByRole('combobox', { name: `Status for ${name}` }).disabled).toBe(false)
    }
    fireEvent.click(within(rowOf('Lamp Room')).getByRole('button', { name: 'Delete Lamp Room' }))
    fireEvent.click(within(screen.getByRole('dialog', { name: 'Delete level?' })).getByRole('button', { name: 'Delete' }))
    await waitFor(() => expect(deletes).toBe(1))
  })

  it('CONTROL: a member writes — New, Delete, the rename and the status live, and the question\'s Delete reaches deleteLevel', async () => {
    seat.real = { role: 'user', userId: MEMBER_ID.priya }
    await mount(counting(fx.rabbitAdapter()))
    await waitFor(() => expect(ctx.myProjectRole).toBe('member'))
    expect(greyed(screen.getByRole('button', { name: 'New level' }))).toBeNull()
    const row = rowOf('Lamp Room')
    expect([...row.querySelectorAll('.rb-ent-cell-text')].map(w => w.tagName)).toEqual(['BUTTON', 'BUTTON'])
    expect(within(row).getByRole('combobox', { name: 'Status for Lamp Room' }).disabled).toBe(false)
    fireEvent.click(within(row).getByRole('button', { name: 'Delete Lamp Room' }))
    fireEvent.click(within(screen.getByRole('dialog', { name: 'Delete level?' })).getByRole('button', { name: 'Delete' }))
    await waitFor(() => expect(deletes).toBe(1))
    expect(ctx.levels.map(l => l.name)).not.toContain('Lamp Room')
  })
})

// =============================================================================
// Build 6 (0150): "Assigned to" on Levels and Experiences — one person or no
// one, the column `assignee_id`. The picker (AssigneeSelect) offers the people
// useAssignablePeople names (the Tasks tab's rule: on the cloud a staffed
// project's seats, a project with no team the whole company), writes through
// the page's own writer (updateLevel, the provider's optimistic write), and is
// greyed by the items gate with its reason. The table can filter, sort, group
// and show it (entityTableView.js); a backend that keeps no assignees (a cloud
// without 0150) has none of it. The roster's names are invented here.
// =============================================================================
describe('Build 6: Assigned to on the Levels table', () => {
  const SAM = MEMBER_ID.priya
  const LEE = MEMBER_ID.dev
  const KIM = MEMBER_ID.jonah
  // On the company, off the project's team.
  const DANA = fid('member', 99)
  beforeEach(() => {
    roster.members = [{ id: SAM, name: 'Sam' }, { id: LEE, name: 'Lee' }, { id: KIM, name: 'Kim' }, { id: DANA, name: 'Dana' }]
  })
  const pickerOf = (name) => within(rowOf(name)).getByRole('combobox', { name: `Assigned to for ${name}` })
  const words = (select) => [...select.options].map(o => o.textContent)
  // A backend that keeps no assignees, the rest the fixtures'.
  const withoutAssignees = (base) => new Proxy(base, { get: (t, k) => (k === 'assigneesAvailable' ? () => false : Reflect.get(t, k)) })

  it('a row\'s Assigned to offers the team\'s people (a staffed project) and writes assignee_id by the page\'s writer; "—" writes no one', async () => {
    await mount()
    expect(ctx.assigneesAvailable).toBe(true)
    const heads = [...document.querySelectorAll('table.ui-table thead th')].map(th => th.textContent)
    expect(heads).toEqual(['', 'Name', 'Status', 'Assigned to', 'Assets', 'Tasks', 'Description'])
    const picker = pickerOf('Lamp Room')
    expect(words(picker)).toEqual(['—', 'Sam', 'Lee', 'Kim'])
    expect([picker.value, picker.disabled]).toEqual(['', false])
    const update = vi.spyOn(ctx, 'updateLevel')
    fireEvent.change(picker, { target: { value: LEE } })
    expect(update).toHaveBeenCalledWith(storedLevel('Lamp Room').id, { assignee_id: LEE })
    await waitFor(() => expect(storedLevel('Lamp Room').assignee_id).toBe(LEE))
    expect(pickerOf('Lamp Room').value).toBe(LEE)
    fireEvent.change(pickerOf('Lamp Room'), { target: { value: '' } })
    await waitFor(() => expect(storedLevel('Lamp Room').assignee_id).toBeNull())
  })

  it('the window\'s Assigned to writes the same field, and a reviewer assigns (the items gate); Experiences has it too', async () => {
    seat.real = { role: 'user', userId: LEE }
    await mount()
    await waitFor(() => expect(ctx.myProjectRole).toBe('reviewer'))
    fireEvent.click(screen.getByRole('button', { name: 'Open Lamp Room' }))
    const dialog = screen.getByRole('dialog', { name: 'Lamp Room' })
    const picker = within(dialog).getByRole('combobox', { name: 'Assigned to' })
    expect([picker.disabled, words(picker)]).toEqual([false, ['—', 'Sam', 'Lee', 'Kim']])
    fireEvent.change(picker, { target: { value: KIM } })
    await waitFor(() => expect(storedLevel('Lamp Room').assignee_id).toBe(KIM))
    expect(pickerOf('Lamp Room').value).toBe(KIM)
    cleanup()
    fx = buildDevFixtures({ variant: 'game' })
    await mount(fx.rabbitAdapter(), ExperiencesView, 3)
    fireEvent.change(within(rowOf('The Storm')).getByRole('combobox', { name: 'Assigned to for The Storm' }), { target: { value: SAM } })
    await waitFor(() => expect(fx.store.experiences.find(e => e.name === 'The Storm').assignee_id).toBe(SAM))
  })

  it('0151: on a project with no team the picker offers the whole company, and a company user with no seat sees it disabled with the no-team sentence; nothing is written', async () => {
    withoutTeam()
    seat.real = { role: 'user', userId: SAM }
    await mount()
    await waitFor(() => expect(ctx.projectRosterReady).toBe(true))
    const picker = pickerOf('Lamp Room')
    expect(words(picker)).toEqual(['—', 'Sam', 'Lee', 'Kim', 'Dana'])
    expect([picker.disabled, picker.title]).toEqual([true, NO_TEAM])
    const update = vi.spyOn(ctx, 'updateLevel')
    fireEvent.change(picker, { target: { value: DANA } })
    expect(update).not.toHaveBeenCalled()
    expect(storedLevel('Lamp Room').assignee_id ?? null).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Open Lamp Room' }))
    const inWindow = within(screen.getByRole('dialog', { name: 'Lamp Room' })).getByRole('combobox', { name: 'Assigned to' })
    expect([inWindow.disabled, inWindow.title]).toEqual([true, NO_TEAM])
  })

  it('grouped by Assigned to: a band per person, A to Z by name, then Unassigned; sorted by it, the same order with the unassigned last', async () => {
    const assign = (name, id) => { storedLevel(name).assignee_id = id }
    assign('Harbour Approach', SAM)
    assign('Lamp Room', LEE)
    assign('Cliff Path', SAM)
    await mount()
    groupBy('assignee_id')
    expect(bands()).toEqual(['Lee', 'Sam', 'Unassigned'])
    expect([...document.querySelectorAll('.rb-ent-group-count')].map(n => n.textContent)).toEqual(['1', '2', '1'])
    expect([...groupEl('Unassigned').querySelectorAll('tr.rb-ent-row')].map(r => r.querySelector('.rb-ent-cell-text').textContent)).toEqual(['Café at Dusk'])
    groupBy('')
    fireEvent.change(screen.getByRole('combobox', { name: 'Sort' }), { target: { value: 'assignee_id' } })
    expect([...document.querySelectorAll('tr.rb-ent-row')].map(r => r.querySelector('.rb-ent-cell-text').textContent))
      .toEqual(['Lamp Room', 'Harbour Approach', 'Cliff Path', 'Café at Dusk'])
  })

  it('a backend that keeps no assignees (a cloud without 0150): no column, no window field, no such sort or grouping; CONTROL: the fixtures keep them', async () => {
    await mount(withoutAssignees(fx.rabbitAdapter()))
    expect(ctx.assigneesAvailable).toBe(false)
    expect([...document.querySelectorAll('table.ui-table thead th')].map(th => th.textContent)).toEqual(['', 'Name', 'Status', 'Assets', 'Tasks', 'Description'])
    expect(screen.queryByRole('combobox', { name: /^Assigned to/ })).toBeNull()
    const optionsOf = (menu) => [...screen.getByRole('combobox', { name: menu }).options].map(o => o.value)
    expect(optionsOf('Group')).not.toContain('assignee_id')
    expect(optionsOf('Sort')).not.toContain('assignee_id')
    fireEvent.click(screen.getByRole('button', { name: 'Open Lamp Room' }))
    expect(within(screen.getByRole('dialog', { name: 'Lamp Room' })).queryByRole('combobox', { name: 'Assigned to' })).toBeNull()
    cleanup()
    fx = buildDevFixtures({ variant: 'game' })
    await mount()
    expect(optionsOf('Group')).toContain('assignee_id')
    expect(optionsOf('Sort')).toContain('assignee_id')
    expect(screen.getAllByRole('combobox', { name: /^Assigned to for / })).toHaveLength(4)
  })
})

// The description's Assigned to field (entityTableView.js), read as the views
// engine reads it: the Tasks table's Assignee shape.
describe('Build 6: the description\'s assignee_id field', () => {
  const people = [{ id: 'p-lee', name: 'Lee' }, { id: 'p-dana', name: 'Dana' }, { id: 'p-sam', name: 'Sam' }]
  const rows = [
    { id: 'l1', name: 'One', assignee_id: 'p-sam' },
    { id: 'l2', name: 'Two', assignee_id: null },
    { id: 'l3', name: 'Three', assignee_id: 'p-dana' },
    { id: 'l4', name: 'Four', assignee_id: 'p-gone' },
    { id: 'l5', name: 'Five', assignee_id: 'p-lee' },
  ]
  const ids = (list) => list.map(r => r.id)
  it('a choice: filtered, sorted, grouped and shown after Status; its options the people given; its value the row\'s one id', () => {
    const d = entityDescription({ tableKey: 'levels', members: people })
    expect(d.field('assignee_id')).toMatchObject({ key: 'assignee_id', label: 'Assigned to', filter: 'choice', sortable: true, groupable: true, column: true })
    expect(d.fieldKeys).toEqual(['name', 'status', 'assignee_id', 'assets', 'tasks', 'description'])
    expect(d.filterFields.map(f => f.key)).toEqual(['status', 'assignee_id', 'asset', 'name', 'description'])
    expect(d.sortFields.map(f => f.key)).toContain('assignee_id')
    expect(d.groupFields.map(f => f.key)).toEqual(['status', 'assignee_id', 'asset'])
    expect(d.options('assignee_id')).toEqual([{ value: 'p-lee', label: 'Lee' }, { value: 'p-dana', label: 'Dana' }, { value: 'p-sam', label: 'Sam' }])
    expect(d.filterOps(d.field('assignee_id')).map(o => o.value)).toEqual(['is', 'is_not', 'is_empty', 'is_not_empty'])
    expect([d.valuesOf(rows[0], 'assignee_id'), d.valuesOf(rows[1], 'assignee_id')]).toEqual([['p-sam'], []])
    // By the person's name, A to Z; no one, or someone the list does not name, after every name.
    expect(ids(applyViewSorts(rows, [{ field: 'assignee_id', dir: 'asc' }], d))).toEqual(['l3', 'l5', 'l1', 'l2', 'l4'])
    expect(ids(applyViewFilters(rows, [{ field: 'assignee_id', op: 'is', values: ['p-dana', 'p-lee'] }], d))).toEqual(['l3', 'l5'])
    expect(ids(applyViewFilters(rows, [{ field: 'assignee_id', op: 'is_empty', values: [] }], d))).toEqual(['l2'])
    expect(entityTableColumns().map(c => c.key)).toEqual(['name', 'status', 'assignee_id', 'assets', 'tasks', 'description'])
  })
  it('CONTROL: where the backend keeps no assignees there is no such field — no column, filter, sort, grouping or options', () => {
    const d = entityDescription({ tableKey: 'levels', members: people, assignees: false })
    expect(d.field('assignee_id')).toBeNull()
    expect(d.fieldKeys).toEqual(['name', 'status', 'assets', 'tasks', 'description'])
    expect(d.filterFields.map(f => f.key)).toEqual(['status', 'asset', 'name', 'description'])
    expect(d.sortFields.map(f => f.key)).not.toContain('assignee_id')
    expect(d.groupFields.map(f => f.key)).toEqual(['status', 'asset'])
    expect(d.options('assignee_id')).toEqual([])
    expect(entityTableColumns({ assignees: false }).map(c => c.key)).toEqual(['name', 'status', 'assets', 'tasks', 'description'])
    // A stored sort or filter on it reads as none (the engine asks the description).
    expect(ids(applyViewSorts(rows, [{ field: 'assignee_id', dir: 'asc' }], d))).toEqual(ids(rows))
    expect(ids(applyViewFilters(rows, [{ field: 'assignee_id', op: 'is_empty', values: [] }], d))).toEqual(ids(rows))
  })
})
