// =============================================================================
// assistant-tick/laterPorts.ts: the real ports of the scheduled model calls
// (../_shared/assistantTick/later.ts), built on build 2's shared modules:
//   * the model: chosen on the server under the key 'assistant.scheduled' in
//     the app's order (no person: company, platform, then the floor), from the
//     approved catalogue; the company's own AI key, never the platform's in
//     its place (companyKey); the call is anthropicCall with NO tools; the
//     answer is every text block (replyText);
//   * the record: assistant_record, written before the call (startRecord),
//     completed after (endRecord), surface 'scheduled', nobody's person;
//   * one usage row per call, tagged assistant.scheduled (logModelUsage);
//   * the database: the server-role functions of 0172, one company per call.
// =============================================================================

import type { ServiceClient } from '../_shared/adminGuard.ts'
import { anthropicCall, chooseModel, replyText } from '../_shared/assistant/model.ts'
import { companyKey, endRecord, logModelUsage, startRecord } from '../_shared/assistant/bookkeeping.ts'
import type { RpcClient } from '../_shared/assistantTick/db.ts'
import {
  SCHEDULED_MODEL_KEY, type Candidate, type LaterBooks, type LaterDb, type LaterModel, type Material, type ModelReply,
} from '../_shared/assistantTick/later.ts'

async function oneModelId(admin: ServiceClient, table: string, where: Record<string, string>): Promise<string | null> {
  try {
    let q = admin.from(table).select('model_id')
    for (const [k, v] of Object.entries(where)) q = q.eq(k, v)
    const { data, error } = await q.limit(1)
    if (error) return null
    const v = (data?.[0] as { model_id?: unknown } | undefined)?.model_id
    return typeof v === 'string' && v ? v : null
  } catch {
    return null
  }
}

export function laterModel(admin: ServiceClient): LaterModel {
  return {
    async forCompany(workspaceId) {
      const key = await companyKey(admin, workspaceId, Deno.env.get('ANTHROPIC_API_KEY') ?? '')
      if (!key.ok) return null
      const chosen = await chooseModel({
        user: async () => null, // nobody's person
        workspace: () => oneModelId(admin, 'workspace_model_overrides', { workspace_id: workspaceId, registry_key: SCHEDULED_MODEL_KEY }),
        platform: () => oneModelId(admin, 'platform_model_defaults', { registry_key: SCHEDULED_MODEL_KEY }),
        approved: async () => {
          const { data, error } = await admin.from('platform_approved_models').select('model_id').is('retired_at', null).limit(200)
          return error ? [] : ((data ?? []) as Array<{ model_id: unknown }>).map((r) => String(r.model_id))
        },
      })
      if (!chosen) return null
      const call = anthropicCall({ key: key.key, model: chosen.model, effort: 'medium', fetchImpl: fetch })
      return {
        model: chosen.model,
        keySource: key.source,
        call: async (req) => (await call({ system: req.system, messages: req.messages, tools: [], maxTokens: req.maxTokens })) as ModelReply,
      }
    },
    text: (reply) => replyText(reply),
  }
}

export function laterBooks(admin: ServiceClient): LaterBooks {
  return {
    // The record says what leaves BEFORE it leaves: no complete line, no call.
    start: async (workspaceId, info) => {
      const id = await startRecord(admin, {
        workspaceId, actorUserId: null, kind: 'turn', surface: 'scheduled', turnId: null, model: info.model, keySource: info.keySource,
      })
      if (id === null) return null
      const described = await endRecord(admin, id, { classes: info.classes, item_ids: info.items, money: info.money })
      return described ? id : null
    },
    end: async (id, patch) => { await endRecord(admin, id, patch) },
    usage: (workspaceId, info) => logModelUsage(admin, {
      workspaceId, actorUserId: null, tag: 'assistant.scheduled', turnId: null, model: info.model, keySource: info.keySource,
      usage: info.usage, stopReason: info.stopReason, ok: info.ok,
    }),
  }
}

async function call<T>(client: RpcClient, fn: string, args: Record<string, unknown>): Promise<T> {
  const { data, error } = await client.rpc(fn, args)
  if (error) throw new Error(`${fn} failed${error.code ? ` (${error.code})` : ''}`)
  return data as T
}
const list = (v: unknown): unknown[] => (Array.isArray(v) ? v : [])

export function laterDb(client: RpcClient): LaterDb {
  return {
    memoryCandidates: async (ws, subject, olderThan, limit) =>
      list(await call(client, 'assistant_tick_memory_candidates', { p_workspace: ws, p_subject: subject, p_older_than: olderThan, p_limit: limit })) as Candidate[],
    memoryMaterial: async (ws, subject, id, sw) => {
      const d = (await call<Record<string, unknown> | null>(client, 'assistant_tick_memory_material', {
        p_workspace: ws, p_subject: subject, p_id: id, p_money: sw.money, p_notes: sw.notes, p_clients: sw.clientRecords,
      })) ?? {}
      const page = (d.page ?? {}) as { body?: unknown; revision?: unknown }
      return {
        material: list(d.material) as Material[],
        page: { body: typeof page.body === 'string' ? page.body : '', revision: Number(page.revision) || 0 },
      }
    },
    saveMemory: async (ws, subject, id, base, body) => {
      const r = (await call<Record<string, unknown> | null>(client, 'assistant_tick_save_memory', {
        p_workspace: ws, p_subject: subject, p_id: id, p_base_revision: base, p_body: body,
      })) ?? {}
      return { saved: r.saved === true, body: typeof r.body === 'string' ? r.body : '', revision: Number(r.revision) || 0 }
    },
    nextStepsCandidates: async (ws, olderThan, limit) =>
      list(await call(client, 'assistant_tick_next_steps_candidates', { p_workspace: ws, p_older_than: olderThan, p_limit: limit })) as Candidate[],
    nextStepsMaterial: async (ws, id, sw) =>
      list(await call(client, 'assistant_tick_next_steps_material', { p_workspace: ws, p_project: id, p_money: sw.money, p_notes: sw.notes })) as Material[],
    saveNextSteps: async (ws, id, items) =>
      (await call(client, 'assistant_tick_save_next_steps', { p_workspace: ws, p_project: id, p_items: items })) === true,
    markTried: async (ws, job, id) => {
      await call(client, 'assistant_tick_mark_tried', { p_workspace: ws, p_job: job, p_id: id })
    },
  }
}
