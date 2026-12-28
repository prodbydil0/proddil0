import Database from 'better-sqlite3';
import fs from 'fs';
import path from 'path';
import crypto from 'crypto';
import { ensureSeededBeatFiles, isGeneratedAssetPath, resolveConfinedPath, PRIVATE_BEATS_DIR } from './storage';
import { analyzeAudioFile } from './media';
import { THEME_PRESETS, type LicenseTerms } from '../src/types';

const DB_PATH = path.resolve(process.cwd(), process.env.DATABASE_PATH || './data/proddil0.db');
const BACKUP_DIR = path.resolve(path.dirname(DB_PATH), 'backups');

let dbInstance: Database.Database | null = null;

export function getDb(): Database.Database {
  if (!dbInstance) {
    throw new Error('Database has not been initialized yet. Call initDatabase() first.');
  }
  return dbInstance;
}

/** Flushes the write-ahead log into the main file so a copied data folder is complete. */
export function closeDatabase(): void {
  dbInstance?.pragma('wal_checkpoint(TRUNCATE)');
  dbInstance?.close();
  dbInstance = null;
}

export function getDatabasePaths() {
  return { dbPath: DB_PATH, backupDir: BACKUP_DIR, dataDir: path.dirname(DB_PATH) };
}

/**
 * Writes a consistent, self-contained copy of the database.
 *
 * The database runs in WAL mode, so copying only the .db file would silently drop
 * any transaction that has not been checkpointed yet. VACUUM INTO reads through
 * SQLite itself and always includes committed data.
 */
export function createDatabaseBackup(reason = 'auto', source?: Database.Database): string | null {
  const db = source || dbInstance;
  if (!db || !fs.existsSync(DB_PATH)) return null;
  fs.mkdirSync(BACKUP_DIR, { recursive: true });
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const backupPath = path.join(BACKUP_DIR, `proddil0-${reason}-${stamp}.db`);
  db.prepare('VACUUM INTO ?').run(backupPath);
  return backupPath;
}

export interface BackupInfo {
  name: string;
  size_bytes: number;
  created_at: string;
}

const BACKUP_NAME = /^proddil0-[a-z0-9-]+-\d{4}-\d{2}-\d{2}T[\d-]+Z\.db$/;

export function listDatabaseBackups(): BackupInfo[] {
  if (!fs.existsSync(BACKUP_DIR)) return [];
  return fs
    .readdirSync(BACKUP_DIR)
    .filter((name) => BACKUP_NAME.test(name))
    .map((name) => {
      const stat = fs.statSync(path.join(BACKUP_DIR, name));
      return { name, size_bytes: stat.size, created_at: stat.mtime.toISOString() };
    })
    .sort((a, b) => b.created_at.localeCompare(a.created_at));
}

export function resolveBackupPath(name: string): string | null {
  if (!BACKUP_NAME.test(name)) return null;
  const full = path.join(BACKUP_DIR, name);
  return fs.existsSync(full) ? full : null;
}

/** Keeps every manual and pre-change backup; prunes only the scheduled daily copies. */
export function pruneAutomaticBackups(keep = 14): void {
  const daily = listDatabaseBackups().filter((b) => b.name.startsWith('proddil0-daily-'));
  for (const old of daily.slice(keep)) fs.rmSync(path.join(BACKUP_DIR, old.name), { force: true });
}

/**
 * Replaces the live database with a backup. The current state is saved first, and
 * the backup must pass an integrity check before anything is touched.
 */
export async function restoreDatabaseBackup(name: string): Promise<{ safetyBackup: string }> {
  const source = resolveBackupPath(name);
  if (!source) throw Object.assign(new Error('Backup not found.'), { statusCode: 404 });

  const probe = new Database(source, { readonly: true });
  try {
    const check = probe.pragma('integrity_check', { simple: true });
    const hasOrders = probe.prepare(`SELECT 1 FROM sqlite_master WHERE type='table' AND name='orders'`).get();
    if (check !== 'ok' || !hasOrders) {
      throw Object.assign(new Error('This backup failed its integrity check and was not restored.'), { statusCode: 422 });
    }
  } finally {
    probe.close();
  }

  const safety = createDatabaseBackup('pre-restore');
  if (!safety) throw new Error('Could not save the current database before restoring.');

  dbInstance?.close();
  dbInstance = null;
  for (const suffix of ['-wal', '-shm']) fs.rmSync(`${DB_PATH}${suffix}`, { force: true });
  fs.copyFileSync(source, DB_PATH);
  await initDatabase();
  return { safetyBackup: path.basename(safety) };
}

const DEFAULT_BASIC_TERMS: LicenseTerms = {
  audio_streams_limit: 'Up to 100,000 monetized audio streams across DSPs (Spotify, Apple Music, Tidal, etc.)',
  distributed_copies_limit: 'Up to 5,000 distributed physical or digital sales copies',
  monetized_music_videos_limit: 'Up to 1 monetized music video',
  music_video_views_limit: 'Up to 100,000 monetized music video views',
  license_term_years: 'Five (5) years from the effective purchase date',
  producer_credit: 'Mandatory credit on all releases: "Produced by prod.dil0"',
  performance_rights: 'Non-exclusive live performance rights permitted (for-profit performances limited to non-broadcast venues unless renewed).',
  broadcasting_rights: 'Limited non-exclusive radio/streaming broadcast within the agreed distribution and stream thresholds.',
  publishing_splits: '50% Writer/Publisher Share retained by Producer (prod.dil0) and 50% allocated to Licensee for new lyrics/vocals.',
  royalty_obligations: 'Licensee accounts for standard mechanical and performance royalties via PRO registration reflecting the 50/50 split.',
  renewal_conditions: 'Upon reaching stream, copy, video view, or 5-year term limits, Licensee must renew or upgrade prior to continued commercial exploitation.',
  content_id_policy: 'No unauthorized Content ID, SoundExchange, or YouTube fingerprint registration of the instrumental or derivative song.',
  resale_prohibition: 'Strict prohibition on resale, sublicensing, or redistribution of the original instrumental.',
  stem_redistribution_prohibition: 'Trackout stems are licensed solely for mixing the New Song; redistribution or sampling of isolated stems is prohibited.',
  transfer_prohibition: 'License is personal to Licensee and non-transferable without written consent from prod.dil0.',
  ownership_clause: 'Producer retains full copyright and ownership of the underlying instrumental composition and master recording. Non-exclusive grant only.',
};

