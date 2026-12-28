import { createDatabaseBackup, getDb, listDatabaseBackups, pruneAutomaticBackups } from './db';
import { isOrdersApiEnabled, reconcilePayPalOrder, releaseExpiredReservations } from './paypal';
import { getEmailConfig, resendEmailLog, sendOrderConfirmedEmails } from './email';

const RETRY_MINUTES = [2, 10, 60, 360, 1440];

/** Retries failed emails with growing pauses: 2 min, 10 min, 1 h, 6 h, 24 h. */
export async function retryFailedEmails(): Promise<number> {
  if (!getEmailConfig().hasLiveCredentials) return 0;
  const db = getDb();
  const rows = db
    .prepare(`SELECT id, attempt_count, next_attempt_at, created_at FROM email_delivery_logs WHERE status = 'failed' AND attempt_count <= ? ORDER BY created_at LIMIT 10`)
    .all(RETRY_MINUTES.length) as Array<{ id: string; attempt_count: number; next_attempt_at: string | null; created_at: string }>;
  let sent = 0;
  for (const row of rows) {
    const due = row.next_attempt_at || new Date(new Date(row.created_at).getTime() + RETRY_MINUTES[0] * 60_000).toISOString();
    if (due > new Date().toISOString()) continue;
    const result = await resendEmailLog(row.id).catch(() => ({ ok: false }));
    if (result.ok) sent += 1;
    else {
      const wait = RETRY_MINUTES[Math.min(row.attempt_count, RETRY_MINUTES.length - 1)];
      db.prepare(`UPDATE email_delivery_logs SET next_attempt_at = ? WHERE id = ?`).run(new Date(Date.now() + wait * 60_000).toISOString(), row.id);
    }
  }
  return sent;
}

/** Covers a crash between committing a paid order and logging its email. */
export async function sendMissingReceipts(): Promise<void> {
  const rows = getDb()
    .prepare(
      `SELECT o.id FROM orders o WHERE o.payment_status = 'paid' AND o.paid_at > ? AND o.paid_at < ?
         AND NOT EXISTS (SELECT 1 FROM email_delivery_logs e WHERE e.order_id = o.id AND e.event_type = 'order_confirmed_customer') LIMIT 10`,
    )
    .all(new Date(Date.now() - 7 * 86_400_000).toISOString(), new Date(Date.now() - 60_000).toISOString()) as Array<{ id: string }>;
  for (const row of rows) await sendOrderConfirmedEmails(row.id);
}

/** Finishes orders where PayPal captured the money but our server never received the answer. */
export async function reconcilePendingOrders(): Promise<void> {
  if (!isOrdersApiEnabled()) return;
  const rows = getDb()
    .prepare(
      `SELECT order_number FROM orders WHERE payment_status IN ('pending', 'cancelled') AND paypal_order_id IS NOT NULL
         AND updated_at > ? AND updated_at < ? ORDER BY updated_at DESC LIMIT 15`,
    )
    .all(new Date(Date.now() - 6 * 3_600_000).toISOString(), new Date(Date.now() - 2 * 60_000).toISOString()) as Array<{ order_number: string }>;
  for (const row of rows) {
    await reconcilePayPalOrder(row.order_number).catch((err) => console.error(`[jobs] Could not reconcile ${row.order_number}: ${(err as Error).message}`));
  }
}

function dailyBackup(): void {
  const today = new Date().toISOString().slice(0, 10);
  if (listDatabaseBackups().some((b) => b.name.startsWith(`proddil0-daily-${today}`))) return;
  createDatabaseBackup('daily');
  pruneAutomaticBackups(Number(process.env.BACKUP_KEEP_DAYS) || 14);
}

export function startBackgroundJobs(): () => void {
  let running = false;
  let tick = 0;
  const run = async () => {
    if (running) return;
    running = true;
    try {
      releaseExpiredReservations();
      await retryFailedEmails();
      if (tick % 5 === 0) {
        await reconcilePendingOrders();
        await sendMissingReceipts();
        if (process.env.AUTO_BACKUP !== 'off') dailyBackup();
      }
      tick += 1;
    } catch (err) {
      console.error(`[jobs] ${(err as Error).message}`);
    } finally {
      running = false;
    }
  };
  const first = setTimeout(run, 10_000);
  const timer = setInterval(run, 60_000);
  first.unref();
  timer.unref();
  return () => {
    clearTimeout(first);
    clearInterval(timer);
  };
}
