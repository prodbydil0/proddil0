import fs from 'fs';
import path from 'path';
import { ZipArchive } from 'archiver';
import { decodeAudioFile, encodeWav16 } from './media';

const ROOT_DIR = process.cwd();
export const STORAGE_BASE_DIR = path.resolve(
  ROOT_DIR,
  process.env.STORAGE_DIR || './storage/private',
);
export const PRIVATE_BEATS_DIR = path.join(STORAGE_BASE_DIR, 'beats');
export const PRIVATE_UPLOADS_DIR = path.join(STORAGE_BASE_DIR, 'uploads');
export const PRIVATE_DELIVERABLES_DIR = path.join(STORAGE_BASE_DIR, 'deliverables');
export const PUBLIC_UPLOADS_DIR = path.resolve(ROOT_DIR, process.env.PUBLIC_UPLOADS_DIR || './public/uploads');
export const INCOMING_DIR = path.join(STORAGE_BASE_DIR, 'incoming');

export function ensureStorageDirectories(): void {
  for (const dir of [
    STORAGE_BASE_DIR,
    PRIVATE_BEATS_DIR,
    PRIVATE_UPLOADS_DIR,
    PRIVATE_DELIVERABLES_DIR,
    PUBLIC_UPLOADS_DIR,
    INCOMING_DIR,
  ]) {
    fs.mkdirSync(dir, { recursive: true });
  }
}

/**
 * Resolves a stored file path and verifies strict containment inside baseDir.
 */
export function resolveConfinedPath(baseDir: string, relativePath: string): string {
  const normalizedBase = path.resolve(baseDir);
  const resolved = path.resolve(normalizedBase, relativePath);
  if (!resolved.startsWith(normalizedBase + path.sep) && resolved !== normalizedBase) {
    throw new Error('Access denied: path escapes storage boundary.');
  }
  return resolved;
}

const SEED_AUDIO_DIR = path.resolve(ROOT_DIR, 'server/seed-audio');

/**
 * Files created by this application rather than uploaded by the producer.
 *
 * Demo tracks (and beats saved by version 2 without audio) use these names, while
 * real uploads always get a random timestamped name at the top level. Anything that
 * matches must never be sold as a master in production.
 */
export function isGeneratedAssetPath(relativePath: string): boolean {
  return /^[^/\\]+[/\\][^/\\]+_(untagged\.(wav|mp3)|trackouts\.zip)$/.test(relativePath || '');
}

export async function createDemoStemsZip(destZipPath: string, title: string, wavPath: string): Promise<void> {
  await new Promise<void>((resolve, reject) => {
    const output = fs.createWriteStream(destZipPath);
    const archive = new ZipArchive({ zlib: { level: 6 } });
    output.on('close', () => resolve());
    output.on('error', reject);
    archive.on('error', reject);
    archive.pipe(output);
    archive.append(
      `${title}\n\nDemonstration package generated for local testing. It does not contain real stems\nand cannot be purchased when the store runs in production.\n`,
      { name: 'README.txt' },
    );
    archive.file(wavPath, { name: 'demo_mixdown.wav' });
    void archive.finalize();
  });
}

/** Installs the demo catalog's audio so previews, checkout tests and downloads work on a new machine. */
export async function ensureSeededBeatFiles(
  seedBeats: Array<{ id: string; slug: string; title: string }>,
): Promise<Record<string, { previewPath: string; mp3Path: string; wavPath: string; zipPath: string }>> {
  ensureStorageDirectories();
  const result: Record<string, { previewPath: string; mp3Path: string; wavPath: string; zipPath: string }> = {};

  for (const beat of seedBeats) {
    fs.mkdirSync(path.join(PRIVATE_BEATS_DIR, beat.slug), { recursive: true });
    const paths = {
      previewPath: path.join(beat.slug, 'preview_tagged.mp3'),
      mp3Path: path.join(beat.slug, `${beat.slug}_untagged.mp3`),
      wavPath: path.join(beat.slug, `${beat.slug}_untagged.wav`),
      zipPath: path.join(beat.slug, `${beat.slug}_trackouts.zip`),
    };
    const full = (rel: string) => path.join(PRIVATE_BEATS_DIR, rel);
    const source = path.join(SEED_AUDIO_DIR, `${beat.slug}.mp3`);

    if (!fs.existsSync(full(paths.previewPath))) fs.copyFileSync(source, full(paths.previewPath));
    if (!fs.existsSync(full(paths.mp3Path))) fs.copyFileSync(source, full(paths.mp3Path));
    if (!fs.existsSync(full(paths.wavPath))) {
      const { channels, sampleRate } = await decodeAudioFile(source);
      fs.writeFileSync(full(paths.wavPath), encodeWav16(channels, sampleRate));
    }
    if (!fs.existsSync(full(paths.zipPath))) await createDemoStemsZip(full(paths.zipPath), beat.title, full(paths.wavPath));
    result[beat.id] = paths;
  }
  return result;
}
