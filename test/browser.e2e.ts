// End-to-end in real browsers: the built site (dist/) converts backups the way a user does it.
//   npm run build && node --test test/browser.e2e.ts
// BROWSERS picks the engines (default: chromium; CI: chromium,firefox,webkit). The downloaded backups go to
// E2E_OUT (CI hands them to the real-NG job) and through tools/ngsim when Go is installed.
import assert from 'node:assert/strict'
import fs from 'node:fs'
import http from 'node:http'
import path from 'node:path'
import { after, before, describe, it } from 'node:test'
import { fileURLToPath } from 'node:url'
import { chromium, firefox, webkit, type Browser, type BrowserType, type Page } from 'playwright'

import { ARD_ENDPOINT } from '../src/ard.ts'
import { ardFetch, makeClassicZip, makeRealShapedZip, resumeList, resumeMedia } from './fixtures.ts'
import { ngsim, ngsimAvailable } from './ngsim.ts'

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)))
const dist = path.join(root, 'dist')
const OUT = process.env.E2E_OUT ?? fs.mkdtempSync(path.join(root, 'node_modules', '.e2e-'))
const PASSWORD = 'Geheim123'
const ENGINES: Record<string, BrowserType> = { chromium, firefox, webkit }
const browsers = (process.env.BROWSERS ?? 'chromium').split(',').map((b) => b.trim()).filter(Boolean)
const withGo = ngsimAvailable()

const TYPES: Record<string, string> = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.wasm': 'application/wasm' }

/** Serves dist/ below /MuPiVerter/, as GitHub Pages does. */
function serve(): Promise<{ url: string; close: () => void }> {
  const server = http.createServer((req, res) => {
    const url = new URL(req.url ?? '/', 'http://localhost')
    if (!url.pathname.startsWith('/MuPiVerter/')) {
      res.writeHead(404).end()
      return
    }
    let file = path.join(dist, decodeURIComponent(url.pathname.slice('/MuPiVerter/'.length)) || 'index.html')
    if (!file.startsWith(dist)) {
      res.writeHead(403).end()
      return
    }
    if (fs.existsSync(file) && fs.statSync(file).isDirectory()) file = path.join(file, 'index.html')
    fs.readFile(file, (err, data) => {
      if (err) res.writeHead(404).end()
      else res.writeHead(200, { 'Content-Type': TYPES[path.extname(file)] ?? 'application/octet-stream' }).end(data)
    })
  })
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      const address = server.address()
      const port = typeof address === 'object' && address ? address.port : 0
      resolve({ url: `http://127.0.0.1:${port}/MuPiVerter/`, close: () => server.close() })
    })
  })
}

const file = async (name: string, blob: Blob) => ({ name, mimeType: 'application/zip', buffer: Buffer.from(await blob.arrayBuffer()) })

/** Answers the page's ARD Audiothek lookups like the real API (the browser never reaches the internet here). */
async function mockArd(page: Page) {
  await page.route(ARD_ENDPOINT, async (route) => {
    const response = await ardFetch(ARD_ENDPOINT, { method: 'POST', body: route.request().postData() ?? '' })
    await route.fulfill({ status: 200, contentType: 'application/json', headers: { 'Access-Control-Allow-Origin': '*' }, body: await response.text() })
  })
}

async function convertAndDownload(page: Page, saveAs: string): Promise<{ summary: string; file: string }> {
  await page.click('#convert')
  await page.waitForSelector('#result:not([hidden])', { timeout: 120_000 })
  const summary = (await page.textContent('#result-summary')) ?? ''
  const [download] = await Promise.all([page.waitForEvent('download'), page.click('#download')])
  const target = path.join(OUT, saveAs)
  await download.saveAs(target)
  return { summary, file: target }
}

async function checkWithNgsim(target: string, options: { contentsOnly?: boolean } = {}) {
  if (!withGo) return
  const r = await ngsim(new Blob([fs.readFileSync(target)]), options)
  assert.ok(r.ok, r.output)
}

if (!fs.existsSync(path.join(dist, 'index.html'))) throw new Error('dist/ is missing: run npm run build first')

