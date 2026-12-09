// =============================================================================
// notesApi.test.js — the requests the notes screens make, in the data
// contract's shapes (build 5), over a fake client that records every chained
// call and answers what the test says. Refusals come back as sentences; a
// database without the notes pages reads as "not on this server yet"; an id
// that is not a uuid is refused before any request is made.
// =============================================================================

import { describe, it, expect, vi } from 'vitest'

vi.mock('../../cloud/auth/supabaseClient', () => ({ supabase: {} }))

const { createNotesApi } = await import('./notesApi')
const { NotesError, NOTES_ABSENT } = await import('./notesErrors')

const P = '11111111-1111-4111-8111-111111111111'
const C = '22222222-2222-4222-8222-222222222222'
const W = '33333333-3333-4333-8333-333333333333'
const U = '44444444-4444-4444-8444-444444444444'

// A query is the chain of calls made on it; awaiting it asks `answer(query)`.
function fakeClient(answer) {
  const queries = []
  const start = (origin) => {
    const q = { ...origin, ops: [] }
    queries.push(q)
    const chain = new Proxy({}, {
      get(_, prop) {
        if (prop === 'then') return (ok, ko) => Promise.resolve(answer(q)).then(ok, ko)
        return (...args) => { q.ops.push([prop, ...args]); return chain }
      },
    })
    return chain
  }
  return {
    queries,
    client: { from: (table) => start({ table }), rpc: (fn, args) => start({ rpc: fn, args }) },
  }
}
const apiWith = (answer) => {
  const f = fakeClient(answer)
  return { api: createNotesApi(() => f.client), queries: f.queries }
}

describe('reading and saving a shared page', () => {
  it('a project\'s Notes: its table, its project, its kind, one row or none', async () => {
    const { api, queries } = apiWith(() => ({ data: { id: 'n1', kind: 'shared', body: 'hello', revision: 3, updated_at: 't', updated_by: U }, error: null }))
    expect(await api.readPage({ page: 'project', id: P, kind: 'shared' })).toEqual({ id: 'n1', body: 'hello', revision: 3, updatedAt: 't', updatedBy: U, updatedVia: null })
    expect(queries[0].table).toBe('project_notes')
    expect(queries[0].ops).toEqual([
      ['select', 'id, kind, body, revision, updated_at, updated_by'],
      ['eq', 'project_id', P], ['eq', 'kind', 'shared'], ['maybeSingle'],
    ])
  })
  it('a page nobody wrote yet is empty text at revision 0', async () => {
    const { api } = apiWith(() => ({ data: null, error: null }))
    expect(await api.readPage({ page: 'client', id: C, kind: 'memory' })).toMatchObject({ body: '', revision: 0 })
  })
  it('the company page: keyed by the company, with no kind', async () => {
    const { api, queries } = apiWith(() => ({ data: null, error: null }))
    await api.readPage({ page: 'company', id: W })
    expect(queries[0].table).toBe('company_notes')
    expect(queries[0].ops).toEqual([['select', 'body, revision, updated_at, updated_by'], ['eq', 'workspace_id', W], ['maybeSingle']])
  })
  it('a save is note_save with the revision it started from; the company page is always kind shared', async () => {
    const { api, queries } = apiWith(() => ({ data: { saved: false, body: 'newer', revision: 5, updated_at: 't', updated_by: U }, error: null }))
    const res = await api.savePage({ page: 'project', id: P, kind: 'shared', baseRevision: 4, body: 'mine' })
    expect(res).toMatchObject({ saved: false, body: 'newer', revision: 5 })
    expect(queries[0]).toMatchObject({ rpc: 'note_save', args: { p_page: 'project', p_id: P, p_kind: 'shared', p_base_revision: 4, p_body: 'mine' } })
    expect(queries[0].ops).toEqual([['single']])
    await api.savePage({ page: 'company', id: W, kind: 'memory', baseRevision: 0, body: 'x' })
    expect(queries[1].args.p_kind).toBe('shared')
  })
})

