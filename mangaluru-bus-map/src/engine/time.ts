/**
 * Mangaluru time, worked out from the UTC timestamp alone, so the time zone of
 * the device never matters. India has had no clock changes since 1945.
 */
const KOLKATA_OFFSET_MS = 5.5 * 3600 * 1000
const DAY_MS = 86_400_000
export const DAY_S = 86_400

/** `day` counts days since 1 January 1970; `seconds` counts from midnight and can have a fraction. */
export function kolkataTime(nowMs: number): { day: number; seconds: number } {
  const local = nowMs + KOLKATA_OFFSET_MS
  const day = Math.floor(local / DAY_MS)
  return { day, seconds: (local - day * DAY_MS) / 1000 }
}

/** The timestamp of a time on a service day. `seconds` can be 86400 or more. */
export function timestampOf(day: number, seconds: number): number {
  return day * DAY_MS - KOLKATA_OFFSET_MS + seconds * 1000
}

/** The bit used in `TripRow.days`: Monday = 1 … Sunday = 64. Day 0 was a Thursday. */
export function weekdayBit(day: number): number {
  return 1 << ((day + 3) % 7)
}

/** Reads a YYYYMMDD date as a day number. */
export function dayFromDate(date: string): number {
  return Date.UTC(Number(date.slice(0, 4)), Number(date.slice(4, 6)) - 1, Number(date.slice(6, 8))) / DAY_MS
}
