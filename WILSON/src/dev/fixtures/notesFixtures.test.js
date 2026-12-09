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

  it('a company manager: no money rows of a project they do not manage, and no client\'s rows', async () => {
    const api = notesOf('manager')
    expect(types(await api.listProjectHistory(P.acmeStorefront))).toEqual(['projects', 'project_links'])
    const recent = await api.listRecentActivity(null, 50)
    expect(recent.some((h) => ['clients', 'client_links', 'client_notes'].includes(h.entity_type))).toBe(false)
    expect(recent.some((h) => h.entity_type === 'project_deals')).toBe(false)
  })
})
