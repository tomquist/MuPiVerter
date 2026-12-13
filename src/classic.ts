// Reads a MuPiBox Classic backup: the ZIP of the web app (Einstellungen › Backup, config or full) or a plain data.json.
import { isObject, type JsonObject, type Note } from './types.ts'
import { errorMessage } from './util.ts'
import { zip, type Entry, type FileEntry } from './zip.ts'

const LIBRARY_ENTRIES = [
  'home/dietpi/.mupibox/Sonos-Kids-Controller-master/server/config/data.json',
  'home/dietpi/.mupibox/data/library/data.json',
]
// the resume list ("Weiterhören"): in a backup of a box with users in the folder of the user in place (USERS_DIR), in
// one without under its own name since Classic 5.1.8 (MuPiBox#225; before: not at all, a hand-made ZIP may hold it)
const RESUME_ENTRIES = [
  'home/dietpi/.mupibox/data/library/resume.json',
  'home/dietpi/.mupibox/Sonos-Kids-Controller-master/server/config/resume.json',
]
const CONFIG_ENTRY = 'etc/mupibox/mupiboxconfig.json'
const MEDIA_DIR = 'home/dietpi/MuPiBox/media/'
const COVER_DIR = 'home/dietpi/MuPiBox/media/cover/'
const NFC_ENTRY = 'home/dietpi/.mupibox/data/extensions/data/nfc/tag-assignments.json'
const EXT_SETTINGS_DIR = 'home/dietpi/.mupibox/data/extensions/settings/'
const USERS_DIR = 'home/dietpi/.mupibox/data/users/'
const USERS_LIST = `${USERS_DIR}users.json`
const PHOTOS_DIR = 'home/dietpi/.mupibox/data/photos/'
const BACKGROUND = 'home/dietpi/MuPiBox/themes/custom-bg.jpg'
const MARKERS = [...LIBRARY_ENTRIES, CONFIG_ENTRY, NFC_ENTRY, MEDIA_DIR]

export const LIBRARY_CATEGORIES: readonly string[] = ['audiobook', 'music', 'other']

/** A file below media/<audiobook|music|other>/ of the box. */
export interface MediaFile {
  /** path below media/, e.g. "audiobook/Artist/Album/01.mp3" */
  path: string
  entry: FileEntry
  size: number
}

export interface ClassicBackup {
  /** the media of data.json */
  library: JsonObject[]
  libraryEntry: string
  /** resume.json, when the backup holds it */
  resume: JsonObject[] | null
  config: JsonObject | null
  nfc: JsonObject | null
  media: MediaFile[]
  /** own covers by file name (media/cover/<name>) */
  covers: Map<string, FileEntry>
  background: FileEntry | null
  users: string[]
  extensions: string[]
  photos: number
  notes: Note[]
  prefix: string
  close: () => Promise<unknown>
}

const utf8 = new TextDecoder('utf-8', { fatal: true })

/** The name of a ZIP entry: Info-ZIP on the box stores UTF-8 names, not always with the UTF-8 flag. */
function entryName(entry: Entry): string {
  let name = entry.filename
  if (!entry.filenameUTF8 && entry.rawFilename) {
    try {
      name = utf8.decode(entry.rawFilename)
    } catch {
      // not UTF-8: keep zip.js' CP437 reading
    }
  }
  return name.replace(/\\/g, '/').replace(/^(\.\/)+/, '').replace(/^\/+/, '')
}

async function readJSON(entry: FileEntry, what: string, notes: Note[]): Promise<unknown> {
  try {
    return JSON.parse(await entry.getData(new zip.TextWriter('utf-8')))
  } catch (error) {
    notes.push({ level: 'warning', text: `${what} could not be read: ${errorMessage(error)}` })
    return null
  }
}

async function readObject(entry: FileEntry | undefined, what: string, notes: Note[]): Promise<JsonObject | null> {
  if (!entry) return null
  const value = await readJSON(entry, what, notes)
  if (value === null || isObject(value)) return value
  notes.push({ level: 'warning', text: `${what} is not a JSON object and was ignored.` })
  return null
}

function looksLikeLibrary(value: unknown): value is JsonObject[] {
  return Array.isArray(value) && value.every(isObject)
}

