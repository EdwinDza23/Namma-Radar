/**
 * IST (Asia/Kolkata, UTC+05:30) calculations independent of device timezone.
 * India has had no DST transitions since 1945.
 */
const KOLKATA_OFFSET_MS = 5.5 * 3600 * 1000
const DAY_MS = 86_400_000
export const DAY_S = 86_400

/** `day` counts days since 1970-01-01; `seconds` counts from IST midnight. */
export function kolkataTime(nowMs: number): { day: number; seconds: number } {
  const local = nowMs + KOLKATA_OFFSET_MS
  const day = Math.floor(local / DAY_MS)
  return { day, seconds: (local - day * DAY_MS) / 1000 }
}

/** Epoch ms for a service day and seconds-of-day (may be >= 86400). */
export function timestampOf(day: number, seconds: number): number {
  return day * DAY_MS - KOLKATA_OFFSET_MS + seconds * 1000
}

/** Bit matching `TripRow.days`: Monday = 1 … Sunday = 64. Day 0 was Thursday. */
export function weekdayBit(day: number): number {
  return 1 << ((day + 3) % 7)
}

/** Parses YYYYMMDD as an integer day number. */
export function dayFromDate(date: string): number {
  return (
    Date.UTC(Number(date.slice(0, 4)), Number(date.slice(4, 6)) - 1, Number(date.slice(6, 8))) /
    DAY_MS
  )
}
