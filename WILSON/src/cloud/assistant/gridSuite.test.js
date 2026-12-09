// =============================================================================
// gridSuite.test.js: the role grid's database suite is exactly what the
// generator writes from the field description (no hand edits, no staleness),
// and the in-memory WILSON answers the same people as the database's own
// rules do, so the executor's tests and the database suite test one truth.
//
// To write the suite after changing the field description or the people:
//   ASSISTANT_GRID_WRITE=1 npx vitest run src/cloud/assistant/gridSuite.test.js
// =============================================================================

import { describe, it, expect } from 'vitest'
import { readFileSync, writeFileSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { gridSuiteSql, PEOPLE, dbTruth, GRID_KINDS } from './gridSuite.js'
import { makeWorld, verdictOf, whoOf, P, IDS } from './fakeWorld.js'

const SUITE = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..', 'supabase', 'tests', 'rls', '165_assistant_grid.sql')

describe('the generated role-grid suite', () => {
  it('is exactly what the generator writes', () => {
    const want = gridSuiteSql()
    if (process.env.ASSISTANT_GRID_WRITE === '1') writeFileSync(SUITE, want)
    expect(readFileSync(SUITE, 'utf8'), 'stale: run ASSISTANT_GRID_WRITE=1 npx vitest run src/cloud/assistant/gridSuite.test.js').toBe(want)
  })
  it('its plan counts every assertion it makes', () => {
    const sql = gridSuiteSql()
    const planned = Number(/SELECT plan\((\d+)\)/.exec(sql)[1])
    const made = (sql.match(/^SELECT (has_column|is)\(/gm) ?? []).length
    expect(made).toBe(planned)
  })
})

describe('the in-memory WILSON and the database agree on the same people', () => {
  // The fake world's people, as the role grid's people.
  const SAME = { admin: P.kim, cmgr: P.lee, cmgr_seat: P.dana, pm_basic: P.pat, reviewer: P.rae, basic: P.sam, other: P.oli }
  for (const rules of ['today', 'after6']) {
    for (const person of PEOPLE) {
      it(`${person.key}, ${rules}`, () => {
        const world = makeWorld({ rules })
        const v = verdictOf(world, whoOf(SAME[person.key]), IDS.billboard)
        for (const kind of GRID_KINDS) {
          const t = dbTruth(person, kind, rules === 'after6')
          expect(!!v.can_open, `${kind}: open`).toBe(t.open)
          if (!t.open) continue
          expect(v.can_access_money, `${kind}: money`).toBe(t.money)
          expect(v.can_write, `${kind}: write`).toBe(t.write)
          if (['assets', 'scenes', 'shots', 'levels', 'experiences'].includes(kind)) expect(v.can_write_items, `${kind}: write items`).toBe(t.writeItem)
        }
      })
    }
  }
})

import { readFileSync as readSource } from 'node:fs'
import { PIN_0150 } from './gridSuite.js'

describe("the suite reads build 6's rule from the body 0150 pins", () => {
  it('the pin is the one 0150 itself checks', () => {
    expect(readSource('supabase/migrations/0150_assigned_to.sql', 'utf8')).toContain(`IS DISTINCT FROM '${PIN_0150}'`)
  })
})
