import crypto from 'crypto';
import express from 'express';
import fs from 'fs';
import { z } from 'zod';
import { createDatabaseBackup, getDb, listDatabaseBackups, logAdminAudit, resolveBackupPath, restoreDatabaseBackup } from './db';
import { requireAdmin } from './auth';
import { PUBLIC_BEAT_SQL } from './beats';
import { cancelPendingOrder, confirmPaymentByAdmin, recordManualRefund } from './paypal';
import { discountsAvailable, type DiscountRow } from './discounts';

/** Test payments never count as revenue. */
const PAID_SQL = `payment_status IN ('paid', 'partially_refunded') AND is_demo = 0`;
/** What one line of an order brought in. A partial refund is shared by the lines in proportion to their price. */
const ITEM_NET_SQL = `i.paid_usd * (1 - o.refunded_usd / o.total_usd)`;

export function recordPlay(beatId: string, sessionId: string): boolean {
  const db = getDb();
  if (!db.prepare(`SELECT 1 FROM beats WHERE id = ? AND ${PUBLIC_BEAT_SQL}`).get(beatId)) return false;
  const now = new Date();
  const recent = db
    .prepare(`SELECT 1 FROM play_events WHERE session_id = ? AND beat_id = ? AND created_at > ? LIMIT 1`)
    .get(sessionId, beatId, new Date(now.getTime() - 30 * 60 * 1000).toISOString());
  if (recent) return false;
  db.transaction(() => {
    db.prepare(`INSERT INTO play_events (id, beat_id, session_id, created_at) VALUES (?, ?, ?, ?)`).run(crypto.randomUUID(), beatId, sessionId, now.toISOString());
    db.prepare(`UPDATE beats SET play_count = play_count + 1 WHERE id = ?`).run(beatId);
  })();
  return true;
}

