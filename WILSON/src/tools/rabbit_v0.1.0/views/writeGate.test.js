// =============================================================================
// writeGate.test.js — Session 29.
//
// A source-level guard, in the shape taskPayloadKeys.test.js established, for
// two failures that no runtime test in this repo can see. Nothing in the suite
// mounts React, so there is no way to assert "the New task button is greyed for
// a reviewer" — the honest substitute is to assert, in the source, that the
// gate is REFERENCED and that it is referenced CORRECTLY.
//
// ── WHAT HAPPENED (1): the ungated surface ───────────────────────────────────
// `TimelineView.jsx` had ZERO occurrences of canWrite / canOnProject /
// usePermissions. It was the only task-creating surface in R.A.B.B.I.T. with no
// permission gate at all, so it offered a dozen ways to create a task to users
// the database would always refuse, and the refusal reached them as
//
//     new row violates row-level security policy for table "tasks"
//
// That took four sessions to find because a missing gate has no symptom until
// someone without permission uses the screen — and everyone who tested it had
// permission. This test fails the moment the gate is deleted again.
//
// ── WHAT HAPPENED (2): the silently-wrong gate ───────────────────────────────
// 🚨 This is the more valuable half, and it caught a REAL live defect while
// being written. `canOnProject` takes `{ appRole, projectRole, isStaffed,
// ready }` and `ready` DEFAULTS TO TRUE. Omit it and "permissions are still
// loading" evaluates as "denied": `appRole` is null until the first
// getSession() settles, so on a staffed project the seat check fails and the
// control disappears for someone fully authorised. If getSession() never
// settles — the known auth-js global-lock defect — it never comes back.
//
// That is the S23 bug. S23 fixed it in ProjectTasksView and ProjectAssetsView
// and the fix was never carried to `TaskDetailPopup.jsx`, which passed three of
// the four fields and looked entirely correct for five sessions. A grep for
// "does this file have a gate" says yes. Only reading the ARGUMENT says no.
//
// So the scan resolves each call's context object — inline literal or named
// const — and requires `ready` in it.
// =============================================================================

import { describe, it, expect } from 'vitest'
import { readFileSync, readdirSync, statSync } from 'node:fs'
import { join, relative } from 'node:path'

const SRC = new URL('../../../', import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1')

function walk(dir, out = []) {
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry)
    if (statSync(full).isDirectory()) {
      if (entry === 'node_modules' || entry === 'dist') continue
      walk(full, out)
    } else if (/\.(js|jsx)$/.test(entry) && !/\.test\.jsx?$/.test(entry)) {
      out.push(full)
    }
  }
  return out
}

/** Read one source file by its path relative to `src/`. */
function readSrc(rel) {
  return readFileSync(join(SRC, rel), 'utf8')
}

/**
 * Blank out comments, preserving every offset and line break.
 *
 * Necessary, not tidy: TeamView's header comment says "canOnProject() here is
 * presentation only", and the raw scan matched that prose as a call site with
 * an unresolvable context object. A guard that reports a phantom offender is
 * one someone eventually silences, taking the real offenders with it.
 * Replacing comment bodies with spaces keeps `line` and every index correct.
 */
function blankComments(text) {
  let out = ''
  let i = 0
  while (i < text.length) {
    if (text[i] === '/' && text[i + 1] === '/') {
      while (i < text.length && text[i] !== '\n') { out += ' '; i++ }
    } else if (text[i] === '/' && text[i + 1] === '*') {
      while (i < text.length && !(text[i] === '*' && text[i + 1] === '/')) {
        out += text[i] === '\n' ? '\n' : ' '
        i++
      }
      out += '  '
      i += 2
    } else {
      out += text[i]
      i++
    }
  }
  return out
}

/**
 * Balanced-paren scan for `canOnProject(` argument lists — a regex cannot do
 * this, because the first argument is usually a multi-line object literal.
 * Returns { file, line, args } per site.
 */
