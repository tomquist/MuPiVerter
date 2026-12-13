// End-to-end: converted backups restored into the real MuPiBox NG server (the official release binary).
// Runs when NG_DIR points at an unpacked NG release (CI does this on an arm64 runner); skipped otherwise.
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { after, describe, it } from 'node:test'

import { convert } from '../src/convert.ts'
import { SQL } from './env.ts'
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
    keep('fresh-first-run.json', (await ng.request('GET', '/api/admin/first-run')).body)
    keep('fresh-settings.json', (await ng.request('GET', '/api/admin/settings')).body)
    await ng.setPassword('Vorher123')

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
    keep('full-home.json', (await ng.get('/api/home')).body)
    keep('full-library.json', (await ng.get('/api/library')).body)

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
