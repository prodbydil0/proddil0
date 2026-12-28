import data from 'virtual:preview-data';
import { navigate } from './router';

/** Answers every request from saved data. Nothing leaves the page and nothing is stored. */
const NO_SALE = 'This is a preview, so nothing can be bought here. On your own server this step opens PayPal.';
const NO_SAVE = 'This is a preview, so changes are not saved.';
type Answer = [number, unknown];

// The sample visits move along with the clock, so "online now" stays recent.
type Stamped = { last_seen_at: string };
const visits = data.admin['/visitors'] as { generatedAt: string; visitors: Stamped[]; mapPoints: Stamped[] } | undefined;
if (visits) {
  const passed = Date.now() - Date.parse(visits.generatedAt);
  for (const v of [...visits.visitors, ...visits.mapPoints]) v.last_seen_at = new Date(Date.parse(v.last_seen_at) + passed).toISOString();
}

function answer(method: string, url: string, body: Record<string, unknown>): Answer {
  const p = url.split('?')[0].replace(/^\/api/, '');
  if (p === '/config') return [200, data.config];
  if (p === '/beats') return [200, data.beats];
  if (p.startsWith('/analytics/') || /\/played?$/.test(p)) return [200, {}];
  if (p === '/checkout/discount') {
    // Same sums as server/discounts.ts, for the one sample code.
    const lines = (body.items as Array<{ licenseSlug: string }> | undefined)?.map((i) => i.licenseSlug) || [String(body.target)];
    const subtotalUsd = lines.reduce((sum, slug) => sum + [...data.config.licenses, ...data.config.services].find((x) => x.slug === slug)!.price_usd, 0);
    if (String(body.code).trim().toUpperCase() !== 'LATENIGHT') return [400, { error: 'This code does not exist. The sample code is LATENIGHT.' }];
    if (subtotalUsd < 60) return [400, { error: 'This code needs a subtotal of $60.00 or more.' }];
    const discountUsd = Math.round(subtotalUsd * 10) / 100;
    return [200, { code: 'LATENIGHT', subtotalUsd, discountUsd, totalUsd: subtotalUsd - discountUsd }];
  }
  if (p === '/orders/lookup') {
    const number = data.order.order.order_number;
    return body.token || String(body.orderNumber).trim().toUpperCase() === number ? [200, data.order] : [404, { error: `This preview knows one order: ${number}, with any email address.` }];
  }
  if (p.startsWith('/vault/')) return [200, data.vault];
  if (p === '/admin/auth-status') return [200, { needsInitialSetup: false, needsSetupCode: false }];
  if (p === '/admin/login') return [200, { token: 'preview' }];
  if (p.startsWith('/admin/')) return method === 'GET' && data.admin[p.slice(6)] ? [200, data.admin[p.slice(6)]] : [403, { error: NO_SAVE }];
  return p.startsWith('/checkout') || p.startsWith('/paypal') ? [503, { error: NO_SALE }] : [404, { error: 'Not part of this preview.' }];
}
const parse = (body: unknown): Record<string, unknown> => { try { return typeof body === 'string' ? JSON.parse(body) : {}; } catch { return {}; } };

const realFetch = window.fetch.bind(window);
window.fetch = async (input, init) => {
  if (typeof input !== 'string' || !input.startsWith('/api/')) return realFetch(input, init);
  const [status, json] = answer(init?.method || 'GET', input, parse(init?.body));
  return new Response(JSON.stringify(json), { status, headers: { 'Content-Type': 'application/json' } });
};
class PreviewRequest {
  status = 0;
  responseText = '';
  upload: { onprogress?: unknown } = {};
  onload: (() => void) | null = null;
  onerror: (() => void) | null = null;
  private method = 'GET';
  private url = '';
  open(method: string, url: string) { this.method = method; this.url = url; }
  setRequestHeader() { /* not needed */ }
  send(body: unknown) {
    const [status, json] = answer(this.method, this.url, parse(body));
    this.status = status;
    this.responseText = JSON.stringify(json);
    setTimeout(() => this.onload?.(), 0);
  }
}
window.XMLHttpRequest = PreviewRequest as unknown as typeof XMLHttpRequest;
if (__STUDIO__) try { sessionStorage.setItem('dil0.admin', 'preview'); } catch { /* the sign-in form accepts anything */ }

// Seeking needs a server that can send parts of a file. A copy in memory always can.
const copies = new Map<string, string>();
const src = Object.getOwnPropertyDescriptor(HTMLMediaElement.prototype, 'src')!;
Object.defineProperty(HTMLMediaElement.prototype, 'src', { ...src, set(value: string) { src.set!.call(this, copies.get(value) || value); } });
async function copyAudio() {
  for (const b of data.beats.beats) {
    const file = b.preview_audio_url;
    await realFetch(file).then(async (r) => { if (r.ok) copies.set(file, URL.createObjectURL(new Blob([await r.arrayBuffer()], { type: 'audio/mpeg' }))); }).catch(() => undefined);
  }
}

const embedded = window.location.hash === '#embed';
if (!embedded) {
  window.addEventListener('load', () => setTimeout(copyAudio, 400));
  const note = document.getElementById('preview-note')!;
  let timer = 0;
  const say = (text: string) => { note.textContent = text; note.hidden = false; clearTimeout(timer); timer = window.setTimeout(() => { note.hidden = true; }, 5000); };
  document.addEventListener('click', (e) => {
    const a = (e.target as Element).closest?.('a[href^="/"]');
    if (!a) return;
    const href = a.getAttribute('href')!;
    if (href.startsWith('/api/')) { e.preventDefault(); say('Downloads work on your own server. This preview has no files to send.'); }
    else if (a.closest('#preview-bar') || a.hasAttribute('target')) { e.preventDefault(); navigate(href); }
  }, true);
} else document.getElementById('preview-bar')!.remove();
