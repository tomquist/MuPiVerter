// Converts a MuPiBox Classic backup into a MuPiBox NG backup. Runs in the browser and in Node (tests, CLI).
import type { Database, SqlJsStatic } from 'sql.js'
import { resolveArdShows, type FetchFn } from './ard.ts'
import { readClassicBackup } from './classic.ts'
import { NG_SCHEMA_VERSION, NG_VERSION } from './ng-schema.ts'
import { openBaseDatabase, readBoxLanguages, writeDatabase } from './ngdb.ts'
import { classifyEntryName, DATABASE_NAME, makeManifest, MANIFEST_NAME, writeArchive, type ArchiveFile, type ArchiveProgress, type Manifest } from './ngzip.ts'
import { buildPlan, isLanguage, normalizeMedium, RESUME_ROW_LABEL, type Language } from './plan.ts'
import { isResumeEntry, planProgress, readResumeList } from './resume.ts'
import { isObject, type JsonObject, type Note } from './types.ts'
import { checkAdminPassword, errorMessage, hashAdminPassword } from './util.ts'
import { zip, type Entry, type FileEntry } from './zip.ts'

export { LANGUAGES, type Language } from './plan.ts'

export interface ConvertOptions {
  /** language of a fresh NG box (a merge keeps the language of the NG backup) */
  language?: string
  /** required for a fresh backup, optional for a merge */
  adminPassword?: string
  includeMedia?: boolean
  resumeCategory?: boolean
  resolveArd?: boolean
  /** take the play positions of the resume list over (default true) */
  playPositions?: boolean
  mode?: 'append' | 'replace'
}

export type Phase = 'read-classic' | 'read-ng' | 'hash-password' | 'ard' | 'plan' | 'database' | 'archive'
export type Progress = { phase: Phase } & Partial<ArchiveProgress>

export interface ConvertArgs {
  SQL: SqlJsStatic
  /** the Classic backup (ZIP or data.json) */
  classicFile: Blob
  /** an NG backup to merge into */
  baseFile?: Blob | null
  /** Classic's resume list (resume.json), for the play positions; a backup that holds one needs none */
  resumeFile?: Blob | null
  /** where the result goes; by default it is returned as a Blob */
  target?: WritableStream<Uint8Array> | null
  options?: ConvertOptions
  onProgress?: (progress: Progress) => void
  fetchFn?: FetchFn
  now?: Date
}

export interface ConvertResult {
  /** the NG backup, unless it was written to `target` */
  result: Blob | null
  report: Note[]
  stats: Record<string, number>
  /** the converted media or RFID cards include Spotify, which NG 1.1.2 and newer keep locked at first */
  usesSpotify: boolean
  manifest: Manifest
  fileName: string
}

interface NgBackup {
  db: Database | null
  version: number
  manifest: JsonObject
  files: ArchiveFile[]
  /** names outside NG's sections, left out as NG's restore does */
  ignored: string[]
  close: () => Promise<unknown>
}

/** Reads an NG backup to merge into: its database, manifest and other files. */
async function readBase(SQL: SqlJsStatic, file: Blob): Promise<NgBackup> {
  const reader = new zip.ZipReader(new zip.BlobReader(file))
  let entries: Entry[]
  try {
    entries = await reader.getEntries()
  } catch (error) {
    throw new Error(`The NG backup cannot be read: ${errorMessage(error)}`)
  }
  let manifest: unknown = null
  let dbEntry: FileEntry | null = null
  const files: ArchiveFile[] = []
  const ignored: string[] = []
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
    } else if (c.kind === 'ignored') {
      ignored.push(name) // NG leaves it out as well
    } else {
      throw new Error(`The NG backup contains a file NG would not restore (${name}). Use a backup downloaded from MuPiBox NG.`)
    }
  }
  if (!dbEntry) throw new Error('This is not a MuPiBox NG backup (database/mupibox.db is missing).')
  if (!isObject(manifest)) manifest = {}
  const m = manifest as JsonObject
  if (Number(m.format) > 2) throw new Error(`The NG backup has format ${m.format}, newer than this converter knows (2).`)
  const bytes = await dbEntry.getData(new zip.Uint8ArrayWriter())
  const base = openBaseDatabase(SQL, bytes)
  return { ...base, manifest: m, files, ignored, close: () => reader.close().catch(() => undefined) }
}

function stamp(date: Date): string {
  const p = (n: number) => String(n).padStart(2, '0')
  return `${date.getFullYear()}${p(date.getMonth() + 1)}${p(date.getDate())}-${p(date.getHours())}${p(date.getMinutes())}${p(date.getSeconds())}`
}

/** The file name the web page offers for a backup converted at `date` (local time). */
export function outputFileName(date: Date): string {
  return `mupibox-ng-backup-from-classic-${stamp(date)}.zip`
}

