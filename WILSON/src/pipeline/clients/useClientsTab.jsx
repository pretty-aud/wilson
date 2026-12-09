// =============================================================================
// What the Clients table shares around its views, as useTableTab gives a
// R.A.B.B.I.T. tab (views/tableViews/useTableScreen.jsx): who changed a view
// (the company's people), the passing message, the views' questions, the one
// polite live region, and a refusal said in a Banner.
//
// Its own, not useTableTab: that one reads R.A.B.B.I.T.'s provider for the
// roster, and the Pipeline lives on the Dashboard, which must not be drawn
// again at every change of R.A.B.B.I.T.'s project. The company's people come
// from the one workspace directory instead (the cloud's, which is all the
// Pipeline knows).
// =============================================================================

import { useCallback, useMemo, useState } from 'react'
import { X } from 'lucide-react'
import { Banner, IconButton, useOptionalToast } from '../../ui'
import { useWorkspaceMembers } from '../../components/TeamMembers/useWorkspaceMembers'
import { useAsk } from '../../tools/rabbit_v0.1.0/views/tableViews/useAsk'

export function useClientsTab() {
  const wm = useWorkspaceMembers()
  const byId = useMemo(() => {
    const m = new Map()
    for (const p of wm.members || []) if (p?.user_id) m.set(String(p.user_id), p)
    return m
  }, [wm.members])
  const nameOf = useCallback((id) => {
    const p = byId.get(String(id))
    return p ? (p.display_name || p.username || null) : null
  }, [byId])
  const toast = useOptionalToast()
  const notify = useCallback((words) => { toast?.push({ tone: 'info', title: words }) }, [toast])
  const { ask, dialog: askDialog } = useAsk()
  const [announcement, setAnnouncement] = useState({ words: '', n: 0 })
  const announce = useCallback((words) => setAnnouncement(a => ({ words, n: a.n + 1 })), [])
  const liveRegion = (
    <p className="sr-only" role="status" aria-live="polite">
      <span key={announcement.n}>{announcement.words}</span>
    </p>
  )
  const [dropFailure, setDropFailure] = useState(null)
  const failureBanner = dropFailure ? (
    <Banner tone="danger" action={<IconButton size="sm" Icon={X} title="Dismiss" onClick={() => setDropFailure(null)} />}>
      {dropFailure}
    </Banner>
  ) : null
  return { nameOf, notify, ask, askDialog, announce, liveRegion, dropFailure, setDropFailure, failureBanner, toast }
}
