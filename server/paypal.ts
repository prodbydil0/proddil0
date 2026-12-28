import crypto from 'crypto';
import { getDb, generateOrderNumber, generateReceiptNumber, logAdminAudit } from './db';
import { sendOrderConfirmedEmails, sendServiceNotificationEmail, getEmailConfig } from './email';
import { isGeneratedAssetPath } from './storage';
import { resolveDiscount } from './discounts';
import { beatItemsOf, issueDownloads } from './orderItems';

export const PAYPAL_PUBLIC_CLIENT_ID =
  process.env.PAYPAL_CLIENT_ID?.trim() ||
  'BAAThoF6XGlz9mYl_0qXtNFrC1tNo7eSmjv_TTxvdvBY3yNgj7PeTP3rzckzowIRUw4kXLuFAAV-410_yc';

export const HOSTED_BUTTON_MAP: Record<string, { buttonId: string; fixedPriceUsd: number }> = {
  basic_lease: { buttonId: 'PZJ83EHPPB5LN', fixedPriceUsd: 49.99 },
  exclusive_lease: { buttonId: 'QB2KMZ75PUNU6', fixedPriceUsd: 299.99 },
  custom_beat: { buttonId: '2Z9VQHNBSGEG8', fixedPriceUsd: 399.0 },
  mix_master: { buttonId: 'QY6K8NED58S4J', fixedPriceUsd: 69.99 },
};

export function isOrdersApiEnabled(): boolean {
  return Boolean(process.env.PAYPAL_CLIENT_SECRET?.trim());
}

export function isDemoModeAllowed(): boolean {
  return process.env.NODE_ENV === 'test' && process.env.ALLOW_TEST_HARNESS === 'true';
}

/** An error whose message is safe to show to the customer. */
export class CheckoutError extends Error {
  constructor(
    message: string,
    public statusCode = 400,
    public code = 'checkout_error',
  ) {
    super(message);
  }
}

function getPayPalApiBase(): string {
  // The automated tests run against a local stand-in. The override is ignored everywhere else.
  if (process.env.NODE_ENV === 'test' && process.env.PAYPAL_API_BASE) return process.env.PAYPAL_API_BASE;
  const mode = (process.env.PAYPAL_MODE || 'live').toLowerCase();
  return mode === 'sandbox' ? 'https://api-m.sandbox.paypal.com' : 'https://api-m.paypal.com';
}

let cachedToken: { value: string; expiresAt: number; key: string } | null = null;

async function getPayPalAccessToken(): Promise<string> {
  const secret = process.env.PAYPAL_CLIENT_SECRET?.trim();
  if (!secret) throw new CheckoutError('Online payment is not configured on this server.', 503, 'paypal_not_configured');
  const key = `${getPayPalApiBase()}:${secret.length}:${PAYPAL_PUBLIC_CLIENT_ID}`;
  if (cachedToken && cachedToken.key === key && cachedToken.expiresAt > Date.now()) return cachedToken.value;

  const auth = Buffer.from(`${PAYPAL_PUBLIC_CLIENT_ID}:${secret}`).toString('base64');
  const resp = await fetch(`${getPayPalApiBase()}/v1/oauth2/token`, {
    method: 'POST',
    headers: { Authorization: `Basic ${auth}`, 'Content-Type': 'application/x-www-form-urlencoded' },
    body: 'grant_type=client_credentials',
    signal: AbortSignal.timeout(15_000),
  });
  if (!resp.ok) {
    console.error(`[paypal] OAuth request failed with HTTP ${resp.status}.`);
    throw new CheckoutError('PayPal is not reachable right now. Nothing was charged. Try again in a minute.', 502, 'paypal_auth');
  }
  const data = (await resp.json()) as { access_token: string; expires_in?: number };
  cachedToken = { value: data.access_token, key, expiresAt: Date.now() + Math.max(60, (data.expires_in || 300) - 120) * 1000 };
  return data.access_token;
}

interface PayPalResponse<T> {
  ok: boolean;
  status: number;
  data: T;
  issue: string;
}

async function callPayPal<T>(
  method: 'GET' | 'POST',
  apiPath: string,
  options: { body?: string; requestId?: string } = {},
): Promise<PayPalResponse<T>> {
  const token = await getPayPalAccessToken();
  let resp: Response;
  try {
    resp = await fetch(`${getPayPalApiBase()}${apiPath}`, {
      method,
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
        Prefer: 'return=representation',
        ...(options.requestId ? { 'PayPal-Request-Id': options.requestId } : {}),
      },
      body: options.body,
      signal: AbortSignal.timeout(20_000),
    });
  } catch {
    throw new CheckoutError('PayPal did not answer in time. Your order is saved; check its status before paying again.', 504, 'paypal_timeout');
  }
  const data = (await resp.json().catch(() => ({}))) as T & { name?: string; debug_id?: string; details?: Array<{ issue?: string }> };
  const issue = data?.details?.[0]?.issue || data?.name || '';
  if (!resp.ok) console.error(`[paypal] ${method} ${apiPath.split('/').slice(0, 4).join('/')} HTTP ${resp.status} ${issue} debug_id=${data?.debug_id || '-'}`);
  return { ok: resp.ok, status: resp.status, data, issue };
}

export function releaseExpiredReservations(): number {
  const db = getDb();
  const now = new Date().toISOString();
  const res = db
    .prepare(
      `UPDATE exclusive_reservations SET status = 'expired' WHERE status = 'active' AND expires_at <= ?`,
    )
    .run(now);
  return res.changes;
}

export interface CreateCheckoutInput {
  itemType: 'beat_license' | 'service';
  /** Everything in the cart. A single beat may also come as beatId and licenseSlug. */
  items?: Array<{ beatId: string; licenseSlug: 'basic_lease' | 'exclusive_lease' }>;
  beatId?: string;
  licenseSlug?: 'basic_lease' | 'exclusive_lease';
  serviceSlug?: 'mix_master' | 'custom_beat';
  customerName: string;
  customerEmail: string;
  sessionToken: string;
  acceptedTerms: boolean;
  discountCode?: string;
  serviceDetails?: {
    artistName?: string;
    songTitle?: string;
    preferredGenre?: string;
    artistInspiration?: string;
    referenceTracks?: string;
    preferredBpm?: string;
    preferredKey?: string;
    mood?: string;
    creativeDirection?: string;
    additionalNotes?: string;
  };
}

export interface BeatSaleState {
  status: string;
  is_vault: number;
  release_at: string | null;
  private_mp3_path: string;
  private_wav_path: string;
  private_zip_path: string;
}

/**
 * Explains why a beat cannot be bought, or returns null when it can.
 * Both licenses promise MP3, WAV and stems, so all three must exist before money is taken.
 */
