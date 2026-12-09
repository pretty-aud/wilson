// =============================================================================
// A client's time zone: stored as its IANA name ('America/New_York'), shown as
// "GMT -5 - New York" (its offset today, then its city). Pure.
// =============================================================================

const FALLBACK_ZONES = Object.freeze([
  'Pacific/Honolulu', 'America/Anchorage', 'America/Los_Angeles', 'America/Denver', 'America/Chicago',
  'America/New_York', 'America/Sao_Paulo', 'Atlantic/Azores', 'Europe/London', 'Europe/Paris', 'Europe/Berlin',
  'Africa/Cairo', 'Europe/Moscow', 'Asia/Dubai', 'Asia/Karachi', 'Asia/Kolkata', 'Asia/Dhaka', 'Asia/Bangkok',
  'Asia/Singapore', 'Asia/Shanghai', 'Asia/Tokyo', 'Australia/Sydney', 'Pacific/Auckland',
])

/** The zone's offset from GMT at `at`, in minutes, or null for a name the browser does not know. */
export function offsetMinutes(zone, at = new Date()) {
  try {
    const part = new Intl.DateTimeFormat('en-US', { timeZone: zone, timeZoneName: 'shortOffset' })
      .formatToParts(at).find(p => p.type === 'timeZoneName')?.value || ''
    if (part === 'GMT' || part === 'UTC') return 0
    const m = /^(?:GMT|UTC)([+-])(\d{1,2})(?::(\d{2}))?$/.exec(part)
    if (!m) return null
    const minutes = Number(m[2]) * 60 + Number(m[3] || 0)
    return m[1] === '-' ? -minutes : minutes
  } catch {
    return null
  }
}

function offsetWords(minutes) {
  const sign = minutes < 0 ? '-' : '+'
  const abs = Math.abs(minutes)
  const h = Math.floor(abs / 60)
  const m = abs % 60
  return `GMT ${sign}${h}${m ? `:${String(m).padStart(2, '0')}` : ''}`
}

const cityOf = (zone) => String(zone).split('/').pop().replace(/_/g, ' ')

/** "GMT -5 - New York"; a name the browser does not know is shown as stored. */
export function timezoneLabel(zone, at = new Date()) {
  if (typeof zone !== 'string' || !zone) return ''
  const minutes = offsetMinutes(zone, at)
  return minutes == null ? zone : `${offsetWords(minutes)} - ${cityOf(zone)}`
}

/** Every zone the browser knows, west to east, then by city: `[{ value, label }]`. */
export function timezoneOptions(at = new Date()) {
  let zones = FALLBACK_ZONES
  try {
    if (typeof Intl.supportedValuesOf === 'function') {
      const all = Intl.supportedValuesOf('timeZone').filter(z => z.includes('/') && !z.startsWith('Etc/'))
      if (all.length) zones = all
    }
  } catch { /* the short list */ }
  return zones
    .map(z => ({ value: z, minutes: offsetMinutes(z, at), city: cityOf(z) }))
    .filter(z => z.minutes != null)
    .sort((a, b) => a.minutes - b.minutes || a.city.localeCompare(b.city))
    .map(z => ({ value: z.value, label: `${offsetWords(z.minutes)} - ${z.city}` }))
}
