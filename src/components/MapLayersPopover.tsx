import type { ReactNode } from 'react'
import { Box, Map as MapIcon, Satellite, Tag, TrainFront, X } from 'lucide-react'
import type { MapLayerPreset } from '../core/map-style'
import { Popover, PopoverContent, PopoverTrigger } from './ui/popover'
import { Switch } from './ui/switch'

type Props = {
  open: boolean
  onOpenChange: (open: boolean) => void
  trigger: ReactNode
  preset: MapLayerPreset
  satelliteAvailable: boolean
  show3DBuildings: boolean
  showLabels: boolean
  onPresetChange: (preset: MapLayerPreset) => void
  onToggle3DBuildings: () => void
  onToggleLabels: () => void
}

const PRESET_OPTIONS: {
  id: MapLayerPreset
  label: string
  description: string
  Icon: typeof MapIcon
}[] = [
  {
    id: 'explore',
    label: 'Explore',
    description: 'Roads, parks & 3D city',
    Icon: MapIcon,
  },
  {
    id: 'transit',
    label: 'Transit',
    description: 'Muted basemap for lines',
    Icon: TrainFront,
  },
  {
    id: 'satellite',
    label: 'Satellite',
    description: 'Aerial imagery & labels',
    Icon: Satellite,
  },
]

export function MapLayersPopover({
  open,
  onOpenChange,
  trigger,
  preset,
  satelliteAvailable,
  show3DBuildings,
  showLabels,
  onPresetChange,
  onToggle3DBuildings,
  onToggleLabels,
}: Props) {
  return (
    <Popover open={open} onOpenChange={onOpenChange}>
      <PopoverTrigger asChild>{trigger}</PopoverTrigger>
      <PopoverContent
        side="left"
        align="end"
        sideOffset={10}
        collisionPadding={12}
        className="map-layers-popover-content"
        aria-label="Map layers and display options"
      >
        <div className="map-layers-head">
          <span>Map layers</span>
          <button
            type="button"
            className="map-layers-close"
            onClick={() => onOpenChange(false)}
            aria-label="Close map layers"
          >
            <X size={14} />
          </button>
        </div>

        <div className="map-layers-presets" role="radiogroup" aria-label="Map style">
          {PRESET_OPTIONS.map(({ id, label, description, Icon }) => {
            const disabled = id === 'satellite' && !satelliteAvailable
            const selected = preset === id
            return (
              <button
                key={id}
                type="button"
                role="radio"
                aria-checked={selected}
                disabled={disabled}
                className={`map-layer-tile${selected ? ' is-selected' : ''}`}
                onClick={() => onPresetChange(id)}
                title={disabled ? 'Satellite imagery is not configured for this build' : description}
              >
                <span className={`map-layer-swatch swatch-${id}`} aria-hidden="true">
                  <Icon size={16} strokeWidth={1.9} />
                </span>
                <strong>{label}</strong>
              </button>
            )
          })}
        </div>

        <div className="map-layers-divider" />

        <div className="map-layers-toggles">
          <label className={`map-layer-toggle${preset === 'satellite' ? ' is-disabled' : ''}`}>
            <span className="map-layer-toggle-icon" aria-hidden="true">
              <Box size={15} strokeWidth={1.9} />
            </span>
            <span className="map-layer-toggle-copy">
              <strong>3D buildings</strong>
              <small>Extruded heights at street zoom</small>
            </span>
            <Switch
              checked={show3DBuildings && preset !== 'satellite'}
              disabled={preset === 'satellite'}
              onCheckedChange={() => onToggle3DBuildings()}
              aria-label="Toggle 3D buildings"
            />
          </label>

          <label className="map-layer-toggle">
            <span className="map-layer-toggle-icon" aria-hidden="true">
              <Tag size={15} strokeWidth={1.9} />
            </span>
            <span className="map-layer-toggle-copy">
              <strong>Map labels</strong>
              <small>Roads, areas & landmarks</small>
            </span>
            <Switch
              checked={showLabels}
              onCheckedChange={() => onToggleLabels()}
              aria-label="Toggle map labels"
            />
          </label>
        </div>
      </PopoverContent>
    </Popover>
  )
}
