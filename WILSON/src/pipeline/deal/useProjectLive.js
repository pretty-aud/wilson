// =============================================================================
// A project's live numbers outside the Pipeline (Resources > Projects and
// R.A.B.B.I.T.'s Control panel; her "Every open window"): the company's
// pipeline topic, ids only, counted per table for this one project, so its
// deal, payments and links read again when another window changes them. The
// signal carries no amount. A project's client and stage are not on the
// topic (the database broadcasts no project row): they are read on open.
// =============================================================================

import { useEffect, useState } from 'react'
import { usePermissions } from '../../permissions/usePermissions'
import { usePipelineData } from '../data/PipelineDataContext'

const NONE = Object.freeze({})

/** `{ [table]: n }` for `projectId`; nothing (and no listening) for null. */
export function useProjectLive(projectId) {
  const data = usePipelineData()
  const perms = usePermissions()
  const workspaceId = perms?.ready ? perms.workspaceId : null
  const [live, setLive] = useState({ key: null, counts: NONE })

  useEffect(() => {
    if (!projectId || !workspaceId) return undefined
    return data.subscribePipeline(workspaceId, (event) => {
      if (event?.projectId !== projectId) return
      setLive((l) => {
        const counts = l.key === projectId ? l.counts : NONE
        return { key: projectId, counts: { ...counts, [event.table]: (counts[event.table] || 0) + 1 } }
      })
    })
  }, [data, projectId, workspaceId])

  return live.key === projectId ? live.counts : NONE
}
