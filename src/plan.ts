// Maps a MuPiBox Classic library onto the NG content model: categories, media rows, Spotify items, radio stations,
// RFID cards, artwork and media files. Pure data in, plan out; the database is written by ngdb.ts.
import { LIBRARY_CATEGORIES, type ClassicBackup, type MediaFile } from './classic.ts'
import { isObject, type JsonObject, type Level } from './types.ts'
import { byteLength, cleanPath, extname, shortHash, truncateBytes, uuidv4 } from './util.ts'
import type { ProgressRow } from './resume.ts'
import type { FileEntry } from './zip.ts'

export const LANGUAGES = ['de', 'en', 'fr', 'es', 'it', 'nl', 'sv'] as const
export type Language = (typeof LANGUAGES)[number]
export const isLanguage = (value: unknown): value is Language => LANGUAGES.includes(value as Language)

type Labels = Record<Language, string>

export const CATEGORY_LABELS: Record<string, Labels> = {
  audiobook: { de: 'Hörspiele', en: 'Audiobooks', fr: 'Livres audio', es: 'Audiolibros', it: 'Audiolibri', nl: 'Luisterboeken', sv: 'Ljudböcker' },
  music: { de: 'Musik', en: 'Music', fr: 'Musique', es: 'Música', it: 'Musica', nl: 'Muziek', sv: 'Musik' },
  other: { de: 'Sonstiges', en: 'Other', fr: 'Autres', es: 'Otros', it: 'Altro', nl: 'Overig', sv: 'Övrigt' },
  resume: { de: 'Weiterhören', en: 'Continue listening', fr: 'Reprendre', es: 'Seguir escuchando', it: 'Continua ad ascoltare', nl: 'Verder luisteren', sv: 'Fortsätt lyssna' },
}
export const RESUME_ROW_LABEL: Labels = { de: 'Fortsetzen', en: 'Continue', fr: 'Reprendre', es: 'Continuar', it: 'Continua', nl: 'Verdergaan', sv: 'Fortsätt' }

// Classic's MediaSorting of a tile -> NG's sort mode of a media entry
const SORT_MODES: Record<string, string> = {
  AlphabeticalAscending: 'alpha_asc',
  AlphabeticalDescending: 'alpha_desc',
  ReleaseDateAscending: 'date_asc',
  ReleaseDateDescending: 'date_desc',
}

const MAX_LABEL_BYTES = 160
export const MAX_SOURCE_REF_BYTES = 2048
const ARTWORK_EXTENSIONS = new Set(['.jpg', '.jpeg', '.png', '.webp', '.gif'])
// NG leaves these out of its own backups (unfinished files)
const isUnfinished = (name: string) => name.endsWith('.part') || name.includes('/.tmp-') || name.startsWith('.tmp-')