const DEFAULT_EXCLUSIVE_TERMS: LicenseTerms = {
  audio_streams_limit: 'Unlimited monetized audio streams',
  distributed_copies_limit: 'Unlimited physical and digital distributed copies',
  monetized_music_videos_limit: 'Unlimited monetized music videos',
  music_video_views_limit: 'Unlimited music video views',
  license_term_years: 'Perpetual exclusive commercial term subject to the explicit rights granted herein',
  producer_credit: 'Mandatory credit on all releases and liner notes: "Produced by prod.dil0"',
  performance_rights: 'Unlimited exclusive commercial live performance rights worldwide.',
  broadcasting_rights: 'Unlimited worldwide synchronization, television, radio, and digital broadcast rights for the New Song.',
  publishing_splits: '50% Producer publishing share (prod.dil0) / 50% Artist publishing share unless otherwise amended in writing.',
  royalty_obligations: 'Licensee and Producer share publishing royalties 50/50 through their respective PROs; Licensee retains 100% of master recording revenue from the New Song.',
  renewal_conditions: 'No renewal required; beat is permanently removed from public licensing upon verified exclusive checkout.',
  content_id_policy: 'Licensee may register the finalized vocal New Song in Content ID provided claims do not conflict with pre-existing non-exclusive licensees.',
  resale_prohibition: 'Licensee may not resell the standalone raw instrumental as a beat/loop pack.',
  stem_redistribution_prohibition: 'Individual isolated stems may not be sold or distributed as standalone samples.',
  transfer_prohibition: 'Exclusive rights apply solely to the named Licensee and approved master distribution partners.',
  ownership_clause: 'This Exclusive License grants exclusive commercial exploitation rights as explicitly enumerated herein and removes the beat from future sale; it does not constitute a silent blanket copyright assignment unless separately executed.',
  prior_leases_clause: 'All non-exclusive Basic Leases issued prior to this Exclusive License purchase remain valid under their original stream, copy, and term limits.',
};

const BASIC_CONTRACT_TEMPLATE = `PROD.DIL0 — BASIC LEASE AGREEMENT (NON-EXCLUSIVE)
Order Number: {{ORDER_NUMBER}}
Effective Date: {{EFFECTIVE_DATE}}
License Version: v{{LICENSE_VERSION}}

1. PARTIES
This Instrumental License Agreement ("Agreement") is entered into by and between prod.dil0 ("Producer") and {{CUSTOMER_NAME}} ({{CUSTOMER_EMAIL}}) ("Licensee").

2. INSTRUMENTAL WORK
Beat Title: {{BEAT_TITLE}} ({{BPM}} BPM, Key: {{MUSICAL_KEY}})
License Tier: {{LICENSE_NAME}} — USD {{PRICE_USD}}

3. GRANT OF LIMITED NON-EXCLUSIVE RIGHTS
Subject to full verified payment, Producer grants Licensee a limited, non-exclusive, non-transferable license to record vocals onto the Instrumental and commercially distribute the resulting New Song under these exact parameters:
- Audio Streams: {{AUDIO_STREAMS_LIMIT}}
- Distributed Copies: {{DISTRIBUTED_COPIES_LIMIT}}
- Music Videos: {{MONETIZED_MUSIC_VIDEOS_LIMIT}}
- Video Views: {{MUSIC_VIDEO_VIEWS_LIMIT}}
- License Term: {{LICENSE_TERM_YEARS}}

4. DELIVERABLES
Untagged MP3, Untagged WAV, Trackout Stems (ZIP), and executed PDF License Agreement.

5. RIGHTS, SPLITS & OBLIGATIONS
- Credit: {{PRODUCER_CREDIT}}
- Performance Rights: {{PERFORMANCE_RIGHTS}}
- Broadcasting Rights: {{BROADCASTING_RIGHTS}}
- Publishing Splits: {{PUBLISHING_SPLITS}}
- Royalty Obligations: {{ROYALTY_OBLIGATIONS}}
- Renewal Conditions: {{RENEWAL_CONDITIONS}}

6. PROHIBITIONS & OWNERSHIP
- Content ID: {{CONTENT_ID_POLICY}}
- Resale: {{RESALE_PROHIBITION}}
- Stems: {{STEM_REDISTRIBUTION_PROHIBITION}}
- Transfer: {{TRANSFER_PROHIBITION}}
- Ownership: {{OWNERSHIP_CLAUSE}}`;

const EXCLUSIVE_CONTRACT_TEMPLATE = `PROD.DIL0 — EXCLUSIVE INSTRUMENTAL LICENSE AGREEMENT
Order Number: {{ORDER_NUMBER}}
Effective Date: {{EFFECTIVE_DATE}}
License Version: v{{LICENSE_VERSION}}

1. PARTIES
This Exclusive Instrumental License Agreement ("Agreement") is entered into between prod.dil0 ("Producer") and {{CUSTOMER_NAME}} ({{CUSTOMER_EMAIL}}) ("Licensee").

2. INSTRUMENTAL WORK
Beat Title: {{BEAT_TITLE}} ({{BPM}} BPM, Key: {{MUSICAL_KEY}})
License Tier: {{LICENSE_NAME}} — USD {{PRICE_USD}}

3. EXCLUSIVE GRANT & STORE REMOVAL
Upon verified completion of payment, Producer removes the Instrumental from the public store and disables all future licensing. Rights granted:
- Audio Streams: {{AUDIO_STREAMS_LIMIT}}
- Distributed Copies: {{DISTRIBUTED_COPIES_LIMIT}}
- Music Videos: {{MONETIZED_MUSIC_VIDEOS_LIMIT}}
- Video Views: {{MUSIC_VIDEO_VIEWS_LIMIT}}
- Term: {{LICENSE_TERM_YEARS}}

4. DELIVERABLES
Untagged MP3, Untagged WAV, Full Trackout Stems (ZIP), and executed Exclusive PDF Agreement.

5. PUBLISHING, ROYALTIES & PRIOR LICENSES
- Credit: {{PRODUCER_CREDIT}}
- Performance Rights: {{PERFORMANCE_RIGHTS}}
- Broadcasting Rights: {{BROADCASTING_RIGHTS}}
- Publishing Splits: {{PUBLISHING_SPLITS}}
- Royalty Obligations: {{ROYALTY_OBLIGATIONS}}
- Content ID: {{CONTENT_ID_POLICY}}
- Prior Leases: {{PRIOR_LEASES_CLAUSE}}

6. OWNERSHIP & RESTRICTIONS
- Resale: {{RESALE_PROHIBITION}}
- Stems: {{STEM_REDISTRIBUTION_PROHIBITION}}
- Transfer: {{TRANSFER_PROHIBITION}}
- Ownership Scope: {{OWNERSHIP_CLAUSE}}`;

