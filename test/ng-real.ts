// Drives a real MuPiBox NG server (the official release binary) for the end-to-end restore tests.
// The tests set NG_DIR to an unpacked release (the folder holding bin/mupibox); see .github/workflows/ci.yml.
import { spawn, type ChildProcess } from 'node:child_process'
import fs from 'node:fs'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'

export const NG_DIR = process.env.NG_DIR ?? ''
// Optional wrapper for the binary, e.g. "qemu-aarch64-static -L /usr/aarch64-linux-gnu" on an x64 machine
const NG_RUNNER = (process.env.NG_RUNNER ?? '').split(' ').filter(Boolean)

async function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = net.createServer()
    server.on('error', reject)
    server.listen(0, '127.0.0.1', () => {
      const address = server.address()
      server.close(() => resolve(typeof address === 'object' && address ? address.port : 0))
    })
  })
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

export interface ApiResponse {
  status: number
  body: any
  text: string
}

/** One NG server with its own database and folders, started from the release binary. */
export class NgServer {
  readonly dir: string
  readonly logFile: string
  private process: ChildProcess | null = null
  private port = 0
  private cookie = ''

  private constructor(dir: string) {
    this.dir = dir
    this.logFile = path.join(dir, 'mupibox.log')
  }

  static async start(name: string): Promise<NgServer> {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), `ng-${name}-`))
    const ng = new NgServer(dir)
    for (const sub of ['data', 'music', 'run']) fs.mkdirSync(path.join(dir, sub), { recursive: true, mode: 0o700 })
    await ng.launch()
    return ng
  }

  get base(): string {
    return `http://127.0.0.1:${this.port}`
  }

  /** (Re)starts the server on the same database and folders. */
  async launch(): Promise<void> {
    this.port = await freePort()
    const config = {
      listen: `127.0.0.1:${this.port}`,
      database_path: path.join(this.dir, 'data', 'mupibox.db'),
      music_dir: path.join(this.dir, 'music'),
      // NG's own stand-in for the audio player: no sound card, mpv or PipeWire needed
      backend: 'simulated',
    }
    const configFile = path.join(this.dir, 'config.json')
    fs.writeFileSync(configFile, JSON.stringify(config, null, 2))
    const log = fs.openSync(this.logFile, 'a')
    const [command, ...args] = [...NG_RUNNER, path.join(NG_DIR, 'bin', 'mupibox'), '-config', configFile]
    this.process = spawn(command!, args, {
      cwd: path.join(this.dir, 'data'),
      env: { ...process.env, XDG_RUNTIME_DIR: path.join(this.dir, 'run'), PIPEWIRE_RUNTIME_DIR: path.join(this.dir, 'run') },
      stdio: ['ignore', log, log],
    })
    fs.closeSync(log)
    let exited: string | null = null
    this.process.on('exit', (code, signal) => (exited = `exit code ${code} signal ${signal}`))
    const deadline = Date.now() + 90_000
    while (Date.now() < deadline) {
      if (exited) throw new Error(`NG stopped during start (${exited}):\n${this.log()}`)
      try {
        const r = await fetch(`${this.base}/api/health`)
        if (r.ok) return
      } catch {
        // not listening yet
      }
      await sleep(250)
    }
    throw new Error(`NG did not answer /api/health within 90 s:\n${this.log()}`)
  }

  /** Everything NG logged since the given position of its log (see logSize). */
  logSince(offset: number): string {
    try {
      return fs.readFileSync(this.logFile).subarray(offset).toString('utf8')
    } catch {
      return ''
    }
  }

  logSize(): number {
    try {
      return fs.statSync(this.logFile).size
    } catch {
      return 0
    }
  }

  log(): string {
    try {
      return fs.readFileSync(this.logFile, 'utf8').split('\n').slice(-80).join('\n')
    } catch {
      return '(no log)'
    }
  }

  async request(method: string, url: string, body?: unknown): Promise<ApiResponse> {
    const headers: Record<string, string> = { Accept: 'application/json' }
    if (this.cookie) headers.Cookie = this.cookie
    let payload: BodyInit | undefined
    if (body instanceof FormData) payload = body
    else if (body !== undefined) {
      headers['Content-Type'] = 'application/json'
      payload = JSON.stringify(body)
    }
    const r = await fetch(`${this.base}${url}`, { method, headers, body: payload })
    const setCookie = r.headers.getSetCookie().find((c) => c.startsWith('mupibox_admin_session='))
    if (setCookie) this.cookie = setCookie.split(';')[0] ?? ''
    const text = await r.text()
    let parsed: unknown = null
    try {
      parsed = text ? JSON.parse(text) : null
    } catch {
      parsed = null
    }
    return { status: r.status, body: parsed, text }
  }

  async get(url: string): Promise<ApiResponse> {
    const r = await this.request('GET', url)
    if (r.status !== 200) throw new Error(`GET ${url}: HTTP ${r.status} ${r.text.slice(0, 500)}`)
    return r
  }

  /** Sets the Admin password of a fresh box and logs in. */
  async setPassword(password: string): Promise<void> {
    const r = await this.request('PUT', '/api/admin/password', { new_password: password })
    if (r.status >= 300) throw new Error(`setting the admin password: HTTP ${r.status} ${r.text}`)
    await this.login(password)
  }

  async login(password: string): Promise<void> {
    this.cookie = ''
    const r = await this.request('POST', '/api/admin/login', { password })
    if (r.status >= 300) throw new Error(`login: HTTP ${r.status} ${r.text}`)
    if (!this.cookie) throw new Error(`login: no session cookie (${r.text})`)
  }

  /** Restores a backup through NG's admin API, as the admin UI does. */
  async restore(backup: Blob, { includeMedia = true, contentsOnly = false } = {}): Promise<ApiResponse> {
    const form = new FormData()
    form.append('backup', backup, 'backup.zip')
    const query = new URLSearchParams()
    if (includeMedia) query.set('include_media', 'true')
    if (contentsOnly) query.set('contents_only', 'true')
    return this.request('POST', `/api/admin/restore?${query}`, form)
  }

  async downloadBackup(): Promise<Blob> {
    const headers: Record<string, string> = {}
    if (this.cookie) headers.Cookie = this.cookie
    const r = await fetch(`${this.base}/api/admin/backup`, { headers })
    if (!r.ok) throw new Error(`GET /api/admin/backup: HTTP ${r.status} ${await r.text()}`)
    return r.blob()
  }

  async stop(): Promise<void> {
    const p = this.process
    this.process = null
    if (!p || p.exitCode !== null) return
    await new Promise<void>((resolve) => {
      const timer = setTimeout(() => {
        p.kill('SIGKILL')
        resolve()
      }, 20_000)
      p.once('exit', () => {
        clearTimeout(timer)
        resolve()
      })
      p.kill('SIGTERM')
    })
  }

  async dispose(): Promise<void> {
    await this.stop()
    if (!process.env.NG_KEEP) fs.rmSync(this.dir, { recursive: true, force: true })
  }
}