function buildInsights(days: number | null) {
  const db = getDb();
  const since = days ? new Date(Date.now() - days * 86_400_000).toISOString() : '0000';
  const one = <T>(sql: string, ...params: unknown[]) => db.prepare(sql).get(...params) as T;
  const many = <T>(sql: string, ...params: unknown[]) => db.prepare(sql).all(...params) as T[];

  const sales = one<{ revenue: number | null; orders: number }>(
    `SELECT SUM(total_usd - refunded_usd) AS revenue, COUNT(*) AS orders FROM orders WHERE ${PAID_SQL} AND paid_at >= ?`,
    since,
  );
  const visitors = one<{ n: number }>(`SELECT COUNT(*) AS n FROM site_visitors WHERE last_seen_at >= ?`, since).n;
  const started = one<{ n: number }>(`SELECT COUNT(*) AS n FROM orders WHERE is_demo = 0 AND created_at >= ?`, since).n;
  const failed = one<{ n: number }>(`SELECT COUNT(*) AS n FROM orders WHERE payment_status = 'failed' AND is_demo = 0 AND created_at >= ?`, since).n;
  const plays = one<{ n: number }>(`SELECT COUNT(*) AS n FROM play_events WHERE created_at >= ?`, since).n;

  const windowDays = days || 90;
  const start = new Date(Date.now() - (windowDays - 1) * 86_400_000).toISOString().slice(0, 10);
  const byDay = new Map(
    many<{ day: string; revenue: number; orders: number }>(
      `SELECT substr(paid_at, 1, 10) AS day, SUM(total_usd - refunded_usd) AS revenue, COUNT(*) AS orders FROM orders WHERE ${PAID_SQL} AND paid_at >= ? GROUP BY day`,
      start,
    ).map((r) => [r.day, r]),
  );
  const daily = Array.from({ length: windowDays }, (_, i) => {
    const day = new Date(Date.now() - (windowDays - 1 - i) * 86_400_000).toISOString().slice(0, 10);
    const hit = byDay.get(day);
    return { day, revenue: Number((hit?.revenue || 0).toFixed(2)), orders: hit?.orders || 0 };
  });

  return {
    range_days: days,
    catalog: one<Record<string, number>>(
      `SELECT SUM(${PUBLIC_BEAT_SQL}) AS published, SUM(status = 'draft') AS drafts, SUM(status IN ('published', 'draft') AND release_at > strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) AS scheduled,
              SUM(status = 'sold_exclusively') AS sold, SUM(play_count) AS plays_all_time FROM beats WHERE status != 'deleted'`,
    ),
    active_promo_codes: one<{ n: number }>(
      `SELECT COUNT(*) AS n FROM discount_codes WHERE active = 1 AND (expires_at IS NULL OR expires_at > ?) AND (max_uses IS NULL OR used_count < max_uses)`,
      new Date().toISOString(),
    ).n,
    revenue: Number((sales.revenue || 0).toFixed(2)),
    paid_orders: sales.orders,
    checkouts_started: started,
    failed_payments: failed,
    unique_visitors: visitors,
    plays,
    conversion_rate: visitors ? sales.orders / visitors : null,
    daily,
    by_product: many(
      `SELECT COALESCE(l.name, s.name, 'Other') AS name, COUNT(*) AS orders, SUM(${ITEM_NET_SQL}) AS revenue
       FROM order_items i JOIN orders o ON o.id = i.order_id LEFT JOIN licenses l ON l.id = i.license_id LEFT JOIN service_configs s ON s.slug = o.service_slug
       WHERE o.payment_status IN ('paid', 'partially_refunded') AND o.is_demo = 0 AND o.paid_at >= ? GROUP BY COALESCE(l.name, s.name, 'Other') ORDER BY revenue DESC`,
      since,
    ),
    most_played: many(
      `SELECT b.id, b.title, b.cover_url, b.status, COUNT(*) AS plays,
              (SELECT COUNT(*) FROM order_items i JOIN orders o ON o.id = i.order_id WHERE i.item_ref_id = b.id AND o.payment_status IN ('paid', 'partially_refunded') AND o.is_demo = 0 AND o.paid_at >= ?) AS sales,
              (SELECT COALESCE(SUM(${ITEM_NET_SQL}), 0) FROM order_items i JOIN orders o ON o.id = i.order_id WHERE i.item_ref_id = b.id AND o.payment_status IN ('paid', 'partially_refunded') AND o.is_demo = 0 AND o.paid_at >= ?) AS revenue
       FROM play_events p JOIN beats b ON b.id = p.beat_id WHERE p.created_at >= ? GROUP BY b.id ORDER BY plays DESC, b.title LIMIT 10`,
      since,
      since,
      since,
    ),
    best_selling: many(
      `SELECT b.id, b.title, b.cover_url, COUNT(*) AS orders, SUM(${ITEM_NET_SQL}) AS revenue FROM order_items i JOIN orders o ON o.id = i.order_id JOIN beats b ON b.id = i.item_ref_id
       WHERE o.payment_status IN ('paid', 'partially_refunded') AND o.is_demo = 0 AND o.paid_at >= ? GROUP BY b.id ORDER BY revenue DESC LIMIT 6`,
      since,
    ),
    countries: many(
      `SELECT country_code, country_name, COUNT(*) AS visitors FROM site_visitors WHERE last_seen_at >= ? GROUP BY country_code ORDER BY visitors DESC LIMIT 8`,
      since,
    ),
    attention: {
      review: many(
        `SELECT order_number, customer_name, customer_email, total_usd, review_reason, updated_at FROM orders WHERE review_reason IS NOT NULL ORDER BY updated_at DESC LIMIT 20`,
      ),
      reported: many(
        `SELECT order_number, customer_name, customer_email, total_usd, customer_reported_tx, customer_reported_at FROM orders
         WHERE payment_status = 'pending' AND customer_reported_at IS NOT NULL ORDER BY customer_reported_at ASC LIMIT 20`,
      ),
      unmatched_payments: one<{ n: number }>(`SELECT COUNT(*) AS n FROM webhook_events WHERE verified = 1 AND status = 'unmatched'`).n,
      failed_webhooks: one<{ n: number }>(`SELECT COUNT(*) AS n FROM webhook_events WHERE verified = 1 AND status = 'failed'`).n,
      failed_emails: one<{ n: number }>(`SELECT COUNT(*) AS n FROM email_delivery_logs WHERE status = 'failed'`).n,
      beats_without_files: one<{ n: number }>(
        `SELECT COUNT(*) AS n FROM beats WHERE status = 'published' AND is_vault = 0 AND (private_mp3_path = '' OR private_wav_path = '' OR private_zip_path = ''
           OR replace(private_wav_path, '\\', '/') = slug || '/' || slug || '_untagged.wav')`,
      ).n,
    },
  };
}