export function getPurchaseBlocker(beat: BeatSaleState): { code: string; message: string } | null {
  if (beat.status === 'sold_exclusively') return { code: 'sold', message: 'This beat was sold exclusively and can no longer be licensed.' };
  if (beat.status !== 'published' || beat.is_vault || (beat.release_at && beat.release_at > new Date().toISOString())) {
    return { code: 'unavailable', message: 'This beat is not available for licensing.' };
  }
  const files = [beat.private_mp3_path, beat.private_wav_path, beat.private_zip_path];
  if (process.env.NODE_ENV === 'production' && files.some((f) => isGeneratedAssetPath(f))) {
    return { code: 'demo', message: 'This is a demo track. It is not for sale.' };
  }
  if (files.some((f) => !f)) return { code: 'files_missing', message: 'The files for this beat are not ready yet, so it cannot be bought.' };
  return null;
}

const RESERVATION_MS = 15 * 60 * 1000;
export const MAX_CART_ITEMS = 20;

interface LicenseRow {
  id: string;
  slug: 'basic_lease' | 'exclusive_lease';
  name: string;
  price_usd: number;
  fixed_hosted_button_price_usd: number;
  paypal_hosted_button_id: string;
  terms_json: string;
  contract_template: string;
  current_version: number;
}

/** Checks every beat and license in the cart. Nothing is written until all of them pass. */
function loadCartLines(db: ReturnType<typeof getDb>, wanted: NonNullable<CreateCheckoutInput['items']>, sessionToken: string, nowIso: string) {
  if (!wanted.length) throw new CheckoutError('Beat ID and license type are required.', 400);
  if (wanted.length > MAX_CART_ITEMS) throw new CheckoutError(`An order can hold up to ${MAX_CART_ITEMS} beats. Split the cart in two.`, 400);
  if (new Set(wanted.map((w) => w.beatId)).size !== wanted.length) throw new CheckoutError('The same beat is in the cart twice. Keep one license per beat.', 400);
  const named = (title: string, message: string) => (wanted.length > 1 ? `${title}: ${message}` : message);

  return wanted.map((w) => {
    const beat = db.prepare(`SELECT * FROM beats WHERE id = ?`).get(w.beatId) as
      | ({ id: string; title: string; bpm: number; musical_key: string } & BeatSaleState)
      | undefined;
    if (!beat) throw new CheckoutError('This beat is not available for licensing.', 409, 'unavailable');
    const blocker = getPurchaseBlocker(beat);
    if (blocker) throw new CheckoutError(named(beat.title, blocker.message), 409, blocker.code);

    const held = db
      .prepare(`SELECT session_token FROM exclusive_reservations WHERE beat_id = ? AND status = 'active' AND expires_at > ?`)
      .get(beat.id, nowIso) as { session_token: string } | undefined;
    if (held && held.session_token !== sessionToken) {
      throw new CheckoutError(
        named(beat.title, 'Another artist is checking out an exclusive license for this beat right now. If they do not finish, it opens again within 15 minutes.'),
        409,
      );
    }
    const license = db.prepare(`SELECT * FROM licenses WHERE slug = ?`).get(w.licenseSlug) as LicenseRow | undefined;
    if (!license) throw new CheckoutError('Selected license tier not found.', 404);
    const version = db.prepare(`SELECT id FROM license_versions WHERE license_id = ? AND version = ?`).get(license.id, license.current_version) as
      | { id: string }
      | undefined;
    return { beat, license, versionId: version?.id || null };
  });
}