// Linux input key codes of what a keyboard-wedge reader types: the UID in hex, then Enter
const KEY_CODES: Record<string, number> = {
  '1': 2, '2': 3, '3': 4, '4': 5, '5': 6, '6': 7, '7': 8, '8': 9, '9': 10, '0': 11,
  A: 30, B: 48, C: 46, D: 32, E: 18, F: 33, '\n': 28,
}

/** The input_event records (struct timeval, type, code, value) a USB keyboard-wedge reader sends for a text. */
export function keyEvents(text: string): Buffer {
  const events: Buffer[] = []
  const event = (type: number, code: number, value: number) => {
    const b = Buffer.alloc(24)
    b.writeUInt16LE(type, 16)
    b.writeUInt16LE(code, 18)
    b.writeInt32LE(value, 20)
    events.push(b)
  }
  for (const ch of text.toUpperCase()) {
    const code = KEY_CODES[ch]
    if (code === undefined) throw new Error(`a card reader cannot type ${JSON.stringify(ch)}`)
    event(1, code, 1) // EV_KEY press
    event(0, 0, 0) // EV_SYN
    event(1, code, 0) // EV_KEY release
    event(0, 0, 0)
  }
  return Buffer.concat(events)
}

/**
 * An emulated USB card reader of the kind NG drives as "hid-keyboard-wedge": NG reads key events from
 * /dev/input/eventN, so a named pipe at such a path (CI creates it, see ci.yml) stands in for the device.
 */
export class CardReader {
  readonly devicePath: string
  private fd: number

  constructor(devicePath: string) {
    this.devicePath = devicePath
    // opened for reading and writing, so NG never sees the end of the pipe
    this.fd = fs.openSync(devicePath, 'r+')
  }

  scan(uid: string): void {
    fs.writeSync(this.fd, keyEvents(`${uid}\n`))
  }

  close(): void {
    fs.closeSync(this.fd)
  }
}
