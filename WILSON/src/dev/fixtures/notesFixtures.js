// =============================================================================
// notesFixtures.js — the notes pages in the dev fixtures (the assistant's
// track, build 5): the in-memory store (src/pipeline/notes/memoryNotesApi.js)
// that the notes screens read while the fixtures are on. Seeded so every tab
// has something to show: the fixture project's Notes, AI memory and another
// person's own page (for an admin's "Whose notes"), the company page, and,
// from the Pipeline's dataset (pipelineFixtures.js), a client's pages (Acme),
// a delivered project's (Zenith documentary), another person's page on the
// Acme spring launch, and history rows of every kind the History tabs list,
// each with one of the ways a change is made. Every other page is empty.
//
// Who may read what is the Pipeline's own rule, read from its stand-in
// (`pipeline`, never written twice): a project's notes, its deal and its
// money rows of history for its money audience; a client's Notes for an admin
// or the manager of one of its live projects; its AI memory for admins.
// =============================================================================

import { createMemoryNotesApi } from '../../pipeline/notes/memoryNotesApi'
import { PIPELINE_IDS } from './pipelineFixtures'

const at = (minutesAgo) => new Date(Date.parse('2026-12-09T09:00:00Z') - minutesAgo * 60_000).toISOString()
const P = PIPELINE_IDS.projects
const C = PIPELINE_IDS.clients

export function createNotesFixtures({ userId, appRole, projectId, workspaceId, members = [], seats = [], pipeline = null }) {
  const isAdmin = appRole === 'admin'
  // With no Pipeline stand-in (this file alone, in a test): the same rule, on the seats given.
  const seatOn = (id) => seats.find((s) => s.project_id === id && s.user_id === userId)?.project_role ?? null
  const money = (id) => (pipeline ? pipeline.mayAccessProjectMoney(id) === true : isAdmin || seatOn(id) === 'manager')
  const managesClient = (clientId) => !!pipeline?.projects().some((p) => p.client_id === clientId && pipeline.mayAccessProjectMoney(p.id))
  const others = members.filter((m) => m.user_id !== userId)
  const name = (m) => m?.display_name || 'A teammate'
  const [first, second] = others
  const by = (m) => ({ actor_user_id: m?.user_id ?? null, actor_label: m ? name(m) : null })

  const history = [
    { id: 'fx-h1', entity_type: 'project_notes', entity_id: null, project_id: projectId, action: 'update', via: 'app', ...by(first), created_at: at(30),
      diff: { body: { old: 'Kickoff went well.', new: 'Kickoff went well.\n\nThe client wants the rough cut by Friday.' }, revision: { old: 1, new: 2 } } },
    { id: 'fx-h2', entity_type: 'projects', entity_id: projectId, project_id: projectId, action: 'update', via: 'assistant', ...by(second), created_at: at(90),
      diff: { end_date: { old: '2027-02-12', new: '2027-02-19' } } },
    { id: 'fx-h3', entity_type: 'project_notes', entity_id: null, project_id: projectId, action: 'update', via: 'scheduled', ...by(null), created_at: at(600),
      diff: { body: { old: '', new: '2026-12-09: the rough cut is due Friday; the grade follows.' }, revision: { old: 0, new: 1 } } },
  ]

  // The store answers history as the database does (memoryNotesApi.js).
  const store = createMemoryNotesApi({
    me: userId,
    role: appRole,
    may: { projectNotes: money, clientShared: (clientId) => isAdmin || managesClient(clientId), clientMemory: () => isAdmin },
    history,
    recent: history,
  })
  // The history names the pages by the ids the store gave them.
  const named = (rowId, page) => { history.find((h) => h.id === rowId).entity_id = page.id }
  named('fx-h1', store.otherSaves('project', projectId, 'shared', 'Kickoff went well.\n\nThe client wants the rough cut by **Friday**.', first?.user_id))
  named('fx-h3', store.otherSaves('project', projectId, 'memory', '2026-12-09: the rough cut is due Friday; the grade follows.', null))
  if (first) store.ownPage(projectId, first.user_id, 'Ask about the second camera for the night shoot.')
  store.otherSaves('company', workspaceId, 'shared', 'We bid in the project\'s own currency. Rates are in the rate card.', second?.user_id)

  if (pipeline?.world) seedPipelinePages(store, history, pipeline.world, { first, second, by })
  history.sort((a, b) => b.created_at.localeCompare(a.created_at))
  return store
}

