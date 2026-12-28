import crypto from 'crypto';
import express from 'express';
import fs from 'fs';
import path from 'path';
import multer from 'multer';
import { getDb, logAdminAudit } from './db';
import { requireAdmin } from './auth';
import { getPurchaseBlocker, type BeatSaleState } from './paypal';
import { INCOMING_DIR, PRIVATE_BEATS_DIR, PUBLIC_UPLOADS_DIR, isGeneratedAssetPath, resolveConfinedPath } from './storage';
import { analyzeAudioFile, contentMatchesExtension, hashFile, processUploadedImage } from './media';

export type BeatRow = Record<string, unknown> & BeatSaleState & { id: string; slug: string; title: string; preview_audio_path: string };

/** The only definition of "publicly visible". Every public query must use it. */
export const PUBLIC_BEAT_SQL = `status = 'published' AND is_vault = 0 AND (release_at IS NULL OR release_at <= strftime('%Y-%m-%dT%H:%M:%fZ','now'))`;

function parseJson<T>(raw: unknown, fallback: T): T {
  try {
    return JSON.parse(String(raw)) as T;
  } catch {
    return fallback;
  }
}

function publicBeat(row: BeatRow, reservedUntil: string | null) {
  const blocker = getPurchaseBlocker(row);
  const version = crypto.createHash('sha1').update(row.preview_audio_path).digest('hex').slice(0, 8);
  return {
    id: row.id,
    slug: row.slug,
    title: row.title,
    bpm: Number(row.bpm),
    musical_key: String(row.musical_key),
    genre: String(row.genre),
    mood: String(row.mood),
    tags: parseJson<string[]>(row.tags_json, []),
    description: String(row.description || ''),
    duration_sec: Number(row.duration_sec),
    cover_url: String(row.cover_url),
    preview_audio_url: `/api/beats/${row.id}/preview?v=${version}`,
    waveform: parseJson<number[]>(row.waveform_json, []),
    play_count: Number(row.play_count || 0),
    featured: Boolean(row.featured),
    released_at: String(row.release_at || row.created_at),
    is_reserved: Boolean(reservedUntil),
    reservation_expires_at: reservedUntil,
    purchasable: !blocker,
    unavailable_reason: blocker?.message || null,
    is_demo_track: isGeneratedAssetPath(row.private_wav_path),
  };
}

function adminBeat(row: BeatRow) {
  return {
    ...publicBeat(row, null),
    status: row.status,
    is_vault: Boolean(row.is_vault),
    release_at: row.release_at,
    exclusive_order_id: row.exclusive_order_id || null,
    exclusive_sold_at: row.exclusive_sold_at || null,
    deleted_at: row.deleted_at || null,
    archived_at: row.archived_at || null,
    has_preview: Boolean(row.preview_audio_path),
    has_mp3: Boolean(row.private_mp3_path) && !isGeneratedAssetPath(row.private_mp3_path),
    has_wav: Boolean(row.private_wav_path) && !isGeneratedAssetPath(row.private_wav_path),
    has_zip: Boolean(row.private_zip_path) && !isGeneratedAssetPath(row.private_zip_path),
    created_at: row.created_at,
    updated_at: row.updated_at,
  };
}

function activeReservations(): Map<string, string> {
  const rows = getDb()
    .prepare(`SELECT beat_id, MAX(expires_at) AS until FROM exclusive_reservations WHERE status = 'active' AND expires_at > ? GROUP BY beat_id`)
    .all(new Date().toISOString()) as Array<{ beat_id: string; until: string }>;
  return new Map(rows.map((r) => [r.beat_id, r.until]));
}

export function listPublicBeats() {
  const rows = getDb().prepare(`SELECT * FROM beats WHERE ${PUBLIC_BEAT_SQL} ORDER BY COALESCE(release_at, created_at) DESC, rowid ASC`).all() as BeatRow[];
  const reserved = activeReservations();
  return rows.map((r) => publicBeat(r, reserved.get(r.id) || null));
}

