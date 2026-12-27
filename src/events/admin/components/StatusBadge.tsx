import { Badge } from '../../../components/ui/badge'
import type { EventActivationMode, EventStatus } from '../../engine/event.types.ts'
import type { DiagnosticSeverity } from '../validation/schedule-validator.ts'

export function EventStatusBadge({ status }: { status: EventStatus }) {
  const styles: Record<EventStatus, string> = {
    active: 'bg-emerald-600/15 text-emerald-700 border-emerald-600/30 dark:text-emerald-300',
    scheduled: 'bg-sky-600/15 text-sky-700 border-sky-600/30 dark:text-sky-300',
    draft: 'bg-slate-500/15 text-slate-700 border-slate-500/30 dark:text-slate-300',
    paused: 'bg-amber-500/15 text-amber-800 border-amber-500/30 dark:text-amber-300',
    disabled: 'bg-rose-500/15 text-rose-700 border-rose-500/30 dark:text-rose-300',
    archived: 'bg-zinc-500/15 text-zinc-700 border-zinc-500/30 dark:text-zinc-300',
  }
  return (
    <Badge variant="outline" className={`capitalize ${styles[status]}`}>
      {status}
    </Badge>
  )
}

export function ActivationModeBadge({ mode }: { mode: EventActivationMode }) {
  return (
    <Badge variant="secondary" className="capitalize">
      {mode}
    </Badge>
  )
}

export function SeverityBadge({ severity }: { severity: DiagnosticSeverity }) {
  return (
    <Badge variant={severity === 'error' ? 'destructive' : 'outline'} className={severity === 'warning' ? 'border-amber-500/40 bg-amber-500/10 text-amber-800 dark:text-amber-300' : ''}>
      {severity}
    </Badge>
  )
}