export function createPendingCheckoutOrder(input: CreateCheckoutInput) {
  const db = getDb();
  const ordersApiEnabled = isOrdersApiEnabled();
  const now = new Date();
  const nowIso = now.toISOString();
  const reservationExpiresIso = new Date(now.getTime() + RESERVATION_MS).toISOString();

  if (!input.acceptedTerms) {
    throw new CheckoutError('Accept the agreement before continuing.');
  }

  const tx = db.transaction(() => {
    releaseExpiredReservations();

    const orderId = crypto.randomUUID();
    const orderNumber = generateOrderNumber(db);

    if (input.itemType === 'beat_license') {
      const single = input.beatId && input.licenseSlug ? [{ beatId: input.beatId, licenseSlug: input.licenseSlug }] : [];
      const lines = loadCartLines(db, input.items?.length ? input.items : single, input.sessionToken, nowIso);
      const first = lines[0];

      if (!ordersApiEnabled && !isDemoModeAllowed() && lines.length > 1) {
        // A Hosted Button charges one fixed price, so it cannot collect a cart total.
        throw new CheckoutError('Several beats cannot be paid together on this store yet. Check out one beat at a time.', 409, 'cart_unavailable');
      }
      // Price synchronization safeguard for static Hosted Buttons
      if (!ordersApiEnabled && lines.length === 1 && Math.abs(first.license.price_usd - first.license.fixed_hosted_button_price_usd) > 0.001) {
        throw new CheckoutError('Checkout for this license is paused while its price is being updated. Please try again later or contact support.', 409);
      }

      const subtotalUsd = Math.round(lines.reduce((sum, l) => sum + l.license.price_usd, 0) * 100) / 100;
      const discount = resolveDiscount(db, input.discountCode, lines.map((l) => ({ target: l.license.slug, priceUsd: l.license.price_usd })));
      const totalUsd = discount ? discount.totalUsd : subtotalUsd;
      const snapshots = lines.map(({ license }) =>
        JSON.stringify({
          licenseName: license.name,
          licenseVersion: license.current_version,
          terms: JSON.parse(license.terms_json),
          contractTemplate: license.contract_template,
        }),
      );

      // The order row keeps the first beat, which is all that single-beat orders ever need. order_items holds the full list.
      db.prepare(
        `INSERT INTO orders (id, order_number, item_type, beat_id, license_id, license_version_id, customer_name, customer_email, subtotal_usd, discount_usd, discount_code, session_token, tax_usd, total_usd, currency, payment_method, payment_status, paypal_hosted_button_id, accepted_terms_at, accepted_terms_snapshot_json, created_at, updated_at)
         VALUES (?, ?, 'beat_license', ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, 'USD', 'paypal', 'pending', ?, ?, ?, ?, ?)`,
      ).run(
        orderId,
        orderNumber,
        first.beat.id,
        first.license.id,
        first.versionId,
        input.customerName.trim(),
        input.customerEmail.trim().toLowerCase(),
        subtotalUsd,
        discount?.discountUsd || 0,
        discount?.code || null,
        input.sessionToken,
        totalUsd,
        lines.length === 1 ? first.license.paypal_hosted_button_id : '',
        nowIso,
        snapshots[0],
        nowIso,
        nowIso,
      );

      const addItem = db.prepare(
        `INSERT INTO order_items (id, order_id, item_type, item_ref_id, title, subtitle, unit_price_usd, quantity, total_usd, metadata_json, license_id, license_slug, terms_snapshot_json, paid_usd)
         VALUES (?, ?, 'beat_license', ?, ?, ?, ?, 1, ?, ?, ?, ?, ?, ?)`,
      );
      lines.forEach(({ beat, license }, i) => {
        addItem.run(
          crypto.randomUUID(),
          orderId,
          beat.id,
          beat.title,
          `${license.name} (${beat.bpm} BPM · ${beat.musical_key})`,
          license.price_usd,
          license.price_usd,
          JSON.stringify({ bpm: beat.bpm, musicalKey: beat.musical_key, licenseSlug: license.slug }),
          license.id,
          license.slug,
          snapshots[i],
          discount ? discount.lineTotals[i] : license.price_usd,
        );
        if (license.slug !== 'exclusive_lease') return;
        // Release any prior active reservation owned by the same session on this beat
        db.prepare(`UPDATE exclusive_reservations SET status = 'released' WHERE beat_id = ? AND session_token = ? AND status = 'active'`).run(beat.id, input.sessionToken);
        db.prepare(
          `INSERT INTO exclusive_reservations (id, beat_id, order_id, session_token, status, expires_at, created_at)
           VALUES (?, ?, ?, ?, 'active', ?, ?)`,
        ).run(crypto.randomUUID(), beat.id, orderId, input.sessionToken, reservationExpiresIso, nowIso);
      });

      return {
        orderId,
        orderNumber,
        itemType: 'beat_license' as const,
        productName: lines.length === 1 ? first.beat.title : `${lines.length} beats`,
        productSubtitle: lines.length === 1 ? first.license.name : lines.map((l) => l.beat.title).join(', '),
        itemCount: lines.length,
        subtotalUsd,
        discountUsd: discount?.discountUsd || 0,
        totalUsd,
        hostedButtonId: lines.length === 1 ? first.license.paypal_hosted_button_id : '',
        reservationExpiresAt: lines.some((l) => l.license.slug === 'exclusive_lease') ? reservationExpiresIso : null,
      };
    }

    // Service checkout
    if (!input.serviceSlug) {
      throw new CheckoutError('Service type is required.', 400);
    }
    const svc = db
      .prepare(`SELECT * FROM service_configs WHERE slug = ?`)
      .get(input.serviceSlug) as
      | {
          id: string;
          slug: 'mix_master' | 'custom_beat';
          name: string;
          price_usd: number;
          fixed_hosted_button_price_usd: number;
          paypal_hosted_button_id: string;
        }
      | undefined;
    if (!svc) {
      throw new CheckoutError('Service configuration not found.', 404);
    }

    if (!ordersApiEnabled && Math.abs(svc.price_usd - svc.fixed_hosted_button_price_usd) > 0.001) {
      throw new CheckoutError('Checkout for this service is paused while its price is being updated. Please try again later or contact support.', 409);
    }

    const discount = resolveDiscount(db, input.discountCode, [{ target: svc.slug, priceUsd: svc.price_usd }]);
    const totalUsd = discount ? discount.totalUsd : svc.price_usd;

    db.prepare(
      `INSERT INTO orders (id, order_number, item_type, service_slug, customer_name, customer_email, subtotal_usd, discount_usd, discount_code, session_token, tax_usd, total_usd, currency, payment_method, payment_status, paypal_hosted_button_id, accepted_terms_at, accepted_terms_snapshot_json, created_at, updated_at)
       VALUES (?, ?, 'service', ?, ?, ?, ?, ?, ?, ?, 0, ?, 'USD', 'paypal', 'pending', ?, ?, ?, ?, ?)`,
    ).run(
      orderId,
      orderNumber,
      svc.slug,
      input.customerName.trim(),
      input.customerEmail.trim().toLowerCase(),
      svc.price_usd,
      discount?.discountUsd || 0,
      discount?.code || null,
      input.sessionToken,
      totalUsd,
      svc.paypal_hosted_button_id,
      nowIso,
      JSON.stringify({ serviceName: svc.name, details: input.serviceDetails || {} }),
      nowIso,
      nowIso,
    );

    db.prepare(
      `INSERT INTO order_items (id, order_id, item_type, item_ref_id, title, subtitle, unit_price_usd, quantity, total_usd, metadata_json, paid_usd)
       VALUES (?, ?, 'service', ?, ?, ?, ?, 1, ?, ?, ?)`,
    ).run(
      crypto.randomUUID(),
      orderId,
      svc.id,
      svc.name,
      input.serviceDetails?.songTitle || input.serviceDetails?.preferredGenre || 'Custom Production Brief',
      svc.price_usd,
      svc.price_usd,
      JSON.stringify(input.serviceDetails || {}),
      totalUsd,
    );

    const d = input.serviceDetails || {};
    db.prepare(
      `INSERT INTO service_projects (id, order_id, service_slug, status, artist_name, email, song_title, preferred_genre, artist_inspiration, reference_tracks, preferred_bpm, preferred_key, mood, creative_direction, additional_notes, created_at, updated_at)
       VALUES (?, ?, ?, 'Awaiting Payment', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(
      crypto.randomUUID(),
      orderId,
      svc.slug,
      (d.artistName || input.customerName).trim(),
      input.customerEmail.trim().toLowerCase(),
      d.songTitle || '',
      d.preferredGenre || '',
      d.artistInspiration || '',
      d.referenceTracks || '',
      d.preferredBpm || '',
      d.preferredKey || '',
      d.mood || '',
      d.creativeDirection || '',
      d.additionalNotes || '',
      nowIso,
      nowIso,
    );

    return {
      orderId,
      orderNumber,
      itemType: 'service' as const,
      productName: svc.name,
      productSubtitle: svc.slug === 'mix_master' ? 'Audio Engineering Service' : 'Bespoke Production Service',
      subtotalUsd: svc.price_usd,
      discountUsd: discount?.discountUsd || 0,
      totalUsd,
      hostedButtonId: svc.paypal_hosted_button_id,
      reservationExpiresAt: null,
    };
  });

  return tx.immediate();
}

interface PayableOrderRow {
  id: string;
  order_number: string;
  item_type: 'beat_license' | 'service';
  total_usd: number;
  currency: string;
  payment_status: string;
  paypal_order_id: string | null;
  session_token: string | null;
  product_label: string | null;
}

function loadPayableOrder(orderNumber: string): PayableOrderRow {
  const row = getDb()
    .prepare(
      `SELECT o.id, o.order_number, o.item_type, o.total_usd, o.currency, o.payment_status, o.paypal_order_id, o.session_token,
              (SELECT group_concat(i.title || ' · ' || i.subtitle, ', ') FROM order_items i WHERE i.order_id = o.id) AS product_label
       FROM orders o WHERE o.order_number = ?`,
    )
    .get(orderNumber) as PayableOrderRow | undefined;
  if (!row) throw new CheckoutError('Order not found.', 404, 'not_found');
  return row;
}

/**
 * Runs immediately before PayPal is asked to create or capture a payment, inside one
 * write transaction. It re-checks the beat and renews the exclusive hold, so an expired
 * checkout can never take money for a beat somebody else has bought or is buying.
 */
function assertOrderCanBePaid(orderNumber: string): PayableOrderRow {
  const db = getDb();
  return db
    .transaction(() => {
      releaseExpiredReservations();
      const order = loadPayableOrder(orderNumber);
      if (order.payment_status === 'paid' || order.payment_status === 'partially_refunded') {
        throw new CheckoutError('This order is already paid.', 409, 'already_paid');
      }
      if (order.payment_status === 'refunded' || order.payment_status === 'review') {
        throw new CheckoutError('This order can no longer be paid. Contact support and quote the order number.', 409, 'closed');
      }
      const nowIso = new Date().toISOString();

      for (const item of beatItemsOf(order.id)) {
        const blocker = getPurchaseBlocker(item);
        if (blocker) throw new CheckoutError(`${blocker.message} You have not been charged.`, 409, blocker.code);

        const other = db
          .prepare(
            `SELECT id FROM exclusive_reservations
             WHERE beat_id = ? AND status = 'active' AND expires_at > ? AND order_id != ? AND session_token != ?`,
          )
          .get(item.beat_id, nowIso, order.id, order.session_token || '');
        if (other) {
          throw new CheckoutError(`Another artist is checking out an exclusive license for ${item.title}. You have not been charged.`, 409, 'reserved');
        }

        if (item.license_slug === 'exclusive_lease') {
          const expires = new Date(Date.now() + RESERVATION_MS).toISOString();
          const renewed = db
            .prepare(`UPDATE exclusive_reservations SET expires_at = ? WHERE order_id = ? AND beat_id = ? AND status = 'active'`)
            .run(expires, order.id, item.beat_id);
          if (renewed.changes === 0) {
            db.prepare(
              `INSERT INTO exclusive_reservations (id, beat_id, order_id, session_token, status, expires_at, created_at)
               VALUES (?, ?, ?, ?, 'active', ?, ?)`,
            ).run(crypto.randomUUID(), item.beat_id, order.id, order.session_token || order.id, expires, nowIso);
          }
        }
      }

      if (order.payment_status !== 'pending') {
        db.prepare(`UPDATE orders SET payment_status = 'pending', updated_at = ? WHERE id = ?`).run(nowIso, order.id);
      }
      return order;
    })
    .immediate();
}

export async function createDynamicPayPalOrder(orderNumber: string) {
  const order = assertOrderCanBePaid(orderNumber);
  const value = order.total_usd.toFixed(2);
  const result = await callPayPal<{ id?: string }>('POST', '/v2/checkout/orders', {
    // One PayPal order per store order and amount, even if the button is pressed twice.
    requestId: `create-${order.id}-${value}`,
    body: JSON.stringify({
      intent: 'CAPTURE',
      purchase_units: [
        {
          reference_id: order.order_number,
          custom_id: order.order_number,
          invoice_id: order.order_number,
          description: (order.product_label || 'prod.dil0').slice(0, 127),
          amount: { currency_code: order.currency, value },
        },
      ],
      application_context: { brand_name: 'prod.dil0', shipping_preference: 'NO_SHIPPING', user_action: 'PAY_NOW' },
    }),
  });
  if (!result.ok || !result.data.id) {
    throw new CheckoutError('PayPal could not start this payment. Nothing was charged. Please try again.', 502, 'paypal_create');
  }
  getDb()
    .prepare(`UPDATE orders SET paypal_order_id = ?, updated_at = ? WHERE id = ?`)
    .run(result.data.id, new Date().toISOString(), order.id);
  return { paypalOrderId: result.data.id };
}

interface PayPalCapture {
  id: string;
  status: string;
  custom_id?: string;
  create_time?: string;
  amount: { currency_code: string; value: string };
}

interface PayPalOrderPayload {
  id?: string;
  status?: string;
  purchase_units?: Array<{
    custom_id?: string;
    reference_id?: string;
    payee?: { merchant_id?: string };
    payments?: { captures?: PayPalCapture[] };
  }>;
}

export type PaymentOutcome = {
  orderId: string;
  alreadyProcessed: boolean;
  status: 'paid' | 'review' | 'pending';
  receiptNumber?: string;
};

function settleFromPayPalOrder(order: PayableOrderRow, payload: PayPalOrderPayload, eventType: string): PaymentOutcome {
  const unit = payload.purchase_units?.[0];
  const capture = unit?.payments?.captures?.[0];
  if (!capture) throw new CheckoutError('PayPal has not completed this payment.', 402, 'not_completed');

  // The capture must belong to this order. The order number sent by the browser is never trusted for this.
  const boundTo = capture.custom_id || unit?.custom_id || unit?.reference_id;
  if (payload.id !== order.paypal_order_id || (boundTo && boundTo !== order.order_number)) {
    throw new CheckoutError('This payment belongs to a different order. Contact support.', 409, 'order_mismatch');
  }
  if (capture.status === 'PENDING') return { orderId: order.id, alreadyProcessed: false, status: 'pending' };
  if (capture.status !== 'COMPLETED') {
    throw new CheckoutError('Your bank or PayPal declined this payment. Nothing was charged. Try another card or PayPal balance.', 402, 'declined');
  }
  return finalizeVerifiedPayment({
    orderNumber: order.order_number,
    provider: 'paypal',
    transactionId: capture.id,
    paypalOrderId: payload.id,
    amountUsd: Number(capture.amount.value),
    currency: capture.amount.currency_code,
    merchantId: unit?.payee?.merchant_id || '',
    capturedAt: capture.create_time,
    eventType,
    rawPayload: payload,
    isDemo: false,
  });
}

/** Emails are sent after the order is committed. A mail failure is logged and retried, never thrown. */
function sendReceiptsInBackground(outcome: PaymentOutcome): void {
  if (outcome.status !== 'paid' || outcome.alreadyProcessed) return;
  sendOrderConfirmedEmails(outcome.orderId).catch((err) =>
    console.error(`[email] Receipt for order ${outcome.orderId} could not be prepared: ${(err as Error).message}`),
  );
}

export async function captureAndVerifyPayPalOrder(orderNumber: string, paypalOrderId: string): Promise<PaymentOutcome> {
  const known = loadPayableOrder(orderNumber);
  if (!known.paypal_order_id || known.paypal_order_id !== paypalOrderId) {
    throw new CheckoutError('This payment does not match the order. Start the checkout again.', 409, 'order_mismatch');
  }
  if (known.payment_status === 'paid') return { orderId: known.id, alreadyProcessed: true, status: 'paid' };

  const order = assertOrderCanBePaid(orderNumber);
  const result = await callPayPal<PayPalOrderPayload>('POST', `/v2/checkout/orders/${encodeURIComponent(paypalOrderId)}/capture`, {
    requestId: `capture-${paypalOrderId}`,
    body: '{}',
  });

  if (!result.ok) {
    if (result.issue === 'ORDER_ALREADY_CAPTURED') return reconcilePayPalOrder(orderNumber);
    if (result.issue === 'INSTRUMENT_DECLINED') {
      throw new CheckoutError('That card or account was declined. Nothing was charged. Choose another way to pay.', 402, 'instrument_declined');
    }
    if (result.issue === 'ORDER_NOT_APPROVED') {
      throw new CheckoutError('The payment was not approved in PayPal. Nothing was charged.', 402, 'not_approved');
    }
    throw new CheckoutError('PayPal could not confirm this payment yet. Check the order status before paying again.', 502, 'capture_failed');
  }

  const outcome = settleFromPayPalOrder(order, result.data, 'CHECKOUT.ORDER.CAPTURED');
  sendReceiptsInBackground(outcome);
  return outcome;
}

/** Asks PayPal for the real state of an order. Used after a lost response, a refresh, or by the background job. */
export async function reconcilePayPalOrder(orderNumber: string): Promise<PaymentOutcome> {
  const order = loadPayableOrder(orderNumber);
  if (order.payment_status === 'paid') return { orderId: order.id, alreadyProcessed: true, status: 'paid' };
  if (!order.paypal_order_id || !isOrdersApiEnabled()) return { orderId: order.id, alreadyProcessed: true, status: 'pending' };
  const result = await callPayPal<PayPalOrderPayload>('GET', `/v2/checkout/orders/${encodeURIComponent(order.paypal_order_id)}`);
  if (!result.ok || result.data.status !== 'COMPLETED') return { orderId: order.id, alreadyProcessed: true, status: 'pending' };
  const outcome = settleFromPayPalOrder(order, result.data, 'CHECKOUT.ORDER.RECONCILED');
  sendReceiptsInBackground(outcome);
  return outcome;
}

export function cancelPendingOrder(orderNumber: string): boolean {
  const db = getDb();
  return db
    .transaction(() => {
      const nowIso = new Date().toISOString();
      const res = db
        .prepare(`UPDATE orders SET payment_status = 'cancelled', updated_at = ? WHERE order_number = ? AND payment_status = 'pending' AND customer_reported_at IS NULL`)
        .run(nowIso, orderNumber);
      if (res.changes === 0) return false;
      db.prepare(
        `UPDATE exclusive_reservations SET status = 'released' WHERE status = 'active' AND order_id = (SELECT id FROM orders WHERE order_number = ?)`,
      ).run(orderNumber);
      return true;
    })
    .immediate();
}

/**
 * Hosted Buttons cannot carry the store's order number, so the buyer can hand over the PayPal
 * transaction ID. This only flags the order for review. It never marks anything as paid.
 */
export async function reportHostedPayment(orderNumber: string, transactionId: string): Promise<void> {
  const db = getDb();
  const nowIso = new Date().toISOString();
  const order = db
    .transaction(() => {
      const row = db
        .prepare(`SELECT id, payment_status, customer_name, customer_reported_at, total_usd FROM orders WHERE order_number = ?`)
        .get(orderNumber) as
        | { id: string; payment_status: string; customer_name: string; customer_reported_at: string | null; total_usd: number }
        | undefined;
      if (!row) throw new CheckoutError('Order not found.', 404, 'not_found');
      if (row.payment_status !== 'pending') throw new CheckoutError('This order is not waiting for a payment.', 409, 'not_pending');
      const used = db.prepare(`SELECT 1 FROM payment_transactions WHERE transaction_id = ?`).get(transactionId);
      if (used) throw new CheckoutError('That transaction ID is already linked to another order. Check the ID in your PayPal receipt.', 409, 'tx_used');
      db.prepare(`UPDATE orders SET customer_reported_tx = ?, customer_reported_at = COALESCE(customer_reported_at, ?), updated_at = ? WHERE id = ?`).run(
        transactionId,
        nowIso,
        nowIso,
        row.id,
      );
      // Hold an exclusive for one day so it is not sold twice while the producer checks PayPal.
      if (!row.customer_reported_at) {
        db.prepare(`UPDATE exclusive_reservations SET expires_at = ? WHERE order_id = ? AND status = 'active'`).run(
          new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString(),
          row.id,
        );
      }
      return row;
    })
    .immediate();

  const cfg = getEmailConfig();
  if (cfg.adminEmail && !order.customer_reported_at) {
    await sendServiceNotificationEmail({
      orderNumber,
      orderId: order.id,
      serviceProjectId: '',
      recipientEmail: cfg.adminEmail,
      eventType: 'payment_reported',
      subject: `Check payment for order #${orderNumber}`,
      headline: 'A customer reported a payment',
      message: `${order.customer_name} reports paying $${order.total_usd.toFixed(2)} for order #${orderNumber}.\nPayPal transaction ID: ${transactionId}\n\nFind it in PayPal, then confirm it under Orders in the admin. The files stay locked until you do.`,
    }).catch(() => undefined);
  }
}

