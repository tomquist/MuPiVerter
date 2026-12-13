// mupiverter: the command line version of the converter (the same code as the web page).
// Installed as the `mupiverter` command (package.json "bin", built by `npm run build:cli`); during development
// `npm run convert -- …` runs it from the sources. `mupiverter --help` lists the options.
import fs, { openAsBlob } from 'node:fs'
import path from 'node:path'
import readline from 'node:readline'
import { Writable } from 'node:stream'
import { parseArgs } from 'node:util'
import initSqlJs from 'sql.js'

import { convert, LANGUAGES, outputFileName, type Progress } from '../src/convert.ts'
import type { Note } from '../src/types.ts'
import { errorMessage } from '../src/util.ts'

declare const __MUPIVERTER_VERSION__: string | undefined
const VERSION = typeof __MUPIVERTER_VERSION__ === 'string' ? __MUPIVERTER_VERSION__ : 'dev'

const HELP = `mupiverter ${VERSION}: converts a MuPiBox Classic backup into a MuPiBox NG backup.

Usage:
  mupiverter <classic-backup.zip|data.json> [options]

Output:
  -o, --output <file>      the NG backup to write (default: mupibox-ng-backup-from-classic-<date>.zip)
  -f, --force              overwrite the output file if it exists

New NG backup (default):
  -p, --password <pw>      admin password of the NG box (or env MUPIVERTER_PASSWORD; asked for when omitted)
  -l, --language <lang>    box language: ${LANGUAGES.join(', ')} (default: de)

Merge into a backup of an NG box:
  -b, --base <ng-backup>   NG backup to add the Classic content to; its settings, password and logins are kept
      --replace            replace NG's categories and media instead of adding to them

Content:
  -r, --resume-list <resume.json>
                           Classic's resume list, for where local albums stopped (a backup that holds it needs none)
      --no-media           leave out the audio files of a full Classic backup
      --no-resume          no "Continue listening" category
      --no-positions       do not take over where local albums stopped
      --no-ard             do not look up ARD Sounds shows at ARD Audiothek (no network access)

Other:
      --json               print the report and statistics as JSON
  -q, --quiet              print warnings and errors only
  -h, --help               this help
  -v, --version            the version

Restore the result in NG under Backup and restore. Without --base, restore it fully (not "contents only"),
so that the RFID cards are taken over. https://github.com/tomquist/MuPiVerter
`

class UsageError extends Error {}

function parse(argv: string[]) {
  const { values, positionals } = parseArgs({
    args: argv,
    allowPositionals: true,
    options: {
      output: { type: 'string', short: 'o' },
      force: { type: 'boolean', short: 'f' },
      password: { type: 'string', short: 'p' },
      language: { type: 'string', short: 'l' },
      base: { type: 'string', short: 'b' },
      replace: { type: 'boolean' },
      'resume-list': { type: 'string', short: 'r' },
      'no-positions': { type: 'boolean' },
      'no-media': { type: 'boolean' },
      'no-resume': { type: 'boolean' },
      'no-ard': { type: 'boolean' },
      json: { type: 'boolean' },
      quiet: { type: 'boolean', short: 'q' },
      help: { type: 'boolean', short: 'h' },
      version: { type: 'boolean', short: 'v' },
    },
  })
  return { values, positionals }
}

/** Reads a line from the terminal without echoing it. */
function askHidden(question: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const rl = readline.createInterface({ input: process.stdin, output: process.stderr, terminal: true })
    const output = rl as unknown as { _writeToOutput: (s: string) => void; output: NodeJS.WriteStream }
    let muted = false
    output._writeToOutput = (s: string) => {
      if (!muted) output.output.write(s)
    }
    rl.question(question, (answer) => {
      rl.close()
      process.stderr.write('\n')
      resolve(answer)
    })
    rl.on('SIGINT', () => {
      rl.close()
      reject(new UsageError('cancelled'))
    })
    muted = true
  })
}

async function askPassword(): Promise<string> {
  if (!process.stdin.isTTY) {
    throw new UsageError('a new NG backup needs an admin password: pass --password or set MUPIVERTER_PASSWORD (or use --base)')
  }
  const first = await askHidden('Admin password for the NG box: ')
  const second = await askHidden('Repeat the password: ')
  if (first !== second) throw new UsageError('the two passwords differ')
  return first
}

const PHASES: Record<string, string> = {
  'read-classic': 'Reading the Classic backup',
  'read-ng': 'Reading the NG backup',
  'hash-password': 'Hashing the admin password',
  ard: 'Looking up ARD Sounds shows',
  plan: 'Mapping the library',
  database: 'Writing the NG database',
  archive: 'Writing the backup',
}