/** Converts a MuPiBox Classic backup into a MuPiBox NG backup. */
export async function convert({
  SQL,
  classicFile,
  baseFile = null,
  resumeFile = null,
  target = null,
  options = {},
  onProgress = () => {},
  fetchFn = globalThis.fetch,
  now = new Date(),
}: ConvertArgs): Promise<ConvertResult> {
  const step = (phase: Phase, extra: Partial<ArchiveProgress> = {}) => onProgress({ phase, ...extra })
  step('read-classic')
  const classic = await readClassicBackup(classicFile)
  let base: NgBackup | null = null
  try {
    const resumeList = resumeFile ? await readResumeList(resumeFile) : classic.resume
    if (baseFile) {
      step('read-ng')
      base = await readBase(SQL, baseFile)
    }

    let language: Language = isLanguage(options.language) ? options.language : 'de'
    if (base?.db) {
      const box = readBoxLanguages(base.db)
      const l = box && (box.admin_language || box.language)
      if (isLanguage(l)) language = l
    }

    const preNotes: Note[] = []
    let adminHash = ''
    if (options.adminPassword) {
      const problem = checkAdminPassword(options.adminPassword)
      if (problem) throw new Error(problem)
      step('hash-password')
      adminHash = await hashAdminPassword(options.adminPassword)
    } else if (!base) {
      throw new Error('Choose an admin password for the NG box: a full NG backup carries it, and NG asks for it after the restore.')
    }

    let ardShows: Map<string, string> | null = null
    let ardFailed = false
    if (options.resolveArd) {
      const ids: string[] = []
      const nfcTags = classic.nfc?.tags
      const tagList: unknown[] = Array.isArray(nfcTags) ? nfcTags : isObject(nfcTags) ? Object.values(nfcTags) : []
      const media = [...classic.library, ...tagList.map((t) => (isObject(t) ? t.media : null))]
      for (const m of media) {
        if (!isObject(m)) continue
        const it = normalizeMedium(m)
        if (it.kind === 'ard') ids.push(it.showId)
      }
      if (ids.length) {
        step('ard')
        try {
          ardShows = await resolveArdShows(ids, fetchFn)
        } catch (error) {
          preNotes.push({ level: 'warning', text: `${errorMessage(error)}; ARD shows were not taken over.` })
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
      keepsSettings: !!base,
    })
    for (const n of preNotes) plan.report.add(n.level, n.text)
    // the resume list, and the resume entries old Classic versions kept in data.json
    const resumeEntries = [...(resumeList ?? []), ...classic.library.filter(isResumeEntry)]
    if (options.playPositions !== false) {
      if (resumeEntries.length) {
        plan.progress = await planProgress(resumeEntries, plan.report, {
          media: classic.media,
          resumeRow: options.resumeCategory ? RESUME_ROW_LABEL[language] : null,
          now,
        })
      }
      if (base?.ignored.length) {
        plan.report.skip(`${base.ignored.length} file(s) of the NG backup outside NG's backup sections (such as ${base.ignored[0]}): NG's restore leaves them out as well.`)
      }
      if (resumeList === null && classic.media.length) {
        plan.report.info('The Classic backup holds no resume list (resume.json), so where local albums stopped is not taken over. Backups of Classic 5.1.8 and newer hold it; for an older box give its resume.json as well.')
      }
    }

    step('database')
    // writeDatabase owns (and closes) the database from here on
    const baseDb = base?.db ? { db: base.db, version: base.version } : null
    if (base) base.db = null
    const db = writeDatabase(SQL, plan, { base: baseDb, mode: options.mode === 'replace' ? 'replace' : 'append', adminHash, now })
    for (const n of db.notes) plan.report.add(n.level, n.text)

    // ---- files ---------------------------------------------------------------------------------------------------
    const files: ArchiveFile[] = [{ name: DATABASE_NAME, data: db.bytes }]
    const names = new Set([MANIFEST_NAME, DATABASE_NAME])
    const add = (f: ArchiveFile) => {
      const c = classifyEntryName(f.name)
      if (c.kind !== 'section') {
        plan.report.skip(`${f.name}: ${c.kind === 'error' ? c.error : 'NG does not restore it'}.`)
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

    // an NG backup of the current schema or newer keeps its version; an older one was upgraded to the current schema above
    const version = base && base.version >= NG_SCHEMA_VERSION && typeof base.manifest.version === 'string' && base.manifest.version ? base.manifest.version : NG_VERSION
    const manifest = makeManifest({ now, version, names: files.map((f) => f.name) })

    step('archive', { done: 0, total: 0 })
    const archive = { manifest, files, now, onProgress: (p: ArchiveProgress) => step('archive', p) }
    let result: Blob | null = null
    if (target) await writeArchive(target, archive)
    else result = (await writeArchive(new zip.BlobWriter('application/zip'), archive)) as Blob

    plan.report.stats.categories = plan.categories.length
    plan.report.stats.rows = db.rowsWritten
    plan.report.stats.rfidCards = db.cardsWritten
    if (plan.progress.length) plan.report.stats.playPositions = db.positionsWritten
    if (db.cardsWritten && !base) {
      plan.report.info(`NG reads the ${db.cardsWritten} RFID card(s) once its card reader is connected under Settings → Hardware → RFID.`)
    }
    const usesSpotify = !!plan.report.stats.spotifyItems || plan.rfid.some((c) => c.target_type.startsWith('spotify-'))
    if (usesSpotify) {
      plan.report.warn('NG 1.1.2 and newer keep Spotify locked, whatever the backup holds, until you enable it in the admin interface and confirm there that only adults use the box. NG says to leave Spotify off on boxes for children. Until then the converted Spotify media and cards do not play.')
    }
    return {
      result,
      report: plan.report.entries,
      stats: plan.report.stats,
      usesSpotify,
      manifest,
      fileName: outputFileName(now),
    }
  } finally {
    if (base?.db) base.db.close()
    await base?.close()
    await classic.close()
  }
}
