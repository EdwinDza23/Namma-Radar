import { useEffect, useRef, useState } from 'react'
import {
  AlertCircle,
  Archive,
  CalendarClock,
  CheckCircle2,
  Eye,
  FileJson,
  LayoutDashboard,
  LayoutGrid,
  Play,
  Plus,
  PowerOff,
  RotateCcw,
  Settings2,
  ShieldCheck,
  Sparkles,
  Wand2,
  X,
} from 'lucide-react'
import { Badge } from '../../../components/ui/badge'
import { Button } from '../../../components/ui/button'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '../../../components/ui/card'
import type { EventConfiguration } from '../../engine/event.types.ts'
import { isProtectedEventId } from '../../ecosystem/event-extensions.ts'
import { EventIcon } from '../../shared/event-icon.tsx'
import { formatInTimezone } from '../configuration/timezone-options.ts'
import { EffectsConfigPanel } from '../components/EffectsConfigPanel.tsx'
import { EventEditorForm } from '../components/EventEditorForm.tsx'
import { ImportExportPanel } from '../components/ImportExportPanel.tsx'
import { SimulatedClockBar } from '../components/SimulatedClockBar.tsx'
import {
  ActivationModeBadge,
  EventStatusBadge,
} from '../components/StatusBadge.tsx'
import { TemplatesGallery } from '../components/TemplatesGallery.tsx'
import { ValidationPanel } from '../components/ValidationPanel.tsx'
import {
  useEventsAdmin,
  type AdminSection,
} from '../hooks/use-events-admin.ts'
import { LivePreviewStage } from '../preview/LivePreviewStage.tsx'

export type EventsAdminDashboardProps = {
  open: boolean
  onClose: () => void
  initialEvents?: readonly EventConfiguration[]
  initialSection?: AdminSection
}

const NAV_ITEMS: readonly { id: AdminSection; label: string; icon: typeof LayoutDashboard }[] = [
  { id: 'overview', label: 'Overview', icon: LayoutDashboard },
  { id: 'templates', label: 'Templates', icon: LayoutGrid },
  { id: 'editor', label: 'Editor', icon: Settings2 },
  { id: 'preview', label: 'Live Preview', icon: Eye },
  { id: 'effects', label: 'Effects', icon: Wand2 },
  { id: 'validation', label: 'Validation', icon: ShieldCheck },
  { id: 'export', label: 'Import / Export', icon: FileJson },
]

function EventCardIcon({ event }: { event: EventConfiguration }) {
  const greeting = event.effects.find((e) => e.pluginType === 'ui-greeting-banner')
  const icon =
    typeof event.settings.icon === 'string'
      ? event.settings.icon
      : typeof greeting?.options?.icon === 'string'
        ? greeting.options.icon
        : undefined
  const accent =
    event.theme.tokens?.['--event-accent'] ??
    event.theme.tokens?.['--festive-berry'] ??
    event.theme.tokens?.['--festive-gold'] ??
    '#d97706'
  return (
    <span style={{ color: accent }}>
      <EventIcon eventId={event.id} icon={icon} size={18} />
    </span>
  )
}

/**
 * Centralized client-side Admin Dashboard for the Namma Radar Events Studio.
 *
 * Isolation guarantees:
 * - Edits operate on a deep-cloned draft catalog; `events.json` singleton is never mutated.
 * - Live Preview uses its own isolated `EventRegistry`, `EventManager`, and simulated clock.
 * - User preferences (`bmtcradar-christmas`, `namma-radar-events-state`) are never overwritten.
 */
