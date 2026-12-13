// The NG backup archive: manifest.json, database/mupibox.db and the section files, with NG's naming rules.

export const BACKUP_FORMAT = 2

/** NG's backup sections (name, path prefix in the ZIP, flat = files only, no sub folders). */
export const SECTIONS = [
  { name: 'state', prefix: 'files/state/', flat: true, media: false },
  { name: 'sounds', prefix: 'files/sounds/', flat: true, media: false },
  { name: 'artwork', prefix: 'files/artwork/', flat: true, media: false },
  { name: 'media', prefix: 'media/', flat: false, media: true },
  { name: 'offline_podcasts', prefix: 'files/offline-podcasts/', flat: true, media: true },
]
export const MANIFEST_NAME = 'manifest.json'
export const DATABASE_NAME = 'database/mupibox.db'

/** Go's path.Clean, enough for archive names. */
function clean(p) {
  const out = []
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
export function classifyEntryName(name) {
  if (name === MANIFEST_NAME) return { kind: 'manifest' }
  if (name === DATABASE_NAME) return { kind: 'database' }
  if (!name || name.includes('\\') || clean(name) !== name || name.split('/').includes('..') || name.startsWith('/')) {
    return { error: `backup contains an invalid path ${name}` }
  }
  for (const s of SECTIONS) {
    if (!name.startsWith(s.prefix)) continue
    const rel = name.slice(s.prefix.length)
    if (!rel || (s.flat && rel.includes('/'))) return { error: `backup contains an unexpected file ${name}` }
    return { kind: 'section', section: s.name, media: s.media }
  }
  return { error: `backup contains an unexpected file ${name}` }
}

export function rfc3339(date) {
  return date.toISOString().replace(/\.\d+Z$/, 'Z')
}

export function makeManifest({ now, version, names }) {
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

/**
 * Writes the archive.
 * @param zip      zip.js module
 * @param target   a zip.js Writer (e.g. BlobWriter) or a WritableStream
 * @param files    [{ name, data: Uint8Array | string } | { name, entry (zip.js entry), size }]
 */
export async function writeArchive(zip, target, { manifest, files, onProgress = () => {}, now = new Date() }) {
  const total = files.reduce((sum, f) => sum + (f.entry ? f.size ?? f.entry.uncompressedSize ?? 0 : f.data.length ?? 0), 0)
  // ZIP64 once the archive may pass 4 GiB (NG reads it with Go's archive/zip, which understands ZIP64)
  const zip64 = total > 0xf0000000
  const writer = new zip.ZipWriter(target, { zip64, useWebWorkers: false, keepOrder: true })
  let done = 0
  const report = (name) => onProgress({ done, total, name })
  try {
    await writer.add(MANIFEST_NAME, new zip.TextReader(JSON.stringify(manifest)), { level: 6, lastModDate: now })
    for (const f of files) {
      const media = f.name.startsWith('media/') || f.name.startsWith('files/artwork/') || f.name.startsWith('files/offline-podcasts/')
      const options = { level: media ? 0 : 6, lastModDate: f.entry?.lastModDate ?? now, zip64 }
      if (f.entry) {
        const size = f.size ?? f.entry.uncompressedSize ?? 0
        const counter = new TransformStream({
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
        done += typeof f.data === 'string' ? f.data.length : f.data.length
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
