export type TimezoneOption = {
  id: string
  label: string
}

/** Curated IANA timezones with Asia/Kolkata first as Namma Radar's default. */
export const COMMON_TIMEZONES: readonly TimezoneOption[] = [
  { id: 'Asia/Kolkata', label: 'Asia/Kolkata (IST, UTC+05:30)' },
  { id: 'UTC', label: 'UTC (UTC+00:00)' },
  { id: 'Asia/Singapore', label: 'Asia/Singapore (SGT, UTC+08:00)' },
  { id: 'Asia/Tokyo', label: 'Asia/Tokyo (JST, UTC+09:00)' },
  { id: 'Asia/Dubai', label: 'Asia/Dubai (GST, UTC+04:00)' },
  { id: 'Europe/London', label: 'Europe/London (GMT/BST)' },
  { id: 'Europe/Paris', label: 'Europe/Paris (CET/CEST)' },
  { id: 'America/New_York', label: 'America/New_York (ET)' },
  { id: 'America/Chicago', label: 'America/Chicago (CT)' },
  { id: 'America/Los_Angeles', label: 'America/Los_Angeles (PT)' },
  { id: 'Australia/Sydney', label: 'Australia/Sydney (AET)' },
] as const

export function isValidIanaTimezone(timeZone: string): boolean {
  if (!timeZone || typeof timeZone !== 'string') return false
  try {
    Intl.DateTimeFormat(undefined, { timeZone })
    return true
  } catch {
    return false
  }
}

export type SplitDateTime = {
  date: string
  time: string
}

const DATE_ONLY_RE = /^(\d{4}-\d{2}-\d{2})$/
const FULL_ISO_RE = /^(\d{4}-\d{2}-\d{2})T(\d{2}:\d{2})(?::(\d{2}))?/

/**
 * Splits an ISO-8601 date or timestamp into `YYYY-MM-DD` and `HH:mm:ss` strings for form inputs.
 */
export function splitIsoDateTime(
  value: string | null,
  fallbackTime: '00:00:00' | '23:59:59',
): SplitDateTime {
  if (!value) return { date: '', time: fallbackTime }
  const dateOnly = DATE_ONLY_RE.exec(value)
  if (dateOnly) return { date: dateOnly[1]!, time: fallbackTime }
  const full = FULL_ISO_RE.exec(value)
  if (full) {
    return {
      date: full[1]!,
      time: `${full[2]!}:${full[3] ?? fallbackTime.slice(6, 8)}`,
    }
  }
  return { date: value, time: fallbackTime }
}

/**
 * Computes the UTC offset string (`+05:30`, `-04:00`, `Z`) for a local date/time in a timezone.
 */
export function getTimezoneOffsetString(
  date: string,
  time: string,
  timeZone: string,
): string {
  if (!isValidIanaTimezone(timeZone)) return 'Z'
  const safeTime = /^\d{2}:\d{2}(:\d{2})?$/.test(time)
    ? time.length === 5
      ? `${time}:00`
      : time
    : '00:00:00'
  const asUtcMs = Date.parse(`${date}T${safeTime}Z`)
  if (!Number.isFinite(asUtcMs)) return 'Z'

  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone,
    hour12: false,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  }).formatToParts(new Date(asUtcMs))
  const map: Record<string, number> = {}
  for (const p of parts) {
    if (p.type !== 'literal') map[p.type] = Number(p.value)
  }
  const hour = map.hour === 24 ? 0 : (map.hour ?? 0)
  const localAsUtcMs = Date.UTC(
    map.year ?? 1970,
    (map.month ?? 1) - 1,
    map.day ?? 1,
    hour,
    map.minute ?? 0,
    map.second ?? 0,
  )
  const diffMin = Math.round((localAsUtcMs - asUtcMs) / 60_000)
  if (diffMin === 0) return 'Z'
  const sign = diffMin >= 0 ? '+' : '-'
  const abs = Math.abs(diffMin)
  const hh = String(Math.floor(abs / 60)).padStart(2, '0')
  const mm = String(abs % 60).padStart(2, '0')
  return `${sign}${hh}:${mm}`
}

/**
 * Combines a `YYYY-MM-DD` date, `HH:mm[:ss]` time, and IANA timezone into an ISO-8601 timestamp.
 * Returns `null` when `date` is empty.
 */
export function joinIsoDateTime(
  date: string,
  time: string,
  timeZone: string,
  fallbackTime: '00:00:00' | '23:59:59',
): string | null {
  const cleanDate = date.trim()
  if (!cleanDate) return null
  if (!/^\d{4}-\d{2}-\d{2}$/.test(cleanDate)) return cleanDate
  const rawTime = time.trim() || fallbackTime
  const normalizedTime = /^\d{2}:\d{2}$/.test(rawTime) ? `${rawTime}:00` : rawTime
  if (!/^\d{2}:\d{2}:\d{2}$/.test(normalizedTime)) return `${cleanDate}T${normalizedTime}`
  const offset = getTimezoneOffsetString(cleanDate, normalizedTime, timeZone)
  return `${cleanDate}T${normalizedTime}${offset}`
}

/**
 * Formats an epoch ms timestamp in the requested IANA timezone for human-readable UI display.
 */
export function formatInTimezone(timestampMs: number, timeZone: string): string {
  const safeZone = isValidIanaTimezone(timeZone) ? timeZone : 'UTC'
  try {
    return new Intl.DateTimeFormat('en-IN', {
      timeZone: safeZone,
      year: 'numeric',
      month: 'short',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      hour12: false,
      timeZoneName: 'short',
    }).format(new Date(timestampMs))
  } catch {
    return new Date(timestampMs).toISOString()
  }
}

/**
 * Converts a local `YYYY-MM-DD` + `HH:mm` input string interpreted in `timeZone` into UTC epoch ms.
 */
export function localDateTimeToUtcMs(
  date: string,
  time: string,
  timeZone: string,
): number | undefined {
  const iso = joinIsoDateTime(date, time, timeZone, '00:00:00')
  if (!iso) return undefined
  const ms = Date.parse(iso)
  return Number.isFinite(ms) ? ms : undefined
}

/**
 * Converts a UTC epoch ms timestamp into `{ date, time }` strings for inputs in `timeZone`.
 */
export function utcMsToLocalDateTime(timestampMs: number, timeZone: string): SplitDateTime {
  const safeZone = isValidIanaTimezone(timeZone) ? timeZone : 'UTC'
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: safeZone,
    hour12: false,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  }).formatToParts(new Date(timestampMs))
  const map: Record<string, string> = {}
  for (const p of parts) {
    if (p.type !== 'literal') map[p.type] = p.value
  }
  const hour = map.hour === '24' ? '00' : (map.hour ?? '00').padStart(2, '0')
  return {
    date: `${map.year ?? '1970'}-${(map.month ?? '01').padStart(2, '0')}-${(map.day ?? '01').padStart(2, '0')}`,
    time: `${hour}:${(map.minute ?? '00').padStart(2, '0')}`,
  }
}
