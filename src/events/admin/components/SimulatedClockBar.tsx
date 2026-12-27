import { useMemo } from 'react'
import { Clock3, RotateCcw } from 'lucide-react'
import { Button } from '../../../components/ui/button'
import { Input } from '../../../components/ui/input'
import { Slider } from '../../../components/ui/slider'
import { Badge } from '../../../components/ui/badge'
import type { EventConfiguration, EventId } from '../../engine/event.types.ts'
import type { EventOverride, EventOverrideMap } from '../../scheduling/event-scheduler.ts'
import {
  COMMON_TIMEZONES,
  formatInTimezone,
  localDateTimeToUtcMs,
  utcMsToLocalDateTime,
} from '../configuration/timezone-options.ts'
import {
  PREVIEW_CLOCK_PRESETS,
  sampleSeasonalTimeline,
} from '../preview/preview-runtime.ts'

export type SimulatedClockBarProps = {
  events: readonly EventConfiguration[]
  simulatedNowMs: number
  isClockSimulated: boolean
  timezone: string
  simulateAuto: boolean
  overrides: EventOverrideMap
  onTimeChange: (ms: number) => void
  onTimezoneChange: (tz: string) => void
  onSimulateAutoChange: (next: boolean) => void
  onOverrideChange: (eventId: EventId, value: EventOverride | undefined) => void
  onResetClock: () => void
}

// 40-day seasonal scrubber window: 2026-12-10 -> 2027-01-19 (covers Christmas + New Year + cross-year)
const SCRUB_START_MS = Date.parse('2026-12-10T06:30:00Z') // 12:00 IST
const SCRUB_DAYS = 40
const DAY_MS = 86_400_000

