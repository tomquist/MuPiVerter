import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import type { Database, SqlValue } from 'sql.js'
import { convert } from '../src/convert.ts'
import { audioDuration, flacDuration, mp3Duration, wavDuration } from '../src/duration.ts'
import { shortHash } from '../src/util.ts'
import { SQL, zip } from './env.ts'
import { makeClassicZip, mp3, RESUME_FOLDER, resumeList, resumeMedia } from './fixtures.ts'

const NOW = new Date('2026-12-13T10:00:00.123Z')
const PASSWORD = 'Geheim123'
type DbRow = Record<string, any>

async function database(blob: Blob | null): Promise<Database> {
  assert.ok(blob)
  const reader = new zip.ZipReader(new zip.BlobReader(blob))
  const entry = (await reader.getEntries()).find((e) => e.filename === 'database/mupibox.db')
  assert.ok(entry && !entry.directory)
  const db = new SQL.Database(await entry.getData(new zip.Uint8ArrayWriter()))
  await reader.close()
  return db
}

function rows(db: Database, sql: string, params: SqlValue[] = []): DbRow[] {
  const stmt = db.prepare(sql)
  stmt.bind(params)
  const out: DbRow[] = []
  while (stmt.step()) out.push(stmt.getAsObject())
  stmt.free()
  return out
}

const fresh = { language: 'de', adminPassword: PASSWORD, resumeCategory: true, resolveArd: false }

describe('audio durations', () => {
  it('reads MP3 at a constant bit rate, with and without an ID3 tag', () => {
    for (const file of [mp3(10), mp3(10, '3/12')]) {
      const seconds = mp3Duration(file, file.length)
      assert.ok(seconds && Math.abs(seconds - 10) < 0.05, `${seconds}`)
    }
  })

  it('reads the frame count of a Xing header', () => {
    const file = mp3(2)
    // a VBR file says how many frames it has: 1000 frames of 1152 samples at 44.1 kHz
    file.set([0x58, 0x69, 0x6e, 0x67, 0, 0, 0, 1, 0, 0, 0x03, 0xe8], 4 + 32)
    const seconds = mp3Duration(file, file.length)
    assert.ok(seconds && Math.abs(seconds - (1000 * 1152) / 44100) < 0.001, `${seconds}`)
  })

  it('reads FLAC and WAV headers', () => {
    const flac = new Uint8Array(64)
    flac.set([0x66, 0x4c, 0x61, 0x43, 0x80, 0, 0, 34])
    // STREAMINFO: 44100 Hz (20 bits), 2 channels, 16 bit, 441000 samples
    const s = 8
    flac[s + 10] = 44100 >> 12
    flac[s + 11] = (44100 >> 4) & 0xff
    flac[s + 12] = ((44100 & 0x0f) << 4) | (1 << 1)
    flac[s + 13] = 0xf0
    new DataView(flac.buffer).setUint32(s + 14, 441000)
    assert.equal(flacDuration(flac), 10)

    const wav = new Uint8Array(44)
    const v = new DataView(wav.buffer)
    wav.set(new TextEncoder().encode('RIFF'), 0)
    wav.set(new TextEncoder().encode('WAVEfmt '), 8)
    v.setUint32(16, 16, true)
    v.setUint32(28, 176400, true) // byte rate
    wav.set(new TextEncoder().encode('data'), 36)
    v.setUint32(40, 176400 * 3, true)
    assert.equal(wavDuration(wav, 44 + 176400 * 3), 3)
  })

  it('gives up on what it does not understand', () => {
    assert.equal(audioDuration('a.mp3', { head: new Uint8Array(4096).fill(7), tail: null, size: 4096 }), null)
    assert.equal(audioDuration('a.wma', { head: mp3(1), tail: null, size: 1000 }), null)
  })
})

