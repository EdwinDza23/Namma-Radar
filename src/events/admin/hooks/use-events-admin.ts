import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { EventConfiguration, EventId, EventRuntimeSnapshot, EventStatus } from '../../engine/event.types.ts'
import { getEventCatalog } from '../../events-catalog.ts'
import { isProtectedEventId } from '../../ecosystem/event-extensions.ts'
import { instantiateEventTemplate } from '../../ecosystem/event-templates.ts'
import type { EventOverride, EventOverrideMap } from '../../scheduling/event-scheduler.ts'
import {
  cloneEventCatalog,
  cloneEventConfig,
  createCustomEventTemplate,
  updateEventStatus,
} from '../configuration/event-draft.ts'
import {
  downloadEventCatalog,
  downloadEventPack,
  parseAndValidateCatalogImport,
  serializeEventCatalog,
  type ImportCatalogResult,
} from '../export/catalog-io.ts'
import {
  computeUpcomingSchedule,
  createIsolatedPreviewRuntime,
  type IsolatedPreviewRuntime,
} from '../preview/preview-runtime.ts'
import { analyzeCatalog, type CatalogAnalysis } from '../validation/schedule-validator.ts'

export type AdminSection =
  | 'overview'
  | 'templates'
  | 'editor'
  | 'preview'
  | 'effects'
  | 'validation'
  | 'export'

export type StagedImportState = Extract<ImportCatalogResult, { ok: true }> | undefined

export type AdminNotice = {
  id: number
  tone: 'success' | 'error' | 'info'
  message: string
}

