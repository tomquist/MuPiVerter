// Command line version of the converter (same code as the web page):
//   node tools/cli.ts <classic-backup.zip|data.json> <output.zip> [--password <pw>] [--language de]
//        [--base <ng-backup.zip>] [--replace] [--no-media] [--no-resume] [--no-ard]
import fs from 'node:fs'
import { Writable } from 'node:stream'
import { openAsBlob } from 'node:fs'
import initSqlJs from 'sql.js'
import { convert } from '../src/convert.ts'
import { errorMessage } from '../src/util.ts'

const SQL = await initSqlJs()

const args = process.argv.slice(2)
const flag = (name: string): string | undefined => {
  const i = args.indexOf(name)
  if (i < 0) return undefined
  const v = args[i + 1]
  args.splice(i, 2)
  return v
}
const has = (name: string): boolean => {
  const i = args.indexOf(name)
  if (i >= 0) args.splice(i, 1)
  return i >= 0
}
const password = flag('--password') ?? process.env.MUPIVERTER_PASSWORD ?? ''
const language = flag('--language') ?? 'de'
const basePath = flag('--base')
const replace = has('--replace')
const noMedia = has('--no-media')
const noResume = has('--no-resume')
const noArd = has('--no-ard')
if (args.length !== 2) {
  console.error('usage: npm run convert -- <classic-backup.zip|data.json> <output.zip> [--password <pw>] [--language de] [--base <ng-backup.zip>] [--replace] [--no-media] [--no-resume] [--no-ard]')
  process.exit(2)
}
const [input = '', outputPath = ''] = args
const classicFile = await openAsBlob(input)
const baseFile = basePath ? await openAsBlob(basePath) : null
const target = Writable.toWeb(fs.createWriteStream(outputPath)) as WritableStream<Uint8Array>
let last = ''
try {
  const out = await convert({
    SQL,
    classicFile,
    baseFile,
    target,
    options: { language, adminPassword: password, includeMedia: !noMedia, resumeCategory: !noResume, resolveArd: !noArd, mode: replace ? 'replace' : 'append' },
    onProgress: (p) => {
      if (p.phase !== last) {
        last = p.phase
        process.stderr.write(`${p.phase} …\n`)
      }
    },
  })
  for (const r of out.report) console.log(`[${r.level}] ${r.text}`)
  console.log(JSON.stringify(out.stats))
  console.log(`written: ${outputPath}`)
} catch (error) {
  fs.rmSync(outputPath, { force: true })
  console.error(`error: ${errorMessage(error)}`)
  process.exit(1)
}
