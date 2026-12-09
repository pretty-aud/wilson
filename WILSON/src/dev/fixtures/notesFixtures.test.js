/** @vitest-environment jsdom */
// =============================================================================
// The notes pages on the dev fixtures (the assistant's track, build 5): who
// may read which notes is the Pipeline's own rule, project by project and
// client by client, for each fixture person; the seeded pages and history
// rows reach the Pipeline's clients and projects, with every way a change is
// made.
// =============================================================================
import { describe, it, expect, vi } from 'vitest'

vi.mock('../../cloud/auth/supabaseClient', () => ({
  supabase: {
    auth: {
      getSession: async () => ({ data: { session: null } }),
      onAuthStateChange: () => ({ data: { subscription: { unsubscribe() {} } } }),
    },
  },
  hydrateSupabase: async () => null,
}))

const { buildDevFixtures } = await import('./install')
const { PIPELINE_IDS } = await import('./pipelineFixtures')
const { createNotesFixtures } = await import('./notesFixtures')
const { createMemoryNotesApi } = await import('../../pipeline/notes/memoryNotesApi')
const P = PIPELINE_IDS.projects
const C = PIPELINE_IDS.clients
const notesOf = (variant = null) => buildDevFixtures({ variant }).notes.api
const types = (rows) => rows.map((h) => h.entity_type)

describe('who reads which notes on the fixtures: the Pipeline\'s rule, page by page', () => {
  it('the admin: every project\'s notes and deal, every client\'s Notes and AI memory', async () => {
    const api = notesOf()
    for (const id of [P.acmeStorefront, P.billboardTeaser, P.studioReel]) {
      expect(await api.canReadProjectNotes(id)).toBe(true)
      expect(await api.canChangeDeal(id)).toBe(true)
    }
    expect(await api.canReadClientNotes(C.zenith, 'shared')).toBe(true)
    expect(await api.canReadClientNotes(C.zenith, 'memory')).toBe(true)
  })

  it('a company manager: the notes of the project they manage, not of another; a client\'s Notes only through a project they manage; never a client\'s AI memory', async () => {
    const api = notesOf('manager')
    expect(await api.canReadProjectNotes(P.acmeLaunch)).toBe(true)
    expect(await api.canReadProjectNotes(P.acmeStorefront)).toBe(false)
    expect(await api.canChangeDeal(P.acmeStorefront)).toBe(false)
    expect(await api.canReadClientNotes(C.acme, 'shared')).toBe(true)
    expect(await api.canReadClientNotes(C.billboard, 'shared')).toBe(false)
    expect(await api.canReadClientNotes(C.acme, 'memory')).toBe(false)
  })

  it('a company manager is not told the kind of a page they may not read; the admin is', async () => {
    const api = notesOf('manager')
    const page = await api.readPage({ page: 'project', id: P.zenithDocumentary, kind: 'memory' })
    expect((await api.listNoteKinds([page.id])).size).toBe(0)
    const admin = notesOf()
    const same = await admin.readPage({ page: 'project', id: P.zenithDocumentary, kind: 'memory' })
    expect((await admin.listNoteKinds([same.id])).get(same.id)).toBe('memory')
  })

  it('a basic user and a reviewer: no project\'s notes and no client\'s', async () => {
    for (const variant of ['member', 'reviewer']) {
      const api = notesOf(variant)
      expect(await api.canReadProjectNotes(P.acmeLaunch)).toBe(false)
      expect(await api.canReadClientNotes(C.acme, 'shared')).toBe(false)
    }
  })
})

