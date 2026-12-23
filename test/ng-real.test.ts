// End-to-end: converted backups restored into the real MuPiBox NG server (the official release binary).
// Runs when NG_DIR points at an unpacked NG release (CI does this on an arm64 runner); skipped otherwise.
import assert from 'node:assert/strict'
import fs from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import { after, describe, it } from 'node:test'

import type { Database } from 'sql.js'
import { convert, LANGUAGES } from '../src/convert.ts'
import { NG_DEFAULT_BOX_SETTINGS, NG_SETTINGS_VERSION } from '../src/ng-default-settings.ts'
import { shortHash } from '../src/util.ts'
import { all, createDatabase, scalar, schemaVersion } from '../src/ng-schema.ts'
import { NG_SCHEMA_VERSION } from '../src/ng-schema-data.ts'
import { SQL, zip } from './env.ts'
import { ardFetch, library, makeClassicZip, makeRealShapedZip, mp3, nfc, RESUME_FOLDER, resumeList } from './fixtures.ts'
import { CardReader, NG_DIR, NgServer } from './ng-real.ts'

const PASSWORD = 'Geheim123'
const NOW = new Date('2026-12-13T10:00:00Z')
const OUT = process.env.NG_OUT ?? ''
const servers: NgServer[] = []
// a named pipe at /dev/input/eventN that stands in for a USB card reader (CI creates it); card tests are skipped without
const CARD_READER = process.env.NG_CARD_READER ?? ''
// NG fetches podcast feeds only from public addresses (no loopback, private, link-local or reserved): CI puts 192.88.99.10
// on the loopback interface for this; without it the first external IPv4 address of the machine is used
const MEDIA_HOST = process.env.NG_MEDIA_HOST ?? externalAddress()

function externalAddress(): string {
  for (const list of Object.values(os.networkInterfaces())) {
    for (const a of list ?? []) if (a.family === 'IPv4' && !a.internal) return a.address
  }
  return ''
}

/** Serves podcast feeds (any *.xml path, titled "Feed <name>") and their episodes, standing in for the internet. */
async function mediaHost(host: string) {
  const requests: string[] = []
  const server = http.createServer((req, res) => {
    const url = new URL(req.url ?? '/', `http://${req.headers.host}`)
    requests.push(url.pathname)
    const feed = url.pathname.match(/^\/(.+)\.xml$/)
    if (feed) {
      res.setHeader('Content-Type', 'application/rss+xml')
      res.end(
        `<?xml version="1.0" encoding="UTF-8"?><rss version="2.0"><channel><title>Feed ${feed[1]}</title>` +
          `<item><title>Episode ${feed[1]}</title><guid>${feed[1]}-1</guid><pubDate>Sat, 12 Dec 2026 10:00:00 GMT</pubDate>` +
          `<enclosure url="http://${req.headers.host}/${feed[1]}-1.mp3" type="audio/mpeg" length="1024"/></item></channel></rss>`,
      )
    } else {
      res.setHeader('Content-Type', 'audio/mpeg')
      res.end(Buffer.alloc(1024))
    }
  })
  await new Promise<void>((resolve) => server.listen(0, '0.0.0.0', resolve))
  const address = server.address()
  const port = typeof address === 'object' && address ? address.port : 0
  return { url: `http://${host}:${port}`, requests, close: () => new Promise((resolve) => server.close(resolve)) }
}

const PINNED = JSON.parse(fs.readFileSync(new URL('./ng-release.json', import.meta.url), 'utf8')) as { version: string }

/** Where NG's default box settings differ from the template (the languages aside), as "path: template → NG" lines. */
function settingsDrift(template: unknown, actual: unknown, at = ''): string[] {
  if (['language', 'admin_language', 'tts.language'].includes(at)) return []
  const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)
  if (isObj(template) && isObj(actual)) {
    const keys = [...new Set([...Object.keys(template), ...Object.keys(actual)])].sort()
    return keys.flatMap((k) => settingsDrift(template[k], actual[k], at ? `${at}.${k}` : k))
  }
  const a = JSON.stringify(template)
  const b = JSON.stringify(actual)
  return a === b ? [] : [`${at}: ${a ?? '(missing)'} → ${b ?? '(missing)'}`]
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

