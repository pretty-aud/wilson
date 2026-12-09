// =============================================================================
// pins.test.js: source pins for the server-side assistant.
//
//   * The executor never holds the all-powerful service client.
//   * One accessor names a person's notes page: notes.ts.
//   * No answer is read by position (`content[0]`).
//   * No model name in the server's code but the one floor, kept equal to the app's.
//   * The field description is pinned to the app's own column lists and value lists.
//   * Every export of the assistant's modules has a caller.
// =============================================================================

import { describe, it, expect, vi } from 'vitest'
import { readFileSync, readdirSync, statSync } from 'node:fs'
import { join, relative, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { KINDS, TASK_STATUSES, TASK_PRIORITIES, ITEM_STATUSES, SCENE_TYPES, ASSET_TYPES, PROJECT_STATUSES } from '../../../supabase/functions/_shared/assistant/fields.ts'
import * as tasksView from '../../tools/rabbit_v0.1.0/views/tableViews/tasksTableView.js'
import * as assetsView from '../../tools/rabbit_v0.1.0/views/tableViews/assetsTableView.js'
import * as scenesView from '../../tools/rabbit_v0.1.0/views/tableViews/scenesTableView.js'

// The cloud adapter builds the signed-in client when it loads: the app's own column test mocks it the same way.
vi.mock('../auth/supabaseClient.js', () => ({ get supabase() { return null } }))
const { COLUMN_ALLOWLIST } = await import('../../tools/rabbit_v0.1.0/adapters/supabaseAdapter.js')

const HERE = dirname(fileURLToPath(import.meta.url))
const APP = join(HERE, '..', '..', '..')
const SHARED = join(APP, 'supabase', 'functions', '_shared', 'assistant')
const ENTRY = join(APP, 'supabase', 'functions', 'assistant-chat')

function files(dir, ext = /\.(ts|js|jsx|mjs)$/) {
  const out = []
  for (const name of readdirSync(dir)) {
    const p = join(dir, name)
    if (statSync(p).isDirectory()) { if (!['node_modules', 'dist', '.git'].includes(name)) out.push(...files(p, ext)) } else if (ext.test(name)) out.push(p)
  }
  return out
}
const cache = new Map()
const read = (p) => { if (!cache.has(p)) cache.set(p, readFileSync(p, 'utf8')); return cache.get(p) }
const serverFiles = [...files(SHARED), ...files(ENTRY)]
const executorFiles = files(SHARED)

describe('the executor never holds the service client', () => {
  it('no module of the executor imports a guard, the service client or the service key', () => {
    for (const f of executorFiles) {
      const text = read(f)
      expect(text, relative(APP, f)).not.toMatch(/serviceClient|SUPABASE_SERVICE_ROLE_KEY|adminGuard|memberGuard|createClient/)
    }
  })
  it('no tool, rule or turn module reaches the bookkeeping, which is handed the service client', () => {
    for (const f of executorFiles) {
      if (f.endsWith('bookkeeping.ts')) continue
      expect(read(f), relative(APP, f)).not.toMatch(/bookkeeping/)
    }
  })
  it('the app\'s entry runs tools through the person\'s own door only', () => {
    const entry = read(join(ENTRY, 'index.ts'))
    expect(entry).toMatch(/tokenDoor\(who, makeClient\)/)
    expect(entry).toMatch(/runTurn\(who,/)
    expect(entry, 'the entry hands runTurn the door, never the service client').toMatch(/db, switches,/)
  })
})

describe('one accessor for a person\'s notes page', () => {
  it('only notes.ts names the table or its functions, among the assistant\'s files', () => {
    for (const f of serverFiles) {
      const text = read(f)
      const names = /project_personal_notes|personal_note_/.test(text)
      if (f.endsWith(join('assistant', 'notes.ts'))) expect(names).toBe(true)
      else expect(names, relative(APP, f)).toBe(false)
    }
  })
  it('the tool has no "whose" input', () => {
    const notes = read(join(SHARED, 'notes.ts'))
    const body = notes.slice(notes.indexOf('export async function myNotes'), notes.indexOf('// ── reminders'))
    expect(body).not.toMatch(/user_id|p_user|input\.(user|person|who)/)
  })
})

describe('WILSON\'s own traps', () => {
  it('no answer is read by position', () => {
    for (const f of serverFiles) expect(read(f), relative(APP, f)).not.toMatch(/content\s*\[\s*0\s*\]/)
  })
  it('no model name in the server\'s code but the one floor', () => {
    for (const f of serverFiles) {
      const names = [...read(f).matchAll(/['"`](claude-[a-z0-9.-]+)['"`]/g)].map((m) => m[1])
      if (f.endsWith('model.ts')) expect(names, 'model.ts holds exactly the floor').toEqual(['claude-sonnet-5'])
      else expect(names, relative(APP, f)).toEqual([])
    }
  })
  it('every fetch checks its status', () => {
    for (const f of serverFiles) {
      const text = read(f)
      const fetches = (text.match(/await (opts\.fetchImpl|fetch)\(/g) ?? []).length
      if (fetches) expect((text.match(/\.ok\b/g) ?? []).length, relative(APP, f)).toBeGreaterThanOrEqual(fetches)
    }
  })
  it('no provider-side tool and no web search is ever offered', () => {
    for (const f of serverFiles) expect(read(f), relative(APP, f)).not.toMatch(/web_search|code_execution|computer_20|mcp_servers/)
  })
})

describe('the field description, pinned to the app', () => {
  it('every described column of a table the app writes is in the app\'s own column list', () => {
    for (const kind of Object.values(KINDS)) {
      const allowed = COLUMN_ALLOWLIST[kind.table]
      if (!allowed) continue
      for (const fd of Object.values(kind.fields)) {
        if (fd.side || fd.optional) continue
        expect(allowed.has(fd.column), `${kind.table}.${fd.column}`).toBe(true)
      }
    }
  })
  it('every value list is the app\'s own', () => {
    expect([...TASK_STATUSES]).toEqual([...tasksView.TASK_STATUSES])
    expect([...TASK_PRIORITIES]).toEqual([...tasksView.PRIORITIES])
    expect([...ITEM_STATUSES]).toEqual([...assetsView.ASSET_STATUSES])
    expect([...ITEM_STATUSES]).toEqual([...scenesView.SCENE_STATUSES])
    expect([...SCENE_TYPES]).toEqual([...scenesView.SCENE_TYPES])
  })
  it('the database\'s own lists (as read on wilson-dev on 2026-12-09) hold every value the assistant may write', () => {
    const DB = {
      project_status: ['draft', 'active', 'on_hold', 'inactive', 'wrapped', 'completed', 'archived', 'cancelled'],
      task_status: ['bidding', 'waiting_to_start', 'in_progress', 'blocked', 'on_hold', 'pending_review', 'needs_revisions', 'approved', 'final', 'omitted'],
      task_priority: ['low', 'medium', 'high', 'critical', 'urgent'],
      asset_type: ['character', 'environment', 'prop', 'vehicle', 'vfx', 'animation', 'rig', 'model', 'texture', 'audio', 'vo', 'music', 'cinematic', 'ui', 'level', 'script', 'treatment', 'concept', 'storyboard', 'illustration', 'document', 'deliverable', 'other'],
    }
    for (const v of PROJECT_STATUSES) expect(DB.project_status).toContain(v)
    for (const v of TASK_STATUSES) expect(DB.task_status).toContain(v)
    for (const v of TASK_PRIORITIES) expect(DB.task_priority).toContain(v)
    expect([...ASSET_TYPES]).toEqual(DB.asset_type)
  })
  it('every field has a class and a rule for who may set it; money is never in the short view', () => {
    for (const kind of Object.values(KINDS)) {
      for (const [key, fd] of Object.entries(kind.fields)) {
        expect(['facts', 'detail', 'money_budget', 'money_sales', 'client'], `${kind.name}.${key}`).toContain(fd.class)
        expect(['own', 'staff', 'manager', 'money', 'nobody'], `${kind.name}.${key}`).toContain(fd.set)
        expect(key, `${kind.name}: the key is the column`).toBe(fd.column)
        if (fd.class === 'money_budget' || fd.class === 'money_sales') {
          expect(fd.set, `${kind.name}.${key}: money is set only by the money audience`).toBe('money')
          if (kind.name !== 'payments') expect(fd.short, `${kind.name}.${key}: money is never in a list`).toBeFalsy()
        }
      }
    }
    expect(KINDS.tasks.fields.bid_days.class).toBe('money_budget')
    expect(KINDS.tasks.fields.logged_days.class).toBe('money_budget')
  })
  it('the project row\'s old budget fields are not described at all: the assistant never selects them', () => {
    for (const col of ['budget_total', 'budget_margin_pct', 'budget_contingency_pct', 'budget_agency_pct']) {
      expect(Object.values(KINDS.projects.fields).some((fd) => fd.column === col), col).toBe(false)
    }
  })
})

describe('every export of the assistant\'s modules has a caller', () => {
  // Exports whose only callers are tests, on purpose.
  const TEST_ONLY = new Set(['forgetProbes', 'fakeModel'])
  const others = [...files(join(APP, 'src')), ...files(join(APP, 'supabase', 'functions'))]
  const texts = others.map((o) => [o, read(o)])
  for (const f of executorFiles) {
    const names = [...read(f).matchAll(/^export (?:async )?(?:function|const|class|type) ([A-Za-z0-9_]+)/gm)].map((m) => m[1])
    for (const name of names) {
      it(`${relative(SHARED, f)}: ${name}`, () => {
        const re = new RegExp(`\\b${name}\\b`)
        const users = texts.filter(([o, t]) => o !== f && re.test(t)).map(([o]) => o)
        const production = users.filter((o) => !/\.test\.(js|jsx|ts)$/.test(o) && !o.endsWith('fakeWorld.js'))
        if (TEST_ONLY.has(name)) expect(users.length, `${name} has no test caller`).toBeGreaterThan(0)
        else expect(production.length + (read(f).split(re).length - 1 > 1 ? 1 : 0), `${name} has no caller`).toBeGreaterThan(0)
      })
    }
  }
})

describe('what the chat box reads from the endpoint (build 8)', () => {
  it('the first ping names the turn, and files switched off answer files_off', () => {
    const entry = read(join(ENTRY, 'index.ts'))
    expect(entry).toContain("send({ type: 'ping', turn: who.turn })")
    expect(entry).toContain("refusal('files_off')")
  })
})
