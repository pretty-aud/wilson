// =============================================================================
// overviewReads.test.js: the Overview's own reads, over a fake supabase client
// that records each request and answers as PostgREST does (rows, or an error
// with a code; an UPDATE that row security refuses answers no rows and no
// error).
// =============================================================================

import { describe, it, expect, vi } from 'vitest'

vi.mock('../../cloud/auth/supabaseClient', () => ({ supabase: {}, hydrateSupabase: async () => {} }))

const { createOverviewReads, briefText, LAST_ACTIVITY_BATCH, OVERVIEW_MONEY_READS } = await import('./overviewReads')

/** A client whose every request is recorded; `answer(request)` gives { data, error }. */
function client(answer = () => ({ data: [], error: null })) {
  const requests = []
  const builder = (request) => {
    const q = {
      then: (ok, bad) => Promise.resolve(answer(request)).then(ok, bad),
    }
    for (const step of ['select', 'eq', 'in', 'is', 'order', 'limit', 'update', 'insert', 'upsert']) {
      q[step] = (...args) => { request.steps.push([step, ...args]); return q }
    }
    q.maybeSingle = () => { request.steps.push(['maybeSingle']); return q }
    return q
  }
  const api = {
    from: (table) => { const request = { table, steps: [] }; requests.push(request); return builder(request) },
    rpc: (name, args) => { const request = { rpc: name, args, steps: [] }; requests.push(request); return builder(request) },
  }
  return { requests, getClient: () => api }
}

const ids = (n) => Array.from({ length: n }, (_, i) => `p${i}`)

