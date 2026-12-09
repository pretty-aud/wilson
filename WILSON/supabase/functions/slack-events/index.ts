// =============================================================================
// slack-events: the address every company's Slack app sends its events to.
// Slack, not a person, calls it, so verify_jwt is off (supabase/config.toml)
// and the caller is checked in handler.ts: the company found by Slack's team
// id, the request by that company's own signing secret.
//
// Reaching Slack: only through _shared/slackApi.ts, and only where the owner
// has set WILSON_SLACK_LIVE to 1 on this environment.
//
// The assistant: not yet on this server (its runTurn and the Slack door, a
// database login of its own, are another part of the build). Until they are
// wired here, a linked person who asks is told in one line that WILSON is not
// ready in Slack, and no turn runs.
// =============================================================================

import { serviceClient } from '../_shared/adminGuard.ts'
import { liveSlackHttp } from '../_shared/slackApi.ts'
import { handleSlackEvents } from './handler.ts'

Deno.serve((req: Request) => handleSlackEvents(req, {
  admin: serviceClient({ quiet: true }),
  http: liveSlackHttp(),
  nowMs: () => Date.now(),
  waitUntil: (p: Promise<unknown>) => {
    // deno-lint-ignore no-explicit-any
    const runtime = (globalThis as any).EdgeRuntime
    if (runtime?.waitUntil) runtime.waitUntil(p)
    else p.catch(() => {})
  },
  assistant: null,
}))