export async function initDatabase(): Promise<Database.Database> {
  fs.mkdirSync(path.dirname(DB_PATH), { recursive: true });
  const existingBeforeOpen = fs.existsSync(DB_PATH);

  const db = new Database(DB_PATH);
  db.pragma('journal_mode = WAL');
  db.pragma('foreign_keys = ON');
  db.pragma('busy_timeout = 5000');

  db.exec(`
    CREATE TABLE IF NOT EXISTS migrations (
      id INTEGER PRIMARY KEY,
      name TEXT NOT NULL UNIQUE,
      applied_at TEXT NOT NULL
    );
  `);

  const appliedRows = db.prepare('SELECT name FROM migrations').all() as Array<{ name: string }>;
  const applied = new Set(appliedRows.map((r) => r.name));

  const migrations: Array<{ name: string; sql: string }> = [
    {
      name: '001_initial_v2_schema',
      sql: `
        CREATE TABLE IF NOT EXISTS beats (
          id TEXT PRIMARY KEY,
          slug TEXT NOT NULL UNIQUE,
          title TEXT NOT NULL,
          bpm INTEGER NOT NULL,
          musical_key TEXT NOT NULL,
          genre TEXT NOT NULL,
          mood TEXT NOT NULL,
          tags_json TEXT NOT NULL DEFAULT '[]',
          description TEXT NOT NULL DEFAULT '',
          duration_sec INTEGER NOT NULL DEFAULT 150,
          cover_url TEXT NOT NULL,
          preview_audio_path TEXT NOT NULL DEFAULT '',
          private_mp3_path TEXT NOT NULL DEFAULT '',
          private_wav_path TEXT NOT NULL DEFAULT '',
          private_zip_path TEXT NOT NULL DEFAULT '',
          waveform_json TEXT NOT NULL DEFAULT '[]',
          status TEXT NOT NULL DEFAULT 'published',
          is_vault INTEGER NOT NULL DEFAULT 0,
          exclusive_order_id TEXT,
          exclusive_sold_at TEXT,
          deleted_at TEXT,
          archived_at TEXT,
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL
        );

        CREATE TABLE IF NOT EXISTS licenses (
          id TEXT PRIMARY KEY,
          slug TEXT NOT NULL UNIQUE,
          name TEXT NOT NULL,
          price_usd REAL NOT NULL,
          fixed_hosted_button_price_usd REAL NOT NULL,
          paypal_hosted_button_id TEXT NOT NULL,
          description TEXT NOT NULL,
          included_files_json TEXT NOT NULL,
          terms_json TEXT NOT NULL,
          contract_template TEXT NOT NULL,
          current_version INTEGER NOT NULL DEFAULT 1,
          updated_at TEXT NOT NULL
        );

        CREATE TABLE IF NOT EXISTS license_versions (
          id TEXT PRIMARY KEY,
          license_id TEXT NOT NULL REFERENCES licenses(id),
          version INTEGER NOT NULL,
          price_usd REAL NOT NULL,
          terms_json TEXT NOT NULL,
          contract_template TEXT NOT NULL,
          created_at TEXT NOT NULL
        );

        CREATE TABLE IF NOT EXISTS service_configs (
          id TEXT PRIMARY KEY,
          slug TEXT NOT NULL UNIQUE,
          name TEXT NOT NULL,
          price_usd REAL NOT NULL,
          fixed_hosted_button_price_usd REAL NOT NULL,
          paypal_hosted_button_id TEXT NOT NULL,
          description TEXT NOT NULL,
          turnaround_text TEXT NOT NULL,
          revisions_text TEXT NOT NULL,
          supported_formats_text TEXT NOT NULL,
          delivery_conditions_text TEXT NOT NULL,
          exclusivity_text TEXT NOT NULL DEFAULT '',
          publishing_terms_text TEXT NOT NULL DEFAULT '',
          updated_at TEXT NOT NULL
        );

        CREATE TABLE IF NOT EXISTS orders (
          id TEXT PRIMARY KEY,
          order_number TEXT NOT NULL UNIQUE,
          item_type TEXT NOT NULL,
          beat_id TEXT REFERENCES beats(id),
          license_id TEXT REFERENCES licenses(id),
          license_version_id TEXT REFERENCES license_versions(id),
          service_slug TEXT,
          customer_name TEXT NOT NULL,
          customer_email TEXT NOT NULL,
          subtotal_usd REAL NOT NULL,
          discount_usd REAL NOT NULL DEFAULT 0,
          tax_usd REAL NOT NULL DEFAULT 0,
          total_usd REAL NOT NULL,
          currency TEXT NOT NULL DEFAULT 'USD',
          payment_method TEXT NOT NULL DEFAULT 'paypal',
          payment_status TEXT NOT NULL DEFAULT 'pending',
          paypal_order_id TEXT,
          paypal_capture_id TEXT,
          paypal_hosted_button_id TEXT,
          accepted_terms_at TEXT,
          accepted_terms_snapshot_json TEXT,
          is_demo INTEGER NOT NULL DEFAULT 0,
          created_at TEXT NOT NULL,
          paid_at TEXT,
          updated_at TEXT NOT NULL
        );

        CREATE TABLE IF NOT EXISTS order_items (
          id TEXT PRIMARY KEY,
          order_id TEXT NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
          item_type TEXT NOT NULL,
          item_ref_id TEXT NOT NULL,
          title TEXT NOT NULL,
          subtitle TEXT NOT NULL,
          unit_price_usd REAL NOT NULL,
          quantity INTEGER NOT NULL DEFAULT 1,
          total_usd REAL NOT NULL,
          metadata_json TEXT NOT NULL DEFAULT '{}'
        );

        CREATE TABLE IF NOT EXISTS payment_transactions (
          id TEXT PRIMARY KEY,
          order_id TEXT NOT NULL REFERENCES orders(id),
          provider TEXT NOT NULL,
          transaction_id TEXT NOT NULL UNIQUE,
          event_type TEXT NOT NULL,
          amount_usd REAL NOT NULL,
          currency TEXT NOT NULL,
          status TEXT NOT NULL,
          merchant_id TEXT NOT NULL DEFAULT '',
          raw_payload_json TEXT NOT NULL,
          verified_at TEXT NOT NULL,
          created_at TEXT NOT NULL
        );

        CREATE TABLE IF NOT EXISTS exclusive_reservations (
          id TEXT PRIMARY KEY,
          beat_id TEXT NOT NULL REFERENCES beats(id),
          order_id TEXT NOT NULL REFERENCES orders(id),
          session_token TEXT NOT NULL,
          status TEXT NOT NULL DEFAULT 'active',
          expires_at TEXT NOT NULL,
          created_at TEXT NOT NULL
        );

        CREATE INDEX IF NOT EXISTS idx_exclusive_res_beat_status ON exclusive_reservations(beat_id, status, expires_at);

        CREATE TABLE IF NOT EXISTS download_entitlements (
          id TEXT PRIMARY KEY,
          order_id TEXT NOT NULL REFERENCES orders(id),
          beat_id TEXT NOT NULL REFERENCES beats(id),
          customer_email TEXT NOT NULL,
          token TEXT NOT NULL UNIQUE,
          mp3_allowed INTEGER NOT NULL DEFAULT 1,
          wav_allowed INTEGER NOT NULL DEFAULT 1,
          zip_allowed INTEGER NOT NULL DEFAULT 1,
          expires_at TEXT NOT NULL,
          download_count INTEGER NOT NULL DEFAULT 0,
          max_downloads INTEGER NOT NULL DEFAULT 25,
          revoked INTEGER NOT NULL DEFAULT 0,
          created_at TEXT NOT NULL
        );

        CREATE TABLE IF NOT EXISTS receipts (
          id TEXT PRIMARY KEY,
          receipt_number TEXT NOT NULL UNIQUE,
          order_id TEXT NOT NULL UNIQUE REFERENCES orders(id),
          issued_at TEXT NOT NULL,
          snapshot_json TEXT NOT NULL
        );

        CREATE TABLE IF NOT EXISTS service_projects (
          id TEXT PRIMARY KEY,
          order_id TEXT NOT NULL UNIQUE REFERENCES orders(id),
          service_slug TEXT NOT NULL,
          status TEXT NOT NULL DEFAULT 'Awaiting Payment',
          artist_name TEXT NOT NULL,
          email TEXT NOT NULL,
          song_title TEXT NOT NULL DEFAULT '',
          preferred_genre TEXT NOT NULL DEFAULT '',
          artist_inspiration TEXT NOT NULL DEFAULT '',
          reference_tracks TEXT NOT NULL DEFAULT '',
          preferred_bpm TEXT NOT NULL DEFAULT '',
          preferred_key TEXT NOT NULL DEFAULT '',
          mood TEXT NOT NULL DEFAULT '',
          creative_direction TEXT NOT NULL DEFAULT '',
          additional_notes TEXT NOT NULL DEFAULT '',
          admin_notes TEXT NOT NULL DEFAULT '',
          completed_deliverable_path TEXT,
          completed_license_notes TEXT NOT NULL DEFAULT '',
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL
        );

        CREATE TABLE IF NOT EXISTS customer_uploads (
          id TEXT PRIMARY KEY,
          service_project_id TEXT NOT NULL REFERENCES service_projects(id),
          order_id TEXT NOT NULL REFERENCES orders(id),
          file_role TEXT NOT NULL,
          original_filename TEXT NOT NULL,
          stored_path TEXT NOT NULL,
          mime_type TEXT NOT NULL,
          size_bytes INTEGER NOT NULL,
          uploaded_by TEXT NOT NULL DEFAULT 'customer',
          created_at TEXT NOT NULL
        );

        CREATE TABLE IF NOT EXISTS email_delivery_logs (
          id TEXT PRIMARY KEY,
          order_id TEXT,
          service_project_id TEXT,
          event_type TEXT NOT NULL,
          recipient_email TEXT NOT NULL,
          subject TEXT NOT NULL,
          provider TEXT NOT NULL,
          status TEXT NOT NULL,
          attempt_count INTEGER NOT NULL DEFAULT 1,
          error_message TEXT,
          html_preview TEXT NOT NULL,
          text_preview TEXT NOT NULL,
          dedupe_key TEXT NOT NULL UNIQUE,
          created_at TEXT NOT NULL,
          sent_at TEXT
        );

        CREATE TABLE IF NOT EXISTS admin_audit_logs (
          id TEXT PRIMARY KEY,
          action TEXT NOT NULL,
          entity_type TEXT NOT NULL,
          entity_id TEXT NOT NULL,
          details_json TEXT NOT NULL DEFAULT '{}',
          actor TEXT NOT NULL DEFAULT 'admin',
          ip_address TEXT NOT NULL DEFAULT '',
          created_at TEXT NOT NULL
        );

        CREATE TABLE IF NOT EXISTS webhook_events (
          id TEXT PRIMARY KEY,
          provider TEXT NOT NULL,
          event_id TEXT NOT NULL UNIQUE,
          event_type TEXT NOT NULL,
          verified INTEGER NOT NULL DEFAULT 0,
          status TEXT NOT NULL,
          payload_json TEXT NOT NULL,
          processed_at TEXT,
          created_at TEXT NOT NULL
        );

        CREATE TABLE IF NOT EXISTS site_settings (
          key TEXT PRIMARY KEY,
          value_json TEXT NOT NULL,
          updated_at TEXT NOT NULL
        );
      `,
    },
    {
      name: '002_site_visitors_analytics',
      sql: `
        CREATE TABLE IF NOT EXISTS site_visitors (
          session_id TEXT PRIMARY KEY,
          country_code TEXT NOT NULL DEFAULT 'XX',
          country_name TEXT NOT NULL DEFAULT 'Unknown',
          city TEXT NOT NULL DEFAULT '',
          region TEXT NOT NULL DEFAULT '',
          latitude REAL,
          longitude REAL,
          page_path TEXT NOT NULL DEFAULT '/',
          referrer TEXT NOT NULL DEFAULT '',
          device_type TEXT NOT NULL DEFAULT 'desktop',
          ip_hash TEXT NOT NULL DEFAULT '',
          visit_count INTEGER NOT NULL DEFAULT 1,
          first_seen_at TEXT NOT NULL,
          last_seen_at TEXT NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_site_visitors_last_seen ON site_visitors(last_seen_at DESC);
      `,
    },
    {
      name: '003_platform_v3',
      sql: `
        ALTER TABLE beats ADD COLUMN featured INTEGER NOT NULL DEFAULT 0;
        ALTER TABLE beats ADD COLUMN release_at TEXT;
        ALTER TABLE beats ADD COLUMN play_count INTEGER NOT NULL DEFAULT 0;
        ALTER TABLE beats ADD COLUMN waveform_source TEXT NOT NULL DEFAULT '';

        ALTER TABLE orders ADD COLUMN refunded_usd REAL NOT NULL DEFAULT 0;
        ALTER TABLE orders ADD COLUMN discount_code TEXT;
        ALTER TABLE orders ADD COLUMN review_reason TEXT;
        ALTER TABLE orders ADD COLUMN customer_reported_tx TEXT;
        ALTER TABLE orders ADD COLUMN customer_reported_at TEXT;
        ALTER TABLE orders ADD COLUMN session_token TEXT;

        ALTER TABLE webhook_events ADD COLUMN error_message TEXT;
        ALTER TABLE webhook_events ADD COLUMN attempts INTEGER NOT NULL DEFAULT 1;

        ALTER TABLE email_delivery_logs ADD COLUMN next_attempt_at TEXT;

        CREATE TABLE play_events (
          id TEXT PRIMARY KEY,
          beat_id TEXT NOT NULL REFERENCES beats(id) ON DELETE CASCADE,
          session_id TEXT NOT NULL,
          created_at TEXT NOT NULL
        );
        CREATE INDEX idx_play_events_beat ON play_events(beat_id, created_at);
        CREATE INDEX idx_play_events_session ON play_events(session_id, beat_id, created_at);

        CREATE TABLE discount_codes (
          id TEXT PRIMARY KEY,
          code TEXT NOT NULL UNIQUE,
          kind TEXT NOT NULL,
          amount REAL NOT NULL,
          applies_to TEXT NOT NULL DEFAULT 'all',
          max_uses INTEGER,
          used_count INTEGER NOT NULL DEFAULT 0,
          expires_at TEXT,
          active INTEGER NOT NULL DEFAULT 1,
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL
        );

        CREATE TABLE vaults (
          id TEXT PRIMARY KEY,
          token TEXT NOT NULL UNIQUE,
          title TEXT NOT NULL,
          recipient_name TEXT NOT NULL DEFAULT '',
          message TEXT NOT NULL DEFAULT '',
          password_hash TEXT,
          allow_download INTEGER NOT NULL DEFAULT 0,
          stream_source TEXT NOT NULL DEFAULT 'preview',
          expires_at TEXT,
          revoked_at TEXT,
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL
        );
        CREATE TABLE vault_items (
          vault_id TEXT NOT NULL REFERENCES vaults(id) ON DELETE CASCADE,
          beat_id TEXT NOT NULL REFERENCES beats(id) ON DELETE CASCADE,
          position INTEGER NOT NULL DEFAULT 0,
          PRIMARY KEY (vault_id, beat_id)
        );
        CREATE TABLE vault_events (
          id TEXT PRIMARY KEY,
          vault_id TEXT NOT NULL REFERENCES vaults(id) ON DELETE CASCADE,
          event_type TEXT NOT NULL,
          beat_id TEXT,
          visitor_key TEXT NOT NULL DEFAULT '',
          created_at TEXT NOT NULL
        );
        CREATE INDEX idx_vault_events_vault ON vault_events(vault_id, created_at);

        CREATE INDEX IF NOT EXISTS idx_beats_status ON beats(status, is_vault, created_at DESC);
        CREATE INDEX IF NOT EXISTS idx_orders_email ON orders(customer_email);
        CREATE INDEX IF NOT EXISTS idx_orders_status ON orders(payment_status, created_at DESC);
        CREATE INDEX IF NOT EXISTS idx_orders_paypal ON orders(paypal_order_id);
        CREATE INDEX IF NOT EXISTS idx_orders_capture ON orders(paypal_capture_id);
        CREATE INDEX IF NOT EXISTS idx_tx_order ON payment_transactions(order_id);
        CREATE INDEX IF NOT EXISTS idx_entitlements_order ON download_entitlements(order_id, revoked);
        CREATE INDEX IF NOT EXISTS idx_uploads_project ON customer_uploads(service_project_id);
        CREATE INDEX IF NOT EXISTS idx_email_status ON email_delivery_logs(status, next_attempt_at);
        CREATE INDEX IF NOT EXISTS idx_visitors_first_seen ON site_visitors(first_seen_at);
      `,
    },
    {
      // One order can hold several beats, each with its own license, agreed terms and share of the total.
      name: '004_cart_orders',
      sql: `
        ALTER TABLE order_items ADD COLUMN license_id TEXT REFERENCES licenses(id);
        ALTER TABLE order_items ADD COLUMN license_slug TEXT;
        ALTER TABLE order_items ADD COLUMN terms_snapshot_json TEXT;
        ALTER TABLE order_items ADD COLUMN paid_usd REAL NOT NULL DEFAULT 0;
        ALTER TABLE discount_codes ADD COLUMN min_subtotal_usd REAL NOT NULL DEFAULT 0;

        INSERT INTO order_items (id, order_id, item_type, item_ref_id, title, subtitle, unit_price_usd, quantity, total_usd)
          SELECT 'item_' || o.id, o.id, 'beat_license', o.beat_id, COALESCE(b.title, 'Beat'), COALESCE(l.name, 'Beat License'), o.subtotal_usd, 1, o.subtotal_usd
          FROM orders o LEFT JOIN beats b ON b.id = o.beat_id LEFT JOIN licenses l ON l.id = o.license_id
          WHERE o.beat_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM order_items i WHERE i.order_id = o.id);

        UPDATE order_items SET
          license_id = (SELECT o.license_id FROM orders o WHERE o.id = order_items.order_id),
          license_slug = (SELECT l.slug FROM orders o JOIN licenses l ON l.id = o.license_id WHERE o.id = order_items.order_id),
          terms_snapshot_json = (SELECT o.accepted_terms_snapshot_json FROM orders o WHERE o.id = order_items.order_id),
          paid_usd = (SELECT o.total_usd FROM orders o WHERE o.id = order_items.order_id);

        CREATE INDEX idx_order_items_order ON order_items(order_id);
        CREATE INDEX idx_order_items_ref ON order_items(item_ref_id);
      `,
    },
  ];

  const pending = migrations.filter((m) => !applied.has(m.name));
  if (pending.length > 0 && existingBeforeOpen) {
    createDatabaseBackup('pre-migration', db);
  }

  for (const m of pending) {
    const run = db.transaction(() => {
      db.exec(m.sql);
      db.prepare('INSERT INTO migrations (name, applied_at) VALUES (?, ?)').run(
        m.name,
        new Date().toISOString(),
      );
    });
    run();
  }

  // Upgrade existing databases away from removed abstract/robotic images
  const oldToNewImageMap: Array<[string, string]> = [
    ['/src/assets/images/hero_obsidian_bust_1797449493196.jpg', '/src/assets/images/studio_hero_producer_1797542037099.jpg'],
    ['/src/assets/images/studio_laptop_dil0_1797449492727.jpg', '/src/assets/images/studio_about_session_1797542037781.jpg'],
    ['/src/assets/images/vault_industrial_gate_1797449494684.jpg', '/src/assets/images/studio_vault_hardware_1797542038465.jpg'],
    ['/src/assets/images/cover_2093_monolith_1797449494302.jpg', '/src/assets/images/cover_emerald_nocturne_1797542038552.jpg'],
    ['/src/assets/images/cover_afterlyfe_chrome_1797449495057.jpg', '/src/assets/images/cover_velvet_session_1797542038297.jpg'],
    ['/src/assets/images/cover_adl_cyber_1797449495737.jpg', '/src/assets/images/studio_hero_producer_1797542037099.jpg'],
  ];
  for (const [oldUrl, newUrl] of oldToNewImageMap) {
    db.prepare(`UPDATE beats SET cover_url = ? WHERE cover_url = ?`).run(newUrl, oldUrl);
    db.prepare(`UPDATE site_settings SET value_json = ? WHERE value_json = ?`).run(
      JSON.stringify(newUrl),
      JSON.stringify(oldUrl),
    );
  }

  await seedInitialData(db, existingBeforeOpen);
  await refreshMissingWaveforms(db);
  dbInstance = db;
  return db;
}

