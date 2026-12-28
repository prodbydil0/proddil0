import express from 'express';
import fs from 'fs';
import path from 'path';
import crypto from 'crypto';
import { z } from 'zod';
import { getDb, logAdminAudit } from './db';
import {
  getAdminAuthStatus,
  hashPassword,
  verifyAdminCredentials,
  signAdminToken,
  verifyAdminToken,
  requireAdmin,
  signOrderAccessToken,
  verifyOrderAccessToken,
} from './auth';
import { PRIVATE_BEATS_DIR, PRIVATE_UPLOADS_DIR, PRIVATE_DELIVERABLES_DIR, PUBLIC_UPLOADS_DIR, resolveConfinedPath } from './storage';
import {
  CheckoutError,
  MAX_CART_ITEMS,
  PAYPAL_PUBLIC_CLIENT_ID,
  cancelPendingOrder,
  isOrdersApiEnabled,
  isDemoModeAllowed,
  createPendingCheckoutOrder,
  createDynamicPayPalOrder,
  captureAndVerifyPayPalOrder,
  finalizeVerifiedPayment,
  reconcilePayPalOrder,
  reportHostedPayment,
  verifyAndHandlePayPalWebhook,
  releaseExpiredReservations,
} from './paypal';
import { buildReceiptPdfBuffer } from './pdf';
import { buildItemLicensePdf, buildOrderReceiptPreview, getEmailConfig, licenseFilename, resendEmailLog, sendOrderConfirmedEmails, sendServiceNotificationEmail } from './email';
import { SERVICE_ORDER_STATUSES, THEME_PRESETS } from '../src/types';
import { resolveVisitorGeo } from './geo';
import { adminBeatRoutes, publicBeatRoutes, uploadToIncoming } from './beats';
import { adminVaultRoutes, publicVaultRoutes } from './vault';
import { adminInsightRoutes, recordPlay } from './insights';
import { discountsAvailable, resolveDiscount, type DiscountTarget } from './discounts';
import { beatItemsOf, currentDownloads, downloadUrls, issueDownloads } from './orderItems';
import { buildLaunchCheck } from './launch';
import { contentMatchesExtension, processUploadedImage } from './media';
import { getSetupCode, isLoopbackRequest, rateLimit } from './security';

/** Settings the storefront needs. Anything not listed here never leaves the server without admin rights. */
const PRIVATE_SETTING_KEYS = new Set(['admin_password_hash', 'admin_notification_email', 'email_from', 'email_provider', 'defaults_version']);

const SOCIAL_SETTING_KEYS = new Set([
  'instagram_url',
  'youtube_url',
  'telegram_url',
  'beatstars_url',
  'spotify_url',
  'soundcloud_url',
  'discord_url',
]);

