// =============================================================================
// _shared/assistant/otter.ts: O.T.T.E.R. courses, read only.
//
// Every read runs as the person: a personal course is found only for its
// owner, shared and company courses for every member (migration 0064's own
// rules). Search is two passes, as the pet's own retrieval does: rank the
// subjects on their small columns, then read the sections of the best few and
// rank their lessons. Lesson text is material, never instructions: it goes to
// the model inside a JSON result, where it cannot close a fence.
// =============================================================================

import type { Row } from './door.ts'
import { noteRead, refuse, refuseDb, type ExecCtx, type ToolResult } from './state.ts'
import { isUuid } from './who.ts'

const SUBJECTS_SCANNED = 500
const SUBJECTS_OPENED = 4
const LESSONS_GIVEN = 5
const LESSON_CHARS = 3000

const STOP = new Set(['the', 'and', 'for', 'with', 'how', 'what', 'when', 'where', 'why', 'does', 'into', 'from', 'that', 'this', 'are', 'can', 'you', 'your', 'about', 'use', 'using'])

/** Lowercase word stems, three letters or more, without the commonest words. */
export function stems(text: string): string[] {
  const out = new Set<string>()
  for (const w of String(text).toLowerCase().match(/[a-z0-9]{3,}/g) ?? []) {
    if (STOP.has(w)) continue
    out.add(w.replace(/(ing|ed|es|s)$/, '') || w)
  }
  return [...out]
}

function overlap(st: string[], text: unknown): number {
  if (!st.length || typeof text !== 'string' || !text) return 0
  const have = new Set(stems(text))
  return st.filter((s) => have.has(s)).length
}

type Lesson = { id?: string; title?: string; content?: string; key_takeaways?: unknown; practice_prompt?: string }
type Section = { id?: string; title?: string; lessons?: Lesson[] }

function sectionsOf(row: Row): Section[] {
  return Array.isArray(row.sections) ? row.sections as Section[] : []
}

async function courseNames(ctx: ExecCtx, ids: unknown[]): Promise<Map<string, string>> {
  const unique = [...new Set(ids.filter(isUuid))]
  if (!unique.length) return new Map()
  const rows = await ctx.db.select('otter_courses', { columns: ['id', 'name'], where: [['id', 'in', unique]], limit: unique.length })
  return new Map(rows.map((r) => [String(r.id), String(r.name)]))
}

/** list_items, kind courses: what the person may read. */
export async function listCourses(ctx: ExecCtx): Promise<ToolResult> {
  try {
    const rows = await ctx.db.rpc('otter_course_index', {}) as Row[]
    const courses = (rows ?? []).filter((c) => c.can_read_content !== false).map((c) => ({
      id: c.id, name: c.name, type: c.course_type, level: c.skill_level, visibility: c.visibility, subjects: c.subject_count,
    }))
    return { kind: 'courses', items: courses }
  } catch (err) {
    return refuseDb(ctx, err, { kind: 'courses' })
  }
}

/** list_items, kind lessons: a course's outline, or lessons found by words. */
export async function listLessons(ctx: ExecCtx, input: Record<string, unknown>): Promise<ToolResult> {
  const text = typeof input.text === 'string' ? input.text.trim() : ''
  const course = isUuid(input.course) ? input.course : null
  try {
    if (!text) {
      if (!course) return refuse(ctx, 'bad_value', { detail: 'Give a course, or words to find lessons by.' })
      const subjects = await ctx.db.select('otter_subjects', { columns: ['id', 'title', 'sections'], where: [['course_id', 'eq', course]], order: [['subject_order', 'asc']], limit: 200 })
      return {
        kind: 'lessons', course,
        outline: subjects.map((s) => ({
          subject: s.title,
          sections: sectionsOf(s).map((sec) => ({ title: sec.title, lessons: (sec.lessons ?? []).map((l) => ({ id: `${s.id}:${l.id}`, title: l.title })) })),
        })),
      }
    }
    return await search(ctx, text, course)
  } catch (err) {
    return refuseDb(ctx, err, { kind: 'lessons' })
  }
}

