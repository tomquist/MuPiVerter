// Reads a MuPiBox Classic backup: the ZIP of the web app (Einstellungen › Backup, config or full) or a plain data.json.

const LIBRARY_ENTRIES = [
  'home/dietpi/.mupibox/Sonos-Kids-Controller-master/server/config/data.json',
  'home/dietpi/.mupibox/data/library/data.json',
]
const CONFIG_ENTRY = 'etc/mupibox/mupiboxconfig.json'
const MEDIA_DIR = 'home/dietpi/MuPiBox/media/'
const COVER_DIR = 'home/dietpi/MuPiBox/media/cover/'
const NFC_ENTRY = 'home/dietpi/.mupibox/data/extensions/data/nfc/tag-assignments.json'
const EXT_SETTINGS_DIR = 'home/dietpi/.mupibox/data/extensions/settings/'
const USERS_DIR = 'home/dietpi/.mupibox/data/users/'
const PHOTOS_DIR = 'home/dietpi/.mupibox/data/photos/'
const BACKGROUND = 'home/dietpi/MuPiBox/themes/custom-bg.jpg'
const MARKERS = [...LIBRARY_ENTRIES, CONFIG_ENTRY, NFC_ENTRY, MEDIA_DIR]

export const LIBRARY_CATEGORIES = ['audiobook', 'music', 'other']

const utf8 = new TextDecoder('utf-8', { fatal: true })

/** The name of a ZIP entry: Info-ZIP on the box stores UTF-8 names, not always with the UTF-8 flag. */
function entryName(entry) {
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

async function readText(zip, entry) {
  return entry.getData(new zip.TextWriter('utf-8'))
}

async function readJSON(zip, entry, what, notes) {
  try {
    return JSON.parse(await readText(zip, entry))
  } catch (error) {
    notes.push({ level: 'warning', text: `${what} could not be read: ${error.message}` })
    return null
  }
}

function looksLikeLibrary(value) {
  return Array.isArray(value) && value.every((m) => m && typeof m === 'object' && !Array.isArray(m))
}

/**
 * @param zip   the zip.js module
 * @param file  a Blob/File: the Classic backup ZIP or a data.json
 * @returns {{ library, libraryEntry, config, nfc, media, covers, background, users, extensions, photos, notes, prefix }}
 */
export async function readClassicBackup(zip, file) {
  const notes = []
  const head = new Uint8Array(await file.slice(0, 4).arrayBuffer())
  const isZip = head[0] === 0x50 && head[1] === 0x4b
  if (!isZip) {
    let library
    try {
      library = JSON.parse(await file.text())
    } catch {
      throw new Error('This file is neither a MuPiBox backup (ZIP) nor a data.json.')
    }
    if (!looksLikeLibrary(library)) throw new Error('This JSON file is not a MuPiBox library (data.json holds a list of media).')
    notes.push({ level: 'info', text: 'Only a data.json was given: no covers, NFC tags or local media are taken over.' })
    return { library, libraryEntry: 'data.json', config: null, nfc: null, media: [], covers: new Map(), background: null, users: [], extensions: [], photos: 0, notes, prefix: '', close: async () => undefined }
  }

  const reader = new zip.ZipReader(new zip.BlobReader(file))
  let entries
  try {
    entries = await reader.getEntries()
  } catch (error) {
    throw new Error(`The ZIP file cannot be read: ${error.message}`)
  }
  const files = []
  for (const entry of entries) {
    if (entry.directory) continue
    files.push({ name: entryName(entry), entry })
  }

  // Backups made by hand may sit in a folder of their own: find where the box's paths start.
  let prefix = null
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
  const byName = new Map()
  if (prefix !== null) {
    for (const f of files) if (f.name.startsWith(prefix)) byName.set(f.name.slice(prefix.length), f.entry)
  }

  let library = null
  let libraryEntry = ''
  for (const name of LIBRARY_ENTRIES) {
    if (byName.has(name)) {
      library = await readJSON(zip, byName.get(name), 'The library (data.json)', notes)
      libraryEntry = name
      break
    }
  }
  if (!library) {
    // a ZIP of something else holding a data.json
    const candidate = files.find((f) => f.name === 'data.json' || f.name.endsWith('/data.json'))
    if (candidate) {
      library = await readJSON(zip, candidate.entry, candidate.name, notes)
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
  if (library === null) {
    notes.push({ level: 'warning', text: 'The backup holds no library (data.json): only local media and NFC tags are taken over.' })
    library = []
  }

  const config = byName.has(CONFIG_ENTRY) ? await readJSON(zip, byName.get(CONFIG_ENTRY), 'mupiboxconfig.json', notes) : null
  const nfc = byName.has(NFC_ENTRY) ? await readJSON(zip, byName.get(NFC_ENTRY), 'The NFC tag assignments', notes) : null

  const media = []
  const covers = new Map()
  const otherMedia = new Set()
  const users = new Set()
  const extensions = []
  let photos = 0
  for (const [name, entry] of byName) {
    if (name.startsWith(COVER_DIR)) {
      const rel = name.slice(COVER_DIR.length)
      if (rel && !rel.includes('/')) covers.set(rel, entry)
    } else if (name.startsWith(MEDIA_DIR)) {
      const rel = name.slice(MEDIA_DIR.length)
      const top = rel.split('/')[0]
      if (LIBRARY_CATEGORIES.includes(top)) media.push({ path: rel, entry, size: entry.uncompressedSize })
      else otherMedia.add(top)
    } else if (name.startsWith(USERS_DIR)) {
      const id = name.slice(USERS_DIR.length).split('/')[0]
      if (id && id !== 'users.json') users.add(id)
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
    library,
    libraryEntry,
    config,
    nfc,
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