export function findPublicBeat(slugOrId: string) {
  const row = getDb().prepare(`SELECT * FROM beats WHERE (id = ? OR slug = ?) AND ${PUBLIC_BEAT_SQL}`).get(slugOrId, slugOrId) as BeatRow | undefined;
  return row ? publicBeat(row, activeReservations().get(row.id) || null) : null;
}

/** A sold beat keeps a page that says so. Nothing else about hidden beats is ever revealed. */
export function findSoldBeat(slugOrId: string): { title: string; slug: string; cover_url: string } | null {
  return (
    (getDb()
      .prepare(`SELECT title, slug, cover_url FROM beats WHERE (id = ? OR slug = ?) AND status = 'sold_exclusively' AND is_vault = 0`)
      .get(slugOrId, slugOrId) as { title: string; slug: string; cover_url: string } | undefined) || null
  );
}

/** Express handles Range, If-Range, suffix ranges, ETag and 416, which iOS Safari depends on for seeking. */
export function streamPrivateAudio(res: express.Response, relativePath: string, cacheControl: string): void {
  let full: string;
  try {
    full = resolveConfinedPath(PRIVATE_BEATS_DIR, relativePath);
  } catch {
    res.status(404).json({ error: 'Audio unavailable.' });
    return;
  }
  res.setHeader('Cache-Control', cacheControl);
  res.type(path.extname(full).toLowerCase() === '.mp3' ? 'audio/mpeg' : 'audio/wav');
  res.sendFile(full, { cacheControl: false, acceptRanges: true, dotfiles: 'allow' }, (err) => {
    if (err && !res.headersSent) res.status(404).json({ error: 'Audio unavailable.' });
  });
}

export function publicBeatRoutes(): express.Router {
  const router = express.Router();

  router.get('/beats', (req, res) => {
    let beats = listPublicBeats();
    const q = String(req.query.q || '').trim().toLowerCase();
    const genre = String(req.query.genre || '').trim().toLowerCase();
    if (genre && genre !== 'all') beats = beats.filter((b) => b.genre.toLowerCase() === genre);
    if (q) beats = beats.filter((b) => `${b.title} ${b.genre} ${b.mood} ${b.musical_key} ${b.tags.join(' ')}`.toLowerCase().includes(q));
    res.json({ beats });
  });

  router.get('/beats/:slugOrId', (req, res) => {
    const beat = findPublicBeat(req.params.slugOrId);
    if (beat) {
      res.json({ beat });
      return;
    }
    const sold = findSoldBeat(req.params.slugOrId);
    res.status(404).json(
      sold
        ? { error: 'This beat was sold exclusively and is no longer available.', reason: 'sold_exclusively', title: sold.title }
        : { error: 'Beat not found.', reason: 'not_found' },
    );
  });

  router.get('/beats/:id/preview', (req, res) => {
    const beat = getDb().prepare(`SELECT preview_audio_path FROM beats WHERE id = ? AND ${PUBLIC_BEAT_SQL}`).get(req.params.id) as
      | { preview_audio_path: string }
      | undefined;
    if (!beat?.preview_audio_path) {
      res.status(404).json({ error: 'Preview unavailable.' });
      return;
    }
    streamPrivateAudio(res, beat.preview_audio_path, 'public, max-age=86400');
  });

  return router;
}

// ---------------------------------------------------------------------------
// Administration
// ---------------------------------------------------------------------------

const FILE_FIELDS = [
  { name: 'coverFile', maxCount: 1 },
  { name: 'previewFile', maxCount: 1 },
  { name: 'mp3File', maxCount: 1 },
  { name: 'wavFile', maxCount: 1 },
  { name: 'zipFile', maxCount: 1 },
];
const ALLOWED: Record<string, string[]> = {
  coverFile: ['.jpg', '.jpeg', '.png', '.webp'],
  previewFile: ['.mp3', '.wav'],
  mp3File: ['.mp3'],
  wavFile: ['.wav'],
  zipFile: ['.zip'],
};

