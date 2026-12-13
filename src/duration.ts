// The playing time of an audio file from its first and last bytes: MP3 (Xing/Info/VBRI header or constant bit rate),
// FLAC, WAV, MP4/M4A/M4B and Ogg (Vorbis, Opus). Classic keeps how far a track was played as a percent; NG wants
// milliseconds.

/** How many bytes of the start and end of a file `audioDuration` looks at. */
export const HEAD_BYTES = 512 * 1024
export const TAIL_BYTES = 128 * 1024

export interface AudioBytes {
  /** the first bytes of the file (up to HEAD_BYTES) */
  head: Uint8Array
  /** the last bytes of the file (up to TAIL_BYTES); null when they were not read */
  tail: Uint8Array | null
  /** the size of the whole file */
  size: number
}

/** Whether `audioDuration` needs the end of a file of this kind (Ogg always, MP4 when its index is at the end). */
export function needsTail(name: string, head: Uint8Array): boolean {
  const ext = extension(name)
  if (ext === '.ogg' || ext === '.opus' || ext === '.oga') return true
  if (ext === '.m4a' || ext === '.m4b' || ext === '.mp4') return mp4Duration(head) === null
  return false
}

/** Seconds of playing time, or null when the file is not understood. */
export function audioDuration(name: string, { head, tail, size }: AudioBytes): number | null {
  const ext = extension(name)
  let seconds: number | null = null
  switch (ext) {
    case '.mp3':
      seconds = mp3Duration(head, size, tail)
      break
    case '.flac':
      seconds = flacDuration(head)
      break
    case '.wav':
      seconds = wavDuration(head, size)
      break
    case '.m4a':
    case '.m4b':
    case '.mp4':
      seconds = mp4Duration(head) ?? (tail ? mp4Duration(tail) : null)
      break
    case '.ogg':
    case '.opus':
    case '.oga':
      seconds = tail ? oggDuration(head, tail) : null
      break
  }
  // nothing an audio book of a box lasts: a misread header
  return seconds !== null && Number.isFinite(seconds) && seconds > 0 && seconds < 200 * 3600 ? seconds : null
}

function extension(name: string): string {
  const i = name.lastIndexOf('.')
  return i >= 0 ? name.slice(i).toLowerCase() : ''
}

const u32be = (b: Uint8Array, i: number) => ((b[i]! << 24) >>> 0) + (b[i + 1]! << 16) + (b[i + 2]! << 8) + b[i + 3]!
const u32le = (b: Uint8Array, i: number) => ((b[i + 3]! << 24) >>> 0) + (b[i + 2]! << 16) + (b[i + 1]! << 8) + b[i]!
const ascii = (b: Uint8Array, i: number, text: string) => {
  if (i < 0 || i + text.length > b.length) return false
  for (let k = 0; k < text.length; k++) if (b[i + k] !== text.charCodeAt(k)) return false
  return true
}

/** Where the audio starts after ID3v2 tags (there may be more than one). */
function skipId3v2(b: Uint8Array): number {
  let offset = 0
  while (ascii(b, offset, 'ID3') && offset + 10 <= b.length) {
    const size = ((b[offset + 6]! & 0x7f) << 21) | ((b[offset + 7]! & 0x7f) << 14) | ((b[offset + 8]! & 0x7f) << 7) | (b[offset + 9]! & 0x7f)
    const footer = b[offset + 5]! & 0x10 ? 10 : 0
    offset += 10 + size + footer
  }
  return offset
}

// ---- MP3 -------------------------------------------------------------------------------------------------------

const BITRATES: Record<string, number[]> = {
  '1-1': [0, 32, 64, 96, 128, 160, 192, 224, 256, 288, 320, 352, 384, 416, 448],
  '1-2': [0, 32, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320, 384],
  '1-3': [0, 32, 40, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320],
  '2-1': [0, 32, 48, 56, 64, 80, 96, 112, 128, 144, 160, 176, 192, 224, 256],
  '2-2': [0, 8, 16, 24, 32, 40, 48, 56, 64, 80, 96, 112, 128, 144, 160],
  '2-3': [0, 8, 16, 24, 32, 40, 48, 56, 64, 80, 96, 112, 128, 144, 160],
}
const SAMPLE_RATES = [44100, 48000, 32000]

interface MpegFrame {
  /** 1 = MPEG-1, 2 = MPEG-2, 2.5 = MPEG-2.5 */
  version: number
  layer: number
  bitrate: number
  sampleRate: number
  samples: number
  length: number
  mono: boolean
}

export function mpegFrame(b: Uint8Array, i: number): MpegFrame | null {
  if (i + 4 > b.length || b[i] !== 0xff || (b[i + 1]! & 0xe0) !== 0xe0) return null
  const versionBits = (b[i + 1]! >> 3) & 3
  const layerBits = (b[i + 1]! >> 1) & 3
  const bitrateIndex = b[i + 2]! >> 4
  const rateIndex = (b[i + 2]! >> 2) & 3
  if (versionBits === 1 || layerBits === 0 || bitrateIndex === 0 || bitrateIndex === 15 || rateIndex === 3) return null
  const version = versionBits === 3 ? 1 : versionBits === 2 ? 2 : 2.5
  const layer = 4 - layerBits
  const bitrate = BITRATES[`${version === 1 ? 1 : 2}-${layer}`]![bitrateIndex]! * 1000
  const sampleRate = SAMPLE_RATES[rateIndex]! / (version === 1 ? 1 : version === 2 ? 2 : 4)
  const padding = (b[i + 2]! >> 1) & 1
  const samples = layer === 1 ? 384 : layer === 3 && version !== 1 ? 576 : 1152
  const length = layer === 1 ? (Math.floor((12 * bitrate) / sampleRate) + padding) * 4 : Math.floor((samples / 8) * bitrate / sampleRate) + padding
  return { version, layer, bitrate, sampleRate, samples, length, mono: b[i + 3]! >> 6 === 3 }
}

