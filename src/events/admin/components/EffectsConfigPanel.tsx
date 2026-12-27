import { useState } from 'react'
import { Plus, Trash2, Volume2, Sparkles, Palette, MessageSquare, Box } from 'lucide-react'
import { Badge } from '../../../components/ui/badge'
import { Button } from '../../../components/ui/button'
import { Input } from '../../../components/ui/input'
import { Slider } from '../../../components/ui/slider'
import type { EventConfiguration, EventEffectConfig } from '../../engine/event.types.ts'
import type { Particle2DPreset } from '../../plugins/particles-2d.plugin.ts'
import {
  GREETING_ICONS,
  PARTICLE_2D_PRESETS,
  createDefaultParticleEffect,
  getPluginCapability,
} from '../configuration/plugin-capabilities.ts'
import { removeEventEffect, upsertEventEffect } from '../configuration/event-draft.ts'

export type EffectsConfigPanelProps = {
  event: EventConfiguration
  onChange: (next: EventConfiguration) => void
}

function numOpt(opts: Readonly<Record<string, unknown>> | undefined, key: string, fallback: number): number {
  const val = opts?.[key]
  return typeof val === 'number' && Number.isFinite(val) ? val : fallback
}

function strOpt(opts: Readonly<Record<string, unknown>> | undefined, key: string, fallback = ''): string {
  const val = opts?.[key]
  return typeof val === 'string' ? val : fallback
}

