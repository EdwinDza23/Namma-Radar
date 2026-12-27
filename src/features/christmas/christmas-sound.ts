import { useCallback, useEffect, useRef, useState } from 'react'
import {
  createAudioPlaylistController,
  type AudioPlaylistController,
} from '../../events/plugins/audio-playlist.plugin.ts'

const VOLUME = 0.5
const FADE_IN_MS = 1_200

export type ChristmasSong = { title: string; src: string }

/** Public domain recordings; see DATA-SOURCES.md for performers and originals. */
export const CHRISTMAS_SONGS: readonly ChristmasSong[] = [
  { title: 'Jingle Bells', src: '/audio/christmas/jingle-bells.mp3' },
  {
    title: 'We Wish You a Merry Christmas',
    src: '/audio/christmas/we-wish-you-a-merry-christmas.mp3',
  },
  { title: 'Joy to the World', src: '/audio/christmas/joy-to-the-world.mp3' },
]

export function nextChristmasSongIndex(index: number): number {
  return (index + 1) % CHRISTMAS_SONGS.length
}

export type ChristmasSound = {
  playing: boolean
  /** The browser refused to play after the user asked for sound. */
  blocked: boolean
  songTitle: string
  play: () => void
  toggle: () => void
  next: () => void
}

/**
 * Christmas playlist powered by the reusable `audio-playlist` plugin controller.
 * Nothing is downloaded or played until a click asks for it; it stops with Christmas Mode,
 * pauses while the tab is hidden, and removes all listeners on unmount.
 */
export function useChristmasSound(enabled: boolean): ChristmasSound {
  const controllerRef = useRef<AudioPlaylistController | undefined>(undefined)
  const [state, setState] = useState({
    playing: false,
    blocked: false,
    songTitle: CHRISTMAS_SONGS[0]!.title,
  })

  useEffect(() => {
    const controller = createAudioPlaylistController({
      tracks: CHRISTMAS_SONGS.map((song, index) => ({
        id: `christmas-track-${index}`,
        title: song.title,
        src: song.src,
      })),
      volume: VOLUME,
      muted: false,
      fadeInMs: FADE_IN_MS,
      loop: true,
    })
    controllerRef.current = controller
    const unsubscribe = controller.subscribe((next) => {
      setState({
        playing: next.playing,
        blocked: next.blocked,
        songTitle: next.track?.title ?? CHRISTMAS_SONGS[0]!.title,
      })
    })
    return () => {
      unsubscribe()
      controller.dispose()
      controllerRef.current = undefined
    }
  }, [])

  useEffect(() => {
    if (!enabled) controllerRef.current?.stop()
  }, [enabled])

  const play = useCallback(() => {
    controllerRef.current?.play()
  }, [])

  const toggle = useCallback(() => {
    controllerRef.current?.toggle()
  }, [])

  const next = useCallback(() => {
    controllerRef.current?.next()
  }, [])

  return { ...state, play, toggle, next }
}
