// The one file of chat-file limits (supabase/functions/_shared/chatFileLimits.ts):
// its numbers, its sentences word for word, and that a sentence follows its
// number when the number changes.
import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import {
  CHAT_FILE_LIMITS,
  CHAT_FILES_BUCKET,
  CHAT_FILE_KINDS,
  CHAT_FILE_ACCEPT,
  chatFileKind,
  chatFileKindOfBytes,
  chatFileSize,
  chatFileWords,
  chatFileRefusal,
  chatFilesRefusal,
  chatFilesToRead,
  cutChatText,
  chatFilePath,
  parseChatFilePath,
} from '../../supabase/functions/_shared/chatFileLimits.ts'

const MB = 1024 * 1024
const SOURCE = readFileSync(
  fileURLToPath(new URL('../../supabase/functions/_shared/chatFileLimits.ts', import.meta.url)),
  'utf8',
)

describe('the numbers', () => {
  it('are the agreed ones', () => {
    expect(CHAT_FILE_LIMITS).toEqual({
      fileBytes: 30 * MB,
      imageBytes: 7 * MB,
      files: 5,
      totalBytes: 60 * MB,
      textChars: 400000,
      keepHours: 24,
    })
    expect(Object.isFrozen(CHAT_FILE_LIMITS)).toBe(true)
    expect(CHAT_FILES_BUCKET).toBe('assistant-files')
  })

  it('keep an image under the provider\'s 10 MB once base64-encoded', () => {
    expect(Math.ceil(CHAT_FILE_LIMITS.imageBytes / 3) * 4).toBeLessThan(10 * 1000 * 1000)
  })

  it('the file is pure: no imports, no I/O, no clock', () => {
    expect(SOURCE).not.toMatch(/^\s*import\s/m)
    expect(SOURCE).not.toMatch(/\brequire\(|\bDeno\.|\bfetch\(|Date\.now|new Date\(|\bprocess\./)
  })
})

describe('the sentences', () => {
  it('say the plan\'s words with today\'s numbers', () => {
    const w = chatFileWords()
    expect(w.wrongKind('plan.zip')).toBe('plan.zip is not a PDF, an image (PNG, JPEG, GIF or WebP) or a text file.')
    expect(w.tooLarge('reel.pdf')).toBe('reel.pdf is over 30 MB.')
    expect(w.imageTooLarge('still.png')).toBe('still.png is over 7 MB, the limit for an image.')
    expect(w.tooMany).toBe('Only the newest five files of a conversation are read.')
    expect(w.tooMuch).toBe('These files are over 60 MB together.')
    expect(w.textCut).toBe('first 400,000 characters')
    expect(w.signedOut).toBe('Sign in to your workspace to attach files.')
  })

  it('follow their numbers when a number changes (a test double of the limits)', () => {
    const double = { ...CHAT_FILE_LIMITS, fileBytes: 12 * MB, imageBytes: 3 * MB, files: 3, totalBytes: 20 * MB, textChars: 1500 }
    const w = chatFileWords(double)
    expect(w.tooLarge('reel.pdf')).toBe('reel.pdf is over 12 MB.')
    expect(w.imageTooLarge('still.png')).toBe('still.png is over 3 MB, the limit for an image.')
    expect(w.tooMany).toBe('Only the newest three files of a conversation are read.')
    expect(w.tooMuch).toBe('These files are over 20 MB together.')
    expect(w.textCut).toBe('first 1,500 characters')
    expect(chatFileRefusal({ name: 'a.pdf', size: 13 * MB }, double)?.message).toBe('a.pdf is over 12 MB.')
    expect(chatFileRefusal({ name: 'a.pdf', size: 13 * MB })).toBeNull()
    expect(chatFilesRefusal([1, 2, 3, 4].map(() => ({ size: 1 })), double)?.code).toBe('too_many')
    expect(cutChatText('x'.repeat(2000), double).text).toHaveLength(1500)
    expect(chatFileWords({ ...double, files: 12 }).tooMany).toBe('Only the newest 12 files of a conversation are read.')
  })
})

describe('kinds', () => {
  it('are the ten agreed ones', () => {
    expect(CHAT_FILE_KINDS.map((k) => k.ext[0])).toEqual(['.pdf', '.png', '.jpg', '.gif', '.webp', '.txt', '.md', '.csv', '.tsv', '.json'])
    for (const k of CHAT_FILE_KINDS) {
      for (const e of k.ext) expect(CHAT_FILE_ACCEPT.split(',')).toContain(e)
    }
  })

  it('are found by extension first, else by type', () => {
    expect(chatFileKind('Brief.PDF', '')?.type).toBe('application/pdf')
    expect(chatFileKind('photo.jpeg', 'image/png')?.type).toBe('image/jpeg')
    expect(chatFileKind('notes.md', '')?.cls).toBe('text')
    expect(chatFileKind('data.csv', 'application/vnd.ms-excel')?.type).toBe('text/csv')
    expect(chatFileKind('image', 'image/png')?.type).toBe('image/png')
    expect(chatFileKind('clip', 'image/jpg')?.type).toBe('image/jpeg')
    expect(chatFileKind('plan.zip', 'application/zip')).toBeNull()
    expect(chatFileKind('deck.pptx', '')).toBeNull()
    expect(chatFileKind('.env', 'text/plain')?.type).toBe('text/plain') // a dotfile has no extension
    expect(chatFileKind('noext', '')).toBeNull()
  })

  it('read a stored path the same way', () => {
    expect(chatFileKind('u-1/c-1/f-1.webp')?.type).toBe('image/webp')
    expect(chatFileKind('u-1/c.1/f-1')).toBeNull()
  })

  it('are told by their first bytes for PDF and images', () => {
    const b = (...xs) => new Uint8Array([...xs, ...new Array(12).fill(0)])
    expect(chatFileKindOfBytes(b(0x25, 0x50, 0x44, 0x46, 0x2d))?.type).toBe('application/pdf')
    expect(chatFileKindOfBytes(b(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a))?.type).toBe('image/png')
    expect(chatFileKindOfBytes(b(0xff, 0xd8, 0xff, 0xe0))?.type).toBe('image/jpeg')
    expect(chatFileKindOfBytes(b(0x47, 0x49, 0x46, 0x38, 0x39, 0x61))?.type).toBe('image/gif')
    expect(chatFileKindOfBytes(b(0x52, 0x49, 0x46, 0x46, 1, 2, 3, 4, 0x57, 0x45, 0x42, 0x50))?.type).toBe('image/webp')
    expect(chatFileKindOfBytes(b(0x52, 0x49, 0x46, 0x46, 1, 2, 3, 4, 0x57, 0x41, 0x56, 0x45))).toBeNull() // RIFF WAVE
    expect(chatFileKindOfBytes(b(0x50, 0x4b, 0x03, 0x04))).toBeNull() // a zip
    expect(chatFileKindOfBytes(new Uint8Array([0x25, 0x50]))).toBeNull()
  })
})

describe('one file', () => {
  it('is refused with the right sentence, in order: kind, empty, size, image size', () => {
    expect(chatFileRefusal({ name: 'plan.zip', type: 'application/zip', size: 10 })?.code).toBe('wrong_kind')
    expect(chatFileRefusal({ name: 'blank.txt', type: 'text/plain', size: 0 })).toEqual({ code: 'empty', message: 'blank.txt is empty.' })
    expect(chatFileRefusal({ name: 'reel.pdf', type: 'application/pdf', size: 30 * MB + 1 })?.message).toBe('reel.pdf is over 30 MB.')
    expect(chatFileRefusal({ name: 'still.png', type: 'image/png', size: 7 * MB + 1 })?.code).toBe('image_too_large')
  })

  it('passes at exactly the limit', () => {
    expect(chatFileRefusal({ name: 'reel.pdf', size: 30 * MB })).toBeNull()
    expect(chatFileRefusal({ name: 'still.png', size: 7 * MB })).toBeNull()
    expect(chatFileRefusal({ name: 'table.csv', size: 29 * MB })).toBeNull()
  })
})

describe('several files', () => {
  it('more than five, or over 60 MB together, may not go in one message', () => {
    expect(chatFilesRefusal([1, 2, 3, 4, 5].map(() => ({ size: MB })))).toBeNull()
    expect(chatFilesRefusal([1, 2, 3, 4, 5, 6].map(() => ({ size: MB })))?.code).toBe('too_many')
    expect(chatFilesRefusal([{ size: 30 * MB }, { size: 30 * MB }])).toBeNull()
    expect(chatFilesRefusal([{ size: 30 * MB }, { size: 30 * MB }, { size: 1 }])?.message).toBe('These files are over 60 MB together.')
  })

  it('a turn reads the newest five, within 60 MB, oldest first', () => {
    const files = [1, 2, 3, 4, 5, 6, 7].map((n) => ({ id: n, size: MB }))
    expect(chatFilesToRead(files).map((f) => f.id)).toEqual([3, 4, 5, 6, 7])
    const big = [{ id: 'a', size: 5 * MB }, { id: 'b', size: 30 * MB }, { id: 'c', size: 30 * MB }, { id: 'd', size: 1 }]
    expect(chatFilesToRead(big).map((f) => f.id)).toEqual(['c', 'd']) // b would pass 60 MB; a older still is not reached
    const fits = [{ id: 'a', size: 25 * MB }, { id: 'b', size: 30 * MB }, { id: 'c', size: 20 * MB }, { id: 'd', size: 1 }]
    expect(chatFilesToRead(fits).map((f) => f.id)).toEqual(['b', 'c', 'd'])
    expect(chatFilesToRead([])).toEqual([])
  })
})

describe('text', () => {
  it('is cut at 400,000 characters, never in the middle of a character', () => {
    expect(cutChatText('short')).toEqual({ text: 'short', cut: false })
    const long = 'a'.repeat(400000 + 10)
    expect(cutChatText(long).text).toHaveLength(400000)
    expect(cutChatText(long).cut).toBe(true)
    const emoji = 'a'.repeat(399999) + '\u{1F600}' + 'b'
    const cut = cutChatText(emoji).text
    expect(cut).toHaveLength(399999)
    expect(cut.endsWith('a')).toBe(true)
  })
})

describe('sizes and paths', () => {
  it('show sizes the way the refusals say them', () => {
    expect(chatFileSize(30 * MB)).toBe('30 MB')
    expect(chatFileSize(2.1 * MB)).toBe('2.1 MB')
    expect(chatFileSize(640 * 1024)).toBe('640 KB')
    expect(chatFileSize(12)).toBe('12 B')
    expect(chatFileSize(-1)).toBe('')
  })

  const U = '0f8a4c2e-1b3d-4e5f-8a9b-0c1d2e3f4a5b'
  const C = 'b0c5e2c4-6f0e-4f7a-9a51-1f2d3c4b5a69'
  const F = '6d3a1e2f-7b8c-4d9e-8f0a-1b2c3d4e5f60'

  it('a stored file rests under its owner\'s first folder, by uuids only', () => {
    expect(chatFilePath(U, C, F, chatFileKind('brief.PDF'))).toBe(`${U}/${C}/${F}.pdf`)
    expect(chatFilePath(U.toUpperCase(), C, F, chatFileKind('x.jpeg'))).toBe(`${U}/${C}/${F}.jpg`)
  })

  it('a made-up value can never shape a path', () => {
    const kind = chatFileKind('a.pdf')
    const bad = ['', 'c-1', '../x', `${C}/..`, `${U}/${C}`, 'not-a-uuid', `${C} `, null, undefined, 42]
    for (const b of bad) {
      expect(() => chatFilePath(b, C, F, kind)).toThrow()
      expect(() => chatFilePath(U, b, F, kind)).toThrow()
      expect(() => chatFilePath(U, C, b, kind)).toThrow()
    }
    expect(() => chatFilePath(U, C, F, null)).toThrow()
    expect(() => chatFilePath(U, C, F, { cls: 'text', type: 'text/x-sh', ext: ['.sh'], aliases: [] })).toThrow()
  })

  it('a stored reference parses only in its exact shape', () => {
    expect(parseChatFilePath(`${U}/${C}/${F}.pdf`)).toEqual({ userId: U, conversation: C, fileId: F, kind: chatFileKind('a.pdf') })
    expect(parseChatFilePath(`${U}/${C}/${F}.jpg`)?.kind.type).toBe('image/jpeg')
    for (const bad of [
      `${U}/${C}/${F}.jpeg`, // the stored extension is always the kind's first
      `${U}/${C}/${F}.PDF`,
      `${U.toUpperCase()}/${C}/${F}.pdf`,
      `${U}/${C}/${F}`,
      `${U}/${C}/${F}.pdf.exe`,
      `${U}/${C}/x/${F}.pdf`,
      `${U}/${F}.pdf`,
      `/${U}/${C}/${F}.pdf`,
      `${U}/../${F}.pdf`,
      `${U}/${C}/${F}.zip`,
      '',
      null,
    ]) {
      expect(parseChatFilePath(bad)).toBeNull()
    }
  })
})
