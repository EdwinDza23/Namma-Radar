import type {
  EventActivationMode,
  EventAnimationConfig,
  EventCatalogConfig,
  EventCategory,
  EventConfiguration,
  EventEffectConfig,
  EventExecutionScope,
  EventRecurrence,
  EventScheduleConfig,
  EventSoundConfig,
  EventSoundTrackConfig,
  EventStatus,
  EventThemeConfig,
} from '../engine/event.types.ts'
import { isValidEventId } from '../engine/event-registry.ts'

export const EVENT_CONFIG_SCHEMA_VERSION = 1 as const

export const EVENT_CATEGORIES = [
  'seasonal',
  'holiday',
  'festival',
  'civic',
  'promotional',
  'special',
  'custom',
] as const satisfies readonly EventCategory[]

export const EVENT_STATUSES = [
  'draft',
  'scheduled',
  'active',
  'paused',
  'disabled',
  'archived',
] as const satisfies readonly EventStatus[]

export const EVENT_ACTIVATION_MODES = [
  'manual',
  'automatic',
  'hybrid',
] as const satisfies readonly EventActivationMode[]

export const EVENT_RECURRENCE_MODES = [
  'none',
  'annual',
] as const satisfies readonly EventRecurrence[]

export const EVENT_EXECUTION_SCOPES = [
  'global',
  'map-2d',
  'metro-3d',
  'bus-3d',
  'ui-overlay',
  'audio',
] as const satisfies readonly EventExecutionScope[]

const CATEGORY_SET = new Set<string>(EVENT_CATEGORIES)
const STATUS_SET = new Set<string>(EVENT_STATUSES)
const ACTIVATION_MODE_SET = new Set<string>(EVENT_ACTIVATION_MODES)
const RECURRENCE_SET = new Set<string>(EVENT_RECURRENCE_MODES)
const SCOPE_SET = new Set<string>(EVENT_EXECUTION_SCOPES)
const SEMVER_PATTERN = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/
const ISO_DATE_PATTERN =
  /^\d{4}-\d{2}-\d{2}(?:T\d{2}:\d{2}(?::\d{2}(?:\.\d{1,3})?)?(?:Z|[+-]\d{2}:\d{2}))?$/

export type ValidationIssue = {
  path: string
  message: string
}

export type ValidationResult<T> =
  { ok: true; data: T } | { ok: false; errors: readonly ValidationIssue[] }

export class EventSchemaValidationError extends Error {
  readonly issues: readonly ValidationIssue[]

