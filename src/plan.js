// Maps a MuPiBox Classic library onto the NG content model: categories, media rows, Spotify items, radio stations,
// RFID cards, artwork and media files. Pure data in, plan out; the database is written by ngdb.js.
import { LIBRARY_CATEGORIES } from './classic.js'
import { byteLength, cleanPath, extname, shortHash, truncateBytes, uuidv4 } from './util.js'

export const LANGUAGES = ['de', 'en', 'fr', 'es', 'it', 'nl', 'sv']

export const CATEGORY_LABELS = {
  audiobook: { de: 'Hörspiele', en: 'Audiobooks', fr: 'Livres audio', es: 'Audiolibros', it: 'Audiolibri', nl: 'Luisterboeken', sv: 'Ljudböcker' },
  music: { de: 'Musik', en: 'Music', fr: 'Musique', es: 'Música', it: 'Musica', nl: 'Muziek', sv: 'Musik' },
  other: { de: 'Sonstiges', en: 'Other', fr: 'Autres', es: 'Otros', it: 'Altro', nl: 'Overig', sv: 'Övrigt' },
  resume: { de: 'Weiterhören', en: 'Continue listening', fr: 'Reprendre', es: 'Seguir escuchando', it: 'Continua ad ascoltare', nl: 'Verder luisteren', sv: 'Fortsätt lyssna' },
}
const RESUME_ROW_LABEL = { de: 'Fortsetzen', en: 'Continue', fr: 'Reprendre', es: 'Continuar', it: 'Continua', nl: 'Verdergaan', sv: 'Fortsätt' }

// Classic's MediaSorting of a tile -> NG's sort mode of a media entry
const SORT_MODES = {
  AlphabeticalAscending: 'alpha_asc',
  AlphabeticalDescending: 'alpha_desc',
  ReleaseDateAscending: 'date_asc',
  ReleaseDateDescending: 'date_desc',
}

const MAX_LABEL_BYTES = 160
const MAX_SOURCE_REF_BYTES = 2048
const ARTWORK_EXTENSIONS = new Set(['.jpg', '.jpeg', '.png', '.webp', '.gif'])
// NG leaves these out of its own backups (unfinished files)
const isUnfinished = (name) => name.endsWith('.part') || name.includes('/.tmp-') || name.startsWith('.tmp-')

const str = (v) => (typeof v === 'string' ? v.trim() : typeof v === 'number' ? String(v) : '')
const httpURL = (v) => /^https?:\/\/[^\s/]+/i.test(v)

/** A Spotify id from an id, a spotify: URI or an open.spotify.com link. */
function spotifyId(value, kind) {
  let v = str(value)
  if (!v) return ''
  const link = /open\.spotify\.com\/(?:intl-[a-z-]+\/)?(album|artist|playlist|show|episode|track|audiobook)\/([A-Za-z0-9]+)/.exec(v)
  if (link) return !kind || link[1] === kind ? link[2] : ''
  const uri = /^spotify:(album|artist|playlist|show|episode|track|audiobook):([A-Za-z0-9]+)$/.exec(v)
  if (uri) return !kind || uri[1] === kind ? uri[2] : ''
  return /^[A-Za-z0-9]{1,64}$/.test(v) ? v : ''
}

/** "04a1-b2:c3" -> "04A1B2C3"; '' if it is no UID. */
export function normalizeUid(value) {
  const uid = String(value ?? '').replace(/[^0-9A-Fa-f]/g, '').toUpperCase()
  return /^[0-9A-F]{4,64}$/.test(uid) ? uid : ''
}

/** Library folder of a Classic local medium ("audiobook/Artist/Album"), or ''. */
function localPath(m) {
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
  return LIBRARY_CATEGORIES.includes(p.split('/')[0]) ? p : ''
}

/**
 * One Classic medium as a normalized item: { kind, category, group, name, cover, ...ids } or { kind: 'unsupported', reason }.
 */
