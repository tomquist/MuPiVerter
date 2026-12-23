import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import { describe, it } from 'node:test'

import type { Database, SqlValue } from 'sql.js'
import { convert } from '../src/convert.ts'
import { NG_DEFAULT_BOX_SETTINGS } from '../src/ng-default-settings.ts'
import { MIGRATIONS, PRELUDE } from '../src/ng-schema-data.ts'
import { createDatabase, NG_SCHEMA_VERSION, NG_VERSION, schemaVersion, tableColumns } from '../src/ng-schema.ts'
import { classifyEntryName } from '../src/ngzip.ts'
import { audioSettings, normalizeMedium, normalizeUid } from '../src/plan.ts'
import type { JsonObject } from '../src/types.ts'
import { checkAdminPassword, hashAdminPassword, shortHash } from '../src/util.ts'
import { SQL, zip } from './env.ts'
import { ardFetch, library, makeClassicZip, makeRealShapedZip, type NfcFile } from './fixtures.ts'
import { ngsim, ngsimAvailable } from './ngsim.ts'

// Loose views for assertions: rows of any table, and the fields of a normalized medium or archive name
type DbRow = Record<string, any>
const medium = (m: JsonObject) => normalizeMedium(m) as unknown as Record<string, string>
const classify = (name: string) => classifyEntryName(name) as { kind: string; section?: string; error?: string }
const lib = (i: number): JsonObject => library[i] ?? {}

const NOW = new Date('2026-12-13T10:00:00.123Z')
const PASSWORD = 'Geheim123'
const withGo = ngsimAvailable()

async function readOutput(blob: Blob | null) {
  assert.ok(blob, 'the conversion returns the backup')
  const reader = new zip.ZipReader(new zip.BlobReader(blob))
  const entries = await reader.getEntries()
  const files = entries.filter((e) => !e.directory)
  const first = files[0]
  const dbEntry = files.find((e) => e.filename === 'database/mupibox.db')
  assert.ok(first && dbEntry)
  const manifest = JSON.parse(await first.getData(new zip.TextWriter()))
  const db = new SQL.Database(await dbEntry.getData(new zip.Uint8ArrayWriter()))
  const names = entries.map((e) => e.filename)
  await reader.close()
  return { manifest, db, names, entries }
}

function rows(db: Database, sql: string, params: SqlValue[] = []): DbRow[] {
  const stmt = db.prepare(sql)
  stmt.bind(params)
  const out: DbRow[] = []
  while (stmt.step()) out.push(stmt.getAsObject())
  stmt.free()
  return out
}

const labelOf = (db: Database, id: string): string | undefined => rows(db, 'SELECT label FROM navigation_labels WHERE node_id=?', [id])[0]?.label

describe('NG schema', () => {
  it('replays all migrations up to the current schema', () => {
    const db = createDatabase(SQL)
    assert.equal(schemaVersion(db), NG_SCHEMA_VERSION)
    const tables = rows(db, "SELECT name FROM sqlite_master WHERE type='table'").map((r) => r.name)
    for (const t of ['settings', 'navigation_nodes', 'navigation_labels', 'playback_progress', 'listening_history', 'listening_overrides', 'listening_album_completions', 'media_favorites', 'spotify_content_items', 'spotify_artist_album_exclusions', 'radio_stations', 'external_content_items', 'rfid_bindings', 'rfid_reward_cards', 'battery_samples', 'admin_sessions', 'audible_cloud_positions']) {
      assert.ok(tables.includes(t), `table ${t}`)
    }
    assert.deepEqual(tableColumns(db, 'navigation_nodes'), ['id', 'parent_id', 'node_type', 'sort_order', 'enabled', 'provider', 'source_type', 'source_ref', 'sort_mode', 'flatten_children', 'offline_cache_mode', 'child_offline_downloads', 'display_mode', 'collection'])
    assert.ok(tableColumns(db, 'spotify_content_items').includes('playback_sort'))
    assert.ok(tableColumns(db, 'battery_samples').includes('power_state'))
    assert.equal(rows(db, 'PRAGMA integrity_check')[0].integrity_check, 'ok')
    db.close()
  })
})

