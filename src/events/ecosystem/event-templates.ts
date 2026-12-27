import type { EventCategory, EventConfiguration } from '../engine/event.types.ts'
import { createDefaultParticleEffect } from '../admin/configuration/plugin-capabilities.ts'
import { isValidEventId } from '../engine/event-registry.ts'
import type { EventIconId } from './event-icon-registry.ts'

export type EventTemplateGroup = 'festival' | 'seasonal-campaign' | 'city-celebration' | 'mobility'

export type EventTemplate = {
  id: string
  name: string
  group: EventTemplateGroup
  description: string
  icon: EventIconId
  accentColor: string
  category: EventCategory
  tags: readonly string[]
  build: (id: string, displayName: string) => EventConfiguration
}

export const EVENT_TEMPLATE_GROUPS: readonly {
  id: EventTemplateGroup
  label: string
  description: string
}[] = [
  {
    id: 'festival',
    label: 'Festivals',
    description: 'Cultural and seasonal festivals with lights, petals, lanterns, and warm palettes.',
  },
  {
    id: 'seasonal-campaign',
    label: 'Seasonal Campaigns',
    description: 'Weather-aware or multi-week public campaigns across map and transit surfaces.',
  },
  {
    id: 'city-celebration',
    label: 'City-Wide Celebrations',
    description: 'High-energy civic milestones, state days, and city anniversaries.',
  },
  {
    id: 'mobility',
    label: 'Special Mobility Experiences',
    description: 'Marathons, car-free days, night metro specials, and featured corridor campaigns.',
  },
] as const

function buildBaseTemplate(params: {
  id: string
  name: string
  description: string
  category: EventCategory
  priority: number
  startDate: string
  endDate: string
  icon: EventIconId
  accentColor: string
  accentDark: string
  greetingTitle: string
  greetingSubtitle: string
  badgeLabel: string
  particleEffect: ReturnType<typeof createDefaultParticleEffect>
  extraEffects?: EventConfiguration['effects']
  tags: readonly string[]
  settings?: Readonly<Record<string, unknown>>
}): EventConfiguration {
  return {
    schema: 1,
    id: params.id,
    name: params.name,
    description: params.description,
    version: '1.0.0',
    category: params.category,
    status: 'draft',
    activationMode: 'manual',
    priority: params.priority,
    scopes: ['map-2d', 'ui-overlay'],
    exclusiveGroup: 'seasonal-theme',
    schedule: {
      startDate: params.startDate,
      endDate: params.endDate,
      timezone: 'Asia/Kolkata',
      recurrence: 'annual',
    },
    effects: [
      params.particleEffect,
      ...(params.extraEffects ?? []),
      {
        id: 'greeting-banner',
        pluginType: 'ui-greeting-banner',
        enabled: true,
        scopes: ['ui-overlay'],
        options: {
          title: params.greetingTitle,
          subtitle: params.greetingSubtitle,
          icon: params.icon,
          badgeLabel: params.badgeLabel,
          storageKey: `bmtcradar-${params.id}-greeting`,
        },
      },
      {
        id: 'theme-tokens',
        pluginType: 'theme-tokens',
        enabled: true,
        scopes: ['global', 'ui-overlay'],
        options: {
          className: `is-${params.id}`,
          tokens: {
            '--event-accent': params.accentColor,
            '--event-accent-dark': params.accentDark,
          },
        },
      },
    ],
    animation: {
      enabled: true,
      respectReducedMotion: true,
      fpsLimit: 60,
      preset: `${params.id}-ambient`,
    },
    sound: {
      enabled: false,
      defaultMuted: true,
      volume: 0.4,
      fadeInMs: 800,
      loop: false,
      tracks: [],
    },
    theme: {
      enabled: true,
      className: `is-${params.id}`,
      tokens: {
        '--event-accent': params.accentColor,
        '--event-accent-dark': params.accentDark,
      },
    },
    settings: {
      storageKey: `bmtcradar-${params.id}`,
      greetingStorageKey: `bmtcradar-${params.id}-greeting`,
      supports3DScene: false,
      icon: params.icon,
      badgeLabel: params.badgeLabel,
      toggleAriaLabel: params.name,
      dismissAriaLabel: `Dismiss ${params.name} greeting`,
      allowManualOnDisabled: false,
      ...(params.settings ?? {}),
    },
    tags: [...params.tags],
  }
}