/** Administrator confirmation of a hosted-button payment, checked against PayPal whenever credentials exist. */
export async function confirmPaymentByAdmin(orderNumber: string, transactionId: string, attestedAmount: number): Promise<PaymentOutcome> {
  const order = loadPayableOrder(orderNumber);
  let amount = attestedAmount;
  let currency = order.currency;
  let capturedAt: string | undefined;
  let raw: unknown = { attestedBy: 'admin', attestedAmount };

  if (isOrdersApiEnabled()) {
    const result = await callPayPal<PayPalCapture>('GET', `/v2/payments/captures/${encodeURIComponent(transactionId)}`);
    if (!result.ok) throw new CheckoutError('PayPal does not know this transaction ID for your account.', 422, 'tx_unknown');
    if (result.data.status !== 'COMPLETED') throw new CheckoutError(`PayPal reports this payment as ${result.data.status}, not completed.`, 422, 'tx_incomplete');
    if (result.data.custom_id && result.data.custom_id !== orderNumber) {
      throw new CheckoutError(`This transaction belongs to order ${result.data.custom_id}.`, 409, 'order_mismatch');
    }
    amount = Number(result.data.amount.value);
    currency = result.data.amount.currency_code;
    capturedAt = result.data.create_time;
    raw = result.data;
  }
  if (Math.abs(amount - order.total_usd) > 0.01 || currency !== order.currency) {
    throw new CheckoutError(`The amount does not match. This order is for $${order.total_usd.toFixed(2)} ${order.currency}.`, 422, 'amount_mismatch');
  }

  const outcome = finalizeVerifiedPayment({
    orderNumber,
    provider: 'paypal',
    transactionId,
    amountUsd: amount,
    currency,
    capturedAt,
    eventType: isOrdersApiEnabled() ? 'ADMIN.VERIFIED.WITH.PAYPAL' : 'ADMIN.CONFIRMED.MANUALLY',
    rawPayload: raw,
    isDemo: false,
  });
  sendReceiptsInBackground(outcome);
  return outcome;
}

