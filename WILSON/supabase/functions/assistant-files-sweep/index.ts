// =============================================================================
// assistant-files-sweep — removes the chat files that turned a day old.
//
// The pet's chat box puts a person's files in WILSON's private bucket
// assistant-files (migration 0168). From the moment a file is 24 hours old the
// database refuses it to everyone; this function removes its BYTES, with the
// service role, through the Storage API: the only road that takes the body
// away with the row (Storage refuses a direct delete from its tables).
//
// Who calls it: the chat box of any active member, when a conversation
// starts, at most once an hour from one window (src/agent/chatFiles.js). It
// removes only files at least a day old, which nobody can read any more, so a
// call can do nothing a caller could use, and it needs no admin. A scheduled
// call every hour is the later timer's to add; until then a quiet company's
// day-old file waits, unreadable, for the next conversation anyone starts.
//
// It answers counts only, never a name: { removed, failed, more }.
// verify_jwt = false + in-function validation (_shared/memberGuard.ts), as
// every member function.
// =============================================================================

import { corsHeaders, reply } from '../_shared/adminGuard.ts'
import { requireActiveMember } from '../_shared/memberGuard.ts'
import { isRateLimited } from '../_shared/rateLimit.ts'
import { CHAT_FILES_BUCKET } from '../_shared/chatFileLimits.ts'
import { sweepChatFiles } from '../_shared/chatFilesSweep.ts'

/** Calls one person may make in an hour; the chat box makes at most one. */
const PER_HOUR = 12

Deno.serve(async (req: Request) => {
  if (req.method === 'OPTIONS') {
    return new Response(null, { status: 204, headers: corsHeaders })
  }
  if (req.method !== 'POST') return reply({ error: 'method_not_allowed' }, 405)

  const guard = await requireActiveMember(req)
  if (!guard.ok) return guard.res
  const { admin, callerId } = guard.ctx

  if (await isRateLimited(admin, 'assistant-files-sweep', callerId, PER_HOUR, 3600)) {
    return reply({ error: 'rate_limited' }, 429)
  }

  try {
    const result = await sweepChatFiles({
      expired: async (limit) => {
        const { data, error } = await admin.rpc('assistant_files_expired', { p_limit: limit })
        if (error) throw new Error(error.message)
        return (Array.isArray(data) ? data : [])
          .map((row: { name?: unknown }) => (typeof row?.name === 'string' ? row.name : ''))
          .filter(Boolean)
      },
      remove: async (names) => {
        const { data, error } = await admin.storage.from(CHAT_FILES_BUCKET).remove(names)
        if (error) throw new Error(error.message)
        return Array.isArray(data) ? data.length : 0
      },
    })
    console.log(JSON.stringify({ fn: 'assistant-files-sweep', ...result }))
    return reply(result)
  } catch (err) {
    console.error(`assistant-files-sweep: ${String((err as Error)?.message ?? err)}`)
    return reply({ error: 'server_error' }, 500)
  }
})
