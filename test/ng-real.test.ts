// End-to-end: converted backups restored into the real MuPiBox NG server (the official release binary).
// Runs when NG_DIR points at an unpacked NG release (CI does this on an arm64 runner); skipped otherwise.
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { after, describe, it } from 'node:test'

import { convert, LANGUAGES } from '../src/convert.ts'
import { NG_DEFAULT_BOX_SETTINGS } from '../src/ng-default-settings.ts'
import { scalar } from '../src/ng-schema.ts'
import { SQL, zip } from './env.ts'
import { ardFetch, makeClassicZip, makeRealShapedZip } from './fixtures.ts'
import { NG_DIR, NgServer } from './ng-real.ts'

const PASSWORD = 'Geheim123'
const NOW = new Date('2026-12-13T10:00:00Z')
const OUT = process.env.NG_OUT ?? ''
const servers: NgServer[] = []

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

/** A setting of an NG backup's database. */
async function backupSetting(backup: Blob, key: string): Promise<unknown> {
  const reader = new zip.ZipReader(new zip.BlobReader(backup))
  const entry = (await reader.getEntries()).find((e) => e.filename === 'database/mupibox.db')
  assert.ok(entry && !entry.directory)
  const db = new SQL.Database(await entry.getData(new zip.Uint8ArrayWriter()))
  await reader.close()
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
    keep('full-home.json', (await ng.get('/api/home')).body)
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
    if (OUT) fs.writeFileSync(path.join(OUT, 'ng-own-backup.zip'), Buffer.from(await own.arrayBuffer()))
    // the settings template of fresh conversions is what this NG writes on a fresh box
    const fresh = JSON.parse(String(await backupSetting(own, 'box.settings')))
    assert.deepEqual(
      { ...fresh, language: '', admin_language: '', tts: { ...fresh.tts, language: '' } },
      { ...NG_DEFAULT_BOX_SETTINGS, language: '', admin_language: '', tts: { ...NG_DEFAULT_BOX_SETTINGS.tts, language: '' } },
      'src/ng-default-settings.ts is out of date: regenerate it with tools/ng-default-settings.ts',
    )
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
