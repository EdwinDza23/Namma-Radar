import { useState } from 'react'
import { BusFront, Check, ChevronDown, Clock, MapPin, TrainFront } from 'lucide-react'
import { useCity } from './CityProvider.tsx'
import { Popover, PopoverContent, PopoverTrigger } from '../components/ui/popover.tsx'
import type { City, TransitMode } from '../cities/index.ts'

function formatModeLabel(mode: TransitMode): string {
  switch (mode) {
    case 'bus':
      return 'Bus'
    case 'metro':
      return 'Metro'
    case 'suburban_rail':
      return 'Rail'
    case 'brts':
      return 'BRTS'
    case 'tram':
      return 'Tram'
    case 'ferry':
      return 'Ferry'
  }
}

function getCityBadge(city: City): { label: string; tone: 'live' | 'static' | 'planned' } {
  if (city.status === 'planned') return { label: 'Coming soon', tone: 'planned' }
  if (city.features.hasLiveBusTracking && city.availability.busRealtime === 'live') {
    return { label: 'Live', tone: 'live' }
  }
  return { label: 'Static preview', tone: 'static' }
}

export function CitySwitcher() {
  const { city: activeCity, cities, selectCity } = useCity()
  const [open, setOpen] = useState(false)

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <button
          type="button"
          className="city-tag city-switcher-trigger"
          aria-label={`Active city: ${activeCity.name}. Change city`}
          aria-expanded={open}
          aria-haspopup="listbox"
        >
          <span>{activeCity.branding.cityTag}</span>
          <ChevronDown size={12} strokeWidth={2.5} aria-hidden="true" />
        </button>
      </PopoverTrigger>
      <PopoverContent
        align="start"
        sideOffset={8}
        className="city-switcher-popover"
        aria-label="Select city"
      >
        <div className="city-switcher-header">
          <MapPin size={14} aria-hidden="true" />
          <span>Choose city</span>
        </div>
        <div className="city-switcher-list" role="listbox" aria-label="Available cities">
          {cities.map((candidate) => {
            const isActive = candidate.id === activeCity.id
            const isPlanned = candidate.status === 'planned'
            const badge = getCityBadge(candidate)
            return (
              <button
                key={candidate.id}
                type="button"
                role="option"
                aria-selected={isActive}
                aria-disabled={isPlanned}
                disabled={isPlanned}
                className={`city-switcher-option${isActive ? ' is-active' : ''}${isPlanned ? ' is-planned' : ''}`}
                onClick={() => {
                  if (isPlanned) return
                  selectCity(candidate.id)
                  setOpen(false)
                }}
              >
                <span className="city-switcher-option-main">
                  <span className="city-switcher-name-row">
                    <strong>{candidate.name}</strong>
                    <span className={`city-switcher-badge is-${badge.tone}`}>
                      {isPlanned && <Clock size={10} aria-hidden="true" />}
                      {badge.label}
                    </span>
                  </span>
                  <span className="city-switcher-modes">
                    {candidate.enabledModes.map((mode) => (
                      <span key={mode} className="city-switcher-mode-pill">
                        {mode === 'bus' ? (
                          <BusFront size={11} aria-hidden="true" />
                        ) : mode === 'metro' ? (
                          <TrainFront size={11} aria-hidden="true" />
                        ) : null}
                        {formatModeLabel(mode)}
                      </span>
                    ))}
                    <span className="city-switcher-state">{candidate.state}</span>
                  </span>
                  {candidate.statusNote && (
                    <span className="city-switcher-note">{candidate.statusNote}</span>
                  )}
                </span>
                <span className="city-switcher-check" aria-hidden="true">
                  {isActive ? <Check size={16} strokeWidth={2.5} /> : null}
                </span>
              </button>
            )
          })}
        </div>
      </PopoverContent>
    </Popover>
  )
}
