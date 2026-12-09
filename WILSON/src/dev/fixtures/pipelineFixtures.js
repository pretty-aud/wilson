// =============================================================================
// pipelineFixtures.js — the Pipeline's data in the dev fixtures (the
// assistant's track, build 3): ONE made-up dataset for every screen of the
// track, and an in-memory stand-in for every call of
// src/pipeline/data/pipelineData.js, answering as the database's rules would
// for the fixture person. Nothing leaves the page; edits last until reload.
//
// The dataset (the other builds read it; they add nothing to it without
// telling build 3): four clients (Acme, Billboard, Zenith and the fixture's
// own Harbourlight Film Fund), seven projects with a stage over the five
// stages plus one with none, deals (one over its bid, award chances on the
// open bids), payments in two currencies (one overdue, one invoiced and not
// paid, paid ones), links, a saved view, the person's reminders this week
// (one done), the assistant's next steps for one project, a last-change time
// per project (one quiet), a project with no team, and one Salt Hours asset
// assigned to someone.
//
// The rules (0139, 0141, 0143's meaning): the Pipeline opens for an admin, a
// company manager, or anyone holding a manager seat on a live project; a
// project's money (its deal, payments, client and stage, links' writes) is
// an admin's or its manager's; a client is seen by an admin, by whoever made
// it, or by the manager of one of its projects; admins and company managers
// add clients and save views; only admins trash and restore.
//
// Seats follow the variant (store.js): the default admin manages two of the
// new projects; `?fixtures=manager` manages one (so its partial view shows);
// `?fixtures=member` and `?fixtures=reviewer` manage none.
// =============================================================================

import {
  pipelineError, refusedError, DUPLICATE_NEW_CLIENT_WORDS, DUPLICATE_CLIENT_WORDS,
} from '../../pipeline/data/errors'

// The database's own sentences (0141's guard; the trash function's refusal).
const GUARD_WORDS = 'Only an admin of the company or this project\'s manager may change its client or stage.'
const TRASH_WORDS = 'Only an admin of the company can put a client in the Trash.'
const RESTORE_WORDS = 'Only an admin of the company can take a client out of the Trash.'
const LINK_WORDS = 'That client cannot be linked to this project.'
const RLS = (table) => ({ code: '42501', message: `new row violates row-level security policy for table "${table}"` })

const DAY = 86_400_000
const STAGES = ['discovery', 'bidding', 'active', 'delivered', 'cancelled']
const fold = (s) => String(s ?? '').trim().toLowerCase()
const copy = (v) => (v == null ? v : JSON.parse(JSON.stringify(v)))

// The dataset's own ids, in the fixtures' shape (f1c70000-<kind>-4000-8000-n).
const pid = (kind, n) => `f1c70000-${kind}-4000-8000-${String(n).padStart(12, '0')}`
export const PIPELINE_IDS = Object.freeze({
  clients: Object.freeze({ harbourlight: pid('0101', 1), acme: pid('0101', 2), billboard: pid('0101', 3), zenith: pid('0101', 4) }),
  projects: Object.freeze({
    acmeLaunch: pid('0003', 101), acmeStorefront: pid('0003', 102), billboardTeaser: pid('0003', 103),
    billboardRebrand: pid('0003', 104), zenithDocumentary: pid('0003', 105), zenithCutdowns: pid('0003', 106),
    studioReel: pid('0003', 107),
  }),
})
const C = PIPELINE_IDS.clients
const P = PIPELINE_IDS.projects

/**
 * The dataset's people and projects in the shared fixture store: the seven new
 * projects (with their seats; the Billboard teaser has none), Salt Hours'
 * client and stage, the person's seats by variant, the last change per
 * project, and one Salt Hours asset assigned to someone. Call after the
 * variant has set the person's role and Salt Hours seat.
 */
