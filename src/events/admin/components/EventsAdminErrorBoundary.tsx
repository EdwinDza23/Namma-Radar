import { Component, type ErrorInfo, type ReactNode } from 'react'
import { AlertCircle, RotateCcw, X } from 'lucide-react'
import { Button } from '../../../components/ui/button'

type Props = {
  children: ReactNode
  onClose: () => void
}

type State = {
  hasError: boolean
  message: string
}

/**
 * Isolates unexpected rendering errors inside the Events Studio Admin Dashboard
 * so the main Namma Radar map shell continues operating uninterrupted.
 */
export class EventsAdminErrorBoundary extends Component<Props, State> {
  override state: State = { hasError: false, message: '' }

  static getDerivedStateFromError(error: Error): State {
    return {
      hasError: true,
      message: error.message || 'An unexpected error occurred in Events Studio.',
    }
  }

  override componentDidCatch(error: Error, info: ErrorInfo) {
    console.error('Events Studio Admin error boundary caught:', error, info.componentStack)
  }

  private handleReset = () => {
    this.setState({ hasError: false, message: '' })
  }

  override render() {
    if (!this.state.hasError) return this.props.children

    return (
      <div
        role="alertdialog"
        aria-modal="true"
        aria-label="Events Studio error recovery"
        className="fixed inset-0 z-[100] flex items-center justify-center bg-background/95 p-6 text-foreground backdrop-blur"
      >
        <div className="w-full max-w-md space-y-4 rounded-xl border border-destructive/40 bg-card p-6 shadow-xl">
          <div className="flex items-start gap-3">
            <AlertCircle className="mt-0.5 shrink-0 text-destructive" size={20} />
            <div className="space-y-1">
              <h2 className="text-base font-semibold">Events Studio encountered an error</h2>
              <p className="text-xs text-muted-foreground">
                The live map and saved user preferences remain unaffected.
              </p>
              <p className="mt-2 rounded-md border bg-muted/40 p-2 font-mono text-[11px] text-destructive">
                {this.state.message}
              </p>
            </div>
          </div>
          <div className="flex flex-wrap justify-end gap-2">
            <Button type="button" size="sm" variant="outline" onClick={this.handleReset}>
              <RotateCcw size={14} />
              Retry Studio
            </Button>
            <Button type="button" size="sm" onClick={this.props.onClose}>
              <X size={14} />
              Return to Map
            </Button>
          </div>
        </div>
      </div>
    )
  }
}
