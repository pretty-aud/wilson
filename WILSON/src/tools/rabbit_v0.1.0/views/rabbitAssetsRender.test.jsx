/** @vitest-environment jsdom */
// =============================================================================
// Lane B4b, mounted: the R.A.B.B.I.T. Assets PAGE on the kit (surface 3, part
// one — the page) and its two POPUPS (part two). What they DO — the kit
// Toolbar and its Tabs over a named tabpanel, the kit Table with ONE
// thumbnail column at every size, the task count a numeric cell, every
// icon-only control named for its asset, the W9 bulk-delete question on the
// kit Dialog, the saved-view Dialog, the group bands, the gallery's cards and
// the kit's empty state; then New asset and the asset's detail popup, each
// the kit's Dialog portalled into <body> — not how their source reads.
// =============================================================================

import { describe, it, expect, afterEach, beforeAll, afterAll, vi } from 'vitest'
import { render, screen, cleanup, fireEvent, within, waitFor, act } from '@testing-library/react'
import { _resetOverlaysForTests } from '../../../ui/overlay'
import { projectActionDeniedReason, taskWorkDeniedReason } from '../../../permissions/projectRoleMatrix'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { dirname, join } from 'node:path'

vi.mock('../../../cloud/auth/supabaseClient', () => ({ supabase: {}, hydrateSupabase: async () => {} }))
vi.mock('../state/RabbitProvider', () => ({ useRabbit: () => rabbit.current }))
vi.mock('../../../permissions/usePermissions', () => ({ usePermissions: () => perms.current }))
const perms = vi.hoisted(() => ({ current: null }))
// The two popups' hooks. Each returns ONE object for the whole run: the popups
// load templates in an effect keyed on `loadProjectTemplates`, and a new
// function on every render would load them forever. The popup tests below
// give the templates a list and the team its members.
const templates = vi.hoisted(() => {
  const state = { list: [] }
  return { state, api: { templates: [], loadProjectTemplates: async () => state.list } }
})
const team = vi.hoisted(() => ({ current: { members: [] } }))
vi.mock('../../../components/TeamMembers/useTeamMembers', () => ({ useTeamMembers: () => team.current }))
vi.mock('../../../components/TaskTemplates/useTaskTemplates', () => ({ useTaskTemplates: () => templates.api }))
const rabbit = vi.hoisted(() => ({ current: null }))

const { default: ProjectAssetsView } = await import('./ProjectAssetsView')

afterEach(() => {
  cleanup(); _resetOverlaysForTests(); vi.restoreAllMocks(); localStorage.clear()
  templates.state.list = []; team.current = { members: [] }
})

// Three assets: Mara is approved with a task still in flight (her row shows
// the warning), Cliff Path has a thumbnail, Festival DCP has no phase.
const ASSETS = () => [
  { id: 'a1', project_id: 'p1', name: 'Mara', type: 'character', status: 'approved', phase_id: 'ph1', start_date: '2026-08-03', due_date: '2026-08-19', description: 'Lead. Wardrobe, hair, the coat.', sort_order: 0 },
  { id: 'a2', project_id: 'p1', name: 'Cliff Path', type: 'environment', status: 'in_progress', phase_id: 'ph1', thumbnail_image: 'C:/thumbs/cliff.png', sort_order: 1 },
  { id: 'a3', project_id: 'p1', name: 'Festival DCP', type: 'deliverable', status: 'not_started', phase_id: null, sort_order: 2 },
]

// `reviewer`: a staffed project's reviewer (a company user): since 0151 they
// create and change assets, and the delete gate refuses them.
// `appRole`: the company role, where it is not the two above's (`null` is the
// Local Server's: no roles at all).
// `extra`: more of the project's context (the popups' tasks, team, writers,
// the seat: myProjectRole, projectIsStaffed, adapterMode).
function page({ assets = ASSETS(), reviewer = false, appRole, ...extra } = {}) {
  const role = appRole !== undefined ? appRole : (reviewer ? 'user' : 'admin')
  perms.current = { role, ready: true, can: () => role === 'admin' }
  const ctx = {
    project: { id: 'p1', name: 'Salt Hours' },
    assets,
    phases: [{ id: 'ph1', name: 'Pre-production' }],
    tasks: [
      { id: 't1', asset_id: 'a1', status: 'in_progress' },
      { id: 't2', asset_id: 'a1', status: 'final' },
      { id: 't3', asset_id: 'a2', status: 'waiting_to_start' },
    ],
    myProjectRole: reviewer ? 'reviewer' : 'manager',
    projectIsStaffed: reviewer,
    updateAsset: vi.fn(),
    deleteAsset: vi.fn(),
    deleteAssets: vi.fn(async () => {}),
    selectAssetStatusWarning: (a) => a.id === 'a1',
    // The provider seeds both lists (RabbitProvider's initial state). Without
    // them the detail popup's FileManager reads `ctx.files || []` — a new
    // array each render, which re-keys its thumbnail effect, which sets state:
    // an effect loop that never lets `act` return.
    files: [],
    managedFiles: [],
    ...extra,
  }
  rabbit.current = ctx
  return { ctx, ...render(<ProjectAssetsView />) }
}