  constructor(message: string, issues: readonly ValidationIssue[]) {
    super(`${message}: ${issues.map((issue) => `${issue.path}: ${issue.message}`).join('; ')}`)
    this.name = 'EventSchemaValidationError'
    this.issues = issues
  }
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function isValidTimeZone(timeZone: string): boolean {
  try {
    Intl.DateTimeFormat(undefined, { timeZone })
    return true
  } catch {
    return false
  }
}

function parseIsoDateMs(value: string): number | undefined {
  if (!ISO_DATE_PATTERN.test(value)) return undefined
  const ms = Date.parse(value)
  return Number.isFinite(ms) ? ms : undefined
}

function pushIssue(issues: ValidationIssue[], path: string, message: string): void {
  issues.push({ path, message })
}

function validateScopes(
  value: unknown,
  path: string,
  issues: ValidationIssue[],
): EventExecutionScope[] {
  if (!Array.isArray(value) || value.length === 0) {
    pushIssue(issues, path, 'must be a non-empty array of execution scopes')
    return []
  }
  const seen = new Set<string>()
  const result: EventExecutionScope[] = []
  for (let i = 0; i < value.length; i++) {
    const scope = value[i]
    if (typeof scope !== 'string' || !SCOPE_SET.has(scope)) {
      pushIssue(issues, `${path}[${i}]`, `unknown execution scope "${String(scope)}"`)
      continue
    }
    if (seen.has(scope)) {
      pushIssue(issues, `${path}[${i}]`, `duplicate execution scope "${scope}"`)
      continue
    }
    seen.add(scope)
    result.push(scope as EventExecutionScope)
  }
  return result
}

function validateSchedule(
  value: unknown,
  path: string,
  issues: ValidationIssue[],
): EventScheduleConfig | undefined {
  if (!isPlainRecord(value)) {
    pushIssue(issues, path, 'must be an object')
    return undefined
  }
  let startDate: string | null = null
  let startMs: number | undefined
  if (value.startDate === null || value.startDate === undefined) {
    startDate = null
  } else if (typeof value.startDate === 'string') {
    startMs = parseIsoDateMs(value.startDate)
    if (startMs === undefined) {
      pushIssue(issues, `${path}.startDate`, 'must be a valid ISO-8601 date or timestamp')
    } else {
      startDate = value.startDate
    }
  } else {
    pushIssue(issues, `${path}.startDate`, 'must be an ISO-8601 string or null')
  }

  let endDate: string | null = null
  let endMs: number | undefined
  if (value.endDate === null || value.endDate === undefined) {
    endDate = null
  } else if (typeof value.endDate === 'string') {
    endMs = parseIsoDateMs(value.endDate)
    if (endMs === undefined) {
      pushIssue(issues, `${path}.endDate`, 'must be a valid ISO-8601 date or timestamp')
    } else {
      endDate = value.endDate
    }
  } else {
    pushIssue(issues, `${path}.endDate`, 'must be an ISO-8601 string or null')
  }

  if (startMs !== undefined && endMs !== undefined && endMs < startMs) {
    pushIssue(issues, `${path}.endDate`, 'must not be earlier than startDate')
  }

  let timezone = ''
  if (typeof value.timezone !== 'string' || value.timezone.trim().length === 0) {
    pushIssue(issues, `${path}.timezone`, 'must be a non-empty IANA timezone identifier')
  } else if (!isValidTimeZone(value.timezone)) {
    pushIssue(issues, `${path}.timezone`, `unknown IANA timezone "${value.timezone}"`)
  } else {
    timezone = value.timezone
  }

  let recurrence: EventRecurrence = 'none'
  if (value.recurrence === undefined) {
    recurrence = 'none'
  } else if (typeof value.recurrence === 'string' && RECURRENCE_SET.has(value.recurrence)) {
    recurrence = value.recurrence as EventRecurrence
  } else {
    pushIssue(issues, `${path}.recurrence`, `invalid recurrence "${String(value.recurrence)}"`)
  }

  return { startDate, endDate, timezone, recurrence }
}

function validateEffects(
  value: unknown,
  path: string,
  issues: ValidationIssue[],
): EventEffectConfig[] {
  if (!Array.isArray(value)) {
    pushIssue(issues, path, 'must be an array')
    return []
  }
  const seenIds = new Set<string>()
  const result: EventEffectConfig[] = []
  for (let i = 0; i < value.length; i++) {
    const item = value[i]
    const itemPath = `${path}[${i}]`
    if (!isPlainRecord(item)) {
      pushIssue(issues, itemPath, 'must be an object')
      continue
    }
    const id = typeof item.id === 'string' ? item.id.trim() : ''
    if (!id) {
      pushIssue(issues, `${itemPath}.id`, 'must be a non-empty string')
    } else if (seenIds.has(id)) {
      pushIssue(issues, `${itemPath}.id`, `duplicate effect id "${id}"`)
    } else {
      seenIds.add(id)
    }
    const pluginType = typeof item.pluginType === 'string' ? item.pluginType.trim() : ''
    if (!pluginType) {
      pushIssue(issues, `${itemPath}.pluginType`, 'must be a non-empty string')
    }
    if (typeof item.enabled !== 'boolean') {
      pushIssue(issues, `${itemPath}.enabled`, 'must be a boolean')
    }
    const scopes = validateScopes(item.scopes, `${itemPath}.scopes`, issues)
    if (item.options !== undefined && !isPlainRecord(item.options)) {
      pushIssue(issues, `${itemPath}.options`, 'must be an object when provided')
    }
    result.push({
      id,
      pluginType,
      enabled: Boolean(item.enabled),
      scopes,
      ...(isPlainRecord(item.options) ? { options: item.options } : {}),
    })
  }
  return result
}

function validateAnimation(
  value: unknown,
  path: string,
  issues: ValidationIssue[],
): EventAnimationConfig | undefined {
  if (!isPlainRecord(value)) {
    pushIssue(issues, path, 'must be an object')
    return undefined
  }
  if (typeof value.enabled !== 'boolean') {
    pushIssue(issues, `${path}.enabled`, 'must be a boolean')
  }
  if (typeof value.respectReducedMotion !== 'boolean') {
    pushIssue(issues, `${path}.respectReducedMotion`, 'must be a boolean')
  }
  let fpsLimit: number | undefined
  if (value.fpsLimit !== undefined) {
    if (
      typeof value.fpsLimit !== 'number' ||
      !Number.isFinite(value.fpsLimit) ||
      value.fpsLimit <= 0
    ) {
      pushIssue(issues, `${path}.fpsLimit`, 'must be a positive finite number')
    } else {
      fpsLimit = value.fpsLimit
    }
  }
  if (value.preset !== undefined && typeof value.preset !== 'string') {
    pushIssue(issues, `${path}.preset`, 'must be a string when provided')
  }
  if (value.options !== undefined && !isPlainRecord(value.options)) {
    pushIssue(issues, `${path}.options`, 'must be an object when provided')
  }
  return {
    enabled: Boolean(value.enabled),
    respectReducedMotion: Boolean(value.respectReducedMotion),
    ...(fpsLimit !== undefined ? { fpsLimit } : {}),
    ...(typeof value.preset === 'string' ? { preset: value.preset } : {}),
    ...(isPlainRecord(value.options) ? { options: value.options } : {}),
  }
}

function validateSound(
  value: unknown,
  path: string,
  issues: ValidationIssue[],
): EventSoundConfig | undefined {
  if (!isPlainRecord(value)) {
    pushIssue(issues, path, 'must be an object')
    return undefined
  }
  if (typeof value.enabled !== 'boolean') {
    pushIssue(issues, `${path}.enabled`, 'must be a boolean')
  }
  if (typeof value.defaultMuted !== 'boolean') {
    pushIssue(issues, `${path}.defaultMuted`, 'must be a boolean')
  }
  if (
    typeof value.volume !== 'number' ||
    !Number.isFinite(value.volume) ||
    value.volume < 0 ||
    value.volume > 1
  ) {
    pushIssue(issues, `${path}.volume`, 'must be a number between 0 and 1')
  }
  if (
    value.fadeInMs !== undefined &&
    (typeof value.fadeInMs !== 'number' || !Number.isFinite(value.fadeInMs) || value.fadeInMs < 0)
  ) {
    pushIssue(issues, `${path}.fadeInMs`, 'must be a non-negative number')
  }
  if (value.loop !== undefined && typeof value.loop !== 'boolean') {
    pushIssue(issues, `${path}.loop`, 'must be a boolean when provided')
  }
  const tracks: EventSoundTrackConfig[] = []
  if (!Array.isArray(value.tracks)) {
    pushIssue(issues, `${path}.tracks`, 'must be an array')
  } else {
    const seenTrackIds = new Set<string>()
    for (let i = 0; i < value.tracks.length; i++) {
      const track = value.tracks[i]
      const trackPath = `${path}.tracks[${i}]`
      if (!isPlainRecord(track)) {
        pushIssue(issues, trackPath, 'must be an object')
        continue
      }
      const id = typeof track.id === 'string' ? track.id.trim() : ''
      const title = typeof track.title === 'string' ? track.title.trim() : ''
      const src = typeof track.src === 'string' ? track.src.trim() : ''
      if (!id) pushIssue(issues, `${trackPath}.id`, 'must be a non-empty string')
      else if (seenTrackIds.has(id))
        pushIssue(issues, `${trackPath}.id`, `duplicate track id "${id}"`)
      else seenTrackIds.add(id)
      if (!title) pushIssue(issues, `${trackPath}.title`, 'must be a non-empty string')
      if (!src) pushIssue(issues, `${trackPath}.src`, 'must be a non-empty string')
      tracks.push({ id, title, src })
    }
  }
  return {
    enabled: Boolean(value.enabled),
    defaultMuted: Boolean(value.defaultMuted),
    volume: typeof value.volume === 'number' ? value.volume : 0,
    ...(typeof value.fadeInMs === 'number' ? { fadeInMs: value.fadeInMs } : {}),
    ...(typeof value.loop === 'boolean' ? { loop: value.loop } : {}),
    tracks,
  }
}

function validateTheme(
  value: unknown,
  path: string,
  issues: ValidationIssue[],
): EventThemeConfig | undefined {
  if (!isPlainRecord(value)) {
    pushIssue(issues, path, 'must be an object')
    return undefined
  }
  if (typeof value.enabled !== 'boolean') {
    pushIssue(issues, `${path}.enabled`, 'must be a boolean')
  }
  if (value.className !== undefined && typeof value.className !== 'string') {
    pushIssue(issues, `${path}.className`, 'must be a string when provided')
  }
  let tokens: Record<string, string> | undefined
  if (value.tokens !== undefined) {
    if (!isPlainRecord(value.tokens)) {
      pushIssue(issues, `${path}.tokens`, 'must be an object mapping token names to strings')
    } else {
      tokens = {}
      for (const [k, v] of Object.entries(value.tokens)) {
        if (typeof v !== 'string') {
          pushIssue(issues, `${path}.tokens.${k}`, 'must be a string')
        } else {
          tokens[k] = v
        }
      }
    }
  }
  let lightingOverrides: Record<string, Record<string, string | number>> | undefined
  if (value.lightingOverrides !== undefined) {
    if (!isPlainRecord(value.lightingOverrides)) {
      pushIssue(issues, `${path}.lightingOverrides`, 'must be an object when provided')
    } else {
      lightingOverrides = {}
      for (const [mode, preset] of Object.entries(value.lightingOverrides)) {
        if (!isPlainRecord(preset)) {
          pushIssue(issues, `${path}.lightingOverrides.${mode}`, 'must be an object')
          continue
        }
        const cleanPreset: Record<string, string | number> = {}
        for (const [pk, pv] of Object.entries(preset)) {
          if (typeof pv !== 'string' && (typeof pv !== 'number' || !Number.isFinite(pv))) {
            pushIssue(
              issues,
              `${path}.lightingOverrides.${mode}.${pk}`,
              'must be a string or finite number',
            )
          } else {
            cleanPreset[pk] = pv
          }
        }
        lightingOverrides[mode] = cleanPreset
      }
    }
  }
  return {
    enabled: Boolean(value.enabled),
    ...(typeof value.className === 'string' ? { className: value.className } : {}),
    ...(tokens ? { tokens } : {}),
    ...(lightingOverrides ? { lightingOverrides } : {}),
  }
}

function validateEventConfigurationAtPath(
  input: unknown,
  rootPath: string,
): ValidationResult<EventConfiguration> {
  const issues: ValidationIssue[] = []
  if (!isPlainRecord(input)) {
    return { ok: false, errors: [{ path: rootPath, message: 'must be an object' }] }
  }

  if (input.schema !== EVENT_CONFIG_SCHEMA_VERSION) {
    pushIssue(
      issues,
      `${rootPath}.schema`,
      `expected schema version ${EVENT_CONFIG_SCHEMA_VERSION}`,
    )
  }
  const id = typeof input.id === 'string' ? input.id : ''
  if (!id || !isValidEventId(id)) {
    pushIssue(issues, `${rootPath}.id`, 'must be a lowercase kebab-case identifier')
  }
  const name = typeof input.name === 'string' ? input.name.trim() : ''
  if (!name) {
    pushIssue(issues, `${rootPath}.name`, 'must be a non-empty string')
  }
  if (input.description !== undefined && typeof input.description !== 'string') {
    pushIssue(issues, `${rootPath}.description`, 'must be a string when provided')
  }
  const version = typeof input.version === 'string' ? input.version : ''
  if (!SEMVER_PATTERN.test(version)) {
    pushIssue(issues, `${rootPath}.version`, 'must be a semantic version string (e.g. "1.0.0")')
  }
  if (typeof input.category !== 'string' || !CATEGORY_SET.has(input.category)) {
    pushIssue(issues, `${rootPath}.category`, `invalid category "${String(input.category)}"`)
  }
  if (typeof input.status !== 'string' || !STATUS_SET.has(input.status)) {
    pushIssue(issues, `${rootPath}.status`, `invalid status "${String(input.status)}"`)
  }
  if (typeof input.activationMode !== 'string' || !ACTIVATION_MODE_SET.has(input.activationMode)) {
    pushIssue(
      issues,
      `${rootPath}.activationMode`,
      `invalid activationMode "${String(input.activationMode)}"`,
    )
  }
  if (typeof input.priority !== 'number' || !Number.isInteger(input.priority)) {
    pushIssue(issues, `${rootPath}.priority`, 'must be a finite integer')
  }
  const scopes = validateScopes(input.scopes, `${rootPath}.scopes`, issues)
  if (
    input.exclusiveGroup !== undefined &&
    (typeof input.exclusiveGroup !== 'string' || input.exclusiveGroup.trim().length === 0)
  ) {
    pushIssue(issues, `${rootPath}.exclusiveGroup`, 'must be a non-empty string when provided')
  }
  const schedule = validateSchedule(input.schedule, `${rootPath}.schedule`, issues)
  const effects = validateEffects(input.effects, `${rootPath}.effects`, issues)
  const animation = validateAnimation(input.animation, `${rootPath}.animation`, issues)
  const sound = validateSound(input.sound, `${rootPath}.sound`, issues)
  const theme = validateTheme(input.theme, `${rootPath}.theme`, issues)

  if (!isPlainRecord(input.settings)) {
    pushIssue(issues, `${rootPath}.settings`, 'must be an object')
  }
  let tags: string[] | undefined
  if (input.tags !== undefined) {
    if (!Array.isArray(input.tags) || input.tags.some((t) => typeof t !== 'string' || !t.trim())) {
      pushIssue(issues, `${rootPath}.tags`, 'must be an array of non-empty strings')
    } else {
      tags = input.tags.map((t) => t.trim())
    }
  }

  if (
    issues.length > 0 ||
    !schedule ||
    !animation ||
    !sound ||
    !theme ||
    !isPlainRecord(input.settings)
  ) {
    return { ok: false, errors: issues }
  }

  return {
    ok: true,
    data: {
      schema: EVENT_CONFIG_SCHEMA_VERSION,
      id,
      name,
      ...(typeof input.description === 'string' ? { description: input.description } : {}),
      version,
      category: input.category as EventCategory,
      status: input.status as EventStatus,
      activationMode: input.activationMode as EventActivationMode,
      priority: input.priority as number,
      scopes,
      ...(typeof input.exclusiveGroup === 'string' ? { exclusiveGroup: input.exclusiveGroup } : {}),
      schedule,
      effects,
      animation,
      sound,
      theme,
      settings: input.settings,
      ...(tags ? { tags } : {}),
    },
  }
}

/**
 * Validates a single event configuration object against schema version 1.
 * Follows Namma Radar's zero-dependency runtime validation convention.
 */
export function validateEventConfiguration(input: unknown): ValidationResult<EventConfiguration> {
  return validateEventConfigurationAtPath(input, '$')
}

/**
 * Validates a full event catalog (`events.json`), including unique event ID checks.
 */
export function validateEventCatalog(input: unknown): ValidationResult<EventCatalogConfig> {
  const issues: ValidationIssue[] = []
  if (!isPlainRecord(input)) {
    return { ok: false, errors: [{ path: '$', message: 'must be an object' }] }
  }
  if (input.schema !== EVENT_CONFIG_SCHEMA_VERSION) {
    pushIssue(issues, '$.schema', `expected schema version ${EVENT_CONFIG_SCHEMA_VERSION}`)
  }
  if (!Array.isArray(input.events)) {
    pushIssue(issues, '$.events', 'must be an array')
    return { ok: false, errors: issues }
  }
  const events: EventConfiguration[] = []
  const seenIds = new Set<string>()
  for (let i = 0; i < input.events.length; i++) {
    const result = validateEventConfigurationAtPath(input.events[i], `$.events[${i}]`)
    if (!result.ok) {
      issues.push(...result.errors)
      continue
    }
    if (seenIds.has(result.data.id)) {
      pushIssue(issues, `$.events[${i}].id`, `duplicate event id "${result.data.id}"`)
      continue
    }
    seenIds.add(result.data.id)
    events.push(result.data)
  }

  if (issues.length > 0) return { ok: false, errors: issues }
  return {
    ok: true,
    data: {
      schema: EVENT_CONFIG_SCHEMA_VERSION,
      events,
    },
  }
}

export function assertValidEventConfiguration(input: unknown): EventConfiguration {
  const result = validateEventConfiguration(input)
  if (!result.ok) {
    throw new EventSchemaValidationError('Invalid event configuration', result.errors)
  }
  return result.data
}

export function assertValidEventCatalog(input: unknown): EventCatalogConfig {
  const result = validateEventCatalog(input)
  if (!result.ok) {
    throw new EventSchemaValidationError('Invalid event catalog', result.errors)
  }
  return result.data
}
