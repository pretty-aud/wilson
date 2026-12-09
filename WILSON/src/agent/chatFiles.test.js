/** @vitest-environment jsdom */
// The browser side of a chat file: read by its first bytes, uploaded with the
// kind's own type into the person's own folder, refused in the limits file's
// words, removed best effort, and the sweep asked at most once an hour.
import { describe, it, expect, vi } from 'vitest'

vi.mock('../cloud/edgeFunctions', () => ({ callEdgeFunction: vi.fn() }))
vi.mock('../cloud/auth/supabaseClient', () => ({ supabase: {} }))

import { readChatFile, uploadChatFile, deleteChatFiles, pingChatFilesSweep, uploadFailedWords } from './chatFiles'
import { chatFileKind, CHAT_FILES_BUCKET } from '../../supabase/functions/_shared/chatFileLimits.ts'

const U = '0f8a4c2e-1b3d-4e5f-8a9b-0c1d2e3f4a5b'
const C = 'b0c5e2c4-6f0e-4f7a-9a51-1f2d3c4b5a69'
const PNG = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]
const JPEG = [0xff, 0xd8, 0xff, 0xe0]
const file = (bytes, name, type, size) => {
  const f = new File([new Uint8Array([...bytes, ...new Array(16).fill(0)])], name, { type })
  if (size) Object.defineProperty(f, 'size', { value: size })
  return f
}
const fakeBucket = (answer) => {
  const calls = []
  const client = { storage: { from: (bucket) => ({
    upload: async (path, body, opts) => { calls.push({ bucket, path, body, opts }); return answer ?? { data: { path }, error: null } },
    remove: async (refs) => { calls.push({ bucket, remove: refs }); return { data: [], error: null } },
  }) } }
  return { client, calls }
}

describe('reading a file', () => {
  it('a picture is read as what its bytes are, whatever its name says', async () => {
    const got = await readChatFile(file(JPEG, 'still.png', 'image/png'))
    expect(got.kind.type).toBe('image/jpeg')
  })

  it('a file named .pdf that is not a PDF is refused in the limits file\'s words', async () => {
    const got = await readChatFile(file([0x50, 0x4b, 0x03, 0x04], 'deck.pdf', 'application/pdf'))
    expect(got.refused.message).toBe('deck.pdf is not a PDF, an image (PNG, JPEG, GIF or WebP) or a text file.')
  })

  it('a picture over 7 MB is refused, even under another name', async () => {
    const got = await readChatFile(file(PNG, 'board.webp', 'image/webp', 8 * 1024 * 1024))
    expect(got.refused).toBeTruthy()
  })

  it('a "text" file holding a NUL byte is not text, whatever its name says', async () => {
    const f = new File([new Uint8Array([0x48, 0x00, 0x49])], 'shot.txt', { type: 'text/plain' })
    const got = await readChatFile(f)
    expect(got.refused.message).toBe('shot.txt is not a PDF, an image (PNG, JPEG, GIF or WebP) or a text file.')
  })

  it('a text file is taken with its length in characters, counted as the server counts them', async () => {
    const f = new File(['x'.repeat(400010)], 'notes.md', { type: 'text/markdown' })
    expect(await readChatFile(f)).toEqual({ kind: chatFileKind('notes.md'), chars: 400010 })
    // UTF-8 "é" is two bytes and one character.
    expect(await readChatFile(new File(['café'], 'a.txt'))).toMatchObject({ chars: 4 })
    expect(await readChatFile(new File([new Uint8Array([0x25, 0x50, 0x44, 0x46, 0x2d])], 'a.pdf'))).toMatchObject({ chars: null })
  })
})