describe('ProjectAssetsView — the page on the kit', () => {
  it('the toolbar is the kit Toolbar, every control at the small size, and Table / Gallery the kit Tabs over a named tabpanel', () => {
    const { container } = page()
    const toolbar = container.querySelector('.ui-toolbar')
    expect(toolbar).not.toBeNull()
    for (const el of toolbar.querySelectorAll('.ui-btn, .ui-input')) expect(el.getAttribute('data-size')).toBe('sm')
    const tabs = within(toolbar).getAllByRole('tab')
    expect(tabs.map((t) => t.textContent)).toEqual(['Table', 'Gallery'])
    expect(tabs[0].getAttribute('aria-selected')).toBe('true')
    const panel = screen.getByRole('tabpanel')
    expect(panel.id).toBeTruthy()
    for (const t of tabs) expect(t.getAttribute('aria-controls')).toBe(panel.id)
    expect(panel.contains(container.querySelector('table'))).toBe(true)
    // Filter says whether its strip is open.
    const filter = screen.getByRole('button', { name: 'Filter' })
    expect(filter.getAttribute('aria-expanded')).toBe('false')
    fireEvent.click(filter)
    expect(filter.getAttribute('aria-expanded')).toBe('true')
    expect(screen.getByRole('button', { name: 'Add filter' })).toBeTruthy()
  })

  it('New asset is the kit primary, at the toolbar\'s small size', () => {
    page()
    const add = screen.getByRole('button', { name: 'New asset' })
    expect(add.className).toContain('ui-btn')
    expect(add.getAttribute('data-variant')).toBe('primary')
    expect(add.getAttribute('data-size')).toBe('sm')
  })

  it('draws the kit Table: its header labels, a row per asset, the task count a numeric cell, status a dot and words', () => {
    const { container } = page()
    const table = container.querySelector('table.ui-table')
    expect(table).not.toBeNull()
    const heads = [...table.querySelectorAll('thead th')]
    // 0150 (build 6): Assigned to after Status, where the backend keeps it.
    expect(heads.map((th) => th.textContent)).toEqual(
      ['', 'Thumbnail', 'Name', 'Type', 'Phase', 'Status', 'Assigned to', 'Start', 'Due', 'Description', 'Tasks'])
    expect(table.querySelectorAll('tbody tr')).toHaveLength(3)
    // R4-17: the count right-aligned and tabular, under a numeric header.
    expect(heads.find((th) => th.textContent === 'Tasks').getAttribute('data-numeric')).toBe('true')
    expect([...table.querySelectorAll('tbody td[data-numeric="true"]')].map((td) => td.textContent)).toEqual(['2', '1', '0'])
    // R4-05: the kit's StatusDot beside a kit CellSelect whose words are the
    // kit's, and no colour of its own.
    const status = screen.getByRole('combobox', { name: 'Status for Cliff Path' })
    expect(status.closest('.ui-cell-select')).not.toBeNull()
    expect(status.selectedOptions[0].textContent).toBe('In progress')
    expect(status.getAttribute('style')).toBeNull()
    expect(status.closest('td').querySelector('.ui-status-dot[data-tone="signal"]')).not.toBeNull()
    // Every other in-cell select is the kit's too; a missing phase is "—".
    expect(screen.getByRole('combobox', { name: 'Type for Mara' }).closest('.ui-cell-select')).not.toBeNull()
    expect(screen.getByRole('combobox', { name: 'Phase for Festival DCP' }).selectedOptions[0].textContent).toBe('—')
    // R4-19: an empty value is an em dash, never "--".
    expect(container.textContent).not.toMatch(/--/)
  })

  it('every icon-only control is named, for its asset where it acts on one', () => {
    page()
    expect(screen.getByRole('button', { name: 'Select every asset' })).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Select Mara' })).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Delete Festival DCP' })).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Set thumbnail for Mara' })).toBeTruthy()
    expect(screen.getByRole('button', { name: 'View edit history for Cliff Path' })).toBeTruthy()
    // FX8: a row's Open is the page icon named for its asset, right after
    // its name in the one order — Open, its edit history, Delete — and there
    // is no actions column (the header above).
    for (const n of ['Cliff Path', 'Mara', 'Festival DCP']) expect(screen.getByRole('button', { name: `Open ${n}` }).querySelector('svg').classList.contains('lucide-file-text')).toBe(true)
    const cliff = screen.getByRole('button', { name: 'Open Cliff Path' }).closest('.ui-row-title')
    expect([...cliff.querySelectorAll('.ui-row-title-acts button')].map((b) => b.title))
      .toEqual(['Open Cliff Path', 'View edit history for Cliff Path', 'Delete Cliff Path'])
    expect(screen.queryByRole('button', { name: 'View asset details' })).toBeNull()
    expect(screen.getByRole('button', { name: 'Tasks not yet done — click for details' })).toBeTruthy()
    for (const b of screen.getAllByRole('button')) {
      expect(b.getAttribute('aria-label') || b.title || b.textContent.trim(), b.outerHTML.slice(0, 80)).toBeTruthy()
    }
  })

  it('the thumbnail column is one width for the whole table, at every size', () => {
    const { container } = page()
    const wrap = container.querySelector('.rb-asset-table-wrap')
    const head = container.querySelector('thead th.rb-asset-thumb-cell')
    for (const size of ['md', 'lg', 'sm']) {
      fireEvent.click(screen.getByRole('button', { name: `${size} thumbnails` }))
      expect(wrap.getAttribute('data-thumb')).toBe(size)
      for (const other of ['sm', 'md', 'lg']) {
        expect(screen.getByRole('button', { name: `${other} thumbnails` }).getAttribute('aria-pressed')).toBe(String(other === size))
      }
      // The header declares the column once, for every size; no row's cell,
      // picture or placeholder carries a size of its own (each used to).
      expect(head.getAttribute('style')).toContain('--rb-asset-thumb')
      const cells = [...container.querySelectorAll('tbody td.rb-asset-thumb-cell')]
      expect(cells).toHaveLength(3)
      for (const td of cells) {
        expect(td.getAttribute('style')).toBeNull()
        for (const el of td.querySelectorAll('*')) expect(el.getAttribute('style')).toBeNull()
      }
    }
    // A row with a picture fills the column; the two without letterbox the
    // placeholder in it.
    expect(container.querySelectorAll('tbody td.rb-asset-thumb-cell img')).toHaveLength(1)
    expect(container.querySelector('tbody td.rb-asset-thumb-cell [title="Change thumbnail for Cliff Path"] img')).not.toBeNull()
    for (const n of ['Mara', 'Festival DCP']) {
      expect(screen.getByRole('button', { name: `Set thumbnail for ${n}` }).closest('td').classList.contains('rb-asset-thumb-cell')).toBe(true)
    }
  })

  it('W9: the bulk delete asks on the kit Dialog — Cancel leaves the assets, Delete deletes them; window.confirm is never called', () => {
    const confirm = vi.spyOn(window, 'confirm')
    const { ctx } = page()
    fireEvent.click(screen.getByRole('button', { name: 'Select Mara' }))
    fireEvent.click(screen.getByRole('button', { name: 'Select Festival DCP' }))
    expect(screen.getByText('2 selected')).toBeTruthy()
    // The kit Row's own selection (R4-22).
    expect(screen.getByRole('button', { name: 'Select Mara' }).closest('tr').getAttribute('data-selected')).toBe('true')

    fireEvent.click(screen.getByRole('button', { name: 'Delete' }))
    let dialog = screen.getByRole('dialog', { name: 'Delete assets' })
    expect(dialog.textContent).toContain('Delete 2 assets?')
    expect(document.activeElement.textContent).toBe('Cancel')
    fireEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }))
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(ctx.deleteAssets).not.toHaveBeenCalled()
    expect(screen.getByText('2 selected')).toBeTruthy()

    fireEvent.click(screen.getByRole('button', { name: 'Delete' }))
    dialog = screen.getByRole('dialog', { name: 'Delete assets' })
    fireEvent.click(within(dialog).getByRole('button', { name: 'Delete' }))
    expect(ctx.deleteAssets).toHaveBeenCalledTimes(1)
    expect(ctx.deleteAssets).toHaveBeenCalledWith(['a1', 'a3'])
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(screen.queryByText('2 selected')).toBeNull()
    expect(confirm).not.toHaveBeenCalled()
  })

  // VW1m (2026-10-16), her Q-M2 ("The tasks stay"): deleting an asset never
  // deletes a task, and the question says so whenever an asset it asks about
  // has one; an asset with no task has nothing to say.
  it('VW1m: the bulk question says the tasks stay — "Their" for several, "Its" for one, nothing for assets with no task', () => {
    page()
    const ask = (...names) => {
      for (const n of names) fireEvent.click(screen.getByRole('button', { name: `Select ${n}` }))
      fireEvent.click(screen.getByRole('button', { name: 'Delete' }))
      const text = screen.getByRole('dialog', { name: 'Delete assets' }).querySelector('.rb-asset-confirm').textContent
      fireEvent.click(within(screen.getByRole('dialog', { name: 'Delete assets' })).getByRole('button', { name: 'Cancel' }))
      for (const n of names) fireEvent.click(screen.getByRole('button', { name: `Select ${n}` }))
      return text
    }
    expect(ask('Mara', 'Festival DCP')).toBe('Delete 2 assets? Their tasks stay.')
    expect(ask('Cliff Path')).toBe('Delete 1 asset? Its tasks stay.')
    expect(ask('Festival DCP')).toBe('Delete 1 asset?')
  })

  it('VW1m: an asset counts as having tasks by every item, not a task\'s first (the copy is never read where items are kept)', () => {
    page({
      tasks: [{ id: 't1', status: 'in_progress', asset_id: 'a1' }],
      taskItemsAvailable: true,
      taskItems: [
        { id: 'i1', task_id: 't1', entity_type: 'asset', entity_id: 'a1', position: 0 },
        { id: 'i2', task_id: 't1', entity_type: 'asset', entity_id: 'a3', position: 1 },
      ],
    })
    fireEvent.click(screen.getByRole('button', { name: 'Select Festival DCP' }))
    fireEvent.click(screen.getByRole('button', { name: 'Delete' }))
    expect(screen.getByRole('dialog', { name: 'Delete assets' }).querySelector('.rb-asset-confirm').textContent).toBe('Delete 1 asset? Its tasks stay.')
  })

  // VW1e (2026-10-25): the browser's saved views (the *Save current view*
  // dialog and the old Views menu) are gone (her Q17, "Start fresh"); the
  // project's views on this table are views/tableViews/assetsViews.test.jsx's.
  it('VW1e: the Views button names the view on screen, All at first, and the old menu and its dialog are gone', () => {
    page()
    const views = screen.getByRole('button', { name: 'Views: All' })
    expect(views.getAttribute('data-table')).toBe('assets')
    expect(views.getAttribute('aria-haspopup')).toBe('dialog')
    expect(screen.queryByRole('button', { name: 'Views' })).toBeNull()
    fireEvent.click(views)
    expect(screen.queryByRole('button', { name: 'Save current view' })).toBeNull()
    expect(screen.getByRole('dialog', { name: 'Views' })).toBeTruthy()
  })

  it('grouped by status, each group is one band: a button with the kit StatusDot, its words and its count', () => {
    const { container } = page()
    fireEvent.change(screen.getByRole('combobox', { name: 'Group' }), { target: { value: 'status' } })
    const bands = [...container.querySelectorAll('tbody tr.rb-asset-group-row')]
    expect(bands.map((r) => r.textContent)).toEqual(['Not started1', 'In progress1', 'Approved1'])
    for (const r of bands) {
      expect(r.querySelector('.ui-status-dot')).not.toBeNull()
      expect(r.querySelector('[style]')).toBeNull()
    }
    const toggle = within(bands[0]).getByRole('button')
    expect(toggle.getAttribute('aria-expanded')).toBe('true')
    fireEvent.click(toggle)
    expect(toggle.getAttribute('aria-expanded')).toBe('false')
    expect(container.querySelectorAll('tbody tr.rb-asset-row')).toHaveLength(2)
  })

  it('the Gallery tab draws the cards: the kit Card, the kit StatusBadge, "N task(s)" in the mono', () => {
    const { container } = page()
    fireEvent.click(screen.getByRole('tab', { name: 'Gallery' }))
    expect(container.querySelector('table')).toBeNull()
    const cards = [...container.querySelectorAll('.rb-asset-card')]
    expect(cards).toHaveLength(3)
    for (const c of cards) expect(c.classList.contains('ui-card')).toBe(true)
    expect(screen.getByRole('tabpanel').contains(cards[0])).toBe(true)
    // The walk proves the gallery by this text: it stays exactly as it was.
    expect(cards.map((c) => c.querySelector('.rb-asset-card-count').textContent)).toEqual(['2 tasks', '1 task', '0 tasks'])
    expect(cards[1].querySelector('.ui-status').textContent).toBe('In progress')
    expect(screen.getByRole('button', { name: 'Delete Festival DCP' })).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Status mismatch — click for details' })).toBeTruthy()
  })

  // 0151 (build 6): the read-only viewer is a company user with no seat on a
  // staffed project (a reviewer changes assets now: the 0151 block below).
  // Delete is no longer absent for them: it stays, greyed, saying why.
  it('a read-only viewer keeps the gate: New asset greyed in place, every cell plain or disabled with the reason, Delete greyed', () => {
    const { container, ctx } = page({ appRole: 'user', myProjectRole: null, projectIsStaffed: true })
    const seatless = { appRole: 'user', projectRole: null, isStaffed: true }
    const itemsReason = projectActionDeniedReason(seatless, 'project.items.write')
    const writeReason = projectActionDeniedReason(seatless, 'project.entity.write')
    expect(itemsReason).toMatch(/^You have no seat on this project\./)
    // GatedAction: the control stays where it was, greyed, and says why.
    const add = screen.getByRole('button', { name: 'New asset' })
    expect(add.closest('[aria-disabled="true"]').getAttribute('title')).toBe(itemsReason)
    const cells = [...container.querySelectorAll('tbody select, tbody input')]
    expect(cells.length).toBeGreaterThan(0)
    for (const s of cells) {
      expect(s.disabled, s.getAttribute('aria-label')).toBe(true)
      expect(s.title, s.getAttribute('aria-label')).toBe(itemsReason)
    }
    expect(container.querySelector('tbody .rb-asset-cell-text[data-static="true"]')).not.toBeNull()
    const del = screen.getByRole('button', { name: 'Delete Mara' })
    expect(del.closest('[aria-disabled="true"]').getAttribute('title')).toBe(writeReason)
    fireEvent.click(del) // jsdom does not honour inert: the funnel must refuse
    expect(ctx.deleteAsset).not.toHaveBeenCalled()
    // Selecting still works; the bulk actions are the two gated groups.
    fireEvent.click(screen.getByRole('button', { name: 'Select Mara' }))
    const bulk = container.querySelector('.rb-asset-bulk')
    expect([...bulk.querySelectorAll('[aria-disabled="true"]')].map((g) => g.getAttribute('title'))).toEqual([itemsReason, writeReason])
    expect(ctx.updateAsset).not.toHaveBeenCalled()
  })

  it('an empty project says so with the kit EmptyState, in sentence case', () => {
    page({ assets: [] })
    // VW1e: the table's polite live region is the page's other status.
    const empty = screen.getAllByRole('status').find(el => el.className.includes('ui-empty'))
    expect(empty).toBeTruthy()
    expect(empty.querySelector('.ui-empty-title').textContent).toBe('No assets yet')
    expect(empty.textContent).toContain('to get started')
  })
})

