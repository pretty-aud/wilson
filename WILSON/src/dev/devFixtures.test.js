// =============================================================================
// devFixtures.test.js — the dev fixtures can never reach a shipped build.
//
// Sibling of src/cloud/auth/devAutoLogin.test.js, which pins the sign-in
// modes. The same rule, applied to the fixtures: every read of the switch and
// every seam that consults it sits on a line that names `import.meta.env.DEV`
// first, so `vite build` (which replaces DEV with `false`) leaves dead code
// the bundler removes; the dataset and backends are reached through ONE
// dynamic import in main.jsx behind the same constant, so no chunk is emitted
// for src/dev/fixtures; and nothing under src/dev/fixtures can reach the
// network or the Supabase client at all.
//
// Reads the source as text. A refactor that hoists a read out of its guard, a
// second static import of the dataset, or a fetch inside the fixtures fails
// here before it can ship.
// =============================================================================

import { describe, it, expect } from 'vitest'
import { readFileSync, readdirSync, statSync, existsSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { dirname, join, resolve, relative } from 'node:path'

const here = dirname(fileURLToPath(import.meta.url))
const SRC = resolve(here, '..')

function walk(dir, out = []) {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name)
    if (statSync(p).isDirectory()) { if (name !== 'node_modules') walk(p, out) }
    else if (/\.(jsx?|cjs|mjs)$/.test(name) && !/\.test\./.test(name)) out.push(p)
  }
  return out
}

const files = walk(SRC)
const rel = (p) => relative(SRC, p).replace(/\\/g, '/')
const read = (p) => readFileSync(p, 'utf8')
const codeLines = (src) => src.split('\n').filter((l) => !/^\s*(\/\/|\*|\/\*)/.test(l))

const SWITCH = 'dev/devFixtures.js'
const inFixturesDir = (p) => rel(p).startsWith('dev/fixtures/')
const outsideDev = files.filter((p) => !rel(p).startsWith('dev/'))

/** The seams: every production file allowed to consult the switch. */
const SEAMS = [
  // The assistant's track, build 8: on the fixtures the chat box takes the new road (the switch), and a
  // canned assistant, an in-memory bucket and the fixtures' reminders answer its calls.
  'agent/assistantClient.js',
  'agent/assistantSwitch.js',
  'agent/chatFiles.js',
  'agent/useDueReminders.js',
  'cloud/adminApi.js',
  // FX12 (2026-10-25): the AI file store's list and sweep (the Admin
  // Terminal's card) answer from the fixtures; the deletes never run there.
  'cloud/aiFiles.js',
  // The assistant's track, build 7: the Admin terminal's Assistant section (settings, usage, Slack).
  'cloud/assistantSettingsApi.js',
  'cloud/auth/InviteMemberDialog.jsx',
  // GW1 (2026-10-10): the file gateway's calls answer from the fixtures.
  'cloud/gatewayApi.js',
  'cloud/slackSettingsApi.js',
  // MO1: `?storage=network`, a company on its office server.
  'cloud/workspaceStorage.js',
  'components/AdminTerminal/MultiInviteDialog.jsx',
  'components/TeamMembers/TeamMembersPage.jsx',
  'components/TeamMembers/useWorkspaceMembers.js',
  'components/settings/ProfileSection.jsx',
  'lib/modelSources.js',
  'lib/userState.js',
  'main.jsx',
  'permissions/usePermissions.js',
  // The assistant's track, build 3: the Pipeline's data answers from the fixtures.
  'pipeline/data/cloudPipelineData.js',
  // The assistant's track, build 5: the notes pages answer from the fixtures.
  'pipeline/notes/notesApi.js',
  // The assistant's track, build 4 (wave 3): the Overview's own reads answer
  // from the fixtures, and the viewer's clock reads the fixture person's zone.
  'pipeline/overview/overviewReads.js',
  'pipeline/viewerClock.js',
  'tools/otter_v0.3.1/adapters/index.js',
  'tools/rabbit_v0.1.0/adapters/index.js',
  'tools/rabbit_v0.1.0/state/RabbitProvider.jsx',
]

