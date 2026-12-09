// =============================================================================
// May this person see and change a project's money (its deal, payments, client
// and stage)? The app's one money rule: an admin of the company, or that
// project's own manager (canSeeProjectMoney, the database's
// can_access_project_money). No second rule here.
//
//   * Where the screen knows the person's seat on the project (R.A.B.B.I.T.'s
//     open project), the existing check answers at once.
//   * An admin needs no seat: the existing check answers at once.
//   * Elsewhere the database's gate answers (can_access_project_deal: the same
//     rule, asked of the server).
//
// It fails CLOSED: `ready` false and `allowed` false until permissions are
// ready and the answer is in, so money appears a beat late and is never shown
// and snatched back. Cloud only: the caller draws none of it elsewhere.
// =============================================================================

import { useEffect, useState } from 'react'
import { usePermissions } from '../../permissions/usePermissions'
import { canSeeProjectMoney } from '../../permissions/projectRoleMatrix'
import { usePipelineData } from '../data/PipelineDataContext'

/**
 * @param {object} p
 * @param {string|null} p.projectId
 * @param {boolean} [p.seatKnown]          the caller knows this person's seat on the project
 * @param {string|null} [p.projectRole]    that seat ('manager', 'reviewer', 'member', or null for none)
 * @returns {{ ready: boolean, allowed: boolean }}
 */
export function useMoneyAccess({ projectId, seatKnown = false, projectRole = null }) {
  const perms = usePermissions()
  const data = usePipelineData()
  const quick = perms.ready && (perms.role === 'admin' || seatKnown)
  const key = perms.ready && !quick && projectId ? `${projectId}|${perms.userId || ''}|${perms.role || ''}` : null
  const [asked, setAsked] = useState({ key: null, allowed: false })

  useEffect(() => {
    if (!key) return undefined
    let alive = true
    data.canAccessProjectDeal(projectId).then(
      (ok) => { if (alive) setAsked({ key, allowed: ok === true }) },
      () => { if (alive) setAsked({ key, allowed: false }) },
    )
    return () => { alive = false }
  }, [key, data, projectId])

  if (!perms.ready || !projectId) return { ready: false, allowed: false }
  if (quick) return { ready: true, allowed: canSeeProjectMoney({ appRole: perms.role, projectRole: seatKnown ? projectRole : null }) }
  return asked.key === key ? { ready: true, allowed: asked.allowed } : { ready: false, allowed: false }
}

/** The database's sentence for a client or stage this person may not change. */
export const CLIENT_STAGE_REASON = 'Only an admin of the company or this project\'s manager may change its client or stage.'
export const LINKS_REASON = 'Only an admin of the company or this project\'s manager may change its links.'
