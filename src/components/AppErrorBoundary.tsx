import { Component, type ErrorInfo, type ReactNode } from 'react'
import { AlertTriangle, RefreshCw } from 'lucide-react'

export interface AppErrorBoundaryProps {
  children: ReactNode
  /** Visual scope of the fallback UI. */
  variant?: 'app' | 'map' | 'panel'
  /** Optional heading override for localized or feature-specific boundaries. */
  title?: string
  /** Optional reset callback invoked when the user clicks "Try again". */
  onReset?: () => void
}

interface AppErrorBoundaryState {
  hasError: boolean
  message: string
}

/**
 * Reusable React error boundary that contains unexpected rendering or WebGL failures
 * without exposing stack traces or taking down the entire transit platform.
 */
export class AppErrorBoundary extends Component<AppErrorBoundaryProps, AppErrorBoundaryState> {
  state: AppErrorBoundaryState = { hasError: false, message: '' }

  static getDerivedStateFromError(error: Error): AppErrorBoundaryState {
    const raw = error?.message?.trim() ?? ''
    return {
      hasError: true,
      message: raw.slice(0, 180) || 'An unexpected rendering issue occurred.',
    }
  }

  componentDidCatch(_error: Error, _info: ErrorInfo) {
    // Keep error logging privacy-conscious; never log tokens, query strings, or user coordinates.
  }

  private handleReset = () => {
    this.setState({ hasError: false, message: '' })
    this.props.onReset?.()
  }

  render() {
    if (!this.state.hasError) {
      return this.props.children
    }

    const { variant = 'app', title } = this.props
    const heading =
      title ??
      (variant === 'map'
        ? 'Map view temporarily unavailable'
        : variant === 'panel'
          ? 'This panel encountered an error'
          : 'Something went wrong')

    return (
      <div
        className={`app-error-boundary is-${variant}`}
        role="alert"
        aria-live="assertive"
      >
        <div className="app-error-boundary-card">
          <AlertTriangle size={variant === 'map' ? 24 : 20} aria-hidden="true" />
          <h2>{heading}</h2>
          <p>{this.state.message}</p>
          <div className="app-error-boundary-actions">
            <button type="button" className="primary-button" onClick={this.handleReset}>
              <RefreshCw size={14} aria-hidden="true" />
              <span>Try again</span>
            </button>
            {variant === 'app' && (
              <button
                type="button"
                className="secondary-button"
                onClick={() => window.location.reload()}
              >
                Reload page
              </button>
            )}
          </div>
        </div>
      </div>
    )
  }
}