export function uploadToIncoming(limitMb: number, allow: (field: string, ext: string) => string | null) {
  return multer({
    storage: multer.diskStorage({
      destination: (_req, _file, cb) => {
        fs.mkdirSync(INCOMING_DIR, { recursive: true });
        cb(null, INCOMING_DIR);
      },
      filename: (_req, file, cb) => {
        const ext = path.extname(file.originalname).toLowerCase().replace(/[^.a-z0-9]/g, '');
        cb(null, `${Date.now()}-${crypto.randomBytes(8).toString('hex')}${ext}`);
      },
    }),
    limits: { fileSize: limitMb * 1024 * 1024 },
    fileFilter: (_req, file, cb) => {
      const problem = allow(file.fieldname, path.extname(file.originalname).toLowerCase());
      if (problem) cb(Object.assign(new Error(problem), { statusCode: 400 }));
      else cb(null, true);
    },
  });
}

const beatUpload = uploadToIncoming(1024, (field, ext) =>
  ALLOWED[field]?.includes(ext) ? null : `${field.replace('File', '')}: use ${(ALLOWED[field] || []).join(', ')}.`,
).fields(FILE_FIELDS);

function badRequest(message: string): Error {
  return Object.assign(new Error(message), { statusCode: 400 });
}

type Uploads = Record<string, Express.Multer.File[]>;

function discard(files: Uploads): void {
  for (const list of Object.values(files)) for (const f of list) fs.rmSync(f.path, { force: true });
}

/** Validates uploads by content, then moves them to their final place. */
async function storeBeatFiles(files: Uploads) {
  for (const [field, [file]] of Object.entries(files)) {
    if (field !== 'coverFile' && !contentMatchesExtension(file.path, file.originalname)) {
      throw badRequest(`${file.originalname} is not a valid ${path.extname(file.originalname).slice(1).toUpperCase()} file.`);
    }
  }
  const preview = files.previewFile?.[0];
  for (const master of [files.mp3File?.[0], files.wavFile?.[0]]) {
    if (preview && master && preview.size === master.size && (await hashFile(preview.path)) === (await hashFile(master.path))) {
      throw badRequest('The preview is the same file as the untagged master. Upload a tagged preview instead, because previews are public.');
    }
  }
  let analysis = null;
  if (preview) {
    try {
      analysis = await analyzeAudioFile(preview.path);
    } catch (err) {
      throw badRequest(`The preview could not be read: ${(err as Error).message}`);
    }
  }
  const cover = files.coverFile?.[0] ? await processUploadedImage(files.coverFile[0].path, PUBLIC_UPLOADS_DIR, true) : null;
  const move = (file?: Express.Multer.File) => {
    if (!file) return null;
    const name = path.basename(file.path);
    fs.renameSync(file.path, path.join(PRIVATE_BEATS_DIR, name));
    return name;
  };
  return { cover, analysis, preview: move(preview), mp3: move(files.mp3File?.[0]), wav: move(files.wavFile?.[0]), zip: move(files.zipFile?.[0]) };
}

function text(value: unknown, max: number): string {
  return String(value ?? '').trim().slice(0, max);
}

function parseReleaseAt(value: unknown): string | null {
  const raw = text(value, 40);
  if (!raw) return null;
  const date = new Date(raw);
  if (Number.isNaN(date.getTime())) throw badRequest('The release date is not valid.');
  return date.toISOString();
}

function parseFields(body: Record<string, unknown>, existing?: BeatRow) {
  const pick = (key: string, max: number, fallback: string) => (body[key] !== undefined ? text(body[key], max) : String(existing?.[key] ?? fallback));
  const title = pick('title', 120, '');
  if (!title) throw badRequest('Enter a title.');
  const bpm = Number(body.bpm ?? existing?.bpm);
  if (!Number.isInteger(bpm) || bpm < 40 || bpm > 260) throw badRequest('BPM must be a whole number between 40 and 260.');
  const flag = (key: string) => (body[key] !== undefined ? (body[key] === 'true' || body[key] === true ? 1 : 0) : Number(existing?.[key] || 0));
  return {
    title,
    bpm,
    musical_key: pick('musical_key', 40, 'C Minor'),
    genre: pick('genre', 60, 'Trap'),
    mood: pick('mood', 80, ''),
    description: pick('description', 1200, ''),
    tags_json:
      body.tags !== undefined
        ? JSON.stringify([...new Set(text(body.tags, 400).split(',').map((t) => t.trim()).filter(Boolean))].slice(0, 12))
        : String(existing?.tags_json ?? '[]'),
    is_vault: flag('is_vault'),
    featured: flag('featured'),
    release_at: body.release_at !== undefined ? parseReleaseAt(body.release_at) : (existing?.release_at ?? null),
  };
}