// The Pipeline's clients and projects: one client's pages, one project's, one
// person's own page, and a row of history for every kind with every way of
// making a change (by hand, the assistant, the assistant in Slack, scheduled,
// the database itself).
function seedPipelinePages(store, history, w, { first, second, by }) {
  const zenithNotes = store.otherSaves('project', P.zenithDocumentary, 'shared', 'Delivered on time. Kim asked for a cutdown for social.', second?.user_id)
  store.otherSaves('project', P.zenithDocumentary, 'memory', '2026-12-03: delivered; the final payment is invoiced.', null)
  store.otherSaves('client', C.acme, 'shared', 'Sam prefers a call on Tuesdays. Send briefs as PDF.', first?.user_id)
  const acmeMemory = store.otherSaves('client', C.acme, 'memory', '2026-12-08: two projects open; the storefront bid stands at 60%.', null)
  if (first) store.ownPage(P.acmeLaunch, first.user_id, 'Sam wants the spring launch cut by March.')

  const deal = w.deals.find((d) => d.project_id === P.acmeStorefront)
  const brief = w.projectLinks.find((l) => l.project_id === P.acmeStorefront)
  const final = w.payments.find((p) => p.project_id === P.zenithDocumentary && p.label === 'Final')
  const brand = w.clientLinks.find((l) => l.client_id === C.acme)
  const rows = [
    { id: 'fx-h4', entity_type: 'projects', entity_id: P.acmeStorefront, project_id: P.acmeStorefront, action: 'update', via: 'assistant_slack', ...by(second), created_at: at(120),
      diff: { sales_stage: { old: 'discovery', new: 'bidding' } } },
    deal && { id: 'fx-h5', entity_type: 'project_deals', entity_id: deal.id, project_id: P.acmeStorefront, action: 'update', via: 'assistant', ...by(first), created_at: at(180),
      diff: { bid_budget: { old: 100000, new: deal.bid_budget }, award_chance: { old: 50, new: deal.award_chance } } },
    brief && { id: 'fx-h6', entity_type: 'project_links', entity_id: brief.id, project_id: P.acmeStorefront, action: 'create', via: 'app', ...by(first), created_at: at(240),
      diff: { new: { id: brief.id, label: brief.label, url: brief.url } } },
    final && { id: 'fx-h7', entity_type: 'project_payments', entity_id: final.id, project_id: P.zenithDocumentary, action: 'update', via: 'app', ...by(second), created_at: at(300),
      diff: { invoiced_on: { old: null, new: final.invoiced_on } } },
    { id: 'fx-h8', entity_type: 'project_notes', entity_id: zenithNotes.id, project_id: P.zenithDocumentary, action: 'update', via: 'assistant', ...by(second), created_at: at(330),
      diff: { body: { old: 'Delivered on time.', new: 'Delivered on time. Kim asked for a cutdown for social.' }, revision: { old: 1, new: 2 } } },
    { id: 'fx-h9', entity_type: 'projects', entity_id: P.zenithDocumentary, project_id: P.zenithDocumentary, action: 'update', via: 'system', ...by(null), created_at: at(360),
      diff: { client_name: { old: 'Zenith Motors', new: 'Zenith' } } },
    { id: 'fx-h10', entity_type: 'clients', entity_id: C.zenith, client_id: C.zenith, action: 'update', via: 'app', ...by(first), created_at: at(361),
      diff: { name: { old: 'Zenith Motors', new: 'Zenith' } } },
    { id: 'fx-h11', entity_type: 'clients', entity_id: C.acme, client_id: C.acme, action: 'update', via: 'app', ...by(first), created_at: at(420),
      diff: { industry: { old: 'Media', new: 'Retail' } } },
    brand && { id: 'fx-h12', entity_type: 'client_links', entity_id: brand.id, client_id: C.acme, action: 'create', via: 'assistant', ...by(second), created_at: at(480),
      diff: { new: { id: brand.id, label: brand.label, url: brand.url } } },
    { id: 'fx-h13', entity_type: 'client_notes', entity_id: acmeMemory.id, client_id: C.acme, action: 'create', via: 'scheduled', ...by(null), created_at: at(540),
      diff: { new: { kind: 'memory', body: '2026-12-08: two projects open; the storefront bid stands at 60%.' } } },
  ]
  history.push(...rows.filter(Boolean))
}
