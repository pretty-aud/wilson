// =============================================================================
// notesMerge — a line diff, and a three-way merge in which nobody's text is
// lost (the assistant's track, build 5).
//
// A notes page is saved only while it is still at the revision its writer
// started from (the database's note_save). When someone else saved first, the
// page comes back with their text, and merge3 combines the two from the text
// both started from: what each side changed, line by line. Changes in
// different places both land where they were made. Where both changed the
// same lines, both versions are kept, theirs first, then yours. A deletion can
// be undone by the merge; typed text never is.
//
// diffHunks is Myers' O((N+M)D) diff over lines, after the common head and
// tail are set aside. A region that differs in more than MAX_D lines is taken
// as one change, so a merge of two unrelated pages costs a bounded amount of
// work and still keeps both texts.
// =============================================================================

const MAX_D = 1000

/** A page's lines (\r\n read as \n). An empty page is one empty line, as `''.split` gives. */
export function splitLines(text) {
  return String(text ?? '').replace(/\r\n?/g, '\n').split('\n')
}

// Myers' greedy forward pass, keeping each step's frontier so the path can be
// walked back. null when the two differ by more than `cap` edits.
function editScript(a, b, cap) {
  const n = a.length
  const m = b.length
  const max = Math.min(n + m, cap)
  const off = max + 1
  const v = new Int32Array(2 * max + 3)
  const trace = []
  for (let d = 0; d <= max; d++) {
    trace.push(v.slice(off - d, off + d + 1))
    for (let k = -d; k <= d; k += 2) {
      let x = (k === -d || (k !== d && v[off + k - 1] < v[off + k + 1])) ? v[off + k + 1] : v[off + k - 1] + 1
      let y = x - k
      while (x < n && y < m && a[x] === b[y]) { x++; y++ }
      v[off + k] = x
      if (x >= n && y >= m) return walkBack(trace, n, m, d)
    }
  }
  return null
}

// The path, first step first: 0 keeps a line, 1 drops one of a, 2 adds one of b.
function walkBack(trace, n, m, depth) {
  const ops = []
  let x = n
  let y = m
  for (let d = depth; d > 0; d--) {
    const vd = trace[d] // the frontier after step d - 1, index k + d
    const k = x - y
    const prevK = (k === -d || (k !== d && vd[k - 1 + d] < vd[k + 1 + d])) ? k + 1 : k - 1
    const prevX = vd[prevK + d]
    const prevY = prevX - prevK
    while (x > prevX && y > prevY) { ops.push(0); x--; y-- }
    ops.push(x === prevX ? 2 : 1)
    x = prevX
    y = prevY
  }
  while (x > 0 && y > 0) { ops.push(0); x--; y-- }
  return ops.reverse()
}

/**
 * The changes that turn lines `a` into lines `b`, as hunks in order:
 * a[aStart, aEnd) is replaced by b[bStart, bEnd). An insertion has
 * aStart === aEnd; a deletion bStart === bEnd.
 */
export function diffHunks(a, b) {
  let head = 0
  while (head < a.length && head < b.length && a[head] === b[head]) head++
  let tail = 0
  while (tail < a.length - head && tail < b.length - head
    && a[a.length - 1 - tail] === b[b.length - 1 - tail]) tail++
  const A = a.slice(head, a.length - tail)
  const B = b.slice(head, b.length - tail)
  if (A.length === 0 && B.length === 0) return []
  const whole = [{ aStart: head, aEnd: head + A.length, bStart: head, bEnd: head + B.length }]
  if (A.length === 0 || B.length === 0) return whole
  const ops = editScript(A, B, MAX_D)
  if (!ops) return whole
  const hunks = []
  let ai = 0
  let bi = 0
  let cur = null
  for (const op of ops) {
    if (op === 0) {
      if (cur) { hunks.push(cur); cur = null }
      ai++; bi++
      continue
    }
    if (!cur) cur = { aStart: ai + head, aEnd: ai + head, bStart: bi + head, bEnd: bi + head }
    if (op === 1) { ai++; cur.aEnd = ai + head } else { bi++; cur.bEnd = bi + head }
  }
  if (cur) hunks.push(cur)
  return hunks
}

// Whether hunk h meets the group [gS, gE) so that both cannot simply apply:
// two insertions at one point, an insertion strictly inside a change, or two
// changes that overlap. (Hunks arrive sorted by where they start.)
function clashes(gS, gE, h) {
  const empty = h.aStart === h.aEnd
  if (gS === gE) return empty && h.aStart === gS
  if (empty) return h.aStart > gS && h.aStart < gE
  return h.aStart < gE
}

