import crypto from 'crypto';
import express from 'express';
import { z } from 'zod';
import { getDb, logAdminAudit } from './db';
import { hashPassword, requireAdmin, verifyPassword } from './auth';
import { rateLimit, signValue, verifyValue } from './security';
import { streamPrivateAudio } from './beats';

/**
 * Private listening links for artists, managers and A&R.
 *
 * Vault tracks never pass through the public catalog queries. Everything here is keyed by an
 * unguessable token, and an unknown, revoked or expired link always gets the same answer.
 */

interface VaultRow {
  id: string;
  token: string;
  title: string;
  recipient_name: string;
  message: string;
  password_hash: string | null;
  allow_download: number;
  stream_source: 'preview' | 'master';
  expires_at: string | null;
  revoked_at: string | null;
  created_at: string;
  updated_at: string;
}

interface VaultTrackRow {
  id: string;
  title: string;
  bpm: number;
  musical_key: string;
  genre: string;
  mood: string;
  cover_url: string;
  duration_sec: number;
  waveform_json: string;
  preview_audio_path: string;
  private_mp3_path: string;
  private_wav_path: string;
}

function findActiveVault(token: string): VaultRow | null {
  if (!/^[A-Za-z0-9_-]{32,64}$/.test(token)) return null;
  const row = getDb().prepare(`SELECT * FROM vaults WHERE token = ?`).get(token) as VaultRow | undefined;
  if (!row || row.revoked_at || (row.expires_at && row.expires_at <= new Date().toISOString())) return null;
  return row;
}

function vaultTracks(vaultId: string): VaultTrackRow[] {
  return getDb()
    .prepare(
      `SELECT b.* FROM vault_items i JOIN beats b ON b.id = i.beat_id
       WHERE i.vault_id = ? AND b.status NOT IN ('deleted', 'sold_exclusively') ORDER BY i.position ASC`,
    )
    .all(vaultId) as VaultTrackRow[];
}

function streamPath(vault: VaultRow, track: VaultTrackRow): string {
  return vault.stream_source === 'master' ? track.private_mp3_path || track.private_wav_path : track.preview_audio_path;
}

function logEvent(vaultId: string, type: 'open' | 'play' | 'download' | 'unlock_failed', visitor: string, beatId: string | null = null): void {
  const db = getDb();
  const now = new Date();
  const key = /^[a-zA-Z0-9_-]{8,64}$/.test(visitor) ? crypto.createHash('sha256').update(`${vaultId}:${visitor}`).digest('hex').slice(0, 16) : '';
  // One open and one play per visitor and track every 30 minutes, so a refresh does not inflate the numbers.
  if (type === 'open' || type === 'play') {
    const recent = db
      .prepare(`SELECT 1 FROM vault_events WHERE vault_id = ? AND event_type = ? AND visitor_key = ? AND COALESCE(beat_id, '') = ? AND created_at > ? LIMIT 1`)
      .get(vaultId, type, key, beatId || '', new Date(now.getTime() - 30 * 60 * 1000).toISOString());
    if (recent) return;
  }
  db.prepare(`INSERT INTO vault_events (id, vault_id, event_type, beat_id, visitor_key, created_at) VALUES (?, ?, ?, ?, ?, ?)`).run(
    crypto.randomUUID(),
    vaultId,
    type,
    beatId,
    key,
    now.toISOString(),
  );
}

const GONE = { error: 'This link is no longer active. Ask the person who sent it for a new one.' };

