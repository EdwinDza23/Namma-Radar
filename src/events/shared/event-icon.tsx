import {
  Award,
  Bike,
  Bus,
  Calendar,
  CloudRain,
  Compass,
  Flag,
  Flame,
  Gift,
  Heart,
  Leaf,
  MapPin,
  Megaphone,
  Music,
  PartyPopper,
  Snowflake,
  Sparkles,
  Star,
  Sun,
  TrainFront,
  TreePine,
  Trophy,
  Zap,
  type LucideIcon,
} from 'lucide-react'
import { resolveEventIconId, type EventIconId } from '../ecosystem/event-icon-registry.ts'

const ICON_MAP: Record<EventIconId, LucideIcon> = {
  sparkles: Sparkles,
  'tree-pine': TreePine,
  snowflake: Snowflake,
  flame: Flame,
  sun: Sun,
  'cloud-rain': CloudRain,
  music: Music,
  flag: Flag,
  heart: Heart,
  'train-front': TrainFront,
  bus: Bus,
  bike: Bike,
  trophy: Trophy,
  megaphone: Megaphone,
  star: Star,
  zap: Zap,
  'map-pin': MapPin,
  compass: Compass,
  gift: Gift,
  'party-popper': PartyPopper,
  award: Award,
  leaf: Leaf,
  calendar: Calendar,
}

export type EventIconProps = {
  icon?: unknown
  eventId?: string
  size?: number
  className?: string
  'aria-hidden'?: boolean
}

/**
 * Shared declarative icon component driven by `EventIconId`.
 * Removes hardcoded `eventId === 'christmas'` icon switches from controls, greetings, and Admin UI.
 */
export function EventIcon({
  icon,
  eventId = '',
  size = 16,
  className,
  'aria-hidden': ariaHidden = true,
}: EventIconProps) {
  const resolved = resolveEventIconId(eventId, icon)
  const Icon = ICON_MAP[resolved]
  return <Icon size={size} className={className} aria-hidden={ariaHidden} />
}
