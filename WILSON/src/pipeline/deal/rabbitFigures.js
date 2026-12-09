// =============================================================================
// R.A.B.B.I.T.'s bid total and actual cost beside a deal's typed numbers (her
// "Typed, R.A.B.B.I.T. beside"): the Budget tab's own Topsheet figures
// (budgetMath's rabbitBudgetFigures, lifted from it), from the same rows it
// reads: the budget lines and their actuals, the expenses and the tasks
// (through R.A.B.B.I.T.'s adapter and the same calls), the live tasks only
// (the open bid version's set-aside ones out, as the Budget tab's are), the
// project's team from the company's roster (useTeamMembers, the Budget tab's
// own), and the rate card's entries from useRateCard, as the Budget tab's (the
// company's default card, with its computed totals).
//
// Read ONCE when a deal card opens for a project, on the cloud adapter only.
// The card is drawn only for the money audience, so nothing is asked for
// anyone else. No figure when the project has no budget lines, or when any
// read fails (nothing is said: the typed numbers are the truth).
//
// RabbitFiguresReader is a leaf: it reads R.A.B.B.I.T.'s provider and the
// roster, and only it is drawn again when they change, not the deal card.
// =============================================================================

import { createElement, useEffect, useState } from 'react'
import { useRabbit } from '../../tools/rabbit_v0.1.0/state/RabbitProvider'
import { useRabbitProjects } from '../../tools/rabbit_v0.1.0/state/rabbitLive'
import { isSetAside } from '../../tools/rabbit_v0.1.0/state/setAside'
import { usePermissions } from '../../permissions/usePermissions'
import { useTeamMembers } from '../../components/TeamMembers/useTeamMembers'
import { useRateCard } from '../../components/RateCard/useRateCard'
import { rabbitBudgetFigures } from '../../components/Budget/budgetMath'

const list = (v) => (Array.isArray(v) ? v : [])

/**
 * `{ bid, actual }` (either may be null) or null, from the project's rows.
 * `members` is the company's roster (useTeamMembers'), the team's source;
 * `rateCardEntries` the rate card's (useRateCard's).
 */
export async function loadRabbitFigures(adapter, { projectId, project, members, rateCardEntries }) {
  const [lines, actuals, expenses, tasks, seats] = await Promise.all([
    adapter.listBudgetLines(projectId),
    adapter.listBudgetActuals(projectId),
    adapter.listExpenses(projectId),
    adapter.listTasks(projectId),
    adapter.listProjectMembers(projectId),
  ])
  // The Budget tab's team: the roster's members seated on this project.
  const onTeam = new Set(list(seats).map((s) => s.user_id))
  const teamMembers = list(members).filter((m) => onTeam.has(m.id))
  // The Budget tab's tasks: the live ones (none in the trash, none set aside).
  const live = list(tasks).filter((t) => t.deleted_at == null && !isSetAside(t))
  return rabbitBudgetFigures({ project, lines: list(lines), actuals: list(actuals), expenses: list(expenses), tasks: live, rateCardEntries: list(rateCardEntries), teamMembers })
}

/**
 * Reads the figures once for `projectId` and hands them to `onFigures`
 * (null for none). Draws nothing; reads only on the cloud adapter.
 */
export function RabbitFiguresReader(props) {
  const rabbit = useRabbitProjects(useRabbit)
  const cloud = rabbit?.adapterMode === 'supabase' && typeof rabbit?.getAdapter === 'function'
  return cloud ? createElement(CloudFiguresReader, { ...props, getAdapter: rabbit.getAdapter }) : null
}

function CloudFiguresReader({ projectId, project, onFigures, getAdapter }) {
  const roster = useTeamMembers()
  const rateCard = useRateCard()
  const perms = usePermissions()
  const workspaceId = perms?.ready ? perms.workspaceId : null
  const rosterReady = !roster?.loading && !roster?.error && Array.isArray(roster?.members)
  const cardReady = !!rateCard?.settled && !rateCard?.error
  const key = projectId && project && workspaceId && rosterReady && cardReady ? `${projectId}|${workspaceId}` : null
  const [done, setDone] = useState(null)

  useEffect(() => {
    if (!key || done === key) return undefined
    let alive = true
    let adapter = null
    try { adapter = getAdapter() } catch { adapter = null }
    if (!adapter) return undefined
    loadRabbitFigures(adapter, { projectId, project, members: roster.members, rateCardEntries: rateCard.entries }).then(
      (figures) => { if (alive) { setDone(key); onFigures(figures) } },
      () => { if (alive) { setDone(key); onFigures(null) } },
    )
    return () => { alive = false }
    // Once per project and person: not again at every change of the row or the roster.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key])

  return null
}
