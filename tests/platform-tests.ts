import assert from 'assert';
import { execFileSync } from 'child_process';
import fs from 'fs';
import http from 'http';
import os from 'os';
import path from 'path';
import zlib from 'zlib';
import sharp from 'sharp';
import { startMockPayPal } from './mock-paypal';

/**
 * Covers payments through the PayPal Orders API (against a local stand-in), webhooks, refunds,
 * vaults, uploads, SEO, backups and upgrading a real version 2 database.
 * Everything runs in a temporary folder and is removed afterwards.
 */
const ROOT = fs.mkdtempSync(path.join(os.tmpdir(), 'dil0-tests-'));
const paypal = await startMockPayPal();
process.env.NODE_ENV = 'test';
process.env.DATABASE_PATH = path.join(ROOT, 'main.db');
process.env.STORAGE_DIR = path.join(ROOT, 'storage');
process.env.PUBLIC_UPLOADS_DIR = path.join(ROOT, 'uploads');
process.env.ADMIN_PASSWORD = 'PlatformTests2026!';
process.env.ADMIN_NOTIFICATION_EMAIL = 'private-admin@example.com';
process.env.PAYPAL_API_BASE = paypal.url;
process.env.PAYPAL_CLIENT_SECRET = 'mock-secret';
process.env.PAYPAL_WEBHOOK_ID = 'mock-webhook';
process.env.APP_URL = 'https://store.example';
delete process.env.ALLOW_TEST_HARNESS;
delete process.env.RESEND_API_KEY;
delete process.env.BREVO_API_KEY;

const { createAppServer } = await import('../server');
const { getDb, closeDatabase, initDatabase, createDatabaseBackup, restoreDatabaseBackup, listDatabaseBackups } = await import('../server/db');
const { resolvePageMeta } = await import('../server/seo');
const { getPurchaseBlocker } = await import('../server/paypal');
const { THEME_PRESETS } = await import('../src/types');

const app = await createAppServer();
const server = http.createServer(app);
await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
const base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;

let passed = 0;
let failed = 0;
async function test(name: string, fn: () => Promise<void> | void) {
  try {
    await fn();
    passed++;
    console.log(`PASS: ${name}`);
  } catch (err) {
    failed++;
    console.error(`FAIL: ${name}`);
    console.error(err);
  }
}

let client = 0;
/** Each simulated customer gets an own address so the rate limiter behaves as it does live. */
const newIp = () => `203.0.113.${(client = (client % 250) + 1)}`;
type Json = Record<string, any>;
async function api(method: string, url: string, body?: unknown, headers: Record<string, string> = {}): Promise<{ status: number; data: Json; res: Response }> {
  const res = await fetch(base + url, {
    method,
    headers: { ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}), 'x-forwarded-for': newIp(), ...headers },
    body: body === undefined ? undefined : JSON.stringify(body),
    redirect: 'manual',
  });
  const text = await res.text();
  let data: Json = {};
  try {
    data = JSON.parse(text);
  } catch {
    data = { text };
  }
  return { status: res.status, data, res };
}

const login = await api('POST', '/api/admin/login', { password: 'PlatformTests2026!' });
const admin = { Authorization: `Bearer ${login.data.token}` };
const beats = (await api('GET', '/api/beats')).data.beats as Json[];

let session = 0;
async function checkout(beatId: string, licenseSlug: string, extra: Json = {}) {
  session += 1;
  return api('POST', '/api/checkout/orders', {
    itemType: 'beat_license',
    beatId,
    licenseSlug,
    customerName: 'Test Artist',
    customerEmail: `artist${session}@example.com`,
    sessionToken: `platform-session-${session}`,
    acceptedTerms: true,
    ...extra,
  });
}
const startPayment = (o: Json) => api('POST', '/api/paypal/create-order', { orderNumber: o.orderNumber, accessToken: o.accessToken });
const capture = (o: Json, paypalOrderId: string) => api('POST', '/api/paypal/capture-order', { orderNumber: o.orderNumber, accessToken: o.accessToken, paypalOrderId });
const lookup = (o: Json) => api('POST', '/api/orders/lookup', { orderNumber: o.orderNumber, token: o.accessToken });
async function buy(beatId: string, slug: string, extra: Json = {}) {
  const o = (await checkout(beatId, slug, extra)).data;
  const pp = (await startPayment(o)).data.paypalOrderId as string;
  const cap = await capture(o, pp);
  return { ...o, orderNumber: o.orderNumber, accessToken: o.accessToken, paypalOrderId: pp, captureId: paypal.orders.get(pp)?.captureId || '', cap };
}
let eventNo = 0;
async function webhook(type: string, resource: Json, options: { sig?: string; id?: string } = {}) {
  eventNo += 1;
  return api('POST', '/api/webhooks/paypal', { id: options.id || `WH-${eventNo}`, event_type: type, resource }, {
    'paypal-transmission-sig': options.sig ?? 'valid',
    'paypal-transmission-id': `t-${eventNo}`,
    'paypal-transmission-time': new Date().toISOString(),
    'paypal-cert-url': 'https://api.paypal.com/cert',
    'paypal-auth-algo': 'SHA256withRSA',
  });
}
const count = (sql: string, ...p: unknown[]) => (getDb().prepare(sql).get(...p) as { n: number }).n;
const orderId = (n: string) => (getDb().prepare(`SELECT id FROM orders WHERE order_number = ?`).get(n) as { id: string }).id;
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

