import type { RideLightingMode } from './tracking.ts'

/** India has no daylight saving time, so its offset never changes. */
const IST_OFFSET_MS = 330 * 60_000
const DAY_MS = 86_400_000

export function istDayStart(timestamp: number): number {
  return Math.floor((timestamp + IST_OFFSET_MS) / DAY_MS) * DAY_MS - IST_OFFSET_MS
}

const hourFormatters = new Map<string, Intl.DateTimeFormat>()
const timeFormatters = new Map<string, Intl.DateTimeFormat>()
const dateFormatters = new Map<string, Intl.DateTimeFormat>()

function getHourFormatter(timeZone: string): Intl.DateTimeFormat {
  let formatter = hourFormatters.get(timeZone)
  if (!formatter) {
    formatter = new Intl.DateTimeFormat('en-GB', {
      timeZone,
      hour: '2-digit',
      minute: '2-digit',
      hour12: false,
    })
    hourFormatters.set(timeZone, formatter)
  }
  return formatter
}

function getTimeFormatter(timeZone: string): Intl.DateTimeFormat {
  let formatter = timeFormatters.get(timeZone)
  if (!formatter) {
    formatter = new Intl.DateTimeFormat('en-IN', {
      timeZone,
      hour: '2-digit',
      minute: '2-digit',
      hour12: false,
    })
    timeFormatters.set(timeZone, formatter)
  }
  return formatter
}

function getDateFormatter(timeZone: string): Intl.DateTimeFormat {
  let formatter = dateFormatters.get(timeZone)
  if (!formatter) {
    formatter = new Intl.DateTimeFormat('en-IN', {
      timeZone,
      weekday: 'short',
      day: 'numeric',
      month: 'short',
    })
    dateFormatters.set(timeZone, formatter)
  }
  return formatter
}

export function getCityHourFloat(timestamp: number, timeZone = 'Asia/Kolkata'): number {
  const parts = getHourFormatter(timeZone).formatToParts(timestamp)
  const hourRaw = Number(parts.find((part) => part.type === 'hour')?.value ?? '0')
  const minute = Number(parts.find((part) => part.type === 'minute')?.value ?? '0')
  const hour = Number.isFinite(hourRaw) ? hourRaw % 24 : 0
  return hour + (Number.isFinite(minute) ? minute : 0) / 60
}

export function getIstHourFloat(timestamp: number): number {
  return getCityHourFloat(timestamp, 'Asia/Kolkata')
}

/**
 * Maps a city's local time to Day, Evening (sunset), or Night.
 * - Day: 06:00–16:59 local time
 * - Evening: 17:00–18:59 local time
 * - Night: 19:00–05:59 local time
 */
export function getCityLightingMode(
  timestamp: number,
  timeZone = 'Asia/Kolkata',
): RideLightingMode {
  const hour = getCityHourFloat(timestamp, timeZone)
  if (hour >= 6 && hour < 17) return 'day'
  if (hour >= 17 && hour < 19) return 'sunset'
  return 'night'
}

/**
 * Maps Bengaluru local time (IST / Asia/Kolkata) to Day, Evening (sunset), or Night.
 * Retained as a backward-compatible wrapper around `getCityLightingMode`.
 */
export function getBengaluruLightingMode(timestamp: number): RideLightingMode {
  return getCityLightingMode(timestamp, 'Asia/Kolkata')
}

export function getLightingModeLabel(mode: RideLightingMode): string {
  if (mode === 'day') return 'Day'
  if (mode === 'sunset') return 'Evening'
  return 'Night'
}

export function formatCityTime(timestamp: number, timeZone = 'Asia/Kolkata'): string {
  return getTimeFormatter(timeZone).format(timestamp)
}

export function formatCityDate(timestamp: number, timeZone = 'Asia/Kolkata'): string {
  return getDateFormatter(timeZone).format(timestamp)
}

export function formatIstTime(timestamp: number): string {
  return formatCityTime(timestamp, 'Asia/Kolkata')
}

export function formatIstDate(timestamp: number): string {
  return formatCityDate(timestamp, 'Asia/Kolkata')
}

export function ago(seconds: number): string {
  if (seconds < 8) return 'just now'
  if (seconds < 60) return `${Math.floor(seconds)} sec ago`
  const minutes = Math.floor(seconds / 60)
  return `${minutes} min ago`
}