const BUILTIN_TEMPLATES: readonly EventTemplate[] = [
  {
    id: 'festival-of-lights',
    name: 'Festival of Lights',
    group: 'festival',
    description: 'Warm rising lanterns, subtle golden sparkles, and celebratory evening theme (e.g. Diwali / Deepavali).',
    icon: 'flame',
    accentColor: '#c2410c',
    category: 'festival',
    tags: ['festival', 'lights', 'lanterns', 'diwali'],
    build: (id, name) =>
      buildBaseTemplate({
        id,
        name,
        description: 'Warm glowing lanterns, festive sparkles, and golden-saffron palette.',
        category: 'festival',
        priority: 120,
        startDate: '2026-11-06T00:00:00+05:30',
        endDate: '2026-11-10T23:59:59+05:30',
        icon: 'flame',
        accentColor: '#c2410c',
        accentDark: '#f59e0b',
        greetingTitle: 'Happy Deepavali, Bengaluru',
        greetingSubtitle: 'Wishing you bright, safe journeys across every corridor.',
        badgeLabel: 'Festival',
        particleEffect: createDefaultParticleEffect('lanterns', 0),
        extraEffects: [createDefaultParticleEffect('sparkles', 1)],
        tags: ['festival', 'lights', 'lanterns'],
      }),
  },
  {
    id: 'spring-harvest-festival',
    name: 'Spring & Harvest Festival',
    group: 'festival',
    description: 'Drifting floral petals and emerald-gold styling (e.g. Ugadi, Onam, Karaga, Sankranti).',
    icon: 'leaf',
    accentColor: '#15803d',
    category: 'festival',
    tags: ['festival', 'spring', 'petals', 'harvest'],
    build: (id, name) =>
      buildBaseTemplate({
        id,
        name,
        description: 'Gentle drifting blossom petals and fresh harvest colors across Bengaluru.',
        category: 'festival',
        priority: 95,
        startDate: '2027-04-06T00:00:00+05:30',
        endDate: '2027-04-08T23:59:59+05:30',
        icon: 'leaf',
        accentColor: '#15803d',
        accentDark: '#4ade80',
        greetingTitle: 'Festive Greetings, Bengaluru',
        greetingSubtitle: 'Celebrate a fresh season of smooth city transit.',
        badgeLabel: 'Festival',
        particleEffect: createDefaultParticleEffect('petals', 0),
        tags: ['festival', 'spring', 'petals'],
      }),
  },
  {
    id: 'monsoon-campaign',
    name: 'Monsoon Transit Campaign',
    group: 'seasonal-campaign',
    description: 'Light angled rain streaks paired with wet-weather travel advisories and metro-first prompts.',
    icon: 'cloud-rain',
    accentColor: '#0369a1',
    category: 'seasonal',
    tags: ['seasonal', 'monsoon', 'rain', 'campaign'],
    build: (id, name) =>
      buildBaseTemplate({
        id,
        name,
        description: 'Seasonal monsoon campaign highlighting reliable Namma Metro & BMTC commutes.',
        category: 'seasonal',
        priority: 80,
        startDate: '2026-06-15T00:00:00+05:30',
        endDate: '2026-09-15T23:59:59+05:30',
        icon: 'cloud-rain',
        accentColor: '#0369a1',
        accentDark: '#38bdf8',
        greetingTitle: 'Monsoon Commute Mode',
        greetingSubtitle: 'Allow extra buffer time and hop onto Namma Metro for dry rides.',
        badgeLabel: 'Seasonal',
        particleEffect: createDefaultParticleEffect('rain', 0),
        tags: ['seasonal', 'monsoon', 'rain', 'campaign'],
      }),
  },
  {
    id: 'city-celebration',
    name: 'City-Wide Celebration',
    group: 'city-celebration',
    description: 'Confetti celebration banner for state days, civic milestones, and city anniversaries.',
    icon: 'flag',
    accentColor: '#b91c1c',
    category: 'civic',
    tags: ['city', 'celebration', 'civic', 'confetti'],
    build: (id, name) =>
      buildBaseTemplate({
        id,
        name,
        description: 'City-wide civic celebration with confetti overlay and heritage colors.',
        category: 'civic',
        priority: 105,
        startDate: '2026-11-01T00:00:00+05:30',
        endDate: '2026-11-01T23:59:59+05:30',
        icon: 'flag',
        accentColor: '#b91c1c',
        accentDark: '#facc15',
        greetingTitle: 'Celebrating Bengaluru',
        greetingSubtitle: 'Honoring our city and the people who keep it moving.',
        badgeLabel: 'City Event',
        particleEffect: createDefaultParticleEffect('confetti', 0),
        tags: ['city', 'celebration', 'civic'],
      }),
  },
  {
    id: 'car-free-day',
    name: 'Car-Free / Active Mobility Day',
    group: 'mobility',
    description: 'Civic mobility experience encouraging buses, metro, cycling, and walking across featured corridors.',
    icon: 'bike',
    accentColor: '#0f766e',
    category: 'special',
    tags: ['mobility', 'cycling', 'sustainability', 'special'],
    build: (id, name) =>
      buildBaseTemplate({
        id,
        name,
        description: 'Special sustainable mobility experience spotlighting public transit & open streets.',
        category: 'special',
        priority: 90,
        startDate: '2026-09-22T00:00:00+05:30',
        endDate: '2026-09-22T23:59:59+05:30',
        icon: 'bike',
        accentColor: '#0f766e',
        accentDark: '#2dd4bf',
        greetingTitle: 'Open Streets & Public Transit Day',
        greetingSubtitle: 'Leave the car behind and ride BMTC & Namma Metro across the city.',
        badgeLabel: 'Mobility',
        particleEffect: createDefaultParticleEffect('sparkles', 0),
        tags: ['mobility', 'sustainability', 'special'],
        settings: {
          experienceType: 'mobility-campaign',
          corridorIds: ['purple', 'green'],
        },
      }),
  },
  {
    id: 'night-metro-special',
    name: 'Extended Night Service Special',
    group: 'mobility',
    description: 'Highlight late-night festival, concert, or stadium metro & feeder bus services.',
    icon: 'train-front',
    accentColor: '#6d28d9',
    category: 'special',
    tags: ['mobility', 'metro', 'night-service', 'special'],
    build: (id, name) =>
      buildBaseTemplate({
        id,
        name,
        description: 'Special mobility notice for extended late-night metro & feeder operations.',
        category: 'special',
        priority: 115,
        startDate: '2026-12-31T20:00:00+05:30',
        endDate: '2027-01-01T02:00:00+05:30',
        icon: 'train-front',
        accentColor: '#6d28d9',
        accentDark: '#a78bfa',
        greetingTitle: 'Extended Night Transit Service',
        greetingSubtitle: 'Last trains & feeder buses run later for tonight’s city event.',
        badgeLabel: 'Special Service',
        particleEffect: createDefaultParticleEffect('sparkles', 0),
        tags: ['mobility', 'metro', 'night-service'],
        settings: {
          experienceType: 'extended-service',
          corridorIds: ['purple', 'green', 'yellow'],
        },
      }),
  },
] as const