/**
 * Earlier versions stored a waveform derived from a hash of the slug and a
 * hard-coded duration. Replace both with values measured from the actual preview.
 */
async function refreshMissingWaveforms(db: Database.Database): Promise<void> {
  const rows = db
    .prepare(`SELECT id, preview_audio_path FROM beats WHERE waveform_source != 'audio' AND preview_audio_path != ''`)
    .all() as Array<{ id: string; preview_audio_path: string }>;
  for (const row of rows) {
    try {
      const analysis = await analyzeAudioFile(resolveConfinedPath(PRIVATE_BEATS_DIR, row.preview_audio_path));
      db.prepare(`UPDATE beats SET waveform_json = ?, duration_sec = ?, waveform_source = 'audio' WHERE id = ?`).run(
        JSON.stringify(analysis.peaks),
        Math.round(analysis.durationSec),
        row.id,
      );
    } catch (err) {
      // The file is missing or unreadable. Keep the row usable but do not show an invented waveform.
      db.prepare(`UPDATE beats SET waveform_json = '[]', waveform_source = 'unreadable' WHERE id = ?`).run(row.id);
      console.warn(`[prod.dil0] Could not analyse the preview for ${row.id}: ${(err as Error).message}`);
    }
  }
}

const DEFAULTS_VERSION = '4';
const DEMO_COVERS: Record<string, string> = {
  'emerald-nocturne': '/photos/cover-emerald-nocturne-1200.webp',
  'velvet-session-99': '/photos/cover-velvet-session-1200.webp',
  'after-hours-fader': '/photos/cover-after-hours-1200.webp',
  'midnight-session': '/photos/cover-midnight-session-1200.webp',
  'rose-static': '/photos/cover-rose-static-1200.webp',
  'studer-reel-01': '/photos/cover-studer-reel-1200.webp',
};