describe('play positions of the resume list', () => {
  it('takes over where local folders stopped, by Classic track number and percent', async () => {
    const classic = await makeClassicZip({ resume: resumeList, extraMedia: resumeMedia() })
    const out = await convert({ SQL, classicFile: classic, options: fresh, now: NOW })
    const db = await database(out.result)
    const progress = rows(db, 'SELECT * FROM playback_progress ORDER BY updated_at DESC')
    assert.equal(progress.length, 2)
    const [weihnachten, buch] = progress as [DbRow, DbRow]

    // Classic plays the folder's files sorted with numbers in order: 01, 02, 10 - track 2 is 02.mp3, half way through
    assert.equal(buch.provider, 'local')
    assert.equal(buch.account_id, '')
    assert.equal(buch.media_id, await shortHash(`${RESUME_FOLDER}/02.mp3`))
    assert.equal(buch.context_id, await shortHash(RESUME_FOLDER))
    assert.equal(buch.item_index, 1)
    assert.ok(Math.abs(buch.duration_ms - 10000) < 50, `${buch.duration_ms}`)
    assert.ok(Math.abs(buch.position_ms - buch.duration_ms / 2) < 2, `${buch.position_ms}`)
    assert.equal(buch.completed, 0)
    assert.equal(buch.updated_at, '2026-12-01T18:00:00.000Z')
    assert.equal(buch.title, '02')
    assert.equal(buch.subtitle, 'Buch')
    assert.equal(buch.context_title, 'Buch')

    // track 0 at 0 %: the start of the first track (NG lists a position past 0 only)
    assert.equal(weihnachten.media_id, await shortHash('music/Rolf Zuckowski/Weihnachten/01.mp3'))
    assert.equal(weihnachten.position_ms, 1)
    assert.equal(weihnachten.item_index, 0)

    assert.equal(out.stats.playPositions, 2)
    const texts = out.report.map((n) => `${n.level}: ${n.text}`)
    assert.ok(texts.some((t) => /^info: 2 play position\(s\) of local folders were taken over .* from the row "Fortsetzen"/.test(t)), texts.join('\n'))
    assert.ok(texts.some((t) => /^skipped: 2 Spotify play position\(s\)/.test(t)), 'the Spotify entries of resume.json and data.json')
    assert.ok(texts.some((t) => /^skipped: 1 podcast play position/.test(t)))
    assert.ok(texts.some((t) => /^skipped: Play position of "Fehlt" .*no audio files/.test(t)))
  })

  it('keeps positions where NG 1.1.1 goes on in a folder: at least 5 s into a later track, over 3 s before its end', async () => {
    const at = Date.parse('2026-12-01T18:00:00Z')
    const entry = (track: number, percent: number, title: string, minutes: number) => ({
      type: 'library', category: 'audiobook', artist: 'Hörbuch', title, resumelocalcurrentTracknr: track, resumelocalprogressTime: percent, isResume: true, lastPlayedAt: at + minutes * 60000,
    })
    const copy = (folder: string) => resumeMedia().map(([name, data]): [string, Uint8Array] => [name.replace('/Buch/', `/${folder}/`), data])
    const media = [...resumeMedia(), ...copy('Zwei'), ...copy('Drei')]
    // Classic order 01 (6 s), 02 (10 s), 10 (4 s)
    const list = [entry(2, 1, 'Buch', 3), entry(2, 95, 'Zwei', 2), entry(3, 0, 'Drei', 1)]
    const out = await convert({ SQL, classicFile: await makeClassicZip({ resume: list, extraMedia: media }), options: fresh, now: NOW })
    const progress = rows(await database(out.result), 'SELECT subtitle, title, position_ms, duration_ms FROM playback_progress ORDER BY updated_at DESC')
    const [buch, zwei, drei] = progress as [DbRow, DbRow, DbRow]
    assert.deepEqual([buch.subtitle, buch.title, buch.position_ms], ['Buch', '02', 5000], '1 % of 10 s is raised to 5 s')
    assert.equal(zwei.title, '02')
    assert.equal(zwei.position_ms, Number(zwei.duration_ms) - 3001, '95 % stays over 3 s before the end')
    // 0 % of a later track: its length is not read, NG goes on 5 s into it
    assert.deepEqual([drei.title, drei.position_ms, drei.duration_ms], ['10', 5000, 0])
  })

  it('reads resume.json from the folder of the user in place, or given apart', async () => {
    const users = JSON.stringify({ version: 1, current: 'main', users: [{ id: 'main' }, { id: 'anna' }] })
    const fromUser = await makeClassicZip({ resume: resumeList.slice(0, 1), resumeEntry: 'home/dietpi/.mupibox/data/users/main/library/resume.json', extraMedia: resumeMedia(), users })
    let out = await convert({ SQL, classicFile: fromUser, options: fresh, now: NOW })
    assert.equal(rows(await database(out.result), 'SELECT * FROM playback_progress').length, 1)
    assert.ok(out.report.some((n) => n.text.includes('1 further Classic user profile(s)')), 'the user in place is not counted as a further one')

    const without = await makeClassicZip({ extraMedia: resumeMedia() })
    out = await convert({ SQL, classicFile: without, options: fresh, now: NOW })
    assert.equal(rows(await database(out.result), 'SELECT * FROM playback_progress').length, 0)
    assert.ok(out.report.some((n) => n.level === 'info' && n.text.includes('holds no resume list (resume.json)')))
    assert.ok(out.report.some((n) => /1 Spotify play position/.test(n.text)), 'data.json still has a Spotify resume entry')

    const resumeFile = new Blob([JSON.stringify(resumeList.slice(0, 3))])
    out = await convert({ SQL, classicFile: without, resumeFile, options: fresh, now: NOW })
    assert.equal(rows(await database(out.result), 'SELECT * FROM playback_progress').length, 2)

    out = await convert({ SQL, classicFile: without, resumeFile, options: { ...fresh, playPositions: false }, now: NOW })
    assert.equal(rows(await database(out.result), 'SELECT * FROM playback_progress').length, 0)

    await assert.rejects(convert({ SQL, classicFile: without, resumeFile: new Blob(['{"a":1}']), options: fresh, now: NOW }), /resume list does not hold a list/)
  })

  it('needs the media files to find the tracks', async () => {
    const classic = await makeClassicZip({ resume: resumeList, media: false })
    const out = await convert({ SQL, classicFile: classic, options: fresh, now: NOW })
    assert.equal(rows(await database(out.result), 'SELECT * FROM playback_progress').length, 0)
    assert.ok(out.report.some((n) => n.level === 'skipped' && /3 play position\(s\) of local folders: the backup holds no media files/.test(n.text)))
  })

  it('finds the tracks when the media files are left out of the NG backup (copied over by hand)', async () => {
    const classic = await makeClassicZip({ resume: resumeList, extraMedia: resumeMedia() })
    const out = await convert({ SQL, classicFile: classic, options: { ...fresh, includeMedia: false }, now: NOW })
    assert.equal(rows(await database(out.result), 'SELECT * FROM playback_progress').length, 2)
  })

  it('keeps the positions of the NG backup in a merge', async () => {
    const classic = await makeClassicZip({ resume: resumeList, extraMedia: resumeMedia() })
    const first = await convert({ SQL, classicFile: classic, options: fresh, now: NOW })
    // the NG box went on listening: its position of 02.mp3 is newer
    const db = await database(first.result)
    db.run('UPDATE playback_progress SET position_ms=7777 WHERE title=?', ['02'])
    const reader = new zip.ZipReader(new zip.BlobReader(first.result!))
    const writer = new zip.ZipWriter(new zip.BlobWriter('application/zip'))
    for (const e of await reader.getEntries()) {
      if (e.directory) continue
      const data = e.filename === 'database/mupibox.db' ? db.export() : await e.getData(new zip.Uint8ArrayWriter())
      await writer.add(e.filename, new zip.Uint8ArrayReader(data))
    }
    const base = await writer.close()
    const out = await convert({ SQL, classicFile: classic, baseFile: base, options: { resolveArd: false }, now: NOW })
    const progress = rows(await database(out.result), 'SELECT title, position_ms FROM playback_progress ORDER BY title')
    assert.deepEqual(progress.map((r) => [r.title, r.position_ms]), [['01', 1], ['02', 7777]])
    assert.ok(out.report.some((n) => /2 play position\(s\) of Classic were left out: the NG backup has its own/.test(n.text)))
  })
})
