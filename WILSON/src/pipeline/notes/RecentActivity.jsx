// =============================================================================
// RecentActivity — the Pipeline Overview's "Recent activity" (the assistant's
// track, build 5; build 4 mounts it in its Overview).
//
// The latest changes to clients and projects and their commercial side, in
// words, drawn by the history list lifted out of R.A.B.B.I.T.'s history drawer
// (EditHistoryDrawer.jsx, HistoryList): who made each change and from where
// ("WILSON for Sam", "(Slack)", "WILSON (scheduled)"), when, and what changed.
// It folds, and remembers that per device. Folded, it reads nothing. Until
// its first answer it says it is loading, never that nothing changed.
//
// The database decides what each person reads: a project's money rows go to
// its money audience, and a client's changes are an admin's. So a short list,
// or an empty one, is an ordinary answer.
//
//   nameOf(entry)  the client's or project's name for an entry, from the
//                  Overview's own rows; without it, projects are named from
//                  R.A.B.B.I.T.'s list and a client by its own snapshot.
//   refreshKey     change it (a live event) and the list reads again.
// =============================================================================

import { useCallback, useEffect, useId, useRef, useState } from 'react'
import { ChevronDown, ChevronRight } from 'lucide-react'
import { SectionTitle } from '../../ui/SectionTitle'
import { IconButton } from '../../ui/IconButton'
import { HistoryList } from '../../tools/rabbit_v0.1.0/components/EditHistoryDrawer'
import { useRabbit } from '../../tools/rabbit_v0.1.0/state/RabbitProvider'
import { useRabbitProjects } from '../../tools/rabbit_v0.1.0/state/rabbitLive'
import { usePermissions } from '../../permissions/usePermissions'
import { notesApi } from './notesApi'
import { NOTES_KINDS, kindLabel, pipelineLinesOf, pipelineSummaryOf } from './historyKinds'

export const RECENT_ACTIVITY_FOLD_KEY = 'wilson.pipeline.recent-activity.folded'

function readFolded() {
  try { return globalThis.localStorage?.getItem(RECENT_ACTIVITY_FOLD_KEY) === '1' } catch { return false }
}
function writeFolded(on) {
  try {
    if (on) globalThis.localStorage?.setItem(RECENT_ACTIVITY_FOLD_KEY, '1')
    else globalThis.localStorage?.removeItem(RECENT_ACTIVITY_FOLD_KEY)
  } catch { /* storage off: the fold lasts for this view only */ }
}

// A name for the thing an entry changed, from what is at hand.
function defaultName(entry, projectsIndex) {
  if (entry.entity_type === 'clients') {
    return entry.diff?.new?.name ?? entry.diff?.old?.name ?? entry.diff?.name?.new ?? null
  }
  const projectId = entry.entity_type === 'projects' ? entry.entity_id : entry.project_id
  return (projectId && projectsIndex?.[projectId]?.title) || null
}

export function RecentActivity({ nameOf = null, refreshKey = 0, limit = 6, api = notesApi }) {
  const perms = usePermissions()
  // R.A.B.B.I.T.'s project list only, for names: not its whole context.
  const projectsIndex = useRabbitProjects(useRabbit)?.projectsIndex
  const workspaceId = perms?.workspaceId ?? null
  const [folded, setFolded] = useState(readFolded)
  const [rows, setRows] = useState([])
  const [pageKinds, setPageKinds] = useState(() => new Map())
  const [loading, setLoading] = useState(() => !readFolded())
  const [error, setError] = useState(null)
  const listId = useId()
  const seqRef = useRef(0)
  const mountedRef = useRef(true)

  useEffect(() => {
    mountedRef.current = true
    return () => { mountedRef.current = false }
  }, [])

  const load = useCallback(async () => {
    if (!workspaceId) return
    const seq = ++seqRef.current
    setLoading(true)
    setError(null)
    try {
      const data = await api.listRecentActivity(workspaceId, limit)
      const list = Array.isArray(data) ? data : []
      // A notes page's change names its page: the Notes or the AI memory.
      const noteIds = list.filter((r) => NOTES_KINDS.has(r.entity_type)).map((r) => r.entity_id)
      const kinds = noteIds.length && api.listNoteKinds ? await api.listNoteKinds(noteIds).catch(() => new Map()) : new Map()
      if (!mountedRef.current || seq !== seqRef.current) return
      setPageKinds(kinds)
      setRows(list)
    } catch (err) {
      if (mountedRef.current && seq === seqRef.current) setError(err?.message || String(err))
    } finally {
      if (mountedRef.current && seq === seqRef.current) setLoading(false)
    }
  }, [api, workspaceId, limit])

  // Another company: the last one's rows go at once, before the new read.
  useEffect(() => {
    seqRef.current++
    setRows([])
    setError(null)
    setLoading(!readFolded())
  }, [workspaceId])

  useEffect(() => {
    if (!folded) load()
  }, [folded, load, refreshKey])

  const toggle = () => {
    const next = !folded
    writeFolded(next)
    if (!next) setLoading(true)
    setFolded(next)
  }

  const labelOf = (entry) => {
    const name = (nameOf ? nameOf(entry) : null) ?? defaultName(entry, projectsIndex)
    const kind = kindLabel(entry.entity_type, pageKinds.get(entry.entity_id) ?? entry.diff?.new?.kind ?? null)
    return name ? `${name} · ${kind}` : kind
  }

  return (
    <section className="flex flex-col gap-2" aria-label="Recent activity">
      <SectionTitle
        actions={(
          <IconButton
            size="sm"
            title={folded ? 'Show recent activity' : 'Hide recent activity'}
            aria-expanded={!folded}
            aria-controls={listId}
            onClick={toggle}
          >
            {folded ? <ChevronRight aria-hidden="true" /> : <ChevronDown aria-hidden="true" />}
          </IconButton>
        )}
      >
        Recent activity
      </SectionTitle>
      <div id={listId} className="flex flex-col gap-2" hidden={folded}>
        {!folded && (
          <HistoryList
            entries={rows}
            loading={loading}
            error={error}
            readLimit={Infinity}
            emptyTitle="No changes you can see in the last 90 days."
            linesOf={pipelineLinesOf}
            summaryOf={pipelineSummaryOf}
            labelOf={labelOf}
          />
        )}
      </div>
    </section>
  )
}