export function mp3Duration(b: Uint8Array, size: number, tail: Uint8Array | null = null): number | null {
  const start = skipId3v2(b)
  // the first frame whose next frame follows where it should (a lone 0xFFE is often just data)
  let at = -1
  let frame: MpegFrame | null = null
  for (let i = start; i + 4 <= b.length && i < start + 64 * 1024; i++) {
    const f = mpegFrame(b, i)
    if (!f) continue
    const next = i + f.length
    if (next + 4 <= b.length && !mpegFrame(b, next)) continue
    at = i
    frame = f
    break
  }
  if (!frame) return null
  // Xing/Info (LAME) or VBRI header in the first frame: the number of frames
  const sideInfo = frame.version === 1 ? (frame.mono ? 17 : 32) : frame.mono ? 9 : 17
  const xing = at + 4 + sideInfo
  if (ascii(b, xing, 'Xing') || ascii(b, xing, 'Info')) {
    const flags = u32be(b, xing + 4)
    if (flags & 1 && xing + 12 <= b.length) {
      const frames = u32be(b, xing + 8)
      if (frames > 0) return (frames * frame.samples) / frame.sampleRate
    }
  }
  const vbri = at + 4 + 32
  if (ascii(b, vbri, 'VBRI') && vbri + 18 <= b.length) {
    const frames = u32be(b, vbri + 14)
    if (frames > 0) return (frames * frame.samples) / frame.sampleRate
  }
  // no header: the average frame of the bytes read stands for all (exact for a constant bit rate)
  let frames = 0
  let end = at
  for (let f: MpegFrame | null = frame; f && end + f.length <= b.length; f = mpegFrame(b, end)) {
    end += f.length
    frames++
  }
  const id3v1 = tail && tail.length >= 128 && ascii(tail, tail.length - 128, 'TAG') ? 128 : 0
  const bytes = size - at - id3v1
  if (bytes <= 0) return null
  if (frames < 8) return (bytes * 8) / frame.bitrate
  return ((bytes / ((end - at) / frames)) * frame.samples) / frame.sampleRate
}

// ---- FLAC ------------------------------------------------------------------------------------------------------

export function flacDuration(b: Uint8Array): number | null {
  const start = skipId3v2(b)
  if (!ascii(b, start, 'fLaC') || (b[start + 4]! & 0x7f) !== 0) return null
  const s = start + 8 // STREAMINFO
  if (s + 18 > b.length) return null
  const rate = (b[s + 10]! << 12) | (b[s + 11]! << 4) | (b[s + 12]! >> 4)
  const samples = (b[s + 13]! & 0x0f) * 2 ** 32 + u32be(b, s + 14)
  return rate > 0 && samples > 0 ? samples / rate : null
}

// ---- WAV -------------------------------------------------------------------------------------------------------

export function wavDuration(b: Uint8Array, size: number): number | null {
  if (!ascii(b, 0, 'RIFF') || !ascii(b, 8, 'WAVE')) return null
  let byteRate = 0
  for (let i = 12; i + 8 <= b.length; ) {
    const length = u32le(b, i + 4)
    if (ascii(b, i, 'fmt ') && i + 16 <= b.length) byteRate = u32le(b, i + 16)
    if (ascii(b, i, 'data')) {
      if (!byteRate) return null
      const data = Math.min(length, size - i - 8)
      return data / byteRate
    }
    i += 8 + length + (length & 1)
  }
  return null
}

// ---- MP4 (m4a, m4b) --------------------------------------------------------------------------------------------

export function mp4Duration(b: Uint8Array): number | null {
  for (let i = 4; i + 32 <= b.length; i++) {
    if (b[i] !== 0x6d || !ascii(b, i, 'mvhd')) continue
    const version = b[i + 4]
    let timescale: number
    let duration: number
    if (version === 0) {
      timescale = u32be(b, i + 16)
      duration = u32be(b, i + 20)
    } else if (version === 1 && i + 36 <= b.length) {
      timescale = u32be(b, i + 24)
      duration = u32be(b, i + 28) * 2 ** 32 + u32be(b, i + 32)
    } else continue
    const box = u32be(b, i - 4)
    if (timescale > 0 && duration > 0 && duration !== 0xffffffff && box >= 100) return duration / timescale
  }
  return null
}

// ---- Ogg (Vorbis, Opus) ----------------------------------------------------------------------------------------

export function oggDuration(head: Uint8Array, tail: Uint8Array): number | null {
  let rate = 0
  let preSkip = 0
  for (let i = 0; i + 20 <= head.length && i < 64 * 1024; i++) {
    if (ascii(head, i, 'OpusHead')) {
      rate = 48000
      preSkip = head[i + 10]! | (head[i + 11]! << 8)
      break
    }
    if (head[i] === 1 && ascii(head, i + 1, 'vorbis')) {
      rate = u32le(head, i + 12)
      break
    }
  }
  if (!rate) return null
  // the granule position of the last page: samples played up to its end
  for (let i = tail.length - 27; i >= 0; i--) {
    if (tail[i] !== 0x4f || !ascii(tail, i, 'OggS') || tail[i + 4] !== 0) continue
    const low = u32le(tail, i + 6)
    const high = u32le(tail, i + 10)
    if (high === 0xffffffff) continue // no granule on this page
    const granule = high * 2 ** 32 + low
    if (granule > preSkip) return (granule - preSkip) / rate
  }
  return null
}