export default function EventsAdminDashboard({
  open,
  onClose,
  initialEvents,
  initialSection,
}: EventsAdminDashboardProps) {
  const admin = useEventsAdmin({ initialEvents })
  const [sidebarOpen, setSidebarOpen] = useState(true)
  const closeButtonRef = useRef<HTMLButtonElement | null>(null)
  const returnFocusRef = useRef<HTMLElement | null>(null)

  useEffect(() => {
    if (initialSection) admin.setSection(initialSection)
  }, [initialSection])

  // Move focus into the dialog when opened and restore it to the opener on close.
  useEffect(() => {
    if (!open) return
    returnFocusRef.current =
      document.activeElement instanceof HTMLElement ? document.activeElement : null
    closeButtonRef.current?.focus()
    return () => {
      returnFocusRef.current?.focus()
      returnFocusRef.current = null
    }
  }, [open])

  // Close with Escape key while open.
  useEffect(() => {
    if (!open) return
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onClose()
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [open, onClose])

  if (!open) return null

  const { selectedEvent } = admin
  const selectedEventIssues = selectedEvent
    ? (admin.analysis.issuesByEventId.get(selectedEvent.id) ?? [])
    : []

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="Namma Radar Events Studio Admin Dashboard"
      data-events-admin="true"
      className="fixed inset-0 z-[100] flex bg-background text-foreground"
    >
      {/* Left Navigation Sidebar */}
      <aside
        className={`${
          sidebarOpen ? 'flex' : 'hidden'
        } w-60 shrink-0 flex-col border-r bg-card md:flex`}
      >
        <div className="flex h-16 items-center justify-between border-b px-4">
          <div className="flex items-center gap-2.5 min-w-0">
            <span className="grid size-8 shrink-0 place-items-center rounded-lg bg-primary text-primary-foreground shadow-sm">
              <Sparkles size={16} />
            </span>
            <div className="min-w-0">
              <p className="truncate text-sm font-bold leading-tight">Events Studio</p>
              <p className="truncate text-[10px] text-muted-foreground">Ecosystem Console · Phase 6</p>
            </div>
          </div>
        </div>

        <nav aria-label="Events Studio sections" className="flex-1 space-y-1 p-3 overflow-y-auto">
          {NAV_ITEMS.map(({ id, label, icon: Icon }) => {
            const active = admin.section === id
            return (
              <button
                key={id}
                type="button"
                aria-current={active ? 'page' : undefined}
                onClick={() => admin.setSection(id)}
                className={`flex w-full items-center justify-between rounded-lg px-3 py-2 text-xs font-medium transition-colors ${
                  active
                    ? 'bg-primary text-primary-foreground shadow-xs'
                    : 'text-muted-foreground hover:bg-accent hover:text-foreground'
                }`}
              >
                <span className="flex items-center gap-2.5">
                  <Icon size={15} />
                  {label}
                </span>
                {id === 'validation' && admin.analysis.errorCount > 0 && (
                  <Badge variant="destructive" className="h-4 px-1.5 text-[10px]">
                    {admin.analysis.errorCount}
                  </Badge>
                )}
                {id === 'validation' &&
                  admin.analysis.errorCount === 0 &&
                  admin.analysis.warningCount > 0 && (
                    <Badge variant="secondary" className="h-4 px-1.5 text-[10px]">
                      {admin.analysis.warningCount}
                    </Badge>
                  )}
              </button>
            )
          })}

          <div className="pt-4 mt-4 border-t space-y-1.5">
            <p className="px-3 text-[10px] font-semibold uppercase tracking-wider text-muted-foreground">
              Events ({admin.events.length})
            </p>
            {admin.events.map((event) => {
              const isSelected = selectedEvent?.id === event.id
              const isActivePreview = admin.previewSchedule?.activeEventIds.includes(event.id)
              return (
                <button
                  key={event.id}
                  type="button"
                  onClick={() => {
                    admin.setSelectedEventId(event.id)
                    if (admin.section === 'overview' || admin.section === 'export') {
                      admin.setSection('editor')
                    }
                  }}
                  className={`flex w-full items-center justify-between rounded-lg px-3 py-1.5 text-left text-xs transition-colors ${
                    isSelected
                      ? 'bg-accent text-accent-foreground font-medium'
                      : 'text-muted-foreground hover:bg-accent/50'
                  }`}
                >
                  <span className="flex items-center gap-2 truncate">
                    <span
                      className={`size-2 shrink-0 rounded-full ${
                        isActivePreview
                          ? 'bg-emerald-500'
                          : event.status === 'disabled' || event.status === 'archived'
                            ? 'bg-rose-400'
                            : 'bg-sky-400'
                      }`}
                    />
                    <span className="truncate">{event.name}</span>
                  </span>
                </button>
              )
            })}
            <Button
              type="button"
              size="xs"
              variant="outline"
              className="mt-2 w-full justify-start"
              onClick={admin.addCustomEvent}
            >
              <Plus size={13} />
              New Draft Event
            </Button>
          </div>
        </nav>

        <div className="border-t p-3 space-y-2 text-[11px] text-muted-foreground">
          <div className="flex items-center justify-between">
            <span>Mode</span>
            <Badge variant="outline" className="text-[10px]">
              Client-Side · Static
            </Badge>
          </div>
          <p className="leading-snug">
            Edits remain in memory until exported as <code>events.json</code>.
          </p>
        </div>
      </aside>

      {/* Main Content Area */}
      <div className="flex min-w-0 flex-1 flex-col">
        {/* Top Header */}
        <header className="flex h-16 shrink-0 items-center justify-between gap-3 border-b bg-card/80 px-4 backdrop-blur md:px-6">
          <div className="flex items-center gap-2.5 min-w-0">
            <Button
              type="button"
              size="icon-sm"
              variant="outline"
              className="md:hidden"
              aria-label="Toggle Events Studio navigation"
              onClick={() => setSidebarOpen((prev) => !prev)}
            >
              <LayoutDashboard size={15} />
            </Button>
            <h1 className="truncate text-sm font-bold sm:text-base">
              {NAV_ITEMS.find((n) => n.id === admin.section)?.label ?? 'Overview'}
            </h1>
            {admin.isDirty && (
              <Badge variant="secondary" className="hidden sm:inline-flex">
                Unsaved draft
              </Badge>
            )}
            {admin.analysis.canExport ? (
              <Badge
                variant="outline"
                className="hidden sm:inline-flex border-emerald-600/30 bg-emerald-600/10 text-emerald-700 dark:text-emerald-300"
              >
                <CheckCircle2 size={12} /> Valid Schema
              </Badge>
            ) : (
              <Badge variant="destructive" className="hidden sm:inline-flex">
                <AlertCircle size={12} /> {admin.analysis.errorCount} Error(s)
              </Badge>
            )}
          </div>

          <div className="flex items-center gap-2">
            {admin.isDirty && (
              <Button
                type="button"
                size="xs"
                variant="ghost"
                onClick={admin.resetToRepositoryCatalog}
              >
                <RotateCcw size={13} />
                Reset
              </Button>
            )}
            <Button
              type="button"
              size="xs"
              variant="outline"
              onClick={() => admin.setSection('export')}
            >
              <FileJson size={13} />
              Export
            </Button>
            <Button
              ref={closeButtonRef}
              type="button"
              size="sm"
              variant="secondary"
              aria-label="Close Events Studio"
              onClick={onClose}
            >
              <X size={15} />
              <span className="hidden sm:inline">Back to Map</span>
            </Button>
          </div>
        </header>

        {/* Mobile Quick Tabs */}
        <div
          role="tablist"
          aria-label="Events Studio sections"
          className="flex gap-1 overflow-x-auto border-b bg-card px-3 py-2 md:hidden"
        >
          {NAV_ITEMS.map(({ id, label }) => (
            <Button
              key={id}
              type="button"
              role="tab"
              aria-selected={admin.section === id}
              size="xs"
              variant={admin.section === id ? 'default' : 'ghost'}
              onClick={() => admin.setSection(id)}
            >
              {label}
            </Button>
          ))}
        </div>

        {/* Transient Notice Banner */}
        {admin.notice && (
          <div
            role="status"
            aria-live="polite"
            className={`flex items-center justify-between border-b px-4 py-2 text-xs md:px-6 ${
              admin.notice.tone === 'error'
                ? 'bg-destructive/10 text-destructive'
                : admin.notice.tone === 'success'
                  ? 'bg-emerald-600/10 text-emerald-800 dark:text-emerald-300'
                  : 'bg-sky-600/10 text-sky-800 dark:text-sky-300'
            }`}
          >
            <span>{admin.notice.message}</span>
            <button
              type="button"
              aria-label="Dismiss notification"
              onClick={admin.clearNotice}
              className="opacity-70 hover:opacity-100"
            >
              <X size={14} />
            </button>
          </div>
        )}

        {/* Active Section Body */}
        <div className="flex-1 overflow-y-auto p-4 md:p-6">
          <div className="mx-auto max-w-6xl space-y-6">
            {/* OVERVIEW */}
            {admin.section === 'overview' && (
              <div className="space-y-6">
                {/* KPI Cards */}
                <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
                  <Card className="py-4 gap-1">
                    <CardHeader className="px-4">
                      <CardDescription>Total Events</CardDescription>
                      <CardTitle className="text-3xl font-bold">{admin.metrics.total}</CardTitle>
                    </CardHeader>
                  </Card>
                  <Card className="py-4 gap-1">
                    <CardHeader className="px-4">
                      <CardDescription>Active Events</CardDescription>
                      <CardTitle className="text-3xl font-bold text-emerald-600 dark:text-emerald-400">
                        {admin.metrics.active}
                      </CardTitle>
                    </CardHeader>
                  </Card>
                  <Card className="py-4 gap-1">
                    <CardHeader className="px-4">
                      <CardDescription>Scheduled Events</CardDescription>
                      <CardTitle className="text-3xl font-bold text-sky-600 dark:text-sky-400">
                        {admin.metrics.scheduled}
                      </CardTitle>
                    </CardHeader>
                  </Card>
                  <Card className="py-4 gap-1">
                    <CardHeader className="px-4">
                      <CardDescription>Disabled / Archived</CardDescription>
                      <CardTitle className="text-3xl font-bold text-rose-600 dark:text-rose-400">
                        {admin.metrics.disabled}
                      </CardTitle>
                    </CardHeader>
                  </Card>
                </div>

                {/* Validation Health Banner */}
                {(admin.analysis.errorCount > 0 || admin.analysis.conflicts.length > 0) && (
                  <div
                    className={`flex flex-wrap items-center justify-between gap-3 rounded-xl border p-4 text-xs ${
                      admin.analysis.errorCount > 0
                        ? 'border-destructive/40 bg-destructive/10'
                        : 'border-amber-500/40 bg-amber-500/10'
                    }`}
                  >
                    <div className="flex items-center gap-2">
                      <AlertCircle
                        size={16}
                        className={
                          admin.analysis.errorCount > 0 ? 'text-destructive' : 'text-amber-600'
                        }
                      />
                      <span>
                        <strong>{admin.analysis.errorCount}</strong> error(s),{' '}
                        <strong>{admin.analysis.warningCount}</strong> warning(s), and{' '}
                        <strong>{admin.analysis.conflicts.length}</strong> exclusive-group
                        conflict(s) detected.
                      </span>
                    </div>
                    <Button
                      type="button"
                      size="xs"
                      variant="outline"
                      onClick={() => admin.setSection('validation')}
                    >
                      Inspect Diagnostics
                    </Button>
                  </div>
                )}

                {/* Event Cards */}
                <div className="space-y-3">
                  <div className="flex items-center justify-between">
                    <h2 className="text-sm font-semibold">Managed Events</h2>
                    <Button
                      type="button"
                      size="xs"
                      variant="outline"
                      onClick={admin.addCustomEvent}
                    >
                      <Plus size={13} />
                      Add Event
                    </Button>
                  </div>

                  <div className="grid gap-4 lg:grid-cols-2">
                    {admin.events.map((event) => {
                      const evalItem = admin.previewSchedule?.byId.get(event.id)
                      const isLiveActive = evalItem?.active ?? false
                      const eventErrors =
                        admin.analysis.issuesByEventId
                          .get(event.id)
                          ?.filter((i) => i.severity === 'error').length ?? 0

                      return (
                        <Card key={event.id} className="gap-4 py-5">
                          <CardHeader className="px-5">
                            <div className="flex items-start justify-between gap-3">
                              <div className="flex items-center gap-2.5 min-w-0">
                                <span className="grid size-9 shrink-0 place-items-center rounded-lg border bg-muted/40">
                                  <EventCardIcon event={event} />
                                </span>
                                <div className="min-w-0">
                                  <CardTitle className="flex items-center gap-2 text-base">
                                    <span className="truncate">{event.name}</span>
                                  </CardTitle>
                                  <CardDescription className="font-mono text-[11px]">
                                    {event.id} · v{event.version}
                                  </CardDescription>
                                </div>
                              </div>
                              <div className="flex flex-wrap justify-end gap-1.5">
                                <EventStatusBadge status={event.status} />
                                <ActivationModeBadge mode={event.activationMode} />
                              </div>
                            </div>
                          </CardHeader>

                          <CardContent className="px-5 space-y-3 text-xs">
                            {event.description && (
                              <p className="text-muted-foreground leading-relaxed">
                                {event.description}
                              </p>
                            )}

                            <div className="grid grid-cols-2 gap-2 rounded-lg border bg-muted/30 p-3 text-[11px]">
                              <div>
                                <span className="text-muted-foreground">Activation Status</span>
                                <p className="font-semibold">
                                  {isLiveActive
                                    ? 'Active in Preview'
                                    : evalItem?.suppressedBy
                                      ? `Suppressed by ${evalItem.suppressedBy}`
                                      : evalItem?.inWindow
                                        ? 'In window (idle)'
                                        : 'Outside window'}
                                </p>
                              </div>
                              <div>
                                <span className="text-muted-foreground">Priority / Group</span>
                                <p className="font-mono font-semibold">
                                  {event.priority} · {event.exclusiveGroup ?? 'none'}
                                </p>
                              </div>
                              <div className="col-span-2">
                                <span className="text-muted-foreground">Schedule Window</span>
                                <p className="font-mono text-[10.5px]">
                                  {event.schedule.startDate ?? 'unscheduled'} →{' '}
                                  {event.schedule.endDate ?? 'open-ended'} ({event.schedule.timezone}
                                  , {event.schedule.recurrence})
                                </p>
                              </div>
                            </div>

                            {eventErrors > 0 && (
                              <p className="text-[11px] font-medium text-destructive">
                                {eventErrors} validation error(s) — open Editor to fix.
                              </p>
                            )}

                            {/* Quick Actions */}
                            <div className="flex flex-wrap gap-1.5 pt-1">
                              <Button
                                type="button"
                                size="xs"
                                onClick={() => {
                                  admin.setSelectedEventId(event.id)
                                  admin.setSection('editor')
                                }}
                              >
                                <Settings2 size={12} /> Configure
                              </Button>
                              <Button
                                type="button"
                                size="xs"
                                variant="outline"
                                onClick={() => admin.previewEvent(event.id)}
                              >
                                <Eye size={12} /> Preview
                              </Button>
                              {event.status !== 'active' && (
                                <Button
                                  type="button"
                                  size="xs"
                                  variant="outline"
                                  onClick={() => admin.setEventStatus(event.id, 'active')}
                                >
                                  <Play size={12} /> Enable
                                </Button>
                              )}
                              {event.status !== 'disabled' && (
                                <Button
                                  type="button"
                                  size="xs"
                                  variant="outline"
                                  onClick={() => admin.setEventStatus(event.id, 'disabled')}
                                >
                                  <PowerOff size={12} /> Disable
                                </Button>
                              )}
                              {event.status !== 'archived' && (
                                <Button
                                  type="button"
                                  size="xs"
                                  variant="ghost"
                                  onClick={() => admin.setEventStatus(event.id, 'archived')}
                                >
                                  <Archive size={12} /> Archive
                                </Button>
                              )}
                            </div>
                          </CardContent>
                        </Card>
                      )
                    })}
                  </div>
                </div>

                {/* Upcoming Event Schedule */}
                <Card className="gap-3 py-5">
                  <CardHeader className="px-5">
                    <div className="flex items-center gap-2">
                      <CalendarClock size={16} className="text-primary" />
                      <CardTitle className="text-sm">Upcoming Event Schedule</CardTitle>
                    </div>
                    <CardDescription className="text-xs">
                      Evaluated relative to{' '}
                      {formatInTimezone(admin.simulatedNowMs, admin.previewTimezone)}
                    </CardDescription>
                  </CardHeader>
                  <CardContent className="px-5">
                    <div className="overflow-x-auto rounded-lg border">
                      <table className="w-full text-left text-xs">
                        <thead className="border-b bg-muted/40 text-[11px] text-muted-foreground">
                          <tr>
                            <th className="px-3 py-2 font-medium">Event</th>
                            <th className="px-3 py-2 font-medium">Status</th>
                            <th className="px-3 py-2 font-medium">Priority</th>
                            <th className="px-3 py-2 font-medium">Group</th>
                            <th className="px-3 py-2 font-medium">Next Window Start</th>
                            <th className="px-3 py-2 font-medium">Next Window End</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y">
                          {admin.upcomingSchedule.map((entry) => (
                            <tr key={entry.eventId}>
                              <td className="px-3 py-2 font-medium">
                                {entry.eventName}
                                {entry.currentlyInWindow && (
                                  <Badge variant="default" className="ml-2 text-[9px] px-1.5 py-0">
                                    Live Window
                                  </Badge>
                                )}
                              </td>
                              <td className="px-3 py-2">
                                <EventStatusBadge status={entry.status} />
                              </td>
                              <td className="px-3 py-2 font-mono">{entry.priority}</td>
                              <td className="px-3 py-2 font-mono text-[11px]">
                                {entry.exclusiveGroup ?? '—'}
                              </td>
                              <td className="px-3 py-2 text-muted-foreground">
                                {entry.nextStartMs
                                  ? formatInTimezone(entry.nextStartMs, entry.timezone)
                                  : 'Unscheduled'}
                              </td>
                              <td className="px-3 py-2 text-muted-foreground">
                                {entry.nextEndMs
                                  ? formatInTimezone(entry.nextEndMs, entry.timezone)
                                  : 'Open-ended'}
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  </CardContent>
                </Card>
              </div>
            )}

            {/* TEMPLATES */}
            {admin.section === 'templates' && (
              <TemplatesGallery
                onCreateFromTemplate={admin.addEventFromTemplate}
                onCreateBlank={admin.addCustomEvent}
              />
            )}

            {/* EDITOR */}
            {admin.section === 'editor' && selectedEvent && (
              <div className="space-y-4">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="text-xs font-medium text-muted-foreground">Editing:</span>
                  {admin.events.map((event) => (
                    <Button
                      key={event.id}
                      type="button"
                      size="xs"
                      variant={event.id === selectedEvent.id ? 'default' : 'outline'}
                      onClick={() => admin.setSelectedEventId(event.id)}
                    >
                      {event.name}
                    </Button>
                  ))}
                </div>
                <EventEditorForm
                  event={selectedEvent}
                  issues={selectedEventIssues}
                  onChange={(next) => admin.replaceEvent(selectedEvent.id, next)}
                  onDuplicate={() => admin.duplicateEvent(selectedEvent.id)}
                  onDelete={() => admin.removeEvent(selectedEvent.id)}
                  canDelete={!isProtectedEventId(selectedEvent.id)}
                />
              </div>
            )}

            {/* LIVE PREVIEW */}
            {admin.section === 'preview' && (
              <div className="space-y-5">
                <SimulatedClockBar
                  events={admin.events}
                  simulatedNowMs={admin.simulatedNowMs}
                  isClockSimulated={admin.isClockSimulated}
                  timezone={admin.previewTimezone}
                  simulateAuto={admin.previewSimulateAuto}
                  overrides={admin.previewOverrides}
                  onTimeChange={admin.setSimulatedTime}
                  onTimezoneChange={admin.setPreviewTimezone}
                  onSimulateAutoChange={admin.setPreviewSimulateAuto}
                  onOverrideChange={admin.setPreviewOverride}
                  onResetClock={admin.resetClockToSystem}
                />
                <LivePreviewStage
                  events={admin.events}
                  schedule={admin.previewSchedule}
                  snapshots={admin.previewSnapshots}
                  simulatedNowMs={admin.simulatedNowMs}
                  timezone={admin.previewTimezone}
                  theme={admin.previewTheme}
                  reducedMotion={admin.previewReducedMotion}
                  onToggleTheme={() =>
                    admin.setPreviewTheme((prev) => (prev === 'dark' ? 'light' : 'dark'))
                  }
                  onToggleReducedMotion={() =>
                    admin.setPreviewReducedMotion((prev) => !prev)
                  }
                />
              </div>
            )}

            {/* EFFECTS */}
            {admin.section === 'effects' && selectedEvent && (
              <div className="space-y-4">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="text-xs font-medium text-muted-foreground">Event:</span>
                    {admin.events.map((event) => (
                      <Button
                        key={event.id}
                        type="button"
                        size="xs"
                        variant={event.id === selectedEvent.id ? 'default' : 'outline'}
                        onClick={() => admin.setSelectedEventId(event.id)}
                      >
                        {event.name}
                      </Button>
                    ))}
                  </div>
                  <Button
                    type="button"
                    size="xs"
                    variant="outline"
                    onClick={() => admin.previewEvent(selectedEvent.id)}
                  >
                    <Eye size={13} /> Preview Effects
                  </Button>
                </div>
                <EffectsConfigPanel
                  event={selectedEvent}
                  onChange={(next) => admin.replaceEvent(selectedEvent.id, next)}
                />
              </div>
            )}

            {/* VALIDATION */}
            {admin.section === 'validation' && (
              <ValidationPanel
                analysis={admin.analysis}
                timezone={admin.previewTimezone}
                onJumpToEvent={(eventId) => {
                  admin.setSelectedEventId(eventId)
                  admin.setSection('editor')
                }}
              />
            )}

            {/* IMPORT / EXPORT */}
            {admin.section === 'export' && (
              <ImportExportPanel
                exportPreview={admin.exportPreview}
                onDownload={admin.exportCatalogFile}
                onDownloadPack={admin.exportSelectedEventPack}
                selectedEventName={selectedEvent?.name}
                stagedImport={admin.stagedImport}
                importErrors={admin.importErrors}
                onStageImport={admin.stageImportJson}
                onApplyImport={admin.applyStagedImport}
                onCancelImport={admin.cancelStagedImport}
              />
            )}
          </div>
        </div>
      </div>
    </div>
  )
}
