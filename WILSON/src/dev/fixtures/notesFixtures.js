// =============================================================================
// notesFixtures.js — the notes pages in the dev fixtures (the assistant's
// track, build 5): the in-memory store (src/pipeline/notes/memoryNotesApi.js)
// that the notes screens read while the fixtures are on. Seeded so every tab
// has something to show: the fixture project's Notes, AI memory and another
// person's own page (for an admin's "Whose notes"), the company page, and,
// from the Pipeline's dataset (pipelineFixtures.js), a client's pages (Acme),
// a delivered project's (Zenith documentary), a seated person's own page on
// the Acme spring launch, and history rows of every kind the History tabs
// list, each with one of the ways a change is made, each by a person the
// rules let make it. Every other page is empty.
//
// Who may read what is the Pipeline's own rule, read from its stand-in
// (`pipeline`, never written twice): a project's notes, its deal and its
// money rows of history for its money audience (an admin sees every project
// but another person's own space); a live client's Notes for an admin or the
// manager of one of its live projects; its AI memory for admins. A revert is
// refused in words here: nothing is taken back in the Pipeline's store.
// =============================================================================

import { createMemoryNotesApi } from '../../pipeline/notes/memoryNotesApi'
import { PIPELINE_IDS } from './pipelineFixtures'

const MINUTE = 60_000
const P = PIPELINE_IDS.projects
const C = PIPELINE_IDS.clients
const REVERT_WORDS = 'On the dev fixtures a change is not taken back: nothing was changed.'

export function createNotesFixtures({ userId, appRole, projectId, workspaceId, members = [], seats = [], projects = [], pipeline = null, nowMs = Date.now() }) {
  // Dated from now, as the Pipeline's own rows are.
  const at = (minutesAgo) => new Date(nowMs - minutesAgo * MINUTE).toISOString()
  const isAdmin = appRole === 'admin'
  const person = (id) => (id ? members.find((m) => m.user_id === id) ?? null : null)
  const seatOn = (id) => seats.find((s) => s.project_id === id && s.user_id === userId)?.project_role ?? null
  // An admin sees every project of the company but another person's own space.
  const adminSees = (id) => {
    if (!projects.length) return true
    const p = projects.find((x) => x.id === id)
    return !!p && (!p.personal_owner_id || p.personal_owner_id === userId)
  }
  const money = (id) => (isAdmin ? adminSees(id) : pipeline ? pipeline.mayAccessProjectMoney(id) === true : seatOn(id) === 'manager')
  const liveClient = (clientId) => !pipeline?.world || (pipeline.world.clients ?? []).some((c) => c.id === clientId && !c.deleted_at)
  const managesClient = (clientId) => !!pipeline?.projects().some((p) => p.client_id === clientId && pipeline.mayAccessProjectMoney(p.id))
  // Who made each change: a person the rules let make it.
  const managerOf = (id) => person(seats.find((s) => s.project_id === id && s.project_role === 'manager' && s.user_id !== userId)?.user_id)
  const keeper = members.find((m) => m.user_id !== userId && (m.app_role === 'admin' || m.app_role === 'manager')) ?? null
  const by = (m) => ({ actor_user_id: m?.user_id ?? null, actor_label: m ? (m.display_name || 'A teammate') : null })
  const others = members.filter((m) => m.user_id !== userId)
  const saltManager = managerOf(projectId) ?? keeper

  const history = [
    { id: 'fx-h1', entity_type: 'project_notes', entity_id: null, project_id: projectId, action: 'update', via: 'app', ...by(saltManager), created_at: at(30),
      diff: { body: { old: 'Kickoff went well.', new: 'Kickoff went well.\n\nThe client wants the rough cut by Friday.' }, revision: { old: 1, new: 2 } } },
    { id: 'fx-h2', entity_type: 'projects', entity_id: projectId, project_id: projectId, action: 'update', via: 'assistant', ...by(saltManager), created_at: at(90),
      diff: { end_date: { old: '2027-02-12', new: '2027-02-19' } } },
    { id: 'fx-h3', entity_type: 'project_notes', entity_id: null, project_id: projectId, action: 'update', via: 'scheduled', ...by(null), created_at: at(600),
      diff: { body: { old: '', new: '2026-12-09: the rough cut is due Friday; the grade follows.' }, revision: { old: 0, new: 1 } } },
  ]

  // The store answers history as the database does (memoryNotesApi.js).
  const store = createMemoryNotesApi({
    me: userId,
    role: appRole,
    may: {
      projectNotes: money,
      clientShared: (clientId) => liveClient(clientId) && (isAdmin || managesClient(clientId)),
      clientMemory: (clientId) => isAdmin && liveClient(clientId),
    },
    history,
    recent: history,
    revertWords: REVERT_WORDS,
  })
  // The history names the pages by the ids the store gave them.
  const named = (rowId, page) => { history.find((h) => h.id === rowId).entity_id = page.id }
  named('fx-h1', store.otherSaves('project', projectId, 'shared', 'Kickoff went well.\n\nThe client wants the rough cut by **Friday**.', saltManager?.user_id))
  named('fx-h3', store.otherSaves('project', projectId, 'memory', '2026-12-09: the rough cut is due Friday; the grade follows.', null))
  if (others[0]) store.ownPage(projectId, others[0].user_id, 'Ask about the second camera for the night shoot.')
  store.otherSaves('company', workspaceId, 'shared', 'We bid in the project\'s own currency. Rates are in the rate card.', keeper?.user_id)

  if (pipeline?.world) seedPipelinePages(store, history, pipeline.world, { at, by, managerOf, keeper, person, seats, userId })
  history.sort((a, b) => b.created_at.localeCompare(a.created_at))
  return store
}