describe('helpers', () => {
  it('hashes the admin password like NG (PBKDF2-HMAC-SHA256, 210000 rounds)', async () => {
    const salt = new Uint8Array(16).map((_, i) => i)
    const hash = await hashAdminPassword(PASSWORD, salt)
    const [scheme, rounds, s64, k64] = hash.split('$')
    assert.equal(scheme, 'pbkdf2-sha256')
    assert.equal(rounds, '210000')
    assert.equal(s64, Buffer.from(salt).toString('base64').replace(/=+$/, ''))
    const expected = crypto.pbkdf2Sync(PASSWORD, Buffer.from(salt), 210000, 32, 'sha256').toString('base64').replace(/=+$/, '')
    assert.equal(k64, expected)
    assert.match(hash, /^pbkdf2-sha256\$210000\$[A-Za-z0-9+/]{22}\$[A-Za-z0-9+/]{43}$/)
  })

  it('checks the admin password rules', () => {
    assert.equal(checkAdminPassword('Geheim123'), '')
    assert.notEqual(checkAdminPassword('abc12'), '')
    assert.notEqual(checkAdminPassword('abcdefgh'), '')
    assert.notEqual(checkAdminPassword('12345678'), '')
    assert.notEqual(checkAdminPassword('a1'.repeat(65)), '')
  })

  it('makes NG folder ids from the relative path', async () => {
    const p = 'audiobook/Benjamin Blümchen/Folge 1'
    assert.equal(await shortHash(p), crypto.createHash('sha256').update(p).digest('hex').slice(0, 32))
  })

  it('normalizes tag UIDs and Classic media', () => {
    assert.equal(normalizeUid('04:a1-b2 c3'), '04A1B2C3')
    assert.equal(normalizeUid('xyz'), '')
    assert.equal(medium(lib(0)).spotifyType, 'album')
    assert.equal(medium(lib(2)).spotifyType, 'artist')
    assert.equal(medium(lib(3)).spotifyType, 'playlist')
    assert.equal(medium(lib(6)).kind, 'unsupported')
    assert.equal(medium({ type: 'spotify', category: 'music', artist: 'a', spotify_url: 'https://open.spotify.com/intl-de/album/4uLU6hMCjMI75M1A2tKUQC?si=1' }).spotifyId, '4uLU6hMCjMI75M1A2tKUQC')
    assert.equal(medium(lib(13)).kind, 'ard')
    assert.deepEqual(medium(lib(18)).path, 'audiobook/Benjamin Blümchen/Folge 1')
    assert.equal(medium({ type: 'library', category: 'audiobook', libraryPath: '../etc/passwd' }).kind, 'unsupported')
    assert.equal(medium({ type: 'spotify', category: 'music', artist: 'A', title: 'B', id: 'x', artist_override: 'C' }).group, 'C')
  })

  it('takes over the Classic volumes within the limits of NG', () => {
    assert.deepEqual(audioSettings({ startVolume: '40', maxVolume: '80' }), { startup_volume: 40, max_volume: 80 })
    assert.deepEqual(audioSettings({ startVolume: 90, maxVolume: 70 }), { startup_volume: 70, max_volume: 70 })
    assert.deepEqual(audioSettings({ startVolume: '0', maxVolume: '0' }), { startup_volume: 0, max_volume: 1 })
    assert.deepEqual(audioSettings({ maxVolume: '150' }), { startup_volume: 50, max_volume: 100 })
    assert.deepEqual(audioSettings({ startVolume: '30' }), { startup_volume: 30, max_volume: 100 })
    assert.equal(audioSettings({ startVolume: 'loud', maxVolume: '' }), null)
    assert.equal(audioSettings({}), null)
  })

  it('classifies archive names like NG', () => {
    assert.equal(classify('media/audiobook/a/b.mp3').section, 'media')
    assert.equal(classify('files/artwork/abc.png').section, 'artwork')
    assert.ok(classify('files/artwork/x/abc.png').error)
    assert.ok(classify('media/../x').error)
    assert.equal(classify('other.txt').kind, 'ignored', 'NG leaves names outside its sections out')
    assert.ok(classify('media//a').error)
    assert.ok(classify('media/a\0b.mp3').error)
    assert.equal(classify('files/sounds/custom_ding.mp3').section, 'sounds')
    assert.ok(classify('files/sounds/ding.mp3').error, 'sounds keep only custom_ names')
    assert.ok(classify('files/state/notes.txt').error)
    assert.ok(classify('files/artwork/.hidden.png').error)
    assert.ok(classify('files/offline-podcasts/ep.mp3.part').error)
  })
})

