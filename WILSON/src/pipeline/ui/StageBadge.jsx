// =============================================================================
// A project's stage as a badge, read-only: the Projects list and Summary's
// gallery cards (the Pipeline's own pills are where it is changed). Nothing
// for a project with no stage.
// =============================================================================

import { StatusBadge } from '../../ui'
import { STAGE_TONE, stageLabel } from '../data/fields'

export function StageBadge({ stage }) {
  const label = stageLabel(stage)
  return label ? <StatusBadge tone={STAGE_TONE[stage]} label={label} /> : null
}
