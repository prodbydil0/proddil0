import fs from 'fs';
import path from 'path';
import crypto from 'crypto';
import sharp from 'sharp';
import { MPEGDecoder } from 'mpg123-decoder';

export const WAVEFORM_POINTS = 180;

export interface AudioAnalysis {
  durationSec: number;
  peaks: number[];
}

export type FileKind = 'wav' | 'mp3' | 'zip' | 'flac' | 'aiff' | 'm4a' | 'pdf' | 'image' | 'unknown';

function readHead(filePath: string, bytes = 16): Buffer {
  const fd = fs.openSync(filePath, 'r');
  try {
    const buf = Buffer.alloc(bytes);
    const n = fs.readSync(fd, buf, 0, bytes, 0);
    return buf.subarray(0, n);
  } finally {
    fs.closeSync(fd);
  }
}

/** Identifies a file by its leading bytes. Extensions and MIME types come from the client and prove nothing. */
export function sniffFileKind(filePath: string): FileKind {
  const h = readHead(filePath);
  const ascii = h.toString('latin1');
  if (ascii.startsWith('RIFF') && ascii.slice(8, 12) === 'WEBP') return 'image';
  if (ascii.startsWith('RIFF') || ascii.startsWith('RF64')) return 'wav';
  if (ascii.startsWith('ID3') || (h[0] === 0xff && (h[1] & 0xe0) === 0xe0 && (h[1] & 0x06) !== 0)) return 'mp3';
  if (ascii.startsWith('PK\x03\x04') || ascii.startsWith('PK\x05\x06')) return 'zip';
  if (ascii.startsWith('fLaC')) return 'flac';
  if (ascii.startsWith('FORM')) return 'aiff';
  if (ascii.slice(4, 8) === 'ftyp') return 'm4a';
  if (ascii.startsWith('%PDF')) return 'pdf';
  if (h[0] === 0xff && h[1] === 0xd8) return 'image';
  if (ascii.startsWith('\x89PNG')) return 'image';
  return 'unknown';
}

const EXT_KIND: Record<string, FileKind> = {
  '.wav': 'wav',
  '.mp3': 'mp3',
  '.zip': 'zip',
  '.flac': 'flac',
  '.aiff': 'aiff',
  '.aif': 'aiff',
  '.m4a': 'm4a',
  '.pdf': 'pdf',
};

export function contentMatchesExtension(filePath: string, originalName: string): boolean {
  const expected = EXT_KIND[path.extname(originalName).toLowerCase()];
  return Boolean(expected) && sniffFileKind(filePath) === expected;
}

export function hashFile(filePath: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const hash = crypto.createHash('sha256');
    fs.createReadStream(filePath).on('data', (c) => hash.update(c)).on('end', () => resolve(hash.digest('hex'))).on('error', reject);
  });
}

function decodeWav(buf: Buffer): { channels: Float32Array[]; sampleRate: number } {
  let offset = 12;
  let fmt: { format: number; channels: number; rate: number; bits: number } | null = null;
  while (offset + 8 <= buf.length) {
    const id = buf.toString('latin1', offset, offset + 4);
    const size = buf.readUInt32LE(offset + 4);
    const body = offset + 8;
    if (id === 'fmt ' && body + 16 <= buf.length) {
      let format = buf.readUInt16LE(body);
      if (format === 0xfffe && size >= 26) format = buf.readUInt16LE(body + 24);
      fmt = {
        format,
        channels: buf.readUInt16LE(body + 2),
        rate: buf.readUInt32LE(body + 4),
        bits: buf.readUInt16LE(body + 14),
      };
    } else if (id === 'data' && fmt) {
      const { format, channels: ch, rate, bits } = fmt;
      const bytes = bits / 8;
      if (!ch || !rate || ![1, 3].includes(format) || ![8, 16, 24, 32, 64].includes(bits)) {
        throw new Error('Unsupported WAV encoding. Export as 16, 24 or 32-bit PCM.');
      }
      const end = Math.min(buf.length, body + size);
      const frames = Math.floor((end - body) / (bytes * ch));
      const out = Array.from({ length: ch }, () => new Float32Array(frames));
      for (let i = 0; i < frames; i++) {
        for (let c = 0; c < ch; c++) {
          const p = body + (i * ch + c) * bytes;
          let v = 0;
          if (format === 3) v = bits === 64 ? buf.readDoubleLE(p) : buf.readFloatLE(p);
          else if (bits === 8) v = (buf[p] - 128) / 128;
          else if (bits === 16) v = buf.readInt16LE(p) / 32768;
          else if (bits === 24) v = buf.readIntLE(p, 3) / 8388608;
          else v = buf.readInt32LE(p) / 2147483648;
          out[c][i] = v;
        }
      }
      return { channels: out, sampleRate: rate };
    }
    offset = body + size + (size % 2);
  }
  throw new Error('The WAV file has no readable audio data.');
}

