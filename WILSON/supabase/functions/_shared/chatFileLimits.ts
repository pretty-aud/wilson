// =============================================================================
// _shared/chatFileLimits.ts — the files a person may attach in the pet's chat
// box: which kinds, how large, how many, and the sentences that refuse one.
//
// The ONE definition. The chat box (src/agent/chatFiles.js) checks a file
// with it before uploading, and the assistant-chat endpoint checks every
// reference with it again before a turn reads the file. A number or a
// sentence changes here and nowhere else.
//
// Pure: no imports, no I/O, no clock, no globals. Deno runs it; Vite and
// Vitest import it as TypeScript.
//
// The numbers are not bound by what fits inside one model request: a file
// rests in WILSON's private bucket `assistant-files`, and for the length of
// one turn the server hands a PDF or an image to the AI provider's file store
// by reference. The provider's own ceilings, read in its documentation on
// 2026-12-09: 10 MB an image once base64-encoded (7 MB becomes about 9.3 MB),
// 8000 x 8000 pixels an image, 500 MB a stored file, 600 pages a PDF.
// =============================================================================

export type ChatFileClass = 'pdf' | 'image' | 'text'

export type ChatFileKind = {
  readonly cls: ChatFileClass
  /** The type the file is stored and read as. */
  readonly type: string
  /** Lower-case extensions with their dot. The first is the one a stored file gets. */
  readonly ext: readonly string[]
  /** Other types a browser or an operating system reports for the same kind. */
  readonly aliases: readonly string[]
}

const MB = 1024 * 1024

export const CHAT_FILE_LIMITS = Object.freeze({
  /** Bytes of one file. */
  fileBytes: 30 * MB,
  /** Bytes of one image (PNG, JPEG, GIF or WebP). */
  imageBytes: 7 * MB,
  /** Only the newest this many files of a conversation are read. */
  files: 5,
  /** Bytes of the files one turn reads, together. */
  totalBytes: 60 * MB,
  /** Characters of a text file that a turn reads; the rest is cut. */
  textChars: 400000,
  /** Hours a stored file is kept before the sweep removes it. */
  keepHours: 24,
})

export type ChatFileLimits = {
  readonly fileBytes: number
  readonly imageBytes: number
  readonly files: number
  readonly totalBytes: number
  readonly textChars: number
  readonly keepHours: number
}

/** WILSON's private bucket for chat files. A person writes and reads only under their own first folder. */
export const CHAT_FILES_BUCKET = 'assistant-files'

export const CHAT_FILE_KINDS: readonly ChatFileKind[] = Object.freeze([
  { cls: 'pdf', type: 'application/pdf', ext: ['.pdf'], aliases: [] },
  { cls: 'image', type: 'image/png', ext: ['.png'], aliases: [] },
  { cls: 'image', type: 'image/jpeg', ext: ['.jpg', '.jpeg'], aliases: ['image/jpg', 'image/pjpeg'] },
  { cls: 'image', type: 'image/gif', ext: ['.gif'], aliases: [] },
  { cls: 'image', type: 'image/webp', ext: ['.webp'], aliases: [] },
  { cls: 'text', type: 'text/plain', ext: ['.txt'], aliases: [] },
  { cls: 'text', type: 'text/markdown', ext: ['.md', '.markdown'], aliases: ['text/x-markdown'] },
  { cls: 'text', type: 'text/csv', ext: ['.csv'], aliases: [] },
  { cls: 'text', type: 'text/tab-separated-values', ext: ['.tsv'], aliases: [] },
  { cls: 'text', type: 'application/json', ext: ['.json'], aliases: [] },
] as ChatFileKind[])

/** For `<input type="file" accept>`: every extension and type the chat box takes. */
export const CHAT_FILE_ACCEPT: string = CHAT_FILE_KINDS
  .flatMap((k) => [...k.ext, k.type])
  .join(',')

function extensionOf(name: string): string {
  const s = String(name || '')
  const slash = Math.max(s.lastIndexOf('/'), s.lastIndexOf('\\'))
  const base = s.slice(slash + 1)
  const dot = base.lastIndexOf('.')
  return dot > 0 ? base.slice(dot).toLowerCase() : ''
}

