// Turns the real-NG test results into a drift report and keeps one GitHub issue per NG version up to date.
// Node built-ins only, run from .github/workflows/ci.yml:
//
//   node tools/ng-drift.ts report <dir>        (after test/ng-real.test.ts; env CHANNEL, OUTCOME)
//       reads <dir>/drift.json and <dir>/junit.xml, writes <dir>/result.json and the job summary
//   node tools/ng-drift.ts issues <dir>...     (env NG_DRIFT_TOKEN, GITHUB_REPOSITORY, RUN_URL)
//       reads every <dir>/result.json, checks NG's stable channel, opens, updates or closes the issues.
//       Without NG_DRIFT_TOKEN (CI passes the workflow's GITHUB_TOKEN) it only prints what it would do.
import fs from 'node:fs'
import path from 'node:path'

const LABEL = 'ng-drift'
const STABLE_CHANNEL = 'https://releases.mupibox.de/channels/stable.json'
const PINNED = JSON.parse(fs.readFileSync(new URL('../test/ng-release.json', import.meta.url), 'utf8')) as { version: string }

/** What test/ng-real.test.ts writes to drift.json. */
interface Drift {
  version: string
  /** the NG release the converter's settings template and schema are from (may be a test release) */
  basis: string
  schema: number
  converterSchema: number
  settings: string[]
}

/** The outcome of one channel's real-NG job. */
interface Result {
  channel: string
  outcome: string
  version: string
  drift: Drift | null
  failed: string[]
}

interface Issue {
  number: number
  title: string
  body: string | null
}

// ---- report -------------------------------------------------------------------------------------------------------

const XML_ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" }
const unxml = (text: string) => text.replace(/&(amp|lt|gt|quot|apos);/g, (_, name: string) => XML_ENTITIES[name] ?? '')

/** Names of the failed tests in a junit report of node --test. */
export function failedTests(junit: string): string[] {
  const failed: string[] = []
  for (const m of junit.matchAll(/<testcase\b([^>]*?)(?:\/>|>([\s\S]*?)<\/testcase>)/g)) {
    const name = m[1]?.match(/\bname="([^"]*)"/)?.[1]
    if (name && m[2]?.includes('<failure')) failed.push(unxml(name))
  }
  return failed
}

function readJson<T>(file: string): T | null {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8')) as T
  } catch {
    return null
  }
}

function report(dir: string) {
  const drift = readJson<Drift>(path.join(dir, 'drift.json'))
  let junit = ''
  try {
    junit = fs.readFileSync(path.join(dir, 'junit.xml'), 'utf8')
  } catch {
    // the tests did not run
  }
  const result: Result = {
    channel: process.env.CHANNEL ?? '',
    outcome: process.env.OUTCOME ?? '',
    version: drift?.version ?? process.env.NG_VERSION ?? '',
    drift,
    failed: failedTests(junit),
  }
  fs.mkdirSync(dir, { recursive: true })
  fs.writeFileSync(path.join(dir, 'result.json'), JSON.stringify(result, null, 2))
  const text = `## MuPiBox NG ${result.version} (${result.channel})\n\n${findingsOf(result).join('\n\n') || 'No drift: the converter matches this NG release.'}\n`
  if (process.env.GITHUB_STEP_SUMMARY) fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, text)
  console.log(text)
}

// ---- findings -----------------------------------------------------------------------------------------------------

/** Whether NG release a is older than b ("1.1.1" < "1.1.2-test.8" < "1.1.2-test.10" < "1.1.2"). */
export function olderThan(a: string, b: string): boolean {
  const parse = (v: string) => {
    const [main = '', test] = v.split('-test.')
    return [...main.split('.').map(Number), test === undefined ? Infinity : Number(test)]
  }
  const [x, y] = [parse(a), parse(b)]
  const i = x.findIndex((n, k) => n !== y[k])
  return i >= 0 && x[i]! < (y[i] ?? 0)
}