describe('ProjectAssetsView — the popups on the kit', () => {
  // jsdom loads no stylesheet: give it the position rules a browser has — the
  // hand-rolled layers' `fixed` (Tailwind's) and the kit backdrop's — so any
  // check that reads a computed position is tested against what the app
  // computes. (The popup's own layer guard is gone since B4c: every layer it
  // opens is a kit Dialog on the modal stack — rabbitVideoRender.test.jsx
  // opens its player.) FileManager asks the desktop route for video support
  // on mount.
  let positions, realFetch
  beforeAll(() => {
    positions = document.createElement('style')
    positions.textContent = '.fixed { position: fixed; } .ui-dialog-backdrop { position: fixed; }'
    document.head.appendChild(positions)
    realFetch = globalThis.fetch
    globalThis.fetch = vi.fn(() => Promise.reject(new Error('no network in this test')))
  })
  afterAll(() => { positions.remove(); globalThis.fetch = realFetch })

  const escape = () => fireEvent.keyDown(document.activeElement || document.body, { key: 'Escape' })
  const openDetail = (name) => {
    const i = ASSETS().findIndex((a) => a.name === name)
    fireEvent.click(screen.getByRole('button', { name: `Open ${ASSETS()[i].name}` }))
    return screen.getByRole('dialog', { name })
  }

  /* FX3 (Audrey, 2026-10-11: "right below the title of the item you had a
     color banner/bar that was the color of the status ... lets add the back
     in"): the kit's StatusBanner, one component for every item popup. */
  it('FX3: the status banner sits directly under the title, across the popup, in the row\'s tone, and follows the status live (a change, then an undo)', () => {
    const { ctx, rerender } = page()
    const rowDot = screen.getByRole('combobox', { name: 'Status for Mara' }).closest('td').querySelector('.ui-status-dot')
    const dialog = openDetail('Mara')
    const band = dialog.querySelector(':scope > .ui-dialog-band')
    expect(band.previousElementSibling.classList.contains('ui-dialog-head')).toBe(true)
    expect(band.nextElementSibling.classList.contains('ui-dialog-body')).toBe(true)
    expect(dialog.querySelector('.ui-dialog-subtitle')).toBeNull()
    const read = () => {
      const b = band.querySelector(':scope > .ui-status-banner')
      return [b.dataset.status, b.dataset.tone, b.textContent, rowDot.dataset.tone]
    }
    expect(read()).toEqual(['approved', 'success', 'Approved', 'success'])
    // The status changes: the banner recolours with the row.
    rabbit.current = { ...ctx, assets: ctx.assets.map((a) => (a.id === 'a1' ? { ...a, status: 'blocked' } : a)) }
    rerender(<ProjectAssetsView />)
    expect(read()).toEqual(['blocked', 'danger', 'Blocked', 'danger'])
    // Undo writes the old status back: the banner follows it.
    rabbit.current = ctx
    rerender(<ProjectAssetsView />)
    expect(read()).toEqual(['approved', 'success', 'Approved', 'success'])
  })

  it('New asset opens the kit Dialog in <body> at the form width, titled in sentence case; Cancel creates nothing', () => {
    const { ctx } = page({ addAsset: vi.fn() })
    fireEvent.click(screen.getByRole('button', { name: 'New asset' }))
    const dialog = screen.getByRole('dialog', { name: 'Create new asset' })
    expect(dialog.className).toContain('ui-dialog')
    expect(dialog.getAttribute('data-width')).toBe('form')
    // Portalled: its backdrop is a child of <body>, outside the page's tree.
    expect(dialog.closest('.ui-dialog-backdrop').parentElement).toBe(document.body)
    // The kit Field: the Label step over each native field; Name has focus.
    const name = within(dialog).getByRole('textbox', { name: 'Name *' })
    expect(document.activeElement).toBe(name)
    for (const f of dialog.querySelectorAll('.ui-dialog-body input, .ui-dialog-body select, .ui-dialog-body textarea')) {
      expect(f.classList.contains('ui-input')).toBe(true)
      expect(f.closest('.ui-field')).not.toBeNull()
    }
    // Status: the kit's dot beside the kit's words, and no colour of its own.
    const status = within(dialog).getByRole('combobox', { name: 'Status' })
    expect(status.getAttribute('style')).toBeNull()
    expect(status.selectedOptions[0].textContent).toBe('Not started')
    expect([...status.options].every((o) => o.getAttribute('style') === null)).toBe(true)
    expect(status.parentElement.querySelector('.ui-status-dot[data-tone="neutral"]')).not.toBeNull()
    // Every value the popup started with, and no "--" (R4-19).
    expect(within(dialog).getByRole('combobox', { name: 'Type' }).value).toBe('other')
    expect(within(dialog).getByRole('combobox', { name: 'Phase' }).selectedOptions[0].textContent).toBe('No phase')
    expect(dialog.textContent).not.toMatch(/--/)
    // The footer: the note, Cancel, and the kit primary (disabled until named).
    expect(within(dialog).getByText('Nothing is saved until you confirm.').className).toBe('rb-asset-new-note')
    const create = within(dialog).getByRole('button', { name: 'Confirm & create' })
    expect(create.getAttribute('data-variant')).toBe('primary')
    expect(create.closest('.ui-dialog-foot')).not.toBeNull()
    expect(create.disabled).toBe(true)
    fireEvent.change(name, { target: { value: 'Harbour' } })
    expect(create.disabled).toBe(false)

    fireEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }))
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(ctx.addAsset).not.toHaveBeenCalled()
  })

  it('New asset: the backdrop and Escape still close it, creating nothing', () => {
    const { ctx } = page({ addAsset: vi.fn() })
    fireEvent.click(screen.getByRole('button', { name: 'New asset' }))
    fireEvent.mouseDown(screen.getByRole('dialog').parentElement)
    expect(screen.queryByRole('dialog')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'New asset' }))
    escape()
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(ctx.addAsset).not.toHaveBeenCalled()
  })

  it('Confirm & create builds the asset as before, applies the chosen template in dependency order, then opens the asset', async () => {
    templates.state.list = [{
      id: 'tp1', name: 'Character build', tasks: [
        { id: 'k2', name: 'Rig', role_slug: 'rigger', bid_days: 2, depends_on: ['k1'] },
        { id: 'k1', name: 'Model', role_slug: 'modeler', bid_days: 3, depends_on: [] },
      ],
    }]
    // The new asset "is" Cliff Path, so the detail popup has an asset to open.
    const { ctx } = page({
      addAsset: vi.fn(async () => ({ id: 'a2' })),
      addTask: vi.fn(async (t) => ({ id: `new-${t.title}` })),
    })
    fireEvent.click(screen.getByRole('button', { name: 'New asset' }))
    const dialog = screen.getByRole('dialog', { name: 'Create new asset' })
    fireEvent.change(within(dialog).getByRole('textbox', { name: 'Name *' }), { target: { value: '  Harbour  ' } })
    fireEvent.change(within(dialog).getByRole('combobox', { name: 'Type' }), { target: { value: 'environment' } })
    fireEvent.change(within(dialog).getByRole('combobox', { name: 'Phase' }), { target: { value: 'ph1' } })
    fireEvent.change(within(dialog).getByLabelText('Start date'), { target: { value: '2026-08-03' } })
    await within(dialog).findByRole('option', { name: 'Character build (2 tasks, 5d)' })
    fireEvent.change(within(dialog).getByRole('combobox', { name: 'Task template' }), { target: { value: 'tp1' } })
    // The preview: its head in the Label step, each role the kit's Badge.
    expect(within(dialog).getByText('Tasks to be created (2)')).toBeTruthy()
    expect([...dialog.querySelectorAll('.rb-asset-preview .ui-badge')].map((b) => b.textContent)).toEqual(['rigger', 'modeler'])

    fireEvent.click(within(dialog).getByRole('button', { name: 'Confirm & create' }))
    await waitFor(() => expect(screen.getByRole('dialog', { name: 'Cliff Path' })).toBeTruthy())
    expect(screen.queryByRole('dialog', { name: 'Create new asset' })).toBeNull()
    expect(ctx.addAsset).toHaveBeenCalledTimes(1)
    expect(ctx.addAsset).toHaveBeenCalledWith({
      name: 'Harbour', type: 'environment', status: 'not_started', phase_id: 'ph1',
      description: '', start_date: '2026-08-03', due_date: null, task_template_id: 'tp1',
    })
    expect(ctx.addTask.mock.calls.map(([t]) => [t.title, t.asset_id, t.assigned_role_slug, t.start_date, t.end_date])).toEqual([
      ['Model', 'a2', 'modeler', '2026-08-03', '2026-08-05'],
      ['Rig', 'a2', 'rigger', '2026-08-06', '2026-08-07'],
    ])
  })

  it('a failed create says so inside the Dialog\'s footer, and the popup keeps what was typed', async () => {
    page({ addAsset: vi.fn(async () => { throw new Error('assets: permission denied') }) })
    fireEvent.click(screen.getByRole('button', { name: 'New asset' }))
    const dialog = screen.getByRole('dialog', { name: 'Create new asset' })
    fireEvent.change(within(dialog).getByRole('textbox', { name: 'Name *' }), { target: { value: 'Harbour' } })
    fireEvent.click(within(dialog).getByRole('button', { name: 'Confirm & create' }))
    const alert = await within(dialog).findByRole('alert')
    expect(alert.textContent).toBe('assets: permission denied')
    expect(alert.closest('.ui-dialog-foot')).not.toBeNull()
    expect(within(dialog).getByRole('textbox', { name: 'Name *' }).value).toBe('Harbour')
  })

  it('a row\'s Open opens the kit Dialog in <body>, 1152px wide and named by the asset; Done is the kit primary; Escape closes it', () => {
    page()
    const dialog = openDetail('Mara')
    expect(dialog.className).toContain('ui-dialog')
    expect(dialog.style.width).toBe('1152px')
    expect(dialog.closest('.ui-dialog-backdrop').parentElement).toBe(document.body)
    // The title is the editable name (R4-09), with the status as the kit's
    // StatusBanner across the popup under it (FX3).
    expect(within(dialog.querySelector('.ui-dialog-title')).getByRole('button', { name: 'Mara' })).toBeTruthy()
    expect(dialog.querySelector('.ui-dialog-band > .ui-status-banner').textContent).toBe('Approved')
    const done = within(dialog).getByRole('button', { name: 'Done' })
    expect(done.className).toContain('ui-btn')
    expect(done.getAttribute('data-variant')).toBe('primary')
    expect(done.closest('.ui-dialog-foot')).not.toBeNull()
    // No inline colour anywhere in the popup, and no "--" (R4-19).
    for (const el of dialog.querySelectorAll('[style]')) expect(el.getAttribute('style')).not.toMatch(/color/)
    expect(dialog.textContent).not.toMatch(/--/)
    escape()
    expect(screen.queryByRole('dialog')).toBeNull()

    // Done and the backdrop close it too, as they did.
    fireEvent.click(within(openDetail('Mara')).getByRole('button', { name: 'Done' }))
    expect(screen.queryByRole('dialog')).toBeNull()
    fireEvent.mouseDown(openDetail('Mara').parentElement)
    expect(screen.queryByRole('dialog')).toBeNull()
  })

  it('the title edits the name in place: Enter commits; Escape reverts and the popup stays, and the next Escape closes it', () => {
    const { ctx } = page()
    const dialog = openDetail('Mara')
    const title = dialog.querySelector('.ui-dialog-title')
    fireEvent.click(within(title).getByRole('button', { name: 'Mara' }))
    let field = within(title).getByRole('textbox', { name: 'Name' })
    expect(field.className).toContain('ui-input')
    fireEvent.change(field, { target: { value: 'Mara Vance' } })
    fireEvent.keyDown(field, { key: 'Enter' })
    expect(ctx.updateAsset).toHaveBeenCalledWith('a1', { name: 'Mara Vance' })

    fireEvent.click(within(title).getByRole('button', { name: 'Mara' }))
    field = within(title).getByRole('textbox', { name: 'Name' })
    fireEvent.change(field, { target: { value: 'Oops' } })
    fireEvent.keyDown(field, { key: 'Escape' })
    expect(screen.getByRole('dialog', { name: 'Mara' })).toBeTruthy()
    expect(within(title).queryByRole('textbox')).toBeNull()
    expect(ctx.updateAsset).not.toHaveBeenCalledWith('a1', { name: 'Oops' })
    escape()
    expect(screen.queryByRole('dialog')).toBeNull()
  })

  it('the property grid: status a StatusDot beside the kit CellSelect with no colour of its own; every other select the kit\'s; the dates the lane\'s field', () => {
    const { ctx } = page()
    const dialog = openDetail('Mara')
    const status = within(dialog).getByRole('combobox', { name: 'Status' })
    expect(status.closest('.ui-cell-select')).not.toBeNull()
    expect(status.getAttribute('style')).toBeNull()
    expect(status.selectedOptions[0].textContent).toBe('Approved')
    expect(status.closest('.rb-asset-status').querySelector('.ui-status-dot[data-tone="success"]')).not.toBeNull()
    for (const n of ['Type', 'Phase', 'Task template']) {
      expect(within(dialog).getByRole('combobox', { name: n }).closest('.ui-cell-select'), n).not.toBeNull()
    }
    expect(within(dialog).getByRole('combobox', { name: 'Phase' }).selectedOptions[0].textContent).toBe('Pre-production')
    fireEvent.change(status, { target: { value: 'final' } })
    expect(ctx.updateAsset).toHaveBeenCalledWith('a1', { status: 'final' })
    fireEvent.change(within(dialog).getByRole('combobox', { name: 'Phase' }), { target: { value: '' } })
    expect(ctx.updateAsset).toHaveBeenLastCalledWith('a1', { phase_id: null })
    // The dates: the lane's borderless field with its dark picker (R4-28).
    const start = within(dialog).getByLabelText('Start date')
    expect(start.className).toBe('rb-asset-date')
    expect(start.value).toBe('2026-08-03')
    expect(within(dialog).getByLabelText('Due date').value).toBe('2026-08-19')
    // Tasks: a count, in the mono.
    expect(dialog.querySelector('.rb-asset-prop-value[data-numeric="true"]').textContent).toBe('2')
    // The description opens its editor, whose Escape reverts and keeps the popup.
    fireEvent.click(within(dialog).getByRole('button', { name: 'Lead. Wardrobe, hair, the coat.' }))
    const desc = within(dialog).getByRole('textbox', { name: 'Description' })
    fireEvent.change(desc, { target: { value: 'Changed' } })
    fireEvent.keyDown(desc, { key: 'Escape' })
    expect(screen.getByRole('dialog', { name: 'Mara' })).toBeTruthy()
    expect(within(dialog).queryByRole('textbox', { name: 'Description' })).toBeNull()
    // REVERTS, not merely closes: the draft is never written — the field
    // commits on blur, and the Escape takes it away with the draft in it.
    expect(ctx.updateAsset).not.toHaveBeenCalledWith('a1', { description: 'Changed' })
    expect(ctx.updateAsset.mock.calls.filter(([, patch]) => 'description' in patch)).toEqual([])
  })

  it('the tasks table is the kit Table at its 36px row, framed on the paper: a StatusDot and the kit CellSelect in each row, the bid a numeric cell', () => {
    team.current = { members: [{ id: 'm1', name: 'Ines Ruiz' }, { id: 'm2', name: 'Tomas Berg' }] }
    const { ctx } = page({
      tasks: [
        { id: 't1', asset_id: 'a1', title: 'Wardrobe pass', status: 'in_progress', bid_days: 2.5, assignee_id: 'm1' },
        { id: 't2', asset_id: 'a1', title: 'Hair groom', status: 'final', bid_days: null },
      ],
      teamAssignments: [{ member_id: 'm1' }, { member_id: 'm2' }],
      updateTask: vi.fn(),
    })
    const dialog = openDetail('Mara')
    const table = dialog.querySelector('table.ui-table.rb-asset-task-table')
    expect(table).not.toBeNull()
    // Not `dense` (B4c review round two): 36px, as FileManager's table under
    // it — Q11 keeps 32 for the media tables. Its scroller is the frame
    // rabbitFiles.css puts on the paper (the header's band on the popup).
    expect(table.hasAttribute('data-dense')).toBe(false)
    expect(table.parentElement.matches('.ui-table-scroll.rb-asset-task-scroll')).toBe(true)
    expect(table.parentElement.closest('.rb-asset-detail')).not.toBeNull()
    expect([...table.querySelectorAll('thead th')].map((th) => th.textContent)).toEqual(['Title', 'Status', 'Bid', 'Assignee', 'Reviewer'])
    expect(table.querySelectorAll('tbody tr')).toHaveLength(2)
    // R4-17: the bid right-aligned and tabular under a numeric header; none is
    // an em dash (R4-19).
    expect([...table.querySelectorAll('thead th')].find((th) => th.textContent === 'Bid').getAttribute('data-numeric')).toBe('true')
    expect([...table.querySelectorAll('tbody td[data-numeric="true"]')].map((td) => td.textContent)).toEqual(['2.5d', '—'])
    // R4-05: the kit's dot beside the kit's words; the select has no colour.
    const status = within(table).getByRole('combobox', { name: 'Status for Wardrobe pass' })
    expect(status.closest('.ui-cell-select')).not.toBeNull()
    expect(status.getAttribute('style')).toBeNull()
    expect(status.selectedOptions[0].textContent).toBe('In progress')
    expect(status.closest('td').querySelector('.ui-status-dot[data-tone="signal"]')).not.toBeNull()
    for (const el of table.querySelectorAll('[style]')) expect(el.getAttribute('style')).not.toMatch(/color/)
    // Assignee and reviewer: the kit's CellSelect, "—" for nobody.
    const assignee = within(table).getByRole('combobox', { name: 'Assignee for Wardrobe pass' })
    expect(assignee.closest('.ui-cell-select')).not.toBeNull()
    expect(assignee.selectedOptions[0].textContent).toBe('Ines Ruiz')
    expect(within(table).getByRole('combobox', { name: 'Reviewer for Hair groom' }).selectedOptions[0].textContent).toBe('—')
    fireEvent.change(assignee, { target: { value: 'm2' } })
    expect(ctx.updateTask).toHaveBeenLastCalledWith('t1', { assignee_id: 'm2' })
    fireEvent.change(assignee, { target: { value: '' } })
    expect(ctx.updateTask).toHaveBeenLastCalledWith('t1', { assignee_id: null })
    fireEvent.change(status, { target: { value: 'pending_review' } })
    expect(ctx.updateTask).toHaveBeenLastCalledWith('t1', { status: 'pending_review' })
  })

  it('an asset with no tasks says so with the kit EmptyState', () => {
    page()
    const dialog = openDetail('Festival DCP')
    expect(dialog.querySelector('table.rb-asset-task-table')).toBeNull()
    expect(within(dialog).getByText('No tasks on this asset').closest('.ui-empty')).not.toBeNull()
  })

  // B4b surface 4 rewrote this one: the fields are RelationsPanel's
  // RelationBadge now (R4-27; the "N scene(s)" words it pinned are gone), and
  // the pickers are the kit Dialog, portalled: on the modal stack, so an
  // Escape is the picker's alone and needs no guard from the popup.
  it('the relation fields are the RelationBadge and keep their clicks; a picker opened from the popup (its own, or the sidebar\'s) is a kit Dialog on top, so Escape closes only it', () => {
    const assets = ASSETS()
    assets[0].scene_ids = ['s1']
    page({
      assets,
      project: { id: 'p1', name: 'Salt Hours', scenes_enabled: true },
      scenes: [{ id: 's1', name: 'Harbour at dawn' }, { id: 's2', name: 'Night market' }],
      shots: [],
    })
    const dialog = openDetail('Mara')
    // The count and the one active treatment; none is "0", quiet.
    const scenes = within(dialog).getByRole('button', { name: 'Scenes: 1 linked' })
    const shots = within(dialog).getByRole('button', { name: 'Shots: 0 linked' })
    expect(scenes.className).toBe('rb-rel-badge')
    expect(scenes.getAttribute('data-active')).toBe('true')
    expect(shots.getAttribute('data-active')).toBe('false')

    fireEvent.click(scenes)
    const picker = screen.getByRole('dialog', { name: 'Link scenes' })
    expect(picker.closest('.ui-dialog-backdrop').parentElement).toBe(document.body)
    escape()
    expect(screen.queryByRole('dialog', { name: 'Link scenes' })).toBeNull()
    expect(screen.getByRole('dialog', { name: 'Mara' })).toBeTruthy()
    // The picker still closes on its own backdrop, and the popup stays.
    fireEvent.click(scenes)
    fireEvent.mouseDown(screen.getByRole('dialog', { name: 'Link scenes' }).parentElement)
    expect(screen.queryByRole('dialog', { name: 'Link scenes' })).toBeNull()
    expect(screen.getByRole('dialog', { name: 'Mara' })).toBeTruthy()

    // The relations sidebar's own picker: the same Dialog, the same Escape.
    fireEvent.click(within(dialog.querySelector('.rb-asset-detail-side')).getByRole('button', { name: 'Link scene' }))
    expect(screen.getByRole('dialog', { name: 'Link scenes' })).toBeTruthy()
    escape()
    expect(screen.queryByRole('dialog', { name: 'Link scenes' })).toBeNull()
    expect(screen.getByRole('dialog', { name: 'Mara' })).toBeTruthy()
    escape()
    expect(screen.queryByRole('dialog')).toBeNull()
  })

  it('MO3: the description\'s links are read again once its save has landed', async () => {
    const adapter = {
      listMothItemRelationships: vi.fn(async () => ({ out: [], in: [] })),
      listMothTags: vi.fn(async () => []),
      listMothTagAssignments: vi.fn(async () => []),
    }
    let land
    const { ctx } = page({ getAdapter: () => adapter })
    ctx.updateAsset.mockImplementation(() => new Promise(r => { land = r }))
    const dialog = openDetail('Mara')
    await waitFor(() => expect(adapter.listMothItemRelationships.mock.calls.length).toBeGreaterThanOrEqual(2), { timeout: 3000 })
    fireEvent.click(within(dialog).getByRole('button', { name: 'Lead. Wardrobe, hair, the coat.' }))
    const desc = within(dialog).getByRole('textbox', { name: 'Description' })
    fireEvent.change(desc, { target: { value: 'Lead. The coat.' } })
    fireEvent.blur(desc)
    expect(ctx.updateAsset).toHaveBeenCalledWith('a1', { description: 'Lead. The coat.' })
    const before = adapter.listMothItemRelationships.mock.calls.length
    await act(async () => { await new Promise(r => setTimeout(r, 30)) })
    expect(adapter.listMothItemRelationships.mock.calls.length).toBe(before)
    await act(async () => { land({}) })
    await waitFor(() => expect(adapter.listMothItemRelationships.mock.calls.length).toBe(before + 1))
  })
})