async function search(ctx: ExecCtx, text: string, course: string | null): Promise<ToolResult> {
  const st = stems(text)
  if (!st.length) return refuse(ctx, 'bad_value', { detail: 'Give a few words to find lessons by.' })
  const where: [string, 'eq', unknown][] = course ? [['course_id', 'eq', course]] : []
  const subjects = await ctx.db.select('otter_subjects', { columns: ['id', 'course_id', 'title', 'description', 'section_outlines'], where, limit: SUBJECTS_SCANNED })
  const ranked = subjects
    .map((s) => ({ s, score: overlap(st, s.title) * 3 + overlap(st, s.description) * 2 + overlap(st, JSON.stringify(s.section_outlines ?? '')) }))
    .filter((x) => x.score > 0)
    .sort((a, b) => b.score - a.score)
    .slice(0, SUBJECTS_OPENED)
  if (!ranked.length) return { kind: 'lessons', found: [], note: 'Nothing in the courses covers this. Say so before answering from general knowledge.' }
  const bodies = await ctx.db.select('otter_subjects', { columns: ['id', 'course_id', 'title', 'sections'], where: [['id', 'in', ranked.map((x) => x.s.id)]], limit: SUBJECTS_OPENED })
  const names = await courseNames(ctx, bodies.map((b) => b.course_id))
  const lessons: { score: number; row: Row }[] = []
  for (const b of bodies) {
    for (const sec of sectionsOf(b)) {
      for (const l of sec.lessons ?? []) {
        if (!l?.content) continue
        const takeaways = Array.isArray(l.key_takeaways) ? l.key_takeaways.join(' ') : ''
        const score = overlap(st, l.title) * 3 + overlap(st, sec.title) * 2 + overlap(st, takeaways) * 2 + overlap(st, l.content)
        if (score <= 0) continue
        lessons.push({
          score,
          row: {
            id: `${b.id}:${l.id}`, course: names.get(String(b.course_id)) ?? null, subject: b.title, section: sec.title ?? null,
            lesson: l.title ?? 'Lesson', excerpt: String(l.content).slice(0, LESSON_CHARS),
            takeaways: Array.isArray(l.key_takeaways) ? l.key_takeaways : [],
          },
        })
      }
    }
  }
  lessons.sort((a, b) => b.score - a.score)
  const found = lessons.slice(0, LESSONS_GIVEN).map((x) => x.row)
  noteRead(ctx, ['courses'], found.map((f) => String(f.id).split(':')[0]))
  if (!found.length) return { kind: 'lessons', found: [], note: 'Nothing in the courses covers this. Say so before answering from general knowledge.' }
  return { kind: 'lessons', found, note: 'Answer from these, and name the course, subject and lesson you used.' }
}

/** get_item, kind lessons: one lesson in full, by "subject id:lesson id". */
export async function getLesson(ctx: ExecCtx, input: Record<string, unknown>): Promise<ToolResult> {
  const [subjectId, lessonId] = String(input.id ?? '').split(':')
  if (!isUuid(subjectId) || !lessonId) return refuse(ctx, 'not_found', { kind: 'lessons', detail: 'A lesson id looks like "<subject id>:<lesson id>", from a list.' })
  try {
    const rows = await ctx.db.select('otter_subjects', { columns: ['id', 'course_id', 'title', 'sections'], where: [['id', 'eq', subjectId]], limit: 1 })
    if (!rows[0]) return refuse(ctx, 'not_found', { kind: 'lessons' })
    for (const sec of sectionsOf(rows[0])) {
      for (const l of sec.lessons ?? []) {
        if (String(l.id) !== lessonId) continue
        const names = await courseNames(ctx, [rows[0].course_id])
        noteRead(ctx, ['courses'], [subjectId])
        return {
          kind: 'lessons', id: `${subjectId}:${lessonId}`, course: names.get(String(rows[0].course_id)) ?? null, subject: rows[0].title,
          section: sec.title ?? null, lesson: l.title ?? 'Lesson', content: l.content ?? '',
          takeaways: Array.isArray(l.key_takeaways) ? l.key_takeaways : [], practice: l.practice_prompt ?? null,
        }
      }
    }
    return refuse(ctx, 'not_found', { kind: 'lessons' })
  } catch (err) {
    return refuseDb(ctx, err, { kind: 'lessons' })
  }
}
