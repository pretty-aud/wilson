// =============================================================================
// _shared/assistant/model.ts: the assistant's one way to the model, a fake of
// it for tests, and the choice of model on the server.
//
// WILSON's own traps, handled here once (wilson_hard_won_rules):
//   * `fetch` resolves for every status: the status is checked before the body.
//   * the answer is never read from the first block by position: the reply's
//     text is every text block, in order (a reply may begin with a thinking block).
//   * the whole `content` of a reply goes back unchanged in the next request.
// No provider-side tool is ever sent. No model name is chosen here: the
// registry decides (person, company, platform), and the built-in floor is the
// app's own, kept equal by a test.
// =============================================================================

export type ContentBlock = { type: string; [k: string]: unknown }
export type ModelMessage = { role: 'user' | 'assistant'; content: string | ContentBlock[] }
export type SystemBlock = { type: 'text'; text: string; cache_control?: { type: 'ephemeral' } }
export type ToolSpec = { name: string; description: string; input_schema: Record<string, unknown>; cache_control?: { type: 'ephemeral' } }

export type ModelUsage = {
  input_tokens?: number
  output_tokens?: number
  cache_creation_input_tokens?: number
  cache_read_input_tokens?: number
}

export type ModelReply = {
  content: ContentBlock[]
  stop_reason: string | null
  usage?: ModelUsage
  model?: string
}

export type ModelRequest = { system: SystemBlock[]; messages: ModelMessage[]; tools: ToolSpec[]; maxTokens: number }

export type ModelCall = (req: ModelRequest) => Promise<ModelReply>

export class ModelError extends Error {
  status: number
  kind: 'busy' | 'key' | 'too_large' | 'image_too_big' | 'other'
  constructor(status: number, kind: ModelError['kind'], message: string) {
    super(message)
    this.name = 'ModelError'
    this.status = status
    this.kind = kind
  }
}

const ANTHROPIC_MESSAGES = 'https://api.anthropic.com/v1/messages'
const ANTHROPIC_VERSION = '2023-06-01'

/** The real call. `fetchImpl` is handed in, so no test can reach the network by accident. */
export function anthropicCall(opts: { key: string; model: string; effort: 'low' | 'medium' | 'high'; fetchImpl: typeof fetch; signal?: AbortSignal }): ModelCall {
  // Some models in the approved catalogue refuse the effort setting: the first refusal that
  // names it turns it off for the rest of this turn, and the same request goes again without it.
  let withEffort = true
  const send = (req: Parameters<ModelCall>[0]) => opts.fetchImpl(ANTHROPIC_MESSAGES, {
    method: 'POST',
    signal: opts.signal,
    headers: { 'x-api-key': opts.key, 'anthropic-version': ANTHROPIC_VERSION, 'content-type': 'application/json' },
    body: JSON.stringify({
      model: opts.model,
      max_tokens: req.maxTokens,
      system: req.system,
      messages: req.messages,
      tools: req.tools,
      ...(withEffort ? { output_config: { effort: opts.effort } } : {}),
    }),
  })
  return async (req) => {
    let res = await send(req)
    if (!res.ok) {
      let text = await res.text().catch(() => '')
      if (res.status === 400 && withEffort && /effort|output_config/i.test(text)) {
        withEffort = false
        res = await send(req)
        text = res.ok ? '' : await res.text().catch(() => '')
      }
      if (!res.ok) throw new ModelError(res.status, errorKind(res.status, text), `the model call failed (${res.status})`)
    }
    const body = await res.json() as ModelReply
    if (!body || !Array.isArray(body.content)) throw new ModelError(502, 'other', 'the model answered without content')
    return body
  }
}

export function errorKind(status: number, body: string): ModelError['kind'] {
  if (status === 401 || status === 403) return 'key'
  if (status === 413) return 'too_large'
  if (status === 429 || status === 529 || status >= 500) return 'busy'
  if (status === 400 && /image|dimension|pixel/i.test(body)) return 'image_too_big'
  return 'other'
}

/**
 * The reply's words: every text block of the final message, in order. Never
 * read by position: a reply may begin with a thinking block, and text between
 * tool calls can arrive in several blocks.
 */
export function replyText(reply: Pick<ModelReply, 'content'> | null | undefined): string {
  return (reply?.content ?? [])
    .filter((b) => b && b.type === 'text' && typeof b.text === 'string')
    .map((b) => String(b.text))
    .join('\n\n')
    .trim()
}

/** A scripted model for tests: answers each request with the next reply, and keeps every request. */
export function fakeModel(script: (ModelReply | ((req: ModelRequest, n: number) => ModelReply | Promise<ModelReply>))[]): ModelCall & { requests: ModelRequest[] } {
  const requests: ModelRequest[] = []
  const call = (async (req: ModelRequest) => {
    requests.push(JSON.parse(JSON.stringify(req)))
    const step = script[requests.length - 1]
    if (!step) throw new ModelError(500, 'other', `the fake model has no reply number ${requests.length}`)
    return typeof step === 'function' ? await step(req, requests.length) : step
  }) as ModelCall & { requests: ModelRequest[] }
  call.requests = requests
  return call
}

// ── Which model: the registry, on the server ───────────────────────────────

/** The registry key the app's Settings lists (`src/lib/aiModels.js`); a test keeps the two equal. */
export const ASSISTANT_MODEL_KEY = 'assistant.turn'

/**
 * The floor when nobody chose a model: the app's own built-in for the
 * reasoning tier (`BUILTIN.REASONING` in `src/lib/aiModels.js`). This is the
 * one model name in the assistant's server code; a test keeps it equal to the
 * app's, so the two can never drift.
 */
export const BUILTIN_REASONING = 'claude-sonnet-5'

export type ModelSources = {
  user: () => Promise<string | null>
  workspace: () => Promise<string | null>
  platform: () => Promise<string | null>
  /** The approved catalogue: model ids not retired. */
  approved: () => Promise<string[]>
}

/**
 * The app's order (`resolveModel`): the person's choice, then the company's,
 * then the platform's, then the built-in floor. A chosen model that is not in
 * the approved catalogue falls back to the floor, as the app does for a
 * retired one. Null: even the floor is not approved (refused: no_model).
 */
export async function chooseModel(src: ModelSources): Promise<{ model: string; source: 'user' | 'workspace' | 'platform' | 'builtin' } | null> {
  const approved = new Set(await src.approved())
  for (const [source, read] of [['user', src.user], ['workspace', src.workspace], ['platform', src.platform]] as const) {
    const value = (await read())?.trim()
    if (!value) continue
    if (approved.has(value)) return { model: value, source }
    break
  }
  return approved.has(BUILTIN_REASONING) ? { model: BUILTIN_REASONING, source: 'builtin' } : null
}