export async function decodeAudioFile(filePath: string): Promise<{ channels: Float32Array[]; sampleRate: number }> {
  const buf = await fs.promises.readFile(filePath);
  const kind = sniffFileKind(filePath);
  if (kind === 'wav') return decodeWav(buf);
  if (kind !== 'mp3') throw new Error('Audio must be an MP3 or WAV file.');
  const decoder = new MPEGDecoder();
  await decoder.ready;
  try {
    const out = decoder.decode(new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength));
    if (!out.samplesDecoded) throw new Error('The MP3 file has no readable audio data.');
    return { channels: out.channelData, sampleRate: out.sampleRate };
  } finally {
    decoder.free();
  }
}

/** Measures the true duration and a peak envelope (0..1) from decoded samples. */
export async function analyzeAudioFile(filePath: string, points = WAVEFORM_POINTS): Promise<AudioAnalysis> {
  const { channels, sampleRate } = await decodeAudioFile(filePath);
  const total = channels[0]?.length || 0;
  if (!total) throw new Error('The audio file is empty.');
  const bucket = total / points;
  const raw: number[] = [];
  for (let i = 0; i < points; i++) {
    const from = Math.floor(i * bucket);
    const to = Math.min(total, Math.max(from + 1, Math.floor((i + 1) * bucket)));
    let peak = 0;
    let energy = 0;
    for (let s = from; s < to; s++) {
      let v = 0;
      for (const ch of channels) v += Math.abs(ch[s]);
      v /= channels.length;
      if (v > peak) peak = v;
      energy += v * v;
    }
    raw.push(0.45 * peak + 0.55 * Math.sqrt(energy / (to - from)) * 2);
  }
  const max = Math.max(...raw, 1e-6);
  return { durationSec: total / sampleRate, peaks: raw.map((v) => Number(Math.min(1, v / max).toFixed(3))) };
}

export function encodeWav16(channels: Float32Array[], sampleRate: number): Buffer {
  const ch = channels.length;
  const frames = channels[0].length;
  const buf = Buffer.alloc(44 + frames * ch * 2);
  buf.write('RIFF', 0);
  buf.writeUInt32LE(buf.length - 8, 4);
  buf.write('WAVEfmt ', 8);
  buf.writeUInt32LE(16, 16);
  buf.writeUInt16LE(1, 20);
  buf.writeUInt16LE(ch, 22);
  buf.writeUInt32LE(sampleRate, 24);
  buf.writeUInt32LE(sampleRate * ch * 2, 28);
  buf.writeUInt16LE(ch * 2, 32);
  buf.writeUInt16LE(16, 34);
  buf.write('data', 36);
  buf.writeUInt32LE(frames * ch * 2, 40);
  for (let i = 0; i < frames; i++) {
    for (let c = 0; c < ch; c++) {
      const v = Math.max(-1, Math.min(1, channels[c][i]));
      buf.writeInt16LE(Math.round(v * 32767), 44 + (i * ch + c) * 2);
    }
  }
  return buf;
}

/**
 * Re-encodes an uploaded picture to WebP in two widths. Decoding through sharp also
 * proves the upload is a real image and strips metadata such as GPS position.
 * Files are named so that `<name>-1200.webp` always has a `<name>-600.webp` sibling.
 */
export async function processUploadedImage(filePath: string, outDir: string, square = false): Promise<string> {
  const base = `${Date.now()}-${crypto.randomBytes(8).toString('hex')}`;
  try {
    for (const width of [1200, 600]) {
      await sharp(filePath, { limitInputPixels: 80_000_000 })
        .rotate()
        .resize(square ? { width, height: width, fit: 'cover' } : { width, withoutEnlargement: true })
        .webp({ quality: width === 1200 ? 80 : 76 })
        .toFile(path.join(outDir, `${base}-${width}.webp`));
    }
  } catch {
    for (const width of [1200, 600]) fs.rmSync(path.join(outDir, `${base}-${width}.webp`), { force: true });
    throw Object.assign(new Error('That image could not be read. Upload a JPG, PNG or WebP file.'), { statusCode: 400 });
  } finally {
    fs.rmSync(filePath, { force: true });
  }
  return `/uploads/${base}-1200.webp`;
}
