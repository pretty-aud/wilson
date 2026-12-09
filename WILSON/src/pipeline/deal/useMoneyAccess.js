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
// and snatched back. Cloud only: the caller draws none of it elsewhere. A
// check that could not be made is no "no": `failed` is true, the controls say
// so (not a rule that may not be this person's), and it is asked again when
// the window or the network comes back.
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
 * @returns {{ ready: boolean, allowed: boolean, failed: boolean }}
 */
export function useMoneyAccess({ projectId, seatKnown = false, projectRole = null }) {
  const perms = usePermissions()
  const data = usePipelineData()
  const quick = perms.ready && (perms.role === 'admin' || seatKnown)
  const key = perms.ready && !quick && projectId ? `${projectId}|${perms.userId || ''}|${perms.role || ''}` : null
  const [asked, setAsked] = useState({ key: null, allowed: false, failed: false })
  const [attempt, setAttempt] = useState(0)

  useEffect(() => {
    if (!key) return undefined
    let alive = true
    data.canAccessProjectDeal(projectId).then(
      (ok) => { if (alive) setAsked({ key, allowed: ok === true, failed: false }) },
      () => { if (alive) setAsked({ key, allowed: false, failed: true }) },
    )
    return () => { alive = false }
  }, [key, data, projectId, attempt])

  const failedNow = asked.key === key && asked.failed
  useEffect(() => {
    if (!failedNow) return undefined
    const again = () => setAttempt(n => n + 1)
    window.addEventListener('focus', again)
    window.addEventListener('online', again)
    return () => {
      window.removeEventListener('focus', again)
      window.removeEventListener('online', again)
    }
  }, [failedNow])

  if (!perms.ready || !projectId) return NOT_YET
  if (quick) return { ready: true, allowed: canSeeProjectMoney({ appRole: perms.role, projectRole: seatKnown ? projectRole : null }), failed: false }
  return asked.key === key ? { ready: true, allowed: asked.allowed, failed: asked.failed } : NOT_YET
}

const NOT_YET = Object.freeze({ ready: false, allowed: false, failed: false })

export const CHECK_FAILED_REASON = 'Could not check who may change this. It is checked again when you come back to this window.'

/** Why a money control is greyed: the rule, or the check that could not be made. */
export function moneyReason(money, rule) {
  return money?.failed ? CHECK_FAILED_REASON : rule
}

/** The database's sentence for a client or stage this person may not change. */
export const CLIENT_STAGE_REASON = 'Only an admin of the company or this project\'s manager may change its client or stage.'
export const LINKS_REASON = 'Only an admin of the company or this project\'s manager may change its links.'