/** Version 2 showed notes meant for the administrator on public pages. Only untouched texts are replaced. */
const SERVICE_TEXT_FIXES: Array<[string, string]> = [
  [
    'Precision industrial vocal mixing and club-grade mastering tailored for dark trap, experimental hip-hop, and futuristic electronic vocals.',
    'Vocal mixing and mastering for trap, rage and experimental hip-hop. Send your stems and a reference, get back a finished master.',
  ],
  [
    'Configured per project schedule after stem verification (editable in Admin Settings)',
    'Agreed with you once your files are checked.',
  ],
  [
    'Includes structured revision rounds as specified by producer policy',
    'Revision rounds are agreed when work starts.',
  ],
  [
    'Bespoke instrumental crafted from the ground up to your tempo, key, mood, and sonic references — never recycled or previously leased.',
    'An instrumental written for you from a blank session, to your tempo, key, mood and references. Never leased before.',
  ],
  [
    'Project timeline confirmed upon intake review (editable in Admin Settings)',
    'Agreed with you after your brief is reviewed.',
  ],
  [
    'Includes arrangement & mix refinement rounds configured by producer',
    'Arrangement and mix revisions are agreed when work starts.',
  ],
];

/**
 * A storefront whose settings were never edited in the admin receives the new
 * default look. As soon as an administrator has saved settings once, their theme
 * and copy are left exactly as they are.
 */
