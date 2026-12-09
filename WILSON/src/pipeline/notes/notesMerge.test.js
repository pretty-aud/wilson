// =============================================================================
// notesMerge.test.js — the line diff and the merge that keeps everyone's text
// (build 5). Two writers on one notes page is the case her stage 3 names
// ("Two people type in Billboard's notes at once"); these are its shapes.
// =============================================================================

import { describe, it, expect } from 'vitest'
import { splitLines, diffHunks, merge3, lineChanges, caretAfter } from './notesMerge'

const apply = (a, b, hunks) => {
  const out = []
  let p = 0
  for (const h of hunks) {
    out.push(...a.slice(p, h.aStart), ...b.slice(h.bStart, h.bEnd))
    p = h.aEnd
  }
  return [...out, ...a.slice(p)]
}

describe('diffHunks', () => {
  it('finds nothing between equal texts', () => {
    expect(diffHunks(['a', 'b'], ['a', 'b'])).toEqual([])
  })
  it('an insertion, a deletion and a change, each as one hunk in order', () => {
    const a = ['Acme', 'kickoff Monday', 'budget 80k', 'shoot in May']
    const b = ['Acme', 'NEW', 'kickoff Monday', 'shoot in June']
    const hunks = diffHunks(a, b)
    expect(hunks).toEqual([
      { aStart: 1, aEnd: 1, bStart: 1, bEnd: 2 },
      { aStart: 2, aEnd: 4, bStart: 3, bEnd: 4 },
    ])
    expect(apply(a, b, hunks)).toEqual(b)
  })
  it('rebuilds b from a for many shapes (the hunks are a true edit script)', () => {
    const cases = [
      [[''], ['x']], [['x'], ['']], [['a', 'b', 'c'], ['c', 'b', 'a']],
      [['a', 'b', 'c', 'd', 'e'], ['a', 'x', 'c', 'y', 'e', 'z']],
      [[], ['a']], [['a'], []], [['a', 'a', 'a'], ['a', 'b', 'a', 'b', 'a']],
    ]
    for (const [a, b] of cases) expect(apply(a, b, diffHunks(a, b)), JSON.stringify([a, b])).toEqual(b)
  })
  it('two unrelated long texts are one change (past the bound, no search), and still rebuild', () => {
    const a = Array.from({ length: 3000 }, (_, i) => `Zenith line ${i}`)
    const b = Array.from({ length: 3000 }, (_, i) => `Billboard line ${i}`)
    const hunks = diffHunks(a, b)
    expect(hunks).toEqual([{ aStart: 0, aEnd: 3000, bStart: 0, bEnd: 3000 }])
    expect(apply(a, b, hunks)).toEqual(b)
  })
  it('a page written with \\r\\n reads as the same lines as one written with \\n', () => {
    expect(splitLines('a\r\nb\rc\nd')).toEqual(['a', 'b', 'c', 'd'])
    expect(merge3('x\r\ny', 'x\ny\nmine', 'x\r\ny2')).toBe('x\ny2\nmine')
  })
  it('strict: where both changed the same lines it gives up (null); elsewhere it merges', () => {
    expect(merge3('Bid: 200', 'Bid: 100', 'Bid: 300', { strict: true })).toBeNull()
    expect(merge3('a\nBid: 200', 'a\nBid: 100', 'a2\nBid: 200', { strict: true })).toBe('a2\nBid: 100')
    expect(merge3('Bid: 200', 'Bid: 100', 'Bid: 300')).toBe('Bid: 300\nBid: 100')
  })
})