// ── 0151 (build 6): who may create, change and delete an asset ─────────────
// The database is the truth (can_write_production_items, can_write_project;
// the browser's mirror is projectRoleMatrix, read here for every sentence): a
// reviewer creates and changes assets — and their own tasks — but neither
// deletes an asset nor applies a template (it creates tasks); a company user
// meets a project with no team closed; the Local Server has no roles, so
// nothing there is greyed. And 0150's Assigned to. Each rule has a CONTROL.
describe('0151: the reviewer and no-team rules on the Assets tab, and Assigned to (0150)', () => {
  // The popups' needs, as the describe above gives them.
  let positions, realFetch
  beforeAll(() => {
    positions = document.createElement('style')
    positions.textContent = '.fixed { position: fixed; } .ui-dialog-backdrop { position: fixed; }'
    document.head.appendChild(positions)
    realFetch = globalThis.fetch
    globalThis.fetch = vi.fn(() => Promise.reject(new Error('no network in this test')))
  })
  afterAll(() => { positions.remove(); globalThis.fetch = realFetch })

  const REVIEWER = { appRole: 'user', projectRole: 'reviewer', isStaffed: true }
  const NO_TEAM = { appRole: 'user', projectRole: null, isStaffed: false }
  const greyed = (el) => el.closest('[aria-disabled="true"]')
  const openDetail = (name) => {
    fireEvent.click(screen.getByRole('button', { name: `Open ${name}` }))
    return screen.getByRole('dialog', { name })
  }
  const rowNames = (container) => [...container.querySelectorAll('tbody tr.rb-asset-row')]
    .map((r) => r.querySelector('[aria-label^="Select "]').getAttribute('aria-label').slice('Select '.length))

  it('a reviewer: New asset and every cell live; Delete greyed with the reason in the row, the bulk bar and the card, and none deletes', () => {
    const { container, ctx } = page({ reviewer: true, addAsset: vi.fn() })
    const reason = projectActionDeniedReason(REVIEWER, 'project.entity.write')
    expect(reason).toMatch(/^Reviewers can create and change assets/)
    // Creating and changing: live (project.items.write has the reviewer seat).
    const add = screen.getByRole('button', { name: 'New asset' })
    expect(greyed(add)).toBeNull()
    for (const s of container.querySelectorAll('tbody select, tbody input')) {
      expect(s.disabled, s.getAttribute('aria-label')).toBe(false)
    }
    fireEvent.change(screen.getByRole('combobox', { name: 'Status for Mara' }), { target: { value: 'final' } })
    expect(ctx.updateAsset).toHaveBeenLastCalledWith('a1', { status: 'final' })
    // Deleting (the Trash): greyed with the reason, and the funnel refuses.
    const del = screen.getByRole('button', { name: 'Delete Mara' })
    expect(greyed(del).getAttribute('title')).toBe(reason)
    fireEvent.click(del)
    expect(ctx.deleteAsset).not.toHaveBeenCalled()
    // The bulk bar: Status, Type and Phase live, Delete greyed.
    fireEvent.click(screen.getByRole('button', { name: 'Select Mara' }))
    const bulk = container.querySelector('.rb-asset-bulk')
    expect([...bulk.querySelectorAll('[aria-disabled="true"]')].map((g) => g.getAttribute('title'))).toEqual([reason])
    expect(greyed(within(bulk).getByRole('combobox', { name: 'Status' }))).toBeNull()
    fireEvent.click(within(bulk).getByRole('button', { name: 'Delete' }))
    expect(screen.queryByRole('dialog', { name: 'Delete assets' })).toBeNull()
    expect(ctx.deleteAssets).not.toHaveBeenCalled()
    // The card's Delete too.
    fireEvent.click(screen.getByRole('tab', { name: 'Gallery' }))
    expect(greyed(screen.getByRole('button', { name: 'Delete Festival DCP' })).getAttribute('title')).toBe(reason)
    // New asset opens; its template creates tasks, so it is greyed with the reason.
    fireEvent.click(screen.getByRole('button', { name: 'New asset' }))
    const dialog = screen.getByRole('dialog', { name: 'Create new asset' })
    expect(greyed(within(dialog).getByRole('combobox', { name: /^Task template/ })).getAttribute('title')).toBe(reason)
    expect(greyed(within(dialog).getByRole('textbox', { name: 'Name *' }))).toBeNull()
  })

  // The card's picture tool points the row at a picture on this computer and
  // makes its poster there (no upload to the cloud's picture store), so it is
  // the items gate's. A seat refused it saw no tool at all; it is greyed in
  // the tool's place now, saying why.
  it('a gallery card\'s picture tool: greyed in its place with the reason for a seat with none; CONTROL: a reviewer\'s is live', () => {
    const itemsReason = projectActionDeniedReason({ appRole: 'user', projectRole: null, isStaffed: true }, 'project.items.write')
    const hoverMara = () => {
      fireEvent.click(screen.getByRole('tab', { name: 'Gallery' }))
      const card = document.querySelector('.rb-asset-card')
      fireEvent.mouseEnter(card)
      return within(card).getByRole('button', { name: 'Set thumbnail for Mara' })
    }
    page({ appRole: 'user', myProjectRole: null, projectIsStaffed: true })
    const refused = hoverMara()
    const gate = greyed(refused)
    expect(gate?.getAttribute('title')).toBe(itemsReason)
    expect(gate.classList.contains('rb-asset-card-thumb-gate')).toBe(true)
    expect(gate.parentElement.classList.contains('rb-asset-card-media')).toBe(true)
    cleanup(); _resetOverlaysForTests()
    page({ reviewer: true })
    const live = hoverMara()
    expect(greyed(live)).toBeNull()
    expect(live.parentElement.classList.contains('rb-asset-card-media')).toBe(true)
  })

  it('a reviewer in the asset window: the asset\'s fields live, the template (it creates tasks) disabled with the reason; CONTROL: a member applies it', async () => {
    templates.state.list = [{ id: 'tp1', name: 'Character build', tasks: [{ id: 'k1', name: 'Model', role_slug: 'modeler', bid_days: 3, depends_on: [] }] }]
    const reason = projectActionDeniedReason(REVIEWER, 'project.entity.write')
    const addTask = vi.fn(async (t) => ({ id: `new-${t.title}` }))
    const { ctx } = page({ reviewer: true, addTask })
    let dialog = openDetail('Mara')
    for (const name of ['Type', 'Status', 'Phase']) expect(within(dialog).getByRole('combobox', { name }).disabled, name).toBe(false)
    expect(within(dialog).getByLabelText('Start date').disabled).toBe(false)
    expect(greyed(within(dialog).getByRole('button', { name: 'Set thumbnail' }))).toBeNull()
    fireEvent.change(within(dialog).getByRole('combobox', { name: 'Type' }), { target: { value: 'prop' } })
    expect(ctx.updateAsset).toHaveBeenLastCalledWith('a1', { type: 'prop' })
    await within(dialog).findByRole('option', { name: 'Character build' })
    const template = within(dialog).getByRole('combobox', { name: 'Task template' })
    expect(template.disabled).toBe(true)
    expect(template.title).toBe(reason)
    fireEvent.change(template, { target: { value: 'tp1' } }) // the funnel refuses
    await act(async () => { await new Promise((r) => setTimeout(r, 0)) })
    expect(addTask).not.toHaveBeenCalled()
    // CONTROL: a member's seat writes the project, and the template applies.
    cleanup(); _resetOverlaysForTests()
    page({ appRole: 'user', myProjectRole: 'member', projectIsStaffed: true, addTask })
    dialog = openDetail('Mara')
    await within(dialog).findByRole('option', { name: 'Character build' })
    const live = within(dialog).getByRole('combobox', { name: 'Task template' })
    expect(live.disabled).toBe(false)
    fireEvent.change(live, { target: { value: 'tp1' } })
    await waitFor(() => expect(addTask).toHaveBeenCalledTimes(1))
  })

  it('a company user with no seat on a project with no team: New asset greyed with the no-team sentence, and nothing opens; CONTROL: a company manager there writes', () => {
    const { container } = page({ appRole: 'user', myProjectRole: null, projectIsStaffed: false })
    const reason = projectActionDeniedReason(NO_TEAM, 'project.items.write')
    expect(reason).toBe('This project has no team yet. Until an admin or company manager sets its team, only they can change it.')
    const add = screen.getByRole('button', { name: 'New asset' })
    expect(greyed(add).getAttribute('title')).toBe(reason)
    fireEvent.click(add)
    expect(screen.queryByRole('dialog', { name: 'Create new asset' })).toBeNull()
    expect(screen.getByRole('combobox', { name: 'Status for Mara' }).title).toBe(reason)
    expect(greyed(screen.getByRole('button', { name: 'Delete Mara' })).getAttribute('title')).toBe(projectActionDeniedReason(NO_TEAM, 'project.entity.write'))
    expect(container.querySelector('tbody .rb-asset-cell-text[data-static="true"]')).not.toBeNull()
    cleanup()
    page({ appRole: 'manager', myProjectRole: null, projectIsStaffed: false })
    expect(document.querySelector('[aria-disabled="true"]')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'New asset' }))
    expect(screen.getByRole('dialog', { name: 'Create new asset' })).toBeTruthy()
  })

  it('the Local Server (no roles): nothing is greyed — New asset, the cells, Delete, the window\'s template; CONTROL: the same seat on the cloud is the no-team rule', async () => {
    templates.state.list = [{ id: 'tp1', name: 'Character build', tasks: [{ id: 'k1', name: 'Model', bid_days: 1, depends_on: [] }] }]
    const { container, ctx } = page({ appRole: null, myProjectRole: null, projectIsStaffed: false, adapterMode: 'local_server' })
    expect(document.querySelector('[aria-disabled="true"]')).toBeNull()
    for (const s of container.querySelectorAll('tbody select, tbody input')) expect(s.disabled, s.getAttribute('aria-label')).toBe(false)
    fireEvent.click(screen.getByRole('button', { name: 'Delete Festival DCP' }))
    expect(ctx.deleteAsset).toHaveBeenCalledWith('a3')
    const dialog = openDetail('Mara')
    await within(dialog).findByRole('option', { name: 'Character build' })
    expect(within(dialog).getByRole('combobox', { name: 'Task template' }).disabled).toBe(false)
    expect(dialog.querySelector('[aria-disabled="true"]')).toBeNull()
    cleanup(); _resetOverlaysForTests()
    page({ appRole: null, myProjectRole: null, projectIsStaffed: false, adapterMode: 'supabase' })
    expect(greyed(screen.getByRole('button', { name: 'New asset' })).getAttribute('title')).toBe(projectActionDeniedReason(NO_TEAM, 'project.items.write'))
  })

  it('a reviewer works on their own task in the asset window; another\'s is greyed with the reason, and their own is never handed on', () => {
    team.current = { members: [{ id: 'u-rev', name: 'Sam' }, { id: 'u-kim', name: 'Kim' }] }
    const { ctx } = page({
      reviewer: true,
      authUserId: 'u-rev',
      tasks: [
        { id: 't1', asset_id: 'a1', title: 'Wardrobe pass', status: 'in_progress', assignee_id: 'u-rev' },
        { id: 't2', asset_id: 'a1', title: 'Hair groom', status: 'in_progress', assignee_id: 'u-kim' },
      ],
      teamAssignments: [{ member_id: 'u-rev' }, { member_id: 'u-kim' }],
      updateTask: vi.fn(),
    })
    const dialog = openDetail('Mara')
    // Their own task: its status and reviewer theirs to change.
    const mine = within(dialog).getByRole('combobox', { name: 'Status for Wardrobe pass' })
    expect(mine.disabled).toBe(false)
    expect(within(dialog).getByRole('combobox', { name: 'Reviewer for Wardrobe pass' }).disabled).toBe(false)
    fireEvent.change(mine, { target: { value: 'pending_review' } })
    expect(ctx.updateTask).toHaveBeenLastCalledWith('t1', { status: 'pending_review' })
    // ...but it stays theirs: handing it on is project.entity.write's.
    const handOff = within(dialog).getByRole('combobox', { name: 'Assignee for Wardrobe pass' })
    expect(handOff.disabled).toBe(true)
    expect(handOff.title).toBe(projectActionDeniedReason(REVIEWER, 'project.entity.write'))
    // Someone else's task: every editor greyed with the reason.
    const reason = taskWorkDeniedReason(REVIEWER, { assignee_id: 'u-kim' }, 'u-rev')
    expect(reason).toMatch(/only the tasks assigned to them/)
    for (const name of ['Status for Hair groom', 'Assignee for Hair groom', 'Reviewer for Hair groom']) {
      const s = within(dialog).getByRole('combobox', { name })
      expect(s.disabled, name).toBe(true)
      expect(s.title, name).toBe(reason)
    }
    // The funnel refuses both before the provider's optimistic write.
    const writes = ctx.updateTask.mock.calls.length
    fireEvent.change(within(dialog).getByRole('combobox', { name: 'Status for Hair groom' }), { target: { value: 'final' } })
    fireEvent.change(handOff, { target: { value: 'u-kim' } })
    expect(ctx.updateTask.mock.calls.length).toBe(writes)
  })

  it('CONTROL: a member works on every task in the window and hands it on', () => {
    team.current = { members: [{ id: 'u-lee', name: 'Lee' }, { id: 'u-kim', name: 'Kim' }] }
    const { ctx } = page({
      appRole: 'user', myProjectRole: 'member', projectIsStaffed: true, authUserId: 'u-lee',
      tasks: [{ id: 't2', asset_id: 'a1', title: 'Hair groom', status: 'in_progress', assignee_id: 'u-kim' }],
      teamAssignments: [{ member_id: 'u-lee' }, { member_id: 'u-kim' }],
      updateTask: vi.fn(),
    })
    const dialog = openDetail('Mara')
    for (const name of ['Status for Hair groom', 'Assignee for Hair groom', 'Reviewer for Hair groom']) {
      expect(within(dialog).getByRole('combobox', { name }).disabled, name).toBe(false)
    }
    fireEvent.change(within(dialog).getByRole('combobox', { name: 'Assignee for Hair groom' }), { target: { value: 'u-lee' } })
    expect(ctx.updateTask).toHaveBeenLastCalledWith('t2', { assignee_id: 'u-lee' })
  })

  it('Assigned to: the row\'s and the window\'s pickers offer the team and write assignee_id through updateAsset; nobody is null; someone off the team still reads by name', () => {
    team.current = { members: [{ id: 'u-kim', name: 'Kim' }, { id: 'u-lee', name: 'Lee' }, { id: 'u-dana', name: 'Dana' }] }
    const assets = ASSETS()
    assets[1].assignee_id = 'u-dana' // Cliff Path: assigned to someone who left the team
    const { ctx } = page({ assets, teamAssignments: [{ member_id: 'u-kim' }, { member_id: 'u-lee' }] })
    const row = screen.getByRole('combobox', { name: 'Assigned to for Mara' })
    expect(row.closest('.ui-cell-select')).not.toBeNull()
    expect([...row.options].map((o) => o.textContent)).toEqual(['—', 'Kim', 'Lee'])
    fireEvent.change(row, { target: { value: 'u-kim' } })
    expect(ctx.updateAsset).toHaveBeenLastCalledWith('a1', { assignee_id: 'u-kim' })
    expect(screen.getByRole('combobox', { name: 'Assigned to for Cliff Path' }).selectedOptions[0].textContent).toBe('Dana')
    const dialog = openDetail('Mara')
    const field = within(dialog).getByRole('combobox', { name: 'Assigned to' })
    expect(field.closest('.rb-asset-prop').querySelector('.rb-asset-prop-label').textContent).toBe('Assigned to')
    fireEvent.change(field, { target: { value: 'u-lee' } })
    expect(ctx.updateAsset).toHaveBeenLastCalledWith('a1', { assignee_id: 'u-lee' })
    fireEvent.change(field, { target: { value: '' } })
    expect(ctx.updateAsset).toHaveBeenLastCalledWith('a1', { assignee_id: null })
  })

  it('Assigned to for a seat that may not change the asset: disabled with the reason, and the funnel refuses', () => {
    team.current = { members: [{ id: 'u-kim', name: 'Kim' }] }
    const { ctx } = page({ appRole: 'user', myProjectRole: null, projectIsStaffed: true, teamAssignments: [{ member_id: 'u-kim' }] })
    const reason = projectActionDeniedReason({ appRole: 'user', projectRole: null, isStaffed: true }, 'project.items.write')
    const row = screen.getByRole('combobox', { name: 'Assigned to for Mara' })
    expect(row.disabled).toBe(true)
    expect(row.title).toBe(reason)
    fireEvent.change(row, { target: { value: 'u-kim' } }) // a script ignores `disabled`: the funnel must refuse
    const dialog = openDetail('Mara')
    const field = within(dialog).getByRole('combobox', { name: 'Assigned to' })
    expect(field.disabled).toBe(true)
    expect(field.title).toBe(reason)
    fireEvent.change(field, { target: { value: 'u-kim' } })
    expect(ctx.updateAsset).not.toHaveBeenCalled()
  })

  it('sorted and grouped by Assigned to: by the person\'s name, nobody last; a band per person offered, then anyone off the team, then Unassigned', () => {
    team.current = { members: [{ id: 'u-kim', name: 'Kim' }, { id: 'u-lee', name: 'Lee' }, { id: 'u-dana', name: 'Dana' }] }
    const assets = ASSETS()
    assets[0].assignee_id = 'u-lee'
    assets[1].assignee_id = 'u-dana'
    const { container } = page({ assets, teamAssignments: [{ member_id: 'u-kim' }, { member_id: 'u-lee' }] })
    expect([...screen.getByRole('combobox', { name: 'Sort' }).options].map((o) => o.textContent)).toContain('Assigned to')
    fireEvent.change(screen.getByRole('combobox', { name: 'Sort' }), { target: { value: 'assignee_id' } })
    expect(rowNames(container)).toEqual(['Cliff Path', 'Mara', 'Festival DCP'])
    fireEvent.change(screen.getByRole('combobox', { name: 'Group' }), { target: { value: 'assignee_id' } })
    const bands = [...container.querySelectorAll('tbody tr.rb-asset-group-row')].map((r) => r.querySelector('.rb-asset-group-label').textContent)
    // Hide empty groups is on (Kim has none): Lee, Dana (off the team), Unassigned.
    expect(bands).toEqual(['Lee', 'Dana', 'Unassigned'])
  })

  it('CONTROL: a backend that keeps no Assigned to (a cloud without 0150) draws no column, no Sort or Group choice and no window field', () => {
    const { container } = page({ assigneesAvailable: false })
    expect([...container.querySelectorAll('thead th')].map((th) => th.textContent)).not.toContain('Assigned to')
    expect(screen.queryByRole('combobox', { name: /^Assigned to/ })).toBeNull()
    for (const menu of ['Sort', 'Group']) {
      expect([...screen.getByRole('combobox', { name: menu }).options].map((o) => o.textContent), menu).not.toContain('Assigned to')
    }
    const dialog = openDetail('Mara')
    expect(within(dialog).queryByRole('combobox', { name: 'Assigned to' })).toBeNull()
    expect([...dialog.querySelectorAll('.rb-asset-prop-label')].map((l) => l.textContent)).not.toContain('Assigned to')
  })
})