export function publicVaultRoutes(): express.Router {
  const router = express.Router();
  router.use((_req, res, next) => {
    res.setHeader('X-Robots-Tag', 'noindex, nofollow, noarchive');
    res.setHeader('Cache-Control', 'private, no-store');
    res.setHeader('Referrer-Policy', 'no-referrer');
    next();
  });
  router.use(rateLimit({ name: 'vault', windowMs: 10 * 60 * 1000, max: 600 }));

  const access = (vault: VaultRow) =>
    signValue('vault', { id: vault.id, pw: vault.password_hash ? crypto.createHash('sha256').update(vault.password_hash).digest('hex').slice(0, 12) : '', exp: Date.now() + 12 * 60 * 60 * 1000 });
  const mayListen = (vault: VaultRow, key: string): boolean => {
    if (!vault.password_hash) return true;
    const payload = verifyValue<{ id: string; pw: string; exp: number }>('vault', key);
    return Boolean(payload && payload.id === vault.id && payload.pw === crypto.createHash('sha256').update(vault.password_hash).digest('hex').slice(0, 12));
  };
  const describe = (vault: VaultRow, key: string) => {
    const suffix = key ? `?key=${encodeURIComponent(key)}` : '';
    return {
      locked: false,
      title: vault.title,
      recipient_name: vault.recipient_name,
      message: vault.message,
      expires_at: vault.expires_at,
      allow_download: Boolean(vault.allow_download),
      tracks: vaultTracks(vault.id)
        .filter((t) => streamPath(vault, t))
        .map((t) => ({
          id: t.id,
          title: t.title,
          bpm: t.bpm,
          musical_key: t.musical_key,
          genre: t.genre,
          mood: t.mood,
          cover_url: t.cover_url,
          duration_sec: vault.stream_source === 'preview' ? t.duration_sec : null,
          waveform: JSON.parse(t.waveform_json || '[]') as number[],
          stream_url: `/api/vault/${vault.token}/tracks/${t.id}/stream${suffix}`,
          download_url: vault.allow_download && (t.private_wav_path || t.private_mp3_path) ? `/api/vault/${vault.token}/tracks/${t.id}/download${suffix}` : null,
        })),
    };
  };

  router.get('/:token', (req, res) => {
    const vault = findActiveVault(req.params.token);
    if (!vault) {
      res.status(404).json(GONE);
      return;
    }
    const key = String(req.query.key || '');
    if (!mayListen(vault, key)) {
      res.json({ locked: true });
      return;
    }
    logEvent(vault.id, 'open', String(req.headers['x-visitor'] || ''));
    res.json(describe(vault, vault.password_hash ? key : ''));
  });

  router.post(
    '/:token/unlock',
    rateLimit({ name: 'vault-unlock', windowMs: 15 * 60 * 1000, max: 10, message: 'Too many wrong passwords. Try again in 15 minutes.' }),
    (req, res) => {
      const vault = findActiveVault(req.params.token);
      if (!vault) {
        res.status(404).json(GONE);
        return;
      }
      if (vault.password_hash && !verifyPassword(String(req.body?.password || ''), vault.password_hash)) {
        logEvent(vault.id, 'unlock_failed', '');
        res.status(401).json({ error: 'That password is not correct.' });
        return;
      }
      const key = access(vault);
      logEvent(vault.id, 'open', String(req.headers['x-visitor'] || ''));
      res.json({ key, vault: describe(vault, key) });
    },
  );

  const withTrack = (req: express.Request, res: express.Response): { vault: VaultRow; track: VaultTrackRow } | null => {
    const vault = findActiveVault(req.params.token);
    if (!vault || !mayListen(vault, String(req.query.key || ''))) {
      res.status(404).json(GONE);
      return null;
    }
    const track = vaultTracks(vault.id).find((t) => t.id === req.params.beatId);
    if (!track) {
      res.status(404).json({ error: 'Track not found.' });
      return null;
    }
    return { vault, track };
  };

  router.get('/:token/tracks/:beatId/stream', (req, res) => {
    const hit = withTrack(req, res);
    if (!hit) return;
    const file = streamPath(hit.vault, hit.track);
    if (!file) {
      res.status(404).json({ error: 'Track not found.' });
      return;
    }
    streamPrivateAudio(res, file, 'private, no-store');
  });

  router.post('/:token/tracks/:beatId/played', (req, res) => {
    const hit = withTrack(req, res);
    if (!hit) return;
    logEvent(hit.vault.id, 'play', String(req.headers['x-visitor'] || ''), hit.track.id);
    res.json({ ok: true });
  });

  router.get('/:token/tracks/:beatId/download', (req, res) => {
    const hit = withTrack(req, res);
    if (!hit) return;
    const file = hit.track.private_wav_path || hit.track.private_mp3_path;
    if (!hit.vault.allow_download || !file) {
      res.status(403).json({ error: 'Downloads are turned off for this link.' });
      return;
    }
    logEvent(hit.vault.id, 'download', '', hit.track.id);
    const name = `prod-dil0 - ${hit.track.title.replace(/[^\w .-]+/g, '')}${file.slice(file.lastIndexOf('.'))}`;
    res.attachment(name);
    streamPrivateAudio(res, file, 'private, no-store');
  });

  return router;
}

