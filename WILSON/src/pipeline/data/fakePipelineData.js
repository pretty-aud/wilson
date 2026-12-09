// =============================================================================
// A fake of the Pipeline's data module, for tests: the same methods, over rows
// kept in memory, answering as the database's rules answer (zero rows for a
// read that is not allowed, 42501 for a refused insert or guarded column, no
// row changed for a refused update or delete, 23505 for a client's name taken),
// and recording every call so a test can say what was asked for.
//
// Made-up names only. Never imported by the app.
// =============================================================================

import { pipelineError, refusedError } from './errors'
import { CLIENT_FIELDS, LINK_FIELDS, DEAL_FIELDS, PAYMENT_FIELDS, VIEW_FIELDS, isStage, pickFields } from './fields'
import { PIPELINE_DATA_METHODS, DUPLICATE_NEW_CLIENT_WORDS, DUPLICATE_CLIENT_WORDS } from './pipelineData'

const copy = (v) => (v == null ? v : JSON.parse(JSON.stringify(v)))
const fold = (name) => String(name ?? '').trim().toLowerCase()
let seq = 0
const newId = (prefix) => `${prefix}-${++seq}`

const GUARD_WORDS = 'Only an admin of the company or this project\'s manager may change its client or stage.'

/**
 * @param {object} seed
 * @param {boolean} [seed.pipeline]          what can_open_pipeline() answers
 * @param {string[]} [seed.dealAccess]       the projects whose money this person may read and change
 * @param {boolean} [seed.mayCreateClients]  an admin or a company manager
 * @param {boolean} [seed.mayTrashClients]   a live admin
 * @param {boolean} [seed.mayChangeViews]    an admin or a company manager
 * @param {string[]} [seed.unseenClientNames] clients that exist but this person cannot see (a name taken out of sight)
 * @param {string[]} [seed.managerSeats]      the projects this person holds the manager seat on
 */
