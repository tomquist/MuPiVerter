// Synthetic MuPiBox Classic backups, laid out as the Classic web app writes them (admin.ts, GET /api/app/backup).
import type { JsonObject } from '../src/types.ts'
import { zip } from './env.ts'

export const LIBRARY_BEFORE = 'home/dietpi/.mupibox/Sonos-Kids-Controller-master/server/config/data.json'
export const CONFIG = 'etc/mupibox/mupiboxconfig.json'
export const NFC = 'home/dietpi/.mupibox/data/extensions/data/nfc/tag-assignments.json'
export const MEDIA = 'home/dietpi/MuPiBox/media/'

export const library: JsonObject[] = [
  { type: 'spotify', category: 'audiobook', artist: 'Die drei ???', title: 'Folge 1', id: '4uLU6hMCjMI75M1A2tKUQC', cover: 'https://i.scdn.co/image/ab67616d0000b273aaaa' },
  { type: 'spotify', category: 'audiobook', artist: 'Die drei ???', title: 'Folge 2', id: '1A2GTWGtFfWp7KSQTwWOyo' },
  { type: 'spotify', category: 'audiobook', artist: 'Die drei ???', title: 'Alle Folgen', artistid: '3meJIgRw7YleJrmbpbJK6S' },
  { type: 'spotify', category: 'music', artist: 'Kinderlieder', title: 'Beste Kinderlieder', playlistid: '37i9dQZF1DX0XUsuxWHRQd' },
  { type: 'spotify', category: 'music', artist: 'Kinderlieder', title: 'Sommerhits', playlistid: '37i9dQZF1DWSqmBTGDYngZ' },
  { type: 'spotify', category: 'other', artist: 'Wissen', title: 'Podcast-Show', showid: '2mTUnDkuKUkhiueKcVWoP0' },
  { type: 'spotify', category: 'music', artist: 'Suche', title: 'Suche', query: 'kinderlieder' },
  { type: 'spotify', category: 'audiobook', artist: 'Hörbuch', title: 'Hörbuch', audiobookid: '7iHfbu1YPACw6oZPAFJtqe' },
  { type: 'radio', category: 'music', artist: 'Radio', title: 'WDR 2', id: 'http://wdr-wdr2.icecast.wdr.de/wdr/wdr2/live/mp3/128/stream.mp3', cover: 'http://mupibox/cover/wdr2.png' },
  { type: 'radio', category: 'music', artist: 'Radio', title: '1LIVE', id: 'http://wdr-1live.icecast.wdr.de/live.mp3', cover: 'https://example.org/1live.png' },
  { type: 'radio', category: 'other', artist: 'Kinderradio', title: 'Radio Teddy', id: 'http://streamtdy.ir-media-tec.com/live/mp3-128/web/play.mp3' },
  { type: 'rss', category: 'other', artist: 'Podcasts', title: 'Sachgeschichten', id: 'http://example.org/feed.xml' },
  { type: 'rss', category: 'other', artist: 'Podcasts', title: 'Kakadu', id: 'http://example.org/kakadu.xml' },
  { type: 'rss', category: 'audiobook', artist: 'ARD', title: 'Betthupferl', id: 'ard:10777871' },
  { type: 'audible', category: 'audiobook', artist: 'Audible', title: 'Ein Buch', id: 'B0CXYZ1234', audibleKind: 'book' },
  { type: 'audible', category: 'audiobook', artist: 'Audible', title: 'Eine Reihe', id: 'B0SERIES12', audibleKind: 'series' },
  { type: 'tidal', category: 'music', artist: 'TIDAL', title: 'Album', id: '123456789', tidalKind: 'album' },
  { type: 'jellyfin', category: 'music', artist: 'Jelly', title: 'Album', id: 'abc', jellyfinKind: 'album' },
  { type: 'library', category: 'audiobook', artist: 'Benjamin Blümchen', title: 'Folge 1' },
  { type: 'library', category: 'music', libraryPath: 'music/Rolf Zuckowski/Weihnachten' },
  { type: 'spotify', category: 'music', artist: 'Benjamin Blümchen', title: 'Spotify-Folge', id: '0abcdefghij1234567890A', isResume: true },
  { type: 'spotify', category: 'audiobook', artist: 'Benjamin Blümchen', title: 'Spotify-Folge', id: '7xyzABCDEFGHIJ12345678' },
]

export interface NfcFile {
  format?: string
  version?: number
  flex?: string | null
  tags: { uid: string; tech?: string; title?: string; media: JsonObject }[]
}