describe('refusals, in words', () => {
  it('not allowed; full; not on this server yet', async () => {
    const refuse = (code) => apiWith(() => ({ data: null, error: { code, message: 'raw' } })).api
    await expect(refuse('42501').savePage({ page: 'project', id: P, kind: 'shared', baseRevision: 0, body: 'x' })).rejects.toThrow('You may not change this page.')
    await expect(refuse('42501').readPage({ page: 'project', id: P, kind: 'shared' })).rejects.toThrow('You may not read this page.')
    await expect(refuse('22001').savePage({ page: 'project', id: P, kind: 'shared', baseRevision: 0, body: 'x' })).rejects.toThrow('This page is full: a page holds up to 100,000 characters.')
    for (const code of ['PGRST202', '42883', '42P01', 'PGRST205']) {
      const err = await refuse(code).readPage({ page: 'project', id: P, kind: 'shared' }).catch((e) => e)
      expect(err).toBeInstanceOf(NotesError)
      expect(err.message).toBe(NOTES_ABSENT)
      expect(err.absent).toBe(true)
    }
  })
  it('an id that is not a uuid is refused before any request is made', async () => {
    const { api, queries } = apiWith(() => ({ data: null, error: null }))
    await expect(api.readPage({ page: 'project', id: "x' or 1=1", kind: 'shared' })).rejects.toThrow('That project has no valid id.')
    await expect(api.listClientHistory('nope')).rejects.toThrow('That client has no valid id.')
    expect(queries).toEqual([])
  })
})

describe('My notes and the door', () => {
  it('my page: the owner-only table, my project, me', async () => {
    const { api, queries } = apiWith(() => ({ data: null, error: null }))
    expect(await api.readMyPage(P, U)).toMatchObject({ body: '', revision: 0 })
    expect(queries[0].table).toBe('project_personal_notes')
    expect(queries[0].ops).toEqual([['select', 'body, revision, updated_at, updated_via'], ['eq', 'project_id', P], ['eq', 'user_id', U], ['maybeSingle']])
  })
  it('saving it has no "whose": personal_note_save with the project, the revision and the text', async () => {
    const { api, queries } = apiWith(() => ({ data: { saved: true, body: 'x', revision: 1, updated_at: 't' }, error: null }))
    await api.saveMyPage({ projectId: P, baseRevision: 0, body: 'x' })
    expect(queries[0]).toMatchObject({ rpc: 'personal_note_save', args: { p_project: P, p_base_revision: 0, p_body: 'x' } })
    expect(Object.keys(queries[0].args)).toEqual(['p_project', 'p_base_revision', 'p_body'])
  })
  it('the door: personal_note_read_as_admin; a person with no page is null', async () => {
    const { api, queries } = apiWith(() => ({ data: [], error: null }))
    expect(await api.readPageAsAdmin(P, U)).toBeNull()
    expect(queries[0]).toMatchObject({ rpc: 'personal_note_read_as_admin', args: { p_project: P, p_user: U } })
  })
  it('the door\'s page as bytes (bytea, from 0148) or as text (before it): the same words, accents and an empty page included', async () => {
    const words = 'Ask Zoë about the second camera.\nCafé at 9.'
    const hex = '\\x' + [...new TextEncoder().encode(words)].map((b) => b.toString(16).padStart(2, '0')).join('')
    const asBytes = apiWith(() => ({ data: [{ body: hex, revision: 3, updated_at: 't' }], error: null })).api
    expect(await asBytes.readPageAsAdmin(P, U)).toMatchObject({ body: words, revision: 3 })
    const asText = apiWith(() => ({ data: [{ body: words, revision: 3, updated_at: 't' }], error: null })).api
    expect((await asText.readPageAsAdmin(P, U)).body).toBe(words)
    const empty = apiWith(() => ({ data: [{ body: '\\x', revision: 1, updated_at: 't' }], error: null })).api
    expect((await empty.readPageAsAdmin(P, U)).body).toBe('')
  })
  it('who keeps a page: personal_note_list_for_admin, ids only', async () => {
    const { api } = apiWith(() => ({ data: [{ user_id: U, revision: 2, updated_at: 't' }], error: null }))
    expect(await api.listPagesForAdmin(P)).toEqual([{ userId: U, revision: 2, updatedAt: 't' }])
  })
})

