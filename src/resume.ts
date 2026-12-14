// Takes the play positions of Classic's resume list ("Weiterhören", resume.json) over into NG's playback progress, so
// NG's "Fortsetzen" row goes on where Classic stopped. Only local folders: NG keeps Spotify positions per Spotify
// account (the Classic backup does not name it), and Classic keeps no episode for a podcast position.
import type { MediaFile } from './classic.ts'
import { audioDuration, HEAD_BYTES, needsTail, TAIL_BYTES, type AudioBytes } from './duration.ts'
import { normalizeMedium, type Report } from './plan.ts'
import { isObject, type JsonObject } from './types.ts'
import { extname, shortHash, truncateBytes } from './util.ts'
import type { FileEntry } from './zip.ts'

/** A row of NG's playback_progress table. */
export interface ProgressRow {
  provider: 'local'
  account_id: ''
  /** NG's id of the track: the start of the SHA-256 of its path below the music folder */
  media_id: string
  position_ms: number
  duration_ms: number
  /** NG's id of the folder */
  context_id: string
  item_index: number
  updated_at: string
  title: string
  subtitle: string
  context_title: string
}

// Classic plays these from a local folder (spotify-control.js), sorted by name with numbers in order
const CLASSIC_AUDIO = /\.(mp3|flac|wav|wma|ogg|opus|m4a)$/i
// what NG plays from a folder
const NG_AUDIO = new Set(['.mp3', '.flac', '.ogg', '.opus', '.wav', '.m4a', '.m4b', '.aac'])
const byName = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' }).compare
/** NG 1.1.1 goes on in a folder from a position of at least this (store.go, LatestUnfinishedProgressInContext) … */
const RESUME_MIN_MS = 5000
/** … that is more than this before the end of its track. */
const RESUME_END_MS = 3000
const MAX_TEXT_BYTES = 512

/** Whether a Classic medium is an entry of the resume list (resume.json, or data.json of old versions). */
export const isResumeEntry = (m: JsonObject): boolean => m.isResume === true || m.category === 'resume'

/** Reads resume.json: a list of media. */
export async function readResumeList(file: Blob): Promise<JsonObject[]> {
  let list: unknown
  try {
    list = JSON.parse(await file.text())
  } catch {
    throw new Error('The resume list is not a JSON file (resume.json of the Classic box).')
  }
  if (!Array.isArray(list) || !list.every(isObject)) throw new Error('The resume list does not hold a list of media (resume.json of the Classic box).')
  return list
}

const num = (v: unknown, fallback: number): number => {
  const n = typeof v === 'number' ? v : typeof v === 'string' && v.trim() ? Number(v) : NaN
  return Number.isFinite(n) ? n : fallback
}

function playedAt(m: JsonObject): number {
  const t = num(m.lastPlayedAt, 0)
  return t > 0 && t < 8.64e15 ? t : 0
}

/** The first and last bytes of a file of the backup. */
async function readAudioBytes(entry: FileEntry, name: string, size: number): Promise<AudioBytes> {
  const read = async (keepTail: boolean): Promise<{ head: Uint8Array; tail: Uint8Array | null }> => {
    const head = new Uint8Array(Math.min(size, HEAD_BYTES))
    let filled = 0
    let chunks: Uint8Array[] = []
    let kept = 0
    const stop = new AbortController()
    const sink = new WritableStream<Uint8Array>({
      write(chunk) {
        if (filled < head.length) {
          const n = Math.min(chunk.length, head.length - filled)
          head.set(chunk.subarray(0, n), filled)
          filled += n
        }
        if (keepTail) {
          chunks.push(chunk.slice())
          kept += chunk.length
          while (chunks.length > 1 && kept - chunks[0]!.length >= TAIL_BYTES) kept -= chunks.shift()!.length
        } else if (filled >= head.length) {
          stop.abort()
        }
      },
    })
    try {
      await entry.getData(sink, { signal: stop.signal })
    } catch (error) {
      if (!stop.signal.aborted) throw error
    }
    if (!keepTail) return { head: head.subarray(0, filled), tail: null }
    const all = new Uint8Array(kept)
    let at = 0
    for (const c of chunks) {
      all.set(c, at)
      at += c.length
    }
    chunks = []
    return { head: head.subarray(0, filled), tail: all.subarray(Math.max(0, all.length - TAIL_BYTES)) }
  }
  const first = await read(false)
  if (!needsTail(name, first.head)) return { ...first, size }
  return { ...(await read(true)), size }
}

interface Candidate {
  entry: JsonObject
  /** the library folder of the medium */
  path: string
  track: number
  percent: number
  at: number
}

export interface ProgressOptions {
  /** the files the box holds below media/ (those of the backup) */
  media: MediaFile[]
  /** the name of the resume row NG goes on from; null when the backup gets none */
  resumeRow: string | null
  /** read the playing time of a file (to turn Classic's percent into milliseconds) */
  duration?: (file: MediaFile) => Promise<number | null>
  now: Date
}

