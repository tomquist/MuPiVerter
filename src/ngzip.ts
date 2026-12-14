// The NG backup archive: manifest.json, database/mupibox.db and the section files, with NG's naming rules.
import { zip, type FileEntry } from './zip.ts'

export const BACKUP_FORMAT = 2

/** NG's backup sections (name, path prefix in the ZIP, flat = files only, no sub folders). */
export interface Section {
  name: string
  prefix: string
  /** files only, no sub folders */
  flat: boolean
  /** restored only with "restore media" */
  media: boolean
  /** the names NG restores in a flat section; any other name makes it refuse the backup */
  keep?: (name: string) => boolean
}

const STATE_FILES = new Set(['custom-splash.jpg', 'splash-designer.json', 'splash-designer-background.jpg', 'app-background-custom.jpg', 'app-icon.png'])

export const SECTIONS: readonly Section[] = [
  // as NG's backupSections (internal/server/maintenance.go)
  { name: 'state', prefix: 'files/state/', flat: true, media: false, keep: (n) => STATE_FILES.has(n) },
  { name: 'sounds', prefix: 'files/sounds/', flat: true, media: false, keep: (n) => n.startsWith('custom_') },
  { name: 'artwork', prefix: 'files/artwork/', flat: true, media: false, keep: (n) => !n.startsWith('.') && !n.includes('.tmp-') },
  { name: 'media', prefix: 'media/', flat: false, media: true },
  { name: 'offline_podcasts', prefix: 'files/offline-podcasts/', flat: true, media: true, keep: (n) => !n.startsWith('.') && !n.endsWith('.part') },
]
export const MANIFEST_NAME = 'manifest.json'
export const DATABASE_NAME = 'database/mupibox.db'

/** Go's path.Clean, enough for archive names. */
function clean(p: string): string {
  const out: string[] = []
  for (const part of p.split('/')) {
    if (part === '' || part === '.') continue
    if (part === '..') {
      if (out.length && out[out.length - 1] !== '..') out.pop()
      else out.push('..')
      continue
    }
    out.push(part)
  }
  return (p.startsWith('/') ? '/' : '') + (out.join('/') || '.')
}

/** The section an archive name belongs to ('database', 'manifest', a section name) or an error message, as NG's planRestore sees it. */
export type EntryClass =
  | { kind: 'manifest' }
  | { kind: 'database' }
  | { kind: 'section'; section: string; media: boolean }
  /** outside every section: NG leaves it out without an error */
  | { kind: 'ignored' }
  | { kind: 'error'; error: string }

export function classifyEntryName(name: string): EntryClass {
  if (name === MANIFEST_NAME) return { kind: 'manifest' }
  if (name === DATABASE_NAME) return { kind: 'database' }
  if (!name || name.includes('\0') || clean(name) !== name || name.split('/').includes('..') || name.startsWith('/')) {
    return { kind: 'error', error: `backup contains an invalid path ${name}` }
  }
  for (const s of SECTIONS) {
    if (!name.startsWith(s.prefix)) continue
    const rel = name.slice(s.prefix.length)
    if (!rel || (s.flat && (rel.includes('/') || (s.keep && !s.keep(rel))))) return { kind: 'error', error: `backup contains an unexpected file ${name}` }
    return { kind: 'section', section: s.name, media: s.media }
  }
  return { kind: 'ignored' }
}

export function rfc3339(date: Date): string {
  return date.toISOString().replace(/\.\d+Z$/, 'Z')
}

export interface Manifest {
  format: number
  created_at: string
  version: string
  includes_media: boolean
  sections: string[]
}

export function makeManifest({ now, version, names }: { now: Date; version: string; names: Iterable<string> }): Manifest {
  const present = new Set(['database'])
  let includesMedia = false
  for (const name of names) {
    const c = classifyEntryName(name)
    if (c.kind === 'section') {
      present.add(c.section)
      if (c.media) includesMedia = true
    }
  }
  const order = ['database', ...SECTIONS.map((s) => s.name)]
  return {
    format: BACKUP_FORMAT,
    created_at: rfc3339(now),
    version,
    includes_media: includesMedia,
    sections: order.filter((s) => present.has(s)),
  }
}

/** A file of the archive: in memory, or copied from an entry of another ZIP. */
export type ArchiveFile = { name: string; data: Uint8Array | string; entry?: undefined } | { name: string; entry: FileEntry; size: number }

export interface ArchiveProgress {
  done: number
  total: number
  name?: string
}

/** What the archive is written to: a zip.js writer (e.g. BlobWriter) or a stream (e.g. a file). */
export type ArchiveTarget = zip.BlobWriter | zip.Uint8ArrayWriter | WritableStream<Uint8Array>

/** Writes the archive, manifest first. Returns what the target's writer returns (a Blob for a BlobWriter). */
export async function writeArchive<T extends ArchiveTarget>(
  target: T,
  { manifest, files, onProgress = () => {}, now = new Date() }: { manifest: Manifest; files: ArchiveFile[]; onProgress?: (p: ArchiveProgress) => void; now?: Date },
): Promise<unknown> {
  const sizeOf = (f: ArchiveFile) => (f.entry ? f.size : f.data.length)
  const total = files.reduce((sum, f) => sum + sizeOf(f), 0)
  // ZIP64 once the archive may pass 4 GiB (NG reads it with Go's archive/zip, which understands ZIP64)
  const zip64 = total > 0xf0000000
  const writer = new zip.ZipWriter(target, { zip64, useWebWorkers: false, keepOrder: true })
  let done = 0
  const report = (name: string) => onProgress({ done, total, name })
  try {
    await writer.add(MANIFEST_NAME, new zip.TextReader(JSON.stringify(manifest)), { level: 6, lastModDate: now })
    for (const f of files) {
      const media = f.name.startsWith('media/') || f.name.startsWith('files/artwork/') || f.name.startsWith('files/offline-podcasts/')
      const options = { level: media ? 0 : 6, lastModDate: f.entry?.lastModDate ?? now, zip64 }
      if (f.entry) {
        const size = f.size
        const counter = new TransformStream<Uint8Array, Uint8Array>({
          transform(chunk, controller) {
            done += chunk.length
            report(f.name)
            controller.enqueue(chunk)
          },
        })
        const copying = f.entry.getData(counter.writable)
        await Promise.all([copying, writer.add(f.name, counter.readable, { ...options, uncompressedSize: size })])
      } else {
        const reader = typeof f.data === 'string' ? new zip.TextReader(f.data) : new zip.Uint8ArrayReader(f.data)
        await writer.add(f.name, reader, options)
        done += f.data.length
        report(f.name)
      }
    }
    return await writer.close()
  } catch (error) {
    try {
      await writer.close()
    } catch {
      // already broken
    }
    throw error
  }
}