function adoptNewDefaultsIfUntouched(db: Database.Database, defaults: Record<string, unknown>): void {
  const seen = db.prepare(`SELECT value_json FROM site_settings WHERE key = 'defaults_version'`).get() as { value_json: string } | undefined;
  if (seen?.value_json === `"${DEFAULTS_VERSION}"`) return;
  const now = new Date().toISOString();
  const customised = db
    .prepare(`SELECT 1 FROM admin_audit_logs WHERE action IN ('SITE_SETTINGS_UPDATED', 'SITE_IMAGE_UPLOADED') LIMIT 1`)
    .get();
  if (!customised) {
    // Demo tracks still carrying a cover that came with the store get the current one; edited or real beats do not.
    const demoRows = db
      .prepare(`SELECT id, slug, private_wav_path FROM beats WHERE cover_url LIKE '/src/assets/images/%' OR cover_url LIKE '/art/%'`)
      .all() as Array<{ id: string; slug: string; private_wav_path: string }>;
    for (const row of demoRows) {
      if (DEMO_COVERS[row.slug] && isGeneratedAssetPath(row.private_wav_path)) {
        db.prepare(`UPDATE beats SET cover_url = ? WHERE id = ?`).run(DEMO_COVERS[row.slug], row.id);
      }
    }

    const keepOwn = new Set(['support_email', 'admin_notification_email', 'email_from', 'email_provider']);
    const write = db.prepare(`INSERT OR REPLACE INTO site_settings (key, value_json, updated_at) VALUES (?, ?, ?)`);
    for (const [key, value] of Object.entries(defaults)) {
      if (!keepOwn.has(key) && (key === 'hero_image_url' || !key.endsWith('_url'))) write.run(key, JSON.stringify(value), now);
    }
  }
  for (const [before, after] of SERVICE_TEXT_FIXES) {
    for (const column of ['description', 'turnaround_text', 'revisions_text']) {
      db.prepare(`UPDATE service_configs SET ${column} = ? WHERE ${column} = ?`).run(after, before);
    }
  }
  db.prepare(`INSERT OR REPLACE INTO site_settings (key, value_json, updated_at) VALUES ('defaults_version', ?, ?)`).run(JSON.stringify(DEFAULTS_VERSION), now);
}