describe('what the fixtures show of the Pipeline\'s clients and projects', () => {
  it('a client\'s and a delivered project\'s pages have words; every other page is empty; "Whose notes" on the Acme spring launch', async () => {
    const api = notesOf()
    expect((await api.readPage({ page: 'client', id: C.acme, kind: 'shared' })).body).toMatch(/Tuesdays/)
    expect((await api.readPage({ page: 'project', id: P.zenithDocumentary, kind: 'memory' })).body).toMatch(/delivered/)
    expect(await api.readPage({ page: 'project', id: P.billboardTeaser, kind: 'shared' })).toMatchObject({ body: '', revision: 0 })
    expect(await api.listPagesForAdmin(P.acmeLaunch)).toHaveLength(1)
  })

  it('history of every kind, with every way of making a change, newest first', async () => {
    const api = notesOf()
    const storefront = await api.listProjectHistory(P.acmeStorefront)
    expect(types(storefront)).toEqual(['projects', 'project_deals', 'project_links'])
    expect(storefront.map((h) => h.via)).toEqual(['assistant_slack', 'assistant', 'app'])
    expect(types(await api.listClientHistory(C.acme, []))).toEqual(['clients', 'client_links', 'client_notes'])
    const all = await api.listRecentActivity(null, 50)
    expect(new Set(all.map((h) => h.via))).toEqual(new Set(['app', 'assistant', 'assistant_slack', 'scheduled', 'system']))
    expect(all.map((h) => h.created_at)).toEqual([...all.map((h) => h.created_at)].sort().reverse())
  })

  it('every change is made by someone the rules let make it, kind by kind', async () => {
    const fx = buildDevFixtures()
    const rows = await fx.notes.api.listRecentActivity(null, 50)
    const manages = (uid, pid) => fx.store.projectMembers.some((s) => s.project_id === pid && s.user_id === uid && s.project_role === 'manager')
    const roleOf = (uid) => fx.store.members.find((x) => x.user_id === uid)?.app_role
    const clientOf = (cid) => fx.pipeline.world.clients.find((c) => c.id === cid)
    const projectsOf = (cid) => fx.store.projects.filter((p) => p.client_id === cid).map((p) => p.id)
    for (const h of rows) {
      const uid = h.actor_user_id
      // A change marked as a person's has one; only the scheduler and the database act alone.
      if (!uid) { expect([h.id, ['scheduled', 'system'].includes(h.via)]).toEqual([h.id, true]); continue }
      const admin = roleOf(uid) === 'admin'
      let may
      if (['project_deals', 'project_payments', 'project_notes'].includes(h.entity_type)) may = admin || manages(uid, h.project_id)
      else if (h.client_id) may = admin || clientOf(h.client_id)?.created_by === uid || projectsOf(h.client_id).some((pid) => manages(uid, pid))
      else may = admin || roleOf(uid) === 'manager' || manages(uid, h.project_id)
      expect([h.id, may]).toEqual([h.id, true])
    }
  })

  it('dated from now, and true to the project: a page\'s save is its history row\'s, the AI memory\'s day is today\'s, the end date is the project\'s', async () => {
    const fx = buildDevFixtures()
    const rows = await fx.notes.api.listRecentActivity(null, 50)
    const salt = rows.find((h) => h.id === 'fx-h1')
    const notes = await fx.notes.api.readPage({ page: 'project', id: salt.project_id, kind: 'shared' })
    expect(notes.updatedAt).toBe(salt.created_at)
    const saltMemory = await fx.notes.api.readPage({ page: 'project', id: salt.project_id, kind: 'memory' })
    expect(saltMemory.body.startsWith(new Date().toISOString().slice(0, 10))).toBe(true)
    const end = rows.find((h) => h.id === 'fx-h2')
    expect(end.diff.end_date.new).toBe(fx.store.projects.find((p) => p.id === end.project_id).end_date)
  })

  it('a change marked as a person\'s that no one could have made is left out', async () => {
    const nobody = createNotesFixtures({
      userId: 'u-me', appRole: 'admin', projectId: 'p-salt', workspaceId: 'w-1',
      pipeline: { mayAccessProjectMoney: () => true, projects: () => [], world: { deals: [{ id: 'd-1', project_id: P.acmeStorefront, bid_budget: 120000, award_chance: 60 }] } },
    }).api
    expect(await nobody.listProjectHistory(P.acmeStorefront)).toEqual([])
  })

  it('a revert pressed on the fixtures is refused in words: nothing is taken back', async () => {
    await expect(notesOf().runRevert({ kind: 'patch', table: 'project_payments', id: 'x', patch: {}, expect: {} })).rejects.toThrow('nothing was changed')
  })

  it('a company manager: no money rows of a project they do not manage, and no client\'s rows', async () => {
    const api = notesOf('manager')
    expect(types(await api.listProjectHistory(P.acmeStorefront))).toEqual(['projects', 'project_links'])
    const recent = await api.listRecentActivity(null, 50)
    expect(recent.some((h) => ['clients', 'client_links', 'client_notes'].includes(h.entity_type))).toBe(false)
    expect(recent.some((h) => h.entity_type === 'project_deals')).toBe(false)
  })
})

