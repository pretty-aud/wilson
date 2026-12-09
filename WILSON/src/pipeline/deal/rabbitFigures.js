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
// The rows are read ONCE when a deal card opens for a project, on the cloud
// adapter only; the figure is priced again from them whenever the roster or
// the rate card changes, as the Topsheet is, with no new read. The card is
// drawn only for the money audience, so nothing is asked for anyone else. No
// figure when the project has no budget lines, before the roster and the rate
// card have answered, or when a read fails (nothing is said: the typed
// numbers are the truth).
//
// RabbitFiguresReader is a leaf: it reads R.A.B.B.I.T.'s provider and the
// roster, and only it is drawn again when they change, not the deal card.
// =============================================================================

import { createElement, useEffect, useMemo, useRef, useState } from 'react'
import { useRabbit } from '../../tools/rabbit_v0.1.0/state/RabbitProvider'
import { useRabbitProjects } from '../../tools/rabbit_v0.1.0/state/rabbitLive'
import { isSetAside } from '../../tools/rabbit_v0.1.0/state/setAside'
import { usePermissions } from '../../permissions/usePermissions'
import { useTeamMembers } from '../../components/TeamMembers/useTeamMembers'
import { useRateCard } from '../../components/RateCard/useRateCard'
import { rabbitBudgetFigures } from '../../components/Budget/budgetMath'

const list = (v) => (Array.isArray(v) ? v : [])

/** The project's rows the Budget tab reads, through R.A.B.B.I.T.'s adapter and the same calls. */
export async function loadRabbitRows(adapter, projectId) {
  const [lines, actuals, expenses, tasks, seats] = await Promise.all([
    adapter.listBudgetLines(projectId),
    adapter.listBudgetActuals(projectId),
    adapter.listExpenses(projectId),
    adapter.listTasks(projectId),
    adapter.listProjectMembers(projectId),
  ])
  return { lines: list(lines), actuals: list(actuals), expenses: list(expenses), tasks: list(tasks), seats: list(seats) }
}

/**
 * `{ bid, actual }` (either may be null) or null, priced from the rows as the
 * Topsheet prices them: `members` is the company's roster (useTeamMembers'),
 * the team's source; `rateCardEntries` the rate card's (useRateCard's).
 */
export function rabbitFiguresFrom(rows, { project, members, rateCardEntries }) {
  // The Budget tab's team: the roster's members seated on this project.
  const onTeam = new Set(list(rows?.seats).map((s) => s.user_id))
  const teamMembers = list(members).filter((m) => onTeam.has(m.id))
  // The Budget tab's tasks: the live ones (none in the trash, none set aside).
  const live = list(rows?.tasks).filter((t) => t.deleted_at == null && !isSetAside(t))
  return rabbitBudgetFigures({ project, lines: list(rows?.lines), actuals: list(rows?.actuals), expenses: list(rows?.expenses), tasks: live, rateCardEntries: list(rateCardEntries), teamMembers })
}

/**
 * Hands R.A.B.B.I.T.'s figures for `projectId` to `onFigures` (null for none),
 * again each time they change. Draws nothing; reads only on the cloud adapter.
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
  const key = projectId && workspaceId ? `${projectId}|${workspaceId}` : null

  // The rows, once per project and person: not again when the roster, the
  // rate card or the project's row changes.
  const [read, setRead] = useState(null)
  useEffect(() => {
    if (!key) return undefined
    let alive = true
    let adapter = null
    try { adapter = getAdapter() } catch { adapter = null }
    if (!adapter) return undefined
    loadRabbitRows(adapter, projectId).then(
      (rows) => { if (alive) setRead({ key, rows }) },
      () => { if (alive) setRead({ key, failed: true }) },
    )
    return () => { alive = false }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key])

  // The company's roster always holds the person themself: an empty one has
  // not answered yet. The rate card has answered once it has settled (a
  // warning it gives, such as a card this person may not make, stops nothing).
  const members = roster?.members
  const rosterReady = !roster?.error && Array.isArray(members) && members.length > 0
  const cardReady = !!rateCard?.settled
  const entries = rateCard?.entries
  const mine = read && read.key === key ? read : null

  // Priced as the Topsheet prices: a new rate or a new roster redraws it.
  const figures = useMemo(() => {
    if (!mine || mine.failed || !project || !rosterReady || !cardReady) return null
    return rabbitFiguresFrom(mine.rows, { project, members, rateCardEntries: entries })
  }, [mine, project, rosterReady, cardReady, members, entries])

  // Handed on only when the numbers change, so a parent drawn again never
  // hears the same figures twice.
  const said = figures ? `${figures.bid}|${figures.actual}` : 'none'
  const last = useRef(null)
  useEffect(() => {
    if (last.current === said) return
    last.current = said
    onFigures(figures)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [said])

  return null
}
