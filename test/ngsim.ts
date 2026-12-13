// Runs tools/ngsim (NG's restore, replayed with Go's archive/zip and mattn/go-sqlite3) on a backup file.
import { execFileSync, spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)))
let built: { bin: string; schema: string; dir: string } | null = null

export function ngsimAvailable() {
  if (process.env.MUPIVERTER_SKIP_NGSIM) return false
  const go = spawnSync('go', ['version'], { encoding: 'utf8' })
  return go.status === 0
}

function build() {
  if (built) return built
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ngsim-'))
  const bin = path.join(dir, 'ngsim')
  execFileSync('go', ['build', '-o', bin, '.'], { cwd: path.join(root, 'tools/ngsim'), stdio: 'pipe', env: { ...process.env, GOTOOLCHAIN: 'local' } })
  const schema = path.join(dir, 'schema.json')
  fs.writeFileSync(schema, execFileSync(process.execPath, [path.join(root, 'tools/dump-schema.ts')]))
  built = { bin, schema, dir }
  return built
}

/** Restores `blob` the way NG does; `ok` is false when NG would refuse it. */
export async function ngsim(blob: Blob | null, { contentsOnly = false } = {}): Promise<{ ok: boolean; output: string }> {
  if (!blob) throw new Error('no backup to restore')
  const { bin, schema, dir } = build()
  const file = path.join(dir, `backup-${Date.now()}-${Math.random().toString(16).slice(2)}.zip`)
  fs.writeFileSync(file, Buffer.from(await blob.arrayBuffer()))
  const args = ['-schema', schema]
  if (contentsOnly) args.push('-contents-only')
  args.push(file)
  const run = spawnSync(bin, args, { encoding: 'utf8' })
  fs.rmSync(file, { force: true })
  return { ok: run.status === 0, output: `${run.stdout}${run.stderr}` }
}