export function EffectsConfigPanel({ event, onChange }: EffectsConfigPanelProps) {
  const [newTokenKey, setNewTokenKey] = useState('')
  const [newTokenVal, setNewTokenVal] = useState('#168567')

  const updateEffectOption = (effect: EventEffectConfig, key: string, value: unknown) => {
    const nextOptions: Record<string, unknown> = { ...(effect.options ?? {}) }
    if (value === undefined) delete nextOptions[key]
    else nextOptions[key] = value
    onChange(upsertEventEffect(event, { ...effect, options: nextOptions }))
  }

  const updateThemeToken = (key: string, value: string) => {
    const nextThemeTokens = { ...(event.theme.tokens ?? {}), [key]: value }
    let nextEffects = [...event.effects]
    const themeIdx = nextEffects.findIndex((e) => e.pluginType === 'theme-tokens')
    if (themeIdx >= 0) {
      const current = nextEffects[themeIdx]!
      const currentOpts = (current.options ?? {}) as Record<string, unknown>
      const existingTokens =
        currentOpts.tokens && typeof currentOpts.tokens === 'object' && !Array.isArray(currentOpts.tokens)
          ? (currentOpts.tokens as Record<string, string>)
          : {}
      nextEffects[themeIdx] = {
        ...current,
        options: { ...currentOpts, tokens: { ...existingTokens, [key]: value } },
      }
    }
    onChange({
      ...event,
      theme: { ...event.theme, tokens: nextThemeTokens },
      effects: nextEffects,
    })
  }

  const addParticleLayer = (preset: Particle2DPreset) => {
    const existingCount = event.effects.filter((e) => e.pluginType === 'canvas-particles-2d').length
    const base = createDefaultParticleEffect(preset, existingCount)
    let id = base.id
    let seq = 2
    while (event.effects.some((e) => e.id === id)) {
      id = `${preset}-2d-${seq}`
      seq += 1
    }
    onChange(upsertEventEffect(event, { ...base, id }))
  }

  const particleEffects = event.effects.filter((e) => e.pluginType === 'canvas-particles-2d')
  const greetingEffect = event.effects.find((e) => e.pluginType === 'ui-greeting-banner')
  const scene3DEffects = event.effects.filter(
    (e) => getPluginCapability(e.pluginType)?.requires3DScene,
  )

  return (
    <div className="space-y-5">
      {/* Animation budget */}
      <section className="space-y-3 rounded-xl border bg-card p-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <Sparkles size={15} className="text-primary" />
            <h3 className="text-sm font-semibold">Animation Budget & Accessibility</h3>
          </div>
          <label className="flex items-center gap-2 text-xs cursor-pointer">
            <input
              type="checkbox"
              checked={event.animation.enabled}
              onChange={(e) =>
                onChange({
                  ...event,
                  animation: { ...event.animation, enabled: e.target.checked },
                })
              }
              className="accent-primary"
            />
            <span>Animations enabled</span>
          </label>
        </div>
        <div className="grid gap-3 sm:grid-cols-3 text-xs">
          <label className="flex items-center gap-2 cursor-pointer">
            <input
              type="checkbox"
              checked={event.animation.respectReducedMotion}
              onChange={(e) =>
                onChange({
                  ...event,
                  animation: { ...event.animation, respectReducedMotion: e.target.checked },
                })
              }
              className="accent-primary"
            />
            <span>Respect prefers-reduced-motion</span>
          </label>
          <label className="space-y-1">
            <span className="font-medium text-muted-foreground">FPS Limit</span>
            <Input
              type="number"
              min={15}
              max={120}
              aria-label="Global FPS limit"
              value={event.animation.fpsLimit ?? 60}
              onChange={(e) =>
                onChange({
                  ...event,
                  animation: {
                    ...event.animation,
                    fpsLimit: Math.max(15, Math.min(120, Number(e.target.value) || 60)),
                  },
                })
              }
            />
          </label>
          <label className="space-y-1">
            <span className="font-medium text-muted-foreground">Animation Preset Label</span>
            <Input
              value={event.animation.preset ?? ''}
              onChange={(e) =>
                onChange({
                  ...event,
                  animation: { ...event.animation, preset: e.target.value },
                })
              }
            />
          </label>
        </div>
      </section>

      {/* Canvas 2D Particles */}
      <section className="space-y-3 rounded-xl border bg-card p-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h3 className="text-sm font-semibold">Canvas 2D Particle Layers</h3>
            <p className="text-[11px] text-muted-foreground">
              Directly backed by <code>createCanvas2DParticleEngine()</code>.
            </p>
          </div>
          <div className="flex flex-wrap gap-1.5">
            {PARTICLE_2D_PRESETS.map((preset) => (
              <Button
                key={preset}
                type="button"
                size="xs"
                variant="outline"
                onClick={() => addParticleLayer(preset)}
              >
                <Plus size={12} />
                {preset}
              </Button>
            ))}
          </div>
        </div>

        {particleEffects.length === 0 && (
          <p className="text-xs text-muted-foreground italic">
            No 2D particle layers configured. Add Snow, Fireworks, Confetti, or Sparkles above.
          </p>
        )}

        <div className="space-y-3">
          {particleEffects.map((effect) => {
            const preset = strOpt(effect.options, 'preset', 'snow') as Particle2DPreset
            const maxParticles = numOpt(effect.options, 'maxParticles', 80)
            const reducedParticles = numOpt(effect.options, 'reducedParticles', 24)
            const speed = numOpt(effect.options, 'speed', 1)
            const intensity = numOpt(effect.options, 'intensity', 1)
            const durationSec = numOpt(effect.options, 'durationSec', 1.4)
            const order = numOpt(effect.options, 'order', 0)

            return (
              <div key={effect.id} className="space-y-3 rounded-lg border bg-muted/20 p-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <input
                      type="checkbox"
                      aria-label={`Enable effect ${effect.id}`}
                      checked={effect.enabled}
                      onChange={(e) =>
                        onChange(upsertEventEffect(event, { ...effect, enabled: e.target.checked }))
                      }
                      className="accent-primary"
                    />
                    <span className="text-xs font-semibold">{effect.id}</span>
                    <Badge variant="outline" className="capitalize">
                      {preset}
                    </Badge>
                  </div>
                  <Button
                    type="button"
                    size="icon-xs"
                    variant="ghost"
                    aria-label={`Remove effect ${effect.id}`}
                    onClick={() => onChange(removeEventEffect(event, effect.id))}
                  >
                    <Trash2 size={13} />
                  </Button>
                </div>

                <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3 text-xs">
                  <label className="space-y-1">
                    <span className="text-muted-foreground">Preset</span>
                    <select
                      value={preset}
                      onChange={(e) => updateEffectOption(effect, 'preset', e.target.value)}
                      className="h-8 w-full rounded-md border border-input bg-background px-2 text-xs"
                    >
                      {PARTICLE_2D_PRESETS.map((p) => (
                        <option key={p} value={p}>
                          {p}
                        </option>
                      ))}
                    </select>
                  </label>

                  <label className="space-y-1">
                    <span className="text-muted-foreground">
                      Particle Density: <strong>{maxParticles}</strong>
                    </span>
                    <Slider
                      aria-label={`Particle density for ${effect.id}`}
                      min={10}
                      max={200}
                      step={5}
                      value={[maxParticles]}
                      onValueChange={(v) => updateEffectOption(effect, 'maxParticles', v[0] ?? 80)}
                    />
                  </label>

                  <label className="space-y-1">
                    <span className="text-muted-foreground">
                      Reduced-Motion Count: <strong>{reducedParticles}</strong>
                    </span>
                    <Slider
                      aria-label={`Reduced motion particles for ${effect.id}`}
                      min={4}
                      max={80}
                      step={2}
                      value={[reducedParticles]}
                      onValueChange={(v) =>
                        updateEffectOption(effect, 'reducedParticles', v[0] ?? 24)
                      }
                    />
                  </label>

                  <label className="space-y-1">
                    <span className="text-muted-foreground">
                      Animation Speed: <strong>{speed.toFixed(1)}×</strong>
                    </span>
                    <Slider
                      aria-label={`Animation speed for ${effect.id}`}
                      min={0.2}
                      max={3}
                      step={0.1}
                      value={[speed]}
                      onValueChange={(v) => updateEffectOption(effect, 'speed', Number((v[0] ?? 1).toFixed(1)))}
                    />
                  </label>

                  <label className="space-y-1">
                    <span className="text-muted-foreground">
                      Animation Intensity: <strong>{intensity.toFixed(1)}×</strong>
                    </span>
                    <Slider
                      aria-label={`Animation intensity for ${effect.id}`}
                      min={0.3}
                      max={2}
                      step={0.1}
                      value={[intensity]}
                      onValueChange={(v) =>
                        updateEffectOption(effect, 'intensity', Number((v[0] ?? 1).toFixed(1)))
                      }
                    />
                  </label>

                  <label className="space-y-1">
                    <span className="text-muted-foreground">Layer Order (z-index)</span>
                    <Input
                      type="number"
                      step={1}
                      value={order}
                      onChange={(e) => updateEffectOption(effect, 'order', Number(e.target.value) || 0)}
                    />
                  </label>

                  {preset === 'fireworks' && (
                    <label className="space-y-1">
                      <span className="text-muted-foreground">
                        Effect Duration / Cadence: <strong>{durationSec.toFixed(1)}s</strong>
                      </span>
                      <Slider
                        aria-label={`Effect duration for ${effect.id}`}
                        min={0.5}
                        max={5}
                        step={0.1}
                        value={[durationSec]}
                        onValueChange={(v) =>
                          updateEffectOption(effect, 'durationSec', Number((v[0] ?? 1.4).toFixed(1)))
                        }
                      />
                    </label>
                  )}
                </div>
              </div>
            )
          })}
        </div>
      </section>

      {/* Greeting Banner */}
      <section className="space-y-3 rounded-xl border bg-card p-4">
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-2">
            <MessageSquare size={15} className="text-primary" />
            <h3 className="text-sm font-semibold">Greeting Banner</h3>
          </div>
          {greetingEffect && (
            <label className="flex items-center gap-2 text-xs cursor-pointer">
              <input
                type="checkbox"
                checked={greetingEffect.enabled}
                onChange={(e) =>
                  onChange(
                    upsertEventEffect(event, { ...greetingEffect, enabled: e.target.checked }),
                  )
                }
                className="accent-primary"
              />
              <span>Enabled</span>
            </label>
          )}
        </div>
        {greetingEffect ? (
          <div className="grid gap-3 sm:grid-cols-2 text-xs">
            <label className="space-y-1">
              <span className="text-muted-foreground">Title</span>
              <Input
                aria-label="Greeting title"
                value={strOpt(greetingEffect.options, 'title')}
                onChange={(e) => updateEffectOption(greetingEffect, 'title', e.target.value)}
              />
            </label>
            <label className="space-y-1">
              <span className="text-muted-foreground">Icon</span>
              <select
                aria-label="Greeting icon"
                value={strOpt(greetingEffect.options, 'icon', 'sparkles')}
                onChange={(e) => updateEffectOption(greetingEffect, 'icon', e.target.value)}
                className="h-9 w-full rounded-md border border-input bg-transparent px-2.5 text-xs"
              >
                {GREETING_ICONS.map((icon) => (
                  <option key={icon} value={icon}>
                    {icon}
                  </option>
                ))}
              </select>
            </label>
            <label className="space-y-1 sm:col-span-2">
              <span className="text-muted-foreground">Subtitle</span>
              <Input
                aria-label="Greeting subtitle"
                value={strOpt(greetingEffect.options, 'subtitle')}
                onChange={(e) => updateEffectOption(greetingEffect, 'subtitle', e.target.value)}
              />
            </label>
            <label className="space-y-1">
              <span className="text-muted-foreground">Badge Label (optional)</span>
              <Input
                aria-label="Greeting badge label"
                placeholder="Festival, Seasonal, Mobility..."
                value={strOpt(greetingEffect.options, 'badgeLabel')}
                onChange={(e) =>
                  updateEffectOption(greetingEffect, 'badgeLabel', e.target.value || undefined)
                }
              />
            </label>
            <label className="space-y-1">
              <span className="text-muted-foreground">CTA Label (optional)</span>
              <Input
                aria-label="Greeting CTA label"
                placeholder="Explore route guide"
                value={strOpt(greetingEffect.options, 'ctaLabel')}
                onChange={(e) =>
                  updateEffectOption(greetingEffect, 'ctaLabel', e.target.value || undefined)
                }
              />
            </label>
            <label className="space-y-1 sm:col-span-2">
              <span className="text-muted-foreground">CTA URL (optional, relative or https://)</span>
              <Input
                aria-label="Greeting CTA URL"
                className="font-mono text-xs"
                placeholder="https://example.org/event-info or /guide"
                value={strOpt(greetingEffect.options, 'ctaUrl')}
                onChange={(e) =>
                  updateEffectOption(greetingEffect, 'ctaUrl', e.target.value || undefined)
                }
              />
            </label>
          </div>
        ) : (
          <Button
            type="button"
            size="xs"
            variant="outline"
            onClick={() =>
              onChange(
                upsertEventEffect(event, {
                  id: 'greeting-banner',
                  pluginType: 'ui-greeting-banner',
                  enabled: true,
                  scopes: ['ui-overlay'],
                  options: {
                    title: event.name,
                    subtitle: 'Seasonal greeting from Namma Radar.',
                    icon: 'sparkles',
                    storageKey: `bmtcradar-${event.id}-greeting`,
                  },
                }),
              )
            }
          >
            <Plus size={12} /> Add Greeting Banner
          </Button>
        )}
      </section>

      {/* Theme Tokens */}
      <section className="space-y-3 rounded-xl border bg-card p-4">
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-2">
            <Palette size={15} className="text-primary" />
            <h3 className="text-sm font-semibold">Theme Tokens</h3>
          </div>
          <label className="flex items-center gap-2 text-xs cursor-pointer">
            <input
              type="checkbox"
              checked={event.theme.enabled}
              onChange={(e) =>
                onChange({ ...event, theme: { ...event.theme, enabled: e.target.checked } })
              }
              className="accent-primary"
            />
            <span>Enabled</span>
          </label>
        </div>
        <div className="grid gap-3 sm:grid-cols-2 text-xs">
          <label className="space-y-1 sm:col-span-2">
            <span className="text-muted-foreground">Shell CSS Class Name</span>
            <Input
              aria-label="Theme class name"
              className="font-mono"
              value={event.theme.className ?? ''}
              onChange={(e) =>
                onChange({ ...event, theme: { ...event.theme, className: e.target.value } })
              }
            />
          </label>
          {Object.entries(event.theme.tokens ?? {}).map(([tokenKey, tokenVal]) => (
            <label key={tokenKey} className="space-y-1">
              <span className="font-mono text-[11px] text-muted-foreground">{tokenKey}</span>
              <div className="flex items-center gap-2">
                {/^#[0-9a-fA-F]{6}$/.test(tokenVal) && (
                  <input
                    type="color"
                    aria-label={`Color picker for ${tokenKey}`}
                    value={tokenVal}
                    onChange={(e) => updateThemeToken(tokenKey, e.target.value)}
                    className="h-9 w-10 shrink-0 cursor-pointer rounded border border-input bg-transparent p-0.5"
                  />
                )}
                <Input
                  value={tokenVal}
                  onChange={(e) => updateThemeToken(tokenKey, e.target.value)}
                  className="font-mono text-xs"
                />
              </div>
            </label>
          ))}
          <div className="flex flex-wrap items-end gap-2 border-t pt-3 sm:col-span-2">
            <label className="flex-1 min-w-[140px] space-y-1">
              <span className="text-[11px] text-muted-foreground">Add Custom Token</span>
              <Input
                aria-label="New theme token name"
                className="font-mono text-xs"
                placeholder="--event-accent"
                value={newTokenKey}
                onChange={(e) => setNewTokenKey(e.target.value)}
              />
            </label>
            <label className="w-32 space-y-1">
              <span className="text-[11px] text-muted-foreground">Value</span>
              <Input
                aria-label="New theme token value"
                className="font-mono text-xs"
                placeholder="#168567"
                value={newTokenVal}
                onChange={(e) => setNewTokenVal(e.target.value)}
              />
            </label>
            <Button
              type="button"
              size="sm"
              variant="outline"
              disabled={!/^--[a-z0-9-]+$/i.test(newTokenKey.trim()) || !newTokenVal.trim()}
              onClick={() => {
                updateThemeToken(newTokenKey.trim(), newTokenVal.trim())
                setNewTokenKey('')
              }}
            >
              <Plus size={13} /> Add
            </Button>
          </div>
        </div>
      </section>

      {/* Audio Tracks */}
      <section className="space-y-3 rounded-xl border bg-card p-4">
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-2">
            <Volume2 size={15} className="text-primary" />
            <h3 className="text-sm font-semibold">Audio Playlist</h3>
          </div>
          <label className="flex items-center gap-2 text-xs cursor-pointer">
            <input
              type="checkbox"
              checked={event.sound.enabled}
              onChange={(e) =>
                onChange({ ...event, sound: { ...event.sound, enabled: e.target.checked } })
              }
              className="accent-primary"
            />
            <span>Enabled</span>
          </label>
        </div>

        <div className="grid gap-3 sm:grid-cols-3 text-xs">
          <label className="space-y-1">
            <span className="text-muted-foreground">
              Volume: <strong>{Math.round(event.sound.volume * 100)}%</strong>
            </span>
            <Slider
              aria-label="Audio volume"
              min={0}
              max={1}
              step={0.05}
              value={[event.sound.volume]}
              onValueChange={(v) =>
                onChange({ ...event, sound: { ...event.sound, volume: Number((v[0] ?? 0.5).toFixed(2)) } })
              }
            />
          </label>
          <label className="space-y-1">
            <span className="text-muted-foreground">Fade-in (ms)</span>
            <Input
              type="number"
              min={0}
              step={100}
              value={event.sound.fadeInMs ?? 800}
              onChange={(e) =>
                onChange({
                  ...event,
                  sound: { ...event.sound, fadeInMs: Math.max(0, Number(e.target.value) || 0) },
                })
              }
            />
          </label>
          <div className="flex flex-col justify-center gap-1.5">
            <label className="flex items-center gap-2 cursor-pointer">
              <input
                type="checkbox"
                checked={event.sound.loop ?? true}
                onChange={(e) =>
                  onChange({ ...event, sound: { ...event.sound, loop: e.target.checked } })
                }
                className="accent-primary"
              />
              <span>Loop playlist</span>
            </label>
            <label className="flex items-center gap-2 cursor-pointer">
              <input
                type="checkbox"
                checked={event.sound.defaultMuted}
                onChange={(e) =>
                  onChange({ ...event, sound: { ...event.sound, defaultMuted: e.target.checked } })
                }
                className="accent-primary"
              />
              <span>Default muted</span>
            </label>
          </div>
        </div>

        <div className="space-y-2 border-t pt-3">
          {event.sound.tracks.map((track, idx) => (
            <div key={track.id} className="grid gap-2 sm:grid-cols-[1fr_1.4fr_auto] items-center">
              <Input
                value={track.title}
                placeholder="Track title"
                onChange={(e) => {
                  const next = [...event.sound.tracks]
                  next[idx] = { ...track, title: e.target.value }
                  onChange({ ...event, sound: { ...event.sound, tracks: next } })
                }}
              />
              <Input
                value={track.src}
                className="font-mono text-xs"
                placeholder="/audio/..."
                onChange={(e) => {
                  const next = [...event.sound.tracks]
                  next[idx] = { ...track, src: e.target.value }
                  onChange({ ...event, sound: { ...event.sound, tracks: next } })
                }}
              />
              <Button
                type="button"
                size="icon-xs"
                variant="ghost"
                aria-label={`Remove track ${track.title}`}
                onClick={() => {
                  const next = event.sound.tracks.filter((_, i) => i !== idx)
                  onChange({ ...event, sound: { ...event.sound, tracks: next } })
                }}
              >
                <Trash2 size={13} />
              </Button>
            </div>
          ))}
          {event.sound.tracks.length === 0 && (
            <p className="text-xs text-muted-foreground italic">No audio tracks configured.</p>
          )}
        </div>
      </section>

      {/* 3D Scene Plugins (Supported options only) */}
      {scene3DEffects.length > 0 && (
        <section className="space-y-3 rounded-xl border bg-card p-4">
          <div className="flex items-center gap-2">
            <Box size={15} className="text-primary" />
            <h3 className="text-sm font-semibold">3D Ride Scene Plugins</h3>
            <Badge variant="secondary">Metro / Bus 3D</Badge>
          </div>
          <div className="space-y-2">
            {scene3DEffects.map((effect) => {
              const cap = getPluginCapability(effect.pluginType)
              return (
                <div
                  key={effect.id}
                  className="flex flex-wrap items-center justify-between gap-2 rounded-lg border bg-muted/20 p-3 text-xs"
                >
                  <div className="flex items-center gap-2">
                    <input
                      type="checkbox"
                      checked={effect.enabled}
                      onChange={(e) =>
                        onChange(
                          upsertEventEffect(event, { ...effect, enabled: e.target.checked }),
                        )
                      }
                      className="accent-primary"
                    />
                    <div>
                      <p className="font-semibold">{cap?.label ?? effect.pluginType}</p>
                      <p className="text-[11px] text-muted-foreground">{cap?.description}</p>
                    </div>
                  </div>
                  {effect.pluginType === 'three-gpu-snow' && (
                    <label className="flex items-center gap-2">
                      <span className="text-muted-foreground">Max Particles</span>
                      <Input
                        type="number"
                        className="w-24"
                        min={100}
                        max={4000}
                        value={numOpt(effect.options, 'maxParticles', 2800)}
                        onChange={(e) =>
                          updateEffectOption(
                            effect,
                            'maxParticles',
                            Math.max(100, Number(e.target.value) || 2800),
                          )
                        }
                      />
                    </label>
                  )}
                  {effect.pluginType === 'metro-track-snow' && (
                    <label className="flex items-center gap-2">
                      <span className="text-muted-foreground">Window (m)</span>
                      <Input
                        type="number"
                        className="w-24"
                        min={80}
                        max={400}
                        value={numOpt(effect.options, 'windowMeters', 220)}
                        onChange={(e) =>
                          updateEffectOption(
                            effect,
                            'windowMeters',
                            Math.max(80, Number(e.target.value) || 220),
                          )
                        }
                      />
                    </label>
                  )}
                </div>
              )
            })}
          </div>
        </section>
      )}
    </div>
  )
}