describe('history reads', () => {
  it('a project: its own row and its commercial side, by the history\'s project, newest first, 100 at most', async () => {
    const { api, queries } = apiWith(() => ({ data: [], error: null }))
    await api.listProjectHistory(P)
    expect(queries[0].table).toBe('edit_history')
    expect(queries[0].ops).toEqual([
      ['select', '*'], ['eq', 'project_id', P],
      ['in', 'entity_type', ['projects', 'project_deals', 'project_payments', 'project_links', 'project_notes', 'slack_channel_links']],
      ['order', 'created_at', { ascending: false }], ['limit', 100],
    ])
  })
  it('a client: its row, rows made or removed under it, and its live links and pages by id (only uuids)', async () => {
    const { api, queries } = apiWith(() => ({ data: [], error: null }))
    await api.listClientHistory(C, ['n1', U])
    const or = queries[0].ops.find((o) => o[0] === 'or')[1]
    expect(or).toBe([
      `and(entity_type.eq.clients,entity_id.eq.${C})`,
      `and(entity_type.in.(client_links,client_notes,slack_channel_links),diff->new->>client_id.eq.${C})`,
      `and(entity_type.in.(client_links,client_notes,slack_channel_links),diff->old->>client_id.eq.${C})`,
      `and(entity_type.in.(client_links,client_notes,slack_channel_links),entity_id.in.(${U}))`,
    ].join(','))
  })
  it('the Pipeline\'s latest: the company\'s clients and projects, newest first', async () => {
    const { api, queries } = apiWith(() => ({ data: [], error: null }))
    await api.listRecentActivity(W, 6)
    expect(queries[0].ops).toContainEqual(['eq', 'workspace_id', W])
    expect(queries[0].ops).toContainEqual(['limit', 6])
  })
})

describe('the gates a screen asks first', () => {
  it('the deal, the company page, a client\'s page: their functions and arguments', async () => {
    const { api, queries } = apiWith(() => ({ data: true, error: null }))
    expect(await api.canChangeDeal(P)).toBe(true)
    expect(await api.canKeepCompanyNotes(W)).toBe(true)
    expect(await api.canReadClientNotes(C, 'memory')).toBe(true)
    expect(queries.map((q) => [q.rpc, q.args])).toEqual([
      ['can_access_project_deal', { p_project: P }],
      ['is_live_workspace_admin_or_manager', { ws: W }],
      ['can_access_client_notes', { p_client: C, p_kind: 'memory' }],
    ])
  })
  it('anything but a true is a no', async () => {
    const { api } = apiWith(() => ({ data: null, error: null }))
    expect(await api.canChangeDeal(P)).toBe(false)
  })
})

describe('reading a page normalises its line endings, and a save without text keeps none', () => {
  it('\\r\\n and \\r read as \\n', async () => {
    const { api } = apiWith(() => ({ data: { id: 'n1', kind: 'shared', body: 'a\r\nb\rc', revision: 2 }, error: null }))
    expect((await api.readPage({ page: 'project', id: P, kind: 'shared' })).body).toBe('a\nb\nc')
  })
  it('a save\'s answer with no text says so (null), never an empty page', async () => {
    const { api } = apiWith(() => ({ data: { saved: true, revision: 3 }, error: null }))
    expect((await api.savePage({ page: 'project', id: P, kind: 'shared', baseRevision: 2, body: 'x' })).body).toBeNull()
  })
})

describe('the kinds of notes pages, for Recent activity', () => {
  it('asks both notes tables for the ids given (uuids only), and maps each to its kind', async () => {
    const { api, queries } = apiWith((q) => ({ data: q.table === 'project_notes' ? [{ id: U, kind: 'memory' }] : [], error: null }))
    const kinds = await api.listNoteKinds([U, U, 'nope'])
    expect(kinds.get(U)).toBe('memory')
    expect(queries.map((q) => [q.table, q.ops])).toEqual([
      ['project_notes', [['select', 'id, kind'], ['in', 'id', [U]]]],
      ['client_notes', [['select', 'id, kind'], ['in', 'id', [U]]]],
    ])
  })
})

describe('checkProjectUnchanged', () => {
  it('reads the fields once, and lets the revert go on while each holds the change (an object in any key order)', async () => {
    const { api, queries } = apiWith(() => ({ data: { title: 'Zenith launch', shape: { b: 2, a: 1 } }, error: null }))
    await expect(api.checkProjectUnchanged({ id: P, expect: { title: 'Zenith launch', shape: { a: 1, b: 2 } } })).resolves.toBeUndefined()
    expect(queries).toHaveLength(1)
    expect(queries[0].table).toBe('projects')
  })
  it('a field changed since, or the row gone: refused in words, before anything is written', async () => {
    const changed = apiWith(() => ({ data: { title: 'Zenith Q1' }, error: null }))
    await expect(changed.api.checkProjectUnchanged({ id: P, expect: { title: 'Zenith launch' } })).rejects.toThrow('it was changed again since')
    const gone = apiWith(() => ({ data: null, error: null }))
    await expect(gone.api.checkProjectUnchanged({ id: P, expect: { title: 'Zenith launch' } })).rejects.toThrow('it was changed again since')
  })
  it('a column name that is not one is never sent', async () => {
    const { api, queries } = apiWith(() => ({ data: {}, error: null }))
    await expect(api.checkProjectUnchanged({ id: P, expect: { 'title,owner:users(*)': 'x' } })).rejects.toThrow('it was changed again since')
    expect(queries).toHaveLength(0)
  })
})