try {
  await test('Server-priced order is captured, verified and delivers three files, a license and a receipt', async () => {
    const o = await buy(beats[0].id, 'basic_lease', { totalUsd: 0.01, price: 1 });
    assert.strictEqual(paypal.orders.get(o.paypalOrderId)!.value, '49.99');
    assert.strictEqual(o.cap.status, 200, JSON.stringify(o.cap.data));
    assert.strictEqual(o.cap.data.status, 'paid');
    const view = (await lookup(o)).data;
    assert.strictEqual(view.order.payment_status, 'paid');
    for (const fmt of ['mp3', 'wav', 'zip']) {
      const url = view.downloads?.[fmt] || view.entitlement?.[`${fmt}_url`] || `/api/downloads/${(getDb().prepare(`SELECT token FROM download_entitlements WHERE order_id = ?`).get(orderId(o.orderNumber)) as { token: string }).token}/${fmt}`;
      const r = await fetch(base + url);
      assert.strictEqual(r.status, 200, fmt);
      assert.ok((await r.arrayBuffer()).byteLength > 1000);
    }
    for (const doc of ['receipt.pdf', 'license.pdf']) {
      const r = await fetch(`${base}/api/orders/${o.orderNumber}/${doc}?token=${o.accessToken}`);
      assert.strictEqual(r.status, 200);
      assert.strictEqual(Buffer.from(await r.arrayBuffer()).subarray(0, 4).toString(), '%PDF');
    }
  });

  await test('Order numbers alone give no access, and one payment cannot be attached to another order', async () => {
    const a = (await checkout(beats[0].id, 'basic_lease')).data;
    const b = (await checkout(beats[1].id, 'basic_lease')).data;
    const ppA = (await startPayment(a)).data.paypalOrderId;
    await startPayment(b);
    assert.strictEqual((await api('POST', '/api/paypal/create-order', { orderNumber: a.orderNumber })).status, 403);
    assert.strictEqual((await api('POST', '/api/paypal/capture-order', { orderNumber: a.orderNumber, accessToken: b.accessToken, paypalOrderId: ppA })).status, 403);
    assert.strictEqual((await capture(b, ppA)).status, 409);
    assert.strictEqual((await lookup(b)).data.order.payment_status, 'pending');
    const wrongEmail = await api('POST', '/api/orders/lookup', { orderNumber: a.orderNumber, email: 'x@example.com' });
    const wrongNumber = await api('POST', '/api/orders/lookup', { orderNumber: 'DIL0-2026-999999', email: 'x@example.com' });
    assert.deepStrictEqual(wrongEmail.data, wrongNumber.data);
  });

  await test('A declined card leaves the order unpaid and a second attempt succeeds', async () => {
    const o = (await checkout(beats[1].id, 'basic_lease')).data;
    const pp = (await startPayment(o)).data.paypalOrderId;
    paypal.state.decline = true;
    const declined = await capture(o, pp);
    paypal.state.decline = false;
    assert.strictEqual(declined.status, 402);
    assert.strictEqual(declined.data.code, 'instrument_declined');
    assert.strictEqual(count(`SELECT COUNT(*) AS n FROM download_entitlements WHERE order_id = ?`, orderId(o.orderNumber)), 0);
    assert.strictEqual((await fetch(`${base}/api/orders/${o.orderNumber}/license.pdf?token=${o.accessToken}`)).status, 400);
    assert.strictEqual((await capture(o, pp)).data.status, 'paid');
  });

  await test('A lost capture response is recovered from PayPal without charging twice', async () => {
    const o = (await checkout(beats[1].id, 'basic_lease')).data;
    const pp = (await startPayment(o)).data.paypalOrderId;
    paypal.state.loseCaptureResponse = true;
    assert.strictEqual((await capture(o, pp)).status, 502);
    paypal.state.loseCaptureResponse = false;
    assert.strictEqual((await lookup(o)).data.order.payment_status, 'pending');
    const refreshed = await api('POST', `/api/orders/${o.orderNumber}/refresh`, { accessToken: o.accessToken });
    assert.strictEqual(refreshed.data.status, 'paid');
    assert.strictEqual(count(`SELECT COUNT(*) AS n FROM payment_transactions WHERE order_id = ?`, orderId(o.orderNumber)), 1);
  });

  await test('Capturing a different amount holds the order for review and releases no files', async () => {
    const o = (await checkout(beats[1].id, 'basic_lease')).data;
    const pp = (await startPayment(o)).data.paypalOrderId;
    paypal.state.captureAmount = '1.00';
    const r = await capture(o, pp);
    paypal.state.captureAmount = null;
    assert.strictEqual(r.data.status, 'review');
    assert.strictEqual(r.data.verified, false);
    assert.strictEqual(count(`SELECT COUNT(*) AS n FROM download_entitlements WHERE order_id = ?`, orderId(o.orderNumber)), 0);
    const insights = (await api('GET', '/api/admin/insights?range=7d', undefined, admin)).data;
    assert.ok(insights.attention.review.some((x: Json) => x.order_number === o.orderNumber));
  });

  await test('Forged webhooks are rejected and cannot block the genuine event', async () => {
    const o = (await checkout(beats[1].id, 'basic_lease')).data;
    const pp = (await startPayment(o)).data.paypalOrderId;
    const resource = { id: 'CAPWEBHOOK000001', custom_id: o.orderNumber, status: 'COMPLETED', amount: { value: '49.99', currency_code: 'USD' }, supplementary_data: { related_ids: { order_id: pp } } };
    assert.strictEqual((await webhook('PAYMENT.CAPTURE.COMPLETED', resource, { sig: 'forged', id: 'WH-REAL' })).status, 401);
    assert.strictEqual((await webhook('PAYMENT.CAPTURE.COMPLETED', resource, { sig: '', id: 'WH-REAL' })).status, 401);
    assert.strictEqual((await lookup(o)).data.order.payment_status, 'pending');
    assert.strictEqual((await webhook('PAYMENT.CAPTURE.COMPLETED', resource, { id: 'WH-REAL' })).status, 200);
    assert.strictEqual((await lookup(o)).data.order.payment_status, 'paid');
    assert.strictEqual((await webhook('PAYMENT.CAPTURE.COMPLETED', resource, { id: 'WH-REAL' })).data.duplicate, true);
    assert.ok(paypal.state.lastVerificationBody.includes('"webhook_event":{"id":"WH-REAL"'));
  });

  await test('Browser confirmation and webhook arriving together create one transaction, receipt and email', async () => {
    const o = (await checkout(beats[1].id, 'basic_lease')).data;
    const pp = (await startPayment(o)).data.paypalOrderId;
    const first = await capture(o, pp);
    const captureId = paypal.orders.get(pp)!.captureId!;
    const resource = { id: captureId, custom_id: o.orderNumber, amount: { value: '49.99', currency_code: 'USD' } };
    await Promise.all([capture(o, pp), webhook('PAYMENT.CAPTURE.COMPLETED', resource), webhook('PAYMENT.CAPTURE.COMPLETED', resource)]);
    await wait(400);
    assert.strictEqual(first.data.status, 'paid');
    const id = orderId(o.orderNumber);
    assert.strictEqual(count(`SELECT COUNT(*) AS n FROM payment_transactions WHERE order_id = ?`, id), 1);
    assert.strictEqual(count(`SELECT COUNT(*) AS n FROM receipts WHERE order_id = ?`, id), 1);
    assert.strictEqual(count(`SELECT COUNT(*) AS n FROM email_delivery_logs WHERE order_id = ? AND event_type = 'order_confirmed_customer'`, id), 1);
  });

  await test('Only one exclusive checkout can be open, and cancelling reopens the beat at once', async () => {
    const a = (await checkout(beats[2].id, 'exclusive_lease')).data;
    assert.strictEqual((await checkout(beats[2].id, 'exclusive_lease')).status, 409);
    assert.strictEqual((await checkout(beats[2].id, 'basic_lease')).status, 409);
    const cancelled = await api('POST', `/api/orders/${a.orderNumber}/cancel`, { accessToken: a.accessToken });
    assert.strictEqual(cancelled.data.cancelled, true);
    const b = await checkout(beats[2].id, 'exclusive_lease');
    assert.strictEqual(b.status, 201);
    // The cancelled buyer comes back while somebody else holds the beat: stopped before any charge.
    const before = paypal.state.captureCalls;
    assert.strictEqual((await startPayment(a)).status, 409);
    assert.strictEqual(paypal.state.captureCalls, before);
    await api('POST', `/api/orders/${b.data.orderNumber}/cancel`, { accessToken: b.data.accessToken });
  });

  await test('Exclusive sale removes the beat, keeps earlier buyers served and stops late payments', async () => {
    const beat = beats[3];
    const early = await buy(beat.id, 'basic_lease');
    const slow = (await checkout(beat.id, 'exclusive_lease')).data;
    const slowPp = (await startPayment(slow)).data.paypalOrderId;
    getDb().prepare(`UPDATE exclusive_reservations SET expires_at = '2020-01-01T00:00:00.000Z' WHERE order_id = ?`).run(orderId(slow.orderNumber));

    const winner = await buy(beat.id, 'exclusive_lease');
    assert.strictEqual(winner.cap.data.status, 'paid');
    assert.ok(!((await api('GET', '/api/beats')).data.beats as Json[]).some((b) => b.id === beat.id));
    const page = await api('GET', `/api/beats/${beat.slug}`);
    assert.strictEqual(page.status, 404);
    assert.strictEqual(page.data.reason, 'sold_exclusively');
    assert.strictEqual((await api('GET', `/api/beats/${beat.id}/preview`)).status, 404);

    const before = paypal.state.captureCalls;
    assert.strictEqual((await capture(slow, slowPp)).status, 409);
    assert.strictEqual(paypal.state.captureCalls, before, 'PayPal must not be asked to charge for a sold beat');

    // Money that still arrives through PayPal is recorded for a refund, never fulfilled.
    await webhook('PAYMENT.CAPTURE.COMPLETED', { id: 'CAPLATE00000001', custom_id: slow.orderNumber, amount: { value: '299.99', currency_code: 'USD' }, create_time: new Date(Date.now() + 1000).toISOString() });
    assert.strictEqual((await lookup(slow)).data.order.payment_status, 'review');
    await webhook('PAYMENT.CAPTURE.REFUNDED', { id: 'REF1', amount: { value: '299.99' }, links: [{ rel: 'up', href: 'https://api.paypal.com/v2/payments/captures/CAPLATE00000001' }] });
    assert.strictEqual((await lookup(slow)).data.order.payment_status, 'refunded');

    const again = (await lookup(early)).data;
    assert.strictEqual(again.order.payment_status, 'paid');
    const token = (getDb().prepare(`SELECT token FROM download_entitlements WHERE order_id = ?`).get(orderId(early.orderNumber)) as { token: string }).token;
    assert.strictEqual((await fetch(`${base}/api/downloads/${token}/wav`)).status, 200);

    assert.strictEqual((await api('POST', `/api/admin/beats/${beat.id}/status`, { action: 'publish' }, admin)).status, 409);
    assert.strictEqual((await api('POST', `/api/admin/beats/${beat.id}/duplicate`, {}, admin)).status, 409);
    assert.strictEqual((await api('DELETE', `/api/admin/beats/${beat.id}?permanent=true`, { confirmTitle: beat.title }, admin)).status, 409);
  });

  await test('Partial refund keeps access, full refund revokes it, revenue follows', async () => {
    const o = await buy(beats[4].id, 'basic_lease');
    const link = [{ rel: 'up', href: `https://api.paypal.com/v2/payments/captures/${o.captureId}` }];
    await webhook('PAYMENT.CAPTURE.REFUNDED', { id: 'REFP', amount: { value: '10.00' }, seller_payable_breakdown: { total_refunded_amount: { value: '10.00' } }, links: link });
    let view = (await lookup(o)).data;
    assert.strictEqual(view.order.payment_status, 'partially_refunded');
    assert.strictEqual(view.order.refunded_usd, 10);
    assert.strictEqual((await fetch(`${base}/api/orders/${o.orderNumber}/license.pdf?token=${o.accessToken}`)).status, 200);
    const revenueBefore = (await api('GET', '/api/admin/insights?range=all', undefined, admin)).data.revenue;
    await webhook('PAYMENT.CAPTURE.REFUNDED', { id: 'REFF', amount: { value: '39.99' }, seller_payable_breakdown: { total_refunded_amount: { value: '49.99' } }, links: link });
    view = (await lookup(o)).data;
    assert.strictEqual(view.order.payment_status, 'refunded');
    assert.strictEqual((await fetch(`${base}/api/orders/${o.orderNumber}/license.pdf?token=${o.accessToken}`)).status, 400);
    const revenueAfter = (await api('GET', '/api/admin/insights?range=all', undefined, admin)).data.revenue;
    assert.ok(Math.abs(revenueBefore - revenueAfter - 39.99) < 0.01);
  });

  await test('A refund made in PayPal can be recorded by hand, only by the administrator and only up to the total', async () => {
    const unpaid = (await checkout(beats[4].id, 'basic_lease')).data;
    const record = (orderNumber: string, refundedUsd: unknown, headers?: Record<string, string>) => api('POST', `/api/admin/orders/${orderNumber}/record-refund`, { refundedUsd }, headers);
    assert.strictEqual((await record(unpaid.orderNumber, 49.99, admin)).status, 409);
    const o = await buy(beats[4].id, 'basic_lease');
    assert.strictEqual((await record(o.orderNumber, 49.99)).status, 401);
    for (const bad of [0, -5, 60, 'x', null]) assert.strictEqual((await record(o.orderNumber, bad, admin)).status, 400);
    assert.strictEqual((await record(o.orderNumber, 20, admin)).status, 200);
    assert.strictEqual((await lookup(o)).data.order.payment_status, 'partially_refunded');
    assert.strictEqual((await record(o.orderNumber, 20, admin)).status, 400, 'the same total twice');
    assert.strictEqual((await record(o.orderNumber, 49.99, admin)).status, 200);
    assert.strictEqual((await lookup(o)).data.order.payment_status, 'refunded');
    assert.strictEqual((await fetch(`${base}/api/orders/${o.orderNumber}/license.pdf?token=${o.accessToken}`)).status, 400);
  });

  await test('Discount codes are priced on the server, limited, and counted only when paid', async () => {
    const made = await api('POST', '/api/admin/discounts', { code: 'launch20', kind: 'percent', amount: 20, applies_to: 'basic_lease', max_uses: 1 }, admin);
    assert.strictEqual(made.status, 201);
    assert.strictEqual((await api('POST', '/api/checkout/discount', { code: 'LAUNCH20', target: 'exclusive_lease' })).status, 400);
    assert.strictEqual((await api('POST', '/api/checkout/discount', { code: 'launch20', target: 'basic_lease' })).data.totalUsd, 39.99);
    await checkout(beats[4].id, 'basic_lease', { discountCode: 'LAUNCH20' });
    assert.strictEqual(count(`SELECT used_count AS n FROM discount_codes WHERE code = 'LAUNCH20'`), 0);
    const o = await buy(beats[4].id, 'basic_lease', { discountCode: 'LAUNCH20' });
    assert.strictEqual(paypal.orders.get(o.paypalOrderId)!.value, '39.99');
    assert.strictEqual(count(`SELECT used_count AS n FROM discount_codes WHERE code = 'LAUNCH20'`), 1);
    assert.strictEqual((await checkout(beats[4].id, 'basic_lease', { discountCode: 'LAUNCH20' })).status, 400);
  });

  await test('A cart with several beats is one order: one payment, a share per beat, a license and a link for each', async () => {
    await api('POST', '/api/admin/discounts', { code: 'CART10', kind: 'percent', amount: 10, min_subtotal_usd: 90 }, admin);
    const one = [{ beatId: beats[4].id, licenseSlug: 'basic_lease' }];
    const two = [...one, { beatId: beats[5].id, licenseSlug: 'basic_lease' }];
    const small = await api('POST', '/api/checkout/discount', { code: 'CART10', items: one });
    assert.strictEqual(small.status, 400);
    assert.match(small.data.error, /90\.00/);
    const quote = (await api('POST', '/api/checkout/discount', { code: 'cart10', items: two })).data;
    assert.deepStrictEqual([quote.subtotalUsd, quote.discountUsd, quote.totalUsd], [99.98, 10, 89.98]);

    const twice = await checkout('', '', { beatId: undefined, licenseSlug: undefined, items: [one[0], one[0]] });
    assert.strictEqual(twice.status, 400, 'the same beat twice');

    // The browser cannot set prices: unknown fields are ignored and the database price is charged.
    const o = await buy('', '', { beatId: undefined, licenseSlug: undefined, items: two.map((i) => ({ ...i, price: 1 })), discountCode: 'CART10', totalUsd: 1 });
    assert.strictEqual(o.cap.data.status, 'paid');
    assert.strictEqual(paypal.orders.get(o.paypalOrderId)!.value, '89.98');
    const view = (await lookup(o)).data;
    assert.strictEqual(view.items.length, 2);
    assert.strictEqual(Math.round((view.items[0].paid_usd + view.items[1].paid_usd) * 100), 8998);
    for (const item of view.items) {
      const file = await fetch(base + item.download.mp3_url);
      assert.strictEqual(file.status, 200);
      await file.arrayBuffer();
      const pdf = await fetch(`${base}/api/orders/${o.orderNumber}/license.pdf?token=${o.accessToken}&item=${item.id}`);
      assert.strictEqual(pdf.headers.get('content-type'), 'application/pdf');
      assert.ok(pdf.headers.get('content-disposition')!.includes(item.slug));
    }
    const html = await (await fetch(`${base}/api/orders/${o.orderNumber}/receipt.html?token=${o.accessToken}`)).text();
    for (const item of view.items) assert.ok(html.includes(item.title), `${item.title} on the receipt`);
    assert.ok(!html.includes('{{'));
    assert.strictEqual((await fetch(`${base}/api/orders/${o.orderNumber}/receipt.pdf?token=${o.accessToken}`)).status, 200);

    const old = view.items.map((i: Json) => i.download.token);
    const renewed = (await api('POST', `/api/orders/${o.orderNumber}/regenerate-download`, { token: o.accessToken })).data;
    assert.strictEqual(renewed.downloads.length, 2);
    assert.strictEqual((await fetch(`${base}/api/downloads/${old[1]}/mp3`)).status, 403, 'old links are revoked');
    assert.strictEqual((await fetch(base + renewed.downloads[1].mp3_url)).status, 200);

    // Another order's token opens nothing here.
    const other = (await checkout(beats[4].id, 'basic_lease')).data;
    assert.strictEqual((await fetch(`${base}/api/orders/${o.orderNumber}/license.pdf?token=${other.accessToken}`)).status, 403);

    const top = (await api('GET', '/api/admin/insights?range=all', undefined, admin)).data;
    assert.ok(top.best_selling.some((b: Json) => b.id === beats[5].id && b.revenue === view.items[1].paid_usd));
  });

  await test('Promo codes can be edited, paused and never bring a total below one cent', async () => {
    const made = (await api('POST', '/api/admin/discounts', { code: 'BIGOFF', kind: 'fixed', amount: 500 }, admin)).data.discount;
    const items = [{ beatId: beats[4].id, licenseSlug: 'basic_lease' }];
    assert.strictEqual((await api('POST', '/api/checkout/discount', { code: 'BIGOFF', items })).data.totalUsd, 0.01);
    assert.strictEqual((await api('PATCH', `/api/admin/discounts/${made.id}`, { amount: 5, min_subtotal_usd: 20 }, admin)).status, 200);
    assert.strictEqual((await api('POST', '/api/checkout/discount', { code: 'BIGOFF', items })).data.totalUsd, 44.99);
    assert.strictEqual((await api('PATCH', `/api/admin/discounts/${made.id}`, { kind: 'percent', amount: 99 }, admin)).status, 400);
    await api('PATCH', `/api/admin/discounts/${made.id}`, { active: false }, admin);
    assert.strictEqual((await api('POST', '/api/checkout/discount', { code: 'BIGOFF', items })).status, 400);
    assert.strictEqual((await api('PATCH', `/api/admin/discounts/${made.id}`, { active: true })).status, 401);
  });

  await test('The launch check reports what is missing without revealing any secret', async () => {
    assert.strictEqual((await api('GET', '/api/admin/launch-check')).status, 401);
    const { status, data } = await api('GET', '/api/admin/launch-check', undefined, admin);
    assert.strictEqual(status, 200);
    const state = Object.fromEntries(data.items.map((i: Json) => [i.id, i.state]));
    assert.strictEqual(state.paypal_secret, 'ready');
    assert.strictEqual(state.email_key, 'missing');
    assert.strictEqual(state.own_beats, 'missing', 'demo tracks do not count as a catalog');
    assert.strictEqual(data.webhookUrl, 'https://store.example/api/webhooks/paypal');
    assert.ok(data.score > 0 && data.score < 100);
    const text = JSON.stringify(data);
    for (const secret of ['mock-secret', 'mock-webhook', 'PlatformTests2026!', 'private-admin@example.com']) assert.ok(!text.includes(secret), secret);
  });

  await test('A reported Hosted Button payment stays pending until an administrator verifies it with PayPal', async () => {
    const o = (await checkout(beats[4].id, 'basic_lease')).data;
    const notice = await api('POST', `/api/orders/${o.orderNumber}/payment-notice`, { accessToken: o.accessToken, transactionId: '5TY05013RG002845M' });
    assert.strictEqual(notice.status, 200);
    assert.strictEqual((await lookup(o)).data.order.payment_status, 'pending');
    const url = `/api/admin/orders/${o.orderNumber}/confirm-payment`;
    const body = { transactionId: '5TY05013RG002845M', amountUsd: 49.99, confirmed: true };
    assert.strictEqual((await api('POST', url, body)).status, 401);
    assert.strictEqual((await api('POST', url, body, admin)).status, 422, 'unknown to PayPal');
    paypal.addHostedPayment('5TY05013RG002845M', '49.99');
    assert.strictEqual((await api('POST', url, body, admin)).data.status, 'paid');
    const other = (await checkout(beats[4].id, 'basic_lease')).data;
    assert.strictEqual((await api('POST', `/api/admin/orders/${other.orderNumber}/confirm-payment`, body, admin)).status, 409);
  });

  await test('Drafts, scheduled releases and private beats never reach the public API', async () => {
    const target = beats[5];
    const hidden = async () => {
      const listed = ((await api('GET', '/api/beats')).data.beats as Json[]).some((b) => b.id === target.id);
      const byId = (await api('GET', `/api/beats/${target.id}`)).status;
      const preview = (await api('GET', `/api/beats/${target.id}/preview`)).status;
      const buyable = (await checkout(target.id, 'basic_lease')).status;
      return !listed && byId === 404 && preview === 404 && buyable === 409;
    };
    await api('POST', `/api/admin/beats/${target.id}/status`, { action: 'unpublish' }, admin);
    assert.ok(await hidden(), 'draft');
    await api('POST', `/api/admin/beats/${target.id}/status`, { action: 'publish' }, admin);
    await api('PATCH', `/api/admin/beats/${target.id}`, { release_at: new Date(Date.now() + 86_400_000).toISOString() }, admin);
    assert.ok(await hidden(), 'scheduled');
    await api('PATCH', `/api/admin/beats/${target.id}`, { release_at: '', is_vault: true }, admin);
    assert.ok(await hidden(), 'vault only');
  });

  await test('Vault links: password, download switch, statistics, expiry and revoke', async () => {
    const body = { title: 'For A&R', recipient_name: 'Label', message: 'Two ideas.', password: 'open-sesame', allow_download: false, stream_source: 'master', beat_ids: [beats[5].id, beats[4].id] };
    assert.strictEqual((await api('POST', '/api/admin/vaults', body)).status, 401);
    const made = (await api('POST', '/api/admin/vaults', body, admin)).data.vault;
    assert.ok(made.token.length >= 40);
    assert.strictEqual(made.password_hash, undefined);
    const locked = await api('GET', `/api/vault/${made.token}`);
    assert.deepStrictEqual(locked.data, { locked: true });
    assert.match(locked.res.headers.get('x-robots-tag') || '', /noindex/);
    assert.strictEqual((await api('GET', `/api/vault/${made.token}/tracks/${beats[5].id}/stream`)).status, 404);
    assert.strictEqual((await api('POST', `/api/vault/${made.token}/unlock`, { password: 'nope' })).status, 401);
    const open = (await api('POST', `/api/vault/${made.token}/unlock`, { password: 'open-sesame' }, { 'x-visitor': 'visitor-abcdef' })).data;
    assert.strictEqual(open.vault.tracks.length, 2);
    const track = open.vault.tracks[0];
    assert.strictEqual(track.download_url, null);
    const part = await fetch(base + track.stream_url, { headers: { Range: 'bytes=0-99' } });
    assert.strictEqual(part.status, 206);
    assert.match(part.headers.get('cache-control') || '', /no-store/);
    assert.strictEqual((await fetch(base + track.stream_url.replace('/stream', '/download'))).status, 403);
    assert.strictEqual((await fetch(`${base}/api/vault/${made.token}/tracks/${beats[0].id}/stream?key=${open.key}`)).status, 404, 'only shared tracks');
    await api('POST', track.stream_url.replace('/stream', '/played'), {}, { 'x-visitor': 'visitor-abcdef' });

    await api('PATCH', `/api/admin/vaults/${made.id}`, { ...body, password: undefined, allow_download: true }, admin);
    const dl = await fetch(base + track.stream_url.replace('/stream', '/download'));
    assert.strictEqual(dl.status, 200);
    assert.match(dl.headers.get('content-disposition') || '', /attachment/);
    await dl.arrayBuffer();
    const stats = (await api('GET', '/api/admin/vaults', undefined, admin)).data.vaults[0].stats;
    assert.deepStrictEqual([stats.opens, stats.plays, stats.downloads, stats.listeners], [1, 1, 1, 1]);

    await api('POST', `/api/admin/vaults/${made.id}/revoke`, {}, admin);
    const revoked = await api('GET', `/api/vault/${made.token}`);
    const unknown = await api('GET', `/api/vault/${'x'.repeat(40)}`);
    assert.strictEqual(revoked.status, 404);
    assert.deepStrictEqual(revoked.data, unknown.data);
    await api('POST', `/api/admin/vaults/${made.id}/revoke`, { revoked: false }, admin);
    await api('PATCH', `/api/admin/vaults/${made.id}`, { ...body, expires_at: '2020-01-01T00:00:00Z' }, admin);
    assert.strictEqual((await api('GET', `/api/vault/${made.token}`)).status, 404);
  });

  await test('Uploads are checked by content, measured for real, and masters cannot be published as previews', async () => {
    const wav = (seconds: number, freq: number) => {
      const n = 44100 * seconds;
      const b = Buffer.alloc(44 + n * 2);
      b.write('RIFF', 0);
      b.writeUInt32LE(36 + n * 2, 4);
      b.write('WAVEfmt ', 8);
      b.writeUInt32LE(16, 16);
      b.writeUInt16LE(1, 20);
      b.writeUInt16LE(1, 22);
      b.writeUInt32LE(44100, 24);
      b.writeUInt32LE(88200, 28);
      b.writeUInt16LE(2, 32);
      b.writeUInt16LE(16, 34);
      b.write('data', 36);
      b.writeUInt32LE(n * 2, 40);
      // Silence first, then a tone, so a real waveform is easy to tell from an invented one.
      for (let i = n / 2; i < n; i++) b.writeInt16LE(Math.round(Math.sin((i / 44100) * freq * 6.283) * 20000), 44 + i * 2);
      return b;
    };
    const mp3 = fs.readFileSync(path.resolve('server/seed-audio', fs.readdirSync('server/seed-audio').filter((f) => f.endsWith('.mp3'))[0]));
    const zip = Buffer.concat([Buffer.from('PK\x05\x06', 'latin1'), Buffer.alloc(18)]);
    const cover = await sharp({ create: { width: 1600, height: 1000, channels: 3, background: '#222' } }).png().toBuffer();
    const send = (files: Record<string, [Buffer, string]>, fields: Record<string, string>, headers: Record<string, string> = admin) => {
      const form = new FormData();
      for (const [k, v] of Object.entries(fields)) form.append(k, v);
      for (const [k, [buf, name]] of Object.entries(files)) form.append(k, new Blob([new Uint8Array(buf)]), name);
      return fetch(`${base}/api/admin/beats`, { method: 'POST', headers, body: form }).then(async (r) => ({ status: r.status, data: (await r.json()) as Json }));
    };
    const fields = { title: 'Upload Test', bpm: '150', musical_key: 'A Minor', genre: 'Trap', tags: 'a, b, a', status: 'published' };
    const all = { previewFile: [wav(4, 220), 'tagged.wav'], wavFile: [wav(4, 440), 'master.wav'], mp3File: [mp3, 'master.mp3'], zipFile: [zip, 'stems.zip'], coverFile: [cover, 'cover.png'] } as Record<string, [Buffer, string]>;

    assert.strictEqual((await send(all, fields, {})).status, 401);
    assert.strictEqual((await send({ ...all, mp3File: [Buffer.from('<?php echo 1; ?>'), 'shell.mp3'] }, fields)).status, 400);
    assert.strictEqual((await send({ ...all, mp3File: [mp3, 'page.html'] }, fields)).status, 400);
    assert.strictEqual((await send({ ...all, previewFile: [wav(4, 440), 'same.wav'] }, fields)).status, 400);
    assert.strictEqual((await send({ previewFile: all.previewFile }, fields)).status, 400, 'cannot publish without deliverables');
    assert.strictEqual((await send(all, { ...fields, bpm: 'fast' })).status, 400);

    const ok = await send(all, fields);
    assert.strictEqual(ok.status, 201, JSON.stringify(ok.data));
    const beat = ok.data.beat;
    assert.strictEqual(beat.duration_sec, 4);
    assert.deepStrictEqual(beat.tags, ['a', 'b']);
    const half = beat.waveform.length / 2;
    assert.ok(Math.max(...beat.waveform.slice(0, half - 2)) < Math.min(...beat.waveform.slice(half + 2)));
    const img = await fetch(base + beat.cover_url);
    assert.strictEqual(img.headers.get('content-type'), 'image/webp');
    assert.strictEqual(fs.readdirSync(path.join(process.env.STORAGE_DIR!, 'incoming')).length, 0, 'rejected uploads are removed');
  });

  await test('Public configuration contains no private settings or secrets', async () => {
    const text = JSON.stringify((await api('GET', '/api/config')).data);
    for (const secret of ['private-admin@example.com', 'mock-secret', 'mock-webhook', 'admin_password_hash', 'email_from', 'defaults_version']) {
      assert.ok(!text.includes(secret), secret);
    }
    const beatText = JSON.stringify((await api('GET', '/api/beats')).data);
    for (const field of ['private_wav_path', 'private_mp3_path', 'private_zip_path', '_untagged']) assert.ok(!beatText.includes(field), field);
  });

  await test('Search metadata: unique titles, sold beats gone, private pages excluded', async () => {
    const live = resolvePageMeta(`/beat/${beats[0].slug}`, 'https://store.example');
    assert.strictEqual(live.status, 200);
    assert.ok(live.title.includes(beats[0].title) && live.title.includes(String(beats[0].bpm)));
    assert.strictEqual(live.canonical, `https://store.example/beat/${beats[0].slug}`);
    assert.strictEqual(resolvePageMeta(`/beat/${beats[3].slug}`, 'https://x').status, 410);
    assert.strictEqual(resolvePageMeta('/beat/none', 'https://x').status, 404);
    for (const p of ['/studio-admin', '/vault/abc', '/orders', '/cart']) assert.strictEqual(resolvePageMeta(p, 'https://x').noindex, true);
    const map = (await api('GET', '/sitemap.xml')).data.text as string;
    assert.ok(map.includes(`/beat/${beats[0].slug}<`) && !map.includes(beats[3].slug) && !map.includes('vault') && !map.includes('admin'));
    const legacy = await api('GET', `/?track=${beats[0].slug}`);
    assert.strictEqual(legacy.status, 301);
    assert.strictEqual(legacy.res.headers.get('location'), `/beat/${beats[0].slug}`);
    assert.strictEqual((await fetch(`${base}/og/${beats[0].slug}.jpg`)).headers.get('content-type'), 'image/jpeg');
  });

  await test('Plays are counted once per visitor and only for public beats', async () => {
    const send = (beatId: string) => api('POST', '/api/analytics/play', { beatId, sessionId: 'listener-000001' });
    assert.strictEqual((await send(beats[0].id)).data.recorded, true);
    assert.strictEqual((await send(beats[0].id)).data.recorded, false);
    assert.strictEqual((await send(beats[3].id)).data.recorded, false);
  });

  await test('CSV export neutralises spreadsheet formulas', async () => {
    await checkout(beats[0].id, 'basic_lease', { customerName: '=HYPERLINK("http://evil")' });
    const csv = (await api('GET', '/api/admin/export/orders.csv', undefined, admin)).data.text as string;
    assert.ok(csv.includes(`"'=HYPERLINK(""http://evil"")"`));
    assert.strictEqual((await api('GET', '/api/admin/export/orders.csv')).status, 401);
  });

  await test('Generated demo tracks cannot be sold in production', () => {
    const row = getDb().prepare(`SELECT * FROM beats WHERE id = ?`).get(beats[0].id) as Parameters<typeof getPurchaseBlocker>[0];
    assert.strictEqual(getPurchaseBlocker(row), null);
    process.env.NODE_ENV = 'production';
    const blocked = getPurchaseBlocker(row);
    process.env.NODE_ENV = 'test';
    assert.strictEqual(blocked?.code, 'demo');
  });

  await test('Settings reject invalid values and every earlier theme is still available unchanged', async () => {
    const patch = (b: Json) => api('PATCH', '/api/admin/settings', b, admin);
    assert.strictEqual((await patch({ accent_color: 'red;}body{display:none' })).status, 400);
    assert.strictEqual((await patch({ font_style: 'comic' })).status, 400);
    const forest = THEME_PRESETS.find((p) => p.id === 'forest_emerald')!;
    assert.deepStrictEqual([forest.bg_color, forest.accent_color, forest.secondary_accent_color], ['#040D09', '#10B981', '#F472B6']);
    const { id, label: _label, ...colors } = forest;
    assert.strictEqual((await patch({ theme_preset: id, ...colors })).status, 200);
    assert.strictEqual((await api('GET', '/api/config')).data.site.bg_color, '#040D09');
    assert.deepStrictEqual(THEME_PRESETS.map((p) => p.id), ['forest_emerald', 'obsidian_emerald', 'obsidian_signal', 'velvet_rose', 'rose_emerald_reverse', 'obsidian_classic']);
  });

  await test('Visitors: totals count everyone, one pin per place, country-only visits still get a pin, an open tab adds no page views', async () => {
    const db = getDb();
    db.prepare(`DELETE FROM site_visitors`).run();
    const add = db.prepare(`INSERT INTO site_visitors (session_id, country_code, country_name, city, region, latitude, longitude, page_path, referrer, device_type, ip_hash, visit_count, first_seen_at, last_seen_at) VALUES (?, 'US', 'United States', 'Atlanta', '', 33.749, -84.388, '/', '', 'mobile', '', 2, ?, ?)`);
    const now = new Date().toISOString();
    const earlier = new Date(Date.now() - 3 * 3_600_000).toISOString();
    db.transaction(() => { for (let i = 0; i < 700; i++) add.run(`bulk_visitor_${i}`, earlier, i < 3 ? now : earlier); })();
    const visit = (sessionId: string, headers: Record<string, string>, extra: Json = {}) => api('POST', '/api/analytics/visit', { sessionId, pagePath: '/', ...extra }, headers);
    await visit('country_only_visitor', { 'cf-ipcountry': 'BR' });
    await visit('unknown_visitor_1', {});
    await visit('unknown_visitor_1', {}, { heartbeat: true });
    const { data } = await api('GET', '/api/admin/visitors?range=24h', undefined, admin);
    assert.deepStrictEqual(data.summary, { activeNow: 5, totalVisitors: 702, totalPageViews: 1402, countriesCount: 2, unknownLocation: 1 });
    assert.strictEqual(data.countries[0].visitors, 700);
    assert.strictEqual(data.mapPoints.length, 2);
    const brazil = data.mapPoints.find((p: Json) => p.country_code === 'BR');
    assert.ok(brazil.approximate && brazil.latitude < 0 && brazil.longitude < -40);
    assert.strictEqual(data.mapPoints.find((p: Json) => p.country_code === 'US').visitors, 700);
    assert.ok(!JSON.stringify(data).includes('bulk_visitor'), 'session ids stay on the server');
  });

  await test('Data survives a restart, and a backup restores the earlier state', async () => {
    const before = count(`SELECT COUNT(*) AS n FROM orders`);
    closeDatabase();
    await initDatabase();
    assert.strictEqual(count(`SELECT COUNT(*) AS n FROM orders`), before);
    const file = createDatabaseBackup('manual')!;
    await checkout(beats[0].id, 'basic_lease');
    assert.strictEqual(count(`SELECT COUNT(*) AS n FROM orders`), before + 1);
    await restoreDatabaseBackup(path.basename(file));
    assert.strictEqual(count(`SELECT COUNT(*) AS n FROM orders`), before);
    assert.ok(listDatabaseBackups().length >= 2, 'a safety copy is made before restoring');
    assert.strictEqual((await api('GET', '/api/admin/backups/..%2Fmain.db', undefined, admin)).status, 404);
  });

  await test('Repeated wrong passwords are slowed down', async () => {
    const ip = { 'x-forwarded-for': '198.51.100.7' };
    const codes: number[] = [];
    for (let i = 0; i < 12; i++) codes.push((await api('POST', '/api/admin/login', { password: `wrong-${i}` }, ip)).status);
    assert.strictEqual(codes[0], 401);
    assert.strictEqual(codes[11], 429);
  });

  for (const [fixture, expectation] of [
    ['v2-customized', { accent: '#FF00AA', bg: '#040D09', headline: 'My own headline' }],
    ['v2-untouched', { accent: '#10B981', bg: '#040D09', headline: 'Futuristic Underground' }],
  ] as const) {
    await test(`Upgrading a ${fixture} database keeps orders, licenses, files and choices`, () => {
      const dir = path.join(ROOT, fixture);
      fs.mkdirSync(dir, { recursive: true });
      const db = path.join(dir, 'store.db');
      fs.writeFileSync(db, zlib.gunzipSync(fs.readFileSync(`tests/fixtures/${fixture}.sqlite.gz`)));
      const out = execFileSync(process.execPath, ['--import', 'tsx', 'tests/upgrade-probe.ts'], {
        encoding: 'utf8',
        env: { ...process.env, DATABASE_PATH: db, STORAGE_DIR: path.join(dir, 'storage') },
      });
      const r = JSON.parse(out.trim().split('\n').pop()!) as Json;
      assert.strictEqual(r.settings.accent_color, expectation.accent);
      assert.strictEqual(r.settings.bg_color, expectation.bg);
      assert.strictEqual(r.settings.hero_headline, expectation.headline);
      assert.deepStrictEqual(r.orders.map((o: Json) => [o.order_number, o.payment_status]), [['DIL0-2026-000001', 'paid'], ['DIL0-2026-000002', 'paid']]);
      assert.strictEqual(r.entitlements, 2);
      assert.strictEqual(r.receipts, 2);
      assert.strictEqual(r.contractsUnchanged, true);
      assert.strictEqual(r.sold, 1);
      assert.strictEqual(r.beats, 6, 'no demo beats are added to an existing store');
      assert.ok(r.backups >= 1, 'a backup is made before migrating');
      assert.strictEqual(r.nextOrder, `DIL0-${new Date().getFullYear()}-${new Date().getFullYear() === 2026 ? '000003' : '000001'}`);
      assert.deepStrictEqual(r.buttons, ['PZJ83EHPPB5LN', 'QB2KMZ75PUNU6']);
    });
  }

  console.log(`\n${passed} passed, ${failed} failed.`);
} finally {
  server.close();
  paypal.close();
  closeDatabase();
  fs.rmSync(ROOT, { recursive: true, force: true });
  process.exit(failed ? 1 : 0);
}