function progressPrinter(enabled: boolean) {
  let phase = ''
  let lastPercent = -1
  const tty = process.stderr.isTTY
  return {
    update(p: Progress) {
      if (!enabled) return
      if (p.phase !== phase) {
        if (tty && phase === 'archive') process.stderr.write('\n')
        phase = p.phase
        lastPercent = -1
        if (p.phase !== 'archive' || !tty) process.stderr.write(`${PHASES[p.phase] ?? p.phase} …\n`)
      }
      if (p.phase === 'archive' && tty && p.total) {
        const percent = Math.floor(((p.done ?? 0) / p.total) * 100)
        if (percent !== lastPercent) {
          lastPercent = percent
          process.stderr.write(`\r${PHASES.archive} … ${percent} %`)
        }
      }
    },
    end() {
      if (enabled && tty && phase === 'archive') process.stderr.write('\n')
    },
  }
}

const SUMMARY: [string, string][] = [
  ['categories', 'categories'],
  ['rows', 'entries'],
  ['spotifyItems', 'Spotify items'],
  ['radioStations', 'radio stations'],
  ['podcasts', 'podcasts'],
  ['ardShows', 'ARD shows'],
  ['audibleBooks', 'Audible books'],
  ['rfidCards', 'RFID cards'],
  ['mediaFiles', 'media files'],
  ['playPositions', 'play positions'],
]

function printReport(report: Note[], stats: Record<string, number>, quiet: boolean) {
  const marks: Record<string, string> = { info: '-', warning: '!', skipped: 'x' }
  const shown = quiet ? report.filter((r) => r.level !== 'info') : report
  if (shown.length) {
    console.log(quiet ? 'Warnings:' : 'Report:')
    for (const r of shown) console.log(`  ${marks[r.level] ?? '-'} ${r.text}`)
  }
  if (!quiet) {
    const parts = SUMMARY.filter(([key]) => stats[key]).map(([key, label]) => `${stats[key]} ${label}`)
    if (parts.length) console.log(`Converted: ${parts.join(', ')}`)
  }
}

export async function main(argv: string[]): Promise<number> {
  let values: ReturnType<typeof parse>['values']
  let positionals: string[]
  try {
    ;({ values, positionals } = parse(argv))
  } catch (error) {
    console.error(`mupiverter: ${errorMessage(error)}\nTry mupiverter --help.`)
    return 2
  }
  if (values.help) {
    process.stdout.write(HELP)
    return 0
  }
  if (values.version) {
    console.log(VERSION)
    return 0
  }
  let outputPath = ''
  let wrote = false
  try {
    if (positionals.length !== 1) throw new UsageError(positionals.length ? 'give exactly one Classic backup' : 'give the Classic backup to convert')
    const [input = ''] = positionals
    if (!fs.existsSync(input)) throw new UsageError(`${input}: no such file`)
    const language = values.language ?? 'de'
    if (!(LANGUAGES as readonly string[]).includes(language)) throw new UsageError(`unknown language ${language} (${LANGUAGES.join(', ')})`)
    if (values.replace && !values.base) throw new UsageError('--replace needs --base')
    if (values.base && !fs.existsSync(values.base)) throw new UsageError(`${values.base}: no such file`)
    const resumeList = values['resume-list']
    if (resumeList && !fs.existsSync(resumeList)) throw new UsageError(`${resumeList}: no such file`)
    if (resumeList && values['no-positions']) throw new UsageError('--resume-list and --no-positions exclude each other')
    let password = values.password ?? process.env.MUPIVERTER_PASSWORD ?? ''
    if (!password && !values.base) password = await askPassword()

    const SQL = await initSqlJs()
    const classicFile = await openAsBlob(input)
    const baseFile = values.base ? await openAsBlob(values.base) : null
    const resumeFile = resumeList ? await openAsBlob(resumeList) : null
    const now = new Date()
    outputPath = values.output ?? outputFileName(now)
    if (path.resolve(outputPath) === path.resolve(input) || (values.base && path.resolve(outputPath) === path.resolve(values.base)) || (resumeList && path.resolve(outputPath) === path.resolve(resumeList))) {
      throw new UsageError('the output file must not be one of the inputs')
    }
    if (fs.existsSync(outputPath) && !values.force) throw new UsageError(`${outputPath} exists (use --force to overwrite it)`)

    const progress = progressPrinter(!values.json && !values.quiet)
    const target = Writable.toWeb(fs.createWriteStream(outputPath)) as WritableStream<Uint8Array>
    wrote = true
    const out = await convert({
      SQL,
      classicFile,
      baseFile,
      resumeFile,
      target,
      now,
      options: {
        language,
        adminPassword: password,
        includeMedia: !values['no-media'],
        resumeCategory: !values['no-resume'],
        resolveArd: !values['no-ard'],
        playPositions: !values['no-positions'],
        mode: values.replace ? 'replace' : 'append',
      },
      onProgress: (p) => progress.update(p),
    })
    progress.end()
    if (values.json) console.log(JSON.stringify({ output: outputPath, stats: out.stats, report: out.report }, null, 2))
    else {
      printReport(out.report, out.stats, !!values.quiet)
      console.log(`Written: ${outputPath}`)
    }
    return 0
  } catch (error) {
    if (wrote) fs.rmSync(outputPath, { force: true })
    console.error(`mupiverter: ${errorMessage(error)}`)
    return error instanceof UsageError ? 2 : 1
  }
}

process.exitCode = await main(process.argv.slice(2))
