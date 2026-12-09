// =============================================================================
// assistant-tick/handler.ts: the door the hourly knock comes through.
//
// The database's own timer posts { "ticket": "<uuid>" } here once an hour
// (0170). Nothing else in a request is read. In order:
//   1. POST only.
//   2. A flood guard keyed on the caller's address, FAILING CLOSED: nobody is
//      known yet, so the limiter is the only volume control, and when it
//      cannot be asked the request is refused.
//   3. The body, at most 1 KiB, must be exactly a ticket id (a uuid).
//   4. The ticket is claimed with the server key (assistant_tick_claim): it
//      must exist, be under two minutes old and unclaimed. An invented,
//      replayed or old id is refused (403) and nothing runs.
//   5. 202, empty; the tick runs after the answer.
// The caller gives no input to the work: which companies, steps and rows is
// read from the database by the tick itself.
// =============================================================================

export type TickHandlerDeps = {
  /** Count this request against the flood guard; true = over the limit OR the guard could not be asked. */
  flooded: (address: string) => Promise<boolean>
  /** True exactly once for a live ticket. */
  claim: (ticket: string) => Promise<boolean>
  address: (headers: Headers) => string | null
  waitUntil: (p: Promise<unknown>) => void
  work: () => Promise<unknown>
}

export const TICK_BODY_MAX = 1024
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/

const plain = (status: number, code: string) =>
  new Response(code, { status, headers: { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store' } })

async function readCapped(req: Request): Promise<string | null> {
  const declared = Number(req.headers.get('content-length') ?? '')
  if (Number.isFinite(declared) && declared > TICK_BODY_MAX) return null
  if (!req.body) return ''
  const reader = req.body.getReader()
  const chunks: Uint8Array[] = []
  let size = 0
  for (;;) {
    const { done, value } = await reader.read()
    if (done) break
    size += value.byteLength
    if (size > TICK_BODY_MAX) {
      try { await reader.cancel() } catch { /* the body is refused either way */ }
      return null
    }
    chunks.push(value)
  }
  const all = new Uint8Array(size)
  let at = 0
  for (const c of chunks) { all.set(c, at); at += c.byteLength }
  return new TextDecoder().decode(all)
}

/** The ticket id of a body that is exactly { "ticket": "<uuid>" }, else null. */
export function ticketOf(text: string): string | null {
  let v: unknown
  try { v = JSON.parse(text) } catch { return null }
  if (!v || typeof v !== 'object' || Array.isArray(v)) return null
  const keys = Object.keys(v as Record<string, unknown>)
  if (keys.length !== 1 || keys[0] !== 'ticket') return null
  const t = (v as Record<string, unknown>).ticket
  return typeof t === 'string' && UUID_RE.test(t) ? t : null
}

export async function handleTick(req: Request, deps: TickHandlerDeps): Promise<Response> {
  if (req.method !== 'POST') return plain(405, 'method_not_allowed')
  const address = deps.address(req.headers) ?? 'unknown'
  let flooded = true
  try { flooded = await deps.flooded(address) } catch { flooded = true }
  if (flooded) return plain(429, 'rate_limited')
  const text = await readCapped(req).catch(() => null)
  if (text === null) return plain(413, 'too_large')
  const ticket = ticketOf(text)
  if (!ticket) return plain(400, 'bad_request')
  let ok = false
  try { ok = await deps.claim(ticket) } catch { ok = false }
  if (!ok) return plain(403, 'refused')
  deps.waitUntil(deps.work().catch(() => {}))
  return new Response(null, { status: 202, headers: { 'cache-control': 'no-store' } })
}