describe('uploading', () => {
  it('goes into the person\'s own folder, as the kind\'s own type, never overwriting', async () => {
    const { client, calls } = fakeBucket()
    const csv = new File(['a,b'], 'table.csv', { type: 'application/vnd.ms-excel' })
    const path = await uploadChatFile({ userId: U, conversation: C, file: csv, kind: chatFileKind('table.csv'), client })
    expect(path).toMatch(new RegExp(`^${U}/${C}/[0-9a-f-]{36}\\.csv$`))
    expect(calls[0].bucket).toBe(CHAT_FILES_BUCKET)
    expect(calls[0].opts).toMatchObject({ contentType: 'text/csv', upsert: false })
    // storage-js types a File's part by the File itself: the body must carry the kind's type.
    expect(calls[0].body).toBeInstanceOf(Blob)
    expect(calls[0].body.type).toBe('text/csv')
    expect(calls[0].body.size).toBe(csv.size)
  })

  it('a refusal by Storage is a sentence, the size one in the limits file\'s words', async () => {
    const big = fakeBucket({ data: null, error: { statusCode: '413', message: 'Payload too large' } })
    await expect(uploadChatFile({ userId: U, conversation: C, file: new File(['x'], 'reel.pdf'), kind: chatFileKind('reel.pdf'), client: big.client }))
      .rejects.toThrow('reel.pdf is over 30 MB.')
    const other = fakeBucket({ data: null, error: { statusCode: '403', message: 'new row violates row-level security policy' } })
    await expect(uploadChatFile({ userId: U, conversation: C, file: new File(['x'], 'reel.pdf'), kind: chatFileKind('reel.pdf'), client: other.client }))
      .rejects.toThrow(uploadFailedWords('reel.pdf'))
  })

  it('the bucket\'s cap is said in the limits file\'s words, not as a failed upload', async () => {
    const calls = []
    const client = { rpc: async (fn) => { calls.push(fn); return { data: 50, error: null } }, storage: { from: () => ({ upload: async () => ({ data: null, error: { statusCode: '403', message: 'new row violates row-level security policy' } }) }) } }
    await expect(uploadChatFile({ userId: U, conversation: C, file: new File(['x'], 'a.pdf'), kind: chatFileKind('a.pdf'), client }))
      .rejects.toThrow('You have 50 files in the chat from the last day, the most it holds. Each leaves a day after it was attached.')
    expect(calls).toEqual(['assistant_files_today'])
  })

  it('no person yet: the sentence asks for a sign-in, and nothing is uploaded', async () => {
    const { client, calls } = fakeBucket()
    await expect(uploadChatFile({ userId: null, conversation: C, file: new File(['x'], 'a.pdf'), kind: chatFileKind('a.pdf'), client }))
      .rejects.toThrow('Sign in to your workspace to attach files.')
    expect(calls).toHaveLength(0)
  })

  it('a made-up conversation never shapes a path', async () => {
    const { client, calls } = fakeBucket()
    await expect(uploadChatFile({ userId: U, conversation: '../x', file: new File(['x'], 'a.pdf'), kind: chatFileKind('a.pdf'), client })).rejects.toThrow()
    expect(calls).toHaveLength(0)
  })
})

describe('removing and sweeping', () => {
  it('removes the given references from the bucket, and nothing when there are none', async () => {
    const { client, calls } = fakeBucket()
    await deleteChatFiles([`${U}/${C}/x.pdf`, null], client)
    await deleteChatFiles([], client)
    expect(calls).toEqual([{ bucket: CHAT_FILES_BUCKET, remove: [`${U}/${C}/x.pdf`] }])
  })

  it('asks the sweep at most once an hour from one window', () => {
    const t0 = Date.now() + 10 * 24 * 60 * 60 * 1000 // later than any ping this window made
    const call = vi.fn(async () => ({ ok: true }))
    expect(pingChatFilesSweep({ now: t0, call })).toBe(true)
    expect(pingChatFilesSweep({ now: t0 + 59 * 60 * 1000, call })).toBe(false)
    expect(pingChatFilesSweep({ now: t0 + 61 * 60 * 1000, call })).toBe(true)
    expect(call).toHaveBeenCalledTimes(2)
    expect(call.mock.calls[0][0]).toBe('assistant-files-sweep')
  })
})
