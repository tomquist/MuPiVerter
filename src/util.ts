// Small helpers shared by the converter (browser and Node 22+: both have WebCrypto and TextEncoder).

const subtle = () => {
  const s = globalThis.crypto?.subtle
  if (!s) throw new Error('WebCrypto is not available: open the converter over https:// or http://localhost')
  return s
}

export const textEncoder = new TextEncoder()

export const errorMessage = (error: unknown): string => (error instanceof Error ? error.message : String(error))

export function toHex(bytes: Uint8Array): string {
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('')
}

export async function sha256(input: string | Uint8Array<ArrayBuffer>): Promise<Uint8Array> {
  const data = typeof input === 'string' ? textEncoder.encode(input) : input
  return new Uint8Array(await subtle().digest('SHA-256', data))
}

/** NG's short content ids: hex of the first 16 bytes of SHA-256 (32 hex digits). */
export async function shortHash(input: string | Uint8Array<ArrayBuffer>): Promise<string> {
  return toHex((await sha256(input)).slice(0, 16))
}

export function randomBytes(n: number): Uint8Array<ArrayBuffer> {
  const bytes = new Uint8Array(n)
  globalThis.crypto.getRandomValues(bytes)
  return bytes
}

/** RFC 4122 version 4 UUID (lower case), as NG generates for radio stations and box ids. */
export function uuidv4(): string {
  if (typeof globalThis.crypto?.randomUUID === 'function') return globalThis.crypto.randomUUID()
  const b = randomBytes(16)
  b[6] = (b[6] & 0x0f) | 0x40
  b[8] = (b[8] & 0x3f) | 0x80
  const h = toHex(b)
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`
}

/** Go's base64.RawStdEncoding (standard alphabet, no padding). */
export function base64Raw(bytes: Uint8Array): string {
  let bin = ''
  for (const b of bytes) bin += String.fromCharCode(b)
  return btoa(bin).replace(/=+$/, '')
}

export const PBKDF2_ITERATIONS = 210000

/** Same rules as NG's admin password check. Returns an error message or ''. */
export function checkAdminPassword(password: unknown): string {
  if (typeof password !== 'string' || password.length === 0) return 'The admin password is empty.'
  if (textEncoder.encode(password).length > 128) return 'The admin password may be at most 128 bytes long.'
  if ([...password].length < 6) return 'The admin password needs at least 6 characters.'
  if (!/\p{L}/u.test(password) || !/\p{Nd}/u.test(password)) return 'The admin password needs letters and digits.'
  return ''
}

/** NG's admin password hash: pbkdf2-sha256$210000$<salt>$<key>, salt 16 bytes, key 32 bytes. */
export async function hashAdminPassword(password: string, salt: Uint8Array<ArrayBuffer> = randomBytes(16), iterations = PBKDF2_ITERATIONS): Promise<string> {
  const key = await subtle().importKey('raw', textEncoder.encode(password), 'PBKDF2', false, ['deriveBits'])
  const bits = await subtle().deriveBits({ name: 'PBKDF2', hash: 'SHA-256', salt, iterations }, key, 256)
  return `pbkdf2-sha256$${iterations}$${base64Raw(salt)}$${base64Raw(new Uint8Array(bits))}`
}

/** Length of a string in UTF-8 bytes. */
export const byteLength = (s: string): number => textEncoder.encode(s).length

/** Cuts a string to at most `max` UTF-8 bytes without splitting a character. */
export function truncateBytes(s: string, max: number): string {
  if (byteLength(s) <= max) return s
  let out = ''
  for (const ch of s) {
    if (byteLength(out + ch) > max) break
    out += ch
  }
  return out
}

/** Like Go's path.Clean for forward-slash paths. */
export function cleanPath(p: string): string {
  const rooted = p.startsWith('/')
  const out: string[] = []
  for (const part of p.split('/')) {
    if (part === '' || part === '.') continue
    if (part === '..') {
      if (out.length && out[out.length - 1] !== '..') out.pop()
      else if (!rooted) out.push('..')
      continue
    }
    out.push(part)
  }
  const joined = out.join('/')
  if (rooted) return '/' + joined
  return joined || '.'
}

export function extname(name: string): string {
  const base = name.slice(name.lastIndexOf('/') + 1)
  const i = base.lastIndexOf('.')
  return i > 0 ? base.slice(i).toLowerCase() : ''
}

export function basename(name: string): string {
  return name.slice(name.lastIndexOf('/') + 1)
}
