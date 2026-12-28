import 'dotenv/config';
import { ZipArchive } from 'archiver';
import fs from 'fs';
import path from 'path';
import Database from 'better-sqlite3';
import { createDatabaseBackup, getDatabasePaths } from '../server/db';
import { PUBLIC_UPLOADS_DIR, STORAGE_BASE_DIR } from '../server/storage';

/**
 * Complete backup in one ZIP: database, audio, customer files, artwork and the signing secret.
 * Safe while the store is running. Usage: npm run backup -- [target folder]
 */
const { dbPath, dataDir } = getDatabasePaths();
if (!fs.existsSync(dbPath)) {
  console.error(`There is no database at ${dbPath} yet. Start the store once first.`);
  process.exit(1);
}
// Read only, so a backup taken before an update never changes the old database.
const db = new Database(dbPath, { readonly: true });
const dbCopy = createDatabaseBackup('full', db)!;
db.close();

const target = path.resolve(process.argv[2] || 'backups');
fs.mkdirSync(target, { recursive: true });
const file = path.join(target, `${path.basename(dbCopy, '.db')}.zip`);
const zip = new ZipArchive({ zlib: { level: 1 } });
const out = fs.createWriteStream(file, { mode: 0o600 });
const done = new Promise<void>((resolve, reject) => { out.on('close', resolve); out.on('error', reject); zip.on('error', reject); });
zip.pipe(out);
zip.file(dbCopy, { name: 'data/proddil0.db' });
const secret = path.join(dataDir, '.session-secret');
if (fs.existsSync(secret)) zip.file(secret, { name: 'data/.session-secret' });
if (fs.existsSync(STORAGE_BASE_DIR)) zip.directory(STORAGE_BASE_DIR, 'storage/private');
if (fs.existsSync(PUBLIC_UPLOADS_DIR)) zip.directory(PUBLIC_UPLOADS_DIR, 'public/uploads');
await zip.finalize();
await done;
fs.rmSync(dbCopy);
console.log(`Backup saved: ${file} (${(fs.statSync(file).size / 1024 / 1024).toFixed(1)} MB)`);
console.log('It contains customer data and your master files. Keep it private.');