/** Keeps what NG answered, for the CI artifact and for reading in the log. */
function keep(name: string, value: unknown) {
  const text = typeof value === 'string' ? value : JSON.stringify(value, null, 2)
  if (OUT) {
    fs.mkdirSync(OUT, { recursive: true })
    fs.writeFileSync(path.join(OUT, name), text)
  }
  console.log(`--- ${name}\n${text.length > 6000 ? `${text.slice(0, 6000)}\n…` : text}`)
}

async function server(name: string): Promise<NgServer> {
  const ng = await NgServer.start(name)
  servers.push(ng)
  return ng
}

/** The database of an NG backup. */
async function backupDatabase(backup: Blob) {
  const reader = new zip.ZipReader(new zip.BlobReader(backup))
  const entry = (await reader.getEntries()).find((e) => e.filename === 'database/mupibox.db')
  assert.ok(entry && !entry.directory)
  const db = new SQL.Database(await entry.getData(new zip.Uint8ArrayWriter()))
  await reader.close()
  return db
}

/** A setting of an NG backup's database. */
async function backupSetting(backup: Blob, key: string): Promise<unknown> {
  const db = await backupDatabase(backup)
  try {
    return scalar(db, 'SELECT value FROM settings WHERE key=?', [key])
  } finally {
    db.close()
  }
}

async function fullConversion(): Promise<Blob> {
  const out = await convert({
    SQL,
    classicFile: await makeClassicZip(),
    options: { language: 'de', adminPassword: PASSWORD, includeMedia: true, resumeCategory: true, resolveArd: true },
    fetchFn: ardFetch,
    now: NOW,
  })
  assert.ok(out.result)
  return out.result
}