// V2, the second visual QA pass (2026-09-27), B4c §4.2 item 8: an asset's
// type printed its raw code ("script", "vfx") where the file tables' kinds
// read in sentence case ("Script"). The words change; the codes do not.
describe('V2: an asset type reads in sentence case, its acronyms in capitals', () => {
  it('the label for every type, and the codes kept', async () => {
    const { assetTypeLabel, ASSET_TYPES } = await import('./ProjectAssetsView')
    expect(['script', 'vfx', 'vo', 'ui', 'concept', 'other', undefined].map(assetTypeLabel))
      .toEqual(['Script', 'VFX', 'VO', 'UI', 'Concept', 'Other', 'Other'])
    for (const t of ASSET_TYPES) {
      const l = assetTypeLabel(t)
      expect(l, t).toMatch(/^[A-Z]/)
      expect(l.slice(1), t).toBe(['vfx', 'vo', 'ui'].includes(t) ? t.slice(1).toUpperCase() : t.slice(1).replace(/_/g, ' '))
    }
    expect(ASSET_TYPES).toContain('script')
  })
  it('every place the view prints a type goes through it — the pickers, the groups, the filter, the bulk bar, the card', () => {
    const src = readFileSync(join(dirname(fileURLToPath(import.meta.url)), 'ProjectAssetsView.jsx'), 'utf8').replace(/\r\n/g, '\n')
    expect(src).toMatch(/const TYPE_OPTIONS = ASSET_TYPES\.map\(t => \(\{ value: t, label: TYPE_LABELS\[t\] \}\)\)/)
    expect(src).toMatch(/if \(field === 'type'\) return assetTypeLabel\(key\)/)
    // VW1e: the filter's values are the table's description's.
    const desc = readFileSync(join(dirname(fileURLToPath(import.meta.url)), 'tableViews', 'assetsTableView.js'), 'utf8').replace(/\r\n/g, '\n')
    expect(desc).toMatch(/case 'type': return ASSET_TYPES\.map\(t => \(\{ value: t, label: assetTypeLabel\(t\) \}\)\)/)
    expect(src).toMatch(/<AssetBulkSelect label="Type" options=\{ASSET_TYPES\} labels=\{TYPE_LABELS\}/)
    expect(src).toMatch(/<span>\{assetTypeLabel\(asset\.type\)\}<\/span>/)
    expect(src).toMatch(/<option key=\{t\} value=\{t\}>\{TYPE_LABELS\[t\]\}<\/option>/)
    expect(src).not.toMatch(/fmt\((asset\.)?t(ype)?( \|\| 'other')?\)/)
  })
})