function assertPublishable(row: { preview_audio_path: string; private_mp3_path: string; private_wav_path: string; private_zip_path: string }): void {
  const missing = [
    !row.preview_audio_path && 'tagged preview',
    !row.private_mp3_path && 'MP3',
    !row.private_wav_path && 'WAV',
    !row.private_zip_path && 'stems ZIP',
  ].filter(Boolean);
  if (missing.length) throw badRequest(`Cannot publish yet. Both licenses include these files, so upload them first: ${missing.join(', ')}.`);
}

function getBeat(id: string): BeatRow | undefined {
  return getDb().prepare(`SELECT * FROM beats WHERE id = ?`).get(id) as BeatRow | undefined;
}

/** True when an exclusive license was really sold, as opposed to an administrator marking the beat by hand. */
function hasExclusiveSale(beatId: string): boolean {
  return Boolean(
    getDb()
      .prepare(
        `SELECT 1 FROM order_items i JOIN orders o ON o.id = i.order_id
         WHERE i.item_ref_id = ? AND i.license_slug = 'exclusive_lease' AND o.payment_status IN ('paid', 'partially_refunded') LIMIT 1`,
      )
      .get(beatId),
  );
}

const asyncRoute =
  (fn: (req: express.Request, res: express.Response) => Promise<void> | void): express.RequestHandler =>
  (req, res, next) =>
    void Promise.resolve()
      .then(() => fn(req, res))
      .catch(next);