/** Markdown sections, one per kind of drift, for one channel's result (none: nothing to do). */
export function findingsOf(r: Result): string[] {
  const out: string[] = []
  if (r.outcome && r.outcome !== 'success') {
    const list = r.failed.length ? r.failed.map((name) => `- ${name}`).join('\n') : '- (the test run stopped before reporting tests; see the job log)'
    out.push(`### Real-NG tests fail (${r.channel} channel)\n\n${list}\n\nThe converted backups do not restore or play as expected in this NG release. The job log and the \`ng-real-${r.channel}\` artifact (NG's answers and logs) show why.`)
  }
  const d = r.drift
  if (!d) {
    if (!out.length) out.push(`### No drift report (${r.channel} channel)\n\nThe tests wrote no drift.json; see the job log.`)
    return out
  }
  // older than what the converter follows: another schema and other default settings are expected, only failures count
  if (olderThan(d.version, d.basis)) return out
  if (d.schema !== d.converterSchema) {
    out.push(
      `### Database schema ${d.schema} (converter: ${d.converterSchema})\n\n` +
        'A fresh NG creates another schema version than the converter writes. NG upgrades converted backups when it ' +
        'restores them, but the converter does not fill what the new migrations add. Regenerate `src/ng-schema-data.ts` ' +
        "from NG's source: `node tools/ng-schema.ts <mupibox-ng checkout> <version>`.",
    )
  }
  if (d.settings.length) {
    out.push(
      `### Default box settings differ (${d.settings.length})\n\n` +
        `Template (\`src/ng-default-settings.ts\`, from NG ${d.basis}) → this NG:\n\n` +
        d.settings.map((line) => `- \`${line}\``).join('\n') +
        `\n\nFresh conversions store the template as their box settings, and NG checks them as stored when it restores ` +
        'them. Regenerate the template from a fresh backup of this release: `node tools/ng-default-settings.ts ' +
        '<backup.zip>` (`ng-own-backup.zip` in the job\'s artifact). Older NG ignores settings it does not know; the ' +
        'tests with the stable and the previous release show whether they still accept the result.',
    )
  }
  return out
}

// ---- issues -------------------------------------------------------------------------------------------------------

const marker = (version: string) => `<!-- ${LABEL}:${version} -->`
const versionOf = (issue: Issue) => issue.body?.match(new RegExp(`<!-- ${LABEL}:(\\S+) -->`))?.[1] ?? null
// the footer names the run and changes every time: bodies are compared without it
const withoutFooter = (body: string | null) => (body ?? '').replace(/\n---\n[\s\S]*$/, '').trim()

