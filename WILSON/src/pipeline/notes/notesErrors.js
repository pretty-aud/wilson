// =============================================================================
// notesErrors — a database answer about a notes page, in words (the
// assistant's track, build 5), after the data contract's table of refusals.
// Its own module, with no database client in it, so a screen can name a
// refusal without loading one.
// =============================================================================

export const NOTES_ABSENT = 'Notes are not on this server yet.'

// A table or function this database does not have yet.
export const ABSENT_CODES = new Set(['42P01', 'PGRST205', 'PGRST202', '42883'])

export class NotesError extends Error {
  constructor(message, { code = null, absent = false } = {}) {
    super(message)
    this.name = 'NotesError'
    this.code = code
    this.absent = absent
  }
}

/** A database answer in words. `doing`: 'read' or 'save'. */
export function notesError(error, doing = 'save') {
  if (error instanceof NotesError) return error
  // No code (a network failure reads as an empty one): the database did not answer.
  const code = error?.code || null
  if (ABSENT_CODES.has(code)) return new NotesError(NOTES_ABSENT, { code, absent: true })
  if (code === '42501') {
    return new NotesError(doing === 'read' ? 'You may not read this page.' : 'You may not change this page.', { code })
  }
  if (code === '22001') return new NotesError('This page is full: a page holds up to 100,000 characters.', { code })
  return new NotesError(error?.message || String(error), { code })
}
