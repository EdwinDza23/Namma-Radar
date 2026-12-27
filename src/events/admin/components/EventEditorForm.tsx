import { AlertCircle, AlertTriangle, Copy, Trash2 } from 'lucide-react'
import { Button } from '../../../components/ui/button'
import { Input } from '../../../components/ui/input'
import {
  EVENT_ACTIVATION_MODES,
  EVENT_CATEGORIES,
  EVENT_EXECUTION_SCOPES,
  EVENT_RECURRENCE_MODES,
  EVENT_STATUSES,
} from '../../configuration/event.schema.ts'
import type {
  EventActivationMode,
  EventCategory,
  EventConfiguration,
  EventExecutionScope,
  EventRecurrence,
  EventStatus,
} from '../../engine/event.types.ts'
import {
  COMMON_TIMEZONES,
  joinIsoDateTime,
  splitIsoDateTime,
} from '../configuration/timezone-options.ts'
import type { DiagnosticIssue } from '../validation/schedule-validator.ts'
import { EventStatusBadge } from './StatusBadge.tsx'

export type EventEditorFormProps = {
  event: EventConfiguration
  issues: readonly DiagnosticIssue[]
  onChange: (next: EventConfiguration) => void
  onDuplicate: () => void
  onDelete: () => void
  canDelete: boolean
}

function getIssuesFor(issues: readonly DiagnosticIssue[], pathPrefix: string) {
  return issues.filter((issue) => issue.path.includes(pathPrefix))
}

function InlineFieldIssues({ id, issues }: { id: string; issues: readonly DiagnosticIssue[] }) {
  if (issues.length === 0) return null
  return (
    <div id={id} className="space-y-0.5 pt-1" role="alert">
      {issues.map((issue) => (
        <p
          key={issue.id}
          className={`flex items-start gap-1 text-[11px] ${
            issue.severity === 'error'
              ? 'text-destructive'
              : 'text-amber-700 dark:text-amber-300'
          }`}
        >
          {issue.severity === 'error' ? (
            <AlertCircle size={12} className="mt-0.5 shrink-0" />
          ) : (
            <AlertTriangle size={12} className="mt-0.5 shrink-0" />
          )}
          <span>{issue.message}</span>
        </p>
      ))}
    </div>
  )
}

function hasFieldError(issues: readonly DiagnosticIssue[]): boolean {
  return issues.some((issue) => issue.severity === 'error')
}

