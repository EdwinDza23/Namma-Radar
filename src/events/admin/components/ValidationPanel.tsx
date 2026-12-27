import { AlertCircle, AlertTriangle, CheckCircle2, ShieldAlert } from 'lucide-react'
import { Badge } from '../../../components/ui/badge'
import { Button } from '../../../components/ui/button'
import type { EventId } from '../../engine/event.types.ts'
import type { CatalogAnalysis } from '../validation/schedule-validator.ts'
import { formatInTimezone } from '../configuration/timezone-options.ts'
import { SeverityBadge } from './StatusBadge.tsx'

export type ValidationPanelProps = {
  analysis: CatalogAnalysis
  timezone: string
  onJumpToEvent: (eventId: EventId) => void
}

export function ValidationPanel({
  analysis,
  timezone,
  onJumpToEvent,
}: ValidationPanelProps) {
  return (
    <div className="space-y-4">
      {/* Summary Header */}
      <div className="grid gap-3 sm:grid-cols-3">
        <div className="rounded-xl border bg-card p-4">
          <p className="text-xs text-muted-foreground">Schema Status</p>
          <div className="mt-1.5 flex items-center gap-2">
            {analysis.canExport ? (
              <CheckCircle2 size={18} className="text-emerald-600" />
            ) : (
              <AlertCircle size={18} className="text-destructive" />
            )}
            <span className="text-sm font-semibold">
              {analysis.canExport ? 'Ready to Export' : 'Export Blocked'}
            </span>
          </div>
        </div>
        <div className="rounded-xl border bg-card p-4">
          <p className="text-xs text-muted-foreground">Validation Errors</p>
          <p className="mt-1 text-2xl font-bold text-destructive">{analysis.errorCount}</p>
        </div>
        <div className="rounded-xl border bg-card p-4">
          <p className="text-xs text-muted-foreground">Warnings & Conflicts</p>
          <p className="mt-1 text-2xl font-bold text-amber-600 dark:text-amber-400">
            {analysis.warningCount}
          </p>
        </div>
      </div>

      {/* Exclusive-group conflict summary */}
      {analysis.conflicts.length > 0 && (
        <div className="space-y-2 rounded-xl border border-amber-500/40 bg-amber-500/10 p-4">
          <div className="flex items-center gap-2 text-sm font-semibold text-amber-800 dark:text-amber-300">
            <ShieldAlert size={16} />
            Detected Schedule Conflicts ({analysis.conflicts.length})
          </div>
          <div className="space-y-2 text-xs">
            {analysis.conflicts.map((c, idx) => (
              <div
                key={`${c.exclusiveGroup}-${c.winnerId}-${c.suppressedId}-${idx}`}
                className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-amber-500/30 bg-background/60 px-3 py-2"
              >
                <div>
                  <span className="font-semibold">{c.suppressedId}</span>{' '}
                  <span className="text-muted-foreground">(p{c.suppressedPriority})</span>{' '}
                  suppressed by <span className="font-semibold">{c.winnerId}</span>{' '}
                  <span className="text-muted-foreground">(p{c.winnerPriority})</span> in group{' '}
                  <code>{c.exclusiveGroup}</code>
                  {c.isPriorityTie && (
                    <Badge variant="destructive" className="ml-2 text-[10px]">
                      Priority Tie
                    </Badge>
                  )}
                </div>
                <span className="text-[11px] text-muted-foreground">
                  {formatInTimezone(c.detectedAtMs, timezone)}
                </span>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* Detailed issues list */}
      <div className="rounded-xl border bg-card">
        <div className="border-b px-4 py-3 flex items-center justify-between">
          <h3 className="text-sm font-semibold">Diagnostics ({analysis.issues.length})</h3>
          <span className="text-[11px] text-muted-foreground">
            Powered by validateEventConfiguration() & evaluateEventSchedule()
          </span>
        </div>
        {analysis.issues.length === 0 ? (
          <div className="flex items-center gap-2 px-4 py-6 text-xs text-emerald-700 dark:text-emerald-300">
            <CheckCircle2 size={16} />
            All event definitions, schedules, timezones, and plugin references passed validation.
          </div>
        ) : (
          <ul className="divide-y">
            {analysis.issues.map((issue) => (
              <li key={issue.id} className="flex flex-wrap items-start justify-between gap-2 px-4 py-3 text-xs">
                <div className="space-y-1 min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <SeverityBadge severity={issue.severity} />
                    <Badge variant="secondary" className="uppercase text-[10px]">
                      {issue.category}
                    </Badge>
                    <code className="text-[11px] text-muted-foreground">{issue.path}</code>
                  </div>
                  <p className="flex items-start gap-1.5">
                    {issue.severity === 'error' ? (
                      <AlertCircle size={13} className="mt-0.5 shrink-0 text-destructive" />
                    ) : (
                      <AlertTriangle size={13} className="mt-0.5 shrink-0 text-amber-600" />
                    )}
                    <span>{issue.message}</span>
                  </p>
                </div>
                {issue.eventId && (
                  <Button
                    type="button"
                    size="xs"
                    variant="outline"
                    onClick={() => onJumpToEvent(issue.eventId!)}
                  >
                    Inspect {issue.eventId}
                  </Button>
                )}
              </li>
            ))}
          </ul>
        )}
      </div>
    </div>
  )
}
