// =============================================================================
// The Pipeline's data: every read and write for clients, client
// links, a project's client and stage, the deal row, payments, project links
// and the workspace's saved views, over one signed-in cloud client.
//
// The database decides what each person may read and change; this file asks
// as the person and says what it answered:
//   * a read the database refuses returns no rows, never an error. Money is
//     asked for only after its gate said yes (the caller asks the gate first:
//     an empty answer must never be drawn as "nothing here");
//   * an UPDATE or DELETE it refuses changes no row and raises nothing, so
//     every one chains .select() and treats an empty answer as refused or
//     gone (`refused`);
//   * an INSERT, a guarded column or a function it refuses is an error, said
//     in words (errors.js);
//   * a table, column or function this server does not have yet reads as
//     `pipeline_unavailable` ("not on this server yet"), never as an outage.
//
// It never sends the database's own columns (`workspace_id`, the stamps,
// `revision`, `deleted_*`): each request sends only the keys its list in
// fields.js names, and an unknown key is refused out loud.
//
// Cloud only: a project kept on a PC or in Drive has none of this.
// =============================================================================

import { pipelineError, refusedError, signedOutError, DUPLICATE_NEW_CLIENT_WORDS, DUPLICATE_CLIENT_WORDS } from './errors'
import {
  CLIENT_FIELDS, LINK_FIELDS, DEAL_FIELDS, PAYMENT_FIELDS, VIEW_FIELDS,
  WORKSPACE_VIEW_TABLES, isStage, pickFields,
} from './fields'

export const CLIENT_SELECT = 'id, name, industry, website, poc_name, poc_email, hq_location, timezone, created_at, created_by, updated_at, updated_by'
export const LINK_SELECT = 'id, label, url, sort_order'
export const DEAL_SELECT = 'id, project_id, bid_budget, actual_budget, award_chance'
export const PAYMENT_SELECT = 'id, project_id, label, amount, due, invoiced_on, paid_on, sort_order'
export const VIEW_SELECT = 'id, table_key, name, position, config, revision, revised_by, created_at, created_by, updated_at, updated_by'
// The budget settings (margin, contingency, agency fee) are read by everyone
// who can open the project; R.A.B.B.I.T.'s figures beside a deal need them.
export const PROJECT_SALES_SELECT = 'id, title, status, client_id, client_name, sales_stage, budget_currency, start_date, end_date, updated_at, budget_margin_pct, budget_contingency_pct, budget_agency_enabled, budget_agency_pct'
// The Pipeline: the deals this person may read, each with its project (a
// project in the pipeline has a stage).
export const PIPELINE_DEALS_SELECT = 'id, project_id, bid_budget, actual_budget, award_chance, projects!inner(id, title, status, sales_stage, client_id, client_name, budget_currency, start_date, end_date, project_type, created_at)'

// A name another live client has: the words are errors.js's (the dev
// fixtures' stand-in says the same ones).
export { DUPLICATE_NEW_CLIENT_WORDS, DUPLICATE_CLIENT_WORDS }
const BAD_LINK = 'A link\'s address must start with http:// or https://.'

/**
 * @param {object} deps
 * @param {() => Promise<object|null>} deps.getClient  the signed-in supabase client, or null when signed out
 */
/**
 * The rows whose project is one of `onlyIds`; every row when no list is given.
 * A person who is not an admin sees, for each client, only the projects they
 * manage (her answer): the views pass that person's manager seats.
 */
function keepOnly(list, onlyIds) {
  if (!Array.isArray(onlyIds)) return list
  const only = new Set(onlyIds)
  return list.filter((p) => only.has(p.id))
}

