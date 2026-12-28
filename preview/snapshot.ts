import fs from 'fs';
import http from 'http';
import os from 'os';
import path from 'path';
import { startMockPayPal } from '../tests/mock-paypal';

/** Runs the real server on temporary data, makes a few test purchases and saves what it answers. */
export async function takeSnapshot(outDir: string): Promise<Record<string, unknown>> {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'dil0-preview-'));
  const paypal = await startMockPayPal();
  Object.assign(process.env, {
    NODE_ENV: 'test', DATABASE_PATH: path.join(root, 'main.db'), STORAGE_DIR: path.join(root, 'storage'), PUBLIC_UPLOADS_DIR: path.join(root, 'uploads'),
    ADMIN_PASSWORD: 'preview-only', PAYPAL_API_BASE: paypal.url, PAYPAL_CLIENT_SECRET: 'stand-in', PAYPAL_WEBHOOK_ID: 'stand-in',
    APP_URL: 'https://your-domain.com', SUPPORT_EMAIL: 'support@proddil0.com', RESEND_API_KEY: '', BREVO_API_KEY: '', ADMIN_NOTIFICATION_EMAIL: '', PAYPAL_MERCHANT_ID: '',
  });
  const { createAppServer } = await import('../server');
  const { closeDatabase } = await import('../server/db');
  const server = http.createServer(await createAppServer());
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  const base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  let ip = 0;
  let token = '';
  const call = async (method: string, url: string, body?: unknown): Promise<any> => {
    ip += 1;
    const res = await fetch(base + url, { method, headers: { 'Content-Type': 'application/json', 'x-forwarded-for': `203.0.113.${ip % 250}`, ...(token ? { Authorization: `Bearer ${token}` } : {}) }, body: body === undefined ? undefined : JSON.stringify(body) });
    if (!res.ok) throw new Error(`${method} ${url}: ${res.status} ${await res.text()}`);
    return res.json();
  };
  try {
    token = (await call('POST', '/api/admin/login', { password: 'preview-only' })).token;
    const { beats } = await call('GET', '/api/beats');
    const buy = async (item: object, customerName: string, pay = true) => {
      const o = await call('POST', '/api/checkout/orders', { customerName, customerEmail: `${customerName.toLowerCase().replace(/ /g, '.')}@example.com`, sessionToken: `preview-session-${ip}`, acceptedTerms: true, ...item });
      if (!pay) return o;
      const { paypalOrderId } = await call('POST', '/api/paypal/create-order', { orderNumber: o.orderNumber, accessToken: o.accessToken });
      await call('POST', '/api/paypal/capture-order', { orderNumber: o.orderNumber, accessToken: o.accessToken, paypalOrderId });
      return o;
    };
    const lease = (i: number) => ({ itemType: 'beat_license', beatId: beats[i].id, licenseSlug: 'basic_lease' });
    const order = await buy(lease(0), 'Nova Vale');
    await buy(lease(1), 'Kit Moreno');
    await buy(lease(0), 'June Okafor');
    await buy(lease(3), 'Sam Aldous', false);
    for (let i = 0; i < 14; i++) {
      const sessionId = `preview-visitor-${i}`;
      await call('POST', '/api/analytics/visit', { sessionId, pagePath: '/', referrer: '', deviceType: i % 3 ? 'mobile' : 'desktop' });
      for (const b of beats.slice(0, 1 + (i % 4))) await call('POST', '/api/analytics/play', { beatId: b.id, sessionId });
    }
    await call('POST', '/api/admin/vaults', { title: 'Three for the summer', recipient_name: 'Atlas Records', message: 'Three ideas for the next single. The second one still needs a bridge.', allow_download: false, stream_source: 'preview', beat_ids: [beats[5].id, beats[2].id, beats[4].id] });
    const { vaults } = await call('GET', '/api/admin/vaults');

    const admin: Record<string, unknown> = {};
    for (const p of ['/overview', '/insights?range=30d', '/beats', '/vaults', '/orders', '/service-projects', '/customers', '/discounts', '/payments', '/emails', '/settings', '/visitors?range=30d', '/backups']) {
      admin[p.split('?')[0]] = await call('GET', `/api/admin${p}`);
    }
    const data = {
      config: await call('GET', '/api/config'),
      beats: await call('GET', '/api/beats'),
      order: await call('POST', '/api/orders/lookup', { orderNumber: order.orderNumber, token: order.accessToken }),
      vault: await call('GET', `/api/vault/${vaults[0].token}`),
      admin,
    };
    fs.mkdirSync(path.join(outDir, 'audio'), { recursive: true });
    for (const b of beats) fs.writeFileSync(path.join(outDir, 'audio', `${b.slug}.mp3`), Buffer.from(await (await fetch(base + b.preview_audio_url)).arrayBuffer()));

    // Beat previews become files. Vault tracks are the same recordings.
    const slugOf = new Map<string, string>(beats.map((b: { title: string; slug: string }) => [b.title, b.slug]));
    const fix = (value: any): any => {
      if (Array.isArray(value)) return value.map(fix);
      if (!value || typeof value !== 'object') return typeof value === 'string' ? value.replace(/^\/art\//, 'art/') : value;
      const next = Object.fromEntries(Object.entries(value).map(([k, v]) => [k, fix(v)]));
      const slug = slugOf.get(String(value.title));
      if (slug) for (const k of ['preview_audio_url', 'stream_url']) if (k in next) next[k] = `audio/${slug}.mp3`;
      return next;
    };
    return fix(data);
  } finally {
    server.close();
    server.closeAllConnections();
    closeDatabase();
    paypal.close();
    fs.rmSync(root, { recursive: true, force: true });
  }
}