async function seedInitialData(db: Database.Database, existingDatabase: boolean): Promise<void> {
  const now = new Date().toISOString();

  // 1. Seed Licenses (idempotent)
  const licenseCount = (db.prepare('SELECT COUNT(*) as c FROM licenses').get() as { c: number }).c;
  if (licenseCount === 0) {
    const basicId = 'lic_basic_lease';
    const exclusiveId = 'lic_exclusive_lease';

    db.prepare(
      `INSERT INTO licenses (id, slug, name, price_usd, fixed_hosted_button_price_usd, paypal_hosted_button_id, description, included_files_json, terms_json, contract_template, current_version, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(
      basicId,
      'basic_lease',
      'Basic Lease',
      49.99,
      49.99,
      'PZJ83EHPPB5LN',
      'Limited non-exclusive instrumental license including untagged MP3, untagged WAV, full trackout stems ZIP, and PDF license agreement.',
      JSON.stringify([
        'High-quality untagged MP3',
        'High-quality untagged WAV',
        'Trackout stems in ZIP format',
        'Professional PDF license agreement',
        'Secure temporary digital downloads',
      ]),
      JSON.stringify(DEFAULT_BASIC_TERMS),
      BASIC_CONTRACT_TEMPLATE,
      1,
      now,
    );

    db.prepare(
      `INSERT INTO license_versions (id, license_id, version, price_usd, terms_json, contract_template, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
    ).run('licv_basic_1', basicId, 1, 49.99, JSON.stringify(DEFAULT_BASIC_TERMS), BASIC_CONTRACT_TEMPLATE, now);

    db.prepare(
      `INSERT INTO licenses (id, slug, name, price_usd, fixed_hosted_button_price_usd, paypal_hosted_button_id, description, included_files_json, terms_json, contract_template, current_version, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(
      exclusiveId,
      'exclusive_lease',
      'Exclusive Lease',
      299.99,
      299.99,
      'QB2KMZ75PUNU6',
      'Exclusive commercial instrumental license with immediate store removal, unlimited distribution & streaming rights, untagged WAV/MP3, full trackout ZIP, and signed PDF agreement.',
      JSON.stringify([
        'Untagged MP3 master',
        'Untagged WAV master',
        'Full trackout stems ZIP',
        'Exclusive PDF license agreement',
        'Automatic public store removal',
      ]),
      JSON.stringify(DEFAULT_EXCLUSIVE_TERMS),
      EXCLUSIVE_CONTRACT_TEMPLATE,
      1,
      now,
    );

    db.prepare(
      `INSERT INTO license_versions (id, license_id, version, price_usd, terms_json, contract_template, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
    ).run(
      'licv_exclusive_1',
      exclusiveId,
      1,
      299.99,
      JSON.stringify(DEFAULT_EXCLUSIVE_TERMS),
      EXCLUSIVE_CONTRACT_TEMPLATE,
      now,
    );
  }

  // 2. Seed Services (idempotent)
  const svcCount = (db.prepare('SELECT COUNT(*) as c FROM service_configs').get() as { c: number }).c;
  if (svcCount === 0) {
    db.prepare(
      `INSERT INTO service_configs (id, slug, name, price_usd, fixed_hosted_button_price_usd, paypal_hosted_button_id, description, turnaround_text, revisions_text, supported_formats_text, delivery_conditions_text, exclusivity_text, publishing_terms_text, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(
      'svc_mix_master',
      'mix_master',
      'Mix & Master Service',
      69.99,
      69.99,
      'QY6K8NED58S4J',
      'Vocal mixing and mastering for trap, rage and experimental hip-hop. Send your stems and a reference, get back a finished master.',
      'Agreed with you once your files are checked.',
      'Revision rounds are agreed when work starts.',
      '24-bit WAV vocal stems, instrumental WAV/MP3, ZIP stem archives, and reference tracks (up to 150 MB per file)',
      'Delivered via private download portal as stereo 24-bit WAV + 320kbps MP3 masters upon completion.',
      '100% of your vocal recording and song master remains yours; service fee covers engineering.',
      'No extra publishing claimed on Mix & Master engineering orders.',
      now,
    );

    db.prepare(
      `INSERT INTO service_configs (id, slug, name, price_usd, fixed_hosted_button_price_usd, paypal_hosted_button_id, description, turnaround_text, revisions_text, supported_formats_text, delivery_conditions_text, exclusivity_text, publishing_terms_text, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(
      'svc_custom_beat',
      'custom_beat',
      'Custom Beat Lease',
      399.0,
      399.0,
      '2Z9VQHNBSGEG8',
      'An instrumental written for you from a blank session, to your tempo, key, mood and references. Never leased before.',
      'Agreed with you after your brief is reviewed.',
      'Arrangement and mix revisions are agreed when work starts.',
      'Optional reference MP3/WAV links or audio uploads plus detailed creative direction brief',
      'Order confirmation issued immediately; final untagged MP3, WAV, trackout stems ZIP, and executed license agreement delivered after production completion.',
      'Custom Exclusive Lease rights (never resold to other artists); copyright scope defined explicitly in final license agreement.',
      'Standard 50/50 producer/artist publishing split unless amended in writing.',
      now,
    );
  }

  // 3. Seed Catalog Beats (only if beats table is completely empty)
  const beatCount = (db.prepare('SELECT COUNT(*) as c FROM beats').get() as { c: number }).c;
  if (beatCount === 0 && !existingDatabase && process.env.SEED_DEMO_CATALOG !== 'false') {
    // Demonstration catalog for a brand-new install. Every audio file is generated by
    // code (see scripts/render-demo-audio.py), so production refuses to sell them.
    const seedDefinitions = [
      {
        id: 'beat_obsidian_protocol',
        slug: 'emerald-nocturne',
        title: 'EMERALD NOCTURNE',
        bpm: 142,
        musical_key: 'F# Minor',
        genre: 'Dark Trap',
        mood: 'Nocturnal · Heavy',
        tags: ['808', 'dark', 'late-night'],
        description: 'Slow-attack pads over a saturated 808 that slides between the kicks. Room left in the middle for a low vocal.',
        cover_url: DEMO_COVERS['emerald-nocturne'],
        featured: 1,
        rootMidi: 42,
        seed: 1,
      },
      {
        id: 'beat_ferrofluid_99',
        slug: 'velvet-session-99',
        title: 'VELVET SESSION 99',
        bpm: 138,
        musical_key: 'C Minor',
        genre: 'Experimental Hip-Hop',
        mood: 'Warm · Unstable',
        tags: ['experimental', 'swing', 'detuned'],
        description: 'Detuned keys on a swung grid. The drums sit slightly behind so the vocal can push.',
        cover_url: DEMO_COVERS['velvet-session-99'],
        featured: 0,
        rootMidi: 36,
        seed: 2,
      },
      {
        id: 'beat_crimson_chamber',
        slug: 'after-hours-fader',
        title: 'AFTER HOURS FADER',
        bpm: 148,
        musical_key: 'D Minor',
        genre: 'Rage',
        mood: 'Aggressive · Raw',
        tags: ['rage', 'synth', 'hard'],
        description: 'Clipped synth lead, fast hats and a kick that never leaves the front. Built for short, loud verses.',
        cover_url: DEMO_COVERS['after-hours-fader'],
        featured: 0,
        rootMidi: 38,
        seed: 3,
      },
      {
        id: 'beat_midnight_poolside',
        slug: 'midnight-session',
        title: 'MIDNIGHT SESSION',
        bpm: 132,
        musical_key: 'A Minor',
        genre: 'Ambient Trap',
        mood: 'Atmospheric · Intimate',
        tags: ['ambient', 'minimal', 'melodic'],
        description: 'Wide pads and a half-time pocket. Drums stay out of the way for the first eight bars.',
        cover_url: DEMO_COVERS['midnight-session'],
        featured: 0,
        rootMidi: 45,
        seed: 4,
      },
      {
        id: 'beat_titanium_veil',
        slug: 'rose-static',
        title: 'ROSE STATIC',
        bpm: 140,
        musical_key: 'G Minor',
        genre: 'Melodic Trap',
        mood: 'Moody · Melodic',
        tags: ['melodic', 'bells', 'minimal'],
        description: 'Bell melody with a long tail and a weighted sub. Hook-first arrangement.',
        cover_url: DEMO_COVERS['rose-static'],
        featured: 0,
        rootMidi: 43,
        seed: 5,
      },
      {
        id: 'beat_subterranean_vault_01',
        slug: 'studer-reel-01',
        title: 'STUDER REEL 01',
        bpm: 144,
        musical_key: 'E Minor',
        genre: 'Dark Trap',
        mood: 'Industrial · Cold',
        tags: ['industrial', 'metallic', '808'],
        description: 'Metallic percussion and a distorted low end, arranged in hard cuts.',
        cover_url: DEMO_COVERS['studer-reel-01'],
        featured: 0,
        rootMidi: 40,
        seed: 6,
      },
    ];

    const files = await ensureSeededBeatFiles(seedDefinitions);
    const insertStmt = db.prepare(
      `INSERT INTO beats (id, slug, title, bpm, musical_key, genre, mood, tags_json, description, duration_sec, cover_url, preview_audio_path, private_mp3_path, private_wav_path, private_zip_path, waveform_json, waveform_source, status, featured, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'audio', 'published', ?, ?, ?)`,
    );

    for (const b of seedDefinitions) {
      const f = files[b.id];
      const analysis = await analyzeAudioFile(path.join(PRIVATE_BEATS_DIR, f.previewPath));
      insertStmt.run(
        b.id,
        b.slug,
        b.title,
        b.bpm,
        b.musical_key,
        b.genre,
        b.mood,
        JSON.stringify(b.tags),
        b.description,
        Math.round(analysis.durationSec),
        b.cover_url,
        f.previewPath,
        f.mp3Path,
        f.wavPath,
        f.zipPath,
        JSON.stringify(analysis.peaks),
        b.featured,
        now,
        now,
      );
    }
  }

  // 4. Seed Default Site Settings (Full Shopify-Style Storefront Controls)
  const { id: presetId, label: _label, ...presetColors } = THEME_PRESETS.find((p) => p.id === 'forest_emerald')!;
  const defaultSettings: Record<string, unknown> = {
    theme_preset: presetId,
    ...presetColors,
    font_style: 'editorial',
    border_radius_style: 'soft',
    motion_style: 'fluid',

    announcement_enabled: 'true',
    announcement_text: 'Untagged MP3, WAV and stems unlock as soon as your payment is confirmed.',
    announcement_link_label: 'Browse beats',
    brand_name: 'prod.dil0',
    tagline: 'Beats, licensing and mixing',
    nav_catalog_label: 'Catalog',
    nav_licenses_label: 'Licenses',
    nav_services_label: 'Services',
    nav_orders_label: 'Orders',
    nav_cta_label: 'Browse beats',

    hero_kicker: 'Available for licensing',
    hero_headline: 'Futuristic Underground',
    hero_subheadline:
      'Dark trap, rage and ambient beats from a late-night studio. Lease one for your next release, or take the exclusive and it leaves the store.',
    hero_primary_cta: 'Browse the vault',
    hero_secondary_cta: 'Custom production',
    hero_image_url: '/photos/console-1200.webp',
    hero_stat_1_title: 'MP3, WAV and stems',
    hero_stat_1_sub: 'in every beat license',
    hero_stat_2_title: 'Exclusive means gone',
    hero_stat_2_sub: 'the beat leaves the store',
    hero_stat_3_title: 'Straight to the producer',
    hero_stat_3_sub: 'no marketplace in between',

    show_catalog_section: 'true',
    catalog_kicker: '',
    catalog_headline: 'Latest drops',
    catalog_search_placeholder: 'Title, mood, key, tag',
    catalog_empty_text: 'Nothing here with that combination. Try a wider tempo or another genre.',
    basic_button_prefix: 'Basic',
    exclusive_button_prefix: 'Exclusive',

    show_licenses_section: 'true',
    licenses_kicker: '',
    licenses_headline: 'Two ways to license a beat',
    basic_badge_text: 'Non-exclusive',
    exclusive_badge_text: 'Exclusive, removed from the store',

    show_services_section: 'true',
    services_kicker: '',
    services_headline: 'Work with me',
    services_link_label: 'All service details',
    services_cta_label: 'Start a brief',
    services_page_kicker: '',
    services_page_headline: 'Mixing, mastering and custom beats',
    services_page_intro:
      'Send the brief, pay, then upload your files. Every stage is tracked on your order page until the finished files are delivered.',

    show_about_section: 'true',
    about_headline: 'One producer, start to finish',
    about_text:
      'Every beat here is written, mixed and licensed by me. There is no marketplace in between. If you have a question about a track, a license or an idea for a custom beat, write to me and I will answer it myself.',

    footer_copyright_text: 'All instrumentals are owned by prod.dil0 and licensed, not sold.',
    footer_orders_label: 'Find an order',
    footer_services_label: 'Services',
    support_email: process.env.SUPPORT_EMAIL || 'support@proddil0.com',
    instagram_url: '',
    youtube_url: '',
    telegram_url: '',
    beatstars_url: '',
    spotify_url: '',
    soundcloud_url: '',
    discord_url: '',
    admin_notification_email: process.env.ADMIN_NOTIFICATION_EMAIL || '',
    email_from: process.env.EMAIL_FROM || 'prod.dil0 <orders@proddil0.com>',
    email_provider: process.env.EMAIL_PROVIDER || 'resend',
  };

  adoptNewDefaultsIfUntouched(db, defaultSettings);

  const upsertSetting = db.prepare(
    `INSERT OR IGNORE INTO site_settings (key, value_json, updated_at) VALUES (?, ?, ?)`,
  );
  for (const [k, v] of Object.entries(defaultSettings)) {
    upsertSetting.run(k, JSON.stringify(v), now);
  }
}

function nextSequence(db: Database.Database, table: 'orders' | 'receipts', column: string, prefix: string): string {
  // MAX instead of COUNT: a count would reissue an existing number if a row were ever removed.
  const row = db
    .prepare(`SELECT MAX(CAST(substr(${column}, ?) AS INTEGER)) AS n FROM ${table} WHERE ${column} LIKE ?`)
    .get(prefix.length + 1, `${prefix}%`) as { n: number | null };
  return `${prefix}${String((row.n || 0) + 1).padStart(6, '0')}`;
}

export function generateOrderNumber(db: Database.Database): string {
  return nextSequence(db, 'orders', 'order_number', `DIL0-${new Date().getFullYear()}-`);
}

export function generateReceiptNumber(db: Database.Database): string {
  return nextSequence(db, 'receipts', 'receipt_number', `RCPT-${new Date().getFullYear()}-`);
}

export function logAdminAudit(
  db: Database.Database,
  action: string,
  entityType: string,
  entityId: string,
  details: Record<string, unknown>,
  ipAddress = '',
): void {
  db.prepare(
    `INSERT INTO admin_audit_logs (id, action, entity_type, entity_id, details_json, actor, ip_address, created_at)
     VALUES (?, ?, ?, ?, ?, 'admin', ?, ?)`,
  ).run(crypto.randomUUID(), action, entityType, entityId, JSON.stringify(details), ipAddress, new Date().toISOString());
}
