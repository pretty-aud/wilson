// =============================================================================
// _shared/assistant/bookkeeping.ts: what an entry function does AROUND a model
// call with the service client: the company's AI key, one usage row per model
// call, and the assistant's record of what left WILSON.
//
// Callable with a company and no person (the timer's scheduled calls) or with a
// person (the app's turn, a Slack turn). The service client is HANDED IN by the
// entry; nothing here builds one. The tools never import this file (a source pin).
// =============================================================================

import { resolveUploadKey, type AiKeyRow } from '../aiFilesKey.ts'
import { decryptAiKey, aiKeyCryptoConfigured } from '../aiKeyCrypto.ts'
import type { ModelUsage } from './model.ts'

/** The part of supabase-js the bookkeeping uses: the service client an entry made. */
// deno-lint-ignore no-explicit-any
export type ServiceLike = { from(table: string): any }

export type UsageTag = 'assistant.app' | 'assistant.slack' | 'assistant.scheduled'
export type RecordSurface = 'app' | 'slack_dm' | 'slack_channel' | 'slack_leads' | 'scheduled'

/**
 * The key a company's model calls go out under: its own when it has one (and
 * never the platform's instead when its own will not open), else the platform's.
 * The same rule as the AI file store (aiFilesKey.ts).
 */
export async function companyKey(admin: ServiceLike, workspaceId: string, platformKey: string): Promise<{ ok: true; key: string; source: 'workspace' | 'platform' } | { ok: false }> {
  const r = await resolveUploadKey({
    readRow: async () => {
      const { data, error } = await admin.from('workspace_ai_keys').select('key_ciphertext, key_version').eq('workspace_id', workspaceId).maybeSingle()
      return { data: (data ?? null) as AiKeyRow, error: error ? { message: String(error.message ?? 'read failed') } : null }
    },
    decrypt: (c) => decryptAiKey(c),
    cryptoConfigured: aiKeyCryptoConfigured,
    platformKey,
  })
  return r.ok ? { ok: true, key: r.key, source: r.source } : { ok: false }
}

/** One usage row per model call, the shape ai-proxy writes; never message text, a file name or a figure. */
export async function logModelUsage(admin: ServiceLike, row: {
  workspaceId: string; actorUserId: string | null; tag: UsageTag; turnId: string | null
  model: string; keySource: string; usage: ModelUsage | undefined; stopReason: string | null; ok: boolean
}): Promise<void> {
  try {
    await admin.from('app_events').insert({
      workspace_id: row.workspaceId, actor_user_id: row.actorUserId, event_type: 'system',
      code: row.ok ? 'WIL-6001' : 'WIL-6002', severity: row.ok ? 'info' : 'warning',
      message: row.ok ? `AI request completed (${row.model})` : `AI request failed (${row.model})`,
      context: {
        model: row.model, tool: row.tag, turn_id: row.turnId, key_source: row.keySource, stop_reason: row.stopReason,
        input_tokens: row.usage?.input_tokens ?? null, output_tokens: row.usage?.output_tokens ?? null,
        cache_read_tokens: row.usage?.cache_read_input_tokens ?? null, cache_write_tokens: row.usage?.cache_creation_input_tokens ?? null,
      },
    })
  } catch { /* usage telemetry never breaks a call */ }
}

/**
 * The assistant's record (migration 0156): written BEFORE anything leaves (no
 * record, no send), completed after. Null: it could not be written, and the
 * caller must not go on.
 */
export async function startRecord(admin: ServiceLike, row: {
  workspaceId: string; actorUserId: string | null; kind: 'turn' | 'undo' | 'slack_post' | 'refusal'
  surface: RecordSurface; turnId: string | null; model?: string | null; keySource?: string | null; fileCount?: number
}): Promise<number | null> {
  try {
    const { data, error } = await admin.from('assistant_record').insert({
      workspace_id: row.workspaceId, actor_user_id: row.actorUserId, kind: row.kind, surface: row.surface,
      turn_id: row.turnId, model: row.model ?? null, key_source: row.keySource ?? null, file_count: row.fileCount ?? 0,
    }).select('id').single()
    return error || !data ? null : Number((data as { id: unknown }).id)
  } catch {
    return null
  }
}

export async function endRecord(admin: ServiceLike, id: number, patch: Record<string, unknown>): Promise<boolean> {
  try {
    const { error } = await admin.from('assistant_record').update({ ...patch, updated_at: new Date().toISOString() }).eq('id', id)
    return !error
  } catch {
    return false
  }
}
