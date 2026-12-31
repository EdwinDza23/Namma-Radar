/** npm run corrections -- <file>   add corrections approved on the /check page to data/overrides.json */
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { mergeCorrections } from './data/overrides.ts'

const DATA_DIR = join(import.meta.dirname, '../data')
const OVERRIDES_PATH = join(DATA_DIR, 'overrides.json')

const readIfPresent = (path: string) =>
  readFile(path, 'utf8').catch((error: NodeJS.ErrnoException) => {
    if (error.code === 'ENOENT') return null
    throw error
  })

async function main() {
  const [path, ...extra] = process.argv.slice(2)
  if (!path || extra.length > 0)
    throw new Error('Give one file, in quotes if its path has spaces: npm run corrections -- "path/to/approved-corrections.json"')
  const corrections = await readIfPresent(path)
  if (corrections === null) throw new Error(`There is no file at ${path}`)

  const { json, added, replaced } = mergeCorrections(await readIfPresent(OVERRIDES_PATH), corrections)
  await mkdir(DATA_DIR, { recursive: true })
  await writeFile(`${OVERRIDES_PATH}.tmp`, json)
  await rename(`${OVERRIDES_PATH}.tmp`, OVERRIDES_PATH)
  for (const text of added) console.log(`Added:    ${text}`)
  for (const text of replaced) console.log(`Replaced: ${text}`)
  console.log('Saved data/overrides.json. To use it, run "npm run data:offline", then restart "npm run check".')
}

main().catch((error: unknown) => {
  console.error(`\nStopped, nothing was changed: ${(error as Error).message}`)
  process.exitCode = 1
})
