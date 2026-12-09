// =============================================================================
// _shared/assistant/who.ts: who is asking, and from where.
//
// A `Who` is built by an entry function from what it has PROVEN (a verified
// token and a live membership row in the app; a matched Slack link and fresh
// claims in Slack). Nothing in it comes from a request body. The executor
// reads it and never changes it.
// =============================================================================

export type Surface = 'app' | 'slack'

export type Place =
  | { kind: 'app' }
  | { kind: 'dm' }
  /**
   * open: true only while every member of the channel is a linked, live admin
   * (amendments A.7 as corrected; CONTRACT_CHECK_2). Build 7 checks it at every
   * sync and before every post. Not open: nothing about deals, clients, the
   * Pipeline, next steps or notes is shown there; such answers go to the
   * asker's direct messages.
   */
  | { kind: 'leads'; open: boolean }
  | { kind: 'channel'; projects: string[]; clients: string[] }
  | { kind: 'unlinked' }

export type Who = {
  userId: string
  workspaceId: string
  /** As WILSON shows the person: the history label "WILSON for <name>" is built from it. */
  name: string
  surface: Surface
  place: Place
  /** app: the body's uuid; Slack: 'slack:<team>:<channel>:<thread ts>'. Up to 200 characters. */
  conversation: string
  /** One per turn, made by runTurn. */
  turn: string
  /** What the database acts under: the verified token's own payload, or assistant_claims_for in Slack. */
  claims: Record<string, unknown>
  /** App only: the person's own access token. */
  token?: string
  /** IANA time zone, when the person set one. */
  timeZone?: string
  hasFiles: boolean
}

/** Money, shared notes, AI memory and client records are SHOWN only here (contract 3.1). */
export function privateEnough(place: Place): boolean {
  return place.kind === 'app' || place.kind === 'dm' || (place.kind === 'leads' && place.open)
}

/** A leads channel that is not open shows no client name either: only a project and its stage (CONTRACT_CHECK_2). */
export function salesHidden(place: Place): boolean {
  return place.kind === 'leads' && !place.open
}

/** Where `answer_in_dm` is offered: a project's or client's channel, and a leads channel that is not open. */
export function answersByDm(place: Place): boolean {
  return place.kind === 'channel' || salesHidden(place)
}

/** The person's own notes page is read and written only in a private place. */
export function personalPlace(place: Place): boolean {
  return place.kind === 'app' || place.kind === 'dm'
}

/** Private projects and personal spaces exist only in the app and in a direct message. */
export function privateProjectsHere(place: Place): boolean {
  return place.kind === 'app' || place.kind === 'dm'
}

/** In an unlinked channel the assistant reads and changes nothing. */
export function dataHere(place: Place): boolean {
  return place.kind !== 'unlinked'
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

export function isUuid(v: unknown): v is string {
  return typeof v === 'string' && UUID_RE.test(v)
}
