import Database from 'better-sqlite3';

/** Opens a version 2 database, runs the upgrade and prints what is inside. Used by platform-tests.ts. */
const file = process.env.DATABASE_PATH!;
const old = new Database(file, { readonly: true });
const contractSql = `SELECT id, contract_template, terms_json, price_usd FROM license_versions ORDER BY id`;
const contractsBefore = JSON.stringify(old.prepare(contractSql).all());
old.close();

const { initDatabase, getDb, generateOrderNumber, listDatabaseBackups } = await import('../server/db');
await initDatabase();
const db = getDb();
const n = (sql: string) => (db.prepare(sql).get() as { n: number }).n;
const settings = Object.fromEntries(
  (db.prepare(`SELECT key, value_json FROM site_settings`).all() as Array<{ key: string; value_json: string }>).map((r) => [r.key, JSON.parse(r.value_json)]),
);
console.log(
  JSON.stringify({
    settings: { accent_color: settings.accent_color, bg_color: settings.bg_color, hero_headline: settings.hero_headline },
    orders: db.prepare(`SELECT order_number, payment_status FROM orders ORDER BY order_number`).all(),
    entitlements: n(`SELECT COUNT(*) AS n FROM download_entitlements`),
    receipts: n(`SELECT COUNT(*) AS n FROM receipts`),
    contractsUnchanged: contractsBefore === JSON.stringify(db.prepare(contractSql).all()),
    sold: n(`SELECT COUNT(*) AS n FROM beats WHERE status = 'sold_exclusively'`),
    beats: n(`SELECT COUNT(*) AS n FROM beats`),
    backups: listDatabaseBackups().length,
    nextOrder: generateOrderNumber(db),
    buttons: (db.prepare(`SELECT paypal_hosted_button_id AS b FROM licenses ORDER BY price_usd`).all() as Array<{ b: string }>).map((r) => r.b),
  }),
);
process.exit(0);
