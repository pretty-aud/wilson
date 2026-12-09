// =============================================================================
// memoryNotesApi — notesApi's interface over an in-memory store that behaves
// as the data contract says (the assistant's track, build 5): a page saves
// only while it is at the revision the writer started from, and otherwise
// hands back the newer page; a person's own page is theirs alone; the admin's
// door writes a log line before it reads. For the tests, which read `calls`
// to see exactly what a screen asked for, and for the dev fixtures, so the
// screens can be seen with no database. Nothing in the app's own path
// imports it.
// =============================================================================

const DAY = '2026-12-09T09:00:00Z'

// The history's read rule, as the database holds it: company admins and
// managers only; a project's money rows only for its money audience; a
// client's rows only for admins.
const MONEY_ROWS = new Set(['project_deals', 'project_payments', 'project_notes', 'slack_channel_links'])
// Admins only: a client's rows, and the company page's.
const ADMIN_ROWS = new Set(['clients', 'client_links', 'client_notes', 'company_notes'])
// A project's own row is money when it carries the old Budget amount: as a
// change of it, or in the project made or removed.
const has = (o, key) => !!o && typeof o === 'object' && key in o
const isMoney = (h) => MONEY_ROWS.has(h.entity_type)
  || (h.entity_type === 'projects' && (has(h.diff, 'budget_total') || has(h.diff?.new, 'budget_total') || has(h.diff?.old, 'budget_total')))

/**
 * `may`: who may read which notes. Each gate is a yes or no for every page,
 * or a question about one: projectNotes(projectId) (the money audience: also
 * a project's deal and its money rows of history), clientShared(clientId),
 * clientMemory(clientId).
 */