describe('conversion', () => {
  it('converts a full Classic backup into a valid NG backup', async () => {
    const classicFile = await makeClassicZip()
    const out = await convert({ SQL, classicFile, options: { language: 'de', adminPassword: PASSWORD, includeMedia: true, resumeCategory: true, resolveArd: true }, fetchFn: ardFetch, now: NOW })
    const { manifest, db, names, entries } = await readOutput(out.result)

    assert.deepEqual(manifest, { format: 2, created_at: '2026-12-13T10:00:00Z', version: NG_VERSION, includes_media: true, sections: ['database', 'artwork', 'media'] })
    assert.equal(names[0], 'manifest.json')
    assert.equal(names[1], 'database/mupibox.db')
    for (const n of names) assert.ok(!classify(n).error, n)
    assert.ok(names.includes('media/audiobook/Benjamin Blümchen/Folge 1/01 Teil 1.mp3'))
    assert.ok(names.includes('media/music/lose.mp3'))
    assert.ok(!names.some((n) => n.includes('.DS_Store') || n.includes('NAS/')))
    const media = entries.find((e) => e.filename.endsWith('01 Teil 1.mp3'))
    assert.equal(media?.compressionMethod, 0)

    // settings
    const settings = Object.fromEntries(rows(db, 'SELECT key, value FROM settings').map((r) => [r.key, r.value]))
    const box = JSON.parse(settings['box.settings'])
    assert.equal(box.language, 'de')
    assert.equal(box.admin_language, 'de')
    assert.equal(box.audio.startup_volume, 40)
    assert.equal(box.audio.max_volume, 80)
    assert.equal(box.display.brightness, NG_DEFAULT_BOX_SETTINGS.display.brightness)
    assert.deepEqual(Object.keys(box), Object.keys(NG_DEFAULT_BOX_SETTINGS))
    assert.match(settings['admin.password_hash'], /^pbkdf2-sha256\$210000\$/)
    assert.equal(settings['box.id'], undefined)

    // categories
    const categories = rows(db, "SELECT id, sort_mode FROM navigation_nodes WHERE node_type='category' ORDER BY sort_order")
    assert.deepEqual(categories.map((c) => labelOf(db, c.id)), ['Hörspiele', 'Musik', 'Sonstiges', 'Weiterhören'])

    const row = (provider: string, label: string): DbRow => rows(db, 'SELECT n.* FROM navigation_nodes n JOIN navigation_labels l ON l.node_id=n.id WHERE n.provider=? AND l.label=?', [provider, label])[0]
    // Spotify albums and artist of one Classic tile: one row with three items, shown as a collection
    const drei = row('spotify', 'Die drei ???')
    assert.equal(drei.collection, 1)
    assert.deepEqual(rows(db, 'SELECT provider_type FROM spotify_content_items WHERE row_id=? ORDER BY sort_order', [drei.id]).map((r) => r.provider_type), ['album', 'album', 'artist'])
    // playlists: a row each, grouped by a mixed collection named after the tile
    const kinder = row('mixed-collection', 'Kinderlieder')
    assert.equal(kinder.source_type, 'rows')
    assert.equal(kinder.collection, 1)
    assert.equal(JSON.parse(kinder.source_ref).length, 2)
    // local folders
    const benjamin = row('mixed-collection', 'Benjamin Blümchen')
    const members = JSON.parse(benjamin.source_ref).map((id: string) => rows(db, 'SELECT provider, source_ref, collection FROM navigation_nodes WHERE id=?', [id])[0])
    assert.deepEqual(members.map((m: DbRow) => m.provider).sort(), ['local-library', 'spotify'])
    assert.equal(members.find((m: DbRow) => m.provider === 'local-library').source_ref, 'audiobook/Benjamin Blümchen')
    assert.equal(row('local-library', 'Rolf Zuckowski').collection, 1)
    assert.equal(row('local-library', 'Einzelalbum').collection, 0)
    // radio: two stations in one row, own cover in the artwork cache
    const radio = row('radio', 'Radio')
    const stations = rows(db, 'SELECT * FROM radio_stations WHERE row_id=? ORDER BY sort_order', [radio.id])
    assert.equal(stations.length, 2)
    const cover = (await shortHash(`radio:${stations[0].id}`)) + '.png'
    assert.equal(stations[0].artwork_cache_path, `/api/artwork/${cover}`)
    assert.ok(names.includes(`files/artwork/${cover}`))
    assert.equal(stations[1].artwork_url, 'https://example.org/1live.png')
    // podcasts, ARD, Audible, TIDAL, resume
    assert.equal(row('podcast', 'Sachgeschichten').source_ref, 'http://example.org/feed.xml')
    assert.equal(row('ard-sounds', 'Betthupferl').source_ref, 'urn:ard:show:8e6d4d6fa453e7f7')
    assert.equal(row('audible', 'Ein Buch').source_ref, 'B0CXYZ1234')
    assert.equal(row('tidal', 'Album').source_type, 'album')
    assert.equal(row('resume-list', 'Fortsetzen').source_ref, '10')

    // RFID cards
    const cards = Object.fromEntries(rows(db, 'SELECT id, tag_uid, target_type, target_id, reader_id FROM rfid_bindings').map((r) => [r.tag_uid, r]))
    assert.equal(cards['04A1B2C3'].target_type, 'spotify-album')
    assert.equal(cards['04A1B2C3'].target_id, '4uLU6hMCjMI75M1A2tKUQC')
    assert.equal(cards['04A1B2C3'].reader_id, null)
    for (const [uid, card] of Object.entries(cards)) assert.equal((card as DbRow).id, `rfid-${uid}`, 'NG names a binding after its card')
    assert.deepEqual([cards['04A1B2C4'].target_type, cards['04A1B2C4'].target_id], ['local-folder', await shortHash('audiobook/Benjamin Blümchen/Folge 1')])
    assert.equal(cards['04A1B2C5'].target_type, 'radio-station')
    assert.equal(cards['04A1B2C5'].target_id, stations[0].id)
    assert.equal(cards['04A1B2C6'].target_type, 'navigation-row')
    assert.equal(rows(db, 'SELECT provider_id FROM spotify_content_items WHERE row_id=?', [cards['04A1B2C6'].target_id])[0].provider_id, '37i9dQZF1DX0XUsuxWHRQd')
    assert.equal(cards['04A1B2C7'].target_type, 'navigation-row')
    assert.equal(cards['04A1B2C9'].target_type, 'audible-book')
    assert.equal(cards['04A1B2CA'].target_type, 'spotify-album')
    assert.equal(cards['04A1B2CC'].target_type, 'navigation-row')
    assert.equal(cards['04A1B2C8'], undefined) // Spotify show
    assert.equal(cards['04A1B2CB'], undefined) // TIDAL
    assert.equal(Object.keys(cards).length, 8)
    // the card-only album got a media entry
    assert.ok(row('spotify', 'Karten-Album'))

    const text = out.report.map((r) => r.text).join('\n')
    for (const word of ['search queries', 'audiobooks are not available', 'Audible series', 'Jellyfin', 'flex tag', 'Other box settings of Classic', 'Startup volume 40 and maximum volume 80', 'user profile']) assert.ok(text.includes(word), word)
    db.close()

    if (withGo) {
      const full = await ngsim(out.result)
      assert.ok(full.ok, full.output)
      const contents = await ngsim(out.result, { contentsOnly: true })
      assert.ok(contents.ok, contents.output)
    }
  })

  it('converts a backup shaped like a real Classic 5.x backup', async () => {
    const out = await convert({ SQL, classicFile: await makeRealShapedZip(), options: { language: 'de', adminPassword: PASSWORD, resumeCategory: true }, now: NOW })
    const { manifest, db } = await readOutput(out.result)
    assert.equal(manifest.includes_media, false)
    const spotifyRows = rows(db, "SELECT n.id, n.collection, n.sort_mode, l.label FROM navigation_nodes n JOIN navigation_labels l ON l.node_id=n.id WHERE n.provider='spotify'")
    const byLabel = Object.fromEntries(spotifyRows.map((r) => [r.label, r]))
    assert.equal(byLabel['Serie A'].collection, 1)
    assert.equal(byLabel['Serie A'].sort_mode, 'alpha_asc')
    assert.equal(rows(db, 'SELECT count(*) AS n FROM spotify_content_items WHERE row_id=?', [byLabel['Serie A'].id])[0].n, 12)
    assert.equal(byLabel['Serie C – Folge 1'].collection, 0)
    assert.ok(byLabel['Spotify artist RRRRRRRRRRRRRRRRRR9999'])
    assert.ok(byLabel['Lieblingsmusik'] && byLabel['Top 50'])
    assert.equal(rows(db, "SELECT count(*) AS n FROM navigation_nodes WHERE provider='podcast'")[0].n, 2)
    assert.equal(rows(db, 'SELECT count(*) AS n FROM spotify_content_items')[0].n, 12 + 5 + 1 + 1 + 2)
    assert.ok(out.report.some((r) => r.text.includes('appears twice')))
    assert.ok(out.report.some((r) => r.text.includes('has no name')))
    db.close()
    if (withGo) {
      const r = await ngsim(out.result)
      assert.ok(r.ok, r.output)
    }
  })

  it('reads backups in a folder and plain data.json files', async () => {
    const nested = await makeClassicZip({ prefix: 'mein-backup/', media: false })
    const a = await convert({ SQL, classicFile: nested, options: { language: 'en', adminPassword: PASSWORD }, now: NOW })
    const A = await readOutput(a.result)
    assert.equal(A.manifest.includes_media, false)
    assert.deepEqual(A.manifest.sections, ['database', 'artwork'])
    assert.equal(labelOf(A.db, rows(A.db, "SELECT id FROM navigation_nodes WHERE node_type='category' ORDER BY sort_order")[0].id), 'Audiobooks')
    // ARD lookup off: skipped
    assert.ok(a.report.some((r) => r.text.includes('Betthupferl') && r.level === 'skipped'))
    A.db.close()

    const json = new Blob([JSON.stringify(library)], { type: 'application/json' })
    const b = await convert({ SQL, classicFile: json, options: { language: 'fr', adminPassword: PASSWORD }, now: NOW })
    const B = await readOutput(b.result)
    assert.deepEqual(B.manifest.sections, ['database'])
    assert.equal(rows(B.db, 'SELECT count(*) AS n FROM rfid_bindings')[0].n, 0)
    B.db.close()
    if (withGo) {
      assert.ok((await ngsim(a.result)).ok)
      assert.ok((await ngsim(b.result)).ok)
    }
  })

  it('names radio stations like NG and splits a collection NG cannot hold', async () => {
    // every podcast is a row of its own: 90 of them and a radio station under one Classic tile
    const feeds = Array.from({ length: 90 }, (_, i) => ({ type: 'rss', category: 'music', artist: 'Viele', title: `Feed ${i}`, id: `http://example.org/feed${i}.xml` }))
    const lib = [...feeds, { type: 'radio', category: 'music', artist: 'Viele', title: 'Sender', id: 'http://example.org/stream.mp3' }]
    const out = await convert({ SQL, classicFile: new Blob([JSON.stringify(lib)]), options: { language: 'de', adminPassword: PASSWORD }, now: NOW })
    const R = await readOutput(out.result)
    assert.equal(rows(R.db, "SELECT count(*) AS n FROM navigation_nodes WHERE provider='mixed-collection'")[0].n, 0)
    assert.ok(out.report.some((n) => n.level === 'warning' && n.text.startsWith('"Viele" holds too many media for one NG collection (91)')), out.report.map((n) => n.text).join('\n'))
    assert.equal(rows(R.db, "SELECT count(*) AS n FROM navigation_nodes WHERE provider='podcast'")[0].n, 90)
    assert.match(String(rows(R.db, 'SELECT id FROM radio_stations')[0].id), /^radio-[0-9a-f]{8}-[0-9a-f]{4}-4/)
    R.db.close()
    if (withGo) assert.ok((await ngsim(out.result)).ok)
  })

  it('warns about what NG 1.1.2 keeps from playing: Spotify at first, podcasts with a login', async () => {
    const of = async (lib: JsonObject[]) => {
      const out = await convert({ SQL, classicFile: new Blob([JSON.stringify(lib)]), options: { language: 'de', adminPassword: PASSWORD }, now: NOW })
      return { out, warnings: out.report.filter((n) => n.level === 'warning').map((n) => n.text) }
    }
    const podcast = (title: string, id: string) => ({ type: 'rss', category: 'music', artist: title, title, id })
    const feeds = await of([podcast('Privat', 'https://user:geheim@example.org/feed.xml'), podcast('Offen', 'https://example.org/feed.xml?mail=a@b.de')])
    assert.equal(feeds.warnings.length, 1, feeds.warnings.join('\n'))
    assert.match(feeds.warnings[0]!, /^Podcast "Privat": its address holds a login/)
    assert.ok(!JSON.stringify(feeds.out.report).includes('geheim'), 'the report does not show the password')
    assert.equal(feeds.out.usesSpotify, false)
    const spotify = await of([library[0]!])
    assert.equal(spotify.out.usesSpotify, true)
    assert.ok(spotify.warnings.some((w) => w.includes('keep Spotify locked')))
  })

  it('merges into an NG backup (append): keeps its settings and cards, reuses categories', async () => {
    const first = await convert({ SQL, classicFile: await makeClassicZip({ media: false }), options: { language: 'de', adminPassword: PASSWORD }, now: NOW })
    const before = await readOutput(first.result)
    const hashBefore = rows(before.db, "SELECT value FROM settings WHERE key='admin.password_hash'")[0].value
    before.db.close()

    const extra = [
      { type: 'spotify', category: 'audiobook', artist: 'Neu', title: 'Neues Album', id: '2abcdefghij1234567890Q' },
      library[0], // already in the NG backup
    ]
    const tags = { tags: [{ uid: '04A1B2C3', media: extra[0] }, { uid: '0499', media: extra[0] }] }
    const second = await convert({ SQL, classicFile: await makeClassicZip({ lib: extra, tags, media: false }), baseFile: first.result, options: { mode: 'append' }, now: new Date(NOW.getTime() + 1000) })
    const { db, names } = await readOutput(second.result)
    assert.equal(rows(db, "SELECT value FROM settings WHERE key='admin.password_hash'")[0].value, hashBefore)
    const audiobookCats = rows(db, "SELECT n.id FROM navigation_nodes n JOIN navigation_labels l ON l.node_id=n.id WHERE n.node_type='category' AND l.label='Hörspiele'")
    assert.equal(audiobookCats.length, 1)
    assert.equal(rows(db, "SELECT count(*) AS n FROM spotify_content_items WHERE id='spotify-album-2abcdefghij1234567890Q'")[0].n, 1)
    assert.equal(rows(db, "SELECT target_id FROM rfid_bindings WHERE tag_uid='04A1B2C3'")[0].target_id, '4uLU6hMCjMI75M1A2tKUQC')
    assert.equal(rows(db, "SELECT target_id FROM rfid_bindings WHERE tag_uid='0499'")[0].target_id, '2abcdefghij1234567890Q')
    assert.ok(second.report.some((r) => r.text.includes('already assigned')))
    assert.ok(second.report.some((r) => r.text.includes('already in the NG backup')))
    assert.ok(names.some((n) => n.startsWith('files/artwork/')))
    db.close()
    if (withGo) assert.ok((await ngsim(second.result)).ok)

    // a file outside NG's sections: NG's restore leaves it out, and so does the merge
    const reader = new zip.ZipReader(new zip.BlobReader(first.result!))
    const w = new zip.ZipWriter(new zip.BlobWriter())
    for (const e of await reader.getEntries()) if (!e.directory) await w.add(e.filename, new zip.Uint8ArrayReader(await e.getData(new zip.Uint8ArrayWriter())))
    await w.add('notes.txt', new zip.TextReader('mine'))
    await reader.close()
    const withNotes = await convert({ SQL, classicFile: await makeClassicZip({ lib: extra, media: false }), baseFile: await w.close(), options: { mode: 'append' }, now: new Date(NOW.getTime() + 1500) })
    assert.ok(withNotes.report.some((r) => r.level === 'skipped' && r.text.startsWith("1 file(s) of the NG backup outside NG's backup sections (such as notes.txt)")))
    assert.ok(!(await readOutput(withNotes.result)).names.includes('notes.txt'))

    const replaced = await convert({ SQL, classicFile: await makeClassicZip({ lib: extra, tags, media: false }), baseFile: first.result, options: { mode: 'replace' }, now: new Date(NOW.getTime() + 2000) })
    const R = await readOutput(replaced.result)
    assert.equal(rows(R.db, "SELECT count(*) AS n FROM navigation_nodes WHERE node_type='row' AND provider='spotify'")[0].n, 2)
    assert.equal(rows(R.db, "SELECT target_id FROM rfid_bindings WHERE tag_uid='04A1B2C3'")[0].target_id, '2abcdefghij1234567890Q')
    assert.equal(rows(R.db, "SELECT count(*) AS n FROM rfid_bindings WHERE target_type IN ('navigation-row','radio-station')")[0].n, 0)
    R.db.close()
    if (withGo) assert.ok((await ngsim(replaced.result)).ok)
  })

  it('upgrades an NG backup with an older schema', async () => {
    const db = new SQL.Database()
    for (const s of PRELUDE) db.run(s)
    for (let v = 1; v <= 20; v++) {
      for (const s of MIGRATIONS[v] ?? []) db.run(s)
      db.run('INSERT INTO schema_migrations(version,applied_at) VALUES(?,?)', [v, '2026-01-01T00:00:00Z'])
    }
    db.run("INSERT INTO settings VALUES('box.settings',?,'2026-01-01T00:00:00Z')", [JSON.stringify({ ...NG_DEFAULT_BOX_SETTINGS, language: 'en', admin_language: 'en' })])
    db.run("INSERT INTO settings VALUES('admin.password_hash',?,'2026-01-01T00:00:00Z')", [await hashAdminPassword('Passwort1', new Uint8Array(16), 210000)])
    const w = new zip.ZipWriter(new zip.BlobWriter())
    await w.add('manifest.json', new zip.TextReader(JSON.stringify({ format: 2, created_at: '2026-01-01T00:00:00Z', version: '1.0.0', includes_media: false, sections: ['database'] })))
    await w.add('database/mupibox.db', new zip.Uint8ArrayReader(db.export()))
    await w.add('files/sounds/custom_start.mp3', new zip.Uint8ArrayReader(new Uint8Array(10)))
    db.close()
    const base = await w.close()
    const out = await convert({ SQL, classicFile: await makeClassicZip({ media: false }), baseFile: base, options: {}, now: NOW })
    const R = await readOutput(out.result)
    assert.equal(schemaVersion(R.db), NG_SCHEMA_VERSION)
    assert.equal(R.manifest.version, NG_VERSION)
    assert.deepEqual(R.manifest.sections, ['database', 'sounds', 'artwork'])
    assert.equal(labelOf(R.db, rows(R.db, "SELECT id FROM navigation_nodes WHERE node_type='category' ORDER BY sort_order")[0].id), 'Audiobooks')
    R.db.close()
    if (withGo) {
      const r = await ngsim(out.result)
      assert.ok(r.ok, r.output)
    }
  })

  it('refuses what it cannot convert', async () => {
    await assert.rejects(convert({ SQL, classicFile: await makeClassicZip(), options: {} }), /admin password/)
    await assert.rejects(convert({ SQL, classicFile: await makeClassicZip(), options: { adminPassword: 'abc' } }), /at least 6/)
    await assert.rejects(convert({ SQL, classicFile: new Blob(['hello']), options: { adminPassword: PASSWORD } }), /neither/)
    const w = new zip.ZipWriter(new zip.BlobWriter())
    await w.add('readme.txt', new zip.TextReader('x'))
    await assert.rejects(convert({ SQL, classicFile: await w.close(), options: { adminPassword: PASSWORD } }), /not a MuPiBox Classic backup/)
    await assert.rejects(convert({ SQL, classicFile: await makeClassicZip(), baseFile: await makeClassicZip(), options: {} }), /NG backup/)
  })
})