export function adminBeatRoutes(): express.Router {
  const router = express.Router();
  router.use(requireAdmin);

  router.get('/', (_req, res) => {
    const rows = getDb().prepare(`SELECT * FROM beats ORDER BY created_at DESC`).all() as BeatRow[];
    res.json({ beats: rows.map(adminBeat) });
  });

  router.post(
    '/',
    beatUpload,
    asyncRoute(async (req, res) => {
      const files = (req.files || {}) as Uploads;
      try {
        const db = getDb();
        const fields = parseFields(req.body || {});
        const status = req.body?.status === 'published' ? 'published' : 'draft';
        if (status === 'published' && !fields.is_vault) {
          assertPublishable({
            preview_audio_path: files.previewFile ? 'x' : '',
            private_mp3_path: files.mp3File ? 'x' : '',
            private_wav_path: files.wavFile ? 'x' : '',
            private_zip_path: files.zipFile ? 'x' : '',
          });
        }
        const stored = await storeBeatFiles(files);
        const id = `beat_${crypto.randomBytes(6).toString('hex')}`;
        const base = fields.title.toLowerCase().normalize('NFKD').replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'beat';
        const taken = db.prepare(`SELECT 1 FROM beats WHERE slug = ?`).get(base);
        // Private beats always get an unguessable slug.
        const slug = taken || fields.is_vault ? `${base}-${crypto.randomBytes(fields.is_vault ? 8 : 2).toString('hex')}` : base;
        const now = new Date().toISOString();
        db.prepare(
          `INSERT INTO beats (id, slug, title, bpm, musical_key, genre, mood, tags_json, description, duration_sec, cover_url, preview_audio_path, private_mp3_path, private_wav_path, private_zip_path, waveform_json, waveform_source, status, is_vault, featured, release_at, created_at, updated_at)
           VALUES (@id, @slug, @title, @bpm, @musical_key, @genre, @mood, @tags_json, @description, @duration, @cover, @preview, @mp3, @wav, @zip, @waveform, @source, @status, @is_vault, @featured, @release_at, @now, @now)`,
        ).run({
          ...fields,
          id,
          slug,
          duration: Math.round(stored.analysis?.durationSec || 0),
          cover: stored.cover || '/photos/drums-1200.webp',
          preview: stored.preview || '',
          mp3: stored.mp3 || '',
          wav: stored.wav || '',
          zip: stored.zip || '',
          waveform: JSON.stringify(stored.analysis?.peaks || []),
          source: stored.analysis ? 'audio' : '',
          status,
          now,
        });
        if (fields.featured) db.prepare(`UPDATE beats SET featured = 0 WHERE id != ?`).run(id);
        logAdminAudit(db, 'BEAT_CREATED', 'beat', id, { title: fields.title, status }, req.ip || '');
        res.status(201).json({ beat: adminBeat(getBeat(id)!) });
      } finally {
        discard(files);
      }
    }),
  );

  router.patch(
    '/:id',
    beatUpload,
    asyncRoute(async (req, res) => {
      const files = (req.files || {}) as Uploads;
      try {
        const db = getDb();
        const existing = getBeat(req.params.id);
        if (!existing) {
          res.status(404).json({ error: 'Beat not found.' });
          return;
        }
        const fields = parseFields(req.body || {}, existing);
        const masterFiles = files.mp3File || files.wavFile || files.zipFile;
        if (masterFiles && existing.status === 'sold_exclusively') {
          throw badRequest('This beat is sold. Its delivered files are locked so the buyer keeps what they paid for.');
        }
        const stored = await storeBeatFiles(files);
        db.prepare(
          `UPDATE beats SET title=@title, bpm=@bpm, musical_key=@musical_key, genre=@genre, mood=@mood, description=@description, tags_json=@tags_json,
             is_vault=@is_vault, featured=@featured, release_at=@release_at, cover_url=@cover, preview_audio_path=@preview, private_mp3_path=@mp3,
             private_wav_path=@wav, private_zip_path=@zip, waveform_json=@waveform, waveform_source=@source, duration_sec=@duration, updated_at=@now
           WHERE id=@id`,
        ).run({
          ...fields,
          id: existing.id,
          cover: stored.cover || existing.cover_url,
          preview: stored.preview || existing.preview_audio_path,
          mp3: stored.mp3 || existing.private_mp3_path,
          wav: stored.wav || existing.private_wav_path,
          zip: stored.zip || existing.private_zip_path,
          waveform: stored.analysis ? JSON.stringify(stored.analysis.peaks) : existing.waveform_json,
          source: stored.analysis ? 'audio' : existing.waveform_source,
          duration: stored.analysis ? Math.round(stored.analysis.durationSec) : existing.duration_sec,
          now: new Date().toISOString(),
        });
        if (fields.featured) db.prepare(`UPDATE beats SET featured = 0 WHERE id != ?`).run(existing.id);
        logAdminAudit(db, 'BEAT_UPDATED', 'beat', existing.id, { title: fields.title, files: Object.keys(files) }, req.ip || '');
        res.json({ beat: adminBeat(getBeat(existing.id)!) });
      } finally {
        discard(files);
      }
    }),
  );

  router.post('/:id/duplicate', (req, res) => {
    const db = getDb();
    const src = getBeat(req.params.id);
    if (!src) {
      res.status(404).json({ error: 'Beat not found.' });
      return;
    }
    if (src.status === 'sold_exclusively') {
      res.status(409).json({ error: 'A beat sold exclusively cannot be copied back into the store.' });
      return;
    }
    const id = `beat_${crypto.randomBytes(6).toString('hex')}`;
    const now = new Date().toISOString();
    // Audio files are deliberately not shared: a copy of the same instrumental could otherwise be sold after an exclusive sale.
    db.prepare(
      `INSERT INTO beats (id, slug, title, bpm, musical_key, genre, mood, tags_json, description, duration_sec, cover_url, waveform_json, status, is_vault, created_at, updated_at)
       SELECT ?, slug || '-' || ?, title || ' (copy)', bpm, musical_key, genre, mood, tags_json, description, 0, cover_url, '[]', 'draft', is_vault, ?, ? FROM beats WHERE id = ?`,
    ).run(id, crypto.randomBytes(3).toString('hex'), now, now, src.id);
    logAdminAudit(db, 'BEAT_DUPLICATED', 'beat', id, { sourceId: src.id }, req.ip || '');
    res.status(201).json({ beat: adminBeat(getBeat(id)!) });
  });

  router.post(
    '/:id/status',
    asyncRoute((req, res) => {
      const action = String(req.body?.action || '');
      const db = getDb();
      const beat = getBeat(req.params.id);
      if (!beat) {
        res.status(404).json({ error: 'Beat not found.' });
        return;
      }
      const now = new Date().toISOString();
      const sold = beat.status === 'sold_exclusively';
      let next: string;

      if (action === 'publish' || action === 'restore') {
        if (sold && hasExclusiveSale(beat.id)) {
          res.status(409).json({ error: 'A customer owns the exclusive license for this beat. It cannot be sold again.' });
          return;
        }
        if (!beat.is_vault) assertPublishable(beat);
        next = 'published';
      } else if (action === 'unpublish') {
        next = 'draft';
      } else if (action === 'archive') {
        next = 'archived';
      } else if (action === 'mark_sold') {
        next = 'sold_exclusively';
      } else {
        res.status(400).json({ error: 'Unsupported action.' });
        return;
      }
      if (sold && next !== 'published' && next !== 'sold_exclusively' && hasExclusiveSale(beat.id)) {
        res.status(409).json({ error: 'This beat has an exclusive owner and stays marked as sold.' });
        return;
      }
      db.prepare(
        `UPDATE beats SET status = ?, deleted_at = CASE WHEN ? = 'published' THEN NULL ELSE deleted_at END,
           archived_at = CASE WHEN ? = 'published' THEN NULL WHEN ? = 'archived' THEN ? ELSE archived_at END,
           exclusive_sold_at = CASE WHEN ? = 'sold_exclusively' THEN COALESCE(exclusive_sold_at, ?) WHEN ? = 'published' THEN NULL ELSE exclusive_sold_at END,
           updated_at = ? WHERE id = ?`,
      ).run(next, next, next, next, now, next, now, next, now, beat.id);
      if (next !== 'published') {
        db.prepare(`UPDATE exclusive_reservations SET status = 'released' WHERE beat_id = ? AND status = 'active'`).run(beat.id);
      }
      logAdminAudit(db, `BEAT_STATUS_${action.toUpperCase()}`, 'beat', beat.id, { from: beat.status, to: next }, req.ip || '');
      res.json({ beat: adminBeat(getBeat(beat.id)!) });
    }),
  );

  router.delete('/:id', (req, res) => {
    const db = getDb();
    const beat = getBeat(req.params.id);
    if (!beat) {
      res.status(404).json({ error: 'Beat not found.' });
      return;
    }
    const now = new Date().toISOString();

    if (req.query.permanent !== 'true') {
      if (beat.status === 'sold_exclusively') {
        res.status(409).json({ error: 'A sold beat is already hidden from the store and is kept for its owner.' });
        return;
      }
      db.prepare(`UPDATE beats SET status = 'deleted', deleted_at = ?, updated_at = ? WHERE id = ?`).run(now, now, beat.id);
      db.prepare(`UPDATE exclusive_reservations SET status = 'released' WHERE beat_id = ? AND status = 'active'`).run(beat.id);
      logAdminAudit(db, 'BEAT_SOFT_DELETED', 'beat', beat.id, { title: beat.title }, req.ip || '');
      res.json({ deleted: true, mode: 'soft', id: beat.id });
      return;
    }

    if (db.prepare(`SELECT 1 FROM order_items WHERE item_ref_id = ? LIMIT 1`).get(beat.id)) {
      res.status(409).json({ error: 'This beat has customer orders, so its record, files and licenses must be kept. It stays hidden from the store.' });
      return;
    }
    if (String(req.body?.confirmTitle || req.query.confirmTitle || '').trim() !== beat.title.trim()) {
      res.status(400).json({ error: 'Type the exact title to delete this beat permanently.' });
      return;
    }
    db.transaction(() => {
      db.prepare(`DELETE FROM exclusive_reservations WHERE beat_id = ?`).run(beat.id);
      db.prepare(`DELETE FROM beats WHERE id = ?`).run(beat.id);
    })();
    logAdminAudit(db, 'BEAT_PERMANENTLY_DELETED', 'beat', beat.id, { title: beat.title }, req.ip || '');
    res.json({ deleted: true, mode: 'permanent', id: beat.id });
  });

  return router;
}