export function EventEditorForm({
  event,
  issues,
  onChange,
  onDuplicate,
  onDelete,
  canDelete,
}: EventEditorFormProps) {
  const startParts = splitIsoDateTime(event.schedule.startDate, '00:00:00')
  const endParts = splitIsoDateTime(event.schedule.endDate, '23:59:59')
  const isCustomTimezone = !COMMON_TIMEZONES.some((tz) => tz.id === event.schedule.timezone)

  const updateSchedule = (
    patch: Partial<EventConfiguration['schedule']>,
  ) => {
    onChange({
      ...event,
      schedule: { ...event.schedule, ...patch },
    })
  }

  const toggleScope = (scope: EventExecutionScope) => {
    const has = event.scopes.includes(scope)
    const nextScopes = has
      ? event.scopes.filter((s) => s !== scope)
      : [...event.scopes, scope]
    onChange({ ...event, scopes: nextScopes })
  }

  return (
    <div className="space-y-5">
      {/* Header */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2.5">
          <h2 className="text-base font-semibold">{event.name || 'Untitled Event'}</h2>
          <EventStatusBadge status={event.status} />
        </div>
        <div className="flex items-center gap-2">
          <Button type="button" size="xs" variant="outline" onClick={onDuplicate}>
            <Copy size={13} />
            Duplicate
          </Button>
          {canDelete && (
            <Button type="button" size="xs" variant="destructive" onClick={onDelete}>
              <Trash2 size={13} />
              Delete
            </Button>
          )}
        </div>
      </div>

      {/* Section 1: Identity */}
      <section className="space-y-3 rounded-xl border bg-card p-4">
        <h3 className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">
          Identity & Metadata
        </h3>
        <div className="grid gap-3 sm:grid-cols-2">
          <label className="space-y-1 text-xs">
            <span className="font-medium">Event Name</span>
            <Input
              aria-label="Event name"
              aria-invalid={hasFieldError(getIssuesFor(issues, '.name'))}
              aria-describedby={getIssuesFor(issues, '.name').length ? 'event-err-name' : undefined}
              value={event.name}
              onChange={(e) => onChange({ ...event, name: e.target.value })}
            />
            <InlineFieldIssues id="event-err-name" issues={getIssuesFor(issues, '.name')} />
          </label>
          <label className="space-y-1 text-xs">
            <span className="font-medium">Event ID (kebab-case)</span>
            <Input
              aria-label="Event ID"
              aria-invalid={hasFieldError(getIssuesFor(issues, '.id'))}
              aria-describedby={getIssuesFor(issues, '.id').length ? 'event-err-id' : undefined}
              value={event.id}
              onChange={(e) => onChange({ ...event, id: e.target.value })}
            />
            <InlineFieldIssues id="event-err-id" issues={getIssuesFor(issues, '.id')} />
          </label>
          <label className="space-y-1 text-xs sm:col-span-2">
            <span className="font-medium">Description</span>
            <textarea
              aria-label="Event description"
              rows={2}
              className="w-full rounded-md border border-input bg-transparent px-3 py-2 text-xs shadow-xs outline-none focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/50 dark:bg-input/30"
              value={event.description ?? ''}
              onChange={(e) => onChange({ ...event, description: e.target.value })}
            />
          </label>
          <label className="space-y-1 text-xs">
            <span className="font-medium">Version (SemVer)</span>
            <Input
              aria-label="Event version"
              aria-invalid={hasFieldError(getIssuesFor(issues, '.version'))}
              aria-describedby={getIssuesFor(issues, '.version').length ? 'event-err-version' : undefined}
              value={event.version}
              onChange={(e) => onChange({ ...event, version: e.target.value })}
            />
            <InlineFieldIssues id="event-err-version" issues={getIssuesFor(issues, '.version')} />
          </label>
          <label className="space-y-1 text-xs">
            <span className="font-medium">Category</span>
            <select
              aria-label="Event category"
              className="h-9 w-full rounded-md border border-input bg-transparent px-2.5 text-xs shadow-xs outline-none focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/50 dark:bg-input/30"
              value={event.category}
              onChange={(e) => onChange({ ...event, category: e.target.value as EventCategory })}
            >
              {EVENT_CATEGORIES.map((cat) => (
                <option key={cat} value={cat}>
                  {cat}
                </option>
              ))}
            </select>
          </label>
        </div>
      </section>

      {/* Section 2: Status, Activation & Priority */}
      <section className="space-y-3 rounded-xl border bg-card p-4">
        <h3 className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">
          Status, Activation & Exclusivity
        </h3>
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
          <label className="space-y-1 text-xs">
            <span className="font-medium">Status</span>
            <select
              aria-label="Event status"
              className="h-9 w-full rounded-md border border-input bg-transparent px-2.5 text-xs shadow-xs outline-none focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/50 dark:bg-input/30"
              value={event.status}
              onChange={(e) => onChange({ ...event, status: e.target.value as EventStatus })}
            >
              {EVENT_STATUSES.map((st) => (
                <option key={st} value={st}>
                  {st}
                </option>
              ))}
            </select>
          </label>
          <label className="space-y-1 text-xs">
            <span className="font-medium">Activation Mode</span>
            <select
              aria-label="Activation mode"
              className="h-9 w-full rounded-md border border-input bg-transparent px-2.5 text-xs shadow-xs outline-none focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/50 dark:bg-input/30"
              value={event.activationMode}
              onChange={(e) =>
                onChange({ ...event, activationMode: e.target.value as EventActivationMode })
              }
            >
              {EVENT_ACTIVATION_MODES.map((mode) => (
                <option key={mode} value={mode}>
                  {mode}
                </option>
              ))}
            </select>
          </label>
          <label className="space-y-1 text-xs">
            <span className="font-medium">Priority (higher wins)</span>
            <Input
              type="number"
              step={1}
              aria-label="Event priority"
              value={Number.isFinite(event.priority) ? event.priority : 0}
              onChange={(e) => {
                const parsed = Number(e.target.value)
                onChange({ ...event, priority: Number.isNaN(parsed) ? 0 : parsed })
              }}
            />
            <InlineFieldIssues id="event-err-priority" issues={getIssuesFor(issues, '.priority')} />
          </label>
          <label className="space-y-1 text-xs">
            <span className="font-medium">Exclusive Group</span>
            <Input
              aria-label="Exclusive group"
              placeholder="e.g. seasonal-theme"
              value={event.exclusiveGroup ?? ''}
              onChange={(e) => {
                const val = e.target.value
                onChange({
                  ...event,
                  ...(val.trim().length > 0 ? { exclusiveGroup: val } : { exclusiveGroup: undefined }),
                })
              }}
            />
            <InlineFieldIssues id="event-err-group" issues={getIssuesFor(issues, '.exclusiveGroup')} />
          </label>
        </div>

        <div className="space-y-2 border-t pt-3">
          <p className="text-xs font-medium">Execution Scopes</p>
          <div className="flex flex-wrap gap-2">
            {EVENT_EXECUTION_SCOPES.map((scope) => {
              const checked = event.scopes.includes(scope)
              return (
                <label
                  key={scope}
                  className={`inline-flex cursor-pointer items-center gap-1.5 rounded-full border px-2.5 py-1 text-[11px] transition-colors ${
                    checked
                      ? 'border-primary bg-primary/10 text-primary font-medium'
                      : 'border-border text-muted-foreground hover:bg-accent'
                  }`}
                >
                  <input
                    type="checkbox"
                    checked={checked}
                    onChange={() => toggleScope(scope)}
                    className="sr-only"
                  />
                  {scope}
                </label>
              )
            })}
          </div>
          <InlineFieldIssues id="event-err-scopes" issues={getIssuesFor(issues, '.scopes')} />
        </div>

        <div className="flex flex-wrap items-center gap-4 border-t pt-3 text-xs">
          <label className="flex items-center gap-2 cursor-pointer">
            <input
              type="checkbox"
              checked={event.settings.allowManualOnDisabled === true}
              onChange={(e) =>
                onChange({
                  ...event,
                  settings: {
                    ...event.settings,
                    allowManualOnDisabled: e.target.checked,
                  },
                })
              }
              className="accent-primary"
            />
            <span>Allow explicit manual override when status is disabled/archived</span>
          </label>
        </div>
      </section>

      {/* Section 3: Schedule */}
      <section className="space-y-3 rounded-xl border bg-card p-4">
        <h3 className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">
          Schedule & Recurrence
        </h3>
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
          <label className="space-y-1 text-xs">
            <span className="font-medium">Start Date</span>
            <Input
              type="date"
              aria-label="Start date"
              value={startParts.date}
              onChange={(e) =>
                updateSchedule({
                  startDate: joinIsoDateTime(
                    e.target.value,
                    startParts.time,
                    event.schedule.timezone,
                    '00:00:00',
                  ),
                })
              }
            />
            <InlineFieldIssues id="event-err-startDate" issues={getIssuesFor(issues, '.startDate')} />
          </label>
          <label className="space-y-1 text-xs">
            <span className="font-medium">Start Time</span>
            <Input
              type="time"
              step={1}
              aria-label="Start time"
              value={startParts.time}
              disabled={!startParts.date}
              onChange={(e) =>
                updateSchedule({
                  startDate: joinIsoDateTime(
                    startParts.date,
                    e.target.value,
                    event.schedule.timezone,
                    '00:00:00',
                  ),
                })
              }
            />
          </label>
          <label className="space-y-1 text-xs">
            <span className="font-medium">End Date</span>
            <Input
              type="date"
              aria-label="End date"
              aria-invalid={hasFieldError(getIssuesFor(issues, '.endDate'))}
              aria-describedby={getIssuesFor(issues, '.endDate').length ? 'event-err-endDate' : undefined}
              value={endParts.date}
              onChange={(e) =>
                updateSchedule({
                  endDate: joinIsoDateTime(
                    e.target.value,
                    endParts.time,
                    event.schedule.timezone,
                    '23:59:59',
                  ),
                })
              }
            />
            <InlineFieldIssues id="event-err-endDate" issues={getIssuesFor(issues, '.endDate')} />
          </label>
          <label className="space-y-1 text-xs">
            <span className="font-medium">End Time</span>
            <Input
              type="time"
              step={1}
              aria-label="End time"
              value={endParts.time}
              disabled={!endParts.date}
              onChange={(e) =>
                updateSchedule({
                  endDate: joinIsoDateTime(
                    endParts.date,
                    e.target.value,
                    event.schedule.timezone,
                    '23:59:59',
                  ),
                })
              }
            />
          </label>
        </div>

        <div className="grid gap-3 sm:grid-cols-2">
          <label className="space-y-1 text-xs">
            <span className="font-medium">IANA Timezone</span>
            <div className="flex gap-2">
              <select
                aria-label="Timezone preset"
                className="h-9 flex-1 rounded-md border border-input bg-transparent px-2.5 text-xs shadow-xs outline-none focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/50 dark:bg-input/30"
                value={isCustomTimezone ? '__custom__' : event.schedule.timezone}
                onChange={(e) => {
                  const val = e.target.value
                  if (val !== '__custom__') updateSchedule({ timezone: val })
                }}
              >
                {COMMON_TIMEZONES.map((tz) => (
                  <option key={tz.id} value={tz.id}>
                    {tz.label}
                  </option>
                ))}
                <option value="__custom__">Custom IANA identifier…</option>
              </select>
              <Input
                aria-label="IANA timezone identifier"
                aria-invalid={hasFieldError(getIssuesFor(issues, '.timezone'))}
                aria-describedby={getIssuesFor(issues, '.timezone').length ? 'event-err-timezone' : undefined}
                className="flex-1 font-mono text-xs"
                value={event.schedule.timezone}
                placeholder="Asia/Kolkata"
                onChange={(e) => updateSchedule({ timezone: e.target.value })}
              />
            </div>
            <InlineFieldIssues id="event-err-timezone" issues={getIssuesFor(issues, '.timezone')} />
          </label>

          <label className="space-y-1 text-xs">
            <span className="font-medium">Recurrence</span>
            <select
              aria-label="Recurrence"
              className="h-9 w-full rounded-md border border-input bg-transparent px-2.5 text-xs shadow-xs outline-none focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/50 dark:bg-input/30"
              value={event.schedule.recurrence}
              onChange={(e) =>
                updateSchedule({ recurrence: e.target.value as EventRecurrence })
              }
            >
              {EVENT_RECURRENCE_MODES.map((mode) => (
                <option key={mode} value={mode}>
                  {mode === 'annual' ? 'Annual (repeats every year)' : 'One-time (none)'}
                </option>
              ))}
            </select>
            <InlineFieldIssues id="event-err-recurrence" issues={getIssuesFor(issues, '.recurrence')} />
          </label>
        </div>
      </section>

      {/* Section 4: Tags & Compatibility Metadata */}
      <section className="space-y-3 rounded-xl border bg-card p-4">
        <h3 className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">
          Tags & Compatibility Keys (Read/Edit)
        </h3>
        <div className="grid gap-3 sm:grid-cols-2">
          <label className="space-y-1 text-xs sm:col-span-2">
            <span className="font-medium">Tags (comma-separated)</span>
            <Input
              aria-label="Event tags"
              value={(event.tags ?? []).join(', ')}
              onChange={(e) => {
                const next = e.target.value
                  .split(',')
                  .map((t) => t.trim())
                  .filter(Boolean)
                onChange({ ...event, tags: next.length > 0 ? next : undefined })
              }}
            />
          </label>
          <div className="text-[11px] text-muted-foreground sm:col-span-2 flex flex-wrap gap-x-5 gap-y-1">
            <span>
              Storage Key:{' '}
              <code className="text-foreground">
                {String(event.settings.storageKey ?? '—')}
              </code>
            </span>
            <span>
              Theme Class:{' '}
              <code className="text-foreground">{event.theme.className ?? '—'}</code>
            </span>
            <span>
              Toggle Aria Label:{' '}
              <code className="text-foreground">
                {String(event.settings.toggleAriaLabel ?? event.name)}
              </code>
            </span>
          </div>
        </div>
      </section>
    </div>
  )
}