export const nfc: NfcFile = {
  format: 'mupibox-nfc-tags',
  version: 1,
  flex: '04AABBCC',
  tags: [
    { uid: '04:a1:b2:c3', tech: 'ISO14443A', title: 'Folge 1', media: library[0] },
    { uid: '04a1b2c4', tech: 'ISO14443A', title: 'Benjamin 1', media: { type: 'library', category: 'audiobook', libraryPath: 'audiobook/Benjamin Blümchen/Folge 1' } },
    { uid: '04-A1-B2-C5', title: 'WDR 2', media: library[8] },
    { uid: '04A1B2C6', title: 'Kinderlieder', media: library[3] },
    { uid: '04A1B2C7', title: 'Sachgeschichten', media: library[11] },
    { uid: '04A1B2C8', title: 'Show', media: library[5] },
    { uid: '04A1B2C9', title: 'Buch', media: library[14] },
    { uid: '04A1B2CA', title: 'Nur auf der Karte', media: { type: 'spotify', category: 'music', artist: 'Karte', title: 'Karten-Album', id: '5abcdefghij1234567890Z' } },
    { uid: '04A1B2CB', title: 'TIDAL', media: library[16] },
    { uid: '04A1B2CC', title: 'Betthupferl', media: library[13] },
    { uid: 'xyz', title: 'kaputt', media: library[0] },
  ],
}

export const config = { mupibox: { host: 'mupibox', startVolume: 40, maxVolume: 80 }, spotify: { clientId: 'x' } }

export async function makeClassicZip({
  lib = library,
  tags = nfc as NfcFile | null,
  media = true,
  prefix = '',
  resume = null as JsonObject[] | null,
  resumeEntry = LIBRARY_RESUME,
  extraMedia = [] as [string, Uint8Array][],
  users = '[]',
} = {}): Promise<Blob> {
  const w = new zip.ZipWriter(new zip.BlobWriter('application/zip'))
  const add = (name: string, data: string | Uint8Array) => w.add(prefix + name, typeof data === 'string' ? new zip.TextReader(data) : new zip.Uint8ArrayReader(data))
  await add(LIBRARY_BEFORE, JSON.stringify(lib))
  await add(CONFIG, JSON.stringify(config))
  if (tags) await add(NFC, JSON.stringify(tags))
  await add(`${MEDIA}cover/wdr2.png`, new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10, 1, 2, 3]))
  if (media) {
    await add(`${MEDIA}audiobook/Benjamin Blümchen/Folge 1/01 Teil 1.mp3`, new Uint8Array(4096).fill(1))
    await add(`${MEDIA}audiobook/Benjamin Blümchen/Folge 1/cover.jpg`, new Uint8Array(100).fill(2))
    await add(`${MEDIA}audiobook/Benjamin Blümchen/Folge 2/01.mp3`, new Uint8Array(2048).fill(3))
    await add(`${MEDIA}music/Rolf Zuckowski/Weihnachten/01.mp3`, new Uint8Array(1024).fill(4))
    await add(`${MEDIA}music/Einzelalbum/01.mp3`, new Uint8Array(512).fill(5))
    await add(`${MEDIA}music/Einzelalbum/.DS_Store`, new Uint8Array(8))
    await add(`${MEDIA}music/lose.mp3`, new Uint8Array(16))
    await add(`${MEDIA}NAS/x.mp3`, new Uint8Array(16))
    for (const [name, data] of extraMedia) await add(`${MEDIA}${name}`, data)
  }
  if (resume) await add(resumeEntry, JSON.stringify(resume))
  await add('home/dietpi/.mupibox/data/users/users.json', users)
  await add('home/dietpi/.mupibox/data/users/anna/config.json', '{}')
  return w.close()
}

/** Mock of the ARD Audiothek GraphQL API: knows show 10777871. */
export async function ardFetch(_url: string, init?: RequestInit): Promise<Response> {
  const { query } = JSON.parse(String(init?.body)) as { query: string }
  const data: Record<string, { coreId: string } | null> = {}
  for (const [, alias = '', id] of query.matchAll(/(s\d+): programSet\(id: "(\d+)"\)/g)) {
    data[alias] = id === '10777871' ? { coreId: 'urn:ard:show:8e6d4d6fa453e7f7' } : null
  }
  return Response.json({ data })
}

/**
 * A library shaped like a real Classic 5.x backup (a donated full backup, anonymized: made-up names and ids, same
 * fields and quirks): Spotify series with "sorting", duplicate entries, an artist entry without any name, playlists
 * and podcasts without a title, empty media folders stored as directory entries.
 */
export function realShapedLibrary(): JsonObject[] {
  const id = (n: number) => `${'R'.repeat(22 - String(n).length)}${n}`.slice(-22)
  const lib: JsonObject[] = []
  const add = (m: JsonObject) => lib.push({ index: String(lib.length), shuffle: false, aPartOfAll: false, sorting: 'AlphabeticalAscending', source: 'manual', ...m })
  for (const [series, count] of [['Serie A', 12], ['Serie B', 5], ['Serie C', 1]] as const) {
    for (let i = 1; i <= count; i++) {
      const sid = id(lib.length + 1000)
      add({ type: 'spotify', category: 'audiobook', artist: series, title: `${series} – Folge ${i}`, id: sid, spotify_url: `https://open.spotify.com/intl-de/album/${sid}?si=abc`, cover: 'https://i.scdn.co/image/ab67616d00001e02000000', release_date: `2020-01-${String(i).padStart(2, '0')}` })
    }
  }
  lib.push({ ...lib[3], index: String(lib.length) }) // a duplicate, as in the donated backup
  const art = id(9999)
  lib.push({ index: String(lib.length), type: 'spotify', category: 'audiobook', spotify_url: `https://open.spotify.com/intl-de/artist/${art}`, artistid: art, source: 'manual' })
  for (const [name, pid] of [['Lieblingsmusik', id(7001)], ['Top 50', id(7002)]]) {
    lib.push({ index: String(lib.length), type: 'spotify', category: 'music', artist: name, spotify_url: `https://open.spotify.com/playlist/${pid}?si=x`, playlistid: pid, source: 'manual', sorting: 'AlphabeticalAscending' })
  }
  for (const [name, url] of [['Podcast Eins', 'http://feeds.example.org/eins/feed.xml'], ['Podcast Zwei', 'http://feeds.example.org/zwei.xml']]) {
    lib.push({ index: String(lib.length), type: 'rss', category: 'other', artist: name, id: url, source: 'manual', sorting: 'AlphabeticalAscending' })
  }
  return lib
}

