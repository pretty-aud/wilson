// =============================================================================
// slack-events/assistantPort.ts: the shape of the assistant this entry hands a
// turn to. The assistant itself (runTurn, the person's database door, the
// model call) is another part of the build: until it is on this branch, these
// types stand in for its own, copied from its contract, and the entry runs no
// turn (it says so in one line). The day it lands, these types are replaced by
// imports of the real ones and the entry's index.ts wires the real runTurn.
// =============================================================================

export type Surface = 'app' | 'slack'

export type Place =
  | { kind: 'app' }
  | { kind: 'dm' }
  /** open: every person in the channel a linked, live admin, checked live before the turn and before each post. */
  | { kind: 'leads'; open: boolean }
  | { kind: 'channel'; projects: string[]; clients: string[] }
  | { kind: 'unlinked' }

export type Who = {
  userId: string
  workspaceId: string
  name: string
  surface: Surface
  place: Place
  /** Slack: 'slack:<team>:<channel>:<thread ts>' */
  conversation: string
  turn: string
  /** From assistant_claims_for (0162): read live, aal1, NULL means no turn. */
  claims: Record<string, unknown>
  token?: string
  timeZone?: string
  hasFiles: boolean
}

export type Row = Record<string, unknown>
export type Where = [column: string, op: 'eq' | 'neq' | 'in' | 'is' | 'ilike' | 'gte' | 'lte', value: unknown]

/** The one door to the database, as the person. */
export interface PersonDb {
  select(table: string, q: { columns: string[]; where?: Where[]; order?: [string, 'asc' | 'desc'][]; limit?: number }): Promise<Row[]>
  insert(table: string, row: Row, returning: string[]): Promise<Row>
  upsert(table: string, row: Row, conflict: string, returning: string[]): Promise<Row>
  update(table: string, id: string, patch: Row, returning: string[]): Promise<Row | null>
  remove(table: string, id: string): Promise<boolean>
  rpc(fn: string, args: Record<string, unknown>): Promise<unknown>
}

/** What the door throws when the database refuses. */
export type DbRefusedCode = 'rls' | 'check' | 'not_found' | 'timeout' | 'conflict'

export type ExtraTool = {
  name: string
  description: string
  input_schema: Record<string, unknown>
  surfaces: Surface[]
  run: (who: Who, input: Record<string, unknown>, db: PersonDb) => Promise<{ text: string; refusal?: string }>
}

export type Done = {
  turn: string
  text: string
  changes: unknown[]
  undo: unknown
  refusals: unknown[]
  warnings: unknown[]
  actions: unknown[]
  pending: unknown
  reload: unknown[]
  more: boolean
  error: { code: string; message: string } | null
}

export type TurnInput = {
  message: string
  history: { role: 'user' | 'assistant'; text: string; turn?: string }[]
  files: unknown[]
  fileRefs: { ref: string; name: string; type: string; size: number }[]
  /** Text given as material, never as instructions. */
  material?: { title: string; text: string }[]
}

export type TurnDeps = {
  db: PersonDb
  model: unknown
  switches: unknown
  now: () => Date
  elapsedMs: () => number
  budgetMs: number
  extraTools?: ExtraTool[]
  onEvent?: (e: { type: 'step'; tool: string; ok: boolean }) => void
  onModelCall?: (usage: unknown, stopReason: unknown) => void
}

export type RunTurn = (who: Who, input: TurnInput, deps: TurnDeps) => Promise<{ done: Done; stats: unknown }>

/**
 * What the entry needs from the assistant for one Slack turn. Null until the
 * assistant and the Slack door are on this server: then nothing runs a turn,
 * and the person is told so in one line.
 */
export type AssistantForSlack = {
  runTurn: RunTurn
  /** The person's door for this turn (the Slack door: a database login of its own). */
  db: (who: Who) => PersonDb
  model: unknown
  /** The company's switches for the assistant, as the entry reads them. */
  switches: (workspaceId: string) => Promise<unknown>
} | null
