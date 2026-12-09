// =============================================================================
// The Pipeline's refusals, in words. Pure, importing nothing.
//
// The database answers in codes (its rules for clients, deals and payments):
//   SELECT refused              zero rows, no error (the screen asks the gate)
//   INSERT refused              42501
//   UPDATE or DELETE refused    no error and zero rows: `refused` below
//   a client or stage guarded   42501 with a sentence saying who may
//   a function refused          42501, "not allowed" or a sentence
//   a bad value                 23514, 23505 (a client's name), 23503, 22023, 22001
// A table or function this server does not have yet (a client ahead of its
// database) is not an outage: the screens say "not on this server yet".
// =============================================================================

export const PIPELINE_UNAVAILABLE_WORDS = 'Clients and deals are not on this server yet.'
export const SIGNED_OUT_WORDS = 'Sign in to your workspace to see clients and deals.'
export const REFUSED_WORDS = 'Not saved: you can no longer change this, or it was removed meanwhile.'
export const NOT_ALLOWED_WORDS = 'You may not make this change.'
export const TRY_AGAIN_WORDS = 'The connection dropped. Try again.'
// A name another live client has (capitals and outer spaces ignored). A new
// client's may be one this person cannot see: an admin links it for them.
export const DUPLICATE_NEW_CLIENT_WORDS = 'A client with that name already exists. Ask an admin to link it to your project.'
export const DUPLICATE_CLIENT_WORDS = 'A client with that name already exists.'

// A relation, a function or a column the database does not have (Postgres and
// PostgREST's own codes for it).
const MISSING = new Set(['42P01', 'PGRST205', 'PGRST202', '42883', '42703', 'PGRST204'])

/** The database does not have this table, function or column yet. */
export function isMissingCode(code) {
  return typeof code === 'string' && MISSING.has(code)
}

/** A refusal that may pass on a second try: the connection, a rolled-back transaction, a timeout, a token. */
export function isTransientCode(code) {
  if (typeof code !== 'string') return false
  return /^(08|40|53|57)[0-9A-Z]{3}$/.test(code) || /^PGRST00[0-3]$/.test(code)
    || code === 'PGRST301' || code === 'PGRST303'
}

// Row security's own message is not for people ("new row violates row-level
// security policy for table ..."); a sentence the database wrote for them is.
function isSentenceForPeople(message) {
  if (typeof message !== 'string') return false
  const m = message.trim()
  if (!m || /row-level security|violates|permission denied|^not allowed$/i.test(m)) return false
  return /^[A-Z]/.test(m) && /[.!?]$/.test(m)
}

/**
 * An Error with words a person can act on, keeping the database's code.
 * `context`: `{ duplicate }` the words for a 23505 (a client's name taken).
 */
export function pipelineError(error, context = {}) {
  const code = typeof error?.code === 'string' ? error.code : ''
  const message = typeof error?.message === 'string' ? error.message : String(error || '')
  let words
  if (isMissingCode(code)) words = PIPELINE_UNAVAILABLE_WORDS
  else if (code === '23505') words = context.duplicate || 'That already exists.'
  else if (code === '42501') words = isSentenceForPeople(message) ? message.trim() : NOT_ALLOWED_WORDS
  else if (code === '23514') words = context.invalid || 'That value cannot be saved here.'
  else if (code === '23503') words = 'What this belongs to was removed meanwhile.'
  else if (code === '22001') words = 'That is too long to save.'
  else if (code === '22023') words = isSentenceForPeople(message) ? message.trim() : 'That value cannot be saved here.'
  else if (isTransientCode(code)) words = TRY_AGAIN_WORDS
  else words = message || 'The request failed.'
  const err = new Error(words)
  err.code = isMissingCode(code) ? 'pipeline_unavailable' : (code || 'pipeline_failed')
  err.dbCode = code || null
  err.cause = error
  return err
}

/** An UPDATE or DELETE that changed no row: refused, or the row is gone. */
export function refusedError() {
  const err = new Error(REFUSED_WORDS)
  err.code = 'refused'
  return err
}

export function signedOutError() {
  const err = new Error(SIGNED_OUT_WORDS)
  err.code = 'signed_out'
  return err
}

/** Words for any error a screen caught: its own message, or a plain fallback. */
export function wordsOf(err) {
  const m = typeof err?.message === 'string' ? err.message.trim() : ''
  return m || 'Something went wrong.'
}