describe('the dev fixtures switch is gated on import.meta.env.DEV', () => {
  it('VITE_DEV_FIXTURES is read in exactly one file, on a line that names DEV first', () => {
    // Comments and the badge's tooltip may NAME the variable; code may READ it in one place.
    const hits = files.filter((f) => codeLines(read(f)).some((l) => l.includes('import.meta.env.VITE_DEV_FIXTURES'))).map(rel)
    expect(hits).toEqual([SWITCH])
    const reads = codeLines(read(join(SRC, SWITCH))).filter((l) => l.includes('import.meta.env.VITE_DEV_FIXTURES'))
    expect(reads.length).toBe(1)
    expect(reads[0]).toMatch(/import\.meta\.env\.DEV && import\.meta\.env\.VITE_DEV_FIXTURES === '1'/)
  })

  it('every exported function of the switch answers "off" before doing anything when DEV is false', () => {
    const src = read(join(SRC, SWITCH))
    const bodies = src.split(/^export function /m).slice(1)
    expect(bodies.length).toBeGreaterThanOrEqual(6)
    for (const body of bodies) {
      const name = body.slice(0, body.indexOf('('))
      const firstStatement = body.split('\n').slice(1).find((l) => l.trim() && !l.trim().startsWith('//'))
      expect(firstStatement, name).toMatch(/if \(!import\.meta\.env\.DEV\) return/)
    }
  })

  it('the seams are exactly the listed files, and each consults the switch only on a line that names DEV', () => {
    const consulting = outsideDev.filter((f) => /devFixtures(Configured|Active)?\(\)/.test(read(f))).map(rel).sort()
    expect(consulting).toEqual(SEAMS)
    for (const f of consulting) {
      const lines = codeLines(read(join(SRC, f))).filter((l) => /devFixtures(Configured|Active)?\(\)/.test(l))
      expect(lines.length, f).toBeGreaterThan(0)
      for (const l of lines) expect(l, `${f}: ${l.trim()}`).toContain('import.meta.env.DEV')
    }
  })

  it('in the three seams that guard a network call, the guard comes BEFORE the call (an inert guard below a token check passed round 1)', () => {
    // F11 (A1): since the one Edge Function caller, the network call in adminApi.js and gatewayApi.js is
    // `callEdgeFunction(` and in the two invite dialogs `inviteMember(` (which reads the session itself);
    // the rule is the one this test always held: the guard comes first.
    const guarded = [
      ['cloud/adminApi.js', /callEdgeFunction\(/],
      ['cloud/auth/InviteMemberDialog.jsx', /inviteMember\(/],
      ['components/AdminTerminal/MultiInviteDialog.jsx', /inviteMember\(/],
      // GW1: Check reach is the one function call of the gateway's API.
      ['cloud/gatewayApi.js', /callEdgeFunction\(/],
      // The assistant's track, build 7: Slack's server function, and the settings' table.
      ['cloud/slackSettingsApi.js', /callEdgeFunction\(/],
      ['cloud/assistantSettingsApi.js', /\.from\('workspace_assistant_settings'\)/],
      // The assistant's track, build 4 (wave 3): the viewer's clock reads the person's time zone.
      ['pipeline/viewerClock.js', /\.from\('user_settings'\)/],
      // Build 8: a turn and Undo; the bucket (and its sweep); the Slack link check before the reminders.
      ['agent/assistantClient.js', /\bcall\(ASSISTANT_FUNCTION/],
      ['agent/chatFiles.js', /\.storage\.from\(/],
      ['agent/useDueReminders.js', /\.rpc\('slack_identity_mine'\)/],
    ]
    for (const [f, call] of guarded) {
      const code = codeLines(read(join(SRC, f))).join('\n')
      const guardAt = code.indexOf('import.meta.env.DEV && devFixtures()')
      const callAt = code.search(call)
      expect(guardAt, `${f}: guard`).toBeGreaterThan(-1)
      expect(callAt, `${f}: call`).toBeGreaterThan(-1)
      expect(guardAt, `${f}: the guard must precede the network call`).toBeLessThan(callAt)
    }
    // The viewer's clock asks the database in one place, so the one guard above covers it.
    expect((codeLines(read(join(SRC, 'pipeline/viewerClock.js'))).join('\n').match(/\.(from|rpc)\(/g) || []).length).toBe(1)
    // The control: a guard placed after the call is caught.
    const bad = 'const t = await supabase.auth.getSession()\nif (import.meta.env.DEV && devFixtures()) return'
    expect(bad.indexOf('import.meta.env.DEV && devFixtures()')).toBeGreaterThan(bad.search(/supabase\.auth\.getSession\(\)/))
  })

  it('build 8: in the chat box\'s seams the cloud client and the server\'s caller are named only on a guarded line', () => {
    // A helper defined at the top passes the guard-before-call check above even if a later function called
    // the client directly (review round 1); here every line that names either one must name DEV.
    // Read outside strings and trailing comments: a module path such as '../../supabase/functions/…' names
    // neither, and a comment is no guard (review round 2). Only a static import is exempt, and it may not
    // rename either one (an alias would never be named again).
    const bare = (l) => l.replace(/'[^']*'|"[^"]*"|`[^`]*`/g, "''").replace(/\/\/.*$/, '')
    const names = (l) => /\bsupabase\b|\bcallEdgeFunction\b/.test(bare(l))
    const staticImport = (l) => /^\s*import\s*[{\w*]/.test(l)
    const unguarded = (src) => codeLines(src).filter((l) => names(l) && !staticImport(l) && !bare(l).includes('import.meta.env.DEV'))
    const renamed = (src) => codeLines(src).filter((l) => staticImport(l) && /\b(?:supabase|callEdgeFunction)\s+as\b/.test(l))
    for (const f of ['agent/assistantClient.js', 'agent/chatFiles.js', 'agent/useDueReminders.js']) {
      expect(codeLines(read(join(SRC, f))).some((l) => names(l) && bare(l).includes('import.meta.env.DEV')), f).toBe(true)
      expect(unguarded(read(join(SRC, f))), f).toEqual([])
      expect(renamed(read(join(SRC, f))), f).toEqual([])
    }
    // The controls: a direct call further down, a guard only in a comment, a dynamic import and an alias are caught.
    expect(unguarded("import { supabase } from 'x'\nconst c = () => (import.meta.env.DEV && devFixtures()) || supabase\nconst link = await supabase.rpc('slack_identity_mine')")).toHaveLength(1)
    expect(unguarded('const r = await supabase.rpc("x") // import.meta.env.DEV')).toHaveLength(1)
    expect(unguarded("import('../cloud/auth/supabaseClient').then((m) => m.supabase.rpc('x'))")).toHaveLength(1)
    expect(renamed("import { supabase as db } from '../cloud/auth/supabaseClient'")).toHaveLength(1)
  })

  it('the badge is mounted in App.jsx behind DEV, and App.jsx keeps its three chrome bars', () => {
    const app = read(join(SRC, 'App.jsx'))
    expect(app).toContain('{import.meta.env.DEV && <DevFixturesBadge />}')
    expect((app.match(/<DevFixturesBadge/g) || []).length).toBe(1)
    expect((app.match(/className="wilson-chrome"/g) || []).length).toBe(3)
  })

  it('the dataset is reached through ONE dynamic import in main.jsx, behind DEV; nothing else imports src/dev/fixtures', () => {
    const importers = outsideDev.filter((f) => /dev\/fixtures\//.test(read(f))).map(rel)
    expect(importers).toEqual(['main.jsx'])
    const main = read(join(SRC, 'main.jsx'))
    expect(main).not.toMatch(/^import .*dev\/fixtures/m)
    const lines = main.split('\n')
    const at = lines.findIndex((l) => l.includes("import('./dev/fixtures/install.js')"))
    expect(at).toBeGreaterThan(0)
    // The WHOLE switch (env AND the badge's localStorage half), so a session with
    // the badge off never loads or clones the dataset (review round 1).
    expect(lines[at - 1]).toMatch(/if \(import\.meta\.env\.DEV && devFixturesActive\(\)\) \{/)
    // The badge is the only other src/dev module a production file imports.
    const devImporters = outsideDev
      .filter((f) => /from '[^']*\/dev\//.test(read(f)))
      .map((f) => [rel(f), ...(read(f).match(/from '[^']*\/dev\/[^']*'/g) || [])])
    for (const [f, ...imports] of devImporters) {
      for (const imp of imports) {
        expect(imp, f).toMatch(/\/dev\/(devFixtures(\.js)?|DevFixturesBadge)'$/)
      }
    }
  })

  it('nothing under src/dev can reach the network, storage, or the Supabase client', () => {
    const devFiles = files.filter((f) => rel(f).startsWith('dev/'))
    expect(devFiles.length).toBeGreaterThan(10)
    for (const f of devFiles) {
      const src = read(f)
      for (const needle of ['supabaseClient', '@supabase', 'fetch(', 'XMLHttpRequest', 'WebSocket', 'sendBeacon', 'supabase.']) {
        expect(src, `${rel(f)} contains ${needle}`).not.toContain(needle)
      }
    }
    // The fixtures directory imports only pure modules from the app: the folder
    // planner, the O.T.T.E.R. route parser and the note encoder — and, since
    // post-overhaul S4a, the file-tag vocabulary (fileTags.js), so the fake
    // cloud refuses what 0085's CHECK refuses.
    // Post-overhaul S5 (F12.1): the bid versions' snapshot builder and the
    // rate resolver, so the seeded bids carry the totals the app would save.
    // Post-overhaul S5b (0090): the set-aside split, so the fake cloud hides
    // exactly the rows the real loaders hide.
    // Post-overhaul S4c: the shot-folder re-filing's pure rule
    // (shotRefiling.js — what is pending, and where it goes), so the fake
    // cloud re-files a project exactly as the real adapter does.
    const allowed = ['tools/rabbit_v0.1.0/folderPaths', 'tools/otter_v0.3.1/adapters/otterRoutes', 'components/Dashboard/noteSync', 'lib/aiModels', 'tools/rabbit_v0.1.0/fileTags',
      'tools/rabbit_v0.1.0/state/budgetVersionModel', 'components/Budget/budgetMath', 'tools/rabbit_v0.1.0/state/setAside', 'tools/rabbit_v0.1.0/shotRefiling',
      // GW1: the gateway card's rules (gatewayWords.js), so the fake cloud
      // refuses an address or a range exactly as 0093's CHECKs do.
      'components/settings/gatewayWords',
      // GW3: the gateway's doors from a browser (gatewayDoors.js, pure: the
      // probe, the clip URL, the renewal, the HEAD over an injected fetch),
      // so the fixtures' Playwright mode drives the real doors against a
      // real gateway on loopback.
      'tools/rabbit_v0.1.0/bins/gatewayDoors',
      // FX4 review round 1 (R1-03): shotListModel.js (pure, no imports) for
      // the one code and sentence a conditional edit write is refused with,
      // so the fake cloud answers exactly as the real backends do.
      'tools/rabbit_v0.1.0/state/shotListModel',
      // FX2 (0096): a task's items' rules (taskItemsModel.js, pure), so the
      // fake cloud keeps a task's columns and items as 0096's triggers do.
      'tools/rabbit_v0.1.0/state/taskItemsModel',
      // VW1c (0098): custom table views' and groupings' rules
      // (tableViewsModel.js, pure), so the fake cloud keeps 0098's caps,
      // CHECKs, revisions, reorder, sweep and last used map as the database
      // does.
      'tools/rabbit_v0.1.0/state/tableViewsModel',
      // MO1 (0111): the money key and folder-chain rule (storage/index.js is the
      // provider vocabulary, with no imports), so the fake cloud's Moth reads
      // hide what the database's classifier hides.
      'tools/rabbit_v0.1.0/storage/index',
      // MO3 (0127): the typed link's rule (mentionTokens.js, pure, no imports), so the fake cloud reads a key out
      // of the words as the database's trigger does.
      'tools/rabbit_v0.1.0/state/mentionTokens',
      // The assistant's track, build 5: the notes pages' in-memory store (memoryNotesApi.js, pure, no imports),
      // which saves only at the revision the writer started from, as note_save does.
      'pipeline/notes/memoryNotesApi',
      // The assistant's track, build 3: the Pipeline's refusals in words (errors.js, pure, no imports),
      // so the fixtures' stand-in refuses with the cloud module's own sentences.
      'pipeline/data/errors',
      // The assistant's track, build 8: the canned assistant keeps the server's words and rules from the
      // shared files the server itself reads (each pure, no imports): the chat files' limits and path, the
      // refusals' sentences, and the stages.
      'supabase/functions/_shared/chatFileLimits.ts', 'supabase/functions/_shared/assistant/refusals.ts',
      'supabase/functions/_shared/pipelineCompute.ts']
    for (const f of devFiles.filter(inFixturesDir)) {
      const external = (read(f).match(/from '(\.\.\/){2,}[^']+'/g) || [])
        .map((m) => m.slice(6, -1).replace(/^(\.\.\/)+/, ''))
        .filter((m) => !m.startsWith('devFixtures'))
      for (const m of external) expect(allowed, `${rel(f)} imports ${m}`).toContain(m)
    }
    // The S4a loosening, proven: the module added above imports NOTHING, so it
    // cannot carry the fixtures to the network, storage or the client.
    // No import of any kind, read from the CODE (comments stripped): a static
    // import, a dynamic import(), a re-export and a require each count (review
    // round 1, R1-TST-16: `export … from` and `import()` passed the first cut).
    const codeOf = (s) => s.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '')
    // A re-export is read by its shape, over as many lines as it takes (round
    // 2, R2-TST, M12: prettier breaks `export { … } from` across lines, and
    // the first cut's `[^;\n]*` stopped at the first one).
    const importsSomething = (s) => /\bimport\b|\bexport\s*(?:\*(?:\s*as\s+[\w$]+)?|\{[^}]*\})\s*from\b|\brequire\s*\(/.test(codeOf(s))
    expect(importsSomething(read(join(SRC, 'tools/rabbit_v0.1.0/fileTags.js')))).toBe(false)
    // MO1's loosening (0111), proven the same way: the provider vocabulary imports nothing.
    expect(importsSomething(read(join(SRC, 'tools/rabbit_v0.1.0/storage/index.js')))).toBe(false)
    // The GW1 loosening, proven the same way: gatewayWords imports nothing.
    expect(importsSomething(read(join(SRC, 'components/settings/gatewayWords.js')))).toBe(false)
    // The GW3 loosening, proven the same way: gatewayDoors imports nothing.
    expect(importsSomething(read(join(SRC, 'tools/rabbit_v0.1.0/bins/gatewayDoors.js')))).toBe(false)
    // The VW1c loosening, proven the same way: tableViewsModel imports nothing.
    expect(importsSomething(read(join(SRC, 'tools/rabbit_v0.1.0/state/tableViewsModel.js')))).toBe(false)
    // The assistant's track, build 5, proven the same way: the notes pages' in-memory store imports nothing.
    expect(importsSomething(read(join(SRC, 'pipeline/notes/memoryNotesApi.js')))).toBe(false)
    // The assistant's track, build 3, proven the same way: the Pipeline's refusals import nothing.
    expect(importsSomething(read(join(SRC, 'pipeline/data/errors.js')))).toBe(false)
    // Build 8, proven the same way: the three shared files the canned assistant reads import nothing.
    for (const shared of ['chatFileLimits.ts', 'assistant/refusals.ts', 'pipelineCompute.ts']) {
      expect(importsSomething(read(resolve(SRC, '..', 'supabase/functions/_shared', shared))), shared).toBe(false)
    }
    // The FX2 loosening, proven the same way. VW1b (2026-10-17): taskItemsModel
    // imports assetTypes.js and only it (her Q-N1b sorts by an asset's own
    // type, in the Assets table's order), which imports nothing — so neither
    // can carry the fixtures anywhere either (budgetVersionModel's shape, below).
    const itemModelImports = (codeOf(read(join(SRC, 'tools/rabbit_v0.1.0/state/taskItemsModel.js'))).match(/from\s+'[^']+'|\bimport\s*\(|\brequire\s*\(/g) || [])
    expect(itemModelImports).toEqual(["from './assetTypes'"])
    expect(importsSomething(read(join(SRC, 'tools/rabbit_v0.1.0/state/assetTypes.js')))).toBe(false)
    // The S5 loosening, proven the same way: budgetMath imports nothing, and
    // budgetVersionModel imports dates.js and budgetMath.js (F2: the money
    // rules it saves a bid with) and only those, each importing nothing — so
    // neither can carry the fixtures anywhere either.
    expect(importsSomething(read(join(SRC, 'components/Budget/budgetMath.js')))).toBe(false)
    expect(importsSomething(read(join(SRC, 'tools/rabbit_v0.1.0/dates.js')))).toBe(false)
    const modelImports = (codeOf(read(join(SRC, 'tools/rabbit_v0.1.0/state/budgetVersionModel.js'))).match(/from\s+'[^']+'|\bimport\s*\(|\brequire\s*\(/g) || [])
    expect(modelImports).toEqual(["from '../dates'", "from '../../../components/Budget/budgetMath'"])
    // The S5b loosening: setAside imports budgetVersionModel and only that
    // (proven pure just above).
    const asideImports = (codeOf(read(join(SRC, 'tools/rabbit_v0.1.0/state/setAside.js'))).match(/from\s+'[^']+'|\bimport\s*\(|\brequire\s*\(/g) || [])
    expect(asideImports).toEqual(["from './budgetVersionModel'"])
    for (const planted of ["import x from './y'", "export { a } from './b'", "const m = await import('./c')", "const z = require('z')",
      "export {\n  showDate as _showDate,\n} from './dates'", "export * from './e'", "export * as f from './f'"]) {
      expect(importsSomething(planted), planted).toBe(true)
    }
    expect(importsSomething('// import nothing\nexport const A = 1')).toBe(false)
    expect(importsSomething("export { A, B }\nexport const C = 'taken from the list'")).toBe(false)
  })

  it('a built dist/, when one is present, carries none of the fixture text', () => {
    // Opt-in: CI has no dist/. Locally, `npx vite build` (or `build:dev`) then this
    // test is the proof the header of devFixtures.js promises. Any build passes
    // it — Vite treats every `vite build` as production and DEV is false.
    const dist = resolve(SRC, '..', 'dist', 'assets')
    if (!existsSync(dist)) return
    const built = readdirSync(dist).filter((n) => /\.(js|css)$/.test(n)).map((n) => readFileSync(join(dist, n), 'utf8')).join('\n')
    expect(built.length).toBeGreaterThan(100000)
    for (const needle of ['VITE_DEV_FIXTURES', 'wilson.dev-fixtures', 'Lantern & Ash', 'Salt Hours', 'f1c70000-', 'DevFixturesBadge', 'dev-fixtures-badge', 'Dev fixtures', 'devFixtures', 'fixturesAdapter', 'otterFixtures',
      // Build 8: the canned assistant's own sentence.
      'a stand-in answers for the assistant']) {
      expect(built, needle).not.toContain(needle)
    }
  })

  it('the control: the checker would catch an unguarded read and an unguarded seam', () => {
    const badRead = "const on = import.meta.env.VITE_DEV_FIXTURES === '1'"
    expect(badRead).not.toMatch(/import\.meta\.env\.DEV && import\.meta\.env\.VITE_DEV_FIXTURES === '1'/)
    const badSeam = 'const fx = devFixtures()'
    expect(badSeam).not.toContain('import.meta.env.DEV')
  })
})