const templateRegistry = new Map<string, EventTemplate>()
for (const tpl of BUILTIN_TEMPLATES) {
  templateRegistry.set(tpl.id, tpl)
}

/**
 * Registers a reusable event template blueprint so teams can add custom festival,
 * campaign, or mobility blueprints dynamically without modifying Events Studio.
 */
export function registerEventTemplate(template: EventTemplate): () => void {
  if (!isValidEventId(template.id)) {
    throw new Error(`Invalid template id "${template.id}"`)
  }
  const previous = templateRegistry.get(template.id)
  templateRegistry.set(template.id, template)
  return () => {
    if (templateRegistry.get(template.id) !== template) return
    if (previous) templateRegistry.set(template.id, previous)
    else templateRegistry.delete(template.id)
  }
}

export function getEventTemplate(templateId: string): EventTemplate | undefined {
  return templateRegistry.get(templateId)
}

export function listEventTemplates(group?: EventTemplateGroup): readonly EventTemplate[] {
  const all = Array.from(templateRegistry.values())
  if (!group) return all
  return all.filter((tpl) => tpl.group === group)
}

function makeUniqueSlug(base: string, existingIds: ReadonlySet<string>): string {
  const clean = base
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
  const seed = clean || 'custom-event'
  if (!existingIds.has(seed)) return seed
  let seq = 2
  while (existingIds.has(`${seed}-${seq}`)) seq += 1
  return `${seed}-${seq}`
}

/**
 * Instantiates a collision-free, schema-valid draft `EventConfiguration` from a registered template.
 */
export function instantiateEventTemplate(
  templateId: string,
  existingIds: ReadonlySet<string>,
  overrides?: {
    id?: string
    name?: string
    status?: EventConfiguration['status']
  },
): EventConfiguration {
  const tpl = templateRegistry.get(templateId)
  if (!tpl) {
    throw new Error(`Unknown event template "${templateId}"`)
  }
  const id = makeUniqueSlug(overrides?.id ?? tpl.id, existingIds)
  const suffixMatch = /-(\d+)$/.exec(id)
  const defaultName =
    overrides?.name ?? (suffixMatch ? `${tpl.name} ${suffixMatch[1]}` : tpl.name)
  const config = tpl.build(id, defaultName)
  if (overrides?.status) {
    return { ...config, status: overrides.status }
  }
  return config
}
