// =============================================================================
// pipeline.css: the Pipeline's own sheet keeps the house rules the Dashboard's
// sheet keeps (dashboardCss.test.js): the cascade layers named first, no
// colour of its own, every token it reads defined, every class it styles
// drawn by the Pipeline's screens and every class they draw styled.
// =============================================================================

import { describe, it, expect } from 'vitest'
import { readFileSync, readdirSync, statSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { dirname, join } from 'node:path'

const here = dirname(fileURLToPath(import.meta.url))
const read = (p) => readFileSync(p, 'utf8')
const code = (css) => css.replace(/\/\*[\s\S]*?\*\//g, '')
const sheet = code(read(join(here, 'pipeline.css')))
const indexCss = code(read(join(here, '../index.css')))

const walk = (dir) => readdirSync(dir).flatMap((n) => {
  const p = join(dir, n)
  return statSync(p).isDirectory() ? walk(p) : [p]
})
const jsx = walk(here).filter(p => /\.jsx?$/.test(p) && !/\.test\./.test(p)).map(read).join('\n')

const declared = new Set((sheet.match(/\.pipe-[a-z-]+/g) || []).map(s => s.slice(1)))
const used = new Set()
for (const m of jsx.match(/className=(?:"[^"]*"|\{[^}]*\})/g) || []) {
  for (const c of m.match(/pipe-[a-z-]+/g) || []) used.add(c)
}

describe('pipeline.css', () => {
  it('names the four layers, in Tailwind\'s order, before its first layer block', () => {
    const statement = sheet.search(/@layer\s+theme\s*,\s*base\s*,\s*components\s*,\s*utilities\s*;/)
    const firstBlock = sheet.search(/@layer\s+components\s*\{/)
    expect(statement).toBe(sheet.search(/\S/))
    expect(statement).toBeLessThan(firstBlock)
  })

  it('writes no colour of its own', () => {
    expect(sheet.match(/#[0-9a-fA-F]{3,8}\b/g) || []).toEqual([])
    expect(sheet.match(/\brgba?\(/g) || []).toEqual([])
  })

  it('reads only tokens index.css defines', () => {
    const reads = new Set((sheet.match(/var\(--[a-z0-9-]+/g) || []).map(v => v.slice(4)))
    const defined = new Set((indexCss.match(/^\s*--[a-z0-9-]+(?=\s*:)/gm) || []).map(v => v.trim()))
    expect([...reads].filter(v => !defined.has(v))).toEqual([])
  })

  it('every class the screens draw is styled, and every styled class is drawn', () => {
    expect([...used].filter(c => !declared.has(c))).toEqual([])
    expect([...declared].filter(c => !used.has(c))).toEqual([])
  })

  it('stays out of the Projects list\'s own pl- names', () => {
    expect(sheet).not.toMatch(/\.pl-/)
  })
})
