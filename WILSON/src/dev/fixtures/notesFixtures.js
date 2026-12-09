// =============================================================================
// notesFixtures.js — the notes pages in the dev fixtures (the assistant's
// track, build 5): the in-memory store (src/pipeline/notes/memoryNotesApi.js)
// that the notes screens read while the fixtures are on, seeded so every tab
// has something to show on the fixture project: its Notes, its AI memory,
// another person's own page (for an admin's "Whose notes"), the company page
// and a few history rows. Who may read what follows the fixture person: an
// admin, or the project's manager seat, reads the shared pages.
// =============================================================================

import { createMemoryNotesApi } from '../../pipeline/notes/memoryNotesApi'

const at = (minutesAgo) => new Date(Date.parse('2026-12-09T09:00:00Z') - minutesAgo * 60_000).toISOString()

export function createNotesFixtures({ userId, appRole, projectId, workspaceId, members = [], seats = [] }) {
  const seat = seats.find((s) => s.project_id === projectId && s.user_id === userId)?.project_role ?? null
  const moneyAudience = appRole === 'admin' || seat === 'manager'
  const others = members.filter((m) => m.user_id !== userId)
  const name = (m) => m?.display_name || 'A teammate'
  const [first, second] = others

  const history = [
    { id: 'fx-h1', entity_type: 'project_notes', entity_id: 'fx-notes-shared', project_id: projectId, action: 'update', via: 'app',
      actor_user_id: first?.user_id ?? null, actor_label: name(first), created_at: at(30),
      diff: { body: { old: 'Kickoff went well.', new: 'Kickoff went well.\n\nThe client wants the rough cut by Friday.' }, revision: { old: 1, new: 2 } } },
    { id: 'fx-h2', entity_type: 'projects', entity_id: projectId, project_id: projectId, action: 'update', via: 'assistant',
      actor_user_id: second?.user_id ?? null, actor_label: name(second), created_at: at(90),
      diff: { end_date: { old: '2027-02-12', new: '2027-02-19' } } },
    { id: 'fx-h3', entity_type: 'project_notes', entity_id: 'fx-notes-memory', project_id: projectId, action: 'update', via: 'scheduled',
      actor_user_id: null, actor_label: null, created_at: at(600),
      diff: { body: { old: '', new: '2026-12-09: the rough cut is due Friday; the grade follows.' }, revision: { old: 0, new: 1 } } },
  ]

  // What the database returns: the project's own row to company admins and
  // managers; a notes page's rows to the project's money audience only.
  const readable = history.filter((h) => moneyAudience || (appRole === 'manager' && h.entity_type === 'projects'))
  const store = createMemoryNotesApi({
    me: userId,
    role: appRole,
    may: { projectNotes: moneyAudience, clientShared: moneyAudience, clientMemory: appRole === 'admin' },
    history: readable,
    recent: readable,
  })
  store.otherSaves('project', projectId, 'shared', 'Kickoff went well.\n\nThe client wants the rough cut by **Friday**.', first?.user_id)
  store.otherSaves('project', projectId, 'memory', '2026-12-09: the rough cut is due Friday; the grade follows.', null)
  if (first) store.ownPage(projectId, first.user_id, 'Ask about the second camera for the night shoot.')
  store.otherSaves('company', workspaceId, 'shared', 'We bid in the project\'s own currency. Rates are in the rate card.', second?.user_id)
  return store
}