export function createMemoryNotesApi({
  me = 'u-me',
  role = 'admin',
  may = {},
  history = [],
  recent = [],
  // The dev fixtures: a revert is refused in these words (nothing is taken
  // back in another store), never answered as done.
  revertWords = null,
  // The dev fixtures: a save is stamped with the real time (the tests count minutes).
  clock = null,
} = {}) {
  // writeProject(projectId): a project's pages may be changed (no: another person's own space).
  const gates = { projectNotes: true, clientShared: true, clientMemory: true, writeProject: true, ...may }
  const ask = (name, id) => (typeof gates[name] === 'function' ? gates[name](id) === true : gates[name] === true)
  const calls = []
  const pages = new Map()
  const personal = new Map()
  const doorLog = []
  let tick = Date.parse(DAY)
  const stamp = () => new Date(clock ? clock() : (tick += 60_000)).toISOString()
  const rec = (name, ...args) => { calls.push([name, ...args]) }
  const pageKey = (page, id, kind) => `${page}:${id}:${page === 'company' ? 'shared' : kind}`
  const empty = () => ({ id: null, body: '', revision: 0, updatedAt: null, updatedBy: null })

  function put(map, key, body, by, at = null) {
    const cur = map.get(key) || empty()
    const next = { ...cur, id: cur.id || `page-${map.size + 1}`, body, revision: cur.revision + 1, updatedAt: at ?? stamp(), updatedBy: by }
    map.set(key, next)
    return next
  }

  const readsHistory = role === 'admin' || role === 'manager'
  // An admin reads every row of the company's history, with no project asked.
  const readable = (h) => readsHistory
    && (!ADMIN_ROWS.has(h.entity_type) || role === 'admin')
    && (!isMoney(h) || role === 'admin' || ask('projectNotes', h.project_id))

  const api = {
    async canReadProjectNotes(projectId) { rec('canReadProjectNotes', projectId); return ask('projectNotes', projectId) },
    async canReadClientNotes(clientId, kind) { rec('canReadClientNotes', clientId, kind); return ask(kind === 'memory' ? 'clientMemory' : 'clientShared', clientId) },
    async canChangeDeal(projectId) { rec('canChangeDeal', projectId); return ask('projectNotes', projectId) },
    async canKeepCompanyNotes(workspaceId) { rec('canKeepCompanyNotes', workspaceId); return gates.companyNotes ?? readsHistory },
    async readPage({ page, id, kind }) {
      rec('readPage', page, id, kind ?? null)
      return { ...(pages.get(pageKey(page, id, kind)) || empty()) }
    },
    async savePage({ page, id, kind, baseRevision, body }) {
      rec('savePage', page, id, kind, baseRevision, body)
      if (page === 'project' && !ask('writeProject', id)) {
        throw Object.assign(new Error('Only the owner of a personal space can change it.'), { code: '42501' })
      }
      const key = pageKey(page, id, kind)
      const cur = pages.get(key) || empty()
      if (cur.revision !== baseRevision) return { saved: false, ...cur }
      return { saved: true, ...put(pages, key, body, me) }
    },
    async readMyPage(projectId, userId) {
      rec('readMyPage', projectId, userId)
      return { ...(personal.get(`${projectId}:${userId ?? me}`) || empty()) }
    },
    async saveMyPage({ projectId, baseRevision, body }) {
      rec('saveMyPage', projectId, baseRevision, body)
      const key = `${projectId}:${me}`
      const cur = personal.get(key) || empty()
      if (cur.revision !== baseRevision) return { saved: false, ...cur }
      return { saved: true, ...put(personal, key, body, me) }
    },
    async listPagesForAdmin(projectId) {
      rec('listPagesForAdmin', projectId)
      if (role !== 'admin') throw Object.assign(new Error('not allowed'), { code: '42501' })
      return [...personal.entries()]
        .filter(([k]) => k.startsWith(`${projectId}:`))
        .map(([k, p]) => ({ userId: k.slice(projectId.length + 1), revision: p.revision, updatedAt: p.updatedAt }))
    },
    async readPageAsAdmin(projectId, userId) {
      rec('readPageAsAdmin', projectId, userId)
      if (role !== 'admin' || userId === me) throw Object.assign(new Error('not allowed'), { code: '42501' })
      doorLog.push({ projectId, owner: userId, by: me })
      const p = personal.get(`${projectId}:${userId}`)
      return p ? { ...p } : null
    },
    async listProjectHistory(projectId) { rec('listProjectHistory', projectId); return history.filter((h) => h.project_id === projectId && readable(h)) },
    async listClientHistory(clientId, childIds) {
      rec('listClientHistory', clientId, childIds)
      return role === 'admin' ? history.filter((h) => h.client_id === clientId || h.entity_id === clientId) : []
    },
    async listClientLinkIds(clientId) { rec('listClientLinkIds', clientId); return [] },
    async listPageIds({ page, id }) {
      rec('listPageIds', page, id)
      const out = new Map()
      for (const kind of ['shared', 'memory']) {
        const p = pages.get(pageKey(page, id, kind))
        if (p?.id) out.set(p.id, kind)
      }
      return out
    },
    async listRecentActivity(workspaceId, limit) { rec('listRecentActivity', workspaceId, limit); return recent.filter(readable).slice(0, limit) },
    async listNoteKinds(ids) {
      rec('listNoteKinds', ids)
      const out = new Map()
      for (const [key, p] of pages) {
        const [page, id, kind] = key.split(':')
        const mayRead = page === 'project' ? ask('projectNotes', id) : page === 'client' && ask(kind === 'memory' ? 'clientMemory' : 'clientShared', id)
        if (p.id && ids.includes(p.id) && mayRead) out.set(p.id, kind)
      }
      return out
    },
    async runRevert(plan) {
      rec('runRevert', plan)
      if (revertWords) throw new Error(revertWords)
      return { changed: true }
    },
    // Read first by every revert of R.A.B.B.I.T.'s kind: on the fixtures it
    // refuses too, so nothing is written back anywhere.
    async checkProjectUnchanged(check) {
      rec('checkProjectUnchanged', check)
      if (revertWords) throw new Error(revertWords)
    },
  }

  return {
    api,
    calls,
    doorLog,
    /** Called names only, in order. */
    called: () => calls.map((c) => c[0]),
    /** Someone else saves a shared page (or, with `owner`, writes their own page). */
    otherSaves(page, id, kind, body, by = 'u-lee', at = null) { return put(pages, pageKey(page, id, kind), body, by, at) },
    ownPage(projectId, userId, body, at = null) { return put(personal, `${projectId}:${userId}`, body, userId, at) },
    pageText(page, id, kind) { return (pages.get(pageKey(page, id, kind)) || empty()).body },
    myText(projectId, userId = me) { return (personal.get(`${projectId}:${userId}`) || empty()).body },
  }
}
