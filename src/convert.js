// Converts a MuPiBox Classic backup into a MuPiBox NG backup. Runs in the browser and in Node (tests, CLI).
import { resolveArdShows } from './ard.js'
import { readClassicBackup } from './classic.js'
import { NG_SCHEMA_VERSION, NG_VERSION } from './ng-schema.js'
import { openBaseDatabase, readBoxLanguages, writeDatabase } from './ngdb.js'
import { classifyEntryName, DATABASE_NAME, makeManifest, MANIFEST_NAME, writeArchive } from './ngzip.js'
import { buildPlan, LANGUAGES, normalizeMedium } from './plan.js'
import { checkAdminPassword, hashAdminPassword } from './util.js'

export { LANGUAGES }

/** Reads an NG backup to merge into: its database, manifest and other files. */
async function readBase(zip, SQL, file) {
  const reader = new zip.ZipReader(new zip.BlobReader(file))
  let entries
  try {
    entries = await reader.getEntries()
  } catch (error) {
    throw new Error(`The NG backup cannot be read: ${error.message}`)
  }
  let manifest = null
  let dbEntry = null
  const files = []
  for (const entry of entries) {
    if (entry.directory) continue
    const name = entry.filename
    const c = classifyEntryName(name)
    if (c.kind === 'manifest') {
      manifest = JSON.parse(await entry.getData(new zip.TextWriter()))
    } else if (c.kind === 'database') {
      if (dbEntry) throw new Error('The NG backup contains more than one database.')
      dbEntry = entry
    } else if (c.kind === 'section') {
      files.push({ name, entry, size: entry.uncompressedSize })
    } else {
      throw new Error(`The NG backup contains a file NG would not restore (${name}). Use a backup downloaded from MuPiBox NG.`)
    }
  }
  if (!dbEntry) throw new Error('This is not a MuPiBox NG backup (database/mupibox.db is missing).')
  if (manifest && Number(manifest.format) > 2) throw new Error(`The NG backup has format ${manifest.format}, newer than this converter knows (2).`)
  const bytes = await dbEntry.getData(new zip.Uint8ArrayWriter())
  const base = openBaseDatabase(SQL, bytes)
  return { ...base, manifest: manifest ?? {}, files, close: () => reader.close().catch(() => undefined) }
}

function stamp(date) {
  const p = (n) => String(n).padStart(2, '0')
  return `${date.getFullYear()}${p(date.getMonth() + 1)}${p(date.getDate())}-${p(date.getHours())}${p(date.getMinutes())}${p(date.getSeconds())}`
}

/**
 * @param args.zip          zip.js module
 * @param args.SQL          initialized sql.js module
 * @param args.classicFile  Blob/File of the Classic backup (ZIP or data.json)
 * @param args.baseFile     optional Blob/File of an NG backup to merge into
 * @param args.target       zip.js Writer or WritableStream for the result (default: BlobWriter)
 * @param args.options      { language, adminPassword, includeMedia, resumeCategory, resolveArd, mode: 'append'|'replace' }
 * @returns { result, report: [{level,text}], stats, manifest, fileName }
 */
export async function convert({ zip, SQL, classicFile, baseFile = null, target = null, options = {}, onProgress = () => {}, fetchFn = globalThis.fetch, now = new Date() }) {
  const step = (phase, extra = {}) => onProgress({ phase, ...extra })
  step('read-classic')
  const classic = await readClassicBackup(zip, classicFile)
  let base = null
  try {
    if (baseFile) {
      step('read-ng')
      base = await readBase(zip, SQL, baseFile)
    }

    let language = LANGUAGES.includes(options.language) ? options.language : 'de'
    if (base) {
      const box = readBoxLanguages(base.db)
      const l = box && (box.admin_language || box.language)
      if (LANGUAGES.includes(l)) language = l
    }

    const preNotes = []
    let adminHash = ''
    if (options.adminPassword) {
      const problem = checkAdminPassword(options.adminPassword)
      if (problem) throw new Error(problem)
      step('hash-password')
      adminHash = await hashAdminPassword(options.adminPassword)
    } else if (!base) {
      throw new Error('Choose an admin password for the NG box: a full NG backup carries it, and NG asks for it after the restore.')
    }

    let ardShows = null
    let ardFailed = false
    if (options.resolveArd) {
      const ids = []
      const media = [...classic.library, ...(Array.isArray(classic.nfc?.tags) ? classic.nfc.tags.map((t) => t?.media) : [])]
      for (const m of media) {
        if (!m || typeof m !== 'object') continue
        const it = normalizeMedium(m)
        if (it.kind === 'ard') ids.push(it.showId)
      }
      if (ids.length) {
        step('ard')
        try {
          ardShows = await resolveArdShows(ids, fetchFn)
        } catch (error) {
          preNotes.push({ level: 'warning', text: `${error.message}; ARD shows were not taken over.` })
          ardShows = null
          ardFailed = true
        }
      }
    }

    step('plan')
    const plan = await buildPlan(classic, {
      language,
      includeMedia: options.includeMedia !== false,
      resumeCategory: !!options.resumeCategory,
      ardShows,
      ardFailed,
    })
    for (const n of preNotes) plan.report.add(n.level, n.text)

    step('database')
    // writeDatabase owns (and closes) the database from here on
    const baseDb = base ? { db: base.db, version: base.version } : null
    if (base) base.db = null
    const db = writeDatabase(SQL, plan, { base: baseDb, mode: options.mode === 'replace' ? 'replace' : 'append', adminHash, now })
    for (const n of db.notes) plan.report.add(n.level, n.text)

    // ---- files ---------------------------------------------------------------------------------------------------
    const files = [{ name: DATABASE_NAME, data: db.bytes }]
    const names = new Set([MANIFEST_NAME, DATABASE_NAME])
    const add = (f) => {
      const c = classifyEntryName(f.name)
      if (c.error) {
        plan.report.skip(`${f.name}: ${c.error}.`)
        return
      }
      if (names.has(f.name)) {
        plan.report.warn(`${f.name} exists twice; the first one is kept.`)
        return
      }
      names.add(f.name)
      files.push(f)
    }
    if (base) for (const f of base.files) add(f)
    for (const a of plan.artwork) add({ name: `files/artwork/${a.name}`, entry: a.entry, size: a.entry.uncompressedSize })
    for (const m of plan.media) add({ name: `media/${m.path}`, entry: m.entry, size: m.size })

    // an NG backup of 1.1.0 or newer keeps its version; an older one was upgraded to 1.1.0's schema above
    const version = base && base.version >= NG_SCHEMA_VERSION && typeof base.manifest.version === 'string' && base.manifest.version ? base.manifest.version : NG_VERSION
    const manifest = makeManifest({ now, version, names: files.map((f) => f.name) })

    step('archive', { done: 0, total: 0 })
    const output = target ?? new zip.BlobWriter('application/zip')
    const result = await writeArchive(zip, output, { manifest, files, now, onProgress: (p) => step('archive', p) })

    plan.report.stats.categories = plan.categories.length
    plan.report.stats.rows = db.rowsWritten
    plan.report.stats.rfidCards = db.cardsWritten
    return {
      result,
      report: plan.report.entries,
      stats: plan.report.stats,
      manifest,
      fileName: `mupibox-ng-backup-from-classic-${stamp(now)}.zip`,
    }
  } finally {
    if (base?.db) base.db.close()
    await base?.close()
    await classic.close()
  }
}
