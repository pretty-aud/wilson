// =============================================================================
// assistant-tick/slackPort.ts: the tick's way to Slack, for one company.
//
// Until the Slack side's one module (_shared/slackApi.ts and its neighbours)
// is on this branch, every company answers null: Slack is not used, nothing
// is claimed and nothing is sent. Reminders still show in the app's pet and
// the brief is still saved for admins.
// =============================================================================

import type { ServiceClient } from '../_shared/adminGuard.ts'
import type { TickSlack } from '../_shared/assistantTick/run.ts'

export function tickSlack(_admin: ServiceClient): TickSlack {
  return { slackFor: () => Promise.resolve(null) }
}