const vaultSchema = z.object({
  title: z.string().trim().min(1, 'Enter a title.').max(120),
  recipient_name: z.string().trim().max(120).default(''),
  message: z.string().trim().max(2000).default(''),
  password: z.string().max(200).nullish(),
  allow_download: z.boolean().default(false),
  stream_source: z.enum(['preview', 'master']).default('preview'),
  expires_at: z.string().nullish(),
  beat_ids: z.array(z.string()).min(1, 'Choose at least one track.').max(50),
});

export function adminVaultRoutes(): express.Router {
  const router = express.Router();
  router.use(requireAdmin);

  const serialise = (row: VaultRow) => {
    const db = getDb();
    const { password_hash, ...rest } = row;
    const stats = db
      .prepare(
        `SELECT SUM(event_type = 'open') AS opens, SUM(event_type = 'play') AS plays, SUM(event_type = 'download') AS downloads,
                COUNT(DISTINCT NULLIF(visitor_key, '')) AS listeners, MAX(CASE WHEN event_type != 'unlock_failed' THEN created_at END) AS last_activity
         FROM vault_events WHERE vault_id = ?`,
      )
      .get(row.id) as Record<string, number | string | null>;
    return {
      ...rest,
      allow_download: Boolean(row.allow_download),
      has_password: Boolean(password_hash),
      status: row.revoked_at ? 'revoked' : row.expires_at && row.expires_at <= new Date().toISOString() ? 'expired' : 'active',
      tracks: db
        .prepare(
          `SELECT b.id, b.title, b.bpm, b.musical_key,
                  (SELECT COUNT(*) FROM vault_events e WHERE e.vault_id = i.vault_id AND e.beat_id = b.id AND e.event_type = 'play') AS plays
           FROM vault_items i JOIN beats b ON b.id = i.beat_id WHERE i.vault_id = ? ORDER BY i.position`,
        )
        .all(row.id),
      stats: {
        opens: Number(stats.opens || 0),
        plays: Number(stats.plays || 0),
        downloads: Number(stats.downloads || 0),
        listeners: Number(stats.listeners || 0),
        last_activity: stats.last_activity || null,
      },
    };
  };

  const parseExpiry = (value: string | null | undefined): string | null => {
    if (!value) return null;
    const date = new Date(value);
    if (Number.isNaN(date.getTime())) throw Object.assign(new Error('The expiry date is not valid.'), { statusCode: 400 });
    return date.toISOString();
  };

  const setTracks = (vaultId: string, beatIds: string[]) => {
    const db = getDb();
    db.prepare(`DELETE FROM vault_items WHERE vault_id = ?`).run(vaultId);
    const insert = db.prepare(`INSERT INTO vault_items (vault_id, beat_id, position) SELECT ?, id, ? FROM beats WHERE id = ? AND status NOT IN ('deleted', 'sold_exclusively')`);
    let added = 0;
    [...new Set(beatIds)].forEach((id, i) => (added += insert.run(vaultId, i, id).changes));
    if (!added) throw Object.assign(new Error('None of the chosen tracks can be shared.'), { statusCode: 400 });
  };

  router.get('/', (_req, res) => {
    const rows = getDb().prepare(`SELECT * FROM vaults ORDER BY created_at DESC`).all() as VaultRow[];
    res.json({ vaults: rows.map(serialise) });
  });

  router.post('/', (req, res) => {
    const parsed = vaultSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message || 'Check the form and try again.' });
      return;
    }
    const v = parsed.data;
    const db = getDb();
    const id = crypto.randomUUID();
    const now = new Date().toISOString();
    db.transaction(() => {
      db.prepare(
        `INSERT INTO vaults (id, token, title, recipient_name, message, password_hash, allow_download, stream_source, expires_at, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      ).run(id, crypto.randomBytes(30).toString('base64url'), v.title, v.recipient_name, v.message, v.password ? hashPassword(v.password) : null, v.allow_download ? 1 : 0, v.stream_source, parseExpiry(v.expires_at), now, now);
      setTracks(id, v.beat_ids);
      logAdminAudit(db, 'VAULT_CREATED', 'vault', id, { title: v.title }, req.ip || '');
    })();
    res.status(201).json({ vault: serialise(db.prepare(`SELECT * FROM vaults WHERE id = ?`).get(id) as VaultRow) });
  });

  router.patch('/:id', (req, res) => {
    const db = getDb();
    const existing = db.prepare(`SELECT * FROM vaults WHERE id = ?`).get(req.params.id) as VaultRow | undefined;
    if (!existing) {
      res.status(404).json({ error: 'Vault not found.' });
      return;
    }
    const parsed = vaultSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message || 'Check the form and try again.' });
      return;
    }
    const v = parsed.data;
    // undefined keeps the current password, null or '' removes it, anything else replaces it.
    const passwordHash = v.password === undefined ? existing.password_hash : v.password ? hashPassword(v.password) : null;
    db.transaction(() => {
      db.prepare(
        `UPDATE vaults SET title = ?, recipient_name = ?, message = ?, password_hash = ?, allow_download = ?, stream_source = ?, expires_at = ?, updated_at = ? WHERE id = ?`,
      ).run(v.title, v.recipient_name, v.message, passwordHash, v.allow_download ? 1 : 0, v.stream_source, parseExpiry(v.expires_at), new Date().toISOString(), existing.id);
      setTracks(existing.id, v.beat_ids);
      logAdminAudit(db, 'VAULT_UPDATED', 'vault', existing.id, { title: v.title }, req.ip || '');
    })();
    res.json({ vault: serialise(db.prepare(`SELECT * FROM vaults WHERE id = ?`).get(existing.id) as VaultRow) });
  });

  router.post('/:id/revoke', (req, res) => {
    const db = getDb();
    const revoke = req.body?.revoked !== false;
    const now = new Date().toISOString();
    const changed = db.prepare(`UPDATE vaults SET revoked_at = ?, updated_at = ? WHERE id = ?`).run(revoke ? now : null, now, req.params.id);
    if (!changed.changes) {
      res.status(404).json({ error: 'Vault not found.' });
      return;
    }
    logAdminAudit(db, revoke ? 'VAULT_REVOKED' : 'VAULT_REACTIVATED', 'vault', req.params.id, {}, req.ip || '');
    res.json({ vault: serialise(db.prepare(`SELECT * FROM vaults WHERE id = ?`).get(req.params.id) as VaultRow) });
  });

  router.delete('/:id', (req, res) => {
    const db = getDb();
    const changed = db.prepare(`DELETE FROM vaults WHERE id = ?`).run(req.params.id);
    if (changed.changes) logAdminAudit(db, 'VAULT_DELETED', 'vault', req.params.id, {}, req.ip || '');
    res.status(changed.changes ? 200 : 404).json(changed.changes ? { deleted: true } : { error: 'Vault not found.' });
  });

  return router;
}