export function seedPipelineWorld(store, { userId, variant = null, saltHoursId, workspaceId, nowMs = Date.now() }) {
  const ago = (days) => new Date(nowMs - days * DAY).toISOString()
  const others = store.members.filter((m) => m.user_id !== userId)
  const theo = others.find((m) => m.app_role === 'manager') || others[0]
  const kenji = others.filter((m) => m.app_role === 'manager')[1] || theo
  const crew = others.filter((m) => m.app_role === 'user')
  const base = { workspace_id: workspaceId, status: 'active', is_private: false, personal_owner_id: null, deleted_at: null, budget_total: null, created_by: theo?.user_id ?? userId }
  const projects = [
    { id: P.acmeLaunch, title: 'Acme spring launch', client_id: C.acme, client_name: 'Acme', sales_stage: 'discovery', budget_currency: 'USD', start_date: ago(-30).slice(0, 10), end_date: ago(-120).slice(0, 10), project_type: 'commercial', created_at: ago(12), last_change_at: ago(1) },
    { id: P.acmeStorefront, title: 'Acme storefront film', client_id: C.acme, client_name: 'Acme', sales_stage: 'bidding', budget_currency: 'USD', start_date: ago(-14).slice(0, 10), end_date: ago(-75).slice(0, 10), project_type: 'commercial', created_at: ago(25), last_change_at: ago(2) },
    { id: P.billboardTeaser, title: 'Billboard teaser', client_id: C.billboard, client_name: 'Billboard', sales_stage: 'bidding', budget_currency: 'USD', start_date: ago(-21).slice(0, 10), end_date: ago(-50).slice(0, 10), project_type: 'social', created_at: ago(9), last_change_at: ago(4) },
    { id: P.billboardRebrand, title: 'Billboard rebrand', client_id: C.billboard, client_name: 'Billboard', sales_stage: 'active', budget_currency: 'USD', start_date: ago(60).slice(0, 10), end_date: ago(-40).slice(0, 10), project_type: 'branding', created_at: ago(70), last_change_at: ago(27) },
    { id: P.zenithDocumentary, title: 'Zenith documentary', client_id: C.zenith, client_name: 'Zenith', sales_stage: 'delivered', budget_currency: 'EUR', start_date: ago(200).slice(0, 10), end_date: ago(20).slice(0, 10), project_type: 'documentary', created_at: ago(220), last_change_at: ago(6) },
    { id: P.zenithCutdowns, title: 'Zenith social cutdowns', client_id: C.zenith, client_name: 'Zenith', sales_stage: 'cancelled', budget_currency: 'EUR', start_date: ago(40).slice(0, 10), end_date: ago(10).slice(0, 10), project_type: 'social', created_at: ago(45), last_change_at: ago(15) },
    { id: P.studioReel, title: 'Studio reel', client_id: null, client_name: null, sales_stage: null, budget_currency: 'USD', start_date: ago(90).slice(0, 10), end_date: ago(-90).slice(0, 10), project_type: 'internal', created_at: ago(100), last_change_at: ago(8) },
  ].map((p) => ({ ...base, ...p, updated_at: p.last_change_at, updated_by: p.created_by }))
  for (const p of projects) if (!store.projects.some((x) => x.id === p.id)) store.projects.push(p)

  const salt = store.projects.find((p) => p.id === saltHoursId)
  if (salt) Object.assign(salt, { client_id: C.harbourlight, client_name: 'Harbourlight Film Fund', sales_stage: 'active', last_change_at: ago(0) })

  const seat = (project_id, user_id, project_role, project_title) => store.projectMembers.push({
    project_id, user_id, workspace_id: workspaceId, project_role, project_title,
    created_at: ago(30), created_by: theo?.user_id ?? userId, updated_at: ago(30), updated_by: theo?.user_id ?? userId,
  })
  // Everyone else's seats (the Billboard teaser has no team at all).
  if (theo) { seat(P.acmeStorefront, theo.user_id, 'manager', 'Director'); seat(P.billboardRebrand, theo.user_id, 'manager', 'Director') }
  if (kenji) { seat(P.zenithDocumentary, kenji.user_id, 'manager', 'Producer'); seat(P.zenithCutdowns, kenji.user_id, 'manager', 'Producer') }
  if (crew[0]) { seat(P.acmeLaunch, crew[0].user_id, 'member', 'Director of Photography'); seat(P.studioReel, crew[0].user_id, 'manager', 'Editor') }
  if (crew[1]) seat(P.acmeStorefront, crew[1].user_id, 'member', 'Production Designer')
  // The person's own seats, by variant (the admin's in every other variant).
  const lesser = variant === 'manager' || variant === 'member' || variant === 'reviewer'
  if (!lesser) { seat(P.acmeLaunch, userId, 'manager', 'Producer'); seat(P.zenithDocumentary, userId, 'manager', 'Executive producer') }
  if (variant === 'manager') seat(P.acmeLaunch, userId, 'manager', 'Producer')
  if (variant === 'member') seat(P.acmeLaunch, userId, 'member', 'Producer')

  // "Assigned to" (build 6): one Salt Hours asset, to an active member.
  const asset = store.assets?.find((a) => a.project_id === saltHoursId && !a.deleted_at)
  if (asset && crew[0]) asset.assignee_id = crew[0].user_id
  return { projects: projects.map((p) => p.id) }
}