/** Reads `file`, the Classic backup ZIP or a data.json. */
export async function readClassicBackup(file: Blob): Promise<ClassicBackup> {
  const notes: Note[] = []
  const head = new Uint8Array(await file.slice(0, 4).arrayBuffer())
  const isZip = head[0] === 0x50 && head[1] === 0x4b
  if (!isZip) {
    let library: unknown
    try {
      library = JSON.parse(await file.text())
    } catch {
      throw new Error('This file is neither a MuPiBox backup (ZIP) nor a data.json.')
    }
    if (!looksLikeLibrary(library)) throw new Error('This JSON file is not a MuPiBox library (data.json holds a list of media).')
    notes.push({ level: 'info', text: 'Only a data.json was given: no covers, NFC tags or local media are taken over.' })
    return { library, libraryEntry: 'data.json', resume: null, config: null, nfc: null, media: [], covers: new Map(), background: null, users: [], extensions: [], photos: 0, notes, prefix: '', close: async () => undefined }
  }

  const reader = new zip.ZipReader(new zip.BlobReader(file))
  let entries: Entry[]
  try {
    entries = await reader.getEntries()
  } catch (error) {
    throw new Error(`The ZIP file cannot be read: ${errorMessage(error)}`)
  }
  const files: { name: string; entry: FileEntry }[] = []
  for (const entry of entries) {
    if (entry.directory) continue
    files.push({ name: entryName(entry), entry })
  }

  // Backups made by hand may sit in a folder of their own: find where the box's paths start.
  let prefix: string | null = null
  for (const marker of MARKERS) {
    for (const f of files) {
      const i = f.name.indexOf(marker)
      if (i >= 0 && (i === 0 || f.name[i - 1] === '/')) {
        prefix = f.name.slice(0, i)
        break
      }
    }
    if (prefix !== null) break
  }
  const byName = new Map<string, FileEntry>()
  if (prefix !== null) {
    for (const f of files) if (f.name.startsWith(prefix)) byName.set(f.name.slice(prefix.length), f.entry)
  }

  let library: unknown = null
  let libraryEntry = ''
  for (const name of LIBRARY_ENTRIES) {
    const entry = byName.get(name)
    if (entry) {
      library = await readJSON(entry, 'The library (data.json)', notes)
      libraryEntry = name
      break
    }
  }
  if (!library) {
    // a ZIP of something else holding a data.json
    const candidate = files.find((f) => f.name === 'data.json' || f.name.endsWith('/data.json'))
    if (candidate) {
      library = await readJSON(candidate.entry, candidate.name, notes)
      libraryEntry = candidate.name
    }
  }
  if (library !== null && !looksLikeLibrary(library)) {
    notes.push({ level: 'warning', text: `${libraryEntry} is not a list of media and was ignored.` })
    library = null
  }
  if (prefix === null && files.some((f) => f.name === 'database/mupibox.db')) {
    await reader.close()
    throw new Error('This is already a MuPiBox NG backup. Choose the backup of the Classic box here.')
  }
  if (prefix === null && library === null) {
    await reader.close()
    throw new Error('This ZIP file is not a MuPiBox Classic backup (no data.json, mupiboxconfig.json or media folder found).')
  }
  if (!looksLikeLibrary(library)) {
    notes.push({ level: 'warning', text: 'The backup holds no library (data.json): only local media and NFC tags are taken over.' })
    library = []
  }
  const media: MediaFile[] = []
  let resume: JsonObject[] | null = null
  // the user in place (users.json "current"): his things other than the library lie in his folder
  let currentUser = ''
  const usersList = byName.get(USERS_LIST)
  if (usersList) {
    const list = await readJSON(usersList, 'The list of users (users.json)', notes)
    if (isObject(list) && typeof list.current === 'string' && /^[a-z0-9]{2,12}$/.test(list.current)) currentUser = list.current
  }
  const resumeNames = currentUser ? [`${USERS_DIR}${currentUser}/library/resume.json`, ...RESUME_ENTRIES] : RESUME_ENTRIES
  for (const name of resumeNames) {
    const entry = byName.get(name)
    if (!entry) continue
    const list = await readJSON(entry, 'The resume list (resume.json)', notes)
    if (looksLikeLibrary(list)) resume = list
    else if (list !== null) notes.push({ level: 'warning', text: 'resume.json is not a list of media and was ignored.' })
    break
  }
  const result = {
    library: library as JsonObject[],
    resume,
    config: await readObject(byName.get(CONFIG_ENTRY), 'mupiboxconfig.json', notes),
    nfc: await readObject(byName.get(NFC_ENTRY), 'The NFC tag assignments', notes),
  }

  const covers = new Map<string, FileEntry>()
  const otherMedia = new Set<string>()
  const users = new Set<string>()
  const extensions: string[] = []
  let photos = 0
  for (const [name, entry] of byName) {
    if (name.startsWith(COVER_DIR)) {
      const rel = name.slice(COVER_DIR.length)
      if (rel && !rel.includes('/')) covers.set(rel, entry)
    } else if (name.startsWith(MEDIA_DIR)) {
      const rel = name.slice(MEDIA_DIR.length)
      const top = rel.split('/')[0] ?? ''
      if (LIBRARY_CATEGORIES.includes(top)) media.push({ path: rel, entry, size: entry.uncompressedSize })
      else otherMedia.add(top)
    } else if (name.startsWith(USERS_DIR)) {
      const id = name.slice(USERS_DIR.length).split('/')[0] ?? ''
      if (id && id !== 'users.json' && id !== currentUser) users.add(id)
    } else if (name.startsWith(EXT_SETTINGS_DIR)) {
      extensions.push(name.slice(EXT_SETTINGS_DIR.length).replace(/\.json$/, ''))
    } else if (name.startsWith(PHOTOS_DIR)) {
      photos++
    }
  }
  for (const top of otherMedia) {
    if (top) notes.push({ level: 'info', text: `media/${top}/ in the backup is not a library folder (audiobook, music, other) and is not taken over.` })
  }
  return {
    ...result,
    libraryEntry,
    media,
    covers,
    background: byName.get(BACKGROUND) ?? null,
    users: [...users],
    extensions,
    photos,
    notes,
    prefix: prefix ?? '',
    close: () => reader.close().catch(() => undefined),
  }
}
