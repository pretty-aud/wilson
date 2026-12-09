// =============================================================================
// quietDaysParity.test.js: the quiet-days setting has two readers, and they
// must agree on its range. The Admin terminal's control and its save refuse
// anything but a whole number from 1 to 90 (src/cloud/assistantSettingsApi.js,
// validQuietDays); the Pipeline's calculations hold a stored value to the
// same 1 to 90 (supabase/functions/_shared/pipelineCompute.ts, QUIET_DAYS and
// clampQuietDays), because history is kept 90 days and the count past it
// would not be exact.
// =============================================================================

import { describe, it, expect, vi } from 'vitest'

vi.mock('../../cloud/auth/supabaseClient', () => ({ supabase: {}, hydrateSupabase: async () => {} }))

const { QUIET_DAYS_MIN, QUIET_DAYS_MAX, validQuietDays, DEFAULT_SETTINGS } = await import('../../cloud/assistantSettingsApi')
const { QUIET_DAYS, clampQuietDays } = await import('../../../supabase/functions/_shared/pipelineCompute.ts')

describe('the quiet-days range is the same for the settings screen and the calculations', () => {
  it('has the same smallest, largest and default value', () => {
    expect([QUIET_DAYS.min, QUIET_DAYS.max]).toEqual([QUIET_DAYS_MIN, QUIET_DAYS_MAX])
    expect(QUIET_DAYS.default).toBe(DEFAULT_SETTINGS.quiet_days)
  })

  it('takes exactly the values the settings screen lets through, unchanged, and holds every other value inside the range', () => {
    for (let n = -5; n <= 400; n += 1) {
      expect([n, validQuietDays(n)]).toEqual([n, clampQuietDays(n) === n])
    }
    for (const n of [0.5, 14.5, 89.9, Number.NaN, Infinity]) {
      expect(validQuietDays(n)).toBe(false)
      const used = clampQuietDays(n)
      expect(validQuietDays(used), String(n)).toBe(true)
    }
  })
})
