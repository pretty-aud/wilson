// =============================================================================
// R.A.B.B.I.T.'s bid total and actual cost beside a deal's typed numbers (her
// "Typed, R.A.B.B.I.T. beside"): the Budget tab's own Topsheet figures
// (budgetMath's rabbitBudgetFigures, lifted from it), from the same rows it
// reads, through R.A.B.B.I.T.'s adapter and the same calls: the budget lines
// and their actuals, the expenses, the tasks, the project's team and the
// rate card in use (the company's default, as the Budget tab opens on).
//
// Read ONCE when a deal card opens for a project. The card is drawn only for
// the money audience, so nothing is asked for anyone else. No figure when
// the project has no budget lines, or when any read fails (nothing is said:
// the typed numbers are the truth).
// =============================================================================

import { useEffect, useState } from 'react'
import { useRabbit } from '../../tools/rabbit_v0.1.0/state/RabbitProvider'
import { usePermissions } from '../../permissions/usePermissions'
import { rabbitBudgetFigures } from '../../components/Budget/budgetMath'

const list = (v) => (Array.isArray(v) ? v : [])

/** `{ bid, actual }` (either may be null) or null, from the project's rows. */
export async function loadRabbitFigures(adapter, { projectId, workspaceId, project }) {
  const [lines, actuals, expenses, tasks, seats, members, cards] = await Promise.all([
    adapter.listBudgetLines(projectId),
    adapter.listBudgetActuals(projectId),
    adapter.listExpenses(projectId),
    adapter.listTasks(projectId),
    adapter.listProjectMembers(projectId),
    adapter.listTeamMembers(workspaceId),
    adapter.listRateCards(workspaceId),
  ])
  const all = list(cards)
  const card = all.find((c) => c.is_default) || all.find((c) => c.type === 'general') || all[0] || null
  const rateCardEntries = card ? list(await adapter.listRateCardEntries(card.id)) : []
  // The Budget tab's team: the members on this project (its seats).
  const onTeam = new Set(list(seats).map((s) => s.user_id))
  const teamMembers = list(members).filter((m) => onTeam.has(m.id))
  return rabbitBudgetFigures({ project, lines: list(lines), actuals: list(actuals), expenses: list(expenses), tasks: list(tasks), rateCardEntries, teamMembers })
}

/**
 * The figures for `projectId`, read once its row (`project`, for the
 * budget settings) is known; null until then, and for good on a failure.
 */
export function useRabbitFigures({ projectId, project }) {
  const rabbit = useRabbit()
  const perms = usePermissions()
  const getAdapter = rabbit?.getAdapter
  const workspaceId = perms?.ready ? perms.workspaceId : null
  const ready = !!projectId && !!project && !!workspaceId && typeof getAdapter === 'function'
  const key = ready ? `${projectId}|${workspaceId}` : null
  const [state, setState] = useState({ key: null, figures: null })

  useEffect(() => {
    if (!key) return undefined
    let alive = true
    let adapter = null
    try { adapter = getAdapter() } catch { adapter = null }
    if (!adapter) return undefined
    loadRabbitFigures(adapter, { projectId, workspaceId, project }).then(
      (figures) => { if (alive) setState({ key, figures }) },
      () => { if (alive) setState({ key, figures: null }) },
    )
    return () => { alive = false }
    // Once per project and person: not again at every change of the row.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key])

  return state.key === key ? state.figures : null
}
