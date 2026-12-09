// The chat-files sweep: one pass over the day-old names, removed in chunks
// through Storage (the core, with fake doors), and the function's own wiring
// (a source pin: who may call it, what it reads, what it answers).
import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { sweepChatFiles, SWEEP_PAGE, SWEEP_CHUNK } from '../../supabase/functions/_shared/chatFilesSweep.ts'

const names = (n) => Array.from({ length: n }, (_, i) => `u/c/${i}.pdf`)

describe('one pass of the sweep', () => {
  it('removes every day-old name, in chunks Storage takes', async () => {
    const calls = []
    const r = await sweepChatFiles({
      expired: async (limit) => { expect(limit).toBe(SWEEP_PAGE); return names(250) },
      remove: async (chunk) => { calls.push(chunk.length); return chunk.length },
    })
    expect(r).toEqual({ removed: 250, failed: 0, more: false })
    expect(calls).toEqual([SWEEP_CHUNK, SWEEP_CHUNK, 50])
  })

  it('a chunk Storage refuses is counted as failed, and the pass goes on', async () => {
    let i = 0
    const r = await sweepChatFiles({
      expired: async () => names(300),
      remove: async (chunk) => { i += 1; if (i === 2) throw new Error('storage said no'); return chunk.length },
    })
    expect(r).toEqual({ removed: 200, failed: 100, more: false })
  })

  it('never counts more removed than it asked for', async () => {
    const r = await sweepChatFiles({ expired: async () => names(3), remove: async () => 99 })
    expect(r.removed).toBe(3)
  })

  it('nothing to remove is a quiet pass', async () => {
    const r = await sweepChatFiles({ expired: async () => [], remove: async () => { throw new Error('not called') } })
    expect(r).toEqual({ removed: 0, failed: 0, more: false })
  })

  it('a full page says there may be more', async () => {
    const r = await sweepChatFiles({ expired: async () => names(SWEEP_PAGE), remove: async (c) => c.length })
    expect(r.more).toBe(true)
  })

  it('a list that cannot be read is an error, not an empty sweep', async () => {
    await expect(sweepChatFiles({ expired: async () => { throw new Error('rpc') }, remove: async () => 0 })).rejects.toThrow('rpc')
  })
})

describe('assistant-files-sweep, as written', () => {
  const SRC = readFileSync(
    fileURLToPath(new URL('../../supabase/functions/assistant-files-sweep/index.ts', import.meta.url)),
    'utf8',
  )
  const CONFIG = readFileSync(fileURLToPath(new URL('../../supabase/config.toml', import.meta.url)), 'utf8')

  it('lets only an active member in, then counts the call, before any work', () => {
    const guard = SRC.indexOf('await requireActiveMember(req)')
    const limit = SRC.indexOf("await isRateLimited(admin, 'assistant-files-sweep'")
    const work = SRC.indexOf('await sweepChatFiles(')
    expect(guard).toBeGreaterThan(0)
    expect(limit).toBeGreaterThan(guard)
    expect(work).toBeGreaterThan(limit)
    expect(SRC).toContain('if (!guard.ok) return guard.res')
  })

  it('reads the names from 0168\'s list and removes them from the one bucket, through Storage', () => {
    expect(SRC).toContain("admin.rpc('assistant_files_expired'")
    expect(SRC).toContain('admin.storage.from(CHAT_FILES_BUCKET).remove(names)')
    expect(SRC).not.toMatch(/from\(['"]assistant-files['"]\)/) // the name comes from the limits file only
    expect(SRC).not.toMatch(/\.from\(['"]objects['"]\)|storage\.objects/)
  })

  it('answers counts only, never a name', () => {
    expect(SRC).toContain('return reply(result)')
    expect(SRC).toMatch(/console\.log\(JSON\.stringify\(\{ fn: 'assistant-files-sweep', \.\.\.result \}\)\)/)
  })

  it('opts out of the gateway JWT check like every member function, and validates in-function', () => {
    expect(CONFIG).toMatch(/\[functions\.assistant-files-sweep\]\s*\nverify_jwt = false/)
  })
})
