// The `mupiverter` command, run as a separate process: from the sources by default, or the built command when
// MUPIVERTER_CLI points at it (CI: dist-cli/mupiverter.js).
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { after, before, describe, it } from 'node:test'

import { zip } from './env.ts'
import { makeClassicZip, resumeList, resumeMedia } from './fixtures.ts'
import { ngsim, ngsimAvailable } from './ngsim.ts'

const CLI = path.resolve(import.meta.dirname, '..', process.env.MUPIVERTER_CLI ?? 'tools/cli.ts')
const withGo = ngsimAvailable()
let dir = ''
let classic = ''

function run(args: string[], env: Record<string, string> = {}) {
  const r = spawnSync(process.execPath, [CLI, ...args], {
    cwd: dir,
    encoding: 'utf8',
    env: { ...process.env, MUPIVERTER_PASSWORD: '', ...env },
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  return { code: r.status, stdout: r.stdout, stderr: r.stderr }
}

describe('mupiverter command', () => {
  before(async () => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mupiverter-cli-'))
    classic = path.join(dir, 'classic.zip')
    fs.writeFileSync(classic, Buffer.from(await (await makeClassicZip()).arrayBuffer()))
  })
  after(() => fs.rmSync(dir, { recursive: true, force: true }))

  it('prints help and version', () => {
    const help = run(['--help'])
    assert.equal(help.code, 0)
    assert.match(help.stdout, /Usage:\n {2}mupiverter <classic-backup\.zip\|data\.json> \[options\]/)
    const version = run(['-v'])
    assert.equal(version.code, 0)
    assert.match(version.stdout.trim(), /^(dev|\d+\.\d+\.\d+(\+[0-9a-f]{7})?)$/)
  })

  it('converts into a new NG backup that NG restores', async () => {
    const r = run([classic, '-o', 'ng.zip', '--password', 'Geheim123', '--language', 'en', '--no-ard'])
    assert.equal(r.code, 0, r.stderr)
    assert.match(r.stdout, /Converted: 4 categories, \d+ entries, .*7 RFID cards, 6 media files/)
    assert.match(r.stdout, /Written: ng\.zip/)
    const backup = new Blob([fs.readFileSync(path.join(dir, 'ng.zip'))])
    const reader = new zip.ZipReader(new zip.BlobReader(backup))
    const names = (await reader.getEntries()).map((e) => e.filename)
    await reader.close()
    assert.equal(names[0], 'manifest.json')
    assert.ok(names.includes('database/mupibox.db'))
    if (withGo) {
      const restored = await ngsim(backup)
      assert.ok(restored.ok, restored.output)
    }
  })

  it('takes the play positions of a resume list over', async () => {
    fs.writeFileSync(path.join(dir, 'with-files.zip'), Buffer.from(await (await makeClassicZip({ extraMedia: resumeMedia() })).arrayBuffer()))
    fs.writeFileSync(path.join(dir, 'resume.json'), JSON.stringify(resumeList))
    const r = run(['with-files.zip', '-o', 'positions.zip', '-p', 'Geheim123', '--no-ard', '--resume-list', 'resume.json'])
    assert.equal(r.code, 0, r.stderr)
    assert.match(r.stdout, /Converted: .*, 2 play positions/)
    const bad = run(['with-files.zip', '-o', 'x.zip', '-p', 'Geheim123', '-r', 'resume.json', '--no-positions'])
    assert.equal(bad.code, 2)
    assert.match(bad.stderr, /exclude each other/)
  })

  it('merges into an NG backup and reports as JSON', async () => {
    const r = run([classic, '-o', 'merged.zip', '--base', 'ng.zip', '--replace', '--no-media', '--json', '--no-ard'])
    assert.equal(r.code, 0, r.stderr)
    const out = JSON.parse(r.stdout) as { output: string; stats: Record<string, number>; report: { level: string; text: string }[] }
    assert.equal(out.output, 'merged.zip')
    assert.equal(out.stats.rfidCards, 7) // the ARD card needs the online lookup
    assert.equal(out.stats.mediaFiles, undefined)
    if (withGo) {
      const restored = await ngsim(new Blob([fs.readFileSync(path.join(dir, 'merged.zip'))]))
      assert.ok(restored.ok, restored.output)
    }
  })

  it('takes the password from the environment and refuses to overwrite', () => {
    const first = run([classic, '-o', 'env.zip', '-q', '--no-ard'], { MUPIVERTER_PASSWORD: 'Geheim123' })
    assert.equal(first.code, 0, first.stderr)
    assert.doesNotMatch(first.stdout, /Converted:/)
    const again = run([classic, '-o', 'env.zip', '--no-ard'], { MUPIVERTER_PASSWORD: 'Geheim123' })
    assert.equal(again.code, 2)
    assert.match(again.stderr, /env\.zip exists \(use --force/)
    assert.equal(run([classic, '-o', 'env.zip', '-f', '-q', '--no-ard'], { MUPIVERTER_PASSWORD: 'Geheim123' }).code, 0)
  })

  it('explains usage errors', () => {
    const cases: [string[], RegExp][] = [
      [[], /give the Classic backup to convert/],
      [[classic, '-o', 'x.zip'], /needs an admin password: pass --password/],
      [[classic, '--language', 'xx', '-p', 'Geheim123'], /unknown language xx/],
      [[classic, '--replace', '-p', 'Geheim123'], /--replace needs --base/],
      [['missing.zip', '-p', 'Geheim123'], /missing\.zip: no such file/],
      [[classic, '--bogus'], /Unknown option '--bogus'[\s\S]*Try mupiverter --help/],
    ]
    for (const [args, message] of cases) {
      const r = run(args)
      assert.equal(r.code, 2, `${args.join(' ')}: ${r.stderr}`)
      assert.match(r.stderr, message)
    }
    assert.ok(!fs.existsSync(path.join(dir, 'x.zip')))
  })

  it('fails on a file that is no Classic backup, leaving no output behind', () => {
    fs.writeFileSync(path.join(dir, 'junk.zip'), 'not a zip')
    const r = run(['junk.zip', '-o', 'junk-out.zip', '-p', 'Geheim123', '--no-ard'])
    assert.equal(r.code, 1)
    assert.match(r.stderr, /^mupiverter: This file is neither a MuPiBox backup/m)
    assert.ok(!fs.existsSync(path.join(dir, 'junk-out.zip')))
  })
})
