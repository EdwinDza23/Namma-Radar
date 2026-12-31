import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { defineConfig, type Plugin } from 'vite'

/** Writes check-sw.js with the list of files that /check needs to open offline. */
function checkOffline(): Plugin {
  return {
    name: 'check-offline',
    apply: 'build',
    generateBundle: {
      order: 'post',
      handler(_options, bundle) {
        const page = bundle['check.html']
        if (page?.type !== 'asset') throw new Error('check.html was not built')
        const html = String(page.source)
        const files = [...html.matchAll(/(?:src|href)="([^"]+\.(?:js|css))"/g)].map((match) => match[1]!)
        if (files.length === 0) throw new Error('check.html has no scripts')
        const template = readFileSync(join(import.meta.dirname, 'src/check/sw.js'), 'utf8')
        // File names contain a hash of their content, so the page covers them all.
        const version = createHash('sha256').update(html).update(template).digest('hex').slice(0, 12)
        const source = template.replace('__VERSION__', version).replace('__FILES__', JSON.stringify(files))
        this.emitFile({ type: 'asset', fileName: 'check-sw.js', source })
      },
    },
  }
}

export default defineConfig({
  // A missing data file must be an error, not a copy of index.html.
  appType: 'mpa',
  worker: { format: 'es' },
  plugins: [checkOffline()],
  build: {
    // MapLibre alone is about 1 MB; there is nothing useful to split.
    chunkSizeWarningLimit: 1500,
    rolldownOptions: {
      input: { main: join(import.meta.dirname, 'index.html'), check: join(import.meta.dirname, 'check.html') },
    },
  },
})
