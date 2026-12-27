import { useRef, useState } from 'react'
import { AlertCircle, CheckCircle2, Copy, Download, Upload, X } from 'lucide-react'
import { Badge } from '../../../components/ui/badge'
import { Button } from '../../../components/ui/button'
import type { ExportCatalogResult } from '../export/catalog-io.ts'
import type { StagedImportState } from '../hooks/use-events-admin.ts'

export type ImportExportPanelProps = {
  exportPreview: ExportCatalogResult
  onDownload: () => void
  onDownloadPack?: () => void
  selectedEventName?: string
  stagedImport: StagedImportState
  importErrors: readonly string[]
  onStageImport: (rawJson: string) => void
  onApplyImport: () => void
  onCancelImport: () => void
}

export function ImportExportPanel({
  exportPreview,
  onDownload,
  onDownloadPack,
  selectedEventName,
  stagedImport,
  importErrors,
  onStageImport,
  onApplyImport,
  onCancelImport,
}: ImportExportPanelProps) {
  const fileInputRef = useRef<HTMLInputElement | null>(null)
  const [rawInput, setRawInput] = useState('')
  const [copied, setCopied] = useState(false)

  const handleFileChange = async (file: File | undefined) => {
    if (!file) return
    const text = await file.text()
    setRawInput(text)
    onStageImport(text)
  }

  const handleCopy = async () => {
    if (!exportPreview.ok) return
    try {
      await navigator.clipboard.writeText(exportPreview.json)
      setCopied(true)
      setTimeout(() => setCopied(false), 1800)
    } catch {
      // Clipboard may be unavailable in headless contexts.
    }
  }

  return (
    <div className="grid gap-5 lg:grid-cols-2">
      {/* Export Card */}
      <section className="flex flex-col space-y-3 rounded-xl border bg-card p-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h3 className="text-sm font-semibold">Export events.json</h3>
            <p className="text-[11px] text-muted-foreground">
              Schema-validated static catalog ready for <code>src/events/configuration/events.json</code>.
            </p>
          </div>
          <Badge variant={exportPreview.ok ? 'default' : 'destructive'}>
            {exportPreview.ok ? 'Valid' : `${exportPreview.analysis.errorCount} error(s)`}
          </Badge>
        </div>

        <div className="flex flex-wrap gap-2">
          <Button
            type="button"
            size="sm"
            disabled={!exportPreview.ok}
            onClick={onDownload}
          >
            <Download size={14} />
            Download events.json
          </Button>
          <Button
            type="button"
            size="sm"
            variant="outline"
            disabled={!exportPreview.ok}
            onClick={handleCopy}
          >
            <Copy size={14} />
            {copied ? 'Copied!' : 'Copy JSON'}
          </Button>
          {onDownloadPack && selectedEventName && (
            <Button
              type="button"
              size="sm"
              variant="secondary"
              disabled={!exportPreview.ok}
              onClick={onDownloadPack}
            >
              <Download size={14} />
              Export &ldquo;{selectedEventName}&rdquo; Pack
            </Button>
          )}
        </div>

        {!exportPreview.ok && (
          <div className="flex items-start gap-2 rounded-lg border border-destructive/40 bg-destructive/10 p-3 text-xs text-destructive">
            <AlertCircle size={15} className="mt-0.5 shrink-0" />
            <span>{exportPreview.reason}</span>
          </div>
        )}

        <pre className="max-h-[360px] flex-1 overflow-auto rounded-lg border bg-muted/40 p-3 font-mono text-[11px] leading-relaxed">
          {exportPreview.ok
            ? exportPreview.json
            : '// Fix validation errors in the Editor or Validation tab before exporting.'}
        </pre>
      </section>

      {/* Import Card */}
      <section className="flex flex-col space-y-3 rounded-xl border bg-card p-4">
        <div>
          <h3 className="text-sm font-semibold">Import events.json</h3>
          <p className="text-[11px] text-muted-foreground">
            Upload or paste an existing catalog. It will be validated and previewed before applying.
          </p>
        </div>

        <input
          ref={fileInputRef}
          type="file"
          accept=".json,application/json"
          className="hidden"
          onChange={(e) => void handleFileChange(e.target.files?.[0])}
        />

        <div className="flex flex-wrap gap-2">
          <Button
            type="button"
            size="sm"
            variant="outline"
            onClick={() => fileInputRef.current?.click()}
          >
            <Upload size={14} />
            Upload JSON File
          </Button>
          <Button
            type="button"
            size="sm"
            variant="secondary"
            disabled={!rawInput.trim()}
            onClick={() => onStageImport(rawInput)}
          >
            Validate & Preview
          </Button>
        </div>

        <textarea
          aria-label="Import events JSON"
          rows={8}
          value={rawInput}
          onChange={(e) => setRawInput(e.target.value)}
          placeholder='{"schema": 1, "events": [ ... ]}'
          className="w-full rounded-lg border border-input bg-muted/20 p-3 font-mono text-[11px] outline-none focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/50"
        />

        {importErrors.length > 0 && (
          <div className="space-y-1.5 rounded-lg border border-destructive/40 bg-destructive/10 p-3 text-xs text-destructive">
            <div className="flex items-center gap-1.5 font-semibold">
              <AlertCircle size={14} />
              Import rejected ({importErrors.length} error{importErrors.length === 1 ? '' : 's'})
            </div>
            <ul className="list-disc pl-5 space-y-0.5 text-[11px]">
              {importErrors.slice(0, 8).map((err, i) => (
                <li key={i}>{err}</li>
              ))}
            </ul>
          </div>
        )}

        {stagedImport && (
          <div className="space-y-3 rounded-lg border border-emerald-600/40 bg-emerald-600/10 p-3 text-xs">
            <div className="flex items-center gap-1.5 font-semibold text-emerald-800 dark:text-emerald-300">
              <CheckCircle2 size={14} />
              {stagedImport.isPack
                ? `Valid Event Pack "${stagedImport.packMeta?.name}" ready to merge (${stagedImport.catalog.events.length} total events)`
                : `Valid catalog ready to apply (${stagedImport.catalog.events.length} events)`}
            </div>
            <div className="flex flex-wrap gap-2 text-[11px]">
              <Badge variant="outline">Added: {stagedImport.diff.addedIds.length}</Badge>
              <Badge variant="outline">Updated: {stagedImport.diff.updatedIds.length}</Badge>
              <Badge variant="outline">Removed: {stagedImport.diff.removedIds.length}</Badge>
              <Badge variant="secondary">
                Warnings: {stagedImport.analysis.warningCount}
              </Badge>
            </div>
            <p className="text-[11px] text-muted-foreground">
              Applying replaces draft event definitions in memory only. User preferences (
              <code>bmtcradar-christmas</code>, <code>namma-radar-events-state</code>) are never modified.
            </p>
            <div className="flex gap-2">
              <Button type="button" size="xs" onClick={onApplyImport}>
                Apply Imported Catalog
              </Button>
              <Button type="button" size="xs" variant="ghost" onClick={onCancelImport}>
                <X size={12} /> Cancel
              </Button>
            </div>
          </div>
        )}
      </section>
    </div>
  )
}
