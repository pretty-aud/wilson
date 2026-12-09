// =============================================================================
// CompanyNotes — the one notes page for the company as a whole, which the
// assistant reads (the assistant's track, build 5). Read and changed by
// admins and company managers (her answer Q9, "Managers too"). The token's
// role decides only whether to ask; the database is asked first, on the live
// membership row (is_live_workspace_admin_or_manager), so a person demoted
// within the hour is not shown an empty page to write in.
//
// The Admin terminal's Assistant section (build 9) embeds it; the Pipeline
// pane opens it in CompanyNotesPanel (NotesPanel.jsx). Both load it on
// first use.
// =============================================================================

import { useEffect, useState } from 'react'
import { EmptyState } from '../../ui/EmptyState'
import { Loading } from '../../ui/Loading'
import { useRabbit } from '../../tools/rabbit_v0.1.0/state/RabbitProvider'
import { useRabbitProjects } from '../../tools/rabbit_v0.1.0/state/rabbitLive'
import { usePermissions } from '../../permissions/usePermissions'
import { useWorkspaceMembers } from '../../components/TeamMembers/useWorkspaceMembers'
import { NotesPage } from './NotesPage'
import { notesHere, NOTES_NEED_CLOUD } from './notesHere'
import { notesApi } from './notesApi'

const mayKeep = (perms) => !!perms?.ready && (perms.role === 'admin' || perms.role === 'manager')
const ASKING = { ws: null, ready: false, ok: false, error: null }

export function CompanyNotes({ api = notesApi, nameOf = null, describe = true }) {
  const perms = usePermissions()
  // Who saved, by name: the caller's names (the Admin terminal's), else the company's team list.
  const { members } = useWorkspaceMembers()
  const names = nameOf ?? ((id) => members?.find((m) => m.user_id === id)?.display_name || null)
  // The store's mode only: not R.A.B.B.I.T.'s whole context, which changes with every edit there.
  const rabbit = useRabbitProjects(useRabbit)
  const ws = perms?.workspaceId ?? null
  const byToken = mayKeep(perms) && !!ws
  const here = notesHere(rabbit, perms)
  const [gate, setGate] = useState(ASKING)

  useEffect(() => {
    if (!byToken || !here) return undefined
    let live = true
    setGate(ASKING)
    Promise.resolve().then(() => api.canKeepCompanyNotes(ws)).then(
      (ok) => { if (live) setGate({ ws, ready: true, ok: ok === true, error: null }) },
      (err) => { if (live) setGate({ ws, ready: true, ok: false, error: err?.message || String(err) }) },
    )
    return () => { live = false }
  }, [api, ws, byToken, here])

  if (!byToken) return null
  if (!here) return <EmptyState compact title={NOTES_NEED_CLOUD} />
  // An answer about another company is no answer about this one.
  if (!gate.ready || gate.ws !== ws) return <Loading label="Opening notes" />
  if (gate.error) {
    return <p className="text-caption" style={{ color: 'var(--color-ink-3)' }}>Could not ask who may keep the company notes: {gate.error}</p>
  }
  if (!gate.ok) {
    return <p className="text-caption" style={{ color: 'var(--color-ink-3)' }}>Only admins and company managers keep the company notes.</p>
  }
  return (
    <div className="flex flex-col gap-2">
      {describe && (
        <p className="text-dense" style={{ color: 'var(--color-ink-2)' }}>
          The assistant reads this page in every conversation. Admins and company managers can change it.
        </p>
      )}
      <NotesPage
        key={`company:${ws}`}
        pageKey={`company:${perms.userId}:${ws}`}
        load={() => api.readPage({ page: 'company', id: ws })}
        save={(baseRevision, body) => api.savePage({ page: 'company', id: ws, kind: 'shared', baseRevision, body })}
        label="Company notes"
        nameOf={names}
      />
    </div>
  )
}
