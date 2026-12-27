import { useEffect, useRef, useState } from 'react'
import { ExternalLink, X } from 'lucide-react'
import { AnimatePresence, motion, useReducedMotion } from 'motion/react'
import { isSafeActionUrl } from '../ecosystem/event-pack.ts'
import {
  createGreetingBannerController,
  type GreetingBannerController,
} from '../plugins/greeting-banner.plugin.ts'
import { EventIcon } from './event-icon.tsx'

export type EventGreetingProps = {
  eventId: string
  active: boolean
  title: string
  subtitle?: string
  icon?: string
  badgeLabel?: string
  ctaLabel?: string
  ctaUrl?: string
  storageKey?: string
  dismissAriaLabel?: string
  /** Called after dismissal so the host can move focus off the removed button. */
  onDismiss: () => void
}

/**
 * Reusable seasonal/campaign/mobility greeting strip powered by `createGreetingBannerController()`.
 * Preserves `.christmas-greeting` / `.christmas-greeting-strip` markup for Christmas Mode
 * while theming New Year and any custom ecosystem event dynamically via `--event-accent`.
 */
export default function EventGreeting({
  eventId,
  active,
  title,
  subtitle,
  icon,
  badgeLabel,
  ctaLabel,
  ctaUrl,
  storageKey,
  dismissAriaLabel,
  onDismiss,
}: EventGreetingProps) {
  const reducedMotion = useReducedMotion()
  const controllerRef = useRef<GreetingBannerController | undefined>(undefined)
  const [visible, setVisible] = useState(false)

  useEffect(() => {
    const controller = createGreetingBannerController({
      title,
      description: subtitle,
      icon,
      storageKey,
      resetOnDeactivate: true,
    })
    controllerRef.current = controller
    const unsubscribe = controller.subscribe((state) => setVisible(state.visible))
    if (active) controller.show()
    return () => {
      unsubscribe()
      controller.dispose()
      controllerRef.current = undefined
    }
  }, [eventId, title, subtitle, icon, storageKey])

  useEffect(() => {
    const controller = controllerRef.current
    if (!controller) return
    if (active) controller.show()
    else controller.hide()
  }, [active])

  const isChristmas = eventId === 'christmas'
  const outerClass = isChristmas ? 'christmas-greeting' : `event-greeting event-greeting-${eventId}`
  const stripClass = isChristmas
    ? 'christmas-greeting-strip'
    : `event-greeting-strip event-greeting-strip-${eventId}`

  return (
    <AnimatePresence>
      {visible && (
        <motion.div
          className={outerClass}
          data-event-greeting={eventId}
          initial={{ height: 0, opacity: 0 }}
          animate={{ height: 'auto', opacity: 1 }}
          exit={{ height: 0, opacity: 0 }}
          transition={{ duration: reducedMotion ? 0 : 0.28, ease: 'easeOut' }}
        >
          <div className={stripClass}>
            <EventIcon eventId={eventId} icon={icon} size={17} />
            <p>
              <strong>
                {badgeLabel && <span className="event-greeting-badge">{badgeLabel}</span>}
                {title}
              </strong>
              {subtitle && <small>{subtitle}</small>}
              {ctaLabel && ctaUrl && isSafeActionUrl(ctaUrl) && (
                <a
                  className="event-greeting-cta"
                  href={ctaUrl}
                  target={ctaUrl.startsWith('/') ? undefined : '_blank'}
                  rel={ctaUrl.startsWith('/') ? undefined : 'noopener noreferrer'}
                >
                  {ctaLabel}
                  {!ctaUrl.startsWith('/') && <ExternalLink size={11} aria-hidden="true" />}
                </a>
              )}
            </p>
            <button
              type="button"
              aria-label={dismissAriaLabel ?? `Dismiss ${title} greeting`}
              onClick={() => {
                controllerRef.current?.dismiss()
                onDismiss()
              }}
            >
              <X size={15} />
            </button>
          </div>
        </motion.div>
      )}
    </AnimatePresence>
  )
}