describe('restore into the real NG server', { skip: !NG_DIR && 'NG_DIR is not set' }, () => {
  after(async () => {
    for (const ng of servers) {
      if (OUT) fs.copyFileSync(ng.logFile, path.join(OUT, `${path.basename(ng.dir)}.log`))
      await ng.dispose()
    }
  })

  // What tools/ng-drift.ts turns into a GitHub issue: how this NG differs from the release the converter is verified
  // against. The converter follows the newest release it was updated for, which may be one of NG's test channel.
  it('reports how this NG differs from the converter', async () => {
    const ng = await server('drift')
    await ng.setPassword('Vorher123')
    const own = await ng.downloadBackup()
    if (OUT) fs.writeFileSync(path.join(OUT, 'ng-own-backup.zip'), Buffer.from(await own.arrayBuffer()))
    const { version } = (await ng.get('/api/health')).body as { version: string }
    const db = await backupDatabase(own)
    const schema = schemaVersion(db)
    // every table, index and column as SQLite stores them, NG's own database against the converter's
    const layout = (d: Database) => all(d, "SELECT type, name, sql FROM sqlite_master WHERE name NOT LIKE 'sqlite_%' ORDER BY type, name").map((r) => `${r.type} ${r.name}: ${String(r.sql ?? '').replace(/\s+/g, ' ')}`)
    const ngLayout = layout(db)
    assert.ok(ngLayout.length > 20, 'NG\'s own database has its tables')
    db.close()
    const ours = createDatabase(SQL)
    const converterLayout = layout(ours)
    ours.close()
    const tables = [...ngLayout.filter((l) => !converterLayout.includes(l)).map((l) => `NG only: ${l}`), ...converterLayout.filter((l) => !ngLayout.includes(l)).map((l) => `converter only: ${l}`)]
    const fresh = JSON.parse(String(await backupSetting(own, 'box.settings')))
    const drift = { version, basis: NG_SETTINGS_VERSION, schema, converterSchema: NG_SCHEMA_VERSION, settings: settingsDrift(NG_DEFAULT_BOX_SETTINGS, fresh) }
    keep('drift.json', drift)
    keep('schema-diff.json', tables)
    if (version === PINNED.version) {
      // the converter may be ahead of the pinned release, never behind it
      assert.ok(schema <= NG_SCHEMA_VERSION, 'NG creates a newer schema than the converter writes')
      if (schema === NG_SCHEMA_VERSION) assert.deepEqual(tables, [], 'NG creates other tables or columns than the converter writes')
      const behind = version === NG_SETTINGS_VERSION ? drift.settings : drift.settings.filter((line) => line.includes(': (missing) → '))
      assert.deepEqual(behind, [], 'src/ng-default-settings.ts is out of date: regenerate it with tools/ng-default-settings.ts')
    }
  })

  it('restores a converted full backup', async () => {
    const ng = await server('full')
    await ng.setPassword('Vorher123')
    keep('fresh-first-run.json', (await ng.request('GET', '/api/admin/first-run')).body)
    keep('fresh-settings.json', (await ng.get('/api/admin/settings')).body)

    const restored = await ng.restore(await fullConversion())
    keep('full-restore-response.json', { status: restored.status, body: restored.body ?? restored.text })
    assert.equal(restored.status, 200, `${restored.text}\n${ng.log()}`)

    await ng.login(PASSWORD)
    const navigation = await ng.get('/api/admin/navigation')
    keep('full-navigation.json', navigation.body)
    const rfid = await ng.get('/api/admin/rfid/bindings')
    keep('full-rfid.json', rfid.body)
    const settings = await ng.get('/api/admin/settings')
    keep('full-settings.json', settings.body)
    keep('full-first-run.json', (await ng.get('/api/admin/first-run')).body)
    const restoredSettings = JSON.parse(String(await backupSetting(await ng.downloadBackup(), 'box.settings')))
    assert.equal(restoredSettings.language, 'de')
    assert.equal(restoredSettings.audio.startup_volume, 40)
    assert.equal(restoredSettings.audio.max_volume, 80)
    const home = (await ng.get('/api/home')).body
    keep('full-home.json', home)
    // the converted covers load the way the UI loads them: the cover value as it stands, relative to the box
    const covers = new Set<string>()
    const collect = (o: unknown): void => {
      if (Array.isArray(o)) o.forEach(collect)
      else if (o && typeof o === 'object') for (const [k, v] of Object.entries(o)) k === 'cover' && typeof v === 'string' ? covers.add(v) : collect(v)
    }
    collect(home)
    const served = [...covers].filter((c) => !/^https?:/.test(c))
    assert.ok(served.some((c) => c.startsWith('/api/artwork/')), `a radio cover from the artwork cache: ${[...covers].join(', ')}`)
    for (const c of served) assert.equal((await ng.request('GET', c)).status, 200, `cover ${c} loads`)
    keep('full-library.json', (await ng.get('/api/library')).body)

    // every converted card points at something NG can play (Audible only once Audible is connected)
    const bindings = (rfid.body as { bindings: { tag_uid: string; target_type: string; resolvable: boolean }[] }).bindings
    assert.equal(bindings.length, 8)
    for (const b of bindings) assert.equal(b.resolvable, b.target_type !== 'audible-book', `card ${b.tag_uid} (${b.target_type})`)

    const nav = JSON.stringify(navigation.body)
    for (const label of ['Hörspiele', 'Musik', 'Sonstiges', 'Weiterhören', 'Die drei ???', 'Benjamin Blümchen', 'Kinderlieder']) {
      assert.ok(nav.includes(label), `navigation shows ${label}`)
    }
    assert.ok(fs.existsSync(path.join(ng.dir, 'music', 'audiobook', 'Benjamin Blümchen', 'Folge 1', '01 Teil 1.mp3')), 'media restored')

    // NG still starts on the restored database
    await ng.stop()
    await ng.launch()
    await ng.login(PASSWORD)
    assert.equal(JSON.stringify((await ng.get('/api/admin/navigation')).body), nav)
  })

  it('plays the converted media and RFID cards', { skip: !MEDIA_HOST && 'no external address for the podcast feeds' }, async () => {
    const host = await mediaHost(MEDIA_HOST)
    try {
      const ng = await server('play')
      await ng.setPassword('Vorher123')
      // the fixture with its podcast feeds served from here
      const local = <T>(value: T): T => JSON.parse(JSON.stringify(value).replaceAll('http://example.org/', `${host.url}/`))
      const out = await convert({
        SQL,
        classicFile: await makeClassicZip({ lib: local(library), tags: local(nfc) }),
        options: { language: 'de', adminPassword: PASSWORD, includeMedia: true, resumeCategory: true, resolveArd: true },
        fetchFn: ardFetch,
        now: NOW,
      })
      assert.ok(out.result)
      const restored = await ng.restore(out.result)
      assert.equal(restored.status, 200, restored.text)
      // NG applies the audio settings when the player starts
      await ng.stop()
      await ng.launch()
      await ng.login(PASSWORD)
      const idle = (await ng.get('/api/status')).body
      assert.equal(idle.volume, 40, 'startup volume')
      assert.equal(idle.max_volume, 80, 'maximum volume')

      // everything on the home screen that plays without an account or internet service: local folders, radio, podcasts
      const played: Record<string, string[]> = { 'local-library': [], radio: [], podcast: [] }
      const notPlayed: string[] = []
      const play = async (target: { provider: string; name?: string }, expected: string) => {
        const r = await ng.request('POST', '/api/content/play', target)
        assert.equal(r.status, 200, `play ${JSON.stringify(target)}: ${r.text}`)
        assert.equal(r.body.started, true, r.text)
        assert.equal(r.body.status.state, 'playing', r.text)
        assert.equal(r.body.status.folder, expected, r.text)
        played[target.provider]!.push(expected)
      }
      const browse = async (target: Record<string, string>) => {
        const r = await ng.request('GET', `/api/content/browse?${new URLSearchParams(target)}`)
        assert.equal(r.status, 200, `browse ${JSON.stringify(target)}: ${r.text}`)
        return r.body as { title?: string; items: any[] }
      }
      const visit = async (entry: any, title: string, parentTitle = ''): Promise<void> => {
        const target = entry.playback_target
        const container = entry.browse_target
        if (target && target.provider in played) await play(target, target.provider === 'podcast' ? parentTitle : target.name)
        else if (container && ['collection', 'local-library', 'podcast'].includes(container.provider)) {
          const children = await browse(container)
          for (const child of children.items) await visit(child, child.display_name, children.title)
        } else notPlayed.push(`${entry.kind ?? entry.type} ${title}`)
      }
      const home = (await ng.get('/api/home')).body
      for (const category of home.categories) for (const row of category.rows) for (const item of row.items) await visit(item, item.title)
      keep('play-results.json', { played, notPlayed })
      const sorted = (list: string[]) => [...new Set(list)].sort()
      assert.deepEqual(sorted(played['local-library']!), ['Einzelalbum', 'Folge 1', 'Folge 2', 'Weihnachten'])
      assert.deepEqual(sorted(played.radio!), ['1LIVE', 'Radio Teddy', 'WDR 2'])
      assert.deepEqual(sorted(played.podcast!), ['Feed feed', 'Feed kakadu'])

      if (!CARD_READER) return
      // the Classic RFID cards, scanned on an emulated USB reader
      const reader = new CardReader(CARD_READER)
      try {
        const connected = await ng.request('POST', '/api/admin/rfid/reader', { reader_type: 'hid-keyboard-wedge', device_path: CARD_READER })
        assert.equal(connected.status, 200, connected.text)
        // what each card does: plays (status shows it) or is handed to its provider, which is not set up here
        const cards: Record<string, { plays?: string; provider?: string; orPlays?: boolean }> = {
          '04A1B2C3': { provider: 'spotify-album' },
          '04A1B2C4': { plays: 'Folge 1' },
          '04A1B2C5': { plays: 'WDR 2' },
          '04A1B2C6': { provider: 'spotify-playlist' },
          '04A1B2C7': { plays: 'Feed feed' },
          '04A1B2C9': { provider: 'audible-book' },
          '04A1B2CA': { provider: 'spotify-album' },
          // ARD Sounds needs no account: with internet NG plays the show, without it the provider fails
          '04A1B2CC': { provider: 'ard-sounds-show', orPlays: true },
        }
        const bindings = (await ng.get('/api/admin/rfid/bindings')).body.bindings as { tag_uid: string }[]
        assert.deepEqual(bindings.map((b) => b.tag_uid).sort(), Object.keys(cards).sort())
        const scans: Record<string, string> = {}
        for (const [uid, expected] of Object.entries(cards)) {
          const before = (await ng.get('/api/status')).body
          const offset = ng.logSize()
          reader.scan(uid)
          let outcome = ''
          for (let i = 0; i < 80 && !outcome; i++) {
            await sleep(250)
            const failed = ng.logSince(offset).match(/rfid\/barcode playback failed \(type=([a-z-]+)[^)]*\): (.*)/)
            const now = (await ng.get('/api/status')).body
            if (failed) outcome = `handed to ${failed[1]}: ${failed[2]}`
            else if (now.playback_session !== before.playback_session && now.state === 'playing') outcome = `plays ${now.folder}`
          }
          scans[uid] = outcome
          if (expected.plays) assert.equal(outcome, `plays ${expected.plays}`, `card ${uid}\n${ng.logSince(offset)}`)
          else assert.match(outcome, new RegExp(`^(handed to ${expected.provider}:${expected.orPlays ? '|plays .' : ''})`), `card ${uid}\n${ng.logSince(offset)}`)
          await sleep(1600) // NG ignores scans within its debounce time
        }
        keep('card-scans.json', scans)
      } finally {
        reader.close()
      }
      assert.ok(host.requests.includes('/feed.xml') && host.requests.includes('/kakadu.xml'), `feeds fetched: ${host.requests}`)
    } finally {
      await host.close()
    }
  })

  it('goes on where Classic stopped (resume list)', async () => {
    const ng = await server('resume')
    await ng.setPassword('Vorher123')
    // the track number tags sort the folder differently from the file names (01, 10, 02): NG finds the track by its id
    const extraMedia: [string, Uint8Array][] = [
      [`${RESUME_FOLDER}/01.mp3`, mp3(6, '1')],
      [`${RESUME_FOLDER}/02.mp3`, mp3(10, '3')],
      [`${RESUME_FOLDER}/10.mp3`, mp3(4, '2')],
    ]
    const out = await convert({
      SQL,
      classicFile: await makeClassicZip({ resume: resumeList, extraMedia }),
      options: { language: 'de', adminPassword: PASSWORD, includeMedia: true, resumeCategory: true, resolveArd: false },
      now: NOW,
    })
    assert.ok(out.result)
    keep('resume-report.json', out.report)
    assert.equal(out.stats.playPositions, 2)
    const restored = await ng.restore(out.result)
    assert.equal(restored.status, 200, restored.text)
    await ng.login(PASSWORD)

    const home = (await ng.get('/api/home')).body
    keep('resume-home.json', home)
    const row = home.categories.flatMap((c: any) => c.rows).find((r: any) => r.labels?.de === 'Fortsetzen')
    assert.ok(row, 'the "Fortsetzen" row')
    // newest first: Weihnachten (2 Dec), then Buch (1 Dec)
    assert.deepEqual(row.items.map((i: any) => [i.kind, i.title]), [['resume', 'Weihnachten'], ['resume', 'Buch']])
    const buch = row.items[1]
    assert.match(buch.subtitle, /50%/)

    const r = await ng.request('POST', '/api/content/play', buch.playback_target)
    assert.equal(r.status, 200, r.text)
    assert.equal(r.body.started, true, r.text)
    const status = (await ng.get('/api/status')).body
    keep('resume-status.json', status)
    assert.equal(status.folder, 'Buch')
    // 02.mp3 is third in NG's order (by its tag), and goes on half way through its 10 seconds
    assert.equal(status.index, 2, JSON.stringify(status.queue))
    assert.equal(status.queue[2].metadata.track_number, 3)
    assert.ok(status.position >= 4.9 && status.position < 9, `position ${status.position}`)

    // NG 1.1.1 and newer also go on when the folder itself is played (NG 1.1.0 starts it from the beginning)
    const { version } = (await ng.get('/api/health')).body as { version: string }
    if (version === '1.1.0') return
    const folder = await ng.request('POST', '/api/content/play', { provider: 'local-library', type: 'local-folder', id: await shortHash(RESUME_FOLDER), name: 'Buch' })
    assert.equal(folder.status, 200, folder.text)
    const again = (await ng.get('/api/status')).body
    keep('resume-folder-status.json', again)
    assert.equal(again.index, 2, JSON.stringify(again.queue))
    assert.ok(again.position >= 4.9 && again.position < 9, `position ${again.position}`)
  })

  it('restores the contents only', async () => {
    const ng = await server('contents')
    await ng.setPassword('Vorher123')
    const restored = await ng.restore(await fullConversion(), { contentsOnly: true, includeMedia: false })
    keep('contents-restore-response.json', { status: restored.status, body: restored.body ?? restored.text })
    assert.equal(restored.status, 200, `${restored.text}\n${ng.log()}`)
    // the box keeps its own password and settings
    await ng.login('Vorher123')
    const nav = JSON.stringify((await ng.get('/api/admin/navigation')).body)
    assert.ok(nav.includes('Die drei ???'))
  })

  it('merges into a backup made by NG itself', async () => {
    const ng = await server('merge')
    await ng.setPassword('Vorher123')
    const own = await ng.downloadBackup()
    const out = await convert({ SQL, classicFile: await makeClassicZip({ media: false }), baseFile: own, options: { mode: 'append', resolveArd: false }, now: NOW })
    assert.ok(out.result)
    keep('merge-report.json', out.report)
    const restored = await ng.restore(out.result)
    keep('merge-restore-response.json', { status: restored.status, body: restored.body ?? restored.text })
    assert.equal(restored.status, 200, `${restored.text}\n${ng.log()}`)
    await ng.login('Vorher123')
    const nav = JSON.stringify((await ng.get('/api/admin/navigation')).body)
    keep('merge-navigation.json', nav)
    assert.ok(nav.includes('Die drei ???'))
  })

  it('restores a conversion in every language', async () => {
    const ng = await server('languages')
    await ng.setPassword(PASSWORD)
    const classicFile = new Blob([JSON.stringify([{ type: 'radio', category: 'music', artist: 'Radio', title: 'Sender', id: 'http://example.org/stream.mp3' }])])
    for (const language of LANGUAGES) {
      const out = await convert({ SQL, classicFile, options: { language, adminPassword: PASSWORD }, now: NOW })
      assert.ok(out.result)
      await ng.login(PASSWORD)
      // NG names its safety backup by the second: one restore per second
      await new Promise((resolve) => setTimeout(resolve, 1100))
      const restored = await ng.restore(out.result)
      assert.equal(restored.status, 200, `${language}: ${restored.text}\n${ng.log()}`)
      await ng.login(PASSWORD)
      const settings = JSON.parse(String(await backupSetting(await ng.downloadBackup(), 'box.settings')))
      assert.equal(settings.language, language)
    }
  })

  // The backups the browser test downloaded from the converter page (CI: Chromium, Firefox and WebKit)
  const browserDir = process.env.BROWSER_BACKUPS ?? ''
  const browserBackups = browserDir && fs.existsSync(browserDir) ? fs.readdirSync(browserDir).filter((f) => f.endsWith('.zip')).sort() : []
  it('restores the backups converted in the browsers', { skip: !browserBackups.length && 'BROWSER_BACKUPS holds no backups' }, async () => {
    const ng = await server('browsers')
    await ng.setPassword(PASSWORD)
    for (const name of browserBackups) {
      await ng.login(PASSWORD)
      await new Promise((resolve) => setTimeout(resolve, 1100))
      const restored = await ng.restore(new Blob([fs.readFileSync(path.join(browserDir, name))]))
      assert.equal(restored.status, 200, `${name}: ${restored.text}\n${ng.log()}`)
      await ng.login(PASSWORD)
      const nav = JSON.stringify((await ng.get('/api/admin/navigation')).body)
      assert.ok(nav.includes(name.endsWith('-replace.zip') ? 'Serie A' : 'Die drei ???'), name)
      if (name.endsWith('-replace.zip')) assert.ok(!nav.includes('Die drei ???'), `${name}: replace mode removed the old content`)
    }
  })

  it('restores a backup shaped like a real Classic backup', async () => {
    const ng = await server('real')
    await ng.setPassword('Vorher123')
    const out = await convert({ SQL, classicFile: await makeRealShapedZip(), options: { language: 'de', adminPassword: PASSWORD, resumeCategory: true }, now: NOW })
    assert.ok(out.result)
    const restored = await ng.restore(out.result)
    assert.equal(restored.status, 200, `${restored.text}\n${ng.log()}`)
    await ng.login(PASSWORD)
    const nav = JSON.stringify((await ng.get('/api/admin/navigation')).body)
    assert.ok(nav.includes('Serie A'))
  })
})