describe("the Overview's own reads", () => {
  it('asks the roster whether the person holds a manager seat on a project that is not a personal space, and nothing for no one', async () => {
    const c = client(() => ({ data: [{ project_id: 'tour' }], error: null }))
    const reads = createOverviewReads(c.getClient)
    expect(await reads.managesAnyProject('u-lee')).toBe(true)
    expect(c.requests).toEqual([{
      table: 'project_members',
      steps: [['select', 'project_id, projects!inner(id)'], ['eq', 'user_id', 'u-lee'], ['eq', 'project_role', 'manager'], ['is', 'projects.personal_owner_id', null], ['limit', 1]],
    }])
    expect(await createOverviewReads(client(() => ({ data: [], error: null })).getClient).managesAnyProject('u-lee')).toBe(false)
    const none = client()
    expect(await createOverviewReads(none.getClient).managesAnyProject(null)).toBe(false)
    expect(none.requests).toEqual([])
  })

  it(`asks project_last_activity for at most ${LAST_ACTIVITY_BATCH} projects a call, each project once`, async () => {
    const c = client((r) => ({ data: r.args.p_projects.map((id) => ({ project_id: id, last_change_at: '2026-12-01T00:00:00Z' })), error: null }))
    const rows = await createOverviewReads(c.getClient).lastActivity([...ids(1201), 'p0', 'p1', null])
    expect(c.requests.map((r) => [r.rpc, r.args.p_projects.length])).toEqual([
      ['project_last_activity', 500], ['project_last_activity', 500], ['project_last_activity', 201],
    ])
    expect(rows.length).toBe(1201)
    expect(new Set(c.requests.flatMap((r) => r.args.p_projects)).size).toBe(1201)
  })

  it('reads a missing table, function or column as not on this server yet, and anything else as a failure in words', async () => {
    for (const code of ['42P01', 'PGRST205', 'PGRST202', '42883', '42703', 'PGRST204']) {
      const reads = createOverviewReads(client(() => ({ data: null, error: { code, message: 'missing' } })).getClient)
      await expect(reads.nextStepsFor(['tour'])).rejects.toMatchObject({ absent: true, message: "The assistant's next steps is not on this server yet." })
    }
    const reads = createOverviewReads(client(() => ({ data: null, error: { code: '57014', message: 'canceling statement due to statement timeout' } })).getClient)
    // The database's own message is not for people.
    await expect(reads.myOpenReminders()).rejects.toMatchObject({ absent: false, message: 'Your reminders could not be read.' })
  })

  it("reads the person's open reminders and the assistant's next steps of the projects given, at most 200 ids a request", async () => {
    const c = client(() => ({ data: [], error: null }))
    const reads = createOverviewReads(c.getClient)
    await reads.myOpenReminders()
    await reads.nextStepsFor(['tour', 'tour', 'spot'])
    expect(await reads.nextStepsFor([])).toEqual([])
    expect(c.requests).toEqual([
      { table: 'reminders', steps: [['select', 'id, body, due_at, done_at, project_id, client_id'], ['is', 'done_at', null], ['order', 'due_at']] },
      { table: 'project_next_steps', steps: [['select', 'project_id, items, written_at'], ['in', 'project_id', ['tour', 'spot']]] },
    ])
    const many = client(() => ({ data: [], error: null }))
    await createOverviewReads(many.getClient).nextStepsFor(ids(450))
    expect(many.requests.map((r) => r.steps.find((s) => s[0] === 'in')[2].length)).toEqual([200, 200, 50])
  })

  it('takes the latest brief only when it has a time and some text', async () => {
    const brief = (row) => createOverviewReads(client(() => ({ data: row, error: null })).getClient).latestBrief('ws-1')
    expect(await brief({ last_brief_at: '2026-12-09T14:00:00Z', last_brief: { text: '  Two bids wait.  ' } })).toEqual({ at: '2026-12-09T14:00:00Z', text: 'Two bids wait.' })
    expect(await brief({ last_brief_at: '2026-12-09T14:00:00Z', last_brief: '' })).toBeNull()
    expect(await brief({ last_brief_at: null, last_brief: 'Text' })).toBeNull()
    expect(await brief(null)).toBeNull()
    expect([briefText('a'), briefText({ markdown: ' b ' }), briefText({ other: 1 }), briefText(7)]).toEqual(['a', 'b', '', ''])
  })

  it('marks a reminder done or open again, and says so when the database changed nothing', async () => {
    const done = client(() => ({ data: [{ id: 'r-call', done_at: '2026-12-09T15:00:00Z' }], error: null }))
    expect(await createOverviewReads(done.getClient).setReminderDone('r-call', '2026-12-09T15:00:00Z')).toEqual({ id: 'r-call', done_at: '2026-12-09T15:00:00Z' })
    expect(done.requests[0]).toEqual({ table: 'reminders', steps: [['update', { done_at: '2026-12-09T15:00:00Z' }], ['eq', 'id', 'r-call'], ['select', 'id, done_at']] })
    const refused = createOverviewReads(client(() => ({ data: [], error: null })).getClient)
    await expect(refused.setReminderDone('r-call', null)).rejects.toThrow('The reminder could not be changed: it is gone, or it is not yours.')
  })

  it("reads and saves the quiet-days setting through the Admin terminal's settings module", async () => {
    const settings = {
      loadAssistantSettings: vi.fn(async () => ({ ok: true, settings: { quiet_days: 21 } })),
      saveAssistantSettings: vi.fn(async (ws, patch) => ({ ok: true, settings: { quiet_days: patch.quiet_days } })),
    }
    const reads = createOverviewReads(client().getClient, settings)
    expect(await reads.quietDays('ws-1')).toBe(21)
    expect(await reads.saveQuietDays('ws-1', 30)).toBe(30)
    expect(settings.saveAssistantSettings).toHaveBeenCalledWith('ws-1', { quiet_days: 30 })
    const missing = createOverviewReads(client().getClient, { ...settings, loadAssistantSettings: async () => ({ ok: false, missing: true, words: 'The assistant’s settings are not on this server yet.' }) })
    await expect(missing.quietDays('ws-1')).rejects.toMatchObject({ absent: true })
    const refused = createOverviewReads(client().getClient, { ...settings, saveAssistantSettings: async () => ({ ok: false, words: 'Only an admin may change this.' }) })
    await expect(refused.saveQuietDays('ws-1', 30)).rejects.toThrow('Only an admin may change this.')
  })

  it('names the reads that only a money audience is asked for', () => {
    expect(OVERVIEW_MONEY_READS).toEqual(['lastActivity', 'nextStepsFor', 'latestBrief'])
  })
})