export function normalizeMedium(m) {
  const effective = (field) => (m[`${field}_override`] !== undefined && m[`${field}_override`] !== null ? m[`${field}_override`] : m[field])
  let category = str(effective('category'))
  const artist = str(effective('artist'))
  const title = str(effective('title'))
  const cover = str(effective('cover'))
  const type = str(m.type)
  const base = { category, group: artist || title, name: title || artist, cover, type, sorting: str(m.sorting) }
  const unsupported = (reason) => ({ ...base, kind: 'unsupported', reason })

  if (type === 'library') {
    const path = localPath({ ...m, category: m.category, artist: m.artist, title: m.title })
    if (!path) return unsupported('local folder outside the library (audiobook, music, other)')
    const parts = path.split('/')
    return { ...base, kind: 'local', path, category: parts[0], group: parts[1] ?? parts[0], name: parts[parts.length - 1] }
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
      if (fromUrl) return { ...base, kind: 'spotify', spotifyType: fromUrl[1], spotifyId: fromUrl[2] }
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
      if (ard) return { ...base, kind: 'ard', showId: ard[1] }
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

const itemKey = (it) => {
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
    default:
      return ''
  }
}

function describe(m) {
  const artist = str(m.artist_override ?? m.artist)
  const title = str(m.title_override ?? m.title)
  return [artist, title].filter(Boolean).join(' – ') || str(m.libraryPath) || str(m.id) || str(m.type) || 'medium'
}

class Report {
  constructor() {
    this.entries = []
    this.stats = {}
  }
  add(level, text) {
    this.entries.push({ level, text })
  }
  info(text) {
    this.add('info', text)
  }
  warn(text) {
    this.add('warning', text)
  }
  skip(text) {
    this.add('skipped', text)
  }
  count(key, n = 1) {
    this.stats[key] = (this.stats[key] ?? 0) + n
  }
}

function label(text, fallback) {
  const clean = String(text ?? '').replace(/\s+/g, ' ').trim() || fallback
  return truncateBytes(clean, MAX_LABEL_BYTES)
}

function newRow(provider, fields) {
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
function ownCover(cover, covers) {
  if (!cover) return null
  let name = ''
  const m = /(?:^|\/)cover\/([^/?#]+)(?:[?#].*)?$/.exec(cover)
  if (m) {
    try {
      name = decodeURIComponent(m[1])
    } catch {
      name = m[1]
    }
  }
  return name && covers.has(name) ? { name, entry: covers.get(name) } : null
}

/**
 * @param classic  result of readClassicBackup
 * @param options  { language, includeMedia, resumeCategory, ardShows: Map<showId, urn> | null, ardFailed }
 */
export async function buildPlan(classic, options) {
  const language = LANGUAGES.includes(options.language) ? options.language : 'de'
  const report = new Report()
  for (const note of classic.notes) report.add(note.level, note.text)

  // ---- items of the library and of the NFC tags ------------------------------------------------------------------
  const items = []
  const byKey = new Map()
  let duplicates = 0
  const addItem = (it, origin) => {
    const key = itemKey(it)
    if (byKey.has(key)) {
      if (origin === 'library') duplicates++
      return byKey.get(key)
    }
    it.key = key
    it.origin = origin
    byKey.set(key, it)
    items.push(it)
    return it
  }
  const spotifyPlaces = new Map()
  for (const m of classic.library) {
    if (!m || typeof m !== 'object') continue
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
  const tags = []
  if (classic.nfc && typeof classic.nfc === 'object') {
    const source = Array.isArray(classic.nfc.tags)
      ? classic.nfc.tags
      : classic.nfc.tags && typeof classic.nfc.tags === 'object'
        ? Object.entries(classic.nfc.tags).map(([uid, t]) => ({ uid, ...(t && typeof t === 'object' ? t : {}) }))
        : []
    const seen = new Set()
    for (const t of source) {
      const uid = normalizeUid(t?.uid)
      if (!uid || !t.media || typeof t.media !== 'object') continue
      if (seen.has(uid)) continue
      seen.add(uid)
      const title = str(t.title) || describe(t.media)
      const it = normalizeMedium(t.media)
      if (it.kind === 'unsupported') {
        report.skip(`RFID card ${uid} (${title}): ${it.reason}.`)
        report.count('rfidSkipped')
        continue
      }
      const canonical = addItem(it, 'nfc')
      if (canonical.origin === 'nfc' && canonical === it) {
        report.info(`RFID card ${uid} (${title}) plays a medium that is not in the Classic library; it was added to the category "${CATEGORY_LABELS[it.category]?.[language] ?? it.category}".`)
      }
      tags.push({ uid, title, item: canonical })
    }
    if (classic.nfc.flex) report.info('The Classic "flex tag" (always plays the medium chosen last) has no counterpart in NG and was not taken over.')
  }

  // ---- local folders -------------------------------------------------------------------------------------------
  const folders = new Map() // "audiobook/Artist" -> { category, name, hasSubfolders }
  const addFolder = (category, name, deeper) => {
    const key = `${category}/${name}`
    const f = folders.get(key) ?? { category, name, path: key, hasSubfolders: false }
    f.hasSubfolders = f.hasSubfolders || deeper
    folders.set(key, f)
    return f
  }
  const mediaFiles = []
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
    addFolder(parts[0], parts[1], parts.length >= 4)
  }
  if (looseFiles) report.info(`${looseFiles} file(s) lie directly in a category folder (not in an artist folder); Classic does not show them either. They are copied but get no media entry.`)
  if (hiddenFiles) report.info(`${hiddenFiles} hidden or unfinished file(s) in the media folder were left out.`)
  for (const it of items) {
    if (it.kind !== 'local') continue
    const parts = it.path.split('/')
    if (parts.length < 2) {
      report.skip(`Local medium "${it.path}": a whole category folder cannot be one medium.`)
      it.kind = 'unsupported'
      continue
    }
    it.folder = addFolder(parts[0], parts[1], parts.length >= 3)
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
      it.kind = 'unsupported'
    }
  }

  // ---- groups (Classic: the tiles of a category, one per artist) -----------------------------------------------
  const groups = new Map()
  const groupOf = (category, name) => {
    const key = `${category}\u0000${name}`
    let g = groups.get(key)
    if (!g) {
      g = { category, name, folder: null, spotify: [], radio: [], singles: [], sorting: '' }
      groups.set(key, g)
    }
    return g
  }
  for (const f of folders.values()) groupOf(f.category, f.name).folder = f
  const podcastFeeds = new Map()
  for (const it of items) {
    if (it.kind === 'unsupported' || it.kind === 'local') continue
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
  const categories = new Map()
  const categoryOf = (key) => {
    let c = categories.get(key)
    if (!c) {
      c = { key, label: CATEGORY_LABELS[key]?.[language] ?? key, sort_mode: 'alpha_asc', rows: [] }
      categories.set(key, c)
    }
    return c
  }
  const artwork = []
  const artworkNames = new Set()

  for (const g of groups.values()) {
    const rows = []
    if (g.folder) {
      rows.push(newRow('local-library', { source_type: 'path', source_ref: g.folder.path, label: label(g.folder.name, g.folder.path), collection: g.folder.hasSubfolders }))
      report.count('localFolders')
    }
    if (g.spotify.length) {
      const row = newRow('spotify', { label: label(g.spotify.length > 1 ? g.name : g.spotify[0].name, 'Spotify'), collection: g.spotify.length > 1 })
      // the order Classic showed the albums of the tile in
      if (g.spotify.length > 1 && g.sorting) row.sort_mode = SORT_MODES[g.sorting]
      for (const it of g.spotify) {
        row.spotify.push(spotifyItem(it))
        it.row = row
      }
      rows.push(row)
      report.count('spotifyItems', g.spotify.length)
    }
    if (g.radio.length) {
      const row = newRow('radio', { label: label(g.radio.length > 1 ? g.name : g.radio[0].name, 'Radio'), collection: g.radio.length > 1 })
      for (const it of g.radio) {
        const station = {
          id: uuidv4(),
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
          station.artwork_cache_path = file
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
      let row
      if (it.kind === 'spotify') {
        row = newRow('spotify', { label: label(it.name, 'Spotify') })
        row.spotify.push(spotifyItem(it))
        report.count('spotifyItems')
      } else if (it.kind === 'podcast') {
        row = newRow('podcast', { source_type: 'feed', source_ref: it.url, label: label(it.name, it.url) })
        report.count('podcasts')
      } else if (it.kind === 'ard') {
        row = newRow('ard-sounds', { source_type: 'show', source_ref: it.urn, label: label(it.name, it.urn) })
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
    if (rows.length === 1) {
      category.rows.push(rows[0])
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
  const rfid = []
  for (const { uid, title, item } of tags) {
    const skip = (why) => {
      report.skip(`RFID card ${uid} (${title}): ${why}.`)
      report.count('rfidSkipped')
    }
    let binding = null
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
      default:
        skip('its medium was not taken over')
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
  if (classic.config) {
    const c = classic.config
    const bits = []
    const mupibox = c.mupibox ?? {}
    if (mupibox.host) bits.push(`host name "${mupibox.host}"`)
    if (mupibox.startVolume !== undefined) bits.push(`start volume ${mupibox.startVolume}`)
    if (mupibox.maxVolume !== undefined) bits.push(`maximum volume ${mupibox.maxVolume}`)
    report.info(`Box settings of Classic are not converted (NG has its own hardware, audio and parental control settings)${bits.length ? `; for reference: ${bits.join(', ')}` : ''}.`)
    if (c.spotify && (c.spotify.clientId || c.spotify.username || c.spotify.refreshToken)) report.info('Spotify: sign in again in NG under Providers & services; Classic credentials are not portable.')
  }
  if (classic.users.length) report.info(`The backup holds ${classic.users.length} further Classic user profile(s); only the library of the active user is converted.`)
  if (classic.background) report.info('The own Classic theme background is not taken over; NG has its own themes.')

  const ordered = ['audiobook', 'music', 'other', 'resume'].map((k) => categories.get(k)).filter(Boolean)
  return { language, categories: ordered, rfid, artwork, media, report }
}

function spotifyItem(it) {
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