export async function makeRealShapedZip(): Promise<Blob> {
  const w = new zip.ZipWriter(new zip.BlobWriter('application/zip'))
  await w.add(CONFIG, new zip.TextReader(JSON.stringify({ mupibox: { host: 'MuPiBox', startVolume: 40, maxVolume: 80 }, spotify: { clientId: 'x', refreshToken: 'y' }, mqtt: {}, telegram: {} })))
  await w.add(LIBRARY_BEFORE, new zip.TextReader(JSON.stringify(realShapedLibrary())))
  for (const dir of ['', 'audiobook/', 'cover/', 'music/', 'other/', 'youtube-dl/']) await w.add(`${MEDIA}${dir}`, undefined, { directory: true })
  return w.close()
}

export const LIBRARY_RESUME = 'home/dietpi/.mupibox/data/library/resume.json'

/** An MP3 of `seconds` at a constant 128 kbit/s (silent frames), with an ID3v2 tag when `track` is given. */
export function mp3(seconds: number, track?: string): Uint8Array {
  const frames = Math.round((seconds * 44100) / 1152)
  const frame = new Uint8Array(417)
  frame.set([0xff, 0xfb, 0x90, 0x64])
  let tag = new Uint8Array(0)
  if (track) {
    const text = new TextEncoder().encode(`\x03${track}`)
    const body = new Uint8Array(10 + text.length)
    body.set(new TextEncoder().encode('TRCK'))
    new DataView(body.buffer).setUint32(4, text.length)
    body.set(text, 10)
    tag = new Uint8Array(10 + body.length)
    tag.set([0x49, 0x44, 0x33, 4, 0, 0, 0, 0, (body.length >> 7) & 127, body.length & 127])
    tag.set(body, 10)
  }
  const out = new Uint8Array(tag.length + frames * frame.length)
  out.set(tag)
  for (let i = 0; i < frames; i++) out.set(frame, tag.length + i * frame.length)
  return out
}

/** A resume list as Classic writes it (resume-builder.ts): what each medium played last. */
export const resumeList: JsonObject[] = [
  { type: 'library', category: 'audiobook', artist: 'Hörbuch', title: 'Buch', resumelocalalbum: 'audiobook', resumelocalcurrentTracknr: 2, resumelocalprogressTime: 50, isResume: true, lastPlayedAt: Date.parse('2026-12-01T18:00:00Z') },
  // the same folder played before: the later one counts
  { type: 'library', category: 'audiobook', artist: 'Hörbuch', title: 'Buch', resumelocalcurrentTracknr: 1, resumelocalprogressTime: 10, isResume: true, lastPlayedAt: Date.parse('2026-11-01T18:00:00Z') },
  { type: 'library', category: 'music', libraryPath: 'music/Rolf Zuckowski/Weihnachten', resumelocalcurrentTracknr: 0, resumelocalprogressTime: 0, isResume: true, lastPlayedAt: Date.parse('2026-12-02T08:00:00Z') },
  { type: 'library', category: 'audiobook', artist: 'Hörbuch', title: 'Fehlt', resumelocalcurrentTracknr: 1, resumelocalprogressTime: 20, isResume: true },
  { type: 'spotify', category: 'audiobook', artist: 'Die drei ???', title: 'Folge 1', id: '4uLU6hMCjMI75M1A2tKUQC', resumespotifytrack_number: 3, resumespotifyprogress_ms: 61000, isResume: true },
  { type: 'rss', category: 'other', artist: 'Podcasts', title: 'Kakadu', id: 'http://example.org/kakadu.xml', resumerssprogressTime: 40, isResume: true },
]

/** The files of the folder the resume list goes on in: 02.mp3 is the second by Classic's order (01, 02, 10). */
export const RESUME_FOLDER = 'audiobook/Hörbuch/Buch'
export const resumeMedia = (): [string, Uint8Array][] => [
  [`${RESUME_FOLDER}/10.mp3`, mp3(4)],
  [`${RESUME_FOLDER}/02.mp3`, mp3(10)],
  [`${RESUME_FOLDER}/01.mp3`, mp3(6)],
]