async function github(method: string, url: string, body?: unknown): Promise<any> {
  const r = await fetch(`https://api.github.com/repos/${process.env.GITHUB_REPOSITORY}${url}`, {
    method,
    headers: {
      Authorization: `Bearer ${process.env.NG_DRIFT_TOKEN}`,
      Accept: 'application/vnd.github+json',
      'X-GitHub-Api-Version': '2022-11-28',
      ...(body ? { 'Content-Type': 'application/json' } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
  })
  if (!r.ok && !(method === 'POST' && url === '/labels' && r.status === 422)) {
    throw new Error(`${method} ${url}: HTTP ${r.status} ${await r.text()}`)
  }
  return r.status === 204 ? null : r.json()
}

async function issues(dirs: string[]) {
  const results = dirs.map((dir) => readJson<Result>(path.join(dir, 'result.json'))).filter((r): r is Result => !!r && !!r.version)
  // NG version → sections; a version that two channels share (a test build released as stable) gets one issue
  const found = new Map<string, { channels: Set<string>; sections: string[] }>()
  const entry = (version: string) => found.get(version) ?? found.set(version, { channels: new Set(), sections: [] }).get(version)!
  const checked = new Set<string>()
  // NG version → whether its real-NG tests passed in every channel that ran it
  const passed = new Map<string, boolean>()
  for (const r of results) {
    checked.add(r.version)
    passed.set(r.version, (passed.get(r.version) ?? true) && r.outcome === 'success')
    const sections = findingsOf(r)
    if (sections.length) {
      const e = entry(r.version)
      e.channels.add(r.channel)
      e.sections.push(...sections)
    }
  }
  let stable = ''
  try {
    const channels = (await (await fetch(STABLE_CHANNEL)).json()) as { channels: { stable: { version: string } } }
    stable = channels.channels.stable.version
  } catch (error) {
    console.log(`NG's stable channel could not be read: ${error}`)
  }
  if (stable && stable !== PINNED.version) {
    checked.add(stable)
    const e = entry(stable)
    e.channels.add('stable')
    e.sections.unshift(
      `### New stable release\n\nNG's stable channel is at ${stable}; the converter is verified against ${PINNED.version}. ` +
        'Put the new version and its checksum into `test/ng-release.json` (the old pin becomes `previous`), then fix ' +
        'what the tests and the sections below report (default settings, schema).',
    )
  }

  const run = process.env.RUN_URL ? `[this CI run](${process.env.RUN_URL})` : 'CI'
  const today = new Date().toISOString().slice(0, 10)
  const bodyOf = (version: string, e: { channels: Set<string>; sections: string[] }) =>
    `${marker(version)}\nThe daily check of MuPiVerter against MuPiBox NG found differences in NG **${version}** ` +
    `(${[...e.channels].join(', ')} channel). The converter is verified against NG ${PINNED.version}.\n\n` +
    (passed.get(version)
      ? '**The real-NG tests pass with this release:** converted backups restore, play and their RFID cards work. ' +
        'Nothing is broken for users; the sections below are what the converter does not follow yet.\n\n'
      : '') +
    `${e.sections.join('\n\n')}\n\n---\n_Last checked by ${run} on ${today}. This issue is kept up to date and closed ` +
    'when the drift is gone._'

  const dry = !process.env.NG_DRIFT_TOKEN
  const open: Issue[] = dry ? [] : await github('GET', `/issues?labels=${LABEL}&state=open&per_page=100`)
  if (!dry && found.size) await github('POST', '/labels', { name: LABEL, color: 'd93f0b', description: 'MuPiBox NG differs from what the converter is verified against' })

  const numbers = new Map<string, number>()
  for (const [version, e] of found) {
    const body = bodyOf(version, e)
    const title = `MuPiBox NG ${version}: the converter needs a look`
    const existing = open.find((issue) => versionOf(issue) === version)
    if (dry) console.log(`would ${existing ? 'update' : 'open'} "${title}":\n${body}\n`)
    else if (!existing) {
      const created = await github('POST', '/issues', { title, body, labels: [LABEL] })
      console.log(`opened #${created.number} ${title}`)
      numbers.set(version, created.number)
    } else {
      numbers.set(version, existing.number)
      if (withoutFooter(existing.body) !== withoutFooter(body)) {
        await github('PATCH', `/issues/${existing.number}`, { title, body })
        console.log(`updated #${existing.number} ${title}`)
      } else console.log(`#${existing.number} unchanged`)
    }
  }

  // close what is fixed, and issues of versions no channel offers any more (only when every channel reported)
  const complete = ['stable', 'previous', 'test'].every((channel) => results.some((r) => r.channel === channel))
  for (const issue of open) {
    const version = versionOf(issue)
    if (!version || found.has(version)) continue
    let reason = ''
    if (checked.has(version)) reason = `No drift any more: NG ${version} passed ${run}.`
    else if (complete) {
      const newer = [...found.keys()].map((v) => `NG ${v} (#${numbers.get(v)})`).join(', ')
      reason = `NG ${version} is no longer offered by a channel${newer ? `; see ${newer}` : ''}. Closed by ${run}.`
    }
    if (!reason) continue
    await github('POST', `/issues/${issue.number}/comments`, { body: reason })
    await github('PATCH', `/issues/${issue.number}`, { state: 'closed', state_reason: 'completed' })
    console.log(`closed #${issue.number}: ${reason}`)
  }
  if (dry && !found.size) console.log('no drift: nothing to open')
}

// ---- main ---------------------------------------------------------------------------------------------------------

const [command, ...args] = process.argv.slice(2)
if (command === 'report' && args[0]) report(args[0])
else if (command === 'issues' && args.length) await issues(args)
else if (process.argv[1] && import.meta.url.endsWith(path.basename(process.argv[1]))) {
  console.error('usage: node tools/ng-drift.ts report <dir> | issues <dir>...')
  process.exit(2)
}