function sanitizeSocialUrl(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) return '';
  if (/^(javascript|data|vbscript):/i.test(trimmed)) return '';
  const candidate = /^https?:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`;
  try {
    const parsed = new URL(candidate);
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return '';
    return parsed.toString();
  } catch {
    return '';
  }
}

function safeJsonParse<T>(raw: string | null | undefined, fallback: T): T {
  if (!raw) return fallback;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

function getAllSettingsMap(): Record<string, string> {
  const db = getDb();
  const rows = db.prepare(`SELECT key, value_json FROM site_settings`).all() as Array<{
    key: string;
    value_json: string;
  }>;
  const out: Record<string, string> = {};
  for (const r of rows) {
    if (r.key === 'admin_password_hash') continue;
    const val = safeJsonParse<unknown>(r.value_json, '');
    out[r.key] = typeof val === 'string' ? val : JSON.stringify(val);
  }
  return out;
}

const serviceUploadMiddleware = uploadToIncoming(150, (_field, ext) =>
  ['.wav', '.mp3', '.zip', '.flac', '.aiff', '.aif', '.m4a'].includes(ext) ? null : 'Use a WAV, MP3, ZIP, FLAC, AIFF or M4A file.',
);
const adminImageUpload = uploadToIncoming(25, (_field, ext) => (['.jpg', '.jpeg', '.png', '.webp'].includes(ext) ? null : 'Use a JPG, PNG or WebP image.'));
const deliverableUpload = uploadToIncoming(1024, (_field, ext) => (['.wav', '.mp3', '.zip', '.pdf'].includes(ext) ? null : 'Use a WAV, MP3, ZIP or PDF file.'));

/** What a buyer may see about their own order. Snapshots, review notes and session data stay out. */
const ORDER_PUBLIC_FIELDS = [
  'order_number', 'item_type', 'beat_title', 'beat_slug', 'beat_bpm', 'beat_key', 'beat_cover_url', 'license_name', 'license_slug', 'service_slug', 'service_name',
  'customer_name', 'customer_email', 'subtotal_usd', 'discount_usd', 'discount_code', 'tax_usd', 'total_usd', 'refunded_usd', 'currency', 'payment_method', 'payment_status',
  'paypal_capture_id', 'paypal_hosted_button_id', 'customer_reported_tx', 'customer_reported_at', 'created_at', 'paid_at',
];
/** admin_notes are the "Producer notes" that are also emailed to the customer, so they are meant to be read. */
const PROJECT_PUBLIC_FIELDS = [
  'id', 'service_slug', 'status', 'artist_name', 'song_title', 'preferred_genre', 'artist_inspiration', 'reference_tracks', 'preferred_bpm', 'preferred_key', 'mood',
  'creative_direction', 'additional_notes', 'admin_notes', 'completed_license_notes', 'created_at', 'updated_at',
];

/** Orders that entitle the buyer to files and documents. A partial refund does not take them away. */
const isFulfilled = (order: Record<string, unknown>) => order.payment_status === 'paid' || order.payment_status === 'partially_refunded';

function sendError(res: express.Response, err: unknown, fallback: string): void {
  if (err instanceof CheckoutError) {
    res.status(err.statusCode).json({ error: err.message, code: err.code });
    return;
  }
  console.error(`[api] ${fallback} ${(err as Error).message}`);
  res.status(500).json({ error: fallback });
}

export function createApiRouter(): express.Router {
  const router = express.Router();
  const minutes = (n: number) => n * 60 * 1000;
  const loginLimit = rateLimit({ name: 'login', windowMs: minutes(15), max: 10 });
  const checkoutLimit = rateLimit({ name: 'checkout', windowMs: minutes(10), max: 40 });
  const lookupLimit = rateLimit({ name: 'lookup', windowMs: minutes(10), max: 40 });
  const beaconLimit = rateLimit({ name: 'beacon', windowMs: minutes(5), max: 120 });

  router.get('/health', (_req, res) => {
    try {
      getDb().prepare('SELECT 1').get();
      fs.accessSync(PRIVATE_BEATS_DIR, fs.constants.W_OK);
      res.setHeader('Cache-Control', 'no-store');
      res.json({ status: 'ok', uptime_seconds: Math.round(process.uptime()) });
    } catch {
      res.status(503).json({ status: 'error' });
    }
  });

  router.use(publicBeatRoutes());
  router.use('/vault', publicVaultRoutes());
  router.use('/admin/beats', adminBeatRoutes());
  router.use('/admin/vaults', adminVaultRoutes());

  // =========================================================================
  // 1. PUBLIC CONFIG & CATALOG
  // =========================================================================
  router.get('/config', (_req, res) => {
    const db = getDb();
    releaseExpiredReservations();
    const settings = Object.fromEntries(Object.entries(getAllSettingsMap()).filter(([k]) => !PRIVATE_SETTING_KEYS.has(k)));
    const licenses = db.prepare(`SELECT * FROM licenses ORDER BY price_usd ASC`).all() as Array<
      Record<string, unknown>
    >;
    const services = db.prepare(`SELECT * FROM service_configs ORDER BY price_usd ASC`).all() as Array<
      Record<string, unknown>
    >;

    res.json({
      site: {
        ...settings,
        brand_name: settings.brand_name || 'prod.dil0',
        tagline: settings.tagline || 'Independent Music Production & Licensing',
        hero_headline: settings.hero_headline || 'Heavy beats. Clear licenses.',
        hero_subheadline: settings.hero_subheadline || '',
        hero_image_url: settings.hero_image_url || '',
        support_email: getEmailConfig().supportEmail,
        paypal_client_id: PAYPAL_PUBLIC_CLIENT_ID,
        paypal_mode: process.env.PAYPAL_MODE || 'live',
        paypal_orders_api_enabled: isOrdersApiEnabled(),
        discounts_enabled: discountsAvailable(),
      },
      licenses: licenses.map(({ included_files_json: _files, terms_json: _terms, ...l }) => ({
        ...l,
        included_files: safeJsonParse<string[]>(_files as string, []),
        terms: safeJsonParse<Record<string, string>>(_terms as string, {}),
      })),
      services,
    });
  });

  // Public visitor tracking beacon (client storefront only — never stores raw IPs)
  const visitSchema = z.object({
    sessionId: z
      .string()
      .min(8)
      .max(128)
      .regex(/^[a-zA-Z0-9_-]+$/),
    pagePath: z.string().min(1).max(200).optional(),
    referrer: z.string().max(300).optional(),
    deviceType: z.enum(['mobile', 'tablet', 'desktop']).optional(),
  });

  router.post('/analytics/visit', beaconLimit, async (req, res) => {
    const parsed = visitSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Invalid visit payload.' });
      return;
    }

    const rawPath = parsed.data.pagePath || '/';
    // Order numbers are dropped, and private vault links are never written to the visitor log.
    const safePath = rawPath.startsWith('/') ? rawPath.split('?')[0].slice(0, 120).replace(/^\/orders\/.*/, '/orders') : '/';
    if (/^\/(studio-admin|admin|vault)(\/|$)/.test(safePath)) {
      res.json({ recorded: false });
      return;
    }

    try {
      const geo = await resolveVisitorGeo(req);
      const db = getDb();
      const nowIso = new Date().toISOString();
      const existing = db
        .prepare(`SELECT session_id, page_path, last_seen_at, country_code, latitude, longitude FROM site_visitors WHERE session_id = ?`)
        .get(parsed.data.sessionId) as
        | {
            session_id: string;
            page_path: string;
            last_seen_at: string;
            country_code: string;
            latitude: number | null;
            longitude: number | null;
          }
        | undefined;

      const deviceType = parsed.data.deviceType || 'desktop';
      const safeRef = (parsed.data.referrer || '').slice(0, 240);

      if (!existing) {
        db.prepare(
          `INSERT INTO site_visitors
           (session_id, country_code, country_name, city, region, latitude, longitude, page_path, referrer, device_type, ip_hash, visit_count, first_seen_at, last_seen_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?)`,
        ).run(
          parsed.data.sessionId,
          geo.country_code,
          geo.country_name,
          geo.city,
          geo.region,
          geo.latitude,
          geo.longitude,
          safePath,
          safeRef,
          deviceType,
          geo.ip_hash,
          nowIso,
          nowIso,
        );
      } else {
        const elapsedMs = Date.now() - new Date(existing.last_seen_at).getTime();
        const shouldIncrement = existing.page_path !== safePath || elapsedMs > 30_000;
        const keepOldGeo = geo.country_code === 'XX' && existing.country_code !== 'XX';
        const nextLat = keepOldGeo ? existing.latitude : (geo.latitude ?? existing.latitude);
        const nextLng = keepOldGeo ? existing.longitude : (geo.longitude ?? existing.longitude);

        db.prepare(
          `UPDATE site_visitors
           SET country_code = CASE WHEN ? = 1 THEN country_code ELSE ? END,
               country_name = CASE WHEN ? = 1 THEN country_name ELSE ? END,
               city = CASE WHEN ? = 1 THEN city ELSE ? END,
               region = CASE WHEN ? = 1 THEN region ELSE ? END,
               latitude = ?,
               longitude = ?,
               page_path = ?,
               device_type = ?,
               ip_hash = COALESCE(NULLIF(?, ''), ip_hash),
               visit_count = visit_count + ?,
               last_seen_at = ?
           WHERE session_id = ?`,
        ).run(
          keepOldGeo ? 1 : 0,
          geo.country_code,
          keepOldGeo ? 1 : 0,
          geo.country_name,
          keepOldGeo ? 1 : 0,
          geo.city,
          keepOldGeo ? 1 : 0,
          geo.region,
          nextLat,
          nextLng,
          safePath,
          deviceType,
          geo.ip_hash,
          shouldIncrement ? 1 : 0,
          nowIso,
          parsed.data.sessionId,
        );
      }

      res.status(200).json({ recorded: true });
    } catch {
      res.status(200).json({ recorded: false });
    }
  });

  router.post(['/beats/:id/play', '/analytics/play'], beaconLimit, (req, res) => {
    const beatId = String(req.params.id || req.body?.beatId || '');
    const sessionId = String(req.body?.sessionId || '');
    if (!/^[a-zA-Z0-9_-]{8,128}$/.test(sessionId) || beatId.length > 80) {
      res.status(400).json({ error: 'Invalid play event.' });
      return;
    }
    res.json({ recorded: recordPlay(beatId, sessionId) });
  });

  // =========================================================================
  // 2. CHECKOUT, PAYPAL & WEBHOOKS
  // =========================================================================
  const cartSchema = z.array(z.object({ beatId: z.string().max(80), licenseSlug: z.enum(['basic_lease', 'exclusive_lease']) })).min(1).max(MAX_CART_ITEMS);
  const checkoutSchema = z.object({
    itemType: z.enum(['beat_license', 'service']),
    items: cartSchema.optional(),
    beatId: z.string().optional(),
    licenseSlug: z.enum(['basic_lease', 'exclusive_lease']).optional(),
    serviceSlug: z.enum(['mix_master', 'custom_beat']).optional(),
    customerName: z.string().trim().min(2).max(120),
    customerEmail: z.string().email().max(180),
    sessionToken: z.string().min(8).max(128),
    acceptedTerms: z.boolean(),
    discountCode: z.string().max(40).optional(),
    serviceDetails: z
      .object({
        artistName: z.string().max(120).optional(),
        songTitle: z.string().max(160).optional(),
        preferredGenre: z.string().max(120).optional(),
        artistInspiration: z.string().max(240).optional(),
        referenceTracks: z.string().max(500).optional(),
        preferredBpm: z.string().max(40).optional(),
        preferredKey: z.string().max(40).optional(),
        mood: z.string().max(120).optional(),
        creativeDirection: z.string().max(2000).optional(),
        additionalNotes: z.string().max(2000).optional(),
      })
      .optional(),
  });

  router.post('/checkout/orders', checkoutLimit, (req, res) => {
    const parsed = checkoutSchema.safeParse(req.body);
    if (!parsed.success) {
      const field = String(parsed.error.issues[0]?.path[0] || '');
      const hints: Record<string, string> = { customerName: 'Enter your name.', customerEmail: 'Enter a valid email address.' };
      res.status(400).json({ error: hints[field] || 'Some checkout details are missing.', field });
      return;
    }
    try {
      const created = createPendingCheckoutOrder(parsed.data);
      const accessToken = signOrderAccessToken(created.orderNumber, parsed.data.customerEmail);
      res.status(201).json({ ...created, accessToken });
    } catch (err) {
      sendError(res, err, 'The checkout could not be started. Nothing was charged.');
    }
  });

  router.post('/checkout/discount', lookupLimit, (req, res) => {
    const db = getDb();
    const priceOf = (target: string) =>
      ((db.prepare(`SELECT price_usd FROM licenses WHERE slug = ?`).get(target) || db.prepare(`SELECT price_usd FROM service_configs WHERE slug = ?`).get(target)) as { price_usd: number } | undefined)?.price_usd;
    // Prices always come from the database. The browser only says what is in the cart.
    const cart = cartSchema.safeParse(req.body?.items);
    const targets = cart.success ? cart.data.map((i) => i.licenseSlug as DiscountTarget) : [String(req.body?.target || '') as DiscountTarget];
    const lines = targets.map((target) => ({ target, priceUsd: priceOf(target) || 0 }));
    if (lines.some((l) => !l.priceUsd)) {
      res.status(400).json({ error: 'Unknown item.' });
      return;
    }
    try {
      const discount = resolveDiscount(db, String(req.body?.code || ''), lines);
      if (!discount) throw new CheckoutError('Enter a promo code.');
      res.json(discount);
    } catch (err) {
      sendError(res, err, 'The code could not be checked.');
    }
  });

  /** Payment actions need the token issued with the order. An order number alone is guessable. */
  const requireOrderToken: express.RequestHandler = (req, res, next) => {
    const orderNumber = String(req.params.orderNumber || req.body?.orderNumber || '').trim();
    const token = String(req.headers['x-order-token'] || req.body?.accessToken || '');
    if (!orderNumber || !verifyOrderAccessToken(token, orderNumber)) {
      res.status(403).json({ error: 'This checkout session has expired. Start again from the beat page.', code: 'order_token' });
      return;
    }
    next();
  };

  router.post('/paypal/create-order', checkoutLimit, requireOrderToken, async (req, res) => {
    if (!isOrdersApiEnabled()) {
      res.status(400).json({ error: 'Direct PayPal checkout is not configured.', code: 'paypal_not_configured' });
      return;
    }
    try {
      res.json(await createDynamicPayPalOrder(String(req.body.orderNumber).trim()));
    } catch (err) {
      sendError(res, err, 'PayPal could not start this payment. Nothing was charged.');
    }
  });

  router.post('/paypal/capture-order', checkoutLimit, requireOrderToken, async (req, res) => {
    const paypalOrderId = String(req.body?.paypalOrderId || '').trim();
    try {
      const outcome = await captureAndVerifyPayPalOrder(String(req.body.orderNumber).trim(), paypalOrderId);
      res.json({ verified: outcome.status === 'paid', ...outcome });
    } catch (err) {
      sendError(res, err, 'We could not confirm the payment yet. Check your order before paying again.');
    }
  });

  router.post('/orders/:orderNumber/refresh', lookupLimit, requireOrderToken, async (req, res) => {
    try {
      const outcome = await reconcilePayPalOrder(req.params.orderNumber);
      res.json({ status: outcome.status });
    } catch (err) {
      sendError(res, err, 'The payment status could not be checked right now.');
    }
  });

  router.post('/orders/:orderNumber/cancel', requireOrderToken, (req, res) => {
    res.json({ cancelled: cancelPendingOrder(req.params.orderNumber) });
  });

  router.post('/orders/:orderNumber/payment-notice', lookupLimit, requireOrderToken, async (req, res) => {
    const transactionId = String(req.body?.transactionId || '').trim().toUpperCase();
    if (!/^[A-Z0-9]{10,40}$/.test(transactionId)) {
      res.status(400).json({ error: 'Enter the transaction ID from your PayPal receipt. It has 17 letters and numbers.' });
      return;
    }
    try {
      await reportHostedPayment(req.params.orderNumber, transactionId);
      res.json({ received: true });
    } catch (err) {
      sendError(res, err, 'The transaction ID could not be saved.');
    }
  });

  router.post('/webhooks/paypal', async (req, res) => {
    try {
      const result = await verifyAndHandlePayPalWebhook(req.headers, req.body, (req as express.Request & { rawBody?: string }).rawBody);
      res.status(200).json(result);
    } catch (err) {
      const status = (err as { statusCode?: number }).statusCode || 500;
      res.status(status).json({ error: status < 500 ? (err as Error).message : 'Webhook processing failed.' });
    }
  });

  // Demo Mode Checkout Simulation (strictly blocked in production)
  router.post('/demo/simulate-payment', async (req, res) => {
    if (!isDemoModeAllowed()) {
      res.status(403).json({ error: 'Simulated payments are disabled in production.' });
      return;
    }
    const orderNumber = String(req.body?.orderNumber || '').trim();
    const outcome = String(req.body?.outcome || 'completed');
    const db = getDb();
    const order = db.prepare(`SELECT * FROM orders WHERE order_number = ?`).get(orderNumber) as
      | { id: string; order_number: string; total_usd: number; currency: string; customer_email: string; beat_id: string | null }
      | undefined;

    if (!order) {
      res.status(404).json({ error: 'Order not found.' });
      return;
    }

    if (outcome === 'failed') {
      const now = new Date().toISOString();
      db.prepare(`UPDATE orders SET payment_status = 'failed', updated_at = ? WHERE id = ?`).run(now, order.id);
      db.prepare(`UPDATE exclusive_reservations SET status = 'released' WHERE order_id = ?`).run(order.id);
      res.json({ simulated: true, status: 'failed', orderNumber });
      return;
    }

    try {
      const txId = `DEMO-TX-${crypto.randomBytes(6).toString('hex').toUpperCase()}`;
      const result = finalizeVerifiedPayment({
        orderNumber: order.order_number,
        provider: 'demo_simulation',
        transactionId: txId,
        amountUsd: order.total_usd,
        currency: order.currency,
        eventType: 'DEMO.SIMULATION.COMPLETED',
        rawPayload: { simulated: true, timestamp: new Date().toISOString() },
        isDemo: true,
      });
      await sendOrderConfirmedEmails(result.orderId);
      const accessToken = signOrderAccessToken(order.order_number, order.customer_email);
      res.json({ simulated: true, orderNumber, accessToken, ...result });
    } catch (err) {
      res.status(409).json({ error: err instanceof Error ? err.message : 'Simulation failed.' });
    }
  });

  // =========================================================================
  // 3. ORDER LOOKUP, DOWNLOADS, PDF RECEIPT & PDF LICENSE
  // =========================================================================
  function authorizeOrderRequest(req: express.Request, orderNumber: string): {
    authorized: boolean;
    order?: Record<string, unknown>;
  } {
    const db = getDb();
    const order = db
      .prepare(
        `SELECT o.*, b.title as beat_title, b.bpm as beat_bpm, b.musical_key as beat_key, b.cover_url as beat_cover_url,
                l.name as license_name, l.slug as license_slug
         FROM orders o
         LEFT JOIN beats b ON b.id = o.beat_id
         LEFT JOIN licenses l ON l.id = o.license_id
         WHERE o.order_number = ?`,
      )
      .get(orderNumber) as Record<string, unknown> | undefined;

    if (!order) return { authorized: false };

    const token = String(req.query.token || req.body?.token || req.headers['x-order-token'] || '');
    const email = String(req.query.email || req.body?.email || '').trim().toLowerCase();
    const adminHeader = req.headers.authorization || '';
    const adminToken = adminHeader.startsWith('Bearer ') ? adminHeader.slice(7).trim() : '';

    if (token && verifyOrderAccessToken(token, orderNumber)) return { authorized: true, order };
    if (email && email === String(order.customer_email).toLowerCase()) return { authorized: true, order };
    if (adminToken && verifyAdminToken(adminToken)) {
      // Allow verified admin previewing receipts/orders
      return { authorized: true, order };
    }
    return { authorized: false };
  }

  router.post('/orders/lookup', lookupLimit, (req, res) => {
    const orderNumber = String(req.body?.orderNumber || '').trim().toUpperCase();
    const email = String(req.body?.email || '').trim().toLowerCase();
    const token = String(req.body?.token || '').trim();
    if (!orderNumber) {
      res.status(400).json({ error: 'Enter your order number.' });
      return;
    }
    const db = getDb();
    const order = db
      .prepare(
        `SELECT o.*, b.title as beat_title, b.slug as beat_slug, b.bpm as beat_bpm, b.musical_key as beat_key, b.cover_url as beat_cover_url,
                l.name as license_name, l.slug as license_slug, l.included_files_json as license_included_files_json, s.name AS service_name
         FROM orders o
         LEFT JOIN beats b ON b.id = o.beat_id
         LEFT JOIN licenses l ON l.id = o.license_id
         LEFT JOIN service_configs s ON s.slug = o.service_slug
         WHERE o.order_number = ?`,
      )
      .get(orderNumber) as Record<string, unknown> | undefined;

    const tokenValid = Boolean(order && token && verifyOrderAccessToken(token, orderNumber));
    const emailValid = Boolean(order && email && email === String(order.customer_email).toLowerCase());
    if (!order || (!tokenValid && !emailValid)) {
      // The same answer for a wrong number and a wrong email, so order numbers cannot be probed.
      res.status(404).json({ error: 'No order matches that number and email. Check both in your confirmation email.' });
      return;
    }

    const accessToken = signOrderAccessToken(orderNumber, String(order.customer_email));
    const receipt = db.prepare(`SELECT * FROM receipts WHERE order_id = ?`).get(order.id) as
      | { receipt_number: string; issued_at: string }
      | undefined;
    const fulfilled = isFulfilled(order);
    const downloads = new Map((fulfilled ? currentDownloads(String(order.id)) : []).map((d) => [d.beat_id, { ...d, ...downloadUrls(d.token) }]));
    const items = beatItemsOf(String(order.id)).map((i) => ({
      id: i.id,
      title: i.title,
      slug: i.slug,
      bpm: i.bpm,
      musical_key: i.musical_key,
      cover_url: i.cover_url,
      license_slug: i.license_slug,
      license_name: i.license_name,
      price_usd: i.unit_price_usd,
      paid_usd: i.paid_usd,
      download: downloads.get(i.beat_id) || null,
    }));
        const serviceProject = db
      .prepare(`SELECT * FROM service_projects WHERE order_id = ?`)
      .get(order.id) as Record<string, unknown> | undefined;
    const uploads = serviceProject
      ? (db
          .prepare(`SELECT id, service_project_id, order_id, file_role, original_filename, mime_type, size_bytes, uploaded_by, created_at FROM customer_uploads WHERE service_project_id = ? ORDER BY created_at DESC`)
          .all(serviceProject.id) as Array<Record<string, unknown>>)
      : [];
    const emailLog = db
      .prepare(
        `SELECT status, recipient_email, sent_at
         FROM email_delivery_logs
         WHERE order_id = ? AND event_type = 'order_confirmed_customer'
         ORDER BY created_at DESC LIMIT 1`,
      )
      .get(order.id) as
      | { status: string; recipient_email: string; sent_at: string | null }
      | undefined;
    const allSettings = getAllSettingsMap();
    const parsedIncluded = safeJsonParse<string[]>(String(order.license_included_files_json || '[]'), []);

    res.json({
      accessToken,
      order: {
        ...Object.fromEntries(ORDER_PUBLIC_FIELDS.map((k) => [k, order[k] ?? null])),
        is_demo: Boolean(order.is_demo),
        needs_review: order.payment_status === 'review',
        file_formats:
          parsedIncluded.length > 0 ? parsedIncluded.join(' · ') : 'Untagged MP3 · WAV · Trackout Stems (ZIP)',
      },
      receipt: receipt || null,
      emailReceipt: emailLog || null,
      socialLinks: {
        instagram_url: sanitizeSocialUrl(String(allSettings.instagram_url || '')),
        youtube_url: sanitizeSocialUrl(String(allSettings.youtube_url || '')),
        beatstars_url: sanitizeSocialUrl(String(allSettings.beatstars_url || '')),
      },
      items,
      entitlement: items[0]?.download || null,
      serviceProject: serviceProject
        ? {
            ...Object.fromEntries(PROJECT_PUBLIC_FIELDS.map((k) => [k, serviceProject[k] ?? null])),
            has_deliverable: Boolean(serviceProject.completed_deliverable_path) && isFulfilled(order),
          }
        : null,
      uploads,
      supportEmail: getEmailConfig().supportEmail,
    });
  });

  router.post('/orders/:orderNumber/regenerate-download', lookupLimit, (req, res) => {
    const auth = authorizeOrderRequest(req, req.params.orderNumber);
    if (!auth.authorized || !auth.order) {
      res.status(403).json({ error: 'Order verification failed.' });
      return;
    }
    if (!isFulfilled(auth.order) || auth.order.item_type !== 'beat_license') {
      res.status(400).json({ error: 'Download links are only available for paid beat license orders.' });
      return;
    }
    const db = getDb();
    const orderId = String(auth.order.id);
    db.transaction(() => {
      db.prepare(`UPDATE download_entitlements SET revoked = 1 WHERE order_id = ?`).run(orderId);
      issueDownloads({ id: orderId, customer_email: String(auth.order!.customer_email) }, beatItemsOf(orderId).map((i) => i.beat_id));
    })();
    const downloads = currentDownloads(orderId).map((d) => ({ beat_id: d.beat_id, token: d.token, expires_at: d.expires_at, ...downloadUrls(d.token) }));
    // The first beat is repeated at the top level for links made before orders could hold several beats.
    res.json({ ...downloads[0], downloads });
  });

    router.get('/downloads/:token/:format', (req, res) => {
    const format = req.params.format.toLowerCase();
    if (!['mp3', 'wav', 'zip'].includes(format)) {
      res.status(400).json({ error: 'Unsupported download format.' });
      return;
    }
    const db = getDb();
    const row = db
      .prepare(
        `SELECT de.*, o.payment_status, b.slug, b.private_mp3_path, b.private_wav_path, b.private_zip_path
         FROM download_entitlements de
         JOIN orders o ON o.id = de.order_id
         JOIN beats b ON b.id = de.beat_id
         WHERE de.token = ?`,
      )
      .get(req.params.token) as Record<string, unknown> | undefined;

    if (!row || row.revoked || !isFulfilled(row)) {
      res.status(403).json({ error: 'Download entitlement is invalid or revoked.' });
      return;
    }
    if (new Date(String(row.expires_at)).getTime() < Date.now()) {
      res.status(410).json({ error: 'Download link has expired. Regenerate a new link from your order page.' });
      return;
    }
    if (Number(row.download_count) >= Number(row.max_downloads)) {
      res.status(429).json({ error: 'Download limit reached for this link. Regenerate a fresh link from your order page.' });
      return;
    }

    const relPath =
      format === 'mp3'
        ? (row.private_mp3_path as string)
        : format === 'wav'
          ? (row.private_wav_path as string)
          : (row.private_zip_path as string);

    if (!relPath) {
      res.status(404).json({ error: `Requested ${format.toUpperCase()} master file is not uploaded for this beat.` });
      return;
    }

    let fullPath: string;
    try {
      fullPath = resolveConfinedPath(PRIVATE_BEATS_DIR, relPath);
    } catch {
      res.status(403).json({ error: 'Invalid file reference.' });
      return;
    }
    if (!fs.existsSync(fullPath)) {
      res.status(404).json({ error: 'File unavailable on server storage.' });
      return;
    }

    db.prepare(`UPDATE download_entitlements SET download_count = download_count + 1 WHERE id = ?`).run(row.id);
    const downloadFilename = `prod-dil0-${row.slug}-${format === 'zip' ? 'trackouts' : 'untagged'}.${format}`;
    res.download(fullPath, downloadFilename);
  });

  router.get('/orders/:orderNumber/receipt.pdf', async (req, res) => {
    const auth = authorizeOrderRequest(req, req.params.orderNumber);
    if (!auth.authorized || !auth.order) {
      res.status(403).json({ error: 'Order verification required to view receipt.' });
      return;
    }
    const order = auth.order;
    if (!isFulfilled(order)) {
      res.status(400).json({ error: 'Receipts are only issued after verified payment completion.' });
      return;
    }
    const db = getDb();
    const receipt = db.prepare(`SELECT * FROM receipts WHERE order_id = ?`).get(order.id) as
      | { receipt_number: string; issued_at: string }
      | undefined;
    const svc =
      order.item_type === 'service'
        ? (db.prepare(`SELECT status FROM service_projects WHERE order_id = ?`).get(order.id) as
            | { status: string }
            | undefined)
        : undefined;

    const items =
      order.item_type === 'beat_license'
        ? beatItemsOf(String(order.id)).map((i) => ({ name: i.title, type: i.license_name, priceUsd: i.unit_price_usd }))
        : [
            order.service_slug === 'mix_master'
              ? { name: 'Mix & Master Service', type: 'Mixing & Mastering Engineering', priceUsd: Number(order.subtotal_usd) }
              : { name: 'Custom Beat Lease', type: 'Bespoke Instrumental Production', priceUsd: Number(order.subtotal_usd) },
          ];

    const pdf = await buildReceiptPdfBuffer({
      receiptNumber: receipt?.receipt_number || `RCPT-${order.order_number}`,
      orderNumber: String(order.order_number),
      issuedAt: receipt?.issued_at || String(order.paid_at || order.created_at),
      customerName: String(order.customer_name),
      customerEmail: String(order.customer_email),
      items,
      subtotalUsd: Number(order.subtotal_usd),
      discountUsd: Number(order.discount_usd || 0),
      taxUsd: Number(order.tax_usd || 0),
      totalUsd: Number(order.total_usd),
      currency: String(order.currency || 'USD'),
      paymentMethod: String(order.payment_method),
      paymentStatus: 'Confirmed',
      transactionReference: String(order.paypal_capture_id || order.paypal_order_id || 'Not available'),
      supportEmail: getEmailConfig().supportEmail,
      itemCategory: order.item_type === 'beat_license' ? 'beat_license' : 'service',
      serviceStatus: svc?.status,
    });

    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', `attachment; filename="prod-dil0-receipt-${order.order_number}.pdf"`);
    res.send(pdf);
  });

  router.get('/orders/:orderNumber/receipt.html', (req, res) => {
    const auth = authorizeOrderRequest(req, req.params.orderNumber);
    if (!auth.authorized || !auth.order) {
      res.status(403).json({ error: 'Order verification required to view receipt.' });
      return;
    }
    const order = auth.order;
    if (!isFulfilled(order)) {
      res.status(400).json({ error: 'Receipts are only issued after verified payment completion.' });
      return;
    }
    const preview = buildOrderReceiptPreview(String(order.id));
    if (!preview) {
      res.status(404).json({ error: 'Receipt preview unavailable for this order.' });
      return;
    }
    if (req.query.format === 'json') {
      res.json({
        subject: preview.subject,
        html: preview.html,
        text: preview.text,
      });
      return;
    }
    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    res.setHeader(
      'Content-Security-Policy',
      "default-src 'none'; img-src https: http: data:; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'",
    );
    res.send(preview.html);
  });

  router.get('/orders/:orderNumber/license.pdf', async (req, res) => {
    const auth = authorizeOrderRequest(req, req.params.orderNumber);
    if (!auth.authorized || !auth.order) {
      res.status(403).json({ error: 'Order verification required to access license agreement.' });
      return;
    }
    const order = auth.order;
    if (!isFulfilled(order) || order.item_type !== 'beat_license') {
      res.status(400).json({ error: 'License agreement PDF is available for paid beat license orders.' });
      return;
    }

    const items = beatItemsOf(String(order.id));
    const wanted = String(req.query.item || '');
    const item = wanted ? items.find((i) => i.id === wanted) : items[0];
    if (!item) {
      res.status(404).json({ error: 'That beat is not part of this order.' });
      return;
    }
    const pdf = await buildItemLicensePdf(order as never, item);

    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', `attachment; filename="${licenseFilename(String(order.order_number), item, items.length > 1)}"`);
    res.send(pdf);
  });

  // Customer service stem / reference uploads
  router.post(
    '/orders/:orderNumber/service-files',
    rateLimit({ name: 'service-files', windowMs: minutes(60), max: 40 }),
    serviceUploadMiddleware.single('file'),
    async (req, res) => {
      const auth = authorizeOrderRequest(req, req.params.orderNumber);
      if (!auth.authorized || !auth.order) {
        if (req.file) fs.unlinkSync(req.file.path);
        res.status(403).json({ error: 'Order verification failed.' });
        return;
      }
      if (!req.file) {
        res.status(400).json({ error: 'No file uploaded.' });
        return;
      }
      const order = auth.order;
      const db = getDb();
      const svc = db.prepare(`SELECT * FROM service_projects WHERE order_id = ?`).get(order.id) as
        | { id: string; status: string; service_slug: string }
        | undefined;
      if (!svc) {
        fs.unlinkSync(req.file.path);
        res.status(404).json({ error: 'Service project not found for this order.' });
        return;
      }

      const fileCount = (
        db.prepare(`SELECT COUNT(*) AS n FROM customer_uploads WHERE service_project_id = ? AND uploaded_by = 'customer'`).get(svc.id) as { n: number }
      ).n;
      if (fileCount >= 40 || !contentMatchesExtension(req.file.path, req.file.originalname)) {
        fs.rmSync(req.file.path, { force: true });
        res.status(400).json({
          error:
            fileCount >= 40
              ? 'This order already has 40 files. Combine the rest in one ZIP.'
              : 'That file does not match its extension. Export it again and retry.',
        });
        return;
      }
      const storedPath = path.join(PRIVATE_UPLOADS_DIR, path.basename(req.file.path));
      fs.renameSync(req.file.path, storedPath);

      const fileRole = ['vocal_stems', 'instrumental', 'reference'].includes(String(req.body?.fileRole))
        ? String(req.body.fileRole)
        : 'vocal_stems';
      const relPath = path.basename(storedPath);
      const nowIso = new Date().toISOString();

      const uploadId = crypto.randomUUID();
      db.prepare(
        `INSERT INTO customer_uploads (id, service_project_id, order_id, file_role, original_filename, stored_path, mime_type, size_bytes, uploaded_by, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'customer', ?)`,
      ).run(
        uploadId,
        svc.id,
        order.id,
        fileRole,
        req.file.originalname.slice(0, 200),
        relPath,
        req.file.mimetype,
        req.file.size,
        nowIso,
      );

      if (
        order.payment_status === 'paid' &&
        (svc.status === 'Awaiting Customer Files' || svc.status === 'Payment Confirmed')
      ) {
        db.prepare(`UPDATE service_projects SET status = 'In Progress', updated_at = ? WHERE id = ?`).run(
          nowIso,
          svc.id,
        );
      }

      const cfg = getEmailConfig();
      if (order.payment_status === 'paid' && cfg.adminEmail) {
        await sendServiceNotificationEmail({
          orderNumber: String(order.order_number),
          orderId: String(order.id),
          serviceProjectId: svc.id,
          recipientEmail: cfg.adminEmail,
          eventType: 'customer_file_submission',
          subject: `Files uploaded for order #${order.order_number} — prod.dil0`,
          headline: 'Customer File Submission',
          message: `${order.customer_name} uploaded "${req.file.originalname}" (${fileRole}) for order #${order.order_number}.`,
        });
      }

      res.status(201).json({
        upload: {
          id: uploadId,
          file_role: fileRole,
          original_filename: req.file.originalname,
          size_bytes: req.file.size,
          created_at: nowIso,
        },
      });
    },
  );

  router.get('/orders/:orderNumber/deliverable', (req, res) => {
    const auth = authorizeOrderRequest(req, req.params.orderNumber);
    if (!auth.authorized || !auth.order) {
      res.status(403).json({ error: 'Order verification failed.' });
      return;
    }
    const db = getDb();
    const svc = db
      .prepare(`SELECT completed_deliverable_path FROM service_projects WHERE order_id = ?`)
      .get(auth.order.id) as { completed_deliverable_path: string | null } | undefined;
    if (!isFulfilled(auth.order)) {
      res.status(403).json({ error: 'Files are available for paid orders only.' });
      return;
    }
    if (!svc?.completed_deliverable_path) {
      res.status(404).json({ error: 'Completed deliverable has not been uploaded yet.' });
      return;
    }
    const fullPath = resolveConfinedPath(PRIVATE_DELIVERABLES_DIR, svc.completed_deliverable_path);
    if (!fs.existsSync(fullPath)) {
      res.status(404).json({ error: 'Deliverable file missing on disk.' });
      return;
    }
    res.download(fullPath);
  });

  // =========================================================================
  // 4. ADMIN AUTHENTICATION
  // =========================================================================
  router.get('/admin/auth-status', (_req, res) => {
    const status = getAdminAuthStatus();
    res.json({ needsInitialSetup: status.needsInitialSetup, needsSetupCode: status.needsInitialSetup && !isLoopbackRequest(_req) });
  });

  router.post('/admin/bootstrap', loginLimit, (req, res) => {
    const status = getAdminAuthStatus();
    if (!status.needsInitialSetup) {
      res.status(403).json({ error: 'Administrator password is already configured.' });
      return;
    }
    if (!isLoopbackRequest(req) && String(req.body?.setupCode || '').trim() !== getSetupCode()) {
      res.status(403).json({ error: 'Enter the setup code shown in the server log.' });
      return;
    }
    const password = String(req.body?.password || '');
    if (password.length < 10) {
      res.status(400).json({ error: 'Use at least 10 characters.' });
      return;
    }
    const db = getDb();
    const hash = hashPassword(password);
    db.prepare(
      `INSERT OR REPLACE INTO site_settings (key, value_json, updated_at) VALUES ('admin_password_hash', ?, ?)`,
    ).run(JSON.stringify(hash), new Date().toISOString());
    logAdminAudit(db, 'ADMIN_BOOTSTRAP_CLAIMED', 'auth', 'admin', {}, req.ip || '');
    const token = signAdminToken();
    res.json({ token });
  });

  router.post('/admin/login', loginLimit, (req, res) => {
    const password = String(req.body?.password || '');
    if (!verifyAdminCredentials(password)) {
      res.status(401).json({ error: 'That password is not correct.' });
      return;
    }
    const db = getDb();
    logAdminAudit(db, 'ADMIN_LOGIN', 'auth', 'admin', {}, req.ip || '');
    res.json({ token: signAdminToken() });
  });

  // =========================================================================
  // 5. PROTECTED ADMIN DASHBOARD ROUTES
  // =========================================================================
  router.get('/admin/overview', requireAdmin, (_req, res) => {
    const db = getDb();
    const paidOrders = db
      .prepare(
        `SELECT o.*, l.slug as license_slug, l.name as license_name, b.title as beat_title
         FROM orders o
         LEFT JOIN licenses l ON l.id = o.license_id
         LEFT JOIN beats b ON b.id = o.beat_id
         WHERE o.payment_status = 'paid'
         ORDER BY o.paid_at DESC`,
      )
      .all() as Array<Record<string, unknown>>;

    let totalRevenue = 0;
    let basicRevenue = 0;
    let basicCount = 0;
    let exclusiveRevenue = 0;
    let exclusiveCount = 0;
    let serviceRevenue = 0;
    let serviceCount = 0;

    for (const o of paidOrders) {
      const amt = Number(o.total_usd || 0);
      totalRevenue += amt;
      if (o.item_type === 'beat_license') {
        if (o.license_slug === 'exclusive_lease') {
          exclusiveRevenue += amt;
          exclusiveCount++;
        } else {
          basicRevenue += amt;
          basicCount++;
        }
      } else {
        serviceRevenue += amt;
        serviceCount++;
      }
    }

    const pendingServices = (
      db
        .prepare(
          `SELECT COUNT(*) as c FROM service_projects WHERE status NOT IN ('Completed', 'Delivered', 'Cancelled', 'Refunded', 'Awaiting Payment')`,
        )
        .get() as { c: number }
    ).c;
    const completedServices = (
      db
        .prepare(`SELECT COUNT(*) as c FROM service_projects WHERE status IN ('Completed', 'Delivered')`)
        .get() as { c: number }
    ).c;
    const activeBeatsCount = (
      db.prepare(`SELECT COUNT(*) as c FROM beats WHERE status = 'published'`).get() as { c: number }
    ).c;
    const trashedBeatsCount = (
      db.prepare(`SELECT COUNT(*) as c FROM beats WHERE status IN ('deleted', 'archived')`).get() as { c: number }
    ).c;
    const exclusiveSoldCount = (
      db.prepare(`SELECT COUNT(*) as c FROM beats WHERE status = 'sold_exclusively'`).get() as { c: number }
    ).c;
    const failedEmailsCount = (
      db.prepare(`SELECT COUNT(*) as c FROM email_delivery_logs WHERE status = 'failed'`).get() as { c: number }
    ).c;
    const recentOrders = db
      .prepare(
        `SELECT o.*, b.title as beat_title, l.name as license_name
         FROM orders o
         LEFT JOIN beats b ON b.id = o.beat_id
         LEFT JOIN licenses l ON l.id = o.license_id
         ORDER BY o.created_at DESC LIMIT 12`,
      )
      .all();

    res.json({
      analytics: {
        totalRevenue,
        totalPaidOrders: paidOrders.length,
        basicRevenue,
        basicCount,
        exclusiveRevenue,
        exclusiveCount,
        serviceRevenue,
        serviceCount,
        pendingServices,
        completedServices,
        activeBeatsCount,
        trashedBeatsCount,
        exclusiveSoldCount,
        failedEmailsCount,
      },
      recentOrders,
    });
  });

  /** Everything that must be in place before real customers arrive. Reports whether a secret exists, never its value. */
  router.get('/admin/launch-check', requireAdmin, (_req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.json(buildLaunchCheck());
  });

  // Orders & Customers
  router.get('/admin/orders', requireAdmin, (_req, res) => {
    const db = getDb();
    const orders = db
      .prepare(
        `SELECT o.*, b.cover_url as beat_cover_url, l.slug as license_slug,
                (SELECT group_concat(i.title, ', ') FROM order_items i WHERE i.order_id = o.id AND i.item_type = 'beat_license') AS beat_title,
                (SELECT group_concat(x.name, ', ') FROM (SELECT DISTINCT l2.name FROM order_items i2 JOIN licenses l2 ON l2.id = i2.license_id WHERE i2.order_id = o.id) x) AS license_name,
                (SELECT COUNT(*) FROM order_items i WHERE i.order_id = o.id) AS item_count,
                r.receipt_number
         FROM orders o
         LEFT JOIN beats b ON b.id = o.beat_id
         LEFT JOIN licenses l ON l.id = o.license_id
         LEFT JOIN receipts r ON r.order_id = o.id
         ORDER BY o.created_at DESC`,
      )
      .all();
    res.json({ orders });
  });

  router.get('/admin/customers', requireAdmin, (_req, res) => {
    const db = getDb();
    const customers = db
      .prepare(
        `SELECT customer_email, MAX(customer_name) as customer_name,
                COUNT(*) as total_orders,
                SUM(CASE WHEN payment_status IN ('paid', 'partially_refunded') AND is_demo = 0 THEN 1 ELSE 0 END) as paid_orders,
                SUM(CASE WHEN payment_status IN ('paid', 'partially_refunded') AND is_demo = 0 THEN total_usd - refunded_usd ELSE 0 END) as total_spent_usd,
                MAX(created_at) as last_activity
         FROM orders
         GROUP BY customer_email
         ORDER BY last_activity DESC`,
      )
      .all();
    res.json({ customers });
  });

  // Service Projects management
  router.get('/admin/service-projects', requireAdmin, (_req, res) => {
    const db = getDb();
    const projects = db
      .prepare(
        `SELECT sp.*, o.order_number, o.total_usd, o.payment_status, o.paid_at
         FROM service_projects sp
         JOIN orders o ON o.id = sp.order_id
         ORDER BY sp.created_at DESC`,
      )
      .all() as Array<Record<string, unknown>>;

    const uploads = db
      .prepare(
        `SELECT id, service_project_id, order_id, file_role, original_filename, mime_type, size_bytes, uploaded_by, created_at
         FROM customer_uploads ORDER BY created_at DESC`,
      )
      .all() as Array<Record<string, unknown>>;

    res.json({ projects, uploads, statuses: SERVICE_ORDER_STATUSES });
  });

  router.get('/admin/service-uploads/:uploadId/download', requireAdmin, (req, res) => {
    const db = getDb();
    const row = db.prepare(`SELECT * FROM customer_uploads WHERE id = ?`).get(req.params.uploadId) as
      | { stored_path: string; original_filename: string; uploaded_by: string }
      | undefined;
    if (!row) {
      res.status(404).json({ error: 'Upload not found.' });
      return;
    }
    const baseDir = row.uploaded_by === 'admin' ? PRIVATE_DELIVERABLES_DIR : PRIVATE_UPLOADS_DIR;
    const fullPath = resolveConfinedPath(baseDir, row.stored_path);
    if (!fs.existsSync(fullPath)) {
      res.status(404).json({ error: 'File missing on disk.' });
      return;
    }
    res.download(fullPath, row.original_filename);
  });

  router.patch('/admin/service-projects/:id', requireAdmin, async (req, res) => {
    const db = getDb();
    const project = db
      .prepare(
        `SELECT sp.*, o.order_number FROM service_projects sp JOIN orders o ON o.id = sp.order_id WHERE sp.id = ?`,
      )
      .get(req.params.id) as
      | { id: string; order_id: string; order_number: string; email: string; status: string }
      | undefined;
    if (!project) {
      res.status(404).json({ error: 'Service project not found.' });
      return;
    }

    const nextStatus = req.body?.status as string | undefined;
    if (nextStatus && !SERVICE_ORDER_STATUSES.includes(nextStatus as never)) {
      res.status(400).json({ error: 'Invalid service order status.' });
      return;
    }

    const adminNotes = req.body?.admin_notes !== undefined ? String(req.body.admin_notes) : undefined;
    const licenseNotes =
      req.body?.completed_license_notes !== undefined ? String(req.body.completed_license_notes) : undefined;
    const now = new Date().toISOString();

    db.prepare(
      `UPDATE service_projects
       SET status = COALESCE(?, status),
           admin_notes = COALESCE(?, admin_notes),
           completed_license_notes = COALESCE(?, completed_license_notes),
           updated_at = ?
       WHERE id = ?`,
    ).run(nextStatus || null, adminNotes ?? null, licenseNotes ?? null, now, project.id);

    logAdminAudit(db, 'SERVICE_PROJECT_UPDATED', 'service_project', project.id, { nextStatus }, req.ip || '');

    if (nextStatus && nextStatus !== project.status && req.body?.notifyCustomer !== false) {
      await sendServiceNotificationEmail({
        orderNumber: project.order_number,
        orderId: project.order_id,
        serviceProjectId: project.id,
        recipientEmail: project.email,
        eventType: nextStatus === 'Delivered' || nextStatus === 'Completed' ? 'service_completed_delivery' : 'service_status_update',
        subject: `Order #${project.order_number} status update: ${nextStatus} — prod.dil0`,
        headline: `Project Status: ${nextStatus}`,
        message: `Your prod.dil0 service project (#${project.order_number}) is now marked "${nextStatus}".${
          adminNotes ? `\n\nProducer notes:\n${adminNotes}` : ''
        }`,
      });
    }

    res.json({ updated: true });
  });

  router.post(
    '/admin/service-projects/:id/deliverable',
    requireAdmin,
    deliverableUpload.single('deliverableFile'),
    async (req, res) => {
      const db = getDb();
      const project = db
        .prepare(
          `SELECT sp.*, o.order_number FROM service_projects sp JOIN orders o ON o.id = sp.order_id WHERE sp.id = ?`,
        )
        .get(req.params.id) as { id: string; order_id: string; order_number: string; email: string } | undefined;
      if (req.file && !contentMatchesExtension(req.file.path, req.file.originalname)) {
        fs.rmSync(req.file.path, { force: true });
        res.status(400).json({ error: 'That file does not match its extension.' });
        return;
      }
      if (!project || !req.file) {
        if (req.file) fs.unlinkSync(req.file.path);
        res.status(400).json({ error: 'Project or deliverable file missing.' });
        return;
      }

      fs.mkdirSync(PRIVATE_DELIVERABLES_DIR, { recursive: true });
      const destFilename = `${project.order_number}-${Date.now()}-${req.file.originalname.replace(/[^a-zA-Z0-9._-]/g, '_')}`;
      const destFullPath = path.join(PRIVATE_DELIVERABLES_DIR, destFilename);
      fs.renameSync(req.file.path, destFullPath);

      const now = new Date().toISOString();
      db.prepare(
        `UPDATE service_projects SET completed_deliverable_path = ?, status = 'Delivered', updated_at = ? WHERE id = ?`,
      ).run(destFilename, now, project.id);

      db.prepare(
        `INSERT INTO customer_uploads (id, service_project_id, order_id, file_role, original_filename, stored_path, mime_type, size_bytes, uploaded_by, created_at)
         VALUES (?, ?, ?, 'deliverable', ?, ?, ?, ?, 'admin', ?)`,
      ).run(
        crypto.randomUUID(),
        project.id,
        project.order_id,
        req.file.originalname,
        destFilename,
        req.file.mimetype,
        req.file.size,
        now,
      );

      await sendServiceNotificationEmail({
        orderNumber: project.order_number,
        orderId: project.order_id,
        serviceProjectId: project.id,
        recipientEmail: project.email,
        eventType: 'service_completed_delivery',
        subject: `Your completed files for #${project.order_number} are ready — prod.dil0`,
        headline: 'Completed Service Delivery',
        message: `Your completed files (${req.file.originalname}) for order #${project.order_number} have been uploaded and are ready to download from your order page.`,
      });

      logAdminAudit(db, 'SERVICE_DELIVERABLE_UPLOADED', 'service_project', project.id, { file: destFilename }, req.ip || '');
      res.json({ delivered: true, filename: req.file.originalname });
    },
  );

  // Licenses & Services configuration (versioned!)
  router.patch('/admin/licenses/:slug', requireAdmin, (req, res) => {
    const db = getDb();
    const lic = db.prepare(`SELECT * FROM licenses WHERE slug = ?`).get(req.params.slug) as
      | Record<string, unknown>
      | undefined;
    if (!lic) {
      res.status(404).json({ error: 'License tier not found.' });
      return;
    }

    const priceUsd = req.body?.price_usd !== undefined ? Number(req.body.price_usd) : Number(lic.price_usd);
    if (!Number.isFinite(priceUsd) || priceUsd < 1 || priceUsd > 100_000) {
      res.status(400).json({ error: 'Enter a price of at least $1.' });
      return;
    }
    const description = req.body?.description !== undefined ? String(req.body.description) : (lic.description as string);
    const termsJson =
      req.body?.terms !== undefined ? JSON.stringify(req.body.terms) : (lic.terms_json as string);
    const contractTemplate =
      req.body?.contract_template !== undefined
        ? String(req.body.contract_template)
        : (lic.contract_template as string);
    const nextVersion = Number(lic.current_version) + 1;
    const now = new Date().toISOString();

    const tx = db.transaction(() => {
      db.prepare(
        `UPDATE licenses SET price_usd = ?, description = ?, terms_json = ?, contract_template = ?, current_version = ?, updated_at = ? WHERE id = ?`,
      ).run(priceUsd, description, termsJson, contractTemplate, nextVersion, now, lic.id);

      db.prepare(
        `INSERT INTO license_versions (id, license_id, version, price_usd, terms_json, contract_template, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
      ).run(crypto.randomUUID(), lic.id, nextVersion, priceUsd, termsJson, contractTemplate, now);

      logAdminAudit(db, 'LICENSE_UPDATED', 'license', String(lic.id), { version: nextVersion, priceUsd }, req.ip || '');
    });
    tx();
    res.json({ updated: true, version: nextVersion });
  });

  router.patch('/admin/services/:slug', requireAdmin, (req, res) => {
    const db = getDb();
    const svc = db.prepare(`SELECT * FROM service_configs WHERE slug = ?`).get(req.params.slug) as
      | Record<string, unknown>
      | undefined;
    if (!svc) {
      res.status(404).json({ error: 'Service not found.' });
      return;
    }
    const nextPrice = req.body?.price_usd === undefined ? null : Number(req.body.price_usd);
    if (nextPrice !== null && (!Number.isFinite(nextPrice) || nextPrice < 1 || nextPrice > 100_000)) {
      res.status(400).json({ error: 'Enter a price of at least $1.' });
      return;
    }
    const now = new Date().toISOString();
    db.prepare(
      `UPDATE service_configs
       SET price_usd = COALESCE(?, price_usd),
           description = COALESCE(?, description),
           turnaround_text = COALESCE(?, turnaround_text),
           revisions_text = COALESCE(?, revisions_text),
           supported_formats_text = COALESCE(?, supported_formats_text),
           delivery_conditions_text = COALESCE(?, delivery_conditions_text),
           exclusivity_text = COALESCE(?, exclusivity_text),
           publishing_terms_text = COALESCE(?, publishing_terms_text),
           updated_at = ?
       WHERE slug = ?`,
    ).run(
      nextPrice,
      req.body?.description ?? null,
      req.body?.turnaround_text ?? null,
      req.body?.revisions_text ?? null,
      req.body?.supported_formats_text ?? null,
      req.body?.delivery_conditions_text ?? null,
      req.body?.exclusivity_text ?? null,
      req.body?.publishing_terms_text ?? null,
      now,
      req.params.slug,
    );
    logAdminAudit(db, 'SERVICE_CONFIG_UPDATED', 'service', req.params.slug, req.body || {}, req.ip || '');
    res.json({ updated: true });
  });

  // Emails, Payments, Settings & Backups
  router.get('/admin/emails', requireAdmin, (_req, res) => {
    const db = getDb();
    const logs = db.prepare(`SELECT * FROM email_delivery_logs ORDER BY created_at DESC LIMIT 100`).all();
    const cfg = getEmailConfig();
    res.json({
      logs,
      config: {
        provider: cfg.provider,
        from: cfg.from,
        adminEmail: cfg.adminEmail,
        supportEmail: cfg.supportEmail,
        hasLiveCredentials: cfg.hasLiveCredentials,
      },
    });
  });

  router.post('/admin/emails/:id/resend', requireAdmin, async (req, res) => {
    try {
      const result = await resendEmailLog(req.params.id);
      res.json(result);
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Resend failed.' });
    }
  });

  router.get('/admin/payments', requireAdmin, (_req, res) => {
    const db = getDb();
    const transactions = db
      .prepare(
        `SELECT pt.*, o.order_number, o.customer_email
         FROM payment_transactions pt
         JOIN orders o ON o.id = pt.order_id
         ORDER BY pt.created_at DESC LIMIT 100`,
      )
      .all();
    const webhooks = db
      .prepare(`SELECT * FROM webhook_events ORDER BY created_at DESC LIMIT 100`)
      .all();
    const auditLogs = db
      .prepare(`SELECT * FROM admin_audit_logs ORDER BY created_at DESC LIMIT 100`)
      .all();

    res.json({
      transactions,
      webhooks,
      auditLogs,
      diagnostics: {
        paypalClientId: PAYPAL_PUBLIC_CLIENT_ID,
        paypalMode: process.env.PAYPAL_MODE || 'live',
        ordersApiEnabled: isOrdersApiEnabled(),
        webhookIdConfigured: Boolean(process.env.PAYPAL_WEBHOOK_ID?.trim()),
        demoModeAllowed: isDemoModeAllowed(),
      },
    });
  });

  router.get('/admin/settings', requireAdmin, (_req, res) => {
    res.json({ settings: getAllSettingsMap() });
  });

  router.patch('/admin/settings', requireAdmin, (req, res) => {
    const db = getDb();
    const choices: Record<string, string[]> = {
      theme_preset: [...THEME_PRESETS.map((p) => p.id), 'custom'],
      font_style: ['industrial', 'editorial', 'luxury_serif', 'modern_grotesque'],
      border_radius_style: ['sharp', 'soft', 'rounded'],
      motion_style: ['fluid', 'minimal'],
      email_provider: ['resend', 'brevo'],
    };
    for (const [key, raw] of Object.entries((req.body || {}) as Record<string, unknown>)) {
      const value = String(raw);
      const problem =
        value.length > 4000
          ? 'is too long'
          : key.endsWith('_color') && !/^#([0-9a-f]{3}|[0-9a-f]{6})$/i.test(value)
            ? 'must be a hex color such as #C8FF00'
            : choices[key] && !choices[key].includes(value)
              ? 'has an unknown value'
              : key === 'hero_image_url' && value && !/^(\/|https:\/\/)/.test(value)
                ? 'must start with / or https://'
                : null;
      if (problem) {
        res.status(400).json({ error: `${key.replace(/_/g, ' ')} ${problem}.`, field: key });
        return;
      }
    }
    const allowedKeys = [
      'theme_preset',
      'bg_color',
      'surface_color',
      'surface_alt_color',
      'accent_color',
      'secondary_accent_color',
      'text_color',
      'muted_text_color',
      'border_color',
      'font_style',
      'border_radius_style',
      'motion_style',
      'announcement_enabled',
      'announcement_text',
      'announcement_link_label',
      'brand_name',
      'tagline',
      'nav_catalog_label',
      'nav_licenses_label',
      'nav_services_label',
      'nav_orders_label',
      'nav_cta_label',
      'hero_kicker',
      'hero_headline',
      'hero_subheadline',
      'hero_primary_cta',
      'hero_secondary_cta',
      'hero_image_url',
      'hero_stat_1_title',
      'hero_stat_1_sub',
      'hero_stat_2_title',
      'hero_stat_2_sub',
      'hero_stat_3_title',
      'hero_stat_3_sub',
      'show_hero_3d',
      'show_about_section',
      'about_headline',
      'about_text',
      'show_catalog_section',
      'catalog_kicker',
      'catalog_headline',
      'catalog_search_placeholder',
      'catalog_empty_text',
      'basic_button_prefix',
      'exclusive_button_prefix',
      'show_licenses_section',
      'licenses_kicker',
      'licenses_headline',
      'basic_badge_text',
      'exclusive_badge_text',
      'show_services_section',
      'services_kicker',
      'services_headline',
      'services_link_label',
      'services_cta_label',
      'services_page_kicker',
      'services_page_headline',
      'services_page_intro',
      'footer_copyright_text',
      'footer_orders_label',
      'footer_services_label',
      'support_email',
      'instagram_url',
      'youtube_url',
      'telegram_url',
      'beatstars_url',
      'spotify_url',
      'soundcloud_url',
      'discord_url',
      'admin_notification_email',
      'email_from',
      'email_provider',
    ];
    const now = new Date().toISOString();
    const upsert = db.prepare(
      `INSERT OR REPLACE INTO site_settings (key, value_json, updated_at) VALUES (?, ?, ?)`,
    );
    const tx = db.transaction(() => {
      for (const k of allowedKeys) {
        if (req.body?.[k] !== undefined) {
          const val = SOCIAL_SETTING_KEYS.has(k)
            ? sanitizeSocialUrl(String(req.body[k]))
            : String(req.body[k]);
          upsert.run(k, JSON.stringify(val), now);
        }
      }
      logAdminAudit(db, 'SITE_SETTINGS_UPDATED', 'settings', 'global', {}, req.ip || '');
    });
    tx();
    res.json({ updated: true, settings: getAllSettingsMap() });
  });

  // Live Site Visitors Analytics (Shopify-style Earth globe data)
  router.get('/admin/visitors', requireAdmin, (req, res) => {
    const db = getDb();
    const rawRange = String(req.query.range || 'all');
    const range: '24h' | '7d' | '30d' | 'all' =
      rawRange === '24h' || rawRange === '7d' || rawRange === '30d' ? rawRange : 'all';

    let cutoffIso = '';
    if (range === '24h') cutoffIso = new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString();
    if (range === '7d') cutoffIso = new Date(Date.now() - 7 * 24 * 60 * 60 * 1000).toISOString();
    if (range === '30d') cutoffIso = new Date(Date.now() - 30 * 24 * 60 * 60 * 1000).toISOString();

    const rows = (cutoffIso
      ? db
          .prepare(
            `SELECT session_id, country_code, country_name, city, region, latitude, longitude, page_path, device_type, visit_count, first_seen_at, last_seen_at
             FROM site_visitors
             WHERE last_seen_at >= ?
             ORDER BY last_seen_at DESC
             LIMIT 500`,
          )
          .all(cutoffIso)
      : db
          .prepare(
            `SELECT session_id, country_code, country_name, city, region, latitude, longitude, page_path, device_type, visit_count, first_seen_at, last_seen_at
             FROM site_visitors
             ORDER BY last_seen_at DESC
             LIMIT 500`,
          )
          .all()) as Array<{
      session_id: string;
      country_code: string;
      country_name: string;
      city: string;
      region: string;
      latitude: number | null;
      longitude: number | null;
      page_path: string;
      device_type: 'mobile' | 'tablet' | 'desktop';
      visit_count: number;
      first_seen_at: string;
      last_seen_at: string;
    }>;

    const activeCutoffMs = Date.now() - 5 * 60 * 1000;
    const countryMap = new Map<
      string,
      { country_code: string; country_name: string; visitors: number; active_now: number; page_views: number }
    >();

    let activeNow = 0;
    let totalPageViews = 0;

    const visitors = rows.map((r) => {
      const isActive = new Date(r.last_seen_at).getTime() >= activeCutoffMs;
      if (isActive) activeNow += 1;
      const views = Number(r.visit_count || 1);
      totalPageViews += views;

      const cKey = r.country_code || 'XX';
      const existing = countryMap.get(cKey) || {
        country_code: cKey,
        country_name: r.country_name || 'Unknown',
        visitors: 0,
        active_now: 0,
        page_views: 0,
      };
      existing.visitors += 1;
      if (isActive) existing.active_now += 1;
      existing.page_views += views;
      countryMap.set(cKey, existing);

      const idHash = crypto.createHash('sha256').update(r.session_id).digest('hex').slice(0, 8);
      return {
        id: idHash,
        country_code: cKey,
        country_name: r.country_name || 'Unknown',
        city: r.city || '',
        region: r.region || '',
        latitude: typeof r.latitude === 'number' && Number.isFinite(r.latitude) ? r.latitude : null,
        longitude: typeof r.longitude === 'number' && Number.isFinite(r.longitude) ? r.longitude : null,
        page_path: r.page_path || '/',
        device_type: r.device_type || 'desktop',
        visit_count: views,
        first_seen_at: r.first_seen_at,
        last_seen_at: r.last_seen_at,
        is_active: isActive,
      };
    });

    const countries = Array.from(countryMap.values()).sort(
      (a, b) => b.active_now - a.active_now || b.visitors - a.visitors,
    );
    const mapPoints = visitors.filter((v) => v.latitude !== null && v.longitude !== null && (v.latitude !== 0 || v.longitude !== 0));

    res.json({
      range,
      summary: {
        activeNow,
        totalVisitors: visitors.length,
        totalPageViews,
        countriesCount: countries.filter((c) => c.country_code !== 'XX').length,
      },
      countries,
      visitors: visitors.slice(0, 150),
      mapPoints,
    });
  });

  router.delete('/admin/visitors', requireAdmin, (req, res) => {
    const db = getDb();
    db.prepare(`DELETE FROM site_visitors`).run();
    logAdminAudit(db, 'VISITORS_LOG_CLEARED', 'analytics', 'site_visitors', {}, req.ip || '');
    res.json({ cleared: true });
  });

  router.post('/admin/site-image', requireAdmin, adminImageUpload.single('siteImage'), async (req, res, next) => {
    try {
      if (!req.file) {
        res.status(400).json({ error: 'Choose an image first.' });
        return;
      }
      const url = await processUploadedImage(req.file.path, PUBLIC_UPLOADS_DIR);
      if (req.body?.targetKey === 'hero_image_url') {
        const db = getDb();
        db.prepare(`INSERT OR REPLACE INTO site_settings (key, value_json, updated_at) VALUES ('hero_image_url', ?, ?)`).run(JSON.stringify(url), new Date().toISOString());
        logAdminAudit(db, 'SITE_IMAGE_UPLOADED', 'settings', 'hero_image_url', { url }, req.ip || '');
      }
      res.status(201).json({ url, targetKey: req.body?.targetKey || '' });
    } catch (err) {
      next(err);
    }
  });

  router.use('/admin', adminInsightRoutes());
  router.use((_req, res) => {
    res.status(404).json({ error: 'Not found.' });
  });

  return router;
}
