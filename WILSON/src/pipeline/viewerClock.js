// =============================================================================
// The viewer's clock, for every Pipeline screen: now, and the person's time
// zone, in the shape the Pipeline's calculations take
// (supabase/functions/_shared/pipelineCompute.ts wants `{ now, timeZone }` and
// never reads a clock itself). Every screen hands the calculations this one
// clock, so "today", "this week" and "this year" are the same on all of them.
//
//   useViewerClock()      { now, timeZone, minute }, drawn again once a minute
//                         (useMinuteClock), so a screen left open moves on at
//                         midnight
//   viewerClock(zone)     the same, once, for code that is not a component
//   browserTimeZone()     the computer's IANA time zone ('UTC' when it has none)
//
// The time zone is the person's own setting (user_settings.timezone) when they
// have set one, else the computer's: the data contract's rule for the app. The
// assistant on the server reads the same setting, else the company's brief
// time zone, so the app and the assistant agree whenever the person has set
// one. The setting is read once per person per session; until it arrives, and
// on a server that does not have it yet, the computer's zone is used.
// =============================================================================

import { useEffect, useMemo, useState } from 'react'
import { useMinuteClock } from '../lib/minuteClock'
import { usePermissions } from '../permissions/usePermissions'
import { supabase } from '../cloud/auth/supabaseClient'
import { devFixtures } from '../dev/devFixtures'

export function browserTimeZone() {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC'
  } catch {
    return 'UTC'
  }
}

/** An IANA time zone this runtime knows, or null. */
export function knownTimeZone(zone) {
  if (typeof zone !== 'string' || zone.trim() === '') return null
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: zone })
    return zone
  } catch {
    return null
  }
}

export function viewerClock(zone = null) {
  return { now: new Date(), timeZone: knownTimeZone(zone) || browserTimeZone() }
}

// userId -> the person's setting (null: none, or not on this server yet).
const settings = new Map()
const reading = new Map()
// The table or the column is not on this server yet: an answer worth keeping.
const MISSING = new Set(['42P01', 'PGRST205', '42703', 'PGRST204'])

// A read that failed (the network, a token being renewed) is not kept: the
// next screen to mount asks again, and the computer's zone serves meanwhile.
function readSetting(userId, getClient) {
  if (!reading.has(userId)) {
    const read = (async () => {
      try {
        // Dev fixtures (dev builds only): no request. The fixtures' copy of the
        // person's settings row carries no time zone unless one is set there,
        // so the computer's zone serves.
        const fixtures = (import.meta.env.DEV && devFixtures()) || null
        const { data, error } = fixtures
          ? { data: fixtures.userState?.getSettings?.() ?? null, error: null }
          : await getClient().from('user_settings').select('timezone').eq('user_id', userId).maybeSingle()
        if (error && !MISSING.has(error.code)) return null
        const zone = error ? null : knownTimeZone(data?.timezone)
        settings.set(userId, zone)
        return zone
      } catch {
        return null
      }
    })()
    reading.set(userId, read)
    // Let go of it once answered, never before it is kept: an answer that comes
    // at once (the fixtures') would otherwise stay behind as "still reading".
    const letGo = () => { if (reading.get(userId) === read) reading.delete(userId) }
    read.then(letGo, letGo)
  }
  return reading.get(userId)
}

/** Forget the settings read so far (a test, or a person who has just changed theirs). */
export function forgetTimeZoneSettings() {
  settings.clear()
}

export function useViewerClock({ getClient = () => supabase } = {}) {
  const minute = useMinuteClock()
  const userId = usePermissions()?.userId ?? null
  const [setting, setSetting] = useState(() => (userId && settings.has(userId) ? settings.get(userId) : null))
  useEffect(() => {
    if (!userId) {
      setSetting(null)
      return undefined
    }
    if (settings.has(userId)) {
      setSetting(settings.get(userId))
      return undefined
    }
    let current = true
    readSetting(userId, getClient).then((zone) => { if (current) setSetting(zone) })
    return () => { current = false }
    // Only the person decides when to read; getClient is a seam for tests.
  }, [userId])
  return useMemo(() => ({ ...viewerClock(setting), minute }), [setting, minute])
}