export function finalizeVerifiedPayment(params: {
  orderNumber: string;
  provider: 'paypal' | 'demo_simulation';
  transactionId: string;
  paypalOrderId?: string;
  amountUsd: number;
  currency: string;
  merchantId?: string;
  capturedAt?: string;
  eventType: string;
  rawPayload: unknown;
  isDemo: boolean;
}): PaymentOutcome {
  const db = getDb();
  const nowIso = new Date().toISOString();

  const tx = db.transaction((): PaymentOutcome => {
    const existingTx = db
      .prepare(`SELECT pt.order_id, pt.status, o.order_number FROM payment_transactions pt JOIN orders o ON o.id = pt.order_id WHERE pt.transaction_id = ?`)
      .get(params.transactionId) as { order_id: string; status: string; order_number: string } | undefined;
    if (existingTx) {
      if (existingTx.order_number !== params.orderNumber) {
        throw new CheckoutError(`This transaction is already linked to order ${existingTx.order_number}.`, 409, 'tx_used');
      }
      return { orderId: existingTx.order_id, alreadyProcessed: true, status: existingTx.status === 'COMPLETED' ? 'paid' : 'review' };
    }

    const order = db
      .prepare(
        `SELECT * FROM orders WHERE order_number = ?`,
      )
      .get(params.orderNumber) as
      | {
          id: string;
          order_number: string;
          item_type: 'beat_license' | 'service';
          service_slug: 'mix_master' | 'custom_beat' | null;
          customer_email: string;
          total_usd: number;
          currency: string;
          payment_status: string;
          discount_code: string | null;
        }
      | undefined;
    if (!order) throw new CheckoutError(`Order ${params.orderNumber} not found.`, 404, 'not_found');

    const recordTransaction = (status: 'COMPLETED' | 'REVIEW') =>
      db
        .prepare(
          `INSERT INTO payment_transactions (id, order_id, provider, transaction_id, event_type, amount_usd, currency, status, merchant_id, raw_payload_json, verified_at, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          crypto.randomUUID(),
          order.id,
          params.provider,
          params.transactionId,
          params.eventType,
          params.amountUsd,
          params.currency,
          status,
          params.merchantId || '',
          JSON.stringify(params.rawPayload),
          nowIso,
          nowIso,
        );

    /**
     * Money has arrived but the order must not be fulfilled automatically. Throwing here would
     * leave no trace of the payment, so it is stored and put in front of the administrator.
     */
    const holdForReview = (reason: string): PaymentOutcome => {
      recordTransaction('REVIEW');
      const keepPaid = order.payment_status === 'paid' || order.payment_status === 'partially_refunded';
      db.prepare(
        `UPDATE orders SET payment_status = ?, review_reason = ?, paypal_capture_id = COALESCE(paypal_capture_id, ?), updated_at = ? WHERE id = ?`,
      ).run(keepPaid ? order.payment_status : 'review', reason, params.transactionId, nowIso, order.id);
      db.prepare(`UPDATE exclusive_reservations SET status = 'released' WHERE order_id = ? AND status = 'active'`).run(order.id);
      logAdminAudit(db, 'PAYMENT_HELD_FOR_REVIEW', 'order', order.id, { orderNumber: order.order_number, transactionId: params.transactionId, reason });
      return { orderId: order.id, alreadyProcessed: false, status: 'review' };
    };

    if (order.payment_status === 'paid' || order.payment_status === 'partially_refunded') {
      return holdForReview('A second payment arrived for an order that was already paid. Refund the duplicate in PayPal.');
    }
    if (order.payment_status === 'refunded') {
      return holdForReview('A payment arrived for an order that was already refunded.');
    }
    if (params.currency.toUpperCase() !== order.currency.toUpperCase() || Math.abs(params.amountUsd - order.total_usd) > 0.01) {
      return holdForReview(`Expected ${order.total_usd.toFixed(2)} ${order.currency}, received ${params.amountUsd.toFixed(2)} ${params.currency}.`);
    }
    const configuredMerchantId = process.env.PAYPAL_MERCHANT_ID?.trim();
    if (configuredMerchantId && params.merchantId && params.merchantId !== configuredMerchantId) {
      throw new CheckoutError('This payment was made to a different PayPal account.', 409, 'merchant_mismatch');
    }
    const items = beatItemsOf(order.id);
    for (const item of items) {
      if (item.status !== 'sold_exclusively') continue;
      const paidBeforeSale = Boolean(params.capturedAt && item.exclusive_sold_at && params.capturedAt < item.exclusive_sold_at);
      if (item.license_slug === 'exclusive_lease' || !paidBeforeSale) {
        return holdForReview(`${item.title} was sold exclusively to someone else before this payment arrived. Refund it in PayPal.`);
      }
    }

    recordTransaction('COMPLETED');
    db.prepare(
      `UPDATE orders SET payment_method = ?, payment_status = 'paid', review_reason = NULL, paypal_order_id = COALESCE(?, paypal_order_id), paypal_capture_id = ?, is_demo = ?, paid_at = ?, updated_at = ? WHERE id = ?`,
    ).run(params.provider, params.paypalOrderId || null, params.transactionId, params.isDemo ? 1 : 0, nowIso, nowIso, order.id);
    if (order.discount_code) {
      db.prepare(`UPDATE discount_codes SET used_count = used_count + 1, updated_at = ? WHERE code = ?`).run(nowIso, order.discount_code);
    }

    const receiptNumber = generateReceiptNumber(db);
    db.prepare(`INSERT OR IGNORE INTO receipts (id, receipt_number, order_id, issued_at, snapshot_json) VALUES (?, ?, ?, ?, ?)`).run(
      crypto.randomUUID(),
      receiptNumber,
      order.id,
      nowIso,
      JSON.stringify({
        receiptNumber,
        orderNumber: order.order_number,
        issuedAt: nowIso,
        totalUsd: order.total_usd,
        currency: order.currency,
        transactionId: params.transactionId,
      }),
    );

    if (order.item_type === 'beat_license') {
      issueDownloads(order, items.map((i) => i.beat_id));
      for (const item of items) {
        if (item.license_slug !== 'exclusive_lease') continue;
        db.prepare(
          `UPDATE beats SET status = 'sold_exclusively', featured = 0, exclusive_order_id = ?, exclusive_sold_at = ?, updated_at = ? WHERE id = ?`,
        ).run(order.id, nowIso, nowIso, item.beat_id);
        // Version 2 let a duplicated listing point at the same master files. Take those down with the original.
        db.prepare(
          `UPDATE beats SET status = 'archived', archived_at = ?, updated_at = ?
           WHERE id != ? AND status IN ('published', 'draft') AND private_wav_path != '' AND private_wav_path = (SELECT private_wav_path FROM beats WHERE id = ?)`,
        ).run(nowIso, nowIso, item.beat_id, item.beat_id);
        db.prepare(`UPDATE exclusive_reservations SET status = 'converted' WHERE order_id = ? AND beat_id = ?`).run(order.id, item.beat_id);
        db.prepare(
          `UPDATE exclusive_reservations SET status = 'released' WHERE beat_id = ? AND order_id != ? AND status = 'active'`,
        ).run(item.beat_id, order.id);
        logAdminAudit(db, 'EXCLUSIVE_BEAT_SOLD', 'beat', item.beat_id, {
          orderNumber: order.order_number,
          transactionId: params.transactionId,
          customerEmail: order.customer_email,
        });
      }
    } else if (order.item_type === 'service') {
      const hasFiles = db.prepare(`SELECT 1 FROM customer_uploads WHERE order_id = ? LIMIT 1`).get(order.id);
      const nextStatus = order.service_slug === 'mix_master' && !hasFiles ? 'Awaiting Customer Files' : 'Payment Confirmed';
      db.prepare(`UPDATE service_projects SET status = ?, updated_at = ? WHERE order_id = ?`).run(nextStatus, nowIso, order.id);
    }

    return { orderId: order.id, alreadyProcessed: false, status: 'paid', receiptNumber };
  });

  return tx.immediate();
}

interface PayPalWebhookResource {
  id?: string;
  status?: string;
  custom_id?: string;
  invoice_id?: string;
  create_time?: string;
  amount?: { value?: string; currency_code?: string };
  payee?: { merchant_id?: string };
  seller_payable_breakdown?: { total_refunded_amount?: { value?: string } };
  supplementary_data?: { related_ids?: { order_id?: string; capture_id?: string } };
  links?: Array<{ rel?: string; href?: string }>;
}

function findOrderForResource(resource: PayPalWebhookResource) {
  const captureFromLink = resource.links?.find((l) => l.rel === 'up')?.href?.match(/captures\/([^/?]+)/)?.[1];
  return getDb()
    .prepare(
      `SELECT id, order_number, customer_email, item_type, total_usd, payment_status, paypal_capture_id FROM orders
       WHERE order_number = @number OR (@orderId != '' AND paypal_order_id = @orderId) OR (@captureId != '' AND paypal_capture_id = @captureId)
       ORDER BY (order_number = @number) DESC LIMIT 1`,
    )
    .get({
      number: resource.custom_id || resource.invoice_id || '',
      orderId: resource.supplementary_data?.related_ids?.order_id || '',
      captureId: resource.supplementary_data?.related_ids?.capture_id || captureFromLink || resource.id || '',
    }) as
    | {
        id: string;
        order_number: string;
        customer_email: string;
        item_type: string;
        total_usd: number;
        payment_status: string;
        paypal_capture_id: string | null;
      }
    | undefined;
}

async function applyRefund(resource: PayPalWebhookResource, eventType: string): Promise<'processed' | 'unmatched'> {
  const db = getDb();
  const order = findOrderForResource(resource);
  if (!order) return 'unmatched';
  const nowIso = new Date().toISOString();

  // Refunding a duplicate or misdirected capture must not cancel the legitimate one.
  const captureId = resource.supplementary_data?.related_ids?.capture_id || resource.links?.find((l) => l.rel === 'up')?.href?.match(/captures\/([^/?]+)/)?.[1];
  const refundedTx = captureId
    ? (db.prepare(`SELECT status FROM payment_transactions WHERE transaction_id = ?`).get(captureId) as { status: string } | undefined)
    : undefined;
  if (refundedTx?.status === 'REVIEW') {
    db.prepare(`UPDATE payment_transactions SET status = 'REFUNDED' WHERE transaction_id = ?`).run(captureId);
    db.prepare(
      `UPDATE orders SET review_reason = NULL, payment_status = CASE WHEN payment_status = 'review' THEN 'refunded' ELSE payment_status END, updated_at = ? WHERE id = ?`,
    ).run(nowIso, order.id);
    logAdminAudit(db, 'REVIEW_PAYMENT_REFUNDED', 'order', order.id, { captureId });
    return 'processed';
  }

  const thisRefund = Number(resource.amount?.value || 0);
  const totalReported = Number(resource.seller_payable_breakdown?.total_refunded_amount?.value || 0);
  const full = eventType === 'PAYMENT.CAPTURE.REVERSED';
  const previous = (db.prepare(`SELECT refunded_usd FROM orders WHERE id = ?`).get(order.id) as { refunded_usd: number }).refunded_usd;
  const refunded = full ? order.total_usd : Math.min(order.total_usd, totalReported || previous + thisRefund);
  await recordRefund(order, refunded, eventType);
  return 'processed';
}

type RefundableOrder = { id: string; order_number: string; customer_email: string; total_usd: number };

/** Writes down a refund that already happened at PayPal. It never moves money. */
async function recordRefund(order: RefundableOrder, refunded: number, eventType: string): Promise<void> {
  const db = getDb();
  const nowIso = new Date().toISOString();
  const isFull = refunded >= order.total_usd - 0.01;

  db.transaction(() => {
    db.prepare(`UPDATE orders SET payment_status = ?, refunded_usd = ?, updated_at = ? WHERE id = ?`).run(
      isFull ? 'refunded' : 'partially_refunded',
      refunded,
      nowIso,
      order.id,
    );
    if (isFull) {
      db.prepare(`UPDATE download_entitlements SET revoked = 1 WHERE order_id = ?`).run(order.id);
      db.prepare(`UPDATE service_projects SET status = 'Refunded', updated_at = ? WHERE order_id = ?`).run(nowIso, order.id);
    }
    // An exclusively sold beat is never relisted automatically after a refund. The administrator decides.
    logAdminAudit(db, isFull ? 'ORDER_REFUNDED' : 'ORDER_PARTIALLY_REFUNDED', 'order', order.id, { refunded, eventType });
  }).immediate();

  const cfg = getEmailConfig();
  await sendServiceNotificationEmail({
    orderNumber: order.order_number,
    orderId: order.id,
    serviceProjectId: '',
    recipientEmail: order.customer_email,
    eventType: 'refund_confirmation',
    subject: `Refund for order #${order.order_number}`,
    headline: isFull ? 'Your order was refunded' : 'Your order was partly refunded',
    message: isFull
      ? `$${refunded.toFixed(2)} was refunded for order #${order.order_number}. The download links and license for this order are no longer active. Questions: ${cfg.supportEmail}.`
      : `$${refunded.toFixed(2)} of $${order.total_usd.toFixed(2)} was refunded for order #${order.order_number}. Your downloads and license stay active. Questions: ${cfg.supportEmail}.`,
  }).catch(() => undefined);
}

/** For Hosted Buttons, where PayPal does not tell the store about refunds. The amount is the total refunded so far. */
export async function recordManualRefund(orderNumber: string, totalRefunded: number): Promise<void> {
  const order = getDb()
    .prepare(`SELECT id, order_number, customer_email, total_usd, refunded_usd, payment_status FROM orders WHERE order_number = ?`)
    .get(orderNumber) as (RefundableOrder & { refunded_usd: number; payment_status: string }) | undefined;
  if (!order) throw new CheckoutError('Order not found.', 404, 'not_found');
  if (order.payment_status !== 'paid' && order.payment_status !== 'partially_refunded') {
    throw new CheckoutError('Only a paid order can be marked as refunded.', 409, 'not_paid');
  }
  const amount = Math.round(totalRefunded * 100) / 100;
  if (!Number.isFinite(amount) || amount <= order.refunded_usd || amount > order.total_usd) {
    throw new CheckoutError(`Enter an amount above $${order.refunded_usd.toFixed(2)} and up to $${order.total_usd.toFixed(2)}.`, 400, 'bad_amount');
  }
  await recordRefund(order, amount, 'ADMIN_RECORDED');
}

/** Statuses that mean an event was fully handled. 'verified' is what version 2 stored on success. */
const DONE_STATUSES = new Set(['processed', 'verified', 'ignored', 'unmatched']);

export async function verifyAndHandlePayPalWebhook(
  headers: Record<string, string | string[] | undefined>,
  body: unknown,
  rawBody?: string,
) {
  const db = getDb();
  const payload = (body || {}) as { id?: string; event_type?: string; resource?: PayPalWebhookResource };
  const eventId = String(payload.id || '');
  const eventType = String(payload.event_type || 'UNKNOWN').slice(0, 120);
  const nowIso = new Date().toISOString();

  /**
   * Rejected calls are logged under a random ID. Storing them under the event ID they claim
   * would let a forged request block the genuine event that PayPal sends later.
   */
  const logRejected = (status: string) => {
    db.prepare(
      `INSERT INTO webhook_events (id, provider, event_id, event_type, verified, status, payload_json, created_at)
       VALUES (?, 'paypal', ?, ?, 0, ?, ?, ?)`,
    ).run(crypto.randomUUID(), `rejected:${crypto.randomUUID()}`, eventType, status, JSON.stringify({ claimed_event_id: eventId.slice(0, 120) }), nowIso);
    db.prepare(
      `DELETE FROM webhook_events WHERE verified = 0 AND id NOT IN (SELECT id FROM webhook_events WHERE verified = 0 ORDER BY created_at DESC LIMIT 200)`,
    ).run();
  };

  const webhookId = process.env.PAYPAL_WEBHOOK_ID?.trim();
  if (!webhookId || !process.env.PAYPAL_CLIENT_SECRET?.trim()) {
    logRejected('rejected_missing_credentials');
    throw Object.assign(new Error('Webhook verification is not configured.'), { statusCode: 503 });
  }
  if (!eventId) throw Object.assign(new Error('Missing event ID.'), { statusCode: 400 });

  const header = (name: string) => String(headers[name] || '');
  const envelope = {
    auth_algo: header('paypal-auth-algo'),
    cert_url: header('paypal-cert-url'),
    transmission_id: header('paypal-transmission-id'),
    transmission_sig: header('paypal-transmission-sig'),
    transmission_time: header('paypal-transmission-time'),
    webhook_id: webhookId,
  };
  if (!envelope.transmission_sig || !envelope.transmission_id) {
    logRejected('invalid_signature');
    throw Object.assign(new Error('Invalid webhook signature.'), { statusCode: 401 });
  }
  // The event is forwarded byte for byte: re-serialising it can change numbers or escapes and break the signature.
  const verification = await callPayPal<{ verification_status?: string }>('POST', '/v1/notifications/verify-webhook-signature', {
    body: `${JSON.stringify(envelope).slice(0, -1)},"webhook_event":${rawBody || JSON.stringify(payload)}}`,
  });
  if (!verification.ok) throw Object.assign(new Error('Signature check is temporarily unavailable.'), { statusCode: 503 });
  if (verification.data.verification_status !== 'SUCCESS') {
    logRejected('invalid_signature');
    throw Object.assign(new Error('Invalid webhook signature.'), { statusCode: 401 });
  }

  const existing = db.prepare(`SELECT id, status FROM webhook_events WHERE event_id = ?`).get(eventId) as { id: string; status: string } | undefined;
  if (existing && DONE_STATUSES.has(existing.status)) return { duplicate: true, status: existing.status };
  if (existing) {
    db.prepare(`UPDATE webhook_events SET status = 'processing', attempts = attempts + 1 WHERE id = ?`).run(existing.id);
  } else {
    db.prepare(
      `INSERT INTO webhook_events (id, provider, event_id, event_type, verified, status, payload_json, created_at)
       VALUES (?, 'paypal', ?, ?, 1, 'processing', ?, ?)`,
    ).run(crypto.randomUUID(), eventId, eventType, JSON.stringify(payload), nowIso);
  }
  const finish = (status: string, error: string | null = null) =>
    db.prepare(`UPDATE webhook_events SET status = ?, error_message = ?, processed_at = ? WHERE event_id = ?`).run(status, error, new Date().toISOString(), eventId);

  try {
    const resource = payload.resource || {};
    let status: 'processed' | 'ignored' | 'unmatched' = 'ignored';

    if (eventType === 'PAYMENT.CAPTURE.COMPLETED') {
      const order = findOrderForResource(resource);
      if (!order || !resource.id) {
        // Typical for Hosted Buttons, which carry no order number. The administrator links it by hand.
        status = 'unmatched';
      } else {
        const outcome = finalizeVerifiedPayment({
          orderNumber: order.order_number,
          provider: 'paypal',
          transactionId: resource.id,
          paypalOrderId: resource.supplementary_data?.related_ids?.order_id,
          amountUsd: Number(resource.amount?.value || 0),
          currency: resource.amount?.currency_code || '',
          merchantId: resource.payee?.merchant_id,
          capturedAt: resource.create_time,
          eventType,
          rawPayload: payload,
          isDemo: false,
        });
        sendReceiptsInBackground(outcome);
        status = 'processed';
      }
    } else if (eventType === 'PAYMENT.CAPTURE.REFUNDED' || eventType === 'PAYMENT.CAPTURE.REVERSED') {
      status = await applyRefund(resource, eventType);
    } else if (eventType === 'PAYMENT.CAPTURE.DENIED' || eventType === 'PAYMENT.CAPTURE.DECLINED') {
      const order = findOrderForResource(resource);
      status = order ? 'processed' : 'unmatched';
      if (order?.payment_status === 'pending') {
        db.prepare(`UPDATE orders SET payment_status = 'failed', updated_at = ? WHERE id = ?`).run(nowIso, order.id);
        db.prepare(`UPDATE exclusive_reservations SET status = 'released' WHERE order_id = ? AND status = 'active'`).run(order.id);
      }
    }
    finish(status);
    return { duplicate: false, verified: true, eventType, status };
  } catch (err) {
    // Not marked as done, so PayPal's automatic retry gets another chance.
    finish('failed', (err as Error).message.slice(0, 500));
    throw Object.assign(new Error('The event could not be processed.'), { statusCode: 500 });
  }
}
