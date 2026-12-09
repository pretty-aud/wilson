// =============================================================================
// The Pipeline's fields: the names the database gives them, the words the
// screens say, and the columns each request may send. Pure. The stages and
// their groups are the calculations file's (one statement of them).
//
// One small description of the fields these screens draw, with the database's
// own names. The assistant's description on the server is the assistant's
// truth; a test ties the two together once both are in the repository.
//
// What a request may send is listed here and nowhere else. A key that is not
// on its list is refused out loud (pickFields throws): a key that is quietly
// dropped is a field that never saves, and nothing says so.
// =============================================================================

import { STAGES as SHARED_STAGES, STAGE_LABELS, inStageGroup } from '../../../supabase/functions/_shared/pipelineCompute.ts'

/** A project's stage, in the pipeline's order; NULL is "not in the pipeline". */
export const STAGES = SHARED_STAGES
export const STAGE_LABEL = STAGE_LABELS

/** The kit's status tones (src/ui/StatusDot.jsx). Danger is kept for overdue and failed. */
export const STAGE_TONE = Object.freeze({
  discovery: 'neutral',
  bidding: 'signal',
  active: 'success',
  delivered: 'success',
  cancelled: 'neutral',
})

/** A bid still open (Discovery, Bidding): the award chance is shown only then. */
export function isOpenBid(stage) {
  return inStageGroup(stage, 'pipeline')
}

export function isStage(value) {
  return typeof value === 'string' && STAGES.includes(value)
}

/** The stage's label, or null for none (a project not in the pipeline). */
export function stageLabel(value) {
  return isStage(value) ? STAGE_LABEL[value] : null
}

// ── What each request may send ────────────────────────────────────────────────

/** A client's own fields. Everything else on the row is the database's. */
export const CLIENT_FIELDS = Object.freeze(['name', 'industry', 'website', 'poc_name', 'poc_email', 'hq_location', 'timezone'])

/** A link of a client or a project. */
export const LINK_FIELDS = Object.freeze(['label', 'url', 'sort_order'])

/** The deal row: the money of a project. */
export const DEAL_FIELDS = Object.freeze(['bid_budget', 'actual_budget', 'award_chance'])

/** One payment of a project. */
export const PAYMENT_FIELDS = Object.freeze(['label', 'amount', 'due', 'invoiced_on', 'paid_on', 'sort_order'])

/** A saved view of a workspace table (no project). */
export const VIEW_FIELDS = Object.freeze(['id', 'table_key', 'name', 'position', 'config'])

/** The two project columns these screens change; only the money audience may. */
export const PROJECT_DEAL_COLUMNS = Object.freeze(['client_id', 'sales_stage'])

/** The workspace tables with saved views. */
export const WORKSPACE_VIEW_TABLES = Object.freeze(['pipeline', 'clients'])

/** The longest text each field keeps (the database's CHECKs). */
export const FIELD_MAX = Object.freeze({
  name: 200,
  industry: 100,
  website: 2000,
  poc_name: 200,
  poc_email: 320,
  hq_location: 200,
  timezone: 64,
  label: 200,
  url: 2000,
})

// ── The words ────────────────────────────────────────────────────────────────

export const FIELD_LABEL = Object.freeze({
  name: 'Name',
  industry: 'Industry',
  website: 'Website',
  poc_name: 'Contact',
  poc_email: 'Contact email',
  hq_location: 'HQ location',
  timezone: 'Time zone',
  client_id: 'Client',
  sales_stage: 'Stage',
  bid_budget: 'Bid budget',
  actual_budget: 'Actual budget',
  award_chance: 'Award chance',
  label: 'Label',
  amount: 'Amount',
  due: 'Due',
  invoiced_on: 'Invoiced on',
  paid_on: 'Paid on',
  url: 'Address',
})

export const FIELD_HINT = Object.freeze({
  bid_budget: 'What the client pays',
  actual_budget: 'What it really cost',
})

export const NEW_CLIENT_NAME = 'Untitled client'

export const SLACK_NOT_CONNECTED_WORDS = 'Connect Slack in the Admin terminal to link channels'

/**
 * A copy of `values` holding only the keys `allowed` names. A key that is not
 * allowed throws (code `pipeline_field_unknown`): the caller sent a field this
 * request cannot save, and must hear so rather than lose it.
 */
export function pickFields(values, allowed) {
  const out = {}
  if (values == null) return out
  for (const key of Object.keys(values)) {
    if (!allowed.includes(key)) {
      const err = new Error(`${key} is not a field this request can save.`)
      err.code = 'pipeline_field_unknown'
      throw err
    }
    if (values[key] !== undefined) out[key] = values[key]
  }
  return out
}