const EXPORTS: Record<string, string> = {
  orders: `SELECT o.order_number, o.created_at, o.paid_at, o.payment_status, o.customer_name, o.customer_email, o.item_type,
             (SELECT group_concat(i.title, '; ') FROM order_items i WHERE i.order_id = o.id AND i.item_type = 'beat_license') AS beats,
             (SELECT group_concat(l.name, '; ') FROM order_items i JOIN licenses l ON l.id = i.license_id WHERE i.order_id = o.id) AS licenses,
             o.service_slug AS service, o.subtotal_usd, o.discount_usd, o.discount_code, o.total_usd, o.refunded_usd, o.currency, o.paypal_order_id, o.paypal_capture_id, r.receipt_number, o.is_demo
           FROM orders o LEFT JOIN receipts r ON r.order_id = o.id ORDER BY o.created_at DESC`,
  customers: `SELECT customer_email, MAX(customer_name) AS customer_name, COUNT(*) AS orders_total, SUM(${PAID_SQL}) AS orders_paid,
                SUM(CASE WHEN ${PAID_SQL} THEN total_usd - refunded_usd ELSE 0 END) AS total_spent_usd, MIN(created_at) AS first_order, MAX(created_at) AS last_order
              FROM orders GROUP BY customer_email ORDER BY last_order DESC`,
  transactions: `SELECT t.created_at, o.order_number, t.provider, t.transaction_id, t.event_type, t.amount_usd, t.currency, t.status FROM payment_transactions t JOIN orders o ON o.id = t.order_id ORDER BY t.created_at DESC`,
  beats: `SELECT slug, title, bpm, musical_key, genre, mood, status, is_vault, play_count, duration_sec, release_at, exclusive_sold_at, created_at FROM beats ORDER BY created_at DESC`,
};