// One side's version of the base lines [gS, gE), its hunks applied.
function regionOf(base, gS, gE, hunks) {
  const out = []
  let p = gS
  for (const h of hunks) {
    for (let i = p; i < h.aStart; i++) out.push(base[i])
    for (let i = h.bStart; i < h.bEnd; i++) out.push(h.lines[i])
    p = h.aEnd
  }
  for (let i = p; i < gE; i++) out.push(base[i])
  return out
}

const sameLines = (x, y) => x.length === y.length && x.every((l, i) => l === y[i])

/**
 * Merge two pages that both started from `base`: `mine` (this window's text)
 * and `theirs` (what was saved meanwhile). Never drops a line either side
 * typed; where both changed the same lines, theirs come first, then mine.
 *
 * `strict`: where both changed the same lines differently, give up and
 * return null instead. Taking an old change out of a page uses this: keeping
 * both versions there would put the old words back beside the new ones.
 */
export function merge3(base, mine, theirs, { strict = false } = {}) {
  const o0 = String(base ?? '')
  const a0 = String(mine ?? '')
  const b0 = String(theirs ?? '')
  if (a0 === b0 || b0 === o0) return a0
  if (a0 === o0) return b0
  const o = splitLines(o0)
  const a = splitLines(a0)
  const b = splitLines(b0)
  const hunks = [
    ...diffHunks(o, a).map((h) => ({ ...h, side: 'mine', lines: a })),
    ...diffHunks(o, b).map((h) => ({ ...h, side: 'theirs', lines: b })),
  ].sort((x, y) => (x.aStart - y.aStart)
    || ((x.aStart === x.aEnd ? 0 : 1) - (y.aStart === y.aEnd ? 0 : 1))
    || ((x.side === 'theirs' ? 0 : 1) - (y.side === 'theirs' ? 0 : 1)))
  const out = []
  let pos = 0
  for (let i = 0; i < hunks.length;) {
    const group = [hunks[i]]
    const gS = hunks[i].aStart
    let gE = hunks[i].aEnd
    i++
    while (i < hunks.length && clashes(gS, gE, hunks[i])) {
      group.push(hunks[i])
      gE = Math.max(gE, hunks[i].aEnd)
      i++
    }
    for (let j = pos; j < gS; j++) out.push(o[j])
    const theirsPart = group.filter((h) => h.side === 'theirs')
    const minePart = group.filter((h) => h.side === 'mine')
    if (!theirsPart.length || !minePart.length) {
      out.push(...regionOf(o, gS, gE, group))
    } else {
      const t = regionOf(o, gS, gE, theirsPart)
      const m = regionOf(o, gS, gE, minePart)
      if (!sameLines(t, m) && strict) return null
      out.push(...t)
      if (!sameLines(t, m)) out.push(...m)
    }
    pos = gE
  }
  for (let j = pos; j < o.length; j++) out.push(o[j])
  return out.join('\n')
}

/**
 * What one change did to a page, for History: how many lines with words in
 * them it added and removed, and the first of each.
 */
export function lineChanges(before, after) {
  const a = splitLines(before)
  const b = splitLines(after)
  let added = 0
  let removed = 0
  let firstAdded = null
  let firstRemoved = null
  for (const h of diffHunks(a, b)) {
    for (let i = h.aStart; i < h.aEnd; i++) {
      if (!a[i].trim()) continue
      removed++
      if (firstRemoved == null) firstRemoved = a[i].trim()
    }
    for (let i = h.bStart; i < h.bEnd; i++) {
      if (!b[i].trim()) continue
      added++
      if (firstAdded == null) firstAdded = b[i].trim()
    }
  }
  return { added, removed, firstAdded, firstRemoved }
}

/**
 * Where a caret at `at` in `before` belongs once the text became `after`
 * (a merge replaced it while someone typed): unchanged before the first
 * difference, kept from the end after the last one, else at the end of
 * what changed.
 */
export function caretAfter(before, after, at) {
  const x = String(before ?? '')
  const y = String(after ?? '')
  let head = 0
  while (head < x.length && head < y.length && x[head] === y[head]) head++
  if (at <= head) return at
  let tail = 0
  while (tail < x.length - head && tail < y.length - head
    && x[x.length - 1 - tail] === y[y.length - 1 - tail]) tail++
  if (at >= x.length - tail) return y.length - (x.length - at)
  return y.length - tail
}