// The Pipeline's clients and projects: one client's pages, one project's, a
// seated person's own page, and a row of history for every kind with every
// way of making a change (by hand, the assistant, the assistant in Slack,
// scheduled, the database itself), each by someone the rules let make it.
// Read with care: what build 3's dataset no longer has is left out.
function seedPipelinePages(store, history, w, { at, by, managerOf, keeper, person, seats, userId }) {
  const storefront = managerOf(P.acmeStorefront) ?? keeper
  const zenith = managerOf(P.zenithDocumentary) ?? keeper
  const zenithNotes = store.otherSaves('project', P.zenithDocumentary, 'shared', 'Delivered on time. Kim asked for a cutdown for social.', zenith?.user_id)
  store.otherSaves('project', P.zenithDocumentary, 'memory', '2026-12-03: delivered; the final payment is invoiced.', null)
  store.otherSaves('client', C.acme, 'shared', 'Sam prefers a call on Tuesdays. Send briefs as PDF.', storefront?.user_id)
  const acmeMemory = store.otherSaves('client', C.acme, 'memory', 'Two Acme projects are open; the storefront bid is the larger.', null)
  const seated = person(seats.find((s) => s.project_id === P.acmeLaunch && s.user_id !== userId)?.user_id)
  if (seated) store.ownPage(P.acmeLaunch, seated.user_id, 'Sam wants the spring launch cut by March.')

  const deal = (w.deals ?? []).find((d) => d.project_id === P.acmeStorefront)
  const brief = (w.projectLinks ?? []).find((l) => l.project_id === P.acmeStorefront)
  const invoiced = (w.payments ?? []).find((p) => p.project_id === P.zenithDocumentary && p.invoiced_on && !p.paid_on)
  const brand = (w.clientLinks ?? []).find((l) => l.client_id === C.acme)
  const zenithName = (w.clients ?? []).find((c) => c.id === C.zenith)?.name
  // The deal's change: to the values it holds now, from a little less.
  const dealDiff = {}
  if (Number.isFinite(deal?.bid_budget) && deal.bid_budget > 20000) dealDiff.bid_budget = { old: deal.bid_budget - 20000, new: deal.bid_budget }
  if (Number.isFinite(deal?.award_chance) && deal.award_chance >= 10) dealDiff.award_chance = { old: deal.award_chance - 10, new: deal.award_chance }

  const rows = [
    { id: 'fx-h4', entity_type: 'projects', entity_id: P.acmeStorefront, project_id: P.acmeStorefront, action: 'update', via: 'assistant_slack', ...by(storefront), created_at: at(120),
      diff: { sales_stage: { old: 'discovery', new: 'bidding' } } },
    deal && Object.keys(dealDiff).length && { id: 'fx-h5', entity_type: 'project_deals', entity_id: deal.id, project_id: P.acmeStorefront, action: 'update', via: 'assistant', ...by(storefront), created_at: at(180),
      diff: dealDiff },
    brief && { id: 'fx-h6', entity_type: 'project_links', entity_id: brief.id, project_id: P.acmeStorefront, action: 'create', via: 'app', ...by(storefront), created_at: at(240),
      diff: { new: { id: brief.id, label: brief.label, url: brief.url } } },
    invoiced && { id: 'fx-h7', entity_type: 'project_payments', entity_id: invoiced.id, project_id: P.zenithDocumentary, action: 'update', via: 'app', ...by(zenith), created_at: at(300),
      diff: { invoiced_on: { old: null, new: invoiced.invoiced_on } } },
    { id: 'fx-h8', entity_type: 'project_notes', entity_id: zenithNotes.id, project_id: P.zenithDocumentary, action: 'update', via: 'assistant', ...by(zenith), created_at: at(330),
      diff: { body: { old: 'Delivered on time.', new: 'Delivered on time. Kim asked for a cutdown for social.' }, revision: { old: 1, new: 2 } } },
    // A client renamed: its linked project's name follows in the same change,
    // recorded as the renaming person's, as the database records it.
    zenithName && { id: 'fx-h9', entity_type: 'projects', entity_id: P.zenithDocumentary, project_id: P.zenithDocumentary, action: 'update', via: 'app', ...by(keeper), created_at: at(360),
      diff: { client_name: { old: `${zenithName} Motors`, new: zenithName } } },
    zenithName && { id: 'fx-h10', entity_type: 'clients', entity_id: C.zenith, client_id: C.zenith, action: 'update', via: 'app', ...by(keeper), created_at: at(360),
      diff: { name: { old: `${zenithName} Motors`, new: zenithName } } },
    { id: 'fx-h11', entity_type: 'clients', entity_id: C.acme, client_id: C.acme, action: 'update', via: 'app', ...by(keeper), created_at: at(420),
      diff: { industry: { old: 'Media', new: 'Retail' } } },
    brand && { id: 'fx-h12', entity_type: 'client_links', entity_id: brand.id, client_id: C.acme, action: 'create', via: 'assistant', ...by(storefront), created_at: at(480),
      diff: { new: { id: brand.id, label: brand.label, url: brand.url } } },
    { id: 'fx-h13', entity_type: 'client_notes', entity_id: acmeMemory.id, client_id: C.acme, action: 'create', via: 'scheduled', ...by(null), created_at: at(540),
      diff: { new: { kind: 'memory', body: 'Two Acme projects are open; the storefront bid is the larger.' } } },
    { id: 'fx-h14', entity_type: 'projects', entity_id: P.studioReel, project_id: P.studioReel, action: 'update', via: 'system', ...by(null), created_at: at(720),
      diff: { status: { old: 'inactive', new: 'active' } } },
  ]
  history.push(...rows.filter(Boolean))
}