/**
 * The kind of a file, by the extension of its name, else (no extension) by
 * its type. Null when the chat box does not take it. A path works as a name,
 * so the server finds the kind of a stored reference the same way.
 */
export function chatFileKind(name: string, type?: string | null): ChatFileKind | null {
  const ext = extensionOf(name)
  if (ext) return CHAT_FILE_KINDS.find((k) => k.ext.includes(ext)) ?? null
  const t = String(type || '').toLowerCase().split(';')[0].trim()
  if (!t) return null
  return CHAT_FILE_KINDS.find((k) => k.type === t || k.aliases.includes(t)) ?? null
}

function startsWith(head: Uint8Array, bytes: readonly number[], at = 0): boolean {
  if (head.length < at + bytes.length) return false
  return bytes.every((b, i) => head[at + i] === b)
}

/**
 * The kind a file's first bytes show (at least 12), for the kinds that carry
 * a signature: PDF and the four images. Null when none matches. A file whose
 * name says .png but whose bytes are a JPEG is read as the JPEG it is.
 */
export function chatFileKindOfBytes(head: Uint8Array): ChatFileKind | null {
  const of = (type: string) => CHAT_FILE_KINDS.find((k) => k.type === type) ?? null
  if (startsWith(head, [0x25, 0x50, 0x44, 0x46, 0x2d])) return of('application/pdf') // %PDF-
  if (startsWith(head, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) return of('image/png')
  if (startsWith(head, [0xff, 0xd8, 0xff])) return of('image/jpeg')
  if (startsWith(head, [0x47, 0x49, 0x46, 0x38])) return of('image/gif') // GIF8
  if (startsWith(head, [0x52, 0x49, 0x46, 0x46]) && startsWith(head, [0x57, 0x45, 0x42, 0x50], 8)) {
    return of('image/webp') // RIFF....WEBP
  }
  return null
}

/** A whole number as the sentences say it: in words up to ten, else in figures. */
function countWord(n: number): string {
  const words = ['no', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten']
  return Number.isInteger(n) && n >= 0 && n <= 10 ? words[n] : figures(n)
}

/** 400000 -> "400,000". */
function figures(n: number): string {
  return String(Math.round(n)).replace(/\B(?=(\d{3})+(?!\d))/g, ',')
}

/** Bytes as the chat box shows them: "30 MB", "2.1 MB", "640 KB", "12 B". */
export function chatFileSize(bytes: number): string {
  const b = Number(bytes)
  if (!Number.isFinite(b) || b < 0) return ''
  if (b < 1024) return `${Math.round(b)} B`
  const units = ['KB', 'MB', 'GB']
  let v = b / 1024
  let i = 0
  while (v >= 1024 && i < units.length - 1) { v /= 1024; i += 1 }
  const shown = v >= 10 || Number.isInteger(v) ? String(Math.round(v)) : v.toFixed(1)
  return `${shown} ${units[i]}`
}

export type ChatFileRefusalCode =
  | 'wrong_kind'
  | 'empty'
  | 'too_large'
  | 'image_too_large'
  | 'too_many'
  | 'too_much'

export type ChatFileRefusal = { code: ChatFileRefusalCode; message: string }

/** The sentences, built from the numbers, so a changed number changes its sentence. */
export function chatFileWords(limits: ChatFileLimits = CHAT_FILE_LIMITS) {
  return {
    wrongKind: (name: string) => `${name} is not a PDF, an image (PNG, JPEG, GIF or WebP) or a text file.`,
    empty: (name: string) => `${name} is empty.`,
    tooLarge: (name: string) => `${name} is over ${chatFileSize(limits.fileBytes)}.`,
    imageTooLarge: (name: string) => `${name} is over ${chatFileSize(limits.imageBytes)}, the limit for an image.`,
    tooMany: `Only the newest ${countWord(limits.files)} files of a conversation are read.`,
    tooMuch: `These files are over ${chatFileSize(limits.totalBytes)} together.`,
    textCut: `first ${figures(limits.textChars)} characters`,
    signedOut: 'Sign in to your workspace to attach files.',
  }
}

/** Why one file may not be attached, or null when it may. */
export function chatFileRefusal(
  file: { name: string; type?: string | null; size: number },
  limits: ChatFileLimits = CHAT_FILE_LIMITS,
): ChatFileRefusal | null {
  const words = chatFileWords(limits)
  const name = String(file?.name || 'This file')
  const kind = chatFileKind(name, file?.type)
  if (!kind) return { code: 'wrong_kind', message: words.wrongKind(name) }
  const size = Number(file?.size)
  if (!Number.isFinite(size) || size <= 0) return { code: 'empty', message: words.empty(name) }
  if (size > limits.fileBytes) return { code: 'too_large', message: words.tooLarge(name) }
  if (kind.cls === 'image' && size > limits.imageBytes) {
    return { code: 'image_too_large', message: words.imageTooLarge(name) }
  }
  return null
}

/** Why these files may not go together in one message (too many, then too much), or null. */
export function chatFilesRefusal(
  files: readonly { size: number }[],
  limits: ChatFileLimits = CHAT_FILE_LIMITS,
): ChatFileRefusal | null {
  const words = chatFileWords(limits)
  if (files.length > limits.files) return { code: 'too_many', message: words.tooMany }
  const total = files.reduce((sum, f) => sum + (Number(f.size) || 0), 0)
  if (total > limits.totalBytes) return { code: 'too_much', message: words.tooMuch }
  return null
}

/**
 * The files a turn reads, from a conversation's files given oldest first:
 * the newest ones, at most `files` of them and at most `totalBytes`
 * together, stopping at the first that would pass either bound. Returned
 * oldest first.
 */
export function chatFilesToRead<T extends { size: number }>(
  files: readonly T[],
  limits: ChatFileLimits = CHAT_FILE_LIMITS,
): T[] {
  const read: T[] = []
  let total = 0
  for (let i = files.length - 1; i >= 0 && read.length < limits.files; i -= 1) {
    const size = Number(files[i].size) || 0
    if (total + size > limits.totalBytes) break
    total += size
    read.unshift(files[i])
  }
  return read
}

/** A text file's text as a turn reads it: the first `textChars` characters, never half a character. */
export function cutChatText(
  text: string,
  limits: ChatFileLimits = CHAT_FILE_LIMITS,
): { text: string; cut: boolean } {
  const s = String(text ?? '')
  if (s.length <= limits.textChars) return { text: s, cut: false }
  let end = limits.textChars
  const last = s.charCodeAt(end - 1)
  if (last >= 0xd800 && last <= 0xdbff) end -= 1 // a high surrogate whose pair would be cut off
  return { text: s.slice(0, end), cut: true }
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/

function uuidOrNull(value: unknown): string | null {
  const s = typeof value === 'string' ? value.toLowerCase() : ''
  return UUID.test(s) ? s : null
}

/**
 * Where a person's file rests in the bucket: `<user>/<conversation>/<file id><ext>`,
 * each of the three a uuid. Anything else throws, so a made-up value can never
 * shape a path.
 */
export function chatFilePath(userId: string, conversation: string, fileId: string, kind: ChatFileKind): string {
  const user = uuidOrNull(userId)
  const conv = uuidOrNull(conversation)
  const file = uuidOrNull(fileId)
  if (!user || !conv || !file || !kind || !CHAT_FILE_KINDS.includes(kind)) {
    throw new Error('A chat file path needs three uuids and a known kind.')
  }
  return `${user}/${conv}/${file}${kind.ext[0]}`
}

/**
 * The parts of a stored reference, or null when it is not exactly
 * `<uuid>/<uuid>/<uuid><ext of a known kind>`, all lower case.
 */
export function parseChatFilePath(path: string): { userId: string; conversation: string; fileId: string; kind: ChatFileKind } | null {
  const parts = typeof path === 'string' ? path.split('/') : []
  if (parts.length !== 3) return null
  const [userId, conversation, base] = parts
  const dot = base.indexOf('.')
  if (dot < 0) return null
  const fileId = base.slice(0, dot)
  const kind = CHAT_FILE_KINDS.find((k) => k.ext[0] === base.slice(dot)) ?? null
  if (!kind || uuidOrNull(userId) !== userId || uuidOrNull(conversation) !== conversation || uuidOrNull(fileId) !== fileId) {
    return null
  }
  return { userId, conversation, fileId, kind }
}
