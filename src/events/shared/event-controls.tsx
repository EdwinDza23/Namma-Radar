import type { KeyboardEvent } from 'react'
import { SkipForward, Volume2, VolumeX } from 'lucide-react'
import { Button } from '../../components/ui/button'
import type { EventConfiguration, EventId } from '../engine/event.types.ts'
import { EventIcon } from './event-icon.tsx'
import type { EventStudioSound } from './use-event-studio.ts'

export type EventControlsProps = {
  events: readonly EventConfiguration[]
  activeEventId: EventId | undefined
  onToggleEvent: (eventId: EventId) => void
  sound: EventStudioSound
  variant: 'outline' | 'ghost'
  buttonClassName: string
}

/** The 3D ride binds Space to play/pause on `window`; keep it on the focused button instead. */
function keepSpace(event: KeyboardEvent) {
  if (event.code === 'Space') event.nativeEvent.stopPropagation()
}

function resolveEventControlIcon(event: EventConfiguration): unknown {
  if (typeof event.settings.icon === 'string') return event.settings.icon
  const greeting = event.effects.find((e) => e.pluginType === 'ui-greeting-banner')
  if (typeof greeting?.options?.icon === 'string') return greeting.options.icon
  return undefined
}

/**
 * Toolbar controls for registered seasonal events plus audio playback controls when the
 * active event ships an enabled playlist.
 */
export function EventControls({
  events,
  activeEventId,
  onToggleEvent,
  sound,
  variant,
  buttonClassName,
}: EventControlsProps) {
  const activeEvent = events.find((event) => event.id === activeEventId)
  const hasSound = Boolean(activeEvent?.sound.enabled && activeEvent.sound.tracks.length > 0)
  const musicLabel =
    typeof activeEvent?.settings.musicAriaLabel === 'string'
      ? activeEvent.settings.musicAriaLabel
      : `${activeEvent?.name ?? 'Event'} music`
  const nextLabel =
    typeof activeEvent?.settings.nextSongAriaLabel === 'string'
      ? activeEvent.settings.nextSongAriaLabel
      : `Next ${activeEvent?.name ?? 'event'} song`
  const soundTitle = sound.blocked
    ? 'Your browser blocked the music. Try again.'
    : sound.playing
      ? `Mute ${musicLabel} (playing ${sound.songTitle})`
      : `Play ${musicLabel}`

  return (
    <>
      {events.map((event) => {
        const enabled = event.id === activeEventId
        const isChristmas = event.id === 'christmas'
        const toggleLabel =
          typeof event.settings.toggleAriaLabel === 'string'
            ? event.settings.toggleAriaLabel
            : event.name
        const cls = isChristmas
          ? `${buttonClassName} christmas-button`
          : `${buttonClassName} event-button event-button-${event.id}`
        return (
          <Button
            key={event.id}
            variant={variant}
            size="icon"
            className={cls}
            onClick={() => onToggleEvent(event.id)}
            onKeyDown={keepSpace}
            aria-label={toggleLabel}
            aria-pressed={enabled}
            title={enabled ? `Turn off ${toggleLabel}` : `Turn on ${toggleLabel}`}
          >
            <EventIcon eventId={event.id} icon={resolveEventControlIcon(event)} size={16} />
          </Button>
        )
      })}
      {hasSound && (
        <>
          <Button
            variant={variant}
            size="icon"
            className={`${buttonClassName} christmas-button`}
            onClick={sound.toggle}
            onKeyDown={keepSpace}
            aria-label={musicLabel}
            aria-pressed={sound.playing}
            title={soundTitle}
          >
            {sound.playing ? <Volume2 size={16} /> : <VolumeX size={16} />}
          </Button>
          {sound.playing && (
            <Button
              variant={variant}
              size="icon"
              className={`${buttonClassName} christmas-button`}
              onClick={sound.next}
              onKeyDown={keepSpace}
              aria-label={nextLabel}
              title={nextLabel}
            >
              <SkipForward size={16} />
            </Button>
          )}
          <span role="status" className="sr-only">
            {sound.blocked ? soundTitle : sound.playing ? `Playing ${sound.songTitle}` : ''}
          </span>
        </>
      )}
    </>
  )
}
