// =============================================================================
// useAssignablePeople — 0150 (build 6): who an "Assigned to" picker offers, one
// rule for the pickers of assets, scenes, shots, levels and experiences.
//
// The rule is the Tasks tab's (ProjectTasksView's projectMembers):
//   cloud, project WITH a team  → its seated people (project_members)
//   cloud, project with no team → every active member of the company
//   Local Server / Drive        → the project's team assignments
// The database accepts any ACTIVE member of the row's company
// (<table>_assignee_member_fkey and fn_assignee_active_guard, 0150), so every
// cloud answer here is one it will take. Someone already assigned who is no
// longer on the list (they left the team but not the company) is kept as an
// option by AssigneeSelect, so opening a row never rewrites its assignee.
// =============================================================================

import { useMemo } from 'react'
import { useRabbit } from './RabbitProvider'
import { useRosterMembers } from '../../../components/TeamMembers/useRosterMembers'

/**
 * The pure rule, for tests and for callers that already hold the inputs.
 * @param {{ mode: string, rosterMembers: Array<{id: string, name: string}>,
 *           isStaffed: boolean, projectMembers: Array<{user_id: string}>,
 *           teamAssignments: Array<{member_id: string}> }} input
 * @returns {Array<{id: string, name: string}>}
 */
export function assignablePeople({ mode, rosterMembers = [], isStaffed = false, projectMembers = [], teamAssignments = [] }) {
  if (mode === 'supabase') {
    if (!isStaffed) return rosterMembers
    const seated = new Set((projectMembers || []).map(pm => pm.user_id))
    return rosterMembers.filter(m => seated.has(m.id))
  }
  const byId = new Map(rosterMembers.map(m => [m.id, m]))
  return (teamAssignments || []).map(a => byId.get(a.member_id)).filter(Boolean)
}

export function useAssignablePeople() {
  const ctx = useRabbit()
  const { members: rosterMembers, mode } = useRosterMembers()
  const isStaffed = ctx?.projectIsStaffed ?? false
  const projectMembers = ctx?.projectMembers
  const teamAssignments = ctx?.teamAssignments
  return useMemo(
    () => assignablePeople({ mode, rosterMembers, isStaffed, projectMembers, teamAssignments }),
    [mode, rosterMembers, isStaffed, projectMembers, teamAssignments],
  )
}
