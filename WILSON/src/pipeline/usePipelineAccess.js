// =============================================================================
// Who gets the Pipeline tab: admins, company managers, and anyone who manages
// at least one project. The database answers (can_open_pipeline); the screen
// asks nothing else and decides nothing itself.
//
// It fails CLOSED: no tab until permissions are ready AND the database said
// yes, so the tab appears a beat late and never flashes. Signed out, offline,
// a refusal, or a server without the function: no tab. A new person, company
// or role asks again, and the tab is gone while it does. It is asked again
// when the window or the network comes back (a manager seat won or lost
// shows then), and a question the connection dropped is not a "no": the
// tab waits, and so does a request for it, until an answer comes.
// =============================================================================

import { useEffect, useState } from 'react'
import { usePermissions } from '../permissions/usePermissions'
import { usePipelineData } from './data/PipelineDataContext'
import { isMissingCode } from './data/errors'

export function usePipelineAccess() {
  const perms = usePermissions()
  const data = usePipelineData()
  const key = perms.ready && !perms.offline && perms.userId && perms.workspaceId
    ? `${perms.userId}|${perms.workspaceId}|${perms.role || ''}`
    : null
  const [answer, setAnswer] = useState({ key: null, allowed: false })
  const [attempt, setAttempt] = useState(0)
  useEffect(() => {
    if (!key) return undefined
    const again = () => setAttempt(n => n + 1)
    window.addEventListener('focus', again)
    window.addEventListener('online', again)
    return () => {
      window.removeEventListener('focus', again)
      window.removeEventListener('online', again)
    }
  }, [key])

  useEffect(() => {
    if (!key) return undefined
    let live = true
    data.canOpenPipeline().then(
      (ok) => { if (live) setAnswer(a => (a.key === key && a.allowed === (ok === true) ? a : { key, allowed: ok === true })) },
      (err) => {
        if (!live) return
        // A server without the gate, or a refusal, is no; anything else
        // leaves the last answer (or none) until the next ask.
        const code = err?.code
        if (code === 'pipeline_unavailable' || code === '42501' || isMissingCode(code)) setAnswer({ key, allowed: false })
      },
    )
    return () => { live = false }
  }, [key, data, attempt])

  const settled = key !== null && answer.key === key
  return {
    // The database has answered for this person, company and role.
    settled,
    allowed: settled && answer.allowed,
    // Settled and no: the tab goes; one open is sent back to My tasks.
    denied: (perms.ready && key === null) || (settled && !answer.allowed),
  }
}