/** The dataset's rows (clients, deals, payments, links, views, reminders, next steps), dated from `nowMs`. */
export function pipelineDataset({ userId, saltHoursId, workspaceId, madeBy = userId, nowMs = Date.now() }) {
  const ago = (days) => new Date(nowMs - days * DAY).toISOString()
  const date = (days) => ago(days).slice(0, 10)
  const client = (id, name, industry, poc_name, website, hq_location, timezone, days) => ({
    id, workspace_id: workspaceId, name, industry, website, poc_name, poc_email: poc_name ? `${fold(poc_name)}@${fold(name).replace(/[^a-z]+/g, '')}.example` : null,
    hq_location, timezone, created_at: ago(days), created_by: madeBy, updated_at: ago(days), updated_by: madeBy, deleted_at: null,
  })
  const deal = (n, project_id, bid_budget, actual_budget, award_chance) => ({ id: pid('0102', n), project_id, bid_budget, actual_budget, award_chance })
  const pay = (n, project_id, label, amount, due, invoiced_on, paid_on, sort_order) => ({ id: pid('0103', n), project_id, label, amount, due, invoiced_on, paid_on, sort_order })
  const link = (n, parent, parentId, label, url) => ({ id: pid('0104', n), [parent]: parentId, label, url, sort_order: n })
  return {
    clients: [
      client(C.harbourlight, 'Harbourlight Film Fund', 'Film fund', 'Dana', null, 'Wellington', 'Pacific/Auckland', 120),
      client(C.acme, 'Acme', 'Retail', 'Sam', 'https://acme.example', 'Chicago', 'America/Chicago', 40),
      client(C.billboard, 'Billboard', 'Media', 'Lee', 'https://billboard.example', 'London', 'Europe/London', 80),
      client(C.zenith, 'Zenith', 'Automotive', 'Kim', 'https://zenith.example', 'Berlin', 'Europe/Berlin', 230),
    ],
    trashed: [],
    deals: [
      deal(1, saltHoursId, 186000, 192500, null),
      deal(2, P.acmeLaunch, 45000, null, 30),
      deal(3, P.acmeStorefront, 120000, null, 60),
      deal(4, P.billboardTeaser, 30000, null, 50),
      deal(5, P.billboardRebrand, 90000, 41000, null),
      deal(6, P.zenithDocumentary, 210000, 198000, null),
      deal(7, P.zenithCutdowns, 15000, null, null),
    ],
    payments: [
      pay(1, saltHoursId, 'Deposit', 55800, date(70), date(75), date(65), 0),
      pay(2, saltHoursId, 'Principal photography', 74400, date(-5), date(10), null, 1),
      pay(3, saltHoursId, 'Delivery', 55800, date(12), null, null, 2),
      pay(4, P.billboardRebrand, 'Deposit', 27000, date(50), date(55), date(48), 0),
      pay(5, P.zenithDocumentary, 'Deposit', 63000, date(190), date(195), date(185), 0),
      pay(6, P.zenithDocumentary, 'Final', 147000, date(-20), date(15), null, 1),
    ],
    clientLinks: [link(1, 'client_id', C.acme, 'Brand guide', 'https://acme.example/brand')],
    projectLinks: [
      link(2, 'project_id', saltHoursId, 'Treatment', 'https://docs.example/salt-hours/treatment'),
      link(3, 'project_id', P.acmeStorefront, 'Brief', 'https://docs.example/acme/storefront-brief'),
    ],
    views: [{
      id: pid('0105', 1), workspace_id: workspaceId, table_key: 'clients', name: 'By industry', position: 0,
      config: { sorts: [{ field: 'industry', dir: 'asc' }], filters: [], fields: [], leading: [], group: null },
      revision: 1, revised_by: userId, created_at: ago(20), created_by: userId, updated_at: ago(20), updated_by: userId,
    }],
    // A reminder is about a project or a client, never both (0146's reminders_one_subject_chk).
    // The first is due three hours ago and not done, so the pet shows it (build 8).
    reminders: [
      { id: pid('0106', 1), workspace_id: workspaceId, user_id: userId, body: 'Call Sam at Acme about the storefront bid', due_at: new Date(nowMs - 3 * 3_600_000).toISOString(), done_at: null, project_id: P.acmeStorefront, client_id: null, created_at: ago(3) },
      { id: pid('0106', 2), workspace_id: workspaceId, user_id: userId, body: 'Send Zenith the final invoice', due_at: ago(-3), done_at: null, project_id: null, client_id: C.zenith, created_at: ago(5) },
      { id: pid('0106', 3), workspace_id: workspaceId, user_id: userId, body: 'Check the Billboard teaser brief with Lee', due_at: ago(1), done_at: ago(1), project_id: P.billboardTeaser, client_id: null, created_at: ago(6) },
    ],
    nextSteps: [{
      project_id: saltHoursId, workspace_id: workspaceId, written_at: ago(2),
      items: [{ text: 'Send Dana at Harbourlight the revised shooting schedule.' }, { text: 'Confirm the second camera for the night shoot.' }, { text: 'Invoice the principal photography payment; it falls due this week.' }],
    }],
  }
}

