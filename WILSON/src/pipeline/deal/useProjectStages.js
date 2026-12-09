// =============================================================================
// Every project's stage and client this person can open, read once (not
// money: everyone who can open a project reads them), for the read-only
// places. On a server without the Pipeline, or off the cloud, an empty map:
// those places then show what they showed before.
// =============================================================================

import { useEffect, useState } from 'react'
import { usePipelineData } from '../data/PipelineDataContext'

const NONE = Object.freeze({})

/** `{ [projectId]: { sales_stage, client_id, client_name } }`; empty until read, or when `enabled` is false. */
export function useProjectStages(enabled = true, refreshKey = 0) {
  const data = usePipelineData()
  const [stages, setStages] = useState(NONE)
  useEffect(() => {
    if (!enabled) return undefined
    let alive = true
    data.listProjectStages().then(
      (map) => { if (alive) setStages(map || NONE) },
      () => { if (alive) setStages(NONE) },
    )
    return () => { alive = false }
  }, [data, enabled, refreshKey])
  return enabled ? stages : NONE
}
