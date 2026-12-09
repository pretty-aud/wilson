// =============================================================================
// A project's client and stage, as everyone who can open the project reads
// them (projects.client_id, client_name, sales_stage). Read once per project;
// `setSales` keeps the row a write answered with.
// =============================================================================

import { useCallback, useEffect, useState } from 'react'
import { usePipelineData } from '../data/PipelineDataContext'
import { wordsOf } from '../data/errors'

export function useProjectSales(projectId, { refreshKey = 0 } = {}) {
  const data = usePipelineData()
  const [state, setState] = useState({ key: null, status: 'loading', sales: null, error: null })
  useEffect(() => {
    if (!projectId) return undefined
    let alive = true
    data.getProjectSales(projectId).then(
      (row) => { if (alive) setState({ key: projectId, status: 'ready', sales: row, error: null }) },
      (err) => {
        if (!alive) return
        setState({ key: projectId, status: err?.code === 'pipeline_unavailable' ? 'unavailable' : 'failed', sales: null, error: wordsOf(err) })
      },
    )
    return () => { alive = false }
  }, [data, projectId, refreshKey])
  // A write's answer for another project (it was switched while the write
  // was on its way) is not this one's.
  const setSales = useCallback((row) => setState(s => (row?.id && s.key && row.id !== s.key ? s : { ...s, status: 'ready', sales: row, error: null })), [])
  // A row read for another project is not this one's.
  const mine = state.key === projectId
  return {
    status: mine ? state.status : 'loading',
    sales: mine ? state.sales : null,
    error: mine ? state.error : null,
    setSales,
  }
}
