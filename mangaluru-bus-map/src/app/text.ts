import { kolkataTime } from '../engine/time.ts'

const two = (n: number) => String(n).padStart(2, '0')

/** 24-hour time in Mangaluru, whatever the device's time zone. */
export function clockText(ms: number): string {
  const minutes = Math.floor(kolkataTime(ms).seconds / 60)
  return `${two(Math.floor(minutes / 60))}:${two(minutes % 60)}`
}

/** "now", "in 5 min", "in 2 h 05 min", or "tomorrow" for the next calendar day. */
export function untilText(ms: number, nowMs: number): string {
  const minutes = Math.floor((ms - nowMs) / 60_000)
  if (minutes < 1) return 'now'
  if (minutes < 60) return `in ${minutes} min`
  if (kolkataTime(ms).day > kolkataTime(nowMs).day && minutes >= 180) return 'tomorrow'
  return `in ${Math.floor(minutes / 60)} h ${two(minutes % 60)} min`
}

export function distanceText(metres: number): string {
  return metres < 950 ? `${Math.max(10, Math.round(metres / 10) * 10)} m` : `${(metres / 1000).toFixed(1)} km`
}

export function dateText(date: string): string {
  return new Date(Date.UTC(+date.slice(0, 4), +date.slice(4, 6) - 1, +date.slice(6, 8))).toLocaleDateString('en-IN', {
    timeZone: 'UTC',
    day: 'numeric',
    month: 'long',
    year: 'numeric',
  })
}

export function count(n: number, one: string, many = `${one}s`): string {
  return `${n} ${n === 1 ? one : many}`
}
