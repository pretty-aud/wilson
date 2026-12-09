/** @vitest-environment jsdom */
// Every limit and every sentence of a chat file comes from the one file,
// supabase/functions/_shared/chatFileLimits.ts. Here the browser's side is
// given a test double of that file with other numbers, and the chips say the
// double's sentences: the chat box keeps no number or sentence of its own.
// (The server's side is held by chatFileLimits.test.js and by the scan below.)
import { describe, it, expect, vi, afterEach } from 'vitest'
import { renderHook, act, waitFor, cleanup } from '@testing-library/react'
import { readFileSync, readdirSync, statSync } from 'node:fs'
import { join, relative, sep } from 'node:path'

vi.mock('../cloud/edgeFunctions', () => ({ callEdgeFunction: vi.fn() }))
vi.mock('../cloud/auth/supabaseClient', () => ({ supabase: {} }))

vi.mock('../../supabase/functions/_shared/chatFileLimits.ts', async (importOriginal) => {
  const real = await importOriginal()
  const MB = 1024 * 1024
  const double = { ...real.CHAT_FILE_LIMITS, fileBytes: 12 * MB, imageBytes: 3 * MB, files: 2, totalBytes: 20 * MB }
  return {
    ...real,
    CHAT_FILE_LIMITS: double,
    chatFileRefusal: (f) => real.chatFileRefusal(f, double),
    chatFilesRefusal: (list) => real.chatFilesRefusal(list, double),
    chatFileWords: () => real.chatFileWords(double),
    cutChatText: (t) => real.cutChatText(t, double),
  }
})

import { useChatFiles, readChatFile } from './chatFiles'

const MB = 1024 * 1024

afterEach(cleanup)

const U = '0f8a4c2e-1b3d-4e5f-8a9b-0c1d2e3f4a5b'
const C = 'b0c5e2c4-6f0e-4f7a-9a51-1f2d3c4b5a69'
const sized = (name, size, head = '%PDF-1.7') => {
  const f = new File([head], name, { type: 'application/pdf' })
  Object.defineProperty(f, 'size', { value: size })
  return f
}

describe('the chat box follows the one file', () => {
  it('its refusals change with the double\'s numbers', async () => {
    const upload = vi.fn(async ({ kind }) => `${U}/${C}/6d3a1e2f-7b8c-4d9e-8f0a-1b2c3d4e5f60${kind.ext[0]}`)
    const { result } = renderHook(() => useChatFiles({ userId: U, conversation: C, enabled: true, deps: { read: readChatFile, upload, remove: vi.fn() } }))
    act(() => result.current.add([sized('reel.pdf', 13 * MB)]))
    await waitFor(() => expect(result.current.chips[0]?.status).toBe('refused'))
    expect(result.current.chips[0].message).toBe('reel.pdf is over 12 MB.')
    act(() => result.current.add([sized('a.pdf', 1000), sized('b.pdf', 1000), sized('c.pdf', 1000)]))
    await waitFor(() => expect(result.current.chips.filter((c) => c.status === 'ready')).toHaveLength(2))
    expect(result.current.chips.find((c) => c.name === 'c.pdf').message).toBe('At most two files can go with one message.')
    expect(upload).toHaveBeenCalledTimes(2)
  })
})

describe('no other copy of a number or a sentence', () => {
  const ROOT = process.cwd() // the app folder: vitest runs there, and jsdom's import.meta.url is not a file
  const walk = (dir) => readdirSync(dir).flatMap((n) => {
    const p = join(dir, n)
    if (n === 'node_modules' || n.startsWith('.')) return []
    return statSync(p).isDirectory() ? walk(p) : [p]
  })
  const code = (p) => readFileSync(p, 'utf8').split('\n').filter((l) => !/^\s*(\/\/|\*|\/\*)/.test(l)).join('\n')
  const isTest = (p) => /\.test\.[jt]sx?$/.test(p)
  const files = [...walk(join(ROOT, 'src')), ...walk(join(ROOT, 'supabase', 'functions'))]
    .filter((p) => /\.(jsx?|tsx?)$/.test(p) && !isTest(p))
    .filter((p) => !p.endsWith(['_shared', 'chatFileLimits.ts'].join(sep)))

  it('no source file but the one says 30 MB, 7 MB, 60 MB or 400,000 characters for chat files', () => {
    const hits = files.filter((p) => {
      const c = code(p)
      return /\b(31457280|7340032|62914560)\b/.test(c) || /\b400_?000\b/.test(c) || /not a PDF, an image \(PNG/.test(c) || /files can go with one message/.test(c)
    }).map((p) => relative(ROOT, p))
    expect(hits).toEqual([])
  })

  it('CONTROL: the scan sees a copy when there is one', () => {
    expect(/\b(31457280|7340032|62914560)\b/.test('const MAX = 31457280')).toBe(true)
    expect(/not a PDF, an image \(PNG/.test('`${n} is not a PDF, an image (PNG, JPEG, GIF or WebP) or a text file.`')).toBe(true)
  })
})