export function useEventsAdmin(options?: { initialEvents?: readonly EventConfiguration[] }) {
  const baselineRef = useRef<readonly EventConfiguration[]>(
    cloneEventCatalog(options?.initialEvents ?? getEventCatalog().events),
  )
  const baselineJsonRef = useRef<string>(JSON.stringify(baselineRef.current))

  const [events, setEvents] = useState<EventConfiguration[]>(() =>
    cloneEventCatalog(baselineRef.current),
  )
  const [selectedEventId, setSelectedEventId] = useState<EventId>(
    () => baselineRef.current[0]?.id ?? 'christmas',
  )
  const [section, setSection] = useState<AdminSection>('overview')
  const [notice, setNotice] = useState<AdminNotice | undefined>(undefined)

  // Isolated preview state (strictly in-memory; never touches Date, localStorage, or live map).
  const [simulatedNowMs, setSimulatedNowMs] = useState<number>(() => Date.now())
  const [isClockSimulated, setIsClockSimulated] = useState(false)
  const [previewTimezone, setPreviewTimezone] = useState<string>('Asia/Kolkata')
  const [previewSimulateAuto, setPreviewSimulateAuto] = useState<boolean>(true)
  const [previewOverrides, setPreviewOverrides] = useState<EventOverrideMap>({})
  const [previewTheme, setPreviewTheme] = useState<'light' | 'dark'>('dark')
  const [previewReducedMotion, setPreviewReducedMotion] = useState<boolean>(false)
  const [previewSnapshots, setPreviewSnapshots] = useState<readonly EventRuntimeSnapshot[]>([])

  // Import staging state.
  const [stagedImport, setStagedImport] = useState<StagedImportState>(undefined)
  const [importErrors, setImportErrors] = useState<readonly string[]>([])

  const noticeSeqRef = useRef(0)
  const pushNotice = useCallback((tone: AdminNotice['tone'], message: string) => {
    noticeSeqRef.current += 1
    setNotice({ id: noticeSeqRef.current, tone, message })
  }, [])

  // Isolated EventRegistry + EventManager instance for preview only.
  const runtimeRef = useRef<IsolatedPreviewRuntime | undefined>(undefined)
  if (!runtimeRef.current) {
    runtimeRef.current = createIsolatedPreviewRuntime(events, {
      reducedMotion: () => previewReducedMotion,
    })
  }

  useEffect(() => {
    return () => {
      void runtimeRef.current?.dispose()
      runtimeRef.current = undefined
    }
  }, [])

  const analysis: CatalogAnalysis = useMemo(() => analyzeCatalog(events), [events])

  const selectedEvent = useMemo(
    () => events.find((e) => e.id === selectedEventId) ?? events[0],
    [events, selectedEventId],
  )

  const isDirty = useMemo(
    () => JSON.stringify(events) !== baselineJsonRef.current,
    [events],
  )

  // Keep isolated preview runtime synced with draft edits (avoid redundant syncs per render).
  const lastSyncedEventsRef = useRef<readonly EventConfiguration[] | undefined>(undefined)
  useEffect(() => {
    if (lastSyncedEventsRef.current === events) return
    lastSyncedEventsRef.current = events
    runtimeRef.current?.syncCatalog(events)
  }, [events])

  // Evaluate schedule using the isolated runtime & EventScheduler.
  const previewSchedule = useMemo(() => {
    const runtime = runtimeRef.current
    if (!runtime) return undefined
    if (lastSyncedEventsRef.current !== events) {
      lastSyncedEventsRef.current = events
      runtime.syncCatalog(events)
    }
    return runtime.evaluate({
      nowMs: simulatedNowMs,
      overrides: previewOverrides,
      simulateAuto: previewSimulateAuto,
      allowManualOnDisabled: events.some((e) => e.settings.allowManualOnDisabled === true),
    })
  }, [events, simulatedNowMs, previewOverrides, previewSimulateAuto])

  // Sync isolated preview EventManager lifecycle to the simulated schedule outcome.
  useEffect(() => {
    const runtime = runtimeRef.current
    if (!runtime || !previewSchedule) return
    let cancelled = false
    void runtime.syncManagerToSchedule(previewSchedule).then((snapshots) => {
      if (!cancelled) setPreviewSnapshots(snapshots)
    })
    return () => {
      cancelled = true
    }
  }, [previewSchedule])

  const upcomingSchedule = useMemo(
    () => computeUpcomingSchedule(events, simulatedNowMs),
    [events, simulatedNowMs],
  )

  const metrics = useMemo(() => {
    const activeIds = new Set(previewSchedule?.activeEventIds ?? [])
    return {
      total: events.length,
      active: events.filter((e) => e.status === 'active' || activeIds.has(e.id)).length,
      scheduled: events.filter((e) => e.status === 'scheduled').length,
      disabled: events.filter((e) => e.status === 'disabled' || e.status === 'archived').length,
    }
  }, [events, previewSchedule])

  const updateEvent = useCallback(
    (targetId: EventId, updater: (prev: EventConfiguration) => EventConfiguration) => {
      setEvents((prev) => prev.map((entry) => (entry.id === targetId ? updater(entry) : entry)))
    },
    [],
  )

  const replaceEvent = useCallback(
    (targetId: EventId, nextConfig: EventConfiguration) => {
      setEvents((prev) => prev.map((entry) => (entry.id === targetId ? nextConfig : entry)))
      if (nextConfig.id !== targetId) {
        setSelectedEventId(nextConfig.id)
      }
    },
    [],
  )

  const setEventStatus = useCallback(
    (eventId: EventId, status: EventStatus) => {
      updateEvent(eventId, (prev) => updateEventStatus(prev, status))
      pushNotice('info', `Updated "${eventId}" status to ${status}.`)
    },
    [pushNotice, updateEvent],
  )

  const addCustomEvent = useCallback(() => {
    setEvents((prev) => {
      const template = createCustomEventTemplate(new Set(prev.map((e) => e.id)))
      setSelectedEventId(template.id)
      setSection('editor')
      pushNotice('success', `Created draft event "${template.name}".`)
      return [...prev, template]
    })
  }, [pushNotice])

  const addEventFromTemplate = useCallback(
    (templateId: string) => {
      setEvents((prev) => {
        const created = instantiateEventTemplate(
          templateId,
          new Set(prev.map((e) => e.id)),
          { status: 'draft' },
        )
        setSelectedEventId(created.id)
        setSection('editor')
        pushNotice('success', `Created "${created.name}" from template.`)
        return [...prev, created]
      })
    },
    [pushNotice],
  )

  const duplicateEvent = useCallback(
    (sourceId: EventId) => {
      const source = events.find((e) => e.id === sourceId)
      if (!source) return
      const existing = new Set(events.map((e) => e.id))
      let suffix = 2
      let candidate = `${source.id}-copy`
      while (existing.has(candidate)) {
        candidate = `${source.id}-copy-${suffix}`
        suffix += 1
      }
      const copy = cloneEventConfig(source)
      copy.id = candidate
      copy.name = `${source.name} Copy`
      copy.status = 'draft'
      setEvents((prev) => [...prev, copy])
      setSelectedEventId(candidate)
      setSection('editor')
      pushNotice('success', `Duplicated "${source.name}" as "${copy.id}".`)
    },
    [events, pushNotice],
  )

  const removeEvent = useCallback(
    (eventId: EventId) => {
      if (isProtectedEventId(eventId)) {
        pushNotice('error', 'Core seasonal events cannot be deleted. Archive or disable instead.')
        return
      }
      setEvents((prev) => {
        const next = prev.filter((e) => e.id !== eventId)
        if (selectedEventId === eventId && next[0]) setSelectedEventId(next[0].id)
        return next
      })
      pushNotice('info', `Removed event "${eventId}".`)
    },
    [pushNotice, selectedEventId],
  )

  const resetToRepositoryCatalog = useCallback(() => {
    const fresh = cloneEventCatalog(baselineRef.current)
    setEvents(fresh)
    setSelectedEventId(fresh[0]?.id ?? 'christmas')
    setStagedImport(undefined)
    setImportErrors([])
    pushNotice('info', 'Reset draft catalog to repository events.json.')
  }, [pushNotice])

  // Simulated clock controls.
  const setSimulatedTime = useCallback((nextMs: number) => {
    setSimulatedNowMs(nextMs)
    setIsClockSimulated(true)
  }, [])

  const resetClockToSystem = useCallback(() => {
    setSimulatedNowMs(Date.now())
    setIsClockSimulated(false)
    setPreviewOverrides({})
    pushNotice('info', 'Preview clock reset to actual system time and overrides cleared.')
  }, [pushNotice])

  const setPreviewOverride = useCallback((eventId: EventId, value: EventOverride | undefined) => {
    setPreviewOverrides((prev) => {
      const next: Record<EventId, EventOverride | undefined> = { ...prev }
      if (value === undefined) delete next[eventId]
      else next[eventId] = value
      return next
    })
  }, [])

  const previewEvent = useCallback(
    (eventId: EventId) => {
      const target = events.find((e) => e.id === eventId)
      setSelectedEventId(eventId)
      if (target?.schedule.startDate) {
        const ms = Date.parse(target.schedule.startDate)
        if (Number.isFinite(ms)) {
          // Jump slightly inside the window for immediate visual feedback.
          setSimulatedNowMs(ms + 60_000)
          setIsClockSimulated(true)
        }
      }
      setPreviewTimezone(target?.schedule.timezone ?? 'Asia/Kolkata')
      setPreviewOverrides({ [eventId]: 'on' })
      setSection('preview')
    },
    [events],
  )

  // Export / Import handlers — reuse memoized analysis so validation runs once per edit.
  const exportPreview = useMemo(
    () => serializeEventCatalog(events, analysis),
    [events, analysis],
  )

  const exportCatalogFile = useCallback(() => {
    const result = downloadEventCatalog(events)
    if (result.ok) {
      pushNotice('success', 'Downloaded validated events.json.')
    } else {
      pushNotice('error', result.reason)
    }
    return result
  }, [events, pushNotice])

  const exportSelectedEventPack = useCallback(() => {
    if (!selectedEvent) return
    const result = downloadEventPack([selectedEvent], {
      packId: `${selectedEvent.id}-pack`,
      name: `${selectedEvent.name} Pack`,
      version: selectedEvent.version,
      description: selectedEvent.description,
    })
    if (result.ok) {
      pushNotice('success', `Downloaded Event Pack "${result.pack.packId}".`)
    } else {
      pushNotice('error', result.reason)
    }
    return result
  }, [pushNotice, selectedEvent])

  const stageImportJson = useCallback(
    (rawJson: string) => {
      const result = parseAndValidateCatalogImport(rawJson, events)
      if (!result.ok) {
        setStagedImport(undefined)
        setImportErrors(result.errors)
        pushNotice('error', `Import rejected with ${result.errors.length} error(s).`)
        return result
      }
      setImportErrors([])
      setStagedImport(result)
      pushNotice('info', 'Import validated. Review the preview diff before applying.')
      return result
    },
    [events, pushNotice],
  )

  const applyStagedImport = useCallback(() => {
    if (!stagedImport) return
    const next = cloneEventCatalog(stagedImport.catalog.events)
    setEvents(next)
    setSelectedEventId(next[0]?.id ?? 'christmas')
    setStagedImport(undefined)
    setImportErrors([])
    pushNotice('success', `Applied imported catalog (${next.length} event(s)).`)
  }, [pushNotice, stagedImport])

  const cancelStagedImport = useCallback(() => {
    setStagedImport(undefined)
    setImportErrors([])
  }, [])

  return {
    events,
    selectedEvent,
    selectedEventId,
    setSelectedEventId,
    section,
    setSection,
    metrics,
    analysis,
    isDirty,
    notice,
    clearNotice: () => setNotice(undefined),
    upcomingSchedule,
    updateEvent,
    replaceEvent,
    setEventStatus,
    addCustomEvent,
    addEventFromTemplate,
    duplicateEvent,
    removeEvent,
    resetToRepositoryCatalog,
    // Preview state (strictly isolated in memory)
    simulatedNowMs,
    isClockSimulated,
    setSimulatedTime,
    resetClockToSystem,
    previewTimezone,
    setPreviewTimezone,
    previewSimulateAuto,
    setPreviewSimulateAuto,
    previewOverrides,
    setPreviewOverride,
    previewTheme,
    setPreviewTheme,
    previewReducedMotion,
    setPreviewReducedMotion,
    previewSchedule,
    previewSnapshots,
    previewEvent,
    // Import / Export
    exportPreview,
    exportCatalogFile,
    exportSelectedEventPack,
    stagedImport,
    importErrors,
    stageImportJson,
    applyStagedImport,
    cancelStagedImport,
  }
}