export function SimulatedClockBar({
  events,
  simulatedNowMs,
  isClockSimulated,
  timezone,
  simulateAuto,
  overrides,
  onTimeChange,
  onTimezoneChange,
  onSimulateAutoChange,
  onOverrideChange,
  onResetClock,
}: SimulatedClockBarProps) {
  const localParts = useMemo(
    () => utcMsToLocalDateTime(simulatedNowMs, timezone),
    [simulatedNowMs, timezone],
  )

  const timelineSamples = useMemo(
    () =>
      sampleSeasonalTimeline(events, SCRUB_START_MS, SCRUB_DAYS, {
        overrides,
        simulateAuto,
      }),
    [events, overrides, simulateAuto],
  )

  const scrubHoursMax = (SCRUB_DAYS - 1) * 24
  const currentScrubHour = Math.max(
    0,
    Math.min(scrubHoursMax, Math.round((simulatedNowMs - SCRUB_START_MS) / 3_600_000)),
  )

  const handleDateTimeChange = (nextDate: string, nextTime: string) => {
    const ms = localDateTimeToUtcMs(nextDate, nextTime, timezone)
    if (ms !== undefined) onTimeChange(ms)
  }

  return (
    <div className="space-y-4 rounded-xl border bg-card p-4 shadow-xs">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <Clock3 size={16} className="text-primary" />
          <h3 className="text-sm font-semibold">Simulated Clock & Timezone</h3>
          <Badge variant={isClockSimulated ? 'default' : 'outline'}>
            {isClockSimulated ? 'Simulated' : 'System Time'}
          </Badge>
        </div>
        <Button
          type="button"
          size="xs"
          variant="outline"
          onClick={onResetClock}
        >
          <RotateCcw size={13} />
          Reset to System Time
        </Button>
      </div>

      {/* Date, time, timezone & mode */}
      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        <label className="space-y-1 text-xs">
          <span className="font-medium text-muted-foreground">Simulated Date</span>
          <Input
            type="date"
            aria-label="Simulated date"
            value={localParts.date}
            onChange={(e) => handleDateTimeChange(e.target.value, localParts.time)}
          />
        </label>
        <label className="space-y-1 text-xs">
          <span className="font-medium text-muted-foreground">Simulated Time</span>
          <Input
            type="time"
            aria-label="Simulated time"
            value={localParts.time}
            onChange={(e) => handleDateTimeChange(localParts.date, e.target.value)}
          />
        </label>
        <label className="space-y-1 text-xs">
          <span className="font-medium text-muted-foreground">Display Timezone</span>
          <select
            aria-label="Simulated timezone"
            className="h-9 w-full rounded-md border border-input bg-transparent px-2.5 text-xs shadow-xs outline-none focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/50 dark:bg-input/30"
            value={timezone}
            onChange={(e) => onTimezoneChange(e.target.value)}
          >
            {COMMON_TIMEZONES.map((tz) => (
              <option key={tz.id} value={tz.id}>
                {tz.label}
              </option>
            ))}
          </select>
        </label>
        <label className="flex items-center gap-2 self-end rounded-md border px-3 h-9 text-xs cursor-pointer">
          <input
            type="checkbox"
            checked={simulateAuto}
            onChange={(e) => onSimulateAutoChange(e.target.checked)}
            className="accent-primary"
          />
          <span>Preview automatic windows</span>
        </label>
      </div>

      {/* Quick jump presets */}
      <div className="flex flex-wrap gap-1.5">
        {PREVIEW_CLOCK_PRESETS.map((preset) => {
          const presetMs = Date.parse(preset.iso)
          const isClose = Math.abs(simulatedNowMs - presetMs) < 60_000
          return (
            <Button
              key={preset.id}
              type="button"
              size="xs"
              variant={isClose ? 'default' : 'outline'}
              title={preset.description}
              onClick={() => onTimeChange(presetMs)}
            >
              {preset.label}
            </Button>
          )
        })}
      </div>

      {/* Clock scrubber with color-coded active event bands */}
      <div className="space-y-2">
        <div className="flex items-center justify-between text-[11px] text-muted-foreground">
          <span>Dec 10, 2026</span>
          <span className="font-mono text-foreground">
            {formatInTimezone(simulatedNowMs, timezone)}
          </span>
          <span>Jan 18, 2027</span>
        </div>

        {/* Visual band strip showing active events & overlaps */}
        <div
          aria-hidden="true"
          className="flex h-3 w-full overflow-hidden rounded-full border bg-muted/60"
        >
          {timelineSamples.map((sample) => {
            const hasConflict = sample.suppressedEventIds.length > 0
            const active = sample.activeEventIds[0]
            let colorClass = 'bg-transparent'
            if (hasConflict) colorClass = 'bg-amber-500'
            else if (active === 'christmas') colorClass = 'bg-[#b3262e]'
            else if (active === 'new-year') colorClass = 'bg-[#d97706]'
            else if (active) colorClass = 'bg-primary'
            return (
              <button
                key={sample.dayOfYear}
                type="button"
                tabIndex={-1}
                onClick={() => onTimeChange(SCRUB_START_MS + sample.dayOfYear * DAY_MS)}
                className={`h-full flex-1 border-r border-background/20 last:border-r-0 transition-opacity hover:opacity-80 ${colorClass}`}
                title={`${new Date(sample.timestampMs).toISOString().slice(0, 10)}: ${
                  sample.activeEventIds.join(', ') || 'idle'
                }${hasConflict ? ' (conflict)' : ''}`}
              />
            )
          })}
        </div>

        <Slider
          aria-label="Seasonal clock scrubber"
          min={0}
          max={scrubHoursMax}
          step={1}
          value={[currentScrubHour]}
          onValueChange={(values) => {
            const hours = values[0] ?? 0
            onTimeChange(SCRUB_START_MS + hours * 3_600_000)
          }}
        />
        <div className="flex flex-wrap items-center gap-3 text-[10px] text-muted-foreground">
          <span className="inline-flex items-center gap-1">
            <span className="size-2 rounded-full bg-[#b3262e]" /> Christmas
          </span>
          <span className="inline-flex items-center gap-1">
            <span className="size-2 rounded-full bg-[#d97706]" /> New Year
          </span>
          <span className="inline-flex items-center gap-1">
            <span className="size-2 rounded-full bg-primary" /> Other Event
          </span>
          <span className="inline-flex items-center gap-1">
            <span className="size-2 rounded-full bg-amber-500" /> Exclusive-group conflict
          </span>
        </div>
      </div>

      {/* Per-event in-memory preview overrides */}
      <div className="flex flex-wrap items-center gap-2 border-t pt-3">
        <span className="text-[11px] font-medium text-muted-foreground">
          In-memory overrides:
        </span>
        {events.map((event) => {
          const current = overrides[event.id] ?? 'auto'
          return (
            <div
              key={event.id}
              className="flex items-center gap-1 rounded-md border px-2 py-1 text-[11px]"
            >
              <span className="font-medium">{event.id}</span>
              <select
                aria-label={`Preview override for ${event.id}`}
                value={current}
                onChange={(e) => {
                  const val = e.target.value
                  onOverrideChange(event.id, val === 'auto' ? undefined : (val as EventOverride))
                }}
                className="bg-transparent text-[11px] outline-none"
              >
                <option value="auto">Schedule</option>
                <option value="on">Force ON</option>
                <option value="off">Force OFF</option>
              </select>
            </div>
          )
        })}
      </div>
    </div>
  )
}
