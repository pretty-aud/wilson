// =============================================================================
// Who gets the Pipeline tab: admins, company managers, and anyone who manages
// at least one project. The database answers (can_open_pipeline); the screen
// asks nothing else and decides nothing itself.
//
// It fails CLOSED: no tab until permissions are ready AND the database said
// yes, so the tab appears a beat late and never flashes. Signed out, offline,
// a refusal, or a server without the function: no tab. A new person, company
// or role asks again, and the tab is gone while it does.
// =============================================================================

import { useEffect, useState } from 'react'
import { usePermissions } from '../permissions/usePermissions'
import { usePipelineData } from './data/PipelineDataContext'

export function usePipelineAccess() {
  const perms = usePermissions()
  const data = usePipelineData()
  const key = perms.ready && !perms.offline && perms.userId && perms.workspaceId
    ? `${perms.userId}|${perms.workspaceId}|${perms.role || ''}`
    : null
  const [answer, setAnswer] = useState({ key: null, allowed: false })

  useEffect(() => {
    if (!key) return undefined
    let live = true
    data.canOpenPipeline().then(
      (ok) => { if (live) setAnswer({ key, allowed: ok === true }) },
      () => { if (live) setAnswer({ key, allowed: false }) },
    )
    return () => { live = false }
  }, [key, data])

  const settled = key !== null && answer.key === key
  return {
    // The database has answered for this person, company and role.
    settled,
    allowed: settled && answer.allowed,
    // Settled and no: the tab goes; one open is sent back to My tasks.
    denied: (perms.ready && key === null) || (settled && !answer.allowed),
  }
}