function canOnProjectCallSites() {
  const sites = []
  for (const file of walk(SRC)) {
    const text = blankComments(readFileSync(file, 'utf8'))
    const re = /\bcanOnProject\s*\(/g
    let m
    while ((m = re.exec(text)) !== null) {
      let depth = 1
      let i = re.lastIndex
      while (i < text.length && depth > 0) {
        const c = text[i]
        if (c === '(') depth++
        else if (c === ')') depth--
        i++
      }
      sites.push({
        file: relative(SRC, file).replace(/\\/g, '/'),
        line: text.slice(0, m.index).split('\n').length,
        args: text.slice(re.lastIndex, i - 1),
        text,
      })
    }
  }
  return sites
}

/**
 * The context object a call site actually passes, as raw text.
 *
 * Two shapes are in use and both are legitimate:
 *   canOnProject({ appRole, … }, 'action')   → inline literal
 *   canOnProject(gateCtx, 'action')          → a const declared above
 * The second is the reason a naive "does the call contain `ready`" regex is
 * not enough: it would report a false failure on every correct call site that
 * happens to name its object.
 */
function contextTextFor(site) {
  const first = site.args.trimStart()
  if (first.startsWith('{')) {
    let depth = 0
    for (let i = 0; i < first.length; i++) {
      if (first[i] === '{') depth++
      else if (first[i] === '}') {
        depth--
        if (depth === 0) return first.slice(0, i + 1)
      }
    }
    return first
  }
  const ident = first.match(/^([A-Za-z_$][\w$]*)/)?.[1]
  if (!ident) return null
  // Resolve `const <ident> = { … }` in the same file.
  const declRe = new RegExp(`\\b(?:const|let|var)\\s+${ident}\\s*=\\s*\\{`)
  const dm = declRe.exec(site.text)
  if (!dm) return null
  const openIdx = site.text.indexOf('{', dm.index)
  let depth = 0
  for (let i = openIdx; i < site.text.length; i++) {
    if (site.text[i] === '{') depth++
    else if (site.text[i] === '}') {
      depth--
      if (depth === 0) return site.text.slice(openIdx, i + 1)
    }
  }
  return null
}

/* ── Reading a JSX element's own attributes (UI overhaul B3, 2026-09-24) ─────
 *
 * The Timeline test below used to find each pane's props by slicing from
 * `<Pane` to the literal "\n      />" — the closing line at SIX spaces of
 * indent — so it checked the file's formatting as much as its gate. Measured
 * by mutating the real file (eight mutants, three legitimate edits): a
 * re-indented block did not fail it, the slice ran on past the block to the
 * next six-space closer in the file, so a re-indented DetailPane with its
 * prop DELETED still passed on a later element's prop. A prop inside a
 * comment passed; `canWrite={true}` after the real prop (the value React
 * uses) passed; a spread after it passed; and a second, ungated render was
 * never looked at. The restyle has to touch all three blocks, so the check
 * had to stop depending on how they are laid out before that began.
 *
 * So this reads what React reads: the element's opening tag, scanned from
 * `<Name` to the `>` or `/>` that closes it, with braces, strings, template
 * literals and comments tracked, so a `>` inside an arrow function or a
 * comparison never ends the tag. The result is the tag's attributes in
 * order — [name, value text] — with a spread recorded as '...'. Anything the
 * scanner cannot read returns null, which the test reports as a FAILURE:
 * an unparseable tag is never a pass.
 */
function skipQuoted(src, i) { // src[i] is ' or "
  const q = src[i]
  for (i++; i < src.length; i++) {
    if (src[i] === '\\') { i++; continue }
    if (src[i] === q) return i + 1
  }
  return -1
}

function skipComment(src, i) { // src[i] is '/', src[i + 1] is '/' or '*'
  if (src[i + 1] === '/') {
    const end = src.indexOf('\n', i)
    return end < 0 ? src.length : end
  }
  const end = src.indexOf('*/', i + 2)
  return end < 0 ? -1 : end + 2
}

function skipTemplate(src, i) { // src[i] is a backtick
  for (i++; i < src.length; i++) {
    if (src[i] === '\\') { i++; continue }
    if (src[i] === '`') return i + 1
    if (src[i] === '$' && src[i + 1] === '{') {
      const end = skipBraced(src, i + 1)
      if (end < 0) return -1
      i = end - 1
    }
  }
  return -1
}

/** From a `{`, the index just past its matching `}` (or -1). */
function skipBraced(src, i) {
  let depth = 0
  while (i < src.length) {
    const c = src[i]
    if (c === "'" || c === '"') i = skipQuoted(src, i)
    else if (c === '`') i = skipTemplate(src, i)
    else if (c === '/' && (src[i + 1] === '/' || src[i + 1] === '*')) i = skipComment(src, i)
    else {
      if (c === '{') depth++
      else if (c === '}' && --depth === 0) return i + 1
      i++
    }
    if (i < 0) return -1
  }
  return -1
}

/** The attributes of the JSX opening tag that starts at `from`, in order, or null. */
function openingTagAttributes(src, from) {
  const open = /^<[A-Za-z_$][\w$.]*/.exec(src.slice(from, from + 200))
  if (!open) return null
  const attrs = []
  let i = from + open[0].length
  while (i < src.length) {
    const c = src[i]
    if (/\s/.test(c)) { i++; continue }
    if (c === '>' || (c === '/' && src[i + 1] === '>')) return attrs
    if (c === '/' && (src[i + 1] === '/' || src[i + 1] === '*')) {
      i = skipComment(src, i)
      if (i < 0) return null
      continue
    }
    if (c === '{') {
      const end = skipBraced(src, i)
      if (end < 0) return null
      attrs.push(['...', src.slice(i + 1, end - 1).trim()])
      i = end
      continue
    }
    const name = /^[A-Za-z_$][\w$:-]*/.exec(src.slice(i, i + 200))
    if (!name) return null
    i += name[0].length
    let j = i
    while (/\s/.test(src[j] || '')) j++
    if (src[j] !== '=') { attrs.push([name[0], 'true']); continue }
    j++
    while (/\s/.test(src[j] || '')) j++
    let end = -1
    if (src[j] === '{') end = skipBraced(src, j)
    else if (src[j] === '"' || src[j] === "'") end = skipQuoted(src, j)
    if (end < 0) return null
    const raw = src.slice(j, end)
    attrs.push([name[0], raw[0] === '{' ? raw.slice(1, -1).trim() : raw])
    i = end
  }
  return null
}

/** What `canWrite` resolves to on an element: the LAST spelling wins, and a
    spread after it could replace it, so that is reported as 'spread'. */
function gateValue(attrs) {
  let at = -1
  attrs.forEach(([name], k) => { if (name === 'canWrite') at = k })
  if (at < 0) return null
  if (attrs.slice(at + 1).some(([name]) => name === '...')) return 'spread'
  return attrs[at][1]
}

/** Offsets of every `<Name` render in `code` (not `<NameX`, not `</Name`). */
const renderSites = (code, name) => [...code.matchAll(new RegExp(`<${name}(?![\\w$.])`, 'g'))].map((m) => m.index)

/**
 * Whether a component's `canWrite` comes from useProjectAccess(): 'ok', or
 * what is wrong. Destructured as `canWrite` itself, nothing else may assign
 * it; bound to another name (`canWrite: projectCanWrite`, post-overhaul S5d,
 * so the Timeline can also stand down while a bid version is viewed), there
 * must be exactly one `const canWrite = <that name> && …`.
 */
function gateDerivation(text) {
  const m = text.match(/const\s*\{([^}]*)\}\s*=\s*useProjectAccess\s*\(/)
  if (!m) return 'no destructure of useProjectAccess()'
  const binding = m[1].match(/\bcanWrite\b\s*(?::\s*([A-Za-z_$][\w$]*))?/)
  if (!binding) return 'useProjectAccess()\'s canWrite is not taken'
  const assigned = [...text.matchAll(/(?:const|let|var)\s+canWrite\s*=\s*([^\n;]+)/g)].map((a) => a[1].trim())
  const bound = binding[1] || null
  if (!bound) return assigned.length ? `canWrite also assigned: ${assigned.join(' / ')}` : 'ok'
  if (assigned.length !== 1) return `canWrite assigned ${assigned.length} times beside the gate's ${bound}`
  return new RegExp(`^${bound}\\s*&&\\s*\\S`).test(assigned[0]) ? 'ok' : `canWrite = ${assigned[0]}`
}

describe('project write gate', () => {
  const sites = canOnProjectCallSites()

  it('finds the call sites at all — the instrument works', () => {
    // Standing rule 2: before believing an absence, prove the instrument can
    // see a presence. A scan that silently matched nothing would pass every
    // assertion below forever.
    // Build 6: ProjectTasksView no longer calls canOnProject (it takes the
    // gate from useProjectAccess, below), so the presence proved here is the
    // one place the open project's context is assembled.
    expect(sites.length).toBeGreaterThanOrEqual(4)
    expect(sites.some(s => s.file.endsWith('state/useProjectAccess.js'))).toBe(true)
  })

  it('every canOnProject() call passes `ready` — omitting it renders "loading" as "denied"', () => {
    const offenders = []
    for (const site of sites) {
      // projectRoleMatrix.js defines the function and calls it internally from
      // projectActionDeniedReason, forwarding whatever ctx it was handed.
      if (site.file.endsWith('permissions/projectRoleMatrix.js')) continue
      const ctxText = contextTextFor(site)
      if (ctxText == null) {
        offenders.push(`${site.file}:${site.line} (context object could not be resolved)`)
        continue
      }
      if (!/\bready\s*[:,}]/.test(ctxText)) {
        offenders.push(`${site.file}:${site.line}`)
      }
    }
    expect(offenders,
      '`ready` defaults to TRUE inside canOnProject, so a call that omits it ' +
      'turns "the session has not resolved yet" into "denied" — the control ' +
      'vanishes for an authorised user and, if getSession() hangs, never returns'
    ).toEqual([])
  })

  it('TimelineView gates its writes — it is the surface that had no gate at all', () => {
    const text = blankComments(readSrc('tools/rabbit_v0.1.0/views/TimelineView.jsx'))

    // 🚨 The first draft of this test asserted only that the file MENTIONED
    // useProjectAccess. Proving it by breaking it (replacing the gate with
    // `const canWrite = true` while leaving the import in place) showed all
    // five assertions still passing — the exact S29 defect, reintroducible in
    // one line, with a green suite. Requiring the CALL is what closes it, and
    // it is the reason the house rule is "prove a test by breaking it" rather
    // than "watch it pass".
    expect(text, 'TimelineView must CALL the gate, not merely import it')
      .toMatch(/useProjectAccess\s*\(/)

    // And the flag must come FROM that call. A hardcoded `canWrite = true`
    // satisfies every downstream check while gating nothing.
    //
    // ⚠️ Stated positively on purpose. The first attempt asserted the file
    // contains no `canWrite = true`, which FAILED on the real code: five
    // sub-components legitimately declare `canWrite = true` as a DEFAULT
    // PARAMETER. A blunt negative would have had to be deleted, and the
    // assertion with it.
    expect(text, 'canWrite must be destructured from the gate, not assigned a literal')
      .toMatch(/const\s*\{[^}]*\bcanWrite\b[^}]*\}\s*=\s*useProjectAccess\s*\(/)
    // Post-overhaul S5d: the gate's answer is bound to another name
    // (`canWrite: projectCanWrite`) so `canWrite` can ALSO stand down while a
    // bid version is viewed (F2: viewing is read-only). Then `canWrite` must be
    // BUILT from that name — `const canWrite = projectCanWrite && …` — or the
    // destructure above would pass beside a `const canWrite = true` that gates
    // nothing (the assertion's whole point, renamed around).
    expect(gateDerivation(text), 'canWrite must be the gate\'s answer AND-ed with anything else, once').toBe('ok')
  })
  it('CONTROL: the derivation check fails on a literal, an OR and a second assignment, and passes the gate\'s own name or the S5d AND', () => {
    const gate = 'const { canWrite: projectCanWrite, writeReason } = useProjectAccess()\n'
    expect(gateDerivation(`${gate}const canWrite = projectCanWrite && !viewing`)).toBe('ok')
    expect(gateDerivation('const { canWrite, writeReason } = useProjectAccess()')).toBe('ok')
    expect(gateDerivation(`${gate}const canWrite = true`)).not.toBe('ok')
    expect(gateDerivation(`${gate}const canWrite = projectCanWrite || viewing`)).not.toBe('ok')
    expect(gateDerivation(`${gate}const canWrite = projectCanWrite && !viewing\nconst canWrite = true`)).not.toBe('ok')
    expect(gateDerivation(gate)).not.toBe('ok')
  })

  it('the Timeline gates the funnel AND the affordances, not just the funnel', () => {
    const raw = readSrc('tools/rabbit_v0.1.0/views/TimelineView.jsx')
    // Gating openNewTask alone would leave ~12 visible, inert affordances —
    // the S23 "the button does nothing" defect in a new place. These are the
    // three panes that render or host them; EVERY render of each must pass
    // the flag as its own attribute. Render sites are found in the
    // comment-blanked text (a `<DetailPane` in prose is not a render) and read
    // from the raw text at the same offset, which blankComments preserves.
    const code = blankComments(raw)
    for (const pane of ['DetailZoomToolbar', 'DetailPane', 'OverviewPane']) {
      const sites = renderSites(code, pane)
      expect(sites.length, `${pane} should be rendered by TimelineView`).toBeGreaterThan(0)
      for (const at of sites) {
        const attrs = openingTagAttributes(raw, at)
        expect(attrs, `${pane} (offset ${at}): its opening tag could not be read`).not.toBeNull()
        expect(gateValue(attrs),
          `${pane} must receive canWrite={canWrite} as its own attribute (the last of that name, ` +
          'with no spread after it), or its affordances stay live').toBe('canWrite')
      }
    }
  })

  it('CONTROL: the pane check reads the attribute React reads, at any indent', () => {
    // Written into the real TimelineView.jsx, the commented-out prop, the later
    // `canWrite={true}`, the spread, the second ungated render and the
    // re-indented block with no prop all PASSED the old "\n      />" slice
    // (B3, 2026-09-24). Each is a self-contained snippet here, through the
    // same functions the assertion above uses, so a change to the scanner is
    // checked against every one of them.
    const check = (snippet) => renderSites(blankComments(snippet), 'DetailPane').map((at) => {
      const attrs = openingTagAttributes(snippet, at)
      return attrs && gateValue(attrs)
    })
    // gated, whatever the formatting
    expect(check('<DetailPane\n  rows={rows}\n  canWrite={canWrite}\n        />')).toEqual(['canWrite'])
    expect(check('<DetailPane onX={() => a > b} canWrite={canWrite} label="a > b" />')).toEqual(['canWrite'])
    expect(check('<DetailPane onX={(e) => `${e} }`} canWrite={canWrite}>{kids}</DetailPane>')).toEqual(['canWrite'])
    expect(check('<DetailPane {...rest} canWrite={canWrite} />')).toEqual(['canWrite'])
    // gates nothing
    expect(check('<DetailPane rows={rows} />')).toEqual([null])
    expect(check('<DetailPane canWrite={true} />')).toEqual(['true'])
    expect(check('<DetailPane canWrite={canWrite} canWrite={true} />')).toEqual(['true'])
    expect(check('<DetailPane canWrite={canWrite} {...{ canWrite: true }} />')).toEqual(['spread'])
    expect(check('<DetailPane /* canWrite={canWrite} */ rows={rows} />')).toEqual([null])
    expect(check('<DetailPane rows={rows}\n  // canWrite={canWrite}\n/>')).toEqual([null])
    expect(check('<DetailPane onX={() => { const canWrite = true }} />')).toEqual([null])
    expect(check('<DetailPane canWrite={canWrite} />\n<DetailPane rows={rows} />')).toEqual(['canWrite', null])
    // a render inside a comment is not a render
    expect(check('// <DetailPane canWrite={canWrite} />')).toEqual([])
    expect(check('{/* <DetailPane canWrite={canWrite} /> */}')).toEqual([])
    // an unreadable tag is null, which the assertion reports as a failure
    expect(check('<DetailPane canWrite={canWrite} onX={() => "unterminated} />')).toEqual([null])
  })

  it('every R.A.B.B.I.T. surface that creates project entities consults the gate', () => {
    // The census that would have caught the Timeline in S23 instead of S29.
    // Post-overhaul S3b: the Scenes tab, whose scene and shot verbs were
    // ungated until a reviewer could write shot lists beside them.
    // Build 6: the Levels and Experiences page (EntityListView), gated since R1
    // by a context it built by hand, now on useProjectAccess.
    const surfaces = [
      'tools/rabbit_v0.1.0/views/TimelineView.jsx',
      'tools/rabbit_v0.1.0/views/ProjectTasksView.jsx',
      'tools/rabbit_v0.1.0/views/ProjectAssetsView.jsx',
      'tools/rabbit_v0.1.0/components/TaskDetailPopup.jsx',
      'tools/rabbit_v0.1.0/views/ScenesView.jsx',
      'tools/rabbit_v0.1.0/views/EntityListView.jsx',
    ]
    const ungated = surfaces.filter(rel => !/useProjectAccess|canOnProject/.test(readSrc(rel)))
    expect(ungated, 'these surfaces write project entities and must gate them').toEqual([])
  })

  // Build 6 (0150/0151): the task surfaces moved onto useProjectAccess(). A
  // context built by hand there had `ready` but neither `noRoles` (the Local
  // Server has no roles: since 0151 closed a project with no team, every
  // write there read as denied) nor the roster's readiness (an unloaded
  // roster read as "no team"). Each must CALL the gate, build no context of
  // its own (no `appRole:` key, no canOnProject call), and gate a task's own
  // fields through canWorkOnTask on the gate's context. The Dashboard spans
  // projects, so it builds each project's context itself — in ONE literal,
  // which must carry both fields.
  const TASK_SURFACES = [
    'tools/rabbit_v0.1.0/views/ProjectTasksView.jsx',
    'tools/rabbit_v0.1.0/components/TaskDetailPopup.jsx',
    'tools/rabbit_v0.1.0/views/TimelineView.jsx',
  ]
  const taskGateProblems = (code) => {
    const out = []
    if (!/\buseProjectAccess\s*\(\s*\)/.test(code)) out.push('does not call useProjectAccess()')
    if (/\bappRole\s*:/.test(code)) out.push('builds a gate context by hand (appRole:)')
    if (/\bcanOnProject\s*\(/.test(code)) out.push('calls canOnProject with a context of its own')
    if (!/\bcanWorkOnTask\s*\(\s*gateCtx\b/.test(code)) out.push('no canWorkOnTask(gateCtx, …) for a task\'s own fields')
    return out
  }
  /** Every object literal in `code` that holds `key:`, whole (brace-matched both ways). */
  const literalsWith = (code, key) => [...code.matchAll(new RegExp(`\\b${key}\\s*:`, 'g'))].map((m) => {
    let depth = 0
    let open = -1
    for (let i = m.index; i >= 0 && open < 0; i--) {
      if (code[i] === '}') depth++
      else if (code[i] === '{') { if (depth === 0) open = i; else depth-- }
    }
    if (open < 0) return null
    let d = 0
    for (let j = open; j < code.length; j++) {
      if (code[j] === '{') d++
      else if (code[j] === '}' && --d === 0) return code.slice(open, j + 1)
    }
    return null
  })
  const dashboardGateProblems = (code) => {
    const lits = literalsWith(code, 'projectRole')
    if (lits.length !== 1) return [`${lits.length} gate contexts built, not one`]
    const out = []
    if (!/\bready\s*:/.test(lits[0] || '')) out.push('its context has no `ready`')
    if (!/\bnoRoles\b/.test(lits[0] || '')) out.push('its context has no `noRoles`')
    if (!/\bcanWorkOnTask\s*\(\s*gateCtxOf\s*\(/.test(code)) out.push('a row is not gated by canWorkOnTask on that context')
    return out
  }
  it('the task surfaces take their gate from useProjectAccess(), build none by hand, and gate a task by canWorkOnTask (build 6)', () => {
    for (const rel of TASK_SURFACES) {
      expect(taskGateProblems(blankComments(readSrc(rel))), rel).toEqual([])
    }
  })
  it('the Dashboard builds each project\'s context in one literal, with `ready` and `noRoles` (build 6)', () => {
    expect(dashboardGateProblems(blankComments(readSrc('components/Dashboard/DashboardTasksView.jsx')))).toEqual([])
  })
  it('CONTROL: the task-surface and Dashboard checks fail on a hand-built context, a missing call, or a context without noRoles', () => {
    const gate = 'const { gateCtx, canWrite } = useProjectAccess()\nconst ok = canWorkOnTask(gateCtx, task, userId)'
    expect(taskGateProblems(gate)).toEqual([])
    // The S29 shape, back again: a context of the view's own.
    const handBuilt = 'const gateCtx = { appRole: role, projectRole: r, isStaffed: s, ready }\nconst canWrite = canOnProject(gateCtx, "project.entity.write")\nconst ok = canWorkOnTask(gateCtx, task, userId)'
    expect(taskGateProblems(handBuilt)).toEqual(expect.arrayContaining([
      'does not call useProjectAccess()', 'builds a gate context by hand (appRole:)', 'calls canOnProject with a context of its own',
    ]))
    expect(taskGateProblems('const { canWrite } = useProjectAccess()')).toEqual(['no canWorkOnTask(gateCtx, …) for a task\'s own fields'])
    const dash = (fields) => `const gateCtxOf = (p) => { const gateCtx = { appRole, projectRole: mine[p], isStaffed: s[p], ${fields} }; return gateCtx }\nconst row = (t) => canWorkOnTask(gateCtxOf(t.project_id), t, me)`
    expect(dashboardGateProblems(dash('ready: permsReady, noRoles'))).toEqual([])
    expect(dashboardGateProblems(dash('ready: permsReady'))).toEqual(['its context has no `noRoles`'])
    expect(dashboardGateProblems(dash('noRoles'))).toEqual(['its context has no `ready`'])
    expect(dashboardGateProblems(`${dash('ready, noRoles')}\nconst x = { projectRole: 'reviewer' }`)).toEqual(['2 gate contexts built, not one'])
  })

  // MO1 (0110, MOTH_DESIGN §2.2 CL-1): Files decides a personal space through
  // the gate itself, so the suite's `ready` rule above reaches it.
  it('the Files page decides a personal space through canOnProject', () => {
    expect(readSrc('components/Resources/ProjectFilesExplorer.jsx')).toMatch(/canOnProject\(personalCtx, 'project\.entity\.write'\)/)
  })

  // Post-overhaul S3b step 7: the Timeline test's shape, for the Scenes tab:
  // its scene and shot verbs gated where they are drawn, the flags from the
  // gate's CALL, and every table, gallery and popup render handed them as its
  // own attributes (a sub-view's gates default to false, so a render without
  // one greys what it gates — and one handed `true` gates nothing).
  // 0151 (build 6) split the tab's one gate in two. CREATING and CHANGING a
  // scene or a shot is project.items.write (`canItems`: a reviewer has it);
  // DELETING one stays project.entity.write (`canWriteProject`: a reviewer
  // does not). Every table, gallery and popup takes the delete gate as its
  // `canWrite`; every table and popup takes the change gate as `canItems`.
  const SCENES = 'tools/rabbit_v0.1.0/views/ScenesView.jsx'
  const DELETE_SUBVIEWS = ['SceneTable', 'ShotTable', 'SceneGallery', 'ShotGallery', 'SceneDetailPopup', 'ShotDetailPopup']
  const CHANGE_SUBVIEWS = ['SceneTable', 'ShotTable', 'SceneDetailPopup', 'ShotDetailPopup']
  // [view, its prop, the gate it must be handed]. Post-overhaul S3c, step 3:
  // EditTable (an edit's cut) changes a shot's status and frame count, and
  // deletes nothing, so its own `canWrite` is the CHANGE gate.
  const SCENE_GATES = [
    ['EditTable', 'canWrite', 'canItems'],
    ...DELETE_SUBVIEWS.map((view) => [view, 'canWrite', 'canWriteProject']),
    ...CHANGE_SUBVIEWS.map((view) => [view, 'canItems', 'canItems']),
  ]
  /** What `prop` resolves to on an element — gateValue's rule (the last
      spelling wins; a spread after it is 'spread') for any prop. */
  const propValue = (attrs, prop) => {
    let at = -1
    attrs.forEach(([name], k) => { if (name === prop) at = k })
    if (at < 0) return null
    if (attrs.slice(at + 1).some(([name]) => name === '...')) return 'spread'
    return attrs[at][1]
  }
  // Review round 1 (R1-04): the scene and shot popups made tasks for a
  // reviewer — RelationsPanel shows "Add new task" whenever it is handed
  // onCreateTask, and the funnel behind it checked nothing. Every hand-off
  // of onCreateTask is conditional on the popup's gate, and every
  // handleCreateTask refuses first. (0151 left tasks on the entity gate.)
  const TOOLBAR_GATE = '<GatedAction allowed={canAddRows} reason={addReason}>'
  const ADD_ROWS = /const canAddRows = canItems && viewed\.mode !== 'archived' && !editOnScreen\r?\n/
  const taskGates = (code) => ({
    sites: (code.match(/onCreateTask=/g) || []).length,
    gated: (code.match(/onCreateTask=\{canWrite \? /g) || []).length,
    funnels: (code.match(/function handleCreateTask\(/g) || []).length,
    refused: (code.match(/function handleCreateTask\([^)]*\) \{\s*if \(!canWrite\) return\b/g) || []).length,
  })
  // 0151: a popup's own writes go through useEntityWindow on the CHANGE gate,
  // so its Delete must not reach the hook's requestDelete directly: each
  // popup asks through its own funnel, which the DELETE gate refuses first.
  const popupDeletes = (code) => ({
    hook: (code.match(/useEntityWindow\(\{[^}]*canWrite: canItems,/g) || []).length,
    funnels: (code.match(/function delete(?:Scene|Shot)\(\) \{ if \(canWrite\) requestDelete\(\) \}/g) || []).length,
    direct: (code.match(/onClick=\{requestDelete\}/g) || []).length,
  })
  it('ScenesView takes both gates from the call, and hands each to every table, gallery and popup it gates', () => {
    const raw = readSrc(SCENES)
    const code = blankComments(raw)
    expect(code).toMatch(/const\s*\{[^}]*\bcanWrite\s*:\s*canWriteProject\b[^}]*\}\s*=\s*useProjectAccess\s*\(/)
    expect(code).toMatch(/const\s*\{[^}]*\bcanItems\b[^}]*\bitemsReason\b[^}]*\}\s*=\s*useProjectAccess\s*\(/)
    // Neither is assigned again beside the gate's own (a `const canItems =
    // true` would pass every check below while gating nothing).
    expect(code).not.toMatch(/\b(?:const|let|var)\s+(?:canItems|canWriteProject)\s*=/)
    for (const [view, prop, want] of SCENE_GATES) {
      const sites = renderSites(code, view)
      expect(sites.length, `${view} should be rendered by ScenesView`).toBeGreaterThan(0)
      for (const at of sites) {
        const attrs = openingTagAttributes(raw, at)
        expect(attrs, `${view} (offset ${at}): its opening tag could not be read`).not.toBeNull()
        expect(propValue(attrs, prop), `${view} must receive ${prop}={${want}}`).toBe(want)
      }
    }
    // The toolbar's two creates sit inside a GatedAction whose flag is the
    // change gate's — and is off while an archived list, read-only, is on
    // screen (review round 1, R1-02: a new row there went to the ACTIVE
    // list), and (post-overhaul S3c, step 3) while an edit is on screen,
    // where a new row would land in the list, out of sight of the cut. Its
    // reason is the change gate's sentence when that gate refuses.
    expect(code).toMatch(ADD_ROWS)
    expect(code).toMatch(/const addReason = !canItems \? itemsReason\r?\n/)
    expect(code).toMatch(/<GatedAction allowed=\{canAddRows\} reason=\{addReason\}>\s*<Button[^>]*onClick=\{handleNewScene\}/)
    expect(code).toMatch(/<GatedAction allowed=\{canAddRows\} reason=\{addReason\}>\s*<span ref=\{shotPickerRef\}/)
    // The page's two delete funnels refuse on the delete gate.
    expect(code).toMatch(/const handleDeleteScene = useCallback\(async \(id\) => \{\s*if \(!canWriteProject\)/)
    expect(code).toMatch(/const handleDeleteShot = useCallback\(async \(id\) => \{\s*if \(!canWriteProject\)/)
    // R1-04: both popups' task creates.
    expect(taskGates(code)).toEqual({ sites: 2, gated: 2, funnels: 2, refused: 2 })
    // 0151: both popups' Delete through their own funnel.
    expect(popupDeletes(code)).toEqual({ hook: 2, funnels: 2, direct: 0 })
  })
  it('CONTROL: the Scenes check fails on a render without a gate, with a literal, with the gates swapped, or with the toolbar ungated', () => {
    const raw = readSrc(SCENES)
    const check = (src) => SCENE_GATES.flatMap(([view, prop, want]) => renderSites(blankComments(src), view)
      .map((at) => propValue(openingTagAttributes(src, at) || [], prop) === want))
    expect(check(raw).every(Boolean)).toBe(true)
    // One render's gate taken out, or set to a literal: caught, for each gate.
    for (const attr of ['canWrite={canWriteProject}', 'canItems={canItems}']) {
      const first = raw.indexOf(attr)
      expect(first, attr).toBeGreaterThan(0)
      expect(check(raw.slice(0, first) + raw.slice(first + attr.length)).every(Boolean), attr).toBe(false)
      expect(check(raw.replace(attr, attr.replace(/\{\w+\}$/, '{true}'))).every(Boolean), attr).toBe(false)
    }
    // A table handed the change gate as its delete gate (a reviewer could
    // delete), or the cut handed the delete gate (a reviewer's cut greyed
    // again): caught.
    expect(check(raw.replace('canWrite={canWriteProject}', 'canWrite={canItems}')).every(Boolean)).toBe(false)
    expect(raw).toMatch(/<EditTable[^>]*?canWrite=\{canItems\}/)
    expect(check(raw.replace(/(<EditTable[^>]*?)canWrite=\{canItems\}/, '$1canWrite={canWriteProject}')).every(Boolean)).toBe(false)
    // The New scene button out of its GatedAction: caught.
    const code = blankComments(raw)
    expect(code.indexOf(TOOLBAR_GATE)).toBeGreaterThan(0)
    const ungated = code.replace(TOOLBAR_GATE, '')
    expect(ungated).not.toMatch(/<GatedAction allowed=\{canAddRows\} reason=\{addReason\}>\s*<Button[^>]*onClick=\{handleNewScene\}/)
    // Its flag not the change gate's (the delete gate's again, or a literal): caught.
    expect(code.replace(/const canAddRows = canItems && /, 'const canAddRows = canWriteProject && ')).not.toMatch(ADD_ROWS)
    expect(code.replace(/const canAddRows = canItems && /, 'const canAddRows = true && ')).not.toMatch(ADD_ROWS)
    // S3c: the edit term taken out is caught too.
    expect(code.replace(" && !editOnScreen\n", '\n').replace(" && !editOnScreen\r\n", '\r\n')).not.toMatch(ADD_ROWS)
    // A gate assigned beside the call: caught.
    expect(`${code}\nconst canItems = true`).toMatch(/\b(?:const|let|var)\s+(?:canItems|canWriteProject)\s*=/)
    // 0151: a popup's Delete straight to the hook (the change gate's), or a
    // funnel that does not refuse on the delete gate: caught.
    expect(popupDeletes(code.replace('onClick={deleteScene}', 'onClick={requestDelete}'))).not.toEqual({ hook: 2, funnels: 2, direct: 0 })
    expect(popupDeletes(code.replace('function deleteShot() { if (canWrite) requestDelete() }', 'function deleteShot() { requestDelete() }'))).not.toEqual({ hook: 2, funnels: 2, direct: 0 })
    // R1-04: a popup handing onCreateTask over whatever the gate, or a
    // handleCreateTask that does not refuse first: caught.
    const handOff = 'onCreateTask={canWrite ? () => setShowCreateTask(true) : undefined}'
    expect(code.indexOf(handOff)).toBeGreaterThan(0)
    expect(taskGates(code.replace(handOff, 'onCreateTask={() => setShowCreateTask(true)}'))).not.toEqual({ sites: 2, gated: 2, funnels: 2, refused: 2 })
    expect(taskGates(code.replace(/(function handleCreateTask\(draft\) \{\s*)if \(!canWrite\) return/, '$1'))).not.toEqual({ sites: 2, gated: 2, funnels: 2, refused: 2 })
  })

  // 0151 (build 6): the Assets tab moved onto useProjectAccess(). It built its
  // gate context by hand (no `noRoles`, so the Local Server's every control
  // would grey; no roster readiness, so a roster still loading would read as
  // "no team"), and it has two gates now: project.entity.write (`canWrite`:
  // delete, the Trash, a template's tasks, a task handed on) and
  // project.items.write (`canItems`: create and change an asset). Both flags
  // come from the hook's CALL, no context is built in the file, every table,
  // gallery and window render is handed both as its own attributes, and the
  // asset window — rendered by the Scenes popups too — falls back to the hook
  // for a gate its caller does not hand, never to an open default (it was
  // `canWrite = true`).
  const ASSETS_VIEW = 'tools/rabbit_v0.1.0/views/ProjectAssetsView.jsx'
  const ASSET_SUBVIEWS = ['AssetTable', 'AssetGallery', 'AssetDetailPopup', 'NewAssetPopup']
  // propValue (above, the Scenes block's) answers what a prop resolves to here too.
  const assetGateProblems = (raw) => {
    const code = blankComments(raw)
    const out = []
    const hook = code.match(/const\s*\{([^}]*)\}\s*=\s*useProjectAccess\s*\(/)
    if (!hook) out.push('no destructure of useProjectAccess()')
    for (const flag of ['canWrite', 'writeReason', 'canItems', 'itemsReason']) {
      if (hook && !new RegExp(`(^|[\\s,{])${flag}\\s*(,|$)`).test(hook[1].trim())) out.push(`${flag} is not useProjectAccess()'s`)
    }
    if (/\bcanOnProject\s*\(/.test(code)) out.push('a canOnProject() call of its own')
    if (/\bappRole\s*:/.test(code)) out.push('a gate context built by hand')
    for (const view of ASSET_SUBVIEWS) {
      const sites = renderSites(code, view)
      if (sites.length === 0) out.push(`${view} is not rendered`)
      for (const at of sites) {
        const attrs = openingTagAttributes(raw, at)
        if (!attrs) { out.push(`${view} (offset ${at}): unreadable`); continue }
        for (const flag of ['canWrite', 'canItems']) {
          if (propValue(attrs, flag) !== flag) out.push(`${view} (offset ${at}): ${flag}=${propValue(attrs, flag)}`)
        }
      }
    }
    const at = code.indexOf('export function AssetDetailPopup(')
    const popup = at < 0 ? '' : code.slice(at, code.indexOf('\n}\n', at))
    const signature = popup.slice(0, popup.indexOf('{\n'))
    if (/\bcan(Write|Items)\s*(:\s*[\w$]+\s*)?=\s*true\b/.test(signature)) out.push('the asset window opens a gate by default')
    if (!/useProjectAccess\s*\(/.test(popup)) out.push('the asset window does not fall back to useProjectAccess()')
    for (const flag of ['canWrite', 'canItems']) {
      if (!new RegExp(`const ${flag} = ${flag}Given \\?\\? access\\.${flag}\\b`).test(popup)) out.push(`the asset window's ${flag} is not its caller's or the hook's`)
    }
    return out
  }
  it('ProjectAssetsView takes both gates from useProjectAccess() and hands them to every table, gallery and window', () => {
    expect(assetGateProblems(readSrc(ASSETS_VIEW))).toEqual([])
  })
  it('CONTROL: the Assets check fails on a hand-built context, a render without a gate or with a literal, and an open default in the window', () => {
    const raw = readSrc(ASSETS_VIEW)
    expect(assetGateProblems(raw)).toEqual([])
    const first = raw.indexOf('canItems={canItems}')
    expect(first).toBeGreaterThan(0)
    expect(assetGateProblems(raw.slice(0, first) + raw.slice(first + 'canItems={canItems}'.length))).not.toEqual([])
    expect(assetGateProblems(raw.replace('canItems={canItems}', 'canItems={true}'))).not.toEqual([])
    expect(assetGateProblems(raw.replace('canWrite={canWrite}', 'canWrite={canWrite} {...rest}'))).not.toEqual([])
    const hook = /const \{ canWrite, writeReason, canItems, itemsReason \} = useProjectAccess\(\)/
    expect(raw).toMatch(hook)
    expect(assetGateProblems(raw.replace(hook, "const gateCtx = { appRole: role, ready }\n  const canWrite = true, writeReason = null, canItems = true, itemsReason = null"))).not.toEqual([])
    expect(assetGateProblems(raw.replace('canItems: canItemsGiven,', 'canItems: canItemsGiven = true,'))).not.toEqual([])
    expect(assetGateProblems(raw.replace('const canItems = canItemsGiven ?? access.canItems', 'const canItems = canItemsGiven ?? true'))).not.toEqual([])
  })
})
