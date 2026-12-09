// =============================================================================
// _shared/chatFilesSweep.ts — one pass of the chat-files sweep.
//
// The two doors are given to it: the list of names at least a day old (0168's
// assistant_files_expired, service role only) and the Storage API's remove,
// which takes away the file's bytes as well as its row. No Deno, no network:
// assistant-files-sweep wires the real doors; tests give fakes.
// =============================================================================

export type SweepDoors = {
  /** Names in the chat-files bucket at least a day old, oldest first, at most `limit`. */
  expired: (limit: number) => Promise<string[]>
  /** Remove these names; answers how many Storage says it removed. */
  remove: (names: string[]) => Promise<number>
}

export type SweepResult = { removed: number; failed: number; more: boolean }

/** Names read in one pass, and how many go to Storage in one remove. */
export const SWEEP_PAGE = 500
export const SWEEP_CHUNK = 100

/**
 * One pass: read up to SWEEP_PAGE day-old names and remove them in chunks.
 * A chunk Storage refuses is counted as failed and the pass goes on; a list
 * that cannot be read throws (the caller answers server_error). `more` says
 * the page was full, so another pass may find more.
 */
export async function sweepChatFiles(doors: SweepDoors): Promise<SweepResult> {
  const names = await doors.expired(SWEEP_PAGE)
  let removed = 0
  for (let i = 0; i < names.length; i += SWEEP_CHUNK) {
    const chunk = names.slice(i, i + SWEEP_CHUNK)
    try {
      const n = Number(await doors.remove(chunk))
      removed += Number.isFinite(n) ? Math.max(0, Math.min(chunk.length, n)) : 0
    } catch (err) {
      // Counted below as failed. The message names no file.
      console.error(`chat-files sweep: a chunk was not removed: ${String((err as Error)?.message ?? err)}`)
    }
  }
  return { removed, failed: names.length - removed, more: names.length >= SWEEP_PAGE }
}