for (const name of browsers) {
  const engine = ENGINES[name]
  if (!engine) throw new Error(`unknown browser ${name}`)

  describe(`the converter page in ${name}`, () => {
    let browser: Browser
    let site: { url: string; close: () => void }
    const errors: string[] = []

    before(async () => {
      fs.mkdirSync(OUT, { recursive: true })
      site = await serve()
      // (E2E_PROXY: an HTTP proxy for the browsers' requests to the internet, where the machine has no direct access)
      const proxy = process.env.E2E_PROXY
      browser = await engine.launch(proxy ? { proxy: { server: proxy, bypass: 'localhost,127.0.0.1' } } : {})
    })
    after(async () => {
      await browser?.close()
      site?.close()
    })

    async function open({ realArd = false } = {}): Promise<Page> {
      const page = await browser.newPage({ acceptDownloads: true })
      page.on('pageerror', (e) => errors.push(`${name}: ${e.message}`))
      page.on('console', (m) => {
        if (m.type() === 'error') errors.push(`${name}: ${m.text()}`)
      })
      if (!realArd) await mockArd(page)
      await page.goto(site.url)
      return page
    }

    it('converts a full Classic backup into a new NG backup', async () => {
      const page = await open()
      await page.click('[data-ui-lang=de]')
      await page.setInputFiles('#classic-file', await file('mupibox-backup.zip', await makeClassicZip()))
      await page.fill('#password', PASSWORD)
      await page.fill('#password2', PASSWORD)
      await page.check('#resume-category')
      await page.check('#resolve-ard')
      const { summary, file: saved } = await convertAndDownload(page, `${name}-fresh.zip`)
      assert.match(summary, /4 Kategorien, 20 Medieneinträge, 8 RFID-Karten, 6 Dateien/)
      const report = (await page.textContent('#report')) ?? ''
      assert.ok(report.includes('Startup volume 40 and maximum volume 80'), report)
      assert.ok(!report.includes('ARD shows were not taken over'), 'ARD lookup went through')
      assert.ok(await page.isVisible('#restore-spotify'), 'the hint on Spotify')
      assert.match((await page.textContent('#restore-spotify')) ?? '', /sperrt Spotify/)
      await checkWithNgsim(saved)
      await checkWithNgsim(saved, { contentsOnly: true })
      assert.deepEqual(errors, [])
      await page.close()
    })

    it('takes the play positions of a resume.json over', async () => {
      const page = await open()
      await page.setInputFiles('#classic-file', await file('mupibox-backup.zip', await makeClassicZip({ extraMedia: resumeMedia() })))
      await page.setInputFiles('#resume-file', { name: 'resume.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(resumeList)) })
      await page.fill('#password', PASSWORD)
      await page.fill('#password2', PASSWORD)
      await page.uncheck('#resolve-ard')
      const { file: saved } = await convertAndDownload(page, `${name}-positions.zip`)
      const report = (await page.textContent('#report')) ?? ''
      assert.ok(report.includes('2 play position(s) of local folders were taken over'), report)
      await checkWithNgsim(saved)
      assert.deepEqual(errors, [])
      await page.close()
    })

    it('replaces the content of an NG backup', async () => {
      const page = await open()
      await page.setInputFiles('#classic-file', await file('classic.zip', await makeRealShapedZip()))
      await page.check('input[name=target][value=merge]')
      await page.setInputFiles('#base-file', { name: 'ng.zip', mimeType: 'application/zip', buffer: fs.readFileSync(path.join(OUT, `${name}-fresh.zip`)) })
      await page.check('input[name=mode][value=replace]')
      const { summary, file: saved } = await convertAndDownload(page, `${name}-replace.zip`)
      assert.match(summary, /^4 (categories|Kategorien)/)
      await checkWithNgsim(saved)
      assert.deepEqual(errors, [])
      await page.close()
    })

    // the page asks ARD Audiothek from the browser: only works while its API allows other origins (CORS)
    it('looks up ARD shows at the real ARD Audiothek', { skip: !process.env.ARD_LIVE && 'ARD_LIVE is not set' }, async () => {
      const page = await open({ realArd: true })
      await page.click('[data-ui-lang=en]')
      await page.setInputFiles('#classic-file', await file('mupibox-backup.zip', await makeClassicZip({ media: false })))
      await page.fill('#password', PASSWORD)
      await page.fill('#password2', PASSWORD)
      await page.check('#resolve-ard')
      await convertAndDownload(page, `${name}-ard.zip`)
      const report = (await page.textContent('#report')) ?? ''
      assert.ok(!report.includes('ARD Audiothek could not be asked'), report)
      assert.ok(!report.includes('ARD show "Betthupferl"'), `the ARD show was taken over: ${report}`)
      assert.deepEqual(errors, [])
      await page.close()
    })

    it('explains what it cannot convert', async () => {
      const page = await open()
      await page.click('[data-ui-lang=en]')
      await page.setInputFiles('#classic-file', await file('classic.zip', await makeClassicZip({ media: false })))
      await page.fill('#password', PASSWORD)
      await page.fill('#password2', 'Anders123')
      await page.click('#convert')
      assert.equal(await page.textContent('#env-error'), 'The two passwords differ.')
      // an NG backup is not a Classic backup
      await page.setInputFiles('#classic-file', { name: 'ng.zip', mimeType: 'application/zip', buffer: fs.readFileSync(path.join(OUT, `${name}-fresh.zip`)) })
      await page.fill('#password2', PASSWORD)
      await page.click('#convert')
      await page.waitForSelector('#env-error:not([hidden])')
      assert.match((await page.textContent('#env-error')) ?? '', /already a MuPiBox NG backup/)
      // pageerror/console errors: the failed conversion is logged on purpose
      await page.close()
    })
  })
}