const str = (v: unknown): string => (typeof v === 'string' ? v.trim() : typeof v === 'number' ? String(v) : '')
/** user:password@ before the host; the address itself never goes into the report */
const LOGIN_IN_URL = /^https?:\/\/[^/?#]*@/i
const httpURL = (v: string) => /^https?:\/\/[^\s/]+/i.test(v)

/** A Spotify id from an id, a spotify: URI or an open.spotify.com link. */
function spotifyId(value: unknown, kind?: SpotifyType): string {
  const v = str(value)
  if (!v) return ''
  const link = /open\.spotify\.com\/(?:intl-[a-z-]+\/)?(album|artist|playlist|show|episode|track|audiobook)\/([A-Za-z0-9]+)/.exec(v)
  if (link) return !kind || link[1] === kind ? link[2] : ''
  const uri = /^spotify:(album|artist|playlist|show|episode|track|audiobook):([A-Za-z0-9]+)$/.exec(v)
  if (uri) return !kind || uri[1] === kind ? uri[2] : ''
  return /^[A-Za-z0-9]{1,64}$/.test(v) ? v : ''
}

/** "04a1-b2:c3" -> "04A1B2C3"; '' if it is no UID. */
export function normalizeUid(value: unknown): string {
  const uid = String(value ?? '').replace(/[^0-9A-Fa-f]/g, '').toUpperCase()
  return /^[0-9A-F]{4,40}$/.test(uid) ? uid : '' // NG takes at most 40 hex digits
}

/** Library folder of a Classic local medium ("audiobook/Artist/Album"), or ''. */
function localPath(m: JsonObject): string {
  let p = str(m.libraryPath)
  if (!p) {
    const category = str(m.category)
    const artist = str(m.artist)
    const title = str(m.title)
    if (!category || !artist) return ''
    p = title ? `${category}/${artist}/${title}` : `${category}/${artist}`
  }
  p = cleanPath(p.replace(/\\/g, '/').replace(/^\/+/, ''))
  if (p === '.' || p.startsWith('..') || p.split('/').some((s) => s === '..')) return ''
  return LIBRARY_CATEGORIES.includes(p.split('/')[0] ?? '') ? p : ''
}

export type SpotifyType = 'album' | 'artist' | 'playlist' | 'show'
const SPOTIFY_TYPES: readonly string[] = ['album', 'artist', 'playlist', 'show']

interface MediumBase {
  category: string
  /** the Classic tile it is shown under (the artist) */
  group: string
  name: string
  cover: string
  type: string
  sorting: string
}

/** What a Classic medium plays. */
export type Medium =
  | { kind: 'local'; path: string }
  | { kind: 'spotify'; spotifyType: SpotifyType; spotifyId: string }
  | { kind: 'radio'; url: string }
  | { kind: 'podcast'; url: string }
  | { kind: 'ard'; showId: string }
  | { kind: 'audible'; asin: string }
  | { kind: 'tidal'; tidalKind: string; tidalId: string }

export type NormalizedMedium = MediumBase & (Medium | { kind: 'unsupported'; reason: string })

/** One Classic medium as a normalized item, or why NG cannot take it over. */
export function normalizeMedium(m: JsonObject): NormalizedMedium {
  const effective = (field: string) => (m[`${field}_override`] !== undefined && m[`${field}_override`] !== null ? m[`${field}_override`] : m[field])
  let category = str(effective('category'))
  const artist = str(effective('artist'))
  const title = str(effective('title'))
  const cover = str(effective('cover'))
  const type = str(m.type)
  const base: MediumBase = { category, group: artist || title, name: title || artist, cover, type, sorting: str(m.sorting) }
  const unsupported = (reason: string): NormalizedMedium => ({ ...base, kind: 'unsupported', reason })

  if (type === 'library') {
    const path = localPath({ ...m, category: m.category, artist: m.artist, title: m.title })
    if (!path) return unsupported('local folder outside the library (audiobook, music, other)')
    const parts = path.split('/')
    const [top = '', group = top] = parts
    return { ...base, kind: 'local', path, category: top, group, name: parts[parts.length - 1] ?? group }
  }
  if (!LIBRARY_CATEGORIES.includes(category)) {
    if (category === 'nas' || type === 'nas') return unsupported('NAS media (set up the NAS in NG and add the folders there)')
    category = 'other'
    base.category = category
  }
  switch (type) {
    case 'spotify': {
      const playlist = spotifyId(m.playlistid, 'playlist')
      if (playlist) return { ...base, kind: 'spotify', spotifyType: 'playlist', spotifyId: playlist }
      const show = spotifyId(m.showid, 'show')
      if (show) return { ...base, kind: 'spotify', spotifyType: 'show', spotifyId: show }
      if (str(m.audiobookid)) return unsupported('Spotify audiobooks are not available in NG')
      const album = spotifyId(m.id, 'album') || spotifyId(m.spotify_url, 'album')
      if (album) return { ...base, kind: 'spotify', spotifyType: 'album', spotifyId: album }
      const artistId = spotifyId(m.artistid, 'artist')
      if (artistId) return { ...base, kind: 'spotify', spotifyType: 'artist', spotifyId: artistId }
      const fromUrl = /open\.spotify\.com\/(?:intl-[a-z-]+\/)?(playlist|show|artist)\/([A-Za-z0-9]+)/.exec(str(m.spotify_url))
      if (fromUrl?.[2] && SPOTIFY_TYPES.includes(fromUrl[1] ?? '')) return { ...base, kind: 'spotify', spotifyType: fromUrl[1] as SpotifyType, spotifyId: fromUrl[2] }
      if (str(m.query)) return unsupported('Spotify search queries are not available in NG')
      return unsupported('Spotify medium without album, artist, playlist or show id')
    }
    case 'radio': {
      const url = str(m.id)
      if (!httpURL(url)) return unsupported('radio station without a stream URL')
      return { ...base, kind: 'radio', url, name: title || artist || url }
    }
    case 'rss': {
      const id = str(m.id)
      const ard = /^ard:(\d{1,15})$/.exec(id)
      if (ard?.[1]) return { ...base, kind: 'ard', showId: ard[1] }
      if (!httpURL(id)) return unsupported('podcast without a feed URL')
      return { ...base, kind: 'podcast', url: id }
    }
    case 'audible': {
      const asin = str(m.id)
      if (!/^[A-Za-z0-9]{6,20}$/.test(asin)) return unsupported('Audible medium without ASIN')
      if (str(m.audibleKind) === 'series') return unsupported('Audible series are not available as a media source in NG; add the books one by one')
      return { ...base, kind: 'audible', asin }
    }
    case 'tidal': {
      const id = str(m.id)
      const tidalKind = str(m.tidalKind) || 'album'
      const ok = tidalKind === 'playlist' ? /^[A-Za-z0-9_-]{1,120}$/.test(id) : ['album', 'artist'].includes(tidalKind) && /^[0-9]{1,15}$/.test(id)
      if (!ok) return unsupported('TIDAL medium with an id NG does not accept')
      return { ...base, kind: 'tidal', tidalKind, tidalId: id }
    }
    case 'jellyfin':
      return unsupported('Jellyfin media must be added again in NG (the ids are tied to the Jellyfin server login)')
    case 'nas':
      return unsupported('NAS media (set up the NAS in NG and add the folders there)')
    default:
      return unsupported(`unknown media type "${type || '?'}"`)
  }
}

/** A medium of the library or of an NFC tag, as it goes into the plan. */
export type Item = MediumBase &
  Medium & {
    key: string
    origin: 'library' | 'nfc'
    /** set when the medium turned out not to be convertible after all */
    dropped?: boolean
    folder?: Folder
    urn?: string
    row?: Row
    station?: Station
    duplicateOf?: Item
  }

interface Folder {
  category: string
  name: string
  /** "audiobook/Artist" */
  path: string
  hasSubfolders: boolean
}

export interface SpotifyItem {
  id: string
  provider_type: SpotifyType
  provider_id: string
  provider_uri: string
  provider_name: string
  display_name: string
  artwork_url: string
  playback_sort: string
}

export interface Station {
  id: string
  name: string
  display_name: string
  stream_url: string
  artwork_url: string
  artwork_cache_path: string
}

/** A media entry (navigation row) of NG. `id` is given when the database is written. */
export interface Row {
  id?: string
  provider: string
  label: string
  source_type: string
  source_ref: string
  sort_mode: string
  display_mode: string
  collection: boolean
  flatten_children: boolean
  offline_cache_mode: string
  child_offline_downloads: boolean
  spotify: SpotifyItem[]
  radio: Station[]
  /** the rows a mixed collection holds */
  members: Row[] | null
}

export interface Category {
  key: string
  label: string
  sort_mode: string
  rows: Row[]
}

export interface RfidCard {
  tag_uid: string
  title: string
  target_type: string
  /** a navigation-row card points at a row whose id is known only once the database is written */
  target_id: string | Row
}

export interface ArtworkFile {
  name: string
  entry: FileEntry
}

/** NG's audio settings taken over from Classic (same 0–100 scale on both). */
export interface AudioSettings {
  startup_volume: number
  max_volume: number
}

export interface Plan {
  language: Language
  /** for a fresh NG box; a merge keeps the settings of the NG backup */
  audio: AudioSettings | null
  categories: Category[]
  rfid: RfidCard[]
  artwork: ArtworkFile[]
  media: MediaFile[]
  /** play positions (see resume.ts) */
  progress: ProgressRow[]
  report: Report
}

export interface PlanOptions {
  language: string
  includeMedia: boolean
  resumeCategory: boolean
  /** numeric ARD show id -> URN; null when the lookup did not run */
  ardShows: Map<string, string> | null
  ardFailed: boolean
  /** merging into an NG backup: its box settings stay */
  keepsSettings?: boolean
}

const itemKey = (it: Medium & { category: string; group: string }): string => {
  switch (it.kind) {
    case 'local':
      return `local:${it.path}`
    case 'spotify':
      return `spotify:${it.spotifyType}:${it.spotifyId}`
    case 'radio':
      return `radio:${it.category}:${it.group}:${it.url}`
    case 'podcast':
      return `podcast:${it.category}:${it.url}`
    case 'ard':
      return `ard:${it.category}:${it.showId}`
    case 'audible':
      return `audible:${it.category}:${it.asin}`
    case 'tidal':
      return `tidal:${it.category}:${it.tidalKind}:${it.tidalId}`
  }
}

function describe(m: JsonObject): string {
  const artist = str(m.artist_override ?? m.artist)
  const title = str(m.title_override ?? m.title)
  return [artist, title].filter(Boolean).join(' – ') || str(m.libraryPath) || str(m.id) || str(m.type) || 'medium'
}

export class Report {
  entries: { level: Level; text: string }[] = []
  stats: Record<string, number> = {}
  add(level: Level, text: string) {
    this.entries.push({ level, text })
  }
  info(text: string) {
    this.add('info', text)
  }
  warn(text: string) {
    this.add('warning', text)
  }
  skip(text: string) {
    this.add('skipped', text)
  }
  count(key: string, n = 1) {
    this.stats[key] = (this.stats[key] ?? 0) + n
  }
}

function label(text: unknown, fallback: string): string {
  const clean = String(text ?? '').replace(/\s+/g, ' ').trim() || fallback
  return truncateBytes(clean, MAX_LABEL_BYTES)
}

function newRow(provider: string, fields: Partial<Row> & { label: string }): Row {
  return {
    provider,
    source_type: '',
    source_ref: '',
    sort_mode: 'manual',
    display_mode: 'inherit',
    collection: false,
    flatten_children: false,
    offline_cache_mode: 'off',
    child_offline_downloads: false,
    spotify: [],
    radio: [],
    members: null,
    ...fields,
  }
}

/** The own cover of a Classic medium (".../cover/<name>" on the box) as a file of the backup, or null. */
function ownCover(cover: string, covers: Map<string, FileEntry>): ArtworkFile | null {
  if (!cover) return null
  let name = ''
  const m = /(?:^|\/)cover\/([^/?#]+)(?:[?#].*)?$/.exec(cover)
  if (m?.[1]) {
    try {
      name = decodeURIComponent(m[1])
    } catch {
      name = m[1]
    }
  }
  const entry = name ? covers.get(name) : undefined
  return entry ? { name, entry } : null
}

/** Maps the content of a Classic backup onto NG's content model. */
export async function buildPlan(classic: ClassicBackup, options: PlanOptions): Promise<Plan> {
  const language: Language = isLanguage(options.language) ? options.language : 'de'
  const report = new Report()
  for (const note of classic.notes) report.add(note.level, note.text)

  // ---- items of the library and of the NFC tags ------------------------------------------------------------------
  const items: Item[] = []
  const byKey = new Map<string, Item>()
  let duplicates = 0
  /** Adds a medium once; returns the item that stands for it and whether it is new. */
  const addItem = (medium: MediumBase & Medium, origin: Item['origin']): { item: Item; added: boolean } => {
    const key = itemKey(medium)
    const known = byKey.get(key)
    if (known) {
      if (origin === 'library') duplicates++
      return { item: known, added: false }
    }
    const item: Item = { ...medium, key, origin }
    byKey.set(key, item)
    items.push(item)
    return { item, added: true }
  }
  const spotifyPlaces = new Map<string, MediumBase>()
  for (const m of classic.library) {
    if (!isObject(m)) continue
    if (m.isResume === true || m.category === 'resume') continue
    const it = normalizeMedium(m)
    if (it.kind === 'unsupported') {
      report.skip(`${describe(m)}: ${it.reason}.`)
      report.count('skipped')
      continue
    }
    if (it.kind === 'spotify') {
      // NG keeps a Spotify album, playlist ... in one place only (its id is unique)
      const id = `${it.spotifyType}:${it.spotifyId}`
      const first = spotifyPlaces.get(id)
      if (first && (first.category !== it.category || first.group !== it.group)) {
        report.warn(`${describe(m)}: the same Spotify ${it.spotifyType} is in more than one place in Classic; NG allows one place, it stays under "${first.group}".`)
        continue
      }
      spotifyPlaces.set(id, it)
    }
    addItem(it, 'library')
  }

  if (duplicates) report.info(`${duplicates} entr${duplicates === 1 ? 'y appears' : 'ies appear'} twice in the Classic library; each is taken over once.`)
  for (const it of items) {
    if (it.kind === 'spotify' && !it.name) {
      it.name = `Spotify ${it.spotifyType} ${it.spotifyId}`
      it.group = it.name
      report.warn(`A Spotify ${it.spotifyType} (${it.spotifyId}) has no name in the Classic library; it is called "${it.name}" in NG. Rename it in the NG admin if you like.`)
    }
  }

  // NFC tags: { tags: [...] } (tag-assignments.json) or { tags: { uid: {...} } } (tags.json)
  const tags: { uid: string; title: string; item: Item }[] = []
  if (classic.nfc) {
    const nfcTags = classic.nfc.tags
    const source: unknown[] = Array.isArray(nfcTags)
      ? nfcTags
      : isObject(nfcTags)
        ? Object.entries(nfcTags).map(([uid, t]) => ({ uid, ...(isObject(t) ? t : {}) }))
        : []
    const seen = new Set<string>()
    for (const t of source) {
      if (!isObject(t)) continue
      const uid = normalizeUid(t.uid)
      if (!uid || !isObject(t.media)) continue
      if (seen.has(uid)) continue
      seen.add(uid)
      const title = str(t.title) || describe(t.media)
      const it = normalizeMedium(t.media)
      if (it.kind === 'unsupported') {
        report.skip(`RFID card ${uid} (${title}): ${it.reason}.`)
        report.count('rfidSkipped')
        continue
      }
      const { item: canonical, added } = addItem(it, 'nfc')
      if (added) {
        report.info(`RFID card ${uid} (${title}) plays a medium that is not in the Classic library; it was added to the category "${CATEGORY_LABELS[it.category]?.[language] ?? it.category}".`)
      }
      tags.push({ uid, title, item: canonical })
    }
    if (classic.nfc.flex) report.info('The Classic "flex tag" (always plays the medium chosen last) has no counterpart in NG and was not taken over.')
  }

  // ---- local folders -------------------------------------------------------------------------------------------
  const folders = new Map<string, Folder>() // by "audiobook/Artist"
  const addFolder = (category: string, name: string, deeper: boolean): Folder => {
    const key = `${category}/${name}`
    const f = folders.get(key) ?? { category, name, path: key, hasSubfolders: false }
    f.hasSubfolders = f.hasSubfolders || deeper
    folders.set(key, f)
    return f
  }
  const mediaFiles: MediaFile[] = []
  let looseFiles = 0
  let hiddenFiles = 0
  for (const file of classic.media) {
    const parts = file.path.split('/')
    if (parts.some((p) => p.startsWith('.')) || isUnfinished(file.path)) {
      hiddenFiles++
      continue
    }
    if (parts.some((p) => p === '' || p === '..') || file.path.includes('\\')) {
      report.skip(`media/${file.path}: a file name NG cannot restore.`)
      continue
    }
    mediaFiles.push(file)
    if (parts.length < 3) {
      looseFiles++
      continue
    }
    addFolder(parts[0] ?? '', parts[1] ?? '', parts.length >= 4)
  }
  if (looseFiles) report.info(`${looseFiles} file(s) lie directly in a category folder (not in an artist folder); Classic does not show them either. They are copied but get no media entry.`)
  if (hiddenFiles) report.info(`${hiddenFiles} hidden or unfinished file(s) in the media folder were left out.`)
  for (const it of items) {
    if (it.kind !== 'local') continue
    const parts = it.path.split('/')
    const [category, artist] = parts
    if (!category || !artist) {
      report.skip(`Local medium "${it.path}": a whole category folder cannot be one medium.`)
      it.dropped = true
      continue
    }
    it.folder = addFolder(category, artist, parts.length >= 3)
  }

  // ---- ARD shows -----------------------------------------------------------------------------------------------
  for (const it of items) {
    if (it.kind !== 'ard') continue
    const urn = options.ardShows?.get(it.showId)
    if (urn) {
      it.urn = urn
    } else {
      const why = options.ardShows ? 'ARD Audiothek does not know this show id (any more)' : options.ardFailed ? 'the online lookup of the show at ARD Audiothek failed' : 'the online lookup of ARD shows was switched off'
      report.skip(`ARD show "${it.name}" (ard:${it.showId}): ${why}; add it again in NG under ARD Sounds.`)
      it.dropped = true
    }
  }

  // ---- groups (Classic: the tiles of a category, one per artist) -----------------------------------------------
  interface Group {
    category: string
    name: string
    folder: Folder | null
    spotify: Item[]
    radio: Item[]
    singles: Item[]
    sorting: string
  }
  const groups = new Map<string, Group>()
  const groupOf = (category: string, name: string): Group => {
    const key = `${category}\u0000${name}`
    let g = groups.get(key)
    if (!g) {
      g = { category, name, folder: null, spotify: [], radio: [], singles: [], sorting: '' }
      groups.set(key, g)
    }
    return g
  }
  for (const f of folders.values()) groupOf(f.category, f.name).folder = f
  const podcastFeeds = new Map<string, Item>()
  for (const it of items) {
    if (it.dropped || it.kind === 'local') continue
    const g = groupOf(it.category, it.group || it.name || it.key)
    if (!g.sorting && SORT_MODES[it.sorting]) g.sorting = it.sorting
    if (it.kind === 'spotify' && (it.spotifyType === 'album' || it.spotifyType === 'artist')) g.spotify.push(it)
    else if (it.kind === 'radio') g.radio.push(it)
    else if (it.kind === 'podcast') {
      const feedKey = `${it.category}\u0000${it.url}`
      if (podcastFeeds.has(feedKey)) {
        it.duplicateOf = podcastFeeds.get(feedKey)
        continue
      }
      podcastFeeds.set(feedKey, it)
      g.singles.push(it)
    } else g.singles.push(it)
  }

  // ---- rows ----------------------------------------------------------------------------------------------------
  const categories = new Map<string, Category>()
  const categoryOf = (key: string): Category => {
    let c = categories.get(key)
    if (!c) {
      c = { key, label: CATEGORY_LABELS[key]?.[language] ?? key, sort_mode: 'alpha_asc', rows: [] }
      categories.set(key, c)
    }
    return c
  }
  const artwork: ArtworkFile[] = []
  const artworkNames = new Set<string>()

  for (const g of groups.values()) {
    const rows: Row[] = []
    if (g.folder) {
      rows.push(newRow('local-library', { source_type: 'path', source_ref: g.folder.path, label: label(g.folder.name, g.folder.path), collection: g.folder.hasSubfolders }))
      report.count('localFolders')
    }
    if (g.spotify.length) {
      const row = newRow('spotify', { label: label(g.spotify.length > 1 ? g.name : g.spotify[0]?.name, 'Spotify'), collection: g.spotify.length > 1 })
      // the order Classic showed the albums of the tile in
      const sortMode = SORT_MODES[g.sorting]
      if (g.spotify.length > 1 && sortMode) row.sort_mode = sortMode
      for (const it of g.spotify) {
        if (it.kind === 'spotify') row.spotify.push(spotifyItem(it))
        it.row = row
      }
      rows.push(row)
      report.count('spotifyItems', g.spotify.length)
    }
    if (g.radio.length) {
      const row = newRow('radio', { label: label(g.radio.length > 1 ? g.name : g.radio[0]?.name, 'Radio'), collection: g.radio.length > 1 })
      for (const it of g.radio) {
        if (it.kind !== 'radio') continue
        const station: Station = {
          id: `radio-${uuidv4()}`, // as NG names its stations (store/radio.go)
          name: label(it.name, it.url),
          display_name: label(it.name, it.url),
          stream_url: it.url,
          artwork_url: '',
          artwork_cache_path: '',
        }
        const own = ownCover(it.cover, classic.covers)
        const ext = own ? extname(own.name) : ''
        if (own && ARTWORK_EXTENSIONS.has(ext)) {
          const file = (await shortHash(`radio:${station.id}`)) + (ext === '.jpeg' ? '.jpg' : ext)
          // NG keeps the served path, not the file name: the UI loads the cover from it as it stands
          station.artwork_cache_path = `/api/artwork/${file}`
          if (!artworkNames.has(file)) {
            artworkNames.add(file)
            artwork.push({ name: file, entry: own.entry })
          }
        } else if (httpURL(it.cover) && !/\/cover\//.test(it.cover)) {
          station.artwork_url = it.cover
        }
        row.radio.push(station)
        it.row = row
        it.station = station
      }
      rows.push(row)
      report.count('radioStations', g.radio.length)
    }
    for (const it of g.singles) {
      let row: Row
      if (it.kind === 'spotify') {
        row = newRow('spotify', { label: label(it.name, 'Spotify') })
        row.spotify.push(spotifyItem(it))
        report.count('spotifyItems')
      } else if (it.kind === 'podcast') {
        row = newRow('podcast', { source_type: 'feed', source_ref: it.url, label: label(it.name, it.url) })
        report.count('podcasts')
        if (LOGIN_IN_URL.test(it.url)) report.warn(`Podcast "${it.name || 'without a name'}": its address holds a login (user:password@…). NG 1.1.2 and newer refuse such addresses, so it does not play there.`)
      } else if (it.kind === 'ard') {
        const urn = it.urn ?? ''
        row = newRow('ard-sounds', { source_type: 'show', source_ref: urn, label: label(it.name, urn) })
        report.count('ardShows')
      } else if (it.kind === 'audible') {
        row = newRow('audible', { source_type: 'book', source_ref: it.asin, label: label(it.name, it.asin) })
        report.count('audibleBooks')
      } else if (it.kind === 'tidal') {
        row = newRow('tidal', { source_type: it.tidalKind, source_ref: it.tidalId, label: label(it.name, 'TIDAL') })
        report.count('tidalItems')
      } else continue
      if (byteLength(row.source_ref) > MAX_SOURCE_REF_BYTES) {
        report.skip(`"${row.label}": its address is longer than NG accepts.`)
        continue
      }
      it.row = row
      rows.push(row)
    }
    if (!rows.length) continue
    const category = categoryOf(g.category)
    const [only] = rows
    if (only && rows.length === 1) {
      category.rows.push(only)
    } else {
      // Several kinds of media under one Classic tile: a mixed collection with the tile's name holds them.
      for (const r of rows) if (r.provider === 'local-library') r.collection = true
      const mixed = newRow('mixed-collection', { source_type: 'rows', label: label(g.name, 'Collection'), collection: true, members: rows })
      category.rows.push(mixed, ...rows)
      report.count('mixedCollections')
    }
  }
  for (const it of items) {
    if (it.duplicateOf) it.row = it.duplicateOf.row
  }

  if (options.resumeCategory) {
    const c = categoryOf('resume')
    c.sort_mode = 'manual'
    c.rows.push(newRow('resume-list', { source_type: 'limit', source_ref: '10', label: RESUME_ROW_LABEL[language] }))
  }

  // ---- RFID cards ----------------------------------------------------------------------------------------------
  const rfid: RfidCard[] = []
  for (const { uid, title, item } of tags) {
    const skip = (why: string) => {
      report.skip(`RFID card ${uid} (${title}): ${why}.`)
      report.count('rfidSkipped')
    }
    let binding: { target_type: string; target_id: string | Row } | null = null
    if (item.dropped) {
      skip('its medium was not taken over')
      continue
    }
    switch (item.kind) {
      case 'local': {
        const parts = item.path.split('/')
        if (parts.length < 3 && item.folder?.hasSubfolders) {
          skip('it points at a whole artist folder; NG cards play one album folder')
          break
        }
        binding = { target_type: 'local-folder', target_id: await shortHash(item.path) }
        break
      }
      case 'spotify':
        if (item.spotifyType === 'album') binding = { target_type: 'spotify-album', target_id: item.spotifyId }
        else if (item.spotifyType === 'playlist' && item.row) binding = { target_type: 'navigation-row', target_id: item.row }
        else skip(`NG cards cannot play a Spotify ${item.spotifyType}`)
        break
      case 'radio':
        if (item.station) binding = { target_type: 'radio-station', target_id: item.station.id }
        else skip('the radio station was not taken over')
        break
      case 'podcast':
      case 'ard':
        if (item.row) binding = { target_type: 'navigation-row', target_id: item.row }
        else skip('the podcast was not taken over')
        break
      case 'audible':
        binding = { target_type: 'audible-book', target_id: item.asin }
        break
      case 'tidal':
        skip('NG cards cannot play TIDAL media')
        break
    }
    if (binding) {
      rfid.push({ tag_uid: uid, title, ...binding })
      report.count('rfidCards')
    }
  }

  // ---- files ---------------------------------------------------------------------------------------------------
  const media = options.includeMedia ? mediaFiles : []
  if (!options.includeMedia && mediaFiles.length) {
    report.info(`${mediaFiles.length} media file(s) of the Classic backup were left out (option "include media" is off). Copy them to /srv/mupibox/music on the NG box keeping the folders (audiobook/…, music/…, other/…).`)
  }
  if (options.includeMedia) report.count('mediaFiles', media.length)
  if (folders.size && !mediaFiles.length) {
    report.info('The Classic backup holds no media files (a config backup): the local media entries point at folders that must be copied to /srv/mupibox/music on the NG box with the same names (audiobook/<artist>/<album>, music/…, other/…).')
  }

  // ---- what NG does not take over ------------------------------------------------------------------------------
  let audio: AudioSettings | null = null
  if (classic.config) {
    const c = classic.config
    const mupibox = isObject(c.mupibox) ? c.mupibox : {}
    audio = audioSettings(mupibox)
    if (audio) {
      report.count('settings')
      if (options.keepsSettings) {
        report.info(`Classic volumes (startup ${audio.startup_volume}, maximum ${audio.max_volume}) were not applied: the settings of the NG backup are kept.`)
        audio = null
      } else {
        report.info(`Startup volume ${audio.startup_volume} and maximum volume ${audio.max_volume} were taken over from Classic.`)
      }
    }
    const host = str(mupibox.host)
    report.info(`Other box settings of Classic are not converted (NG has its own hardware, display and parental control settings)${host ? `; the Classic host name was "${host}"` : ''}.`)
    if (isObject(c.spotify) && (c.spotify.clientId || c.spotify.username || c.spotify.refreshToken)) report.info('Spotify: sign in again in NG under Providers & services; Classic credentials are not portable.')
  }
  if (classic.users.length) report.info(`The backup holds ${classic.users.length} further Classic user profile(s); only the library of the active user is converted.`)
  if (classic.background) report.info('The own Classic theme background is not taken over; NG has its own themes.')

  const ordered = ['audiobook', 'music', 'other', 'resume'].map((k) => categories.get(k)).filter((c): c is Category => !!c)
  return { language, audio, categories: ordered, rfid, artwork, media, progress: [], report }
}

/** Classic's startVolume/maxVolume ("40", "80": percent, like NG's) as NG audio settings; null if unusable. */
export function audioSettings(mupibox: JsonObject): AudioSettings | null {
  const volume = (v: unknown) => {
    const s = str(v)
    return /^\d{1,3}$/.test(s) ? Number(s) : NaN
  }
  const max = volume(mupibox.maxVolume)
  const start = volume(mupibox.startVolume)
  if (Number.isNaN(max) && Number.isNaN(start)) return null
  // NG: max_volume 1..100, startup_volume 0..max_volume
  const max_volume = Number.isNaN(max) ? 100 : Math.min(100, Math.max(1, max))
  const startup_volume = Number.isNaN(start) ? Math.min(50, max_volume) : Math.min(max_volume, start)
  return { startup_volume, max_volume }
}

function spotifyItem(it: Item & { kind: 'spotify' }): SpotifyItem {
  return {
    id: `spotify-${it.spotifyType}-${it.spotifyId}`,
    provider_type: it.spotifyType,
    provider_id: it.spotifyId,
    provider_uri: `spotify:${it.spotifyType}:${it.spotifyId}`,
    provider_name: label(it.name, it.spotifyId),
    display_name: label(it.name, it.spotifyId),
    artwork_url: httpURL(it.cover) && !/\/cover\//.test(it.cover) ? it.cover : '',
    playback_sort: 'spotify',
  }
}
