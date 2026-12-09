// =============================================================================
// ItemNotesTabs — the notes and history tabs of a client's or a project's
// side panel (the assistant's track, build 5). Build 3's side panels mount
// this in their slot; NotesPanel hosts it on its own until then, and for
// R.A.B.B.I.T.'s Summary card and the "Notes" buttons.
//
// Only the tabs a person may read are drawn, and nothing is asked for the
// others (her answers Q1 and Q7, the data contract):
//
//   Notes, AI memory  a project: an admin of its company, or that project's
//                     own manager (the money rule, can_access_project_notes,
//                     asked first). Reviewers and basic users: not drawn.
//                     A client: Notes for admins and the managers of its
//                     projects, AI memory for admins
//                     (can_access_client_notes).
//   My notes          a project, for everyone who can open it: their own page.
//   History           a project: company admins and managers, and its money
//                     audience (the database returns what each may read); a
//                     client: admins (its history has no project).
//
// The answer to "may I?" arrives late rather than early: the Notes tab
// appears once the database says yes, never shown and then taken away.
// Cloud only: a project kept on this computer has no notes here, and says so.
// =============================================================================

import { useCallback, useEffect, useId, useState } from 'react'
import { Tabs } from '../../ui/Tabs'
import { Loading } from '../../ui/Loading'
import { EmptyState } from '../../ui/EmptyState'
import { useRabbit } from '../../tools/rabbit_v0.1.0/state/RabbitProvider'
import { usePermissions } from '../../permissions/usePermissions'
import { useWorkspaceMembers } from '../../components/TeamMembers/useWorkspaceMembers'
import { NotesPage } from './NotesPage'
import { MyNotesTab } from './MyNotesTab'
import { HistoryTab } from './HistoryTab'
import { notesApi } from './notesApi'
import { notesHere, NOTES_NEED_CLOUD } from './notesHere'

const CLOSED = { ready: false, shared: false, memory: false, error: null }

export function ItemNotesTabs({ kind = 'project', id, initialTab = null, live = 0, api = notesApi }) {
  const perms = usePermissions()
  const rabbit = useRabbit()
  const { members } = useWorkspaceMembers()
  const panelId = useId()
  const isProject = kind === 'project'
  const here = notesHere(rabbit, perms)
  const [gate, setGate] = useState(CLOSED)
  const [chosen, setChosen] = useState(initialTab)

  useEffect(() => {
    if (!here || !perms?.ready || !id) return undefined
    let live = true
    setGate(CLOSED)
    // Inside the promise, so whatever the question throws is an answer of "no".
    const ask = Promise.resolve().then(() => (isProject
      ? api.canReadProjectNotes(id).then((ok) => ({ shared: ok === true, memory: ok === true }))
      : Promise.all([api.canReadClientNotes(id, 'shared'), api.canReadClientNotes(id, 'memory')])
        .then(([shared, memory]) => ({ shared: shared === true, memory: memory === true }))))
    ask.then(
      (g) => { if (live) setGate({ ready: true, ...g, error: null }) },
      (err) => { if (live) setGate({ ...CLOSED, ready: true, error: err?.absent ? null : (err?.message || String(err)) }) },
    )
    return () => { live = false }
  }, [api, id, isProject, here, perms?.ready, perms?.userId])

  const nameOf = useCallback((userId) => {
    const m = (members || []).find((x) => x.user_id === userId)
    return m ? (m.display_name || m.username || null) : null
  }, [members])

  if (!here) return <EmptyState compact title={NOTES_NEED_CLOUD} />

  const role = perms?.role
  const historyShown = isProject ? (role === 'admin' || role === 'manager' || gate.shared) : role === 'admin'
  const items = [
    gate.shared && { id: 'notes', label: 'Notes' },
    gate.memory && { id: 'memory', label: 'AI memory' },
    isProject && { id: 'mine', label: 'My notes' },
    historyShown && { id: 'history', label: 'History' },
  ].filter(Boolean)
  const ids = items.map((i) => i.id)
  // A tab asked for by name waits for the answer that decides whether it is drawn.
  const waiting = !gate.ready && (chosen === 'notes' || chosen === 'memory' || (chosen === 'history' && !historyShown))
  const active = ids.includes(chosen) ? chosen : (waiting ? null : (ids[0] ?? null))

  let body
  if (active == null) {
    body = gate.ready ? <EmptyState compact title="There is nothing here you can read." /> : <Loading label="Opening notes" />
  } else if (active === 'notes') {
    body = (
      <NotesPage
        key={`shared:${kind}:${id}`}
        pageKey={`shared:${perms.userId}:${kind}:${id}`}
        load={() => api.readPage({ page: kind, id, kind: 'shared' })}
        save={(baseRevision, text) => api.savePage({ page: kind, id, kind: 'shared', baseRevision, body: text })}
        label="Notes"
        nameOf={nameOf}
        live={live}
      />
    )
  } else if (active === 'memory') {
    body = (
      <NotesPage
        key={`memory:${kind}:${id}`}
        pageKey={`memory:${perms.userId}:${kind}:${id}`}
        load={() => api.readPage({ page: kind, id, kind: 'memory' })}
        save={null}
        canWrite={false}
        label="AI memory"
        emptyTitle="The assistant has not written anything yet."
        readVerb="Last updated"
        nameOf={nameOf}
        live={live}
      />
    )
  } else if (active === 'mine') {
    body = <MyNotesTab projectId={id} perms={perms} nameOf={nameOf} api={api} />
  } else {
    body = (
      <HistoryTab
        kind={kind}
        id={id}
        perms={perms}
        readsNotes={gate.shared}
        mayChangeDeal={isProject && gate.shared}
        rabbitRevert={rabbit?.revertHistoryEntry ?? null}
        api={api}
      />
    )
  }

  return (
    <div className="flex flex-col gap-3">
      {items.length > 0 && (
        <Tabs items={items} value={active} onChange={setChosen} panelId={panelId} label="Notes and history" />
      )}
      {gate.error && (
        <p className="text-caption" style={{ color: 'var(--color-ink-3)' }}>Could not ask who may read the notes: {gate.error}</p>
      )}
      <div role="tabpanel" id={panelId} className="flex flex-col gap-3">{body}</div>
    </div>
  )
}

export default ItemNotesTabs