/** Maps the resume list onto playback progress rows of NG. Reports what is not taken over. */
export async function planProgress(list: JsonObject[], report: Report, options: ProgressOptions): Promise<ProgressRow[]> {
  if (!list.length) return []
  const duration =
    options.duration ??
    (async (file: MediaFile) => {
      try {
        return audioDuration(file.path, await readAudioBytes(file.entry, file.path, file.size))
      } catch {
        return null
      }
    })

  // ---- which entries ---------------------------------------------------------------------------------------------
  const notTaken = { spotify: 0, rss: 0, other: 0 }
  const candidates = new Map<string, Candidate>() // by folder: the one played last
  for (const raw of list) {
    // a resume entry of old versions says "resume" where its category goes and keeps the category apart
    const m: JsonObject = raw.category === 'resume' && typeof raw.resumelocalalbum === 'string' ? { ...raw, category: raw.resumelocalalbum } : raw
    const type = typeof m.type === 'string' ? m.type : ''
    if (type !== 'library') {
      if (type === 'spotify') notTaken.spotify++
      else if (type === 'rss') notTaken.rss++
      else notTaken.other++
      continue
    }
    const it = normalizeMedium(m)
    if (it.kind !== 'local') {
      report.skip(`Play position of "${it.name || 'a local folder'}": ${it.kind === 'unsupported' ? it.reason : 'not a local folder'}.`)
      continue
    }
    const candidate: Candidate = {
      entry: m,
      path: it.path,
      track: Math.max(1, Math.trunc(num(m.resumelocalcurrentTracknr, 1))),
      percent: Math.max(0, Math.min(100, num(m.resumelocalprogressTime, 0))),
      at: playedAt(m),
    }
    const before = candidates.get(it.path)
    if (!before || candidate.at > before.at) candidates.set(it.path, candidate)
  }
  if (notTaken.spotify) report.skip(`${notTaken.spotify} Spotify play position(s) of the resume list: NG keeps them per Spotify account, which the Classic backup does not name.`)
  if (notTaken.rss) report.skip(`${notTaken.rss} podcast play position(s) of the resume list: Classic does not keep which episode played.`)
  if (notTaken.other) report.skip(`${notTaken.other} other play position(s) of the resume list (NAS, TIDAL, Audible …): NG cannot take them over.`)
  if (!candidates.size) return []
  if (!options.media.length) {
    report.skip(`${candidates.size} play position(s) of local folders: the backup holds no media files, so the tracks cannot be found (make a full backup on the Classic box).`)
    return []
  }

  // ---- the files of each folder -------------------------------------------------------------------------------------
  const folders = new Map<string, MediaFile[]>() // by folder path, normalized
  for (const file of options.media) {
    const slash = file.path.lastIndexOf('/')
    const folder = file.path.slice(0, slash).normalize('NFC')
    const list = folders.get(folder) ?? []
    list.push(file)
    folders.set(folder, list)
  }
  const nameOf = (file: MediaFile) => file.path.slice(file.path.lastIndexOf('/') + 1)

  const rows: ProgressRow[] = []
  for (const c of candidates.values()) {
    const name = c.path.split('/').pop() ?? c.path
    const skip = (why: string) => report.skip(`Play position of "${name}" (${c.path}): ${why}.`)
    const files = folders.get(c.path.normalize('NFC')) ?? []
    const classicList = files.filter((f) => CLASSIC_AUDIO.test(nameOf(f))).sort((a, b) => byName(nameOf(a), nameOf(b)))
    if (!classicList.length) {
      skip('the folder holds no audio files in the backup')
      continue
    }
    const file = classicList[c.track - 1]
    if (!file) {
      skip(`track ${c.track} is not in the folder (it holds ${classicList.length})`)
      continue
    }
    if (!NG_AUDIO.has(extname(file.path))) {
      skip(`NG does not play ${extname(file.path)} files`)
      continue
    }
    // NG finds the track by its id and corrects the index (it sorts by track number tags where there are some)
    const ngList = files.filter((f) => NG_AUDIO.has(extname(f.path))).sort((a, b) => byName(nameOf(a), nameOf(b)))
    const seconds = c.percent > 0 ? await duration(file) : null
    const durationMs = seconds ? Math.round(seconds * 1000) : 0
    // NG lists a position only when it is past the start (> 0). NG 1.1.1 also goes on in a folder played on its own,
    // from the newest position of at least 5 s that is more than 3 s before the end of its track; below that it starts
    // the folder from its first track. So a position in a later track is at least 5 s (Classic's own start of that track).
    let position = durationMs ? Math.round((durationMs * c.percent) / 100) : 0
    if (c.track > 1) position = Math.max(position, RESUME_MIN_MS)
    if (durationMs) position = Math.min(position, durationMs - RESUME_END_MS - 1)
    position = Math.max(1, position)
    if (c.percent > 0 && !durationMs) report.info(`Play position of "${name}": the length of ${nameOf(file)} is not known, NG goes on near the start of this track.`)
    const folderPath = file.path.slice(0, file.path.lastIndexOf('/'))
    const folderName = folderPath.split('/').pop() ?? folderPath
    rows.push({
      provider: 'local',
      account_id: '',
      media_id: await shortHash(file.path),
      position_ms: position,
      duration_ms: durationMs,
      context_id: await shortHash(folderPath),
      item_index: Math.max(0, ngList.indexOf(file)),
      updated_at: new Date(c.at || options.now.getTime()).toISOString(),
      title: truncateBytes(nameOf(file).replace(/\.[^.]+$/, ''), MAX_TEXT_BYTES),
      subtitle: truncateBytes(folderName, MAX_TEXT_BYTES),
      context_title: truncateBytes(folderName, MAX_TEXT_BYTES),
    })
    report.count('playPositions')
  }
  if (rows.length) {
    report.info(
      options.resumeRow
        ? `${rows.length} play position(s) of local folders were taken over from the Classic resume list; NG goes on there from the row "${options.resumeRow}" and, from NG 1.1.1 on, also when the folder is played.`
        : `${rows.length} play position(s) of local folders were taken over from the Classic resume list. NG 1.1.1 and newer also go on there when the folder is played; NG 1.1.0 only from a resume row (option "Continue listening").`,
    )
  }
  return rows
}
