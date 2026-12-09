// =============================================================================
// _shared/assistant/door.ts: the one door to the database, as the person.
//
// The tools receive a `PersonDb` and nothing else. They never see a client
// object, a key or a connection string. Every statement runs with the asking
// person's own rights, so WILSON's row rules decide it exactly as they decide
// the same person's work by hand.
//
// Two ways through the door, chosen by the surface (contract 3.3):
//   * app:   the database API with the person's own token (tokenDoor). The
//            surface and the turn ride as two request headers that the
//            database reads into the history (CONTRACT_DATA section 9).
//   * slack: a direct connection, one short transaction per call, needs a
//            database login of its own that only the owner can approve. Until
//            then it is not built, and build 7 hands runTurn a fake door.
//
// This file imports no client library: the entry function hands tokenDoor a
// `makeClient` that builds supabase-js, so the tests drive it with a fake.
// =============================================================================

import type { Who } from './who.ts'

export type Row = Record<string, unknown>
export type WhereOp = 'eq' | 'neq' | 'in' | 'is' | 'ilike' | 'gt' | 'gte' | 'lte' | 'lt'
export type Where = [column: string, op: WhereOp, value: unknown]

export interface PersonDb {
  select(table: string, q: { columns: string[]; where?: Where[]; order?: [string, 'asc' | 'desc'][]; limit?: number }): Promise<Row[]>
  insert(table: string, row: Row, returning: string[]): Promise<Row>
  /** One row per `conflict` key; returns the row as it now is. */
  upsert(table: string, row: Row, conflict: string, returning: string[]): Promise<Row>
  /** null: no row changed (not found, or the person may not change it). */
  update(table: string, id: string, patch: Row, returning: string[]): Promise<Row | null>
  /** false: no row removed. Only kinds whose removal is an edit (payments, links). */
  remove(table: string, id: string): Promise<boolean>
  /** Rows removed by a filter, as the person's own rights allow; how many. Optional: a door without it removes one by one. */
  removeWhere?(table: string, where: Where[]): Promise<number>
  rpc(fn: string, args: Record<string, unknown>): Promise<unknown>
}

export type DbRefusalCode = 'rls' | 'check' | 'conflict' | 'not_found' | 'timeout' | 'too_long' | 'missing' | 'other'

/** The database said no. The executor turns it into a refusal and never tries another way. */
export class DbRefused extends Error {
  code: DbRefusalCode
  sqlstate: string | null
  constructor(code: DbRefusalCode, detail: string, sqlstate: string | null = null) {
    super(detail)
    this.name = 'DbRefused'
    this.code = code
    this.sqlstate = sqlstate
  }
}

/** The database's error codes, as supabase-js hands them over, in the contract's words. */
export function refusalOf(err: { code?: string | null; message?: string | null } | null | undefined): DbRefused {
  const code = String(err?.code ?? '')
  const message = String(err?.message ?? 'the database refused')
  const by: Record<string, DbRefusalCode> = {
    '42501': 'rls',       // row security, or a guarded column
    '23514': 'check',     // a CHECK
    '22023': 'check',     // a bad argument to a function
    '22P02': 'check',     // a value of the wrong shape (a bad uuid, a bad enum)
    '23503': 'check',     // a missing parent, or a person not in the company
    '23505': 'conflict',  // a duplicate
    '22001': 'too_long',  // a notes page past its limit
    '57014': 'timeout',   // statement_timeout
    'PGRST116': 'not_found',
    '42P01': 'missing',   // a table not on this server yet
    '42703': 'missing',   // a column not on this server yet
    '42883': 'missing',   // a function not on this server yet
    'PGRST202': 'missing', // the API knows no such function
    'PGRST204': 'missing', // the API knows no such column
    'PGRST205': 'missing', // the API knows no such table
  }
  return new DbRefused(by[code] ?? 'other', message, code || null)
}

// ── The app's way: the database API with the person's own token ──────────────

/** The part of supabase-js the door uses (so a test can hand in a fake). */
export type ClientLike = {
  from(table: string): any
  rpc(fn: string, args: Record<string, unknown>): any
}

export type MakeClient = (headers: Record<string, string>) => ClientLike

/** The two headers that mark this turn's writes in history (CONTRACT_DATA section 9). */
export function markHeaders(who: Who): Record<string, string> {
  return {
    Authorization: `Bearer ${who.token ?? ''}`,
    'x-wilson-surface': 'assistant',
    'x-wilson-turn': who.turn,
  }
}

function applyWhere(q: any, where: Where[] = []): any {
  for (const [col, op, value] of where) {
    if (op === 'in') q = q.in(col, value as unknown[])
    else if (op === 'is') q = q.is(col, value)
    else q = q[op](col, value)
  }
  return q
}

/** One statement's answer: rows, or a refusal. */
async function answer<T>(p: PromiseLike<{ data: T; error: any }>): Promise<T> {
  const { data, error } = await p
  if (error) throw refusalOf(error)
  return data
}

export function tokenDoor(who: Who, makeClient: MakeClient): PersonDb {
  if (who.surface !== 'app' || !who.token) throw new Error('tokenDoor is the app path: it needs the person\'s own token')
  const client = makeClient(markHeaders(who))
  return {
    async select(table, q) {
      let s = client.from(table).select(q.columns.join(','))
      s = applyWhere(s, q.where)
      for (const [col, dir] of q.order ?? []) s = s.order(col, { ascending: dir === 'asc' })
      if (q.limit) s = s.limit(q.limit)
      return (await answer<Row[] | null>(s)) ?? []
    },
    async insert(table, row, returning) {
      return await answer<Row>(client.from(table).insert(row).select(returning.join(',')).single())
    },
    async upsert(table, row, conflict, returning) {
      return await answer<Row>(client.from(table).upsert(row, { onConflict: conflict }).select(returning.join(',')).single())
    },
    async update(table, id, patch, returning) {
      // An UPDATE the person may not make changes no row and raises nothing:
      // zero rows back is the refusal (CONTRACT_DATA section 1, rule 4).
      const rows = await answer<Row[] | null>(client.from(table).update(patch).eq('id', id).select(returning.join(',')))
      return rows && rows.length ? rows[0] : null
    },
    async remove(table, id) {
      const rows = await answer<Row[] | null>(client.from(table).delete().eq('id', id).select('id'))
      return !!(rows && rows.length)
    },
    async removeWhere(table, where) {
      const rows = await answer<Row[] | null>(applyWhere(client.from(table).delete(), where).select('id'))
      return rows?.length ?? 0
    },
    async rpc(fn, args) {
      return await answer<unknown>(client.rpc(fn, args))
    },
  }
}