function toCsv(rows: Array<Record<string, unknown>>): string {
  if (!rows.length) return '';
  const cell = (value: unknown) => {
    let v = value === null || value === undefined ? '' : String(value);
    // Customer-supplied text that starts like a formula would run when opened in a spreadsheet.
    if (typeof value === 'string' && /^[=+\-@\t\r]/.test(v)) v = `'${v}`;
    return /[",\n\r]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v;
  };
  const cols = Object.keys(rows[0]);
  return `\ufeff${[cols.join(','), ...rows.map((r) => cols.map((c) => cell(r[c])).join(','))].join('\r\n')}\r\n`;
}

const discountSchema = z.object({
  code: z.string().trim().toUpperCase().regex(/^[A-Z0-9_-]{3,32}$/, 'Use 3 to 32 letters, numbers, dashes or underscores.'),
  kind: z.enum(['percent', 'fixed']),
  amount: z.number().positive('The discount must be more than zero.'),
  applies_to: z.enum(['all', 'basic_lease', 'exclusive_lease', 'mix_master', 'custom_beat']).default('all'),
  min_subtotal_usd: z.number().min(0).max(100000).default(0),
  max_uses: z.number().int().positive().nullish(),
  expires_at: z.string().nullish(),
});

export function adminInsightRoutes(): express.Router {
  const router = express.Router();
  router.use(requireAdmin);

  router.get('/insights', (req, res) => {
    const days = { '7d': 7, '30d': 30, '90d': 90 }[String(req.query.range)] || null;
    res.json(buildInsights(days));
  });

  router.get('/export/:type.csv', (req, res) => {
    const sql = EXPORTS[req.params.type];
    if (!sql) {
      res.status(404).json({ error: 'Unknown export.' });
      return;
    }
    logAdminAudit(getDb(), 'DATA_EXPORTED', 'export', req.params.type, {}, req.ip || '');
    res.type('text/csv').attachment(`prod-dil0-${req.params.type}-${new Date().toISOString().slice(0, 10)}.csv`);
    res.send(toCsv(getDb().prepare(sql).all() as Array<Record<string, unknown>>));
  });

  // Payments that need a person
  router.post('/orders/:orderNumber/confirm-payment', async (req, res, next) => {
    try {
      const transactionId = String(req.body?.transactionId || '').trim().toUpperCase();
      const amount = Number(req.body?.amountUsd);
      if (!/^[A-Z0-9]{10,40}$/.test(transactionId)) throw Object.assign(new Error('Enter the PayPal transaction ID, for example 5TY05013RG002845M.'), { statusCode: 400 });
      if (!Number.isFinite(amount) || req.body?.confirmed !== true) throw Object.assign(new Error('Check the payment in PayPal and enter the amount received.'), { statusCode: 400 });
      const outcome = await confirmPaymentByAdmin(req.params.orderNumber, transactionId, amount);
      logAdminAudit(getDb(), 'PAYMENT_CONFIRMED_BY_ADMIN', 'order', outcome.orderId, { transactionId, amount, status: outcome.status }, req.ip || '');
      res.json(outcome);
    } catch (err) {
      next(err);
    }
  });

  router.post('/orders/:orderNumber/cancel', (req, res) => {
    const db = getDb();
    const reported = db
      .prepare(`UPDATE orders SET customer_reported_at = NULL WHERE order_number = ? AND payment_status = 'pending'`)
      .run(req.params.orderNumber);
    const cancelled = reported.changes > 0 && cancelPendingOrder(req.params.orderNumber);
    if (!cancelled) {
      res.status(409).json({ error: 'Only an unpaid order can be cancelled.' });
      return;
    }
    logAdminAudit(db, 'ORDER_CANCELLED_BY_ADMIN', 'order', req.params.orderNumber, {}, req.ip || '');
    res.json({ cancelled: true });
  });

  router.post('/orders/:orderNumber/record-refund', async (req, res, next) => {
    try {
      await recordManualRefund(req.params.orderNumber, Number(req.body?.refundedUsd));
      res.json({ recorded: true });
    } catch (err) {
      next(err);
    }
  });

  router.post('/orders/:orderNumber/resolve-review', (req, res) => {
    const db = getDb();
    const changed = db
      .prepare(`UPDATE orders SET review_reason = NULL, updated_at = ? WHERE order_number = ? AND review_reason IS NOT NULL`)
      .run(new Date().toISOString(), req.params.orderNumber);
    if (!changed.changes) {
      res.status(404).json({ error: 'There is nothing to resolve on this order.' });
      return;
    }
    logAdminAudit(db, 'REVIEW_RESOLVED', 'order', req.params.orderNumber, { note: String(req.body?.note || '').slice(0, 500) }, req.ip || '');
    res.json({ resolved: true });
  });

  // Discount codes
  router.get('/discounts', (_req, res) => {
    res.json({ available: discountsAvailable(), discounts: getDb().prepare(`SELECT * FROM discount_codes ORDER BY created_at DESC`).all() });
  });
  router.post('/discounts', (req, res) => {
    const parsed = discountSchema.safeParse(req.body);
    const d = parsed.data;
    if (!d || (d.kind === 'percent' && d.amount > 95)) {
      res.status(400).json({ error: parsed.error?.issues[0]?.message || 'A percentage discount can be at most 95.' });
      return;
    }
    const expires = d.expires_at ? new Date(d.expires_at) : null;
    if (expires && Number.isNaN(expires.getTime())) {
      res.status(400).json({ error: 'The expiry date is not valid.' });
      return;
    }
    const db = getDb();
    if (db.prepare(`SELECT 1 FROM discount_codes WHERE code = ?`).get(d.code)) {
      res.status(409).json({ error: 'This code already exists.' });
      return;
    }
    const now = new Date().toISOString();
    const id = crypto.randomUUID();
    db.prepare(`INSERT INTO discount_codes (id, code, kind, amount, applies_to, min_subtotal_usd, max_uses, expires_at, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(
      id,
      d.code,
      d.kind,
      d.amount,
      d.applies_to,
      d.min_subtotal_usd,
      d.max_uses ?? null,
      expires?.toISOString() || null,
      now,
      now,
    );
    logAdminAudit(db, 'DISCOUNT_CREATED', 'discount', id, { code: d.code }, req.ip || '');
    res.status(201).json({ discount: db.prepare(`SELECT * FROM discount_codes WHERE id = ?`).get(id) as DiscountRow });
  });
  router.patch('/discounts/:id', (req, res) => {
    const db = getDb();
    const known = db.prepare(`SELECT * FROM discount_codes WHERE id = ?`).get(req.params.id) as DiscountRow | undefined;
    if (!known) {
      res.status(404).json({ error: 'Code not found.' });
      return;
    }
    // Only the fields that were sent change. The code itself stays, because past orders refer to it.
    const parsed = discountSchema.omit({ code: true }).partial().extend({ active: z.boolean().optional() }).safeParse(req.body);
    const sent = (key: string) => Object.prototype.hasOwnProperty.call(req.body || {}, key);
    const d = parsed.data;
    const kind = (sent('kind') && d?.kind) || known.kind;
    const amount = (sent('amount') && d?.amount) || known.amount;
    const expires = sent('expires_at') ? (d?.expires_at ? new Date(d.expires_at) : null) : known.expires_at ? new Date(known.expires_at) : null;
    if (!d || (kind === 'percent' && amount > 95) || (expires && Number.isNaN(expires.getTime()))) {
      res.status(400).json({ error: parsed.error?.issues[0]?.message || (kind === 'percent' && amount > 95 ? 'A percentage discount can be at most 95.' : 'The expiry date is not valid.') });
      return;
    }
    db.prepare(`UPDATE discount_codes SET kind = ?, amount = ?, applies_to = ?, min_subtotal_usd = ?, max_uses = ?, expires_at = ?, active = ?, updated_at = ? WHERE id = ?`).run(
      kind,
      amount,
      (sent('applies_to') && d.applies_to) || known.applies_to,
      sent('min_subtotal_usd') ? (d.min_subtotal_usd ?? 0) : known.min_subtotal_usd,
      sent('max_uses') ? (d.max_uses ?? null) : known.max_uses,
      expires?.toISOString() || null,
      sent('active') ? (d.active ? 1 : 0) : known.active,
      new Date().toISOString(),
      known.id,
    );
    logAdminAudit(db, 'DISCOUNT_UPDATED', 'discount', known.id, { code: known.code }, req.ip || '');
    res.json({ updated: true, discount: db.prepare(`SELECT * FROM discount_codes WHERE id = ?`).get(known.id) });
  });
    router.delete('/discounts/:id', (req, res) => {
    const changed = getDb().prepare(`DELETE FROM discount_codes WHERE id = ? AND used_count = 0`).run(req.params.id);
    res.status(changed.changes ? 200 : 409).json(changed.changes ? { deleted: true } : { error: 'A used code is kept for your records. Turn it off instead.' });
  });

  // Backups
  router.get('/backups', (_req, res) => res.json({ backups: listDatabaseBackups() }));
  router.post('/backup', (req, res) => {
    const file = createDatabaseBackup('manual');
    const name = file ? file.split(/[\\/]/).pop()! : null;
    logAdminAudit(getDb(), 'MANUAL_DB_BACKUP', 'database', 'sqlite', { name }, req.ip || '');
    res.json({ backupCreated: Boolean(name), path: name });
  });
  router.get('/backups/:name', (req, res) => {
    const file = resolveBackupPath(req.params.name);
    if (!file || !fs.existsSync(file)) {
      res.status(404).json({ error: 'Backup not found.' });
      return;
    }
    logAdminAudit(getDb(), 'BACKUP_DOWNLOADED', 'database', req.params.name, {}, req.ip || '');
    res.download(file);
  });
  router.post('/backups/:name/restore', async (req, res, next) => {
    try {
      if (req.body?.confirm !== 'RESTORE') throw Object.assign(new Error('Type RESTORE to confirm.'), { statusCode: 400 });
      const result = await restoreDatabaseBackup(req.params.name);
      logAdminAudit(getDb(), 'DATABASE_RESTORED', 'database', req.params.name, result, req.ip || '');
      res.json({ restored: true, ...result });
    } catch (err) {
      next(err);
    }
  });

  return router;
}
