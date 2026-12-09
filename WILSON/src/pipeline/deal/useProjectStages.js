// =============================================================================
// Every project's stage and client this person can open, for the read-only
// places (not money: everyone who can open a project reads them). Read once,
// and again only when a project's id, stage or client changes in the
// provider's list (not at every keystroke in a title), a moment after the
// last change. A read that fails keeps the last good answer. On a server
// without the Pipeline, or off the cloud, an empty map: those places then
// show what they showed before.
// =============================================================================

import { useEffect, useMemo, useState } from 'react'
import { usePipelineData } from '../data/PipelineDataContext'

const NONE = Object.freeze({})
const SETTLE_MS = 300

/** What a read depends on: each project's id, stage and client, nothing else. */
function stagesKey(projectsIndex) {
  return Object.values(projectsIndex || {})
    .map((p) => `${p?.id}:${p?.sales_stage ?? ''}:${p?.client_id ?? ''}:${p?.client_name ?? ''}`)
    .sort()
    .join('|')
}

/** `{ [projectId]: { sales_stage, client_id, client_name } }`; empty until read, or when `enabled` is false. */
export function useProjectStages(enabled = true, projectsIndex = null) {
  const data = usePipelineData()
  const key = useMemo(() => stagesKey(projectsIndex), [projectsIndex])
  const [stages, setStages] = useState(NONE)
  useEffect(() => {
    if (!enabled) return undefined
    let alive = true
    const timer = setTimeout(() => {
      data.listProjectStages().then(
        (map) => { if (alive) setStages(map || NONE) },
        () => { /* keep the last good answer */ },
      )
    }, SETTLE_MS)
    return () => { alive = false; clearTimeout(timer) }
  }, [data, enabled, key])
  return enabled ? stages : NONE
}
