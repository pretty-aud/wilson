// =============================================================================
// assistant-tick: the assistant's hourly work, knocked on by the database's
// own timer (0170) with a single-use ticket. Not a person: verify_jwt is off
// (supabase/config.toml) and the ticket is checked in handler.ts.
//
// The work (../_shared/assistantTick/run.ts) reaches the database only
// through the server-role functions of 0171 and 0172, Slack only through the
// Slack port in slackPort.ts, and the model only through laterPorts.ts
// (no tools, a record line first).
// =============================================================================

import { serviceClient } from '../_shared/adminGuard.ts'
import { isRateLimited } from '../_shared/rateLimit.ts'
import { clientAddress } from '../_shared/gatewayShapes.ts'
import { tickDb, type RpcClient } from '../_shared/assistantTick/db.ts'
import { runTick } from '../_shared/assistantTick/run.ts'
import { MODEL_CALLS_PER_TICK, refreshMemory, writeNextSteps, type LaterDeps } from '../_shared/assistantTick/later.ts'
import { laterBooks, laterDb, laterModel } from './laterPorts.ts'
import { handleTick } from './handler.ts'
import { tickSlack } from './slackPort.ts'

/** Knocks a minute from one address before the door refuses (the real knock is once an hour). */
const TICKS_PER_MINUTE = 10

Deno.serve((req: Request) => {
  const admin = serviceClient({ quiet: true })
  return handleTick(req, {
    flooded: (address) => isRateLimited(admin, 'assistant-tick', address, TICKS_PER_MINUTE, 60, { failOpen: false }),
    claim: async (ticket) => {
      const { data, error } = await admin.rpc('assistant_tick_claim', { p_ticket: ticket })
      return !error && data === true
    },
    address: clientAddress,
    waitUntil: (p: Promise<unknown>) => {
      // deno-lint-ignore no-explicit-any
      const runtime = (globalThis as any).EdgeRuntime
      if (runtime?.waitUntil) runtime.waitUntil(p)
      else p.catch(() => {})
    },
    work: () => {
      const rpc = admin as unknown as RpcClient
      const log = (line: string) => console.log(line)
      const later: LaterDeps = { db: laterDb(rpc), model: laterModel(admin), books: laterBooks(admin), log }
      // One allowance of model calls for the whole tick, every company together.
      const allowance = { left: MODEL_CALLS_PER_TICK }
      return runTick({
        db: tickDb(rpc),
        slack: tickSlack(admin),
        now: () => new Date(),
        extra: [
          { name: 'memory', run: (company, now) => refreshMemory(later, company, now, allowance) },
          { name: 'next_steps', run: (company, now) => writeNextSteps(later, company, now, allowance) },
        ],
        log,
      })
    },
  })
})
