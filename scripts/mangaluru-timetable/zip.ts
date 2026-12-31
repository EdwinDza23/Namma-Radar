/** Minimal zero-dependency ZIP reader using Node's built-in `zlib.inflateRawSync`. */
import { inflateRawSync } from 'node:zlib'

const EOCD_SIG = 0x06054b50
const CD_SIG = 0x02014b50
const LFH_SIG = 0x04034b50

export function readZipTextEntries(
  bytes: Uint8Array,
  wantedNames: ReadonlySet<string>,
  maxEntryBytes = 100_000_000,
): Record<string, string> {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  let eocdOffset = -1
  const minOffset = Math.max(0, bytes.byteLength - 65_557)
  for (let i = bytes.byteLength - 22; i >= minOffset; i--) {
    if (view.getUint32(i, true) === EOCD_SIG) {
      eocdOffset = i
      break
    }
  }
  if (eocdOffset < 0) throw new Error('Invalid ZIP archive: end-of-central-directory not found')

  const totalEntries = view.getUint16(eocdOffset + 10, true)
  const cdOffset = view.getUint32(eocdOffset + 16, true)
  const decoder = new TextDecoder()
  const out: Record<string, string> = {}

  let pos = cdOffset
  for (let i = 0; i < totalEntries; i++) {
    if (pos + 46 > bytes.byteLength || view.getUint32(pos, true) !== CD_SIG) {
      throw new Error('Invalid ZIP archive: corrupt central directory entry')
    }
    const method = view.getUint16(pos + 10, true)
    const compressedSize = view.getUint32(pos + 20, true)
    const uncompressedSize = view.getUint32(pos + 24, true)
    const nameLen = view.getUint16(pos + 28, true)
    const extraLen = view.getUint16(pos + 30, true)
    const commentLen = view.getUint16(pos + 32, true)
    const localHeaderOffset = view.getUint32(pos + 42, true)
    const rawName = decoder.decode(bytes.subarray(pos + 46, pos + 46 + nameLen))
    pos += 46 + nameLen + extraLen + commentLen

    // Accept both root-level entries and single-folder archives.
    const baseName = rawName.includes('/') ? rawName.slice(rawName.lastIndexOf('/') + 1) : rawName
    if (!wantedNames.has(baseName)) continue
    if (uncompressedSize > maxEntryBytes) {
      throw new Error(`ZIP entry ${baseName} exceeds ${maxEntryBytes} bytes`)
    }
    if (localHeaderOffset + 30 > bytes.byteLength || view.getUint32(localHeaderOffset, true) !== LFH_SIG) {
      throw new Error(`Invalid ZIP archive: corrupt local header for ${baseName}`)
    }
    const lfhNameLen = view.getUint16(localHeaderOffset + 26, true)
    const lfhExtraLen = view.getUint16(localHeaderOffset + 28, true)
    const dataStart = localHeaderOffset + 30 + lfhNameLen + lfhExtraLen
    const dataEnd = dataStart + compressedSize
    if (dataEnd > bytes.byteLength) {
      throw new Error(`Invalid ZIP archive: truncated entry ${baseName}`)
    }
    const slice = bytes.subarray(dataStart, dataEnd)
    let raw: Uint8Array
    if (method === 0) {
      raw = slice
    } else if (method === 8) {
      raw = inflateRawSync(slice, { maxOutputLength: maxEntryBytes })
    } else {
      throw new Error(`Unsupported ZIP compression method ${method} for ${baseName}`)
    }
    out[baseName] = decoder.decode(raw)
  }

  return out
}