export function createPipelineData({ getClient }) {
  async function db() {
    const client = await getClient()
    if (!client) throw signedOutError()
    return client
  }

  // A read: its rows, or the error in words.
  async function rows(query, context) {
    const { data, error } = await query
    if (error) throw pipelineError(error, context)
    return Array.isArray(data) ? data : []
  }

  // A write that must change one row: the row, or `refused` when none changed.
  async function one(query, context) {
    const { data, error } = await query
    if (error) throw pipelineError(error, context)
    const list = Array.isArray(data) ? data : (data ? [data] : [])
    if (list.length === 0) throw refusedError()
    return list[0]
  }

  // Every row, a page at a time: the server answers at most 1,000 rows to one
  // request, and a list cut short would count and add up wrong. `makeQuery`
  // builds the query afresh, ordered to the last key so pages never overlap.
  const PAGE = 1000
  async function everyRow(makeQuery, context) {
    const out = []
    for (let from = 0; ; from += PAGE) {
      const page = await rows(makeQuery().range(from, from + PAGE - 1), context)
      out.push(...page)
      if (page.length < PAGE) return out
    }
  }

  // Rows for many projects: their ids in batches of 100 (each id is in the
  // request's address, about 40 characters with its encoded comma, and a
  // gateway refuses an address past 8 KB), each batch read whole.
  const ID_BATCH = 100
  async function forIds(projectIds, makeQuery) {
    const ids = [...new Set((projectIds || []).filter(Boolean))]
    const out = []
    for (let at = 0; at < ids.length; at += ID_BATCH) {
      const batch = ids.slice(at, at + ID_BATCH)
      out.push(...await everyRow(() => makeQuery(batch)))
    }
    return out
  }

  // The live channels, one per company (subscribePipeline below).
  const channels = new Map()

  // The company's private pipeline topic: ids only; answers its stop.
  // A company's channel still leaving, by company: until the server has
  // answered its leave, the realtime client hands back that same channel for
  // the topic, and a leaving channel never joins again. A new one waits.
  const leaving = new Map()

  function openChannel(workspaceId, onEvent) {
    let stopped = false
    let channel = null
    let client = null
    ;(async () => {
      try {
        client = await getClient()
      } catch {
        return
      }
      if (!client || stopped || !workspaceId) return
      // A private channel is authorized with the person's token.
      try { await client.realtime.setAuth() } catch { /* the join says so */ }
      // The company's last channel, if it is still leaving, is gone first.
      await leaving.get(workspaceId)
      if (stopped) return
      channel = client.channel(`rabbit:pipeline:${workspaceId}`, { config: { private: true } })
      for (const op of ['INSERT', 'UPDATE', 'DELETE']) {
        channel.on('broadcast', { event: op }, (msg) => {
          const p = msg?.payload
          if (!p || typeof p.table !== 'string') return
          const rec = p.record || p.old_record || {}
          onEvent({
            table: p.table,
            op: p.operation || op,
            id: rec.id ?? null,
            clientId: rec.client_id ?? null,
            projectId: rec.project_id ?? null,
          })
        })
      }
      channel.subscribe()
    })()
    return () => {
      stopped = true
      if (channel) {
        try { channel.unsubscribe() } catch { /* already down */ }
        let gone
        try { gone = Promise.resolve(client?.removeChannel?.(channel)).catch(() => {}) } catch { gone = Promise.resolve() }
        leaving.set(workspaceId, gone)
        gone.then(() => { if (leaving.get(workspaceId) === gone) leaving.delete(workspaceId) })
      }
    }
  }

  async function rpc(name, args, context) {
    const client = await db()
    const { data, error } = await client.rpc(name, args)
    if (error) throw pipelineError(error, context)
    return data
  }

  // A gate answers a boolean; anything else (an error, no answer) is "no".
  async function gate(name, args) {
    const answer = await rpc(name, args)
    return answer === true
  }

  function linkTable(kind) {
    if (kind === 'client') return { table: 'client_links', parent: 'client_id' }
    if (kind === 'project') return { table: 'project_links', parent: 'project_id' }
    throw new Error(`${kind} has no links.`)
  }

  function checkTableKey(tableKey) {
    if (!WORKSPACE_VIEW_TABLES.includes(tableKey)) {
      const err = new Error(`${tableKey} is not a workspace table with views.`)
      err.code = 'table_view_invalid'
      throw err
    }
  }

  // After a conditional write that changed nothing: read the row once to say
  // why (gone, changed by someone, or dropped by the rules: `filtered`).
  async function whyNotWritten(client, id, { expectRevision = null, expectName = null } = {}) {
    const { data, error } = await client.from('workspace_table_views').select(VIEW_SELECT).eq('id', id).maybeSingle()
    if (error) throw pipelineError(error)
    if (!data) return { status: 'deleted' }
    if (expectRevision != null && Number(data.revision) !== Number(expectRevision)) return { status: 'changed', row: data }
    if (expectName != null && data.name !== expectName) return { status: 'changed', row: data }
    return { status: 'filtered', row: data }
  }

  return {
    // ── Gates: booleans, never money ─────────────────────────────────────────

    /** May this person open the Pipeline tab of their current company? */
    async canOpenPipeline() {
      return gate('can_open_pipeline', {})
    },

    /** Is this person in the project's money audience (an admin, or its manager)? */
    async canAccessProjectDeal(projectId) {
      if (!projectId) return false
      return gate('can_access_project_deal', { p_project: projectId })
    },

    /**
     * The projects of this company this person holds the manager seat on (not
     * money: which seats are theirs), counted as the Pipeline's gate counts
     * them: never a personal space (its owner's one seat is a manager's) nor a
     * project in the trash. Someone with none, and no admin, is in no
     * project's money audience, so no money is asked for them at all.
     */
    async listMyManagerSeats(userId, workspaceId) {
      if (!userId || !workspaceId) return []
      const client = await db()
      // Every page: the Clients view counts and lists a client's projects by these.
      const list = await everyRow(() => client.from('project_members')
        .select('project_id, projects!inner(id)')
        .eq('user_id', userId).eq('project_role', 'manager')
        .eq('projects.workspace_id', workspaceId)
        .is('projects.personal_owner_id', null)
        .is('projects.deleted_at', null)
        .order('project_id'))
      return list.map(r => r.project_id).filter(Boolean)
    },

    // ── Clients ──────────────────────────────────────────────────────────────

    async listClients() {
      const client = await db()
      return everyRow(() => client.from('clients').select(CLIENT_SELECT).order('name').order('id'))
    },

    /** A new client. `values.id` may be the caller's own uuid (Undo makes one again under its id). */
    async createClient(values) {
      const row = pickFields(values, ['id', ...CLIENT_FIELDS])
      row.name = String(row.name ?? '').trim()
      const client = await db()
      return one(client.from('clients').insert(row).select(CLIENT_SELECT), { duplicate: DUPLICATE_NEW_CLIENT_WORDS })
    },

    async updateClient(clientId, patch) {
      const row = pickFields(patch, CLIENT_FIELDS)
      if ('name' in row) row.name = String(row.name ?? '').trim()
      const client = await db()
      return one(client.from('clients').update(row).eq('id', clientId).select(CLIENT_SELECT), { duplicate: DUPLICATE_CLIENT_WORDS })
    },

    /** To the trash (admins): its projects keep their link and their name. */
    async trashClient(clientId) {
      await rpc('client_trash', { p_client: clientId })
    },

    async restoreClient(clientId) {
      await rpc('client_restore', { p_client: clientId }, { duplicate: 'A live client already has this name: rename one of them first.' })
    },

    /** The trashed clients (admins; empty for anyone else). */
    async listTrashedClients() {
      const data = await rpc('client_trash_list', {})
      return Array.isArray(data) ? data : []
    },

    /**
     * The one-time button (admins): a client for each name typed on projects.
     * Answers `{ created, linked, toLinkByHand: [{ name, projects }] }`.
     */
    async clientsFromProjectNames() {
      const data = await rpc('clients_from_project_names', {})
      const list = Array.isArray(data?.to_link_by_hand) ? data.to_link_by_hand : []
      return {
        created: Number(data?.created) || 0,
        linked: Number(data?.linked) || 0,
        toLinkByHand: list
          .filter(x => x && typeof x.name === 'string')
          .map(x => ({ name: x.name, projects: Number(x.projects) || 0 })),
      }
    },

    // ── Projects: their client and stage (read by everyone who can open them) ─

    async getProjectSales(projectId) {
      const client = await db()
      const list = await rows(client.from('projects').select(PROJECT_SALES_SELECT).eq('id', projectId))
      return list[0] || null
    },

    /**
     * The projects linked to a client that this person can open; with
     * `onlyIds`, only those of them (a non-admin's managed projects).
     */
    async listClientProjects(clientId, onlyIds) {
      if (Array.isArray(onlyIds) && onlyIds.length === 0) return []
      const client = await db()
      return keepOnly(await rows(client.from('projects').select(PROJECT_SALES_SELECT).eq('client_id', clientId).order('title')), onlyIds)
    },

    /**
     * Every project's stage and client this person can open (not money):
     * `{ [projectId]: { sales_stage, client_id, client_name } }`, for the
     * read-only places (the Projects list, Summary's gallery cards).
     */
    async listProjectStages() {
      const client = await db()
      const list = await everyRow(() => client.from('projects').select('id, client_id, client_name, sales_stage').order('id'))
      const out = {}
      for (const p of list) out[p.id] = { sales_stage: p.sales_stage ?? null, client_id: p.client_id ?? null, client_name: p.client_name ?? null }
      return out
    },

    /**
     * How many projects each client has that this person can open:
     * `{ [clientId]: n }`; with `onlyIds`, counting only those of them.
     */
    async countClientProjects(onlyIds) {
      if (Array.isArray(onlyIds) && onlyIds.length === 0) return {}
      const client = await db()
      const list = await everyRow(() => client.from('projects').select('id, client_id').not('client_id', 'is', null).order('id'))
      const counts = {}
      for (const p of keepOnly(list, onlyIds)) counts[p.client_id] = (counts[p.client_id] || 0) + 1
      return counts
    },

    /** Link a project to a client, or unlink it (null). The money audience only. */
    async setProjectClient(projectId, clientId) {
      const client = await db()
      return one(client.from('projects').update({ client_id: clientId || null }).eq('id', projectId).select(PROJECT_SALES_SELECT))
    },

    /** A project's stage, or null for none. The money audience only; never changes its status. */
    async setProjectStage(projectId, stage) {
      if (stage != null && !isStage(stage)) throw new Error(`${stage} is not a stage.`)
      const client = await db()
      return one(client.from('projects').update({ sales_stage: stage ?? null }).eq('id', projectId).select(PROJECT_SALES_SELECT))
    },

    // ── The deal: money, asked for only after the gate said yes ──────────────

    async getDeal(projectId) {
      const client = await db()
      const list = await rows(client.from('project_deals').select(DEAL_SELECT).eq('project_id', projectId))
      return list[0] || null
    },

    /** The deals of these projects that this person may read (each gate asked first). */
    async listDealsFor(projectIds) {
      if (!(projectIds || []).some(Boolean)) return []
      const client = await db()
      return forIds(projectIds, (ids) => client.from('project_deals').select(DEAL_SELECT).in('project_id', ids).order('id'))
    },

    /** The Pipeline: every deal this person may read whose project has a stage, with that project. */
    async listPipelineDeals() {
      const client = await db()
      return everyRow(() => client.from('project_deals').select(PIPELINE_DEALS_SELECT).not('projects.sales_stage', 'is', null).order('id'))
    },

    /**
     * Change the typed numbers; the row is made when the project has none.
     * Never an upsert: the database grants UPDATE on the three figures only,
     * and an upsert also sets project_id, so it is always refused. So: UPDATE
     * the figures; no row changed, INSERT one; a row made meanwhile (a stage
     * given, another window: 23505), UPDATE once more. A refusal is said.
     */
    async saveDeal(projectId, patch) {
      const figures = pickFields(patch, DEAL_FIELDS)
      const client = await db()
      const update = () => rows(client.from('project_deals').update(figures).eq('project_id', projectId).select(DEAL_SELECT))
      let list = await update()
      if (list.length) return list[0]
      const { data, error } = await client.from('project_deals').insert({ project_id: projectId, ...figures }).select(DEAL_SELECT)
      if (!error) {
        const made = Array.isArray(data) ? data : (data ? [data] : [])
        if (made.length) return made[0]
        throw refusedError()
      }
      if (error.code !== '23505') throw pipelineError(error)
      list = await update()
      if (list.length) return list[0]
      throw refusedError()
    },

    // ── Payments (money) ─────────────────────────────────────────────────────

    async listPayments(projectId) {
      const client = await db()
      return rows(client.from('project_payments').select(PAYMENT_SELECT).eq('project_id', projectId).order('sort_order'))
    },

    /** The payments of these projects that this person may read. */
    async listPaymentsFor(projectIds) {
      if (!(projectIds || []).some(Boolean)) return []
      const client = await db()
      return forIds(projectIds, (ids) => client.from('project_payments').select(PAYMENT_SELECT).in('project_id', ids).order('sort_order').order('id'))
    },

    async addPayment(projectId, values) {
      const row = { project_id: projectId, ...pickFields(values, ['id', ...PAYMENT_FIELDS]) }
      const client = await db()
      return one(client.from('project_payments').insert(row).select(PAYMENT_SELECT))
    },

    async updatePayment(paymentId, patch) {
      const row = pickFields(patch, PAYMENT_FIELDS)
      const client = await db()
      return one(client.from('project_payments').update(row).eq('id', paymentId).select(PAYMENT_SELECT))
    },

    /** Removed for good; the row comes back for Undo (made again under its id). */
    async removePayment(paymentId) {
      const client = await db()
      return one(client.from('project_payments').delete().eq('id', paymentId).select(PAYMENT_SELECT))
    },

    // ── Links of a client or a project ───────────────────────────────────────

    async listLinks(kind, parentId) {
      const { table, parent } = linkTable(kind)
      const client = await db()
      return rows(client.from(table).select(`${LINK_SELECT}, ${parent}`).eq(parent, parentId).order('sort_order'))
    },

    async addLink(kind, parentId, values) {
      const { table, parent } = linkTable(kind)
      const row = { [parent]: parentId, ...pickFields(values, ['id', ...LINK_FIELDS]) }
      const client = await db()
      return one(client.from(table).insert(row).select(`${LINK_SELECT}, ${parent}`), { invalid: BAD_LINK })
    },

    async updateLink(kind, linkId, patch) {
      const { table, parent } = linkTable(kind)
      const row = pickFields(patch, LINK_FIELDS)
      const client = await db()
      return one(client.from(table).update(row).eq('id', linkId).select(`${LINK_SELECT}, ${parent}`), { invalid: BAD_LINK })
    },

    async removeLink(kind, linkId) {
      const { table, parent } = linkTable(kind)
      const client = await db()
      return one(client.from(table).delete().eq('id', linkId).select(`${LINK_SELECT}, ${parent}`))
    },

    // ── Saved views of a workspace table (the views engine's verbs) ──────────

    async listWorkspaceViews(tableKey) {
      checkTableKey(tableKey)
      const client = await db()
      return rows(client.from('workspace_table_views').select(VIEW_SELECT).eq('table_key', tableKey)
        .order('position').order('created_at'))
    },

    async addWorkspaceView(values) {
      const row = pickFields(values, VIEW_FIELDS)
      checkTableKey(row.table_key)
      const client = await db()
      return one(client.from('workspace_table_views').insert(row).select(VIEW_SELECT))
    },

    /**
     * Change a view's settings, name or place: written only while it still
     * holds `expectRevision` (and `expectName`, for an undone rename).
     * Answers `{ status: 'saved' | 'changed' | 'deleted' | 'filtered', row }`.
     */
    async updateWorkspaceView(viewId, patch, { expectRevision = null, expectName = null } = {}) {
      const row = pickFields(patch, ['name', 'config', 'position'])
      const client = await db()
      let q = client.from('workspace_table_views').update(row).eq('id', viewId)
      if (expectRevision != null) q = q.eq('revision', expectRevision)
      if (expectName != null) q = q.eq('name', expectName)
      const list = await rows(q.select(VIEW_SELECT))
      if (list.length > 0) return { status: 'saved', row: list[0] }
      return whyNotWritten(client, viewId, { expectRevision, expectName })
    },

    /** Answers `{ status: 'removed' | 'deleted' | 'changed' | 'filtered', row }`. */
    async deleteWorkspaceView(viewId, { expectRevision = null } = {}) {
      const client = await db()
      let q = client.from('workspace_table_views').delete().eq('id', viewId)
      if (expectRevision != null) q = q.eq('revision', expectRevision)
      const list = await rows(q.select('id'))
      if (list.length > 0) return { status: 'removed' }
      return whyNotWritten(client, viewId, { expectRevision })
    },

    /** The named views first, in that order; the rows that moved come back. */
    async reorderWorkspaceViews(tableKey, ids) {
      checkTableKey(tableKey)
      const data = await rpc('reorder_workspace_table_views', { p_table_key: tableKey, p_ids: ids })
      return Array.isArray(data) ? data : []
    },

    // ── Live: ids only; on an event, read again ──────────────────────────────

    /**
     * Follow the company's pipeline topic. `onEvent({ table, op, id, clientId,
     * projectId })` for each change; answers the function that stops.
     */
    subscribePipeline(workspaceId, onEvent) {
      if (!workspaceId || typeof onEvent !== 'function') return () => {}
      // One channel per company for every listener: two joins of one topic
      // on one socket close each other. The last listener to stop closes it.
      let entry = channels.get(workspaceId)
      if (!entry) {
        entry = { listeners: new Set(), close: null }
        channels.set(workspaceId, entry)
        const shared = entry
        // One listener's failure is its own: the others still hear the event.
        entry.close = openChannel(workspaceId, (event) => { for (const l of [...shared.listeners]) { try { l(event) } catch { /* its own */ } } })
      }
      // Each subscription its own slot: one function subscribed twice is two.
      const listener = (event) => onEvent(event)
      entry.listeners.add(listener)
      const mine = entry
      return () => {
        mine.listeners.delete(listener)
        if (mine.listeners.size === 0 && channels.get(workspaceId) === mine) {
          channels.delete(workspaceId)
          mine.close?.()
        }
      }
    },
  }
}

/** The method names every data module answers to (the fake's too). */
export const PIPELINE_DATA_METHODS = Object.freeze([
  'canOpenPipeline', 'canAccessProjectDeal', 'listMyManagerSeats',
  'listClients', 'createClient', 'updateClient', 'trashClient', 'restoreClient', 'listTrashedClients', 'clientsFromProjectNames',
  'getProjectSales', 'listProjectStages', 'listClientProjects', 'countClientProjects', 'setProjectClient', 'setProjectStage',
  'getDeal', 'listDealsFor', 'listPipelineDeals', 'saveDeal',
  'listPayments', 'listPaymentsFor', 'addPayment', 'updatePayment', 'removePayment',
  'listLinks', 'addLink', 'updateLink', 'removeLink',
  'listWorkspaceViews', 'addWorkspaceView', 'updateWorkspaceView', 'deleteWorkspaceView', 'reorderWorkspaceViews',
  'subscribePipeline',
])

/** The methods that read or write money: asked for only after the money gate said yes. */
export const MONEY_METHODS = Object.freeze([
  'getDeal', 'listDealsFor', 'listPipelineDeals', 'saveDeal',
  'listPayments', 'listPaymentsFor', 'addPayment', 'updatePayment', 'removePayment',
])