export function createFakePipelineData(seed = {}) {
  const w = {
    pipeline: seed.pipeline ?? true,
    dealAccess: new Set(seed.dealAccess || []),
    mayCreateClients: seed.mayCreateClients ?? true,
    mayTrashClients: seed.mayTrashClients ?? false,
    mayChangeViews: seed.mayChangeViews ?? true,
    clients: copy(seed.clients || []),
    trashed: copy(seed.trashed || []),
    projects: copy(seed.projects || []),
    deals: copy(seed.deals || []),
    payments: copy(seed.payments || []),
    links: { client: copy(seed.clientLinks || []), project: copy(seed.projectLinks || []) },
    views: copy(seed.views || []),
    fromNames: copy(seed.fromNames || { created: 0, linked: 0, to_link_by_hand: [] }),
    unseen: (seed.unseenClientNames || []).map(fold),
    managerSeats: [...(seed.managerSeats || [])],
  }
  let revision = 100
  const calls = []
  const refusals = new Map()
  const holds = new Map()
  const listeners = new Set()

  const money = (projectId) => w.dealAccess.has(projectId)
  const denied = () => pipelineError({ code: '42501', message: 'new row violates row-level security policy' })
  const clientTaken = (name, exceptId) => w.unseen.includes(fold(name)) || w.clients.some(c => c.id !== exceptId && fold(c.name) === fold(name))

  function linkList(kind) {
    if (kind !== 'client' && kind !== 'project') throw new Error(`${kind} has no links.`)
    return w.links[kind]
  }

  const impl = {
    async canOpenPipeline() { return w.pipeline === true },
    async canAccessProjectDeal(projectId) { return money(projectId) },
    async listMyManagerSeats() { return [...w.managerSeats] },

    async listClients() { return copy(w.clients).sort((a, b) => fold(a.name).localeCompare(fold(b.name))) },
    async createClient(values) {
      const row = pickFields(values, ['id', ...CLIENT_FIELDS])
      row.name = String(row.name ?? '').trim()
      if (!w.mayCreateClients) throw denied()
      if (clientTaken(row.name)) throw pipelineError({ code: '23505', message: 'duplicate key' }, { duplicate: DUPLICATE_NEW_CLIENT_WORDS })
      const stored = { id: row.id || newId('client'), industry: null, website: null, poc_name: null, poc_email: null, hq_location: null, timezone: null, created_at: '2026-12-09T09:00:00Z', ...row }
      w.clients.push(stored)
      return copy(stored)
    },
    async updateClient(clientId, patch) {
      const row = pickFields(patch, CLIENT_FIELDS)
      if ('name' in row) row.name = String(row.name ?? '').trim()
      const c = w.clients.find(x => x.id === clientId)
      if (!c) throw refusedError()
      if ('name' in row && clientTaken(row.name, clientId)) throw pipelineError({ code: '23505', message: 'duplicate key' }, { duplicate: DUPLICATE_CLIENT_WORDS })
      Object.assign(c, row)
      if ('name' in row) for (const p of w.projects) if (p.client_id === clientId) p.client_name = row.name
      return copy(c)
    },
    async trashClient(clientId) {
      if (!w.mayTrashClients) throw pipelineError({ code: '42501', message: 'not allowed' })
      const at = w.clients.findIndex(x => x.id === clientId)
      if (at < 0) return
      const [c] = w.clients.splice(at, 1)
      w.trashed.push({ id: c.id, name: c.name, deleted_at: '2026-12-09T10:00:00Z', deleted_by: null, row: c })
    },
    async restoreClient(clientId) {
      if (!w.mayTrashClients) throw pipelineError({ code: '42501', message: 'not allowed' })
      const at = w.trashed.findIndex(x => x.id === clientId)
      if (at < 0) return
      const [t] = w.trashed.splice(at, 1)
      w.clients.push(t.row || { id: t.id, name: t.name })
    },
    async listTrashedClients() {
      return w.mayTrashClients ? w.trashed.map(({ id, name, deleted_at, deleted_by }) => ({ id, name, deleted_at, deleted_by })) : []
    },
    async clientsFromProjectNames() {
      if (!w.mayTrashClients) throw pipelineError({ code: '42501', message: 'not allowed' })
      const d = w.fromNames
      return { created: d.created, linked: d.linked, toLinkByHand: (d.to_link_by_hand || []).map(x => ({ name: x.name, projects: x.projects })) }
    },

    async getProjectSales(projectId) { return copy(w.projects.find(p => p.id === projectId) || null) },
    async listClientProjects(clientId, onlyIds) { return copy(w.projects.filter(p => p.client_id === clientId && (!Array.isArray(onlyIds) || onlyIds.includes(p.id)))) },
    async listProjectStages() {
      const out = {}
      for (const p of w.projects) out[p.id] = { sales_stage: p.sales_stage ?? null, client_id: p.client_id ?? null, client_name: p.client_name ?? null }
      return out
    },
    async countClientProjects(onlyIds) {
      const counts = {}
      for (const p of w.projects) if (p.client_id && (!Array.isArray(onlyIds) || onlyIds.includes(p.id))) counts[p.client_id] = (counts[p.client_id] || 0) + 1
      return counts
    },
    async setProjectClient(projectId, clientId) {
      const p = w.projects.find(x => x.id === projectId)
      if (!p) throw refusedError()
      if (!money(projectId)) throw pipelineError({ code: '42501', message: GUARD_WORDS })
      const c = clientId ? w.clients.find(x => x.id === clientId) : null
      if (clientId && !c) throw pipelineError({ code: '23503', message: 'missing client' })
      p.client_id = clientId || null
      if (c) p.client_name = c.name
      return copy(p)
    },
    async setProjectStage(projectId, stage) {
      if (stage != null && !isStage(stage)) throw new Error(`${stage} is not a stage.`)
      const p = w.projects.find(x => x.id === projectId)
      if (!p) throw refusedError()
      if (!money(projectId)) throw pipelineError({ code: '42501', message: GUARD_WORDS })
      p.sales_stage = stage ?? null
      if (stage && !w.deals.some(d => d.project_id === projectId)) {
        w.deals.push({ id: newId('deal'), project_id: projectId, bid_budget: null, actual_budget: null, award_chance: null })
      }
      return copy(p)
    },

    async getDeal(projectId) { return money(projectId) ? copy(w.deals.find(d => d.project_id === projectId) || null) : null },
    async listDealsFor(projectIds) { return copy(w.deals.filter(d => (projectIds || []).includes(d.project_id) && money(d.project_id))) },
    async listPipelineDeals() {
      return copy(w.deals
        .filter(d => money(d.project_id))
        .map(d => ({ ...d, projects: w.projects.find(p => p.id === d.project_id) || null }))
        .filter(d => d.projects && d.projects.sales_stage))
    },
    async saveDeal(projectId, patch) {
      const row = pickFields(patch, DEAL_FIELDS)
      if (!money(projectId)) throw denied()
      let d = w.deals.find(x => x.project_id === projectId)
      if (!d) { d = { id: newId('deal'), project_id: projectId, bid_budget: null, actual_budget: null, award_chance: null }; w.deals.push(d) }
      Object.assign(d, row)
      return copy(d)
    },

    async listPayments(projectId) {
      return money(projectId) ? copy(w.payments.filter(p => p.project_id === projectId)).sort((a, b) => (a.sort_order ?? 0) - (b.sort_order ?? 0)) : []
    },
    async listPaymentsFor(projectIds) {
      return copy(w.payments.filter(p => (projectIds || []).includes(p.project_id) && money(p.project_id)))
    },
    async addPayment(projectId, values) {
      const row = pickFields(values, ['id', ...PAYMENT_FIELDS])
      if (!money(projectId)) throw denied()
      const stored = { id: row.id || newId('pay'), project_id: projectId, label: '', amount: 0, due: null, invoiced_on: null, paid_on: null, sort_order: 0, ...row }
      w.payments.push(stored)
      return copy(stored)
    },
    async updatePayment(paymentId, patch) {
      const row = pickFields(patch, PAYMENT_FIELDS)
      const p = w.payments.find(x => x.id === paymentId)
      if (!p || !money(p.project_id)) throw refusedError()
      Object.assign(p, row)
      return copy(p)
    },
    async removePayment(paymentId) {
      const at = w.payments.findIndex(x => x.id === paymentId)
      if (at < 0 || !money(w.payments[at].project_id)) throw refusedError()
      return copy(w.payments.splice(at, 1)[0])
    },

    async listLinks(kind, parentId) {
      const key = kind === 'client' ? 'client_id' : 'project_id'
      return copy(linkList(kind).filter(l => l[key] === parentId))
    },
    async addLink(kind, parentId, values) {
      const row = pickFields(values, ['id', ...LINK_FIELDS])
      const key = kind === 'client' ? 'client_id' : 'project_id'
      if (kind === 'project' && !money(parentId)) throw denied()
      if (!/^https?:\/\//.test(String(row.url || ''))) throw pipelineError({ code: '23514', message: 'check' }, { invalid: 'A link\'s address must start with http:// or https://.' })
      const stored = { id: row.id || newId('link'), label: '', sort_order: 0, ...row, [key]: parentId }
      linkList(kind).push(stored)
      return copy(stored)
    },
    async updateLink(kind, linkId, patch) {
      const row = pickFields(patch, LINK_FIELDS)
      const l = linkList(kind).find(x => x.id === linkId)
      if (!l || (kind === 'project' && !money(l.project_id))) throw refusedError()
      Object.assign(l, row)
      return copy(l)
    },
    async removeLink(kind, linkId) {
      const list = linkList(kind)
      const at = list.findIndex(x => x.id === linkId)
      if (at < 0 || (kind === 'project' && !money(list[at].project_id))) throw refusedError()
      return copy(list.splice(at, 1)[0])
    },

    async listWorkspaceViews(tableKey) {
      return copy(w.views.filter(v => v.table_key === tableKey)).sort((a, b) => (a.position ?? 0) - (b.position ?? 0))
    },
    async addWorkspaceView(values) {
      const row = pickFields(values, VIEW_FIELDS)
      if (!w.mayChangeViews) throw denied()
      const stored = { position: 0, config: {}, ...row, id: row.id || newId('view'), revision: ++revision, revised_by: 'me' }
      w.views.push(stored)
      return copy(stored)
    },
    async updateWorkspaceView(viewId, patch, { expectRevision = null, expectName = null } = {}) {
      const row = pickFields(patch, ['name', 'config', 'position'])
      const v = w.views.find(x => x.id === viewId)
      if (!v) return { status: 'deleted' }
      if (expectRevision != null && Number(v.revision) !== Number(expectRevision)) return { status: 'changed', row: copy(v) }
      if (expectName != null && v.name !== expectName) return { status: 'changed', row: copy(v) }
      if (!w.mayChangeViews) return { status: 'filtered', row: copy(v) }
      Object.assign(v, row)
      if ('config' in row) { v.revision = ++revision; v.revised_by = 'me' }
      return { status: 'saved', row: copy(v) }
    },
    async deleteWorkspaceView(viewId, { expectRevision = null } = {}) {
      const at = w.views.findIndex(x => x.id === viewId)
      if (at < 0) return { status: 'deleted' }
      if (expectRevision != null && Number(w.views[at].revision) !== Number(expectRevision)) return { status: 'changed', row: copy(w.views[at]) }
      if (!w.mayChangeViews) return { status: 'filtered', row: copy(w.views[at]) }
      w.views.splice(at, 1)
      return { status: 'removed' }
    },
    async reorderWorkspaceViews(tableKey, ids) {
      if (!w.mayChangeViews) throw pipelineError({ code: '42501', message: 'not allowed' })
      const moved = []
      ids.forEach((id, i) => {
        const v = w.views.find(x => x.id === id && x.table_key === tableKey)
        if (v && v.position !== i) { v.position = i; moved.push(copy(v)) }
      })
      return moved
    },

    subscribePipeline(workspaceId, onEvent) {
      const entry = { workspaceId, onEvent }
      listeners.add(entry)
      return () => listeners.delete(entry)
    },
  }

  const api = { calls, world: w }
  for (const name of PIPELINE_DATA_METHODS) {
    api[name] = (...args) => {
      calls.push({ method: name, args })
      if (name === 'subscribePipeline') return impl[name](...args)
      const refusal = refusals.get(name)
      if (refusal) {
        refusals.delete(name)
        return Promise.reject(refusal === 'refused' ? refusedError() : pipelineError(refusal))
      }
      const hold = holds.get(name)
      if (hold) return hold.then(() => impl[name](...args))
      return impl[name](...args)
    }
  }
  /** The next call of `method` fails with this database error ({ code, message }), or 'refused' (no row changed). */
  api.refuseNext = (method, error) => { refusals.set(method, error) }
  /** Calls of `method` wait until the answer's `release()` (a request still on its way). */
  api.hold = (method) => {
    let release
    holds.set(method, new Promise(r => { release = r }))
    return { release: () => { holds.delete(method); release() } }
  }
  /** A live event, as the pipeline topic brings it. */
  api.emit = (event) => { for (const l of listeners) l.onEvent(event) }
  /** The names of the methods called so far, in order. */
  api.methodsCalled = () => calls.map(c => c.method)
  return api
}