/**
 * The stand-in: every call of the cloud module, over the shared store's
 * projects and seats and the dataset's rows. `api` is what the screens call;
 * the rest is for the other builds' stand-ins (the gates, the rows, the live
 * signal), so no rule is written twice.
 */
export function createPipelineFixtures({ store, userId, appRole, workspaceId, saltHoursId, nowMs = Date.now() }) {
  // The clients were made by a teammate, so a company manager sees only the
  // ones of the projects they manage (or that they make themselves).
  const madeBy = store.members.find((m) => m.user_id !== userId && m.app_role !== 'user')?.user_id ?? userId
  const w = pipelineDataset({ userId, saltHoursId, workspaceId, madeBy, nowMs })
  const isAdmin = appRole === 'admin'
  const isCompanyManager = appRole === 'manager'
  const stamp = () => new Date().toISOString()
  let serial = 1000
  const newId = (kind) => pid(kind, ++serial)

  // ── The rules, once ─────────────────────────────────────────────────────────
  const liveProjects = () => store.projects.filter((p) => !p.deleted_at && !p.personal_owner_id)
  const projectOf = (id) => liveProjects().find((p) => p.id === id) || null
  const seatOf = (projectId) => store.projectMembers.find((m) => m.project_id === projectId && m.user_id === userId)?.project_role ?? null
  const visibleProject = (p) => !!p && (!p.is_private || isAdmin || seatOf(p.id) != null)
  const projects = () => liveProjects().filter(visibleProject)
  const managedIds = () => liveProjects().filter((p) => seatOf(p.id) === 'manager').map((p) => p.id)
  const mayAccessProjectMoney = (projectId) => !!projectOf(projectId) && (isAdmin || seatOf(projectId) === 'manager')
  const canOpenPipeline = () => isAdmin || isCompanyManager || managedIds().length > 0
  const clientManagedByMe = (clientId) => liveProjects().some((p) => p.client_id === clientId && seatOf(p.id) === 'manager')
  const maySeeClient = (c) => !!c && !c.deleted_at && (isAdmin || c.created_by === userId || clientManagedByMe(c.id))
  const mayWriteClient = (c) => maySeeClient(c) && (isAdmin || isCompanyManager || c.created_by === userId || clientManagedByMe(c.id))
  const clientOf = (id) => w.clients.find((c) => c.id === id) || null
  // 0146's reminders rule: a person reads their own reminders whose project
  // they can open and whose client they can see. The other builds read this array.
  w.reminders = w.reminders.filter((r) => (r.project_id == null || visibleProject(projectOf(r.project_id))) && (r.client_id == null || maySeeClient(clientOf(r.client_id))))
  const sales = (p) => ({ id: p.id, title: p.title, status: p.status, client_id: p.client_id ?? null, client_name: p.client_name ?? null, sales_stage: p.sales_stage ?? null, budget_currency: p.budget_currency || 'USD', start_date: p.start_date ?? null, end_date: p.end_date ?? null, updated_at: p.updated_at ?? null, budget_margin_pct: p.budget_margin_pct ?? null, budget_contingency_pct: p.budget_contingency_pct ?? null, budget_agency_enabled: p.budget_agency_enabled ?? null, budget_agency_pct: p.budget_agency_pct ?? null })
  const linkList = (kind) => (kind === 'client' ? { list: w.clientLinks, parent: 'client_id' } : kind === 'project' ? { list: w.projectLinks, parent: 'project_id' } : null)
  const mayReadParent = (kind, id) => (kind === 'client' ? maySeeClient(clientOf(id)) : visibleProject(projectOf(id)))
  const mayWriteParent = (kind, id) => (kind === 'client' ? mayWriteClient(clientOf(id)) : mayAccessProjectMoney(id))
  const takenName = (name, exceptId = null) => w.clients.some((c) => !c.deleted_at && c.id !== exceptId && fold(c.name) === fold(name))
  const pick = (values, keys) => Object.fromEntries(Object.entries(values || {}).filter(([k]) => keys.includes(k)))

  // ── The live signal: ids only, as the topic carries them, a beat later ─────
  const listeners = new Set()
  const emit = (table, op, row) => {
    const event = { table, op, id: row?.id ?? null, clientId: row?.client_id ?? null, projectId: row?.project_id ?? null }
    queueMicrotask(() => { for (const l of [...listeners]) l(event) })
  }
  const touch = (projectId) => { const p = projectOf(projectId); if (p) { p.last_change_at = stamp(); p.updated_at = p.last_change_at } }

  function ensureDeal(projectId) {
    let d = w.deals.find((x) => x.project_id === projectId)
    if (!d) { d = { id: newId('0102'), project_id: projectId, bid_budget: null, actual_budget: null, award_chance: null }; w.deals.push(d); emit('project_deals', 'INSERT', d) }
    return d
  }

  const api = {
    async canOpenPipeline() { return canOpenPipeline() },
    async canAccessProjectDeal(projectId) { return mayAccessProjectMoney(projectId) },
    async listMyManagerSeats(userIdAsked, workspaceIdAsked) {
      if (!userIdAsked || !workspaceIdAsked || userIdAsked !== userId) return []
      return managedIds()
    },

    async listClients() {
      return copy(w.clients.filter(maySeeClient).sort((a, b) => fold(a.name).localeCompare(fold(b.name))))
    },
    async createClient(values) {
      const row = pick(values, ['id', 'name', 'industry', 'website', 'poc_name', 'poc_email', 'hq_location', 'timezone'])
      row.name = String(row.name ?? '').trim()
      if (!isAdmin && !isCompanyManager) throw pipelineError(RLS('clients'))
      if (takenName(row.name)) throw pipelineError({ code: '23505', message: 'duplicate key value violates unique constraint "clients_workspace_name_uniq"' }, { duplicate: DUPLICATE_NEW_CLIENT_WORDS })
      const at = stamp()
      const c = { industry: null, website: null, poc_name: null, poc_email: null, hq_location: null, timezone: null, ...row, id: row.id || newId('0101'), workspace_id: workspaceId, created_at: at, created_by: userId, updated_at: at, updated_by: userId, deleted_at: null }
      w.clients.push(c)
      emit('clients', 'INSERT', c)
      return copy(c)
    },
    async updateClient(clientId, patch) {
      const row = pick(patch, ['name', 'industry', 'website', 'poc_name', 'poc_email', 'hq_location', 'timezone'])
      if ('name' in row) row.name = String(row.name ?? '').trim()
      const c = clientOf(clientId)
      if (!mayWriteClient(c)) throw refusedError()
      if ('name' in row && takenName(row.name, clientId)) throw pipelineError({ code: '23505', message: 'duplicate key' }, { duplicate: DUPLICATE_CLIENT_WORDS })
      Object.assign(c, row, { updated_at: stamp(), updated_by: userId })
      emit('clients', 'UPDATE', c)
      return copy(c)
    },
    async trashClient(clientId) {
      if (!isAdmin) throw pipelineError({ code: '42501', message: TRASH_WORDS })
      const c = clientOf(clientId)
      if (!c || c.deleted_at) throw pipelineError({ code: '22023', message: 'That client is not in the company, or is already in the Trash.' })
      c.deleted_at = stamp()
      w.trashed.push({ id: c.id, name: c.name, deleted_at: c.deleted_at, deleted_by: userId })
      emit('clients', 'UPDATE', c)
    },
    async restoreClient(clientId) {
      if (!isAdmin) throw pipelineError({ code: '42501', message: RESTORE_WORDS })
      const c = clientOf(clientId)
      if (!c || !c.deleted_at) throw pipelineError({ code: '22023', message: 'That client is not in the company\'s Trash.' })
      if (takenName(c.name, c.id)) throw pipelineError({ code: '23505', message: 'duplicate key' }, { duplicate: 'A live client already has this name: rename one of them first.' })
      c.deleted_at = null
      w.trashed = w.trashed.filter((t) => t.id !== clientId)
      emit('clients', 'UPDATE', c)
    },
    async listTrashedClients() { return isAdmin ? copy(w.trashed) : [] },
    async clientsFromProjectNames() {
      if (!isAdmin) throw pipelineError({ code: '42501', message: "Only an admin of the company can make client records from the projects' names." })
      // 0141's clients_from_project_names: the company's live shared projects
      // (never a private one) with a typed name and no client. Per name, any
      // capitals, spaces trimmed: the live client of that name, else one made
      // with the spelling most of them use (ties: the first in order; none for
      // a name too long or with a control character). Then the projects whose
      // typed name is exactly that client's are linked; every name still
      // unlinked is listed to link by hand, in order.
      const open = () => liveProjects().filter((p) => !p.is_private && !p.client_id && String(p.client_name ?? '').trim())
      const inOrder = (a, b) => (a < b ? -1 : a > b ? 1 : 0)
      const groups = new Map()
      for (const p of open()) {
        const spelling = String(p.client_name).trim()
        const g = groups.get(spelling.toLowerCase()) || new Map()
        g.set(spelling, (g.get(spelling) || 0) + 1)
        groups.set(spelling.toLowerCase(), g)
      }
      let created = 0
      let linked = 0
      for (const k of [...groups.keys()].sort(inOrder)) {
        let c = w.clients.find((x) => !x.deleted_at && String(x.name).trim().toLowerCase() === k)
        if (!c) {
          const [spelling] = [...groups.get(k)].sort((a, b) => b[1] - a[1] || inOrder(a[0], b[0]))[0]
          if (spelling.length > 200 || [...spelling].some((ch) => ch.charCodeAt(0) < 32 || ch.charCodeAt(0) === 127)) continue
          c = clientOf((await api.createClient({ name: spelling })).id)
          created += 1
        }
        for (const p of open()) if (p.client_name === c.name) { p.client_id = c.id; linked += 1 }
      }
      const left = new Map()
      for (const p of open()) left.set(p.client_name, (left.get(p.client_name) || 0) + 1)
      return { created, linked, toLinkByHand: [...left].sort((a, b) => inOrder(a[0], b[0])).map(([name, projects]) => ({ name, projects })) }
    },

    async getProjectSales(projectId) { const p = projectOf(projectId); return visibleProject(p) ? copy(sales(p)) : null },
    async listClientProjects(clientId, onlyIds) {
      const kept = (p) => !Array.isArray(onlyIds) || onlyIds.includes(p.id)
      return copy(projects().filter((p) => p.client_id === clientId && kept(p)).map(sales).sort((a, b) => fold(a.title).localeCompare(fold(b.title))))
    },
    async listProjectStages() {
      const out = {}
      for (const p of projects()) out[p.id] = { sales_stage: p.sales_stage ?? null, client_id: p.client_id ?? null, client_name: p.client_name ?? null }
      return out
    },
    async countClientProjects(onlyIds) {
      const counts = {}
      for (const p of projects()) if (p.client_id && (!Array.isArray(onlyIds) || onlyIds.includes(p.id))) counts[p.client_id] = (counts[p.client_id] || 0) + 1
      return counts
    },
    async setProjectClient(projectId, clientId) {
      const p = projectOf(projectId)
      if (!visibleProject(p)) throw refusedError()
      if (!mayAccessProjectMoney(projectId)) throw pipelineError({ code: '42501', message: GUARD_WORDS })
      const c = clientId ? clientOf(clientId) : null
      // 0141's guard: a client this person cannot see, or one in the Trash.
      if (clientId && !maySeeClient(c)) throw pipelineError({ code: '42501', message: LINK_WORDS })
      p.client_id = c ? c.id : null
      if (c) p.client_name = c.name
      touch(projectId)
      return copy(sales(p))
    },
    async setProjectStage(projectId, stage) {
      if (stage != null && !STAGES.includes(stage)) throw new Error(`${stage} is not a stage.`)
      const p = projectOf(projectId)
      if (!visibleProject(p)) throw refusedError()
      if (!mayAccessProjectMoney(projectId)) throw pipelineError({ code: '42501', message: GUARD_WORDS })
      p.sales_stage = stage ?? null
      // 0143: a project given a stage gets its (empty) deal row.
      if (stage) ensureDeal(projectId)
      touch(projectId)
      return copy(sales(p))
    },

    async getDeal(projectId) { return mayAccessProjectMoney(projectId) ? copy(w.deals.find((d) => d.project_id === projectId) || null) : null },
    async listDealsFor(projectIds) { return copy(w.deals.filter((d) => (projectIds || []).includes(d.project_id) && mayAccessProjectMoney(d.project_id))) },
    async listPipelineDeals() {
      return copy(w.deals.filter((d) => mayAccessProjectMoney(d.project_id) && projectOf(d.project_id)?.sales_stage).map((d) => {
        const p = projectOf(d.project_id)
        return { ...d, projects: { id: p.id, title: p.title, status: p.status, sales_stage: p.sales_stage, client_id: p.client_id ?? null, client_name: p.client_name ?? null, budget_currency: p.budget_currency || 'USD', start_date: p.start_date ?? null, end_date: p.end_date ?? null, project_type: p.project_type ?? null, created_at: p.created_at ?? null } }
      }))
    },
    async saveDeal(projectId, patch) {
      const figures = pick(patch, ['bid_budget', 'actual_budget', 'award_chance'])
      if (!mayAccessProjectMoney(projectId)) throw pipelineError(RLS('project_deals'))
      const d = ensureDeal(projectId)
      Object.assign(d, figures)
      emit('project_deals', 'UPDATE', d)
      touch(projectId)
      return copy(d)
    },

    async listPayments(projectId) { return mayAccessProjectMoney(projectId) ? copy(w.payments.filter((x) => x.project_id === projectId).sort((a, b) => (a.sort_order ?? 0) - (b.sort_order ?? 0))) : [] },
    async listPaymentsFor(projectIds) { return copy(w.payments.filter((x) => (projectIds || []).includes(x.project_id) && mayAccessProjectMoney(x.project_id))) },
    async addPayment(projectId, values) {
      if (!mayAccessProjectMoney(projectId)) throw pipelineError(RLS('project_payments'))
      const row = { label: '', amount: 0, due: null, invoiced_on: null, paid_on: null, sort_order: 0, ...pick(values, ['id', 'label', 'amount', 'due', 'invoiced_on', 'paid_on', 'sort_order']), project_id: projectId }
      row.id = row.id || newId('0103')
      if (w.payments.some((x) => x.id === row.id)) throw pipelineError({ code: '23505', message: 'duplicate key' })
      w.payments.push(row)
      emit('project_payments', 'INSERT', row)
      touch(projectId)
      return copy(row)
    },
    async updatePayment(paymentId, patch) {
      const row = w.payments.find((x) => x.id === paymentId)
      if (!row || !mayAccessProjectMoney(row.project_id)) throw refusedError()
      Object.assign(row, pick(patch, ['label', 'amount', 'due', 'invoiced_on', 'paid_on', 'sort_order']))
      emit('project_payments', 'UPDATE', row)
      touch(row.project_id)
      return copy(row)
    },
    async removePayment(paymentId) {
      const row = w.payments.find((x) => x.id === paymentId)
      if (!row || !mayAccessProjectMoney(row.project_id)) throw refusedError()
      w.payments = w.payments.filter((x) => x.id !== paymentId)
      emit('project_payments', 'DELETE', row)
      touch(row.project_id)
      return copy(row)
    },

    async listLinks(kind, parentId) {
      const t = linkList(kind)
      if (!t) throw new Error(`${kind} has no links.`)
      return mayReadParent(kind, parentId) ? copy(t.list.filter((l) => l[t.parent] === parentId).sort((a, b) => (a.sort_order ?? 0) - (b.sort_order ?? 0))) : []
    },
    async addLink(kind, parentId, values) {
      const t = linkList(kind)
      if (!t) throw new Error(`${kind} has no links.`)
      if (!mayWriteParent(kind, parentId)) throw pipelineError(RLS(`${kind}_links`))
      const row = { label: '', url: '', sort_order: 0, ...pick(values, ['id', 'label', 'url', 'sort_order']), [t.parent]: parentId }
      if (!/^https?:\/\//i.test(row.url)) throw pipelineError({ code: '23514', message: 'check' }, { invalid: 'A link\'s address must start with http:// or https://.' })
      row.id = row.id || newId('0104')
      t.list.push(row)
      emit(`${kind}_links`, 'INSERT', row)
      return copy(row)
    },
    async updateLink(kind, linkId, patch) {
      const t = linkList(kind)
      if (!t) throw new Error(`${kind} has no links.`)
      const row = t.list.find((l) => l.id === linkId)
      if (!row || !mayWriteParent(kind, row[t.parent])) throw refusedError()
      const next = pick(patch, ['label', 'url', 'sort_order'])
      if ('url' in next && !/^https?:\/\//i.test(next.url)) throw pipelineError({ code: '23514', message: 'check' }, { invalid: 'A link\'s address must start with http:// or https://.' })
      Object.assign(row, next)
      emit(`${kind}_links`, 'UPDATE', row)
      return copy(row)
    },
    async removeLink(kind, linkId) {
      const t = linkList(kind)
      if (!t) throw new Error(`${kind} has no links.`)
      const row = t.list.find((l) => l.id === linkId)
      if (!row || !mayWriteParent(kind, row[t.parent])) throw refusedError()
      t.list.splice(t.list.indexOf(row), 1)
      emit(`${kind}_links`, 'DELETE', row)
      return copy(row)
    },

    async listWorkspaceViews(tableKey) {
      if (!canOpenPipeline()) return []
      return copy(w.views.filter((v) => v.table_key === tableKey).sort((a, b) => a.position - b.position || String(a.created_at).localeCompare(String(b.created_at))))
    },
    async addWorkspaceView(values) {
      if (!isAdmin && !isCompanyManager) throw pipelineError(RLS('workspace_table_views'))
      const at = stamp()
      const row = { ...pick(values, ['id', 'table_key', 'name', 'position', 'config']), workspace_id: workspaceId, revision: 1, revised_by: userId, created_at: at, created_by: userId, updated_at: at, updated_by: userId }
      row.id = row.id || newId('0105')
      w.views.push(row)
      emit('workspace_table_views', 'INSERT', row)
      return copy(row)
    },
    async updateWorkspaceView(viewId, patch, { expectRevision = null, expectName = null } = {}) {
      const row = w.views.find((v) => v.id === viewId)
      if (!row) return { status: 'deleted' }
      if (expectRevision != null && Number(row.revision) !== Number(expectRevision)) return { status: 'changed', row: copy(row) }
      if (expectName != null && row.name !== expectName) return { status: 'changed', row: copy(row) }
      if (!isAdmin && !isCompanyManager) return { status: 'filtered', row: copy(row) }
      Object.assign(row, pick(patch, ['name', 'config', 'position']), { revision: Number(row.revision) + 1, revised_by: userId, updated_at: stamp(), updated_by: userId })
      emit('workspace_table_views', 'UPDATE', row)
      return { status: 'saved', row: copy(row) }
    },
    async deleteWorkspaceView(viewId, { expectRevision = null } = {}) {
      const row = w.views.find((v) => v.id === viewId)
      if (!row) return { status: 'deleted' }
      if (expectRevision != null && Number(row.revision) !== Number(expectRevision)) return { status: 'changed', row: copy(row) }
      if (!isAdmin && !isCompanyManager) return { status: 'filtered', row: copy(row) }
      w.views = w.views.filter((v) => v.id !== viewId)
      emit('workspace_table_views', 'DELETE', row)
      return { status: 'removed' }
    },
    async reorderWorkspaceViews(tableKey, ids) {
      if (!isAdmin && !isCompanyManager) throw pipelineError(RLS('workspace_table_views'))
      const mine = w.views.filter((v) => v.table_key === tableKey)
      const order = [...ids.filter((id) => mine.some((v) => v.id === id)), ...mine.map((v) => v.id).filter((id) => !ids.includes(id))]
      const moved = []
      order.forEach((id, position) => {
        const v = mine.find((x) => x.id === id)
        if (v.position !== position) { v.position = position; v.revision = Number(v.revision) + 1; moved.push(v); emit('workspace_table_views', 'UPDATE', v) }
      })
      return copy(moved)
    },

    subscribePipeline(workspaceIdAsked, onEvent) {
      const l = (event) => onEvent(event)
      listeners.add(l)
      return () => { listeners.delete(l) }
    },
  }

  return {
    api,
    /** The rows, for the other builds' stand-ins (reminders, next steps, last change). */
    world: w,
    /** The rules, for the other builds' stand-ins: never written twice. */
    mayAccessProjectMoney,
    maySeeClient: (clientId) => maySeeClient(clientOf(clientId)),
    canOpenPipeline,
    projects,
    /** A change on the pipeline topic (ids only), as the database broadcasts it. */
    emit,
  }
}
