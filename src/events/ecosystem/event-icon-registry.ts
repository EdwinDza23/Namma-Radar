import type { EventId } from '../engine/event.types.ts'

/**
 * Built-in icon identifiers available across Events Studio controls, greetings,
 * and Admin Dashboard without hardcoding event IDs.
 */
export const EVENT_ICON_IDS = [
  'sparkles',
  'tree-pine',
  'snowflake',
  'flame',
  'sun',
  'cloud-rain',
  'music',
  'flag',
  'heart',
  'train-front',
  'bus',
  'bike',
  'trophy',
  'megaphone',
  'star',
  'zap',
  'map-pin',
  'compass',
  'gift',
  'party-popper',
  'award',
  'leaf',
  'calendar',
] as const

export type EventIconId = (typeof EVENT_ICON_IDS)[number]

export type EventIconOption = {
  id: EventIconId
  label: string
  group: 'festival' | 'seasonal' | 'celebration' | 'mobility'
}

export const EVENT_ICON_OPTIONS: readonly EventIconOption[] = [
  { id: 'sparkles', label: 'Sparkles', group: 'celebration' },
  { id: 'party-popper', label: 'Party Popper', group: 'celebration' },
  { id: 'flag', label: 'Flag', group: 'celebration' },
  { id: 'trophy', label: 'Trophy', group: 'celebration' },
  { id: 'award', label: 'Award', group: 'celebration' },
  { id: 'megaphone', label: 'Megaphone', group: 'celebration' },
  { id: 'flame', label: 'Flame / Diya', group: 'festival' },
  { id: 'star', label: 'Star', group: 'festival' },
  { id: 'gift', label: 'Gift', group: 'festival' },
  { id: 'music', label: 'Music', group: 'festival' },
  { id: 'heart', label: 'Heart', group: 'festival' },
  { id: 'tree-pine', label: 'Pine Tree', group: 'seasonal' },
  { id: 'snowflake', label: 'Snowflake', group: 'seasonal' },
  { id: 'sun', label: 'Sun', group: 'seasonal' },
  { id: 'cloud-rain', label: 'Monsoon / Rain', group: 'seasonal' },
  { id: 'leaf', label: 'Leaf / Spring', group: 'seasonal' },
  { id: 'calendar', label: 'Calendar', group: 'seasonal' },
  { id: 'train-front', label: 'Metro / Train', group: 'mobility' },
  { id: 'bus', label: 'Bus', group: 'mobility' },
  { id: 'bike', label: 'Cycling / Car-Free', group: 'mobility' },
  { id: 'zap', label: 'Electric / Express', group: 'mobility' },
  { id: 'map-pin', label: 'Map Pin', group: 'mobility' },
  { id: 'compass', label: 'Explore / Route', group: 'mobility' },
] as const

const ICON_SET = new Set<string>(EVENT_ICON_IDS)

/** Checks whether a string matches a built-in declarative icon identifier. */
export function isValidEventIconId(value: string | undefined): value is EventIconId {
  return typeof value === 'string' && ICON_SET.has(value)
}

const DEFAULT_EVENT_ICON_FALLBACKS = new Map<EventId, EventIconId>([['christmas', 'snowflake']])

/**
 * Resolves the display icon for an event configuration from its declarative settings or greeting
 * effect, keeping backward compatibility for legacy events without `settings.icon`.
 */
export function resolveEventIconId(
  eventId: EventId,
  explicitIcon?: unknown,
  fallback: EventIconId = 'sparkles',
): EventIconId {
  if (typeof explicitIcon === 'string' && isValidEventIconId(explicitIcon)) {
    return explicitIcon
  }
  return DEFAULT_EVENT_ICON_FALLBACKS.get(eventId) ?? fallback
}
