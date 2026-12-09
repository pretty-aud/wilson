// =============================================================================
// taskLinksCloud.test.js — build 6 (OUTSTANDING M2-L2): what the cloud adapter
// sends when a task's web link is written.
//
// task_links (0000) has id, task_id, label, url and created_at (and 0000's
// audit columns), and NO project_id. RabbitProvider.addTaskLink builds
// `{ id, project_id, ...link }` because the Local Server's route is per
// project, and a row the cloud loaded carries the `task` embed of its read
// (`task:tasks!inner(project_id)`) and created_at. upsertTaskLink stripped
// only created_at, so every insert named project_id and PostgREST refused the
// whole write (PGRST204; measured on wilson-dev: 42703). No screen called it
// until the task window's "Web links" list, which is why it never showed.
//
// Pinned here, against a recording client: the insert carries EXACTLY id,
// task_id, label and url — for the provider's new row and for a loaded row
// an undo puts back — and a key the row does not hold is not invented. The
// CONTROL: the Local Server's adapter still sends project_id, in its URL and
// its body (its route reads both).
// =============================================================================

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'

vi.mock('../../../cloud/auth/supabaseClient.js', () => ({
  get supabase() { return globalThis.__testSupabase ?? null },
}))

const { supabaseAdapter, resetSupabaseAdapter } = await import('./supabaseAdapter')
const { localServerAdapter } = await import('./localServerAdapter')

/** A client that records every task_links write and answers it with the row. */
function recorder() {
  const writes = []
  const builder = (table) => {
    const record = { table, op: null, row: null, filters: [] }
    const b = {
      upsert: (row) => { record.op = 'upsert'; record.row = row; return b },
      insert: (row) => { record.op = 'insert'; record.row = row; return b },
      delete: () => { record.op = 'delete'; return b },
      eq: (col, val) => { record.filters.push([col, val]); return b },
      select: () => b,
      single: () => b,
      then: (resolve, reject) => {
        writes.push(record)
        return Promise.resolve({ data: { ...(record.row || {}), created_at: '2026-12-09T10:00:00Z' }, error: null }).then(resolve, reject)
      },
    }
    return b
  }
  return {
    writes,
    auth: { getSession: async () => ({ data: { session: { user: { id: 'u1' } } } }) },
    from: (table) => {
      if (table !== 'task_links') throw new Error(`unexpected table ${table}`)
      return builder(table)
    },
    rpc: async () => ({ data: null, error: null }),
  }
}

let client
beforeEach(() => {
  resetSupabaseAdapter()
  client = recorder()
  globalThis.__testSupabase = client
})
afterEach(() => {
  resetSupabaseAdapter()
  delete globalThis.__testSupabase
  vi.unstubAllGlobals()
})

describe('upsertTaskLink on the cloud sends the table\'s own four keys, and nothing else', () => {
  it('the provider\'s new row: project_id stays home, exactly id, task_id, label and url are sent', async () => {
    // What RabbitProvider.addTaskLink builds from the window's form.
    const row = { id: 'l1', project_id: 'p1', task_id: 't1', label: 'Reference board', url: 'https://example.com/board' }
    const saved = await supabaseAdapter().upsertTaskLink(row)
    expect(client.writes).toHaveLength(1)
    expect(client.writes[0].op).toBe('upsert')
    expect(Object.keys(client.writes[0].row).sort()).toEqual(['id', 'label', 'task_id', 'url'])
    expect(client.writes[0].row).toEqual({ id: 'l1', task_id: 't1', label: 'Reference board', url: 'https://example.com/board' })
    // The answer is still the stored row.
    expect(saved).toMatchObject({ id: 'l1', task_id: 't1' })
  })

  it('a loaded row an undo puts back (its task embed, created_at, audit columns) sends the same four', async () => {
    const loaded = {
      id: 'l2', task_id: 't1', label: null, url: 'https://example.com/spec',
      created_at: '2026-12-01T09:00:00Z', last_updated_at: '2026-12-01T09:00:00Z', last_updated_by: 'u9',
      deleted_at: null, deleted_by: null, task: { project_id: 'p1' },
    }
    await supabaseAdapter().upsertTaskLink(loaded)
    expect(client.writes[0].row).toEqual({ id: 'l2', task_id: 't1', label: null, url: 'https://example.com/spec' })
  })

  it('a key the row does not hold is not sent (an absent label is not a null)', async () => {
    await supabaseAdapter().upsertTaskLink({ id: 'l3', project_id: 'p1', task_id: 't1', url: 'https://example.com' })
    expect(client.writes[0].row).toEqual({ id: 'l3', task_id: 't1', url: 'https://example.com' })
  })

  it('a remove deletes by id alone', async () => {
    await supabaseAdapter().deleteTaskLink('l1', 'p1')
    expect(client.writes[0]).toMatchObject({ op: 'delete', filters: [['id', 'l1']] })
  })

  it('CONTROL: the Local Server\'s adapter still sends project_id, in the route\'s URL and its body', async () => {
    const calls = []
    vi.stubGlobal('fetch', vi.fn(async (url, init) => {
      calls.push({ url: String(url), method: init?.method || 'GET', body: init?.body ? JSON.parse(init.body) : undefined })
      return { ok: true, status: 200, headers: { get: () => 'application/json' }, json: async () => ({ id: 'l1' }) }
    }))
    const row = { id: 'l1', project_id: 'p1', task_id: 't1', label: null, url: 'https://example.com' }
    await localServerAdapter().upsertTaskLink(row)
    expect(calls).toHaveLength(1)
    expect(calls[0].url).toMatch(/\/projects\/p1\/task-links$/)
    expect(calls[0].method).toBe('POST')
    expect(calls[0].body).toEqual(row)
  })
})