describe('the rules at their edges (a stand-in of the Pipeline with little in it)', () => {
  const lone = (over = {}) => createNotesFixtures({
    userId: 'u-me', appRole: 'admin', projectId: 'p-salt', workspaceId: 'w-1',
    members: [{ user_id: 'u-me', app_role: 'admin' }, { user_id: 'u-theo', app_role: 'manager', display_name: 'Theo' }],
    seats: [{ project_id: P.acmeStorefront, user_id: 'u-theo', project_role: 'manager' }],
    pipeline: {
      mayAccessProjectMoney: () => false,
      projects: () => [],
      world: { clients: [{ id: 'c-lone' }, { id: 'c-gone', deleted_at: '2026-12-01T00:00:00Z' }], deals: [{ id: 'd-1', project_id: P.acmeStorefront, bid_budget: 120000, award_chance: 60 }] },
    },
    ...over,
  }).api

  it('an admin reads a live client\'s Notes and AI memory with no project of it, and nothing of a client in the Trash', async () => {
    const api = lone()
    expect(await api.canReadClientNotes('c-lone', 'shared')).toBe(true)
    expect(await api.canReadClientNotes('c-lone', 'memory')).toBe(true)
    expect(await api.canReadClientNotes('c-gone', 'shared')).toBe(false)
  })

  it('an admin reads every live project\'s notes, another person\'s own space too, but changes no one else\'s own space', async () => {
    const api = lone({ projects: [{ id: 'p-team' }, { id: 'p-theirs', personal_owner_id: 'u-other' }, { id: 'p-gone', deleted_at: '2026-12-01T00:00:00Z' }] })
    expect(await api.canReadProjectNotes('p-team')).toBe(true)
    expect(await api.canReadProjectNotes('p-theirs')).toBe(true)
    expect(await api.canReadProjectNotes('p-gone')).toBe(false)
    await expect(api.savePage({ page: 'project', id: 'p-theirs', kind: 'shared', baseRevision: 0, body: 'x' })).rejects.toThrow('Only the owner of a personal space can change it.')
    await expect(api.savePage({ page: 'project', id: 'p-team', kind: 'shared', baseRevision: 0, body: 'x' })).resolves.toMatchObject({ saved: true })
  })

  it('a basic user reads the notes of their own space, and nothing of a trashed client\'s AI memory reaches an admin', async () => {
    const mine = lone({ appRole: 'user', projects: [{ id: 'p-mine', personal_owner_id: 'u-me' }] })
    expect(await mine.canReadProjectNotes('p-mine')).toBe(true)
    expect(await lone().canReadClientNotes('c-gone', 'memory')).toBe(false)
  })

  it('a revert of R.A.B.B.I.T.\'s kind is refused at its first read: nothing is written back anywhere', async () => {
    await expect(lone().checkProjectUnchanged({ id: 'p-team', expect: { title: 'x' } })).rejects.toThrow('nothing was changed')
  })

  it('an admin reads every money row, with no project asked; the seed leaves out what the dataset does not have', async () => {
    const api = lone()
    expect((await api.listProjectHistory(P.acmeStorefront)).map((h) => h.entity_type)).toEqual(['projects', 'project_deals'])
  })

  it('the company page\'s rows are an admin\'s; a project\'s row carrying the old Budget amount is money', async () => {
    const history = [
      { id: 'a', entity_type: 'company_notes', created_at: '2026-12-09T08:00:00Z' },
      { id: 'b', entity_type: 'projects', project_id: 'p1', diff: { budget_total: { old: 1, new: 2 } }, created_at: '2026-12-09T07:00:00Z' },
      { id: 'd', entity_type: 'projects', project_id: 'p1', action: 'create', diff: { new: { title: 'X', budget_total: 186000 } }, created_at: '2026-12-09T06:30:00Z' },
      { id: 'c', entity_type: 'projects', project_id: 'p1', diff: { title: { old: 'A', new: 'B' } }, created_at: '2026-12-09T06:00:00Z' },
    ]
    const manager = createMemoryNotesApi({ role: 'manager', may: { projectNotes: () => false }, history, recent: history }).api
    expect((await manager.listRecentActivity(null, 10)).map((h) => h.id)).toEqual(['c'])
    const admin = createMemoryNotesApi({ role: 'admin', may: { projectNotes: () => false }, history, recent: history }).api
    expect((await admin.listRecentActivity(null, 10)).map((h) => h.id)).toEqual(['a', 'b', 'd', 'c'])
  })
})
