// Migration 0168 cannot import the one limits file, so its numbers are a
// copy. This pins the copy to supabase/functions/_shared/chatFileLimits.ts:
// change a number there and this fails until the SQL says the same.
import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { CHAT_FILE_LIMITS, CHAT_FILE_KINDS, CHAT_FILES_BUCKET } from '../../supabase/functions/_shared/chatFileLimits.ts'

const SQL = readFileSync(
  fileURLToPath(new URL('../../supabase/migrations/0168_assistant_files.sql', import.meta.url)),
  'utf8',
)
// Code only: comments may say anything.
const CODE = SQL.split('\n').map((l) => l.replace(/--.*$/, '')).join('\n')

describe('0168 says what the limits file says', () => {
  it('the bucket, its size limit and its ten types', () => {
    expect(CODE).toContain(`'${CHAT_FILES_BUCKET}'`)
    const insert = CODE.slice(CODE.indexOf('INSERT INTO storage.buckets'), CODE.indexOf('ON CONFLICT (id)'))
    expect(insert).toContain(String(CHAT_FILE_LIMITS.fileBytes))
    const types = [...insert.matchAll(/'([a-z]+\/[a-z.+-]+)'/g)].map((m) => m[1]).sort()
    expect(types).toEqual(CHAT_FILE_KINDS.map((k) => k.type).sort())
  })

  it('the rule checks the same sizes', () => {
    const fn = CODE.slice(CODE.indexOf('FUNCTION public.assistant_file_ok'), CODE.indexOf('COMMENT ON FUNCTION public.assistant_file_ok'))
    expect(fn).toContain(`size <= ${CHAT_FILE_LIMITS.fileBytes}`)
    expect(fn).toContain(`size <= ${CHAT_FILE_LIMITS.imageBytes}`)
    expect(fn.match(/size <= \d+/g)).toHaveLength(2)
  })

  it('the rule knows exactly the kinds, each extension with its type', () => {
    const fn = CODE.slice(CODE.indexOf('FUNCTION public.assistant_file_ok'), CODE.indexOf('COMMENT ON FUNCTION public.assistant_file_ok'))
    const alternation = fn.match(/\\\.\(([a-z|]+)\)\$/)[1].split('|').sort()
    expect(alternation).toEqual(CHAT_FILE_KINDS.map((k) => k.ext[0].slice(1)).sort())
    const pairs = [...fn.matchAll(/WHEN '([a-z]+)'\s+THEN '([^']+)'/g)].map((m) => `${m[1]} ${m[2]}`).sort()
    expect(pairs).toEqual(CHAT_FILE_KINDS.map((k) => `${k.ext[0].slice(1)} ${k.type}`).sort())
  })

  it('the day is the same day, at the read, in the count and in the sweep\'s list', () => {
    const days = [...CODE.matchAll(/interval '(\d+) hours'/g)].map((m) => Number(m[1]))
    expect(days).toHaveLength(3)
    for (const d of days) expect(d).toBe(CHAT_FILE_LIMITS.keepHours)
  })

  it('the files one person may have at once are the limits file\'s number', () => {
    expect(CODE).toContain(`public.assistant_files_today() < ${CHAT_FILE_LIMITS.dayFiles}`)
    expect(CODE.match(/assistant_files_today\(\) < \d+/g)).toHaveLength(1)
  })
})