describe('merge3: two writers, neither text lost', () => {
  it('both added a paragraph at the end: theirs, then mine', () => {
    const base = 'Billboard: kickoff call went well.'
    const mine = `${base}\n\nSam: they want the cut by Friday.`
    const theirs = `${base}\n\nLee: invoice 2 goes out on the 15th.`
    expect(merge3(base, mine, theirs)).toBe(`${base}\n\nLee: invoice 2 goes out on the 15th.\n\nSam: they want the cut by Friday.`)
  })
  it('changes in different places both land where they were made', () => {
    const base = 'Acme\nstatus: bidding\nnext: send deck'
    const mine = 'Acme (London)\nstatus: bidding\nnext: send deck'
    const theirs = 'Acme\nstatus: bidding\nnext: send deck and schedule'
    expect(merge3(base, mine, theirs)).toBe('Acme (London)\nstatus: bidding\nnext: send deck and schedule')
  })
  it('both changed the same line: both versions are kept, theirs first', () => {
    const out = merge3('budget: 80k', 'budget: 85k (Sam)', 'budget: 90k (Lee)')
    expect(out).toBe('budget: 90k (Lee)\nbudget: 85k (Sam)')
  })
  it('the same change made twice is written once', () => {
    expect(merge3('a', 'a\nb', 'a\nb')).toBe('a\nb')
    expect(merge3('a\nx', 'a\ny\nx', 'a\ny\nx\nz')).toBe('a\ny\nx\nz')
  })
  it('one side unchanged: the other side wins whole', () => {
    expect(merge3('a', 'a', 'b')).toBe('b')
    expect(merge3('a', 'b', 'a')).toBe('b')
  })
  it('an insertion beside the other side\'s edit keeps both, in order', () => {
    expect(merge3('x\ny', 'x\nNEW\ny', 'x\ny2')).toBe('x\nNEW\ny2')
    expect(merge3('x\ny', 'NEW\nx\ny', 'x2\ny')).toBe('NEW\nx2\ny')
  })
  it('a page that was empty for both', () => {
    expect(merge3('', 'mine', 'theirs')).toBe('theirs\nmine')
  })
  it('every line either side typed is in the merge (a spread of shapes)', () => {
    const base = 'one\ntwo\nthree\nfour\nfive'
    const shapes = [
      ['one\nTWO\nthree\nfour\nfive', 'one\ntwo\nthree\nFOUR\nfive'],
      ['zero\none\ntwo\nthree\nfour\nfive', 'one\ntwo\nthree\nfour\nfive\nsix'],
      ['one\nthree\nfour\nfive\nmine', 'one\ntwo\nthree\nfive\ntheirs'],
      ['', 'one\ntwo\nthree\nfour\nfive\nmore'],
      ['A\nB\nC', 'D\nE\nF'],
    ]
    for (const [mine, theirs] of shapes) {
      const out = splitLines(merge3(base, mine, theirs))
      const typed = [...splitLines(mine), ...splitLines(theirs)].filter((l) => l && !splitLines(base).includes(l))
      for (const line of typed) expect(out, `${JSON.stringify([mine, theirs])} lost "${line}"`).toContain(line)
    }
  })
  it('CONTROL: a merge that took only one side would lose a line, and the check above would see it', () => {
    const takeTheirs = (base, mine, theirs) => theirs
    const out = splitLines(takeTheirs('a', 'a\nmine', 'a\ntheirs'))
    expect(out).not.toContain('mine')
  })
})

describe('lineChanges: what a change did, for History', () => {
  it('counts lines with words, and names the first added and removed', () => {
    expect(lineChanges('', 'Kickoff Monday\n\nBudget agreed')).toEqual({ added: 2, removed: 0, firstAdded: 'Kickoff Monday', firstRemoved: null })
    expect(lineChanges('a\nold line\nb', 'a\nnew line\nb')).toEqual({ added: 1, removed: 1, firstAdded: 'new line', firstRemoved: 'old line' })
    expect(lineChanges('same', 'same')).toEqual({ added: 0, removed: 0, firstAdded: null, firstRemoved: null })
  })
})

describe('caretAfter: the caret stays with what it was beside', () => {
  it('before the change: unchanged; after it: kept from the end; inside: at the change\'s end', () => {
    expect(caretAfter('abc', 'abcXYZ', 2)).toBe(2)
    expect(caretAfter('abc', 'XYZabc', 2)).toBe(5)
    expect(caretAfter('aXc', 'aYYc', 2)).toBe(3)
  })
})
