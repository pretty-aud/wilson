// =============================================================================
// ProjectsWithoutTeamPanel — 0150/0151 (build 6). The company's projects with
// no team, for an admin, on the Projects page, with the way to set each one's
// team.
//
// Since 0151 a project with no team (no seat at all) can be changed only by an
// admin or a company manager; everyone else in the company opens and reads it.
// This list is how an admin finds those projects before the rule reaches
// people: projects_without_team() (0150) answers for a live admin of the
// current company only, so the panel asks only on the cloud and only for an
// admin, and says nothing when every project has a team. "Set team" opens the
// project at R.A.B.B.I.T.'s Team tab (wilson:open-rabbit-item, kind 'team').
// =============================================================================

import { useEffect, useState } from 'react'
import { useRabbit } from '../../tools/rabbit_v0.1.0/state/RabbitProvider'
import { usePermissions } from '../../permissions/usePermissions'
import { OPEN_RABBIT_ITEM } from '../../tools/rabbit_v0.1.0/state/linkedThings'
import { Banner, Button } from '../../ui'

/** Opens a project at its Team tab. */
export function openProjectTeam(projectId) {
  if (!projectId || typeof window === 'undefined') return
  window.dispatchEvent(new CustomEvent(OPEN_RABBIT_ITEM, { detail: { projectId, kind: 'team', id: projectId } }))
}

export default function ProjectsWithoutTeamPanel() {
  const ctx = useRabbit()
  const { role, ready } = usePermissions()
  const cloud = ctx?.adapterMode === 'supabase'
  const admin = ready === true && role === 'admin'
  const getAdapter = ctx?.getAdapter
  // Read again when the company's list of projects changes (one made, one
  // trashed) and when the open project's team changes ("Set team" opens a
  // project at its Team tab; the page stays mounted while hidden).
  const indexSize = Object.keys(ctx?.projectsIndex || {}).length
  const openTeam = ctx?.projectMembers
  const [rows, setRows] = useState(null)
  const [error, setError] = useState(null)

  useEffect(() => {
    if (!cloud || !admin) { setRows(null); setError(null); return undefined }
    const adapter = getAdapter?.()
    if (typeof adapter?.listProjectsWithoutTeam !== 'function') return undefined
    let alive = true
    adapter.listProjectsWithoutTeam().then(
      (list) => { if (alive) { setRows(Array.isArray(list) ? list : []); setError(null) } },
      (err) => {
        if (!alive) return
        // A cloud without 0150 has no such function: say nothing, as the
        // rest of the client says nothing of what that database lacks.
        if (err?.code === 'PGRST202' || err?.code === '42883') { setRows([]); setError(null); return }
        setError(err?.message || String(err))
      },
    )
    return () => { alive = false }
  }, [cloud, admin, getAdapter, indexSize, openTeam])

  if (!cloud || !admin) return null
  if (error) {
    return <Banner tone="warning" live={false}>The projects with no team could not be read: {error}</Banner>
  }
  if (!rows || rows.length === 0) return null
  return (
    <Banner tone="warning" live={false} data-testid="projects-without-team">
      <p>
        {rows.length === 1 ? 'One project has' : `${rows.length} projects have`} no team. Until a project has a
        team, only admins and company managers can change it; everyone else in the company can open and read it.
      </p>
      <ul className="rs-no-team-list">
        {rows.map((p) => (
          <li key={p.id}>
            <span>{p.title || 'Untitled project'}{p.is_private ? ' (private)' : ''}</span>{' '}
            <Button variant="ghost" size="sm" onClick={() => openProjectTeam(p.id)}>Set team</Button>
          </li>
        ))}
      </ul>
    </Banner>
  )
}