describe('restore harness', { skip: !withGo && 'Go is not installed' }, () => {
  it('rejects broken backups (the harness is not a rubber stamp)', async () => {
    const good = await convert({ SQL, classicFile: await makeClassicZip({ media: false }), options: { adminPassword: PASSWORD }, now: NOW })
    assert.ok(good.result)
    const reader = new zip.ZipReader(new zip.BlobReader(good.result))
    const entries = await reader.getEntries()
    type Mutate = (name: string, data: Uint8Array) => Promise<{ name: string; data: Uint8Array } | null>
    const copy = async (mutate: Mutate, extra?: (w: zip.ZipWriter<Blob>) => Promise<unknown>) => {
      const w = new zip.ZipWriter(new zip.BlobWriter())
      for (const e of entries) {
        if (e.directory) continue
        const data = await e.getData(new zip.Uint8ArrayWriter())
        const r = await mutate(e.filename, data)
        if (r) await w.add(r.name, new zip.Uint8ArrayReader(r.data))
      }
      await extra?.(w)
      return w.close()
    }
    const unchanged: Mutate = async (name, data) => ({ name, data })
    const unexpected = await copy(unchanged, (w) => w.add('files/artwork/sub/x.png', new zip.Uint8ArrayReader(new Uint8Array(3))))
    assert.equal((await ngsim(unexpected)).ok, false)

    const noSettings = await copy(async (name, data) => {
      if (name !== 'database/mupibox.db') return { name, data }
      const db = new SQL.Database(data)
      db.run("DELETE FROM settings WHERE key='box.settings'")
      const out = db.export()
      db.close()
      return { name, data: out }
    })
    const r = await ngsim(noSettings)
    assert.equal(r.ok, false)
    assert.match(r.output, /no box settings/)

    const badRow = await copy(async (name, data) => {
      if (name !== 'database/mupibox.db') return { name, data }
      const db = new SQL.Database(data)
      db.run("UPDATE navigation_nodes SET source_ref='../etc' WHERE provider='local-library'")
      const out = db.export()
      db.close()
      return { name, data: out }
    })
    assert.match((await ngsim(badRow)).output, /below the media root/)

    const badVolume = await copy(async (name, data) => {
      if (name !== 'database/mupibox.db') return { name, data }
      const db = new SQL.Database(data)
      db.run(`UPDATE settings SET value='{"language":"de","admin_language":"de","audio":{"startup_volume":90,"max_volume":80}}' WHERE key='box.settings'`)
      const out = db.export()
      db.close()
      return { name, data: out }
    })
    assert.match((await ngsim(badVolume)).output, /startup_volume must be between/)
    await reader.close()
  })
})