describe('runRevert', () => {
  it('a field: an update of that row, only while it still holds the change; nothing came back is said in words', async () => {
    const { api, queries } = apiWith(() => ({ data: [], error: null }))
    await expect(api.runRevert({ kind: 'patch', table: 'project_payments', id: 'r1', patch: { amount: 1000, paid_on: '2026-12-01' }, expect: { amount: 1200, paid_on: null } }))
      .rejects.toThrow('That change could not be taken back: it was changed again since, the row is gone, or you may not change it.')
    expect(queries[0].ops).toEqual([
      ['update', { amount: 1000, paid_on: '2026-12-01' }], ['eq', 'id', 'r1'],
      ['eq', 'amount', 1200], ['is', 'paid_on', null], ['select', 'id'],
    ])
  })
  it('a project\'s client or stage: the guard\'s own sentence is kept; the row-security wording is not', async () => {
    const guard = apiWith(() => ({ data: null, error: { code: '42501', message: 'Only an admin of the company or this project\'s manager may change its client or stage.' } })).api
    await expect(guard.runRevert({ kind: 'project-sales', id: P, patch: { sales_stage: 'bidding' }, expect: { sales_stage: 'active' } }))
      .rejects.toThrow('Only an admin of the company or this project\'s manager may change its client or stage.')
    const rls = apiWith(() => ({ data: null, error: { code: '42501', message: 'new row violates row-level security policy for table "project_links"' } })).api
    await expect(rls.runRevert({ kind: 'recreate', table: 'project_links', row: { id: 'r1' } })).rejects.toThrow('You may not change this.')
  })
  it('a channel link back on a channel that now belongs to something else; a missing function; a payment, not "this page"', async () => {
    const dup = (table) => apiWith(() => ({ data: null, error: { code: '23505', message: 'dup' } })).api.runRevert({ kind: 'recreate', table, row: { id: 'r1' } })
    await expect(dup('slack_channel_links')).rejects.toThrow('That Slack channel now belongs to something else.')
    await expect(dup('project_payments')).rejects.toThrow('It is already back.')
    const absent = apiWith(() => ({ data: null, error: { code: 'PGRST202', message: 'no function' } })).api
    await expect(absent.runRevert({ kind: 'client', fn: 'client_trash', id: C })).rejects.toThrow('This change cannot be taken back on this server yet.')
  })
  it('a unique rule refusing: a client\'s name taken, or a payment\'s details, each in its own words', async () => {
    const dup = (plan) => apiWith(() => ({ data: null, error: { code: '23505', message: 'dup' } })).api.runRevert(plan)
    await expect(dup({ kind: 'patch', table: 'clients', id: C, patch: { name: 'Acme' }, expect: { name: 'Acme Films' } })).rejects.toThrow('Another client already has that name.')
    await expect(dup({ kind: 'client', fn: 'client_restore', id: C })).rejects.toThrow('Another client already has that name.')
    await expect(dup({ kind: 'patch', table: 'project_payments', id: 'r1', patch: { amount: 1 }, expect: { amount: 2 } })).rejects.toThrow('It cannot be put back: something else now has the same details.')
  })
  it('a plan\'s own refusal is said when no row holds the change', async () => {
    const { api } = apiWith(() => ({ data: [], error: null }))
    await expect(api.runRevert({ kind: 'project-sales', id: P, patch: { client_name: 'Acme' }, expect: { client_name: 'Acme Films', client_id: null }, refusal: 'Its own words.' }))
      .rejects.toThrow('Its own words.')
  })
  it('a notes save refused with no page in its answer: the page is read again, never merged into nothing', async () => {
    let reads = 0
    const bodies = []
    const { api } = apiWith((q) => {
      if (q.table === 'project_notes') {
        reads++
        return { data: { project_id: P, kind: 'shared', body: reads === 1 ? 'a\nX\nb' : 'top\n\na\nX\nb', revision: reads === 1 ? 1 : 2 }, error: null }
      }
      if (q.rpc === 'note_save') {
        bodies.push([q.args.p_body, q.args.p_base_revision])
        return bodies.length === 1 ? { data: { saved: false, revision: 2 }, error: null } : { data: { saved: true, body: q.args.p_body, revision: 3 }, error: null }
      }
      return { data: null, error: null }
    })
    await expect(api.runRevert({ kind: 'notes', table: 'project_notes', id: 'n1', before: 'a\nb', after: 'a\nX\nb' })).resolves.toEqual({ changed: true })
    expect(bodies).toEqual([['a\nb', 1], ['top\n\na\nb', 2]])
  })
  it('a removed row made again keeps its id; one already back says so', async () => {
    const { api, queries } = apiWith(() => ({ data: null, error: { code: '23505', message: 'duplicate' } }))
    await expect(api.runRevert({ kind: 'recreate', table: 'project_links', row: { id: 'r1', url: 'https://example.com' } })).rejects.toThrow('It is already back.')
    expect(queries[0].ops[0]).toEqual(['insert', { id: 'r1', url: 'https://example.com' }])
  })
  it('a notes change: read the page now, take the change out by merge, save on that revision; again if someone saved first', async () => {
    let saves = 0
    const { api, queries } = apiWith((q) => {
      if (q.table === 'project_notes') return { data: { project_id: P, kind: 'shared', body: 'a\nadded\nlater', revision: 7 }, error: null }
      if (q.rpc === 'note_save') {
        saves++
        return saves === 1
          ? { data: { saved: false, body: 'a\nadded\nlater\nlatest', revision: 8, updated_at: 't', updated_by: U }, error: null }
          : { data: { saved: true, body: q.args.p_body, revision: 9, updated_at: 't', updated_by: U }, error: null }
      }
      return { data: null, error: null }
    })
    const res = await api.runRevert({ kind: 'notes', table: 'project_notes', id: 'n1', before: 'a', after: 'a\nadded' })
    expect(res).toEqual({ changed: true })
    const saveCalls = queries.filter((q) => q.rpc === 'note_save')
    expect(saveCalls.map((q) => [q.args.p_base_revision, q.args.p_body])).toEqual([[7, 'a\nlater'], [8, 'a\nlater\nlatest']])
    expect(saveCalls[0].args).toMatchObject({ p_page: 'project', p_id: P, p_kind: 'shared' })
  })
  it('a notes change whose lines were written over since: refused, never doubled', async () => {
    const { api, queries } = apiWith((q) => (q.table === 'project_notes'
      ? { data: { project_id: P, kind: 'shared', body: 'Bid: 300', revision: 5 }, error: null }
      : { data: null, error: null }))
    await expect(api.runRevert({ kind: 'notes', table: 'project_notes', id: 'n1', before: 'Bid: 100', after: 'Bid: 200' }))
      .rejects.toThrow('That change cannot be taken out: the page was written over there since. Change it in Notes.')
    expect(queries.filter((q) => q.rpc)).toEqual([])
  })
  it('the AI memory is not changed by a person here, whatever the plan says', async () => {
    const { api, queries } = apiWith((q) => (q.table === 'project_notes'
      ? { data: { project_id: P, kind: 'memory', body: 'a\nadded', revision: 2 }, error: null }
      : { data: null, error: null }))
    await expect(api.runRevert({ kind: 'notes', table: 'project_notes', id: 'm1', before: 'a', after: 'a\nadded' }))
      .rejects.toThrow('The AI memory is read here, not changed.')
    expect(queries.filter((q) => q.rpc)).toEqual([])
  })
  it('a notes change already gone from the page: nothing saved', async () => {
    const { api, queries } = apiWith((q) => (q.table === 'project_notes'
      ? { data: { project_id: P, kind: 'shared', body: 'a', revision: 3 }, error: null }
      : { data: null, error: null }))
    expect(await api.runRevert({ kind: 'notes', table: 'project_notes', id: 'n1', before: 'a', after: 'a\nadded' })).toEqual({ changed: false })
    expect(queries.filter((q) => q.rpc)).toEqual([])
  })
})
