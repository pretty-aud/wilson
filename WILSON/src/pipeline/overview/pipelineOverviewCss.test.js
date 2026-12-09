// =============================================================================
// pipelineOverviewCss.test.js: the Overview's stylesheet, held to the rules
// dashboard.css is held to (dashboardCss.test.js is the model).
//
// It is imported from a component, so the bundler can emit it before
// src/index.css: naming the four cascade layers first keeps every kit rule in
// front of Tailwind's preflight. It writes no colour of its own, reads only
// tokens that exist, and has no rule without a class that uses it, nor a
// class without its rule.
// =============================================================================

import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

const read = (rel) => readFileSync(fileURLToPath(new URL(rel, import.meta.url)), 'utf8')
const code = (css) => css.replace(/\/\*[\s\S]*?\*\//g, '')

const css = code(read('./pipelineOverview.css'))
const indexCss = code(read('../../index.css'))
const jsx = {
  'PipelineOverview.jsx': read('./PipelineOverview.jsx'),
  'PipelinePie.jsx': read('./PipelinePie.jsx'),
}

const usedClasses = () => {
  const used = new Set()
  for (const src of Object.values(jsx)) {
    for (const m of src.match(/className=(?:"[^"]*"|\{[^}]*\})/g) || []) {
      for (const c of m.match(/plo-[a-z-]+/g) || []) used.add(c)
    }
  }
  return used
}
const declaredClasses = () => new Set((css.match(/\.plo-[a-z-]+/g) || []).map((s) => s.slice(1)))

describe('pipelineOverview.css names the cascade layers before it uses one', () => {
  it('opens with the four layers, in the order Tailwind emits them', () => {
    const statement = css.search(/@layer\s+theme\s*,\s*base\s*,\s*components\s*,\s*utilities\s*;/)
    const firstBlock = css.search(/@layer\s+components\s*\{/)
    expect(statement).toBeGreaterThanOrEqual(0)
    expect(firstBlock).toBeGreaterThan(statement)
  })
})

describe('the sheet writes no colour of its own', () => {
  it('has no hex, rgb() or hsl() literal', () => {
    expect(css.match(/#[0-9a-fA-F]{3,8}\b/g) || []).toEqual([])
    expect(css.match(/\b(rgba?|hsla?)\(/g) || []).toEqual([])
  })

  it('gives every colour from a token: no colour by name, and no colour function but a mix of tokens', () => {
    const COLOURED = /^(color|background(-color)?|fill|stroke|border(-[a-z]+)*|outline(-color)?|box-shadow|text-decoration-color)$/
    const ALLOWED_WORDS = /\b(transparent|none|inherit|currentColor|solid|dashed|inset|in|srgb|color-mix)\b/g
    const offenders = []
    for (const [, prop, value] of css.matchAll(/([a-z-]+)\s*:\s*([^;{}]+);/g)) {
      if (!COLOURED.test(prop)) continue
      const rest = value.replace(/var\(--[a-z0-9-]+\)/g, '').replace(ALLOWED_WORDS, '').replace(/[\d.]+(px|em|%)?/g, '').replace(/[\s(),+-]/g, '')
      if (rest !== '') offenders.push(`${prop}: ${value.trim()}`)
    }
    expect(offenders).toEqual([])
  })

  it('reads only tokens index.css defines, or its own shade', () => {
    const used = new Set((css.match(/var\(--[a-z0-9-]+/g) || []).map((v) => v.slice(4)))
    const defined = new Set((indexCss.match(/^\s*--[a-z0-9-]+(?=\s*:)/gm) || []).map((v) => v.trim()))
    for (const own of (css.match(/^\s*--plo-[a-z-]+(?=\s*:)/gm) || [])) defined.add(own.trim())
    expect([...used].filter((v) => !defined.has(v))).toEqual([])
  })

  it('sets no colour inline: the only inline property is the slice shade', () => {
    for (const [name, src] of Object.entries(jsx)) {
      const inline = (src.match(/style=\{\{[^}]*\}\}/g) || []).concat(src.match(/style=\{[a-z]+\([^)]*\)\}/g) || [])
      for (const s of inline) expect(s, name).not.toMatch(/color|background|fill|border/i)
    }
    expect(jsx['PipelinePie.jsx']).toMatch(/'--plo-shade': `\$\{shadeOf\(index, slices\.length\)\}%`/)
  })
})

describe('no dead rule and no class without a rule', () => {
  it('every plo- class the two components use has a rule', () => {
    const declared = declaredClasses()
    expect([...usedClasses()].filter((c) => !declared.has(c))).toEqual([])
  })

  it('every rule has a class that uses it', () => {
    const used = usedClasses()
    expect([...declaredClasses()].filter((c) => !used.has(c))).toEqual([])
  })

  it('a rule that reaches into a kit element carries more than one class', () => {
    const weak = []
    for (const block of css.split('}')) {
      for (const one of block.split('{')[0].split(',')) {
        const sel = one.trim()
        if (sel.includes('.ui-') && (sel.match(/\.[a-zA-Z][\w-]*/g) || []).length < 2) weak.push(sel)
      }
    }
    expect(weak).toEqual([])
  })
})

describe('motion stops for people who turned it off', () => {
  it('the slices fade on hover, and not under reduced motion', () => {
    expect(css).toMatch(/\.plo-slice\s*\{[^}]*transition:\s*opacity var\(--duration-state\)/)
    expect(css).toMatch(/@media \(prefers-reduced-motion: reduce\)\s*\{\s*\.plo-slice\s*\{\s*transition:\s*none;/)
  })
})
