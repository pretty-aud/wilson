// =============================================================================
// _shared/assistantTick/db.ts: the tick's reach, as calls to the database
// functions of 0171 (each runnable by the server role only, each naming one
// company). Nothing here reads or writes a table directly.
//
// `fetch` and supabase-js resolve for every outcome: every call checks
// `error` before it believes `data`, and a refusal throws, so the step that
// asked fails on its own and the others go on.
// =============================================================================

import type { BriefData } from './brief.ts'
import type { CompanyRow, DueReminder, TickDb } from './run.ts'

/** The one method the tick uses of the server's supabase-js client. */
export type RpcClient = {
  rpc: (fn: string, args?: Record<string, unknown>) => PromiseLike<{ data: unknown; error: { message?: string; code?: string } | null }>
}

export class TickDbError extends Error {
  constructor(fn: string, code: string | undefined) {
    super(`${fn} failed${code ? ` (${code})` : ''}`)
    this.name = 'TickDbError'
  }
}

async function call<T>(client: RpcClient, fn: string, args: Record<string, unknown>): Promise<T> {
  const { data, error } = await client.rpc(fn, args)
  if (error) throw new TickDbError(fn, error.code)
  return data as T
}

const asArray = (v: unknown): unknown[] => (Array.isArray(v) ? v : [])

export function tickDb(client: RpcClient): TickDb {
  return {
    companies: async () => asArray(await call(client, 'assistant_tick_companies', {})) as CompanyRow[],
    tidy: async (ws) => Number(await call(client, 'assistant_tick_tidy', { p_workspace: ws })) || 0,
    dueReminders: async (ws) => asArray(await call(client, 'assistant_tick_due_reminders', { p_workspace: ws })) as DueReminder[],
    claimReminder: async (ws, id) => (await call(client, 'assistant_tick_claim_reminder', { p_workspace: ws, p_reminder: id })) === true,
    releaseReminder: async (ws, id) => (await call(client, 'assistant_tick_release_reminder', { p_workspace: ws, p_reminder: id })) === true,
    reminderSent: async (ws, id) => (await call(client, 'assistant_tick_reminder_sent', { p_workspace: ws, p_reminder: id })) === true,
    briefData: async (ws) => {
      const d = (await call<Record<string, unknown> | null>(client, 'assistant_tick_brief_data', { p_workspace: ws })) ?? {}
      return { deals: asArray(d.deals), payments: asArray(d.payments), lastChanges: asArray(d.lastChanges) } as BriefData
    },
    saveBrief: async (ws, brief, since) =>
      (await call(client, 'assistant_tick_save_brief', { p_workspace: ws, p_brief: brief, p_since: since })) === true,
  }
}
