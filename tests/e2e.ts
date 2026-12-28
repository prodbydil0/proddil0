import assert from 'assert';
import { spawn, type ChildProcess } from 'child_process';
import fs from 'fs';
import { createRequire } from 'module';
import os from 'os';
import path from 'path';
import { startMockPayPal } from './mock-paypal';

/**
 * Drives the built store in a real browser: node tests need `npm run build` first.
 * PayPal is replaced twice, on the server by mock-paypal.ts and in the browser by a small
 * stand-in for the PayPal script. Nothing here can reach PayPal or your real data.
 *
 *   npm run build && npm run test:e2e
 *   E2E_SHOTS=folder  saves screenshots there
 */
interface Pw { chromium: { launch: (o?: object) => Promise<any> } }
let playwright: Pw;
try {
  playwright = createRequire(import.meta.url)('playwright') as Pw;
} catch {
  console.error('The browser tests need Playwright: npm install --no-save playwright && npx playwright install chromium');
  process.exit(1);
}
if (!fs.existsSync('dist/index.html')) {
  console.error('Run "npm run build" first.');
  process.exit(1);
}

if (!process.env.E2E_GROUP) {
  const codes = await Promise.all(['store', 'checkout', 'studio', 'sizes'].map((g) => new Promise<number>((resolve) => {
    let out = '';
    const child = spawn(process.execPath, ['--import', 'tsx', 'tests/e2e.ts'], { env: { ...process.env, E2E_GROUP: g } });
    child.stdout.on('data', (d) => (out += d));
    child.stderr.on('data', (d) => (out += d));
    child.on('exit', (code) => { console.log(`\n${g}\n${out.trim()}`); resolve(code ?? 1); });
  })));
  process.exit(codes.some(Boolean) ? 1 : 0);
}

const ROOT = fs.mkdtempSync(path.join(os.tmpdir(), 'dil0-e2e-'));
const SHOTS = process.env.E2E_SHOTS || '';
if (SHOTS) fs.mkdirSync(SHOTS, { recursive: true });
const PORT = 4700 + Math.floor(Math.random() * 900);
const BASE = `http://localhost:${PORT}`;
const PASSWORD = 'E2e-Password-2026';
const paypal = await startMockPayPal();

let server: ChildProcess;
let serverLog = '';
async function startServer(extra: Record<string, string> = {}) {
  server = spawn(process.execPath, ['--import', 'tsx', 'server.ts'], {
    env: {
      ...process.env, NODE_ENV: 'test', SERVE_DIST: 'true', PORT: String(PORT), APP_URL: BASE,
      DATABASE_PATH: path.join(ROOT, 'store.sqlite'), STORAGE_DIR: path.join(ROOT, 'storage'), PUBLIC_UPLOADS_DIR: path.join(ROOT, 'uploads'),
      ADMIN_PASSWORD: PASSWORD, PAYPAL_API_BASE: paypal.url, PAYPAL_CLIENT_SECRET: 'mock-secret', PAYPAL_WEBHOOK_ID: 'mock-webhook',
      RESEND_API_KEY: '', BREVO_API_KEY: '', GEO_LOOKUP: 'off', AUTO_BACKUP: 'off', ...extra,
    },
  });
  server.stdout!.on('data', (d) => (serverLog += d));
  server.stderr!.on('data', (d) => (serverLog += d));
  for (let i = 0; i < 120; i++) {
    if (await fetch(`${BASE}/api/health`).then((r) => r.ok, () => false)) return;
    await new Promise((r) => setTimeout(r, 150));
  }
  throw new Error(`The server did not start.\n${serverLog.slice(-2000)}`);
}
const stopServer = () => new Promise<void>((resolve) => { server.once('exit', () => resolve()); server.kill('SIGTERM'); });

/** Behaves like PayPal's script as far as the store can tell. Each button stands for one way it can end. */
const SDK = `window.paypal={
  HostedButtons:({hostedButtonId})=>({render:async(t)=>{const b=document.createElement('button');b.textContent='Hosted '+hostedButtonId;t.append(b)}}),
  Buttons:(c)=>({render:async(t)=>{
    const add=(name,fn)=>{const b=document.createElement('button');b.type='button';b.textContent=name;b.style.cssText='display:block;padding:10px';b.onclick=fn;t.append(b);return b};
    const pay=async()=>{let id;try{id=await c.createOrder()}catch(e){c.onError(e);return}await c.onApprove({orderID:id},{restart:()=>{const p=document.createElement('p');p.textContent='PayPal asks for another card';t.append(p)}})};
    add('PayPal pay',pay);
    add('PayPal cancel',async()=>{await c.createOrder();c.onCancel()});
  }})};`;

/** Without E2E_GROUP the groups run side by side, each with its own server and its own temporary data. */
let group = '';
let passed = 0;
let failed = 0;
const problems: string[] = [];
async function journey(name: string, fn: () => Promise<void>) {
  if (group !== process.env.E2E_GROUP && group !== 'every') return;
  if (process.env.E2E_ONLY && !name.toLowerCase().includes(process.env.E2E_ONLY.toLowerCase())) return;
  try {
    await fn();
    passed++;
    console.log(`PASS: ${name}`);
  } catch (err) {
    failed++;
    console.error(`FAIL: ${name}\n  ${(err as Error).message.split('\n').slice(0, 9).join('\n  ')}`);
  }
}

await startServer();
const browser = await playwright.chromium.launch({ args: ['--autoplay-policy=no-user-gesture-required'] });

async function open(url: string, viewport = { width: 1440, height: 900 }, options: Record<string, unknown> = {}) {
  const context = await browser.newContext({ viewport, acceptDownloads: true, deviceScaleFactor: Number(process.env.E2E_SCALE) || 1, ...options });
  await context.route('https://www.paypal.com/sdk/js**', (r: any) => r.fulfill({ contentType: 'text/javascript', body: SDK }));
  const page = await context.newPage();
  page.setDefaultTimeout(8000);
  page.setDefaultNavigationTimeout(25000);
  // Errors the page itself causes. A 4xx the test provokes on purpose is reported by the browser as a network line.
  page.on('console', (m: any) => ['error', 'warning'].includes(m.type()) && !/Failed to load resource|GPU stall|WebGL|GL Driver/.test(m.text()) && problems.push(`${url}: ${m.text()}`));
  page.on('pageerror', (e: Error) => problems.push(`${url}: ${e.message}`));
  page.on('response', (r: any) => r.status() >= 500 && r.status() !== 503 && problems.push(`${r.status()} ${r.url()}`));
  await page.goto(BASE + url, { waitUntil: 'networkidle' });
  return page;
}
const shot = async (page: any, name: string, fullPage = false) => { if (SHOTS) await page.screenshot({ path: path.join(SHOTS, `${name}.png`), fullPage }); };
const button = (p: any, name: string | RegExp, exact = false) => p.getByRole('button', { name, exact });
const text = async (p: any, sel = 'body') => (await p.locator(sel).first().innerText()) as string;
const audioTime = (p: any) => p.evaluate(() => (navigator.mediaSession?.metadata?.title || '') as string);
const position = (p: any) => p.evaluate(() => Number(document.querySelector('section[aria-label="Player"] [role="slider"]')?.getAttribute('aria-valuenow') || 0));

type Json = Record<string, any>;
const publicBeats = async (): Promise<Json[]> => ((await (await fetch(`${BASE}/api/beats`)).json()) as Json).beats;
const seeded = await publicBeats();
assert.ok(seeded.length >= 6, 'the empty store is seeded with the demo catalog');

/** Opens a beat, fills the checkout, and stops at the PayPal buttons. */
async function toPayment(page: any, license: 'Basic Lease' | 'Exclusive Lease', email: string) {
  await button(page.locator('section[aria-labelledby="license-this"]').locator('li').filter({ hasText: license }).first(), 'Buy', true).click();
  await fillContact(page, email);
}
async function fillContact(page: any, email: string) {
  const d = page.getByRole('dialog');
  await d.getByLabel('Name on the license').fill('Nova Vale');
  await d.getByLabel('Email').fill(email);
  await d.getByRole('checkbox').check();
  await button(d, 'Continue to payment').click();
  await button(d, 'PayPal pay').waitFor();
  return d;
}

const paidOrder = { url: '' };
try {
  group = 'store';
  await journey('01 Browse beats: the first beat is visible, playable and priced without scrolling far', async () => {
    const page = await open('/');
    assert.match(await text(page, 'h1'), /\w/);
    assert.ok(await page.getByRole('region', { name: /Featured/ }).isVisible());
    assert.strictEqual(await page.locator('#catalog [data-beat]').count(), seeded.length);
    assert.strictEqual(await page.locator('a[href*="admin"]').count(), 0, 'the store never links to the studio');
    await shot(page, '01-home');
    await page.context().close();
  });

  await journey('02 Search and filter, with the result kept in the address', async () => {
    const page = await open('/');
    const rows = page.locator('#catalog [data-beat]');
    await page.getByLabel('Search beats').fill(seeded[1].title);
    await page.waitForFunction(() => document.querySelectorAll('#catalog [data-beat]').length === 1);
    assert.match(page.url(), /[?&]q=/);
    await page.reload({ waitUntil: 'networkidle' });
    assert.strictEqual(await rows.count(), 1);
    await page.getByLabel('Search beats').fill('zzzz-nothing');
    await page.waitForFunction(() => !document.querySelector('#catalog [data-beat]'));
    await page.goto(`${BASE}/?genre=${encodeURIComponent(seeded[0].genre)}`, { waitUntil: 'networkidle' });
    assert.strictEqual(await rows.count(), seeded.filter((b) => b.genre === seeded[0].genre).length);
    await page.context().close();
  });

  await journey('03 Play, switch, and keep playing while moving between pages', async () => {
    const page = await open('/');
    await button(page.locator('#catalog'), `Play ${seeded[0].title}`).first().click();
    const player = page.getByRole('region', { name: 'Player' });
    await player.waitFor();
    await page.waitForFunction(() => Number(document.querySelector('section[aria-label="Player"] [role="slider"]')?.getAttribute('aria-valuenow')) > 0);
    assert.strictEqual(await audioTime(page), seeded[0].title);
    await page.getByRole('navigation', { name: 'Main' }).getByRole('link').nth(1).click();
    await page.waitForURL('**/licenses');
    const before = await position(page);
    await page.waitForTimeout(1300);
    assert.ok((await position(page)) >= before, 'still running on the next page');
    await button(player, 'Next track').click();
    await page.waitForFunction((t: string) => navigator.mediaSession?.metadata?.title !== t, seeded[0].title);
    await shot(page, '03-player');
    await page.context().close();
  });

  await journey('04 Seek with the keyboard and by clicking the waveform', async () => {
    const page = await open('/');
    await button(page.locator('#catalog'), `Play ${seeded[0].title}`).first().click();
    const slider = page.getByRole('region', { name: 'Player' }).getByRole('slider', { name: /Position/ });
    await page.waitForFunction(() => Number(document.querySelector('section[aria-label="Player"] [role="slider"]')?.getAttribute('aria-valuemax')) > 1);
    const max = Number(await slider.getAttribute('aria-valuemax'));
    const box = await slider.boundingBox();
    await page.mouse.click(box.x + box.width * 0.6, box.y + box.height / 2);
    await page.waitForTimeout(250);
    const clicked = await position(page);
    assert.ok(Math.abs(clicked - max * 0.6) < Math.max(2, max * 0.1), `clicked at 60%, got ${clicked} of ${max}`);
    await slider.focus();
    await page.keyboard.press('Home');
    await page.waitForTimeout(250);
    assert.ok((await position(page)) < clicked);
    await page.context().close();
  });

  await journey('05 A shared beat link opens the beat, with title and cover for link previews', async () => {
    const page = await open(`/beat/${seeded[2].slug}`);
    assert.strictEqual((await text(page, 'h1')).toLowerCase(), seeded[2].title.toLowerCase());
    const html = await (await fetch(`${BASE}/beat/${seeded[2].slug}`)).text();
    assert.ok(html.includes('og:image') && html.includes(seeded[2].title));
    await shot(page, '05-beat');
    await page.context().close();
  });

  await journey('06 Favorites survive a reload', async () => {
    const page = await open('/');
    await button(page.locator('#catalog'), `Favorite ${seeded[1].title}`).first().click();
    await page.goto(`${BASE}/favorites`, { waitUntil: 'networkidle' });
    assert.ok((await text(page, 'main')).toLowerCase().includes(seeded[1].title.toLowerCase()));
    await shot(page, '06-favorites');
    await page.context().close();
  });

  await journey('07 Cart: add beats, switch a license, reload, use a promo code, remove one', async () => {
    const page = await open('/');
    for (const b of seeded.slice(0, 2)) await button(page.locator('#catalog'), new RegExp(`^Add to cart: ${b.title}`)).click();
    await button(page, /^Cart, 2 beats/).click();
    const d = page.getByRole('dialog');
    await d.getByRole('group', { name: `License for ${seeded[1].title}` }).getByRole('button', { name: 'Exclusive' }).click();
    await d.getByText('$349.98').first().waitFor();
    await shot(page, '07-cart-drawer');
    await button(d, 'I have a promo code').click();
    await d.getByLabel('Promo code').fill('NOTREAL');
    await button(d, 'Apply').click();
    await d.getByRole('alert').waitFor();
    assert.strictEqual(await d.getByText('Discount').count(), 0, 'a wrong code changes nothing');
    await page.goto(`${BASE}/cart`, { waitUntil: 'networkidle' });
    assert.ok((await text(page, 'main')).includes('$349.98'), 'the cart survives a reload');
    await button(page, `Remove ${seeded[1].title}`).click();
    assert.ok((await text(page, 'main')).includes('$49.99') && !(await text(page, 'main')).includes('$349.98'));
    await shot(page, '07-cart');
    await button(page, /^Check out/).click();
    await page.getByRole('dialog').getByLabel('Email').waitFor();
    await page.context().close();
  });

  await journey('Grid and list, track drawer with its own link, license panel', async () => {
    const page = await open('/');
    await button(page.getByRole('group', { name: 'Layout' }), 'List').click();
    await page.reload({ waitUntil: 'networkidle' });
    assert.strictEqual(await button(page.getByRole('group', { name: 'Layout' }), 'List').getAttribute('aria-pressed'), 'true', 'the choice is remembered');
    assert.strictEqual(await page.locator('#catalog [data-beat]').count(), seeded.length);
    await button(page.locator('#catalog'), `Waveform and details of ${seeded[2].title}`).click();
    await page.getByRole('dialog').getByRole('slider').waitFor();
    assert.match(page.url(), new RegExp(`beat=${seeded[2].slug}`));
    await page.goto(`${BASE}/?beat=${seeded[3].slug}`, { waitUntil: 'networkidle' });
    assert.ok((await text(page, 'dialog')).toLowerCase().includes(seeded[3].title.toLowerCase()));
    await shot(page, '07-track-drawer');
    await page.keyboard.press('Escape');
    await button(page.getByRole('region', { name: /Featured/ }), /^License /).first().click();
    const panel = await page.getByRole('dialog').innerText();
    assert.ok(panel.includes('$49.99') && panel.includes('$299.99'));
    await page.context().close();
  });

  group = 'checkout';
  await journey('08 11 12 13 Checkout, verified payment, private downloads, license PDF', async () => {
    const page = await open(`/beat/${seeded[0].slug}`);
    await toPayment(page, 'Basic Lease', 'nova@example.com');
    await shot(page, '08-checkout');
    await button(page, 'PayPal pay').click();
    await page.waitForURL('**/orders/DIL0-**');
    await page.getByRole('heading', { name: 'Your files' }).waitFor();
    paidOrder.url = page.url();
    await shot(page, '11-order-paid', true);
    for (const name of ['MP3', 'WAV', 'ZIP', 'stems'].filter(Boolean)) {
      const link = page.getByRole('link', { name: new RegExp(`Download.*${name}`, 'i') });
      if (!(await link.count())) continue;
      const [dl] = await Promise.all([page.waitForEvent('download'), link.first().click()]);
      assert.ok(fs.statSync(await dl.path()).size > 1000, name);
    }
    assert.strictEqual(await page.getByRole('link', { name: /^Download / }).count(), 3);
    const number = /orders\/(DIL0-[^?]+)/.exec(page.url())![1];
    const token = new URL(page.url()).searchParams.get('token');
    const pdf = await fetch(`${BASE}/api/orders/${number}/license.pdf?token=${token}`);
    assert.strictEqual(Buffer.from(await pdf.arrayBuffer()).subarray(0, 4).toString(), '%PDF');
    assert.notStrictEqual((await fetch(`${BASE}/api/orders/${number}/license.pdf`)).status, 200, 'needs the token');
    await page.context().close();
  });

  await journey('Whole cart in one order: promo code, one payment, files and a license for every beat', async () => {
    const studio = await signIn('discounts');
    await studio.getByLabel('Code').fill('LATENIGHT');
    await studio.getByLabel('Amount').fill('10');
    await studio.getByLabel('Minimum subtotal, USD').fill('60');
    await button(studio, 'Create').click();
    await studio.getByText('Code created.').waitFor();
    const page = await open('/');
    for (const b of seeded.slice(2, 4)) await button(page.locator('#catalog'), new RegExp(`^Add to cart: ${b.title}`)).click();
    await button(page, /^Cart, 2 beats/).click();
    const d = page.getByRole('dialog');
    await button(d, 'I have a promo code').click();
    await d.getByLabel('Promo code').fill('latenight');
    await button(d, 'Apply').click();
    await d.getByText('$89.98').waitFor();
    await shot(page, '08-cart-promo');
    await button(d, 'Check out 2 beats').click();
    await d.getByText('$89.98').waitFor();
    await fillContact(page, 'cart@example.com');
    await button(page, 'PayPal pay').click();
    await page.getByRole('heading', { name: 'Your files' }).waitFor();
    assert.strictEqual(await page.getByRole('link', { name: /^Download / }).count(), 6, 'MP3, WAV and ZIP for both beats');
    for (const b of seeded.slice(2, 4)) {
      const pdf = await fetch(BASE + (await page.getByRole('link', { name: `License agreement for ${b.title}` }).getAttribute('href')));
      assert.strictEqual(Buffer.from(await pdf.arrayBuffer()).subarray(0, 4).toString(), '%PDF');
    }
    await shot(page, '11-order-cart', true);
    assert.ok(await button(page, /^Cart, 0/).isVisible(), 'bought beats leave the cart');
    await page.context().close();
    await studio.context().close();
  });

  await journey('09 Cancelled payment: nothing charged, order stays open, second try works', async () => {
    const page = await open(`/beat/${seeded[1].slug}`);
    await toPayment(page, 'Basic Lease', 'cancel@example.com');
    const calls = paypal.state.captureCalls;
    await button(page, 'PayPal cancel').click();
    await page.getByRole('alert').filter({ hasText: 'Nothing was charged' }).waitFor();
    assert.strictEqual(paypal.state.captureCalls, calls);
    await button(page, 'PayPal pay').click();
    await page.getByRole('heading', { name: 'Your files' }).waitFor();
    await page.context().close();
  });

  await journey('10 Declined card: PayPal asks again, no files are released', async () => {
    const page = await open(`/beat/${seeded[1].slug}`);
    await toPayment(page, 'Basic Lease', 'declined@example.com');
    paypal.state.decline = true;
    await button(page, 'PayPal pay').click();
    await page.getByText('PayPal asks for another card').waitFor();
    paypal.state.decline = false;
    assert.ok(!page.url().includes('/orders/'));
    await page.context().close();
  });

  await journey('14 15 16 Exclusive: second buyer is stopped, the sold beat leaves the store, earlier buyers keep their files', async () => {
    const beat = seeded[0]; // bought as Basic Lease in journey 08
    const a = await open(`/beat/${beat.slug}`);
    await toPayment(a, 'Exclusive Lease', 'exclusive@example.com');
    const b = await open(`/beat/${beat.slug}`);
    assert.ok(await button(b.locator('section[aria-labelledby="license-this"]'), 'Buy', true).first().isDisabled(), 'reserved');
    await shot(b, '15-reserved');
    await button(a, 'PayPal pay').click();
    await a.getByRole('heading', { name: 'Your files' }).waitFor();
    assert.ok(!(await publicBeats()).some((x) => x.id === beat.id));
    await b.reload({ waitUntil: 'networkidle' });
    assert.match(await text(b, 'main'), /sold/i);
    await b.goto(paidOrder.url, { waitUntil: 'networkidle' });
    await b.getByRole('heading', { name: 'Your files' }).waitFor();
    const [dl] = await Promise.all([b.waitForEvent('download'), b.getByRole('link', { name: /^Download / }).first().click()]);
    assert.ok(fs.statSync(await dl.path()).size > 1000);
    await a.context().close();
    await b.context().close();
  });

  await journey('Service order: brief and audio file reach the studio, finished work reaches the client', async () => {
    const page = await open('/services');
    const form = page.locator('#mix_master form');
    await form.getByLabel('Artist name').fill('Nova Vale');
    await form.getByLabel('Song title').fill('Glass Hour');
    await form.getByLabel('How should it sound?').fill('Dry vocal, loud master.');
    await form.locator('input[type=file]').setInputFiles(path.join(ROOT, 'storage/beats', seeded[2].slug, 'preview_tagged.mp3'));
    await button(form, /Continue to checkout/).click();
    await fillContact(page, 'nova@example.com');
    await button(page, 'PayPal pay').click();
    await page.getByText(/Project status/).waitFor();
    const orderUrl = page.url();
    const admin = await signIn('projects');
    await admin.getByText('Glass Hour').waitFor();
    await shot(admin, '20-admin-projects', true);
    await admin.locator('main input[type=file]').first().setInputFiles(path.join(ROOT, 'storage/beats', seeded[2].slug, 'preview_tagged.mp3'));
    await admin.getByText('Delivered. The customer has been told.').waitFor();
    await page.goto(orderUrl, { waitUntil: 'networkidle' });
    await page.getByRole('link', { name: 'Download finished work' }).waitFor();
    await shot(page, '20-service-order', true);
    await page.context().close();
    await admin.context().close();
  });

  group = 'studio';
  await journey('17 Upload, schedule, hide, remove and restore beats', async () => {
    const src = path.join(ROOT, 'storage/beats', seeded[2].slug);
    const files = path.join(ROOT, 'fixtures');
    fs.mkdirSync(files, { recursive: true });
    const names: Array<[string, string]> = [['preview_tagged.mp3', 'Cold Harbor 151bpm F#min tagged.mp3'], [`${seeded[2].slug}_untagged.wav`, 'Cold Harbor.wav'], [`${seeded[2].slug}_trackouts.zip`, 'Cold Harbor.zip']];
    for (const [from, to] of names) fs.copyFileSync(path.join(src, from), path.join(files, to));
    // From another beat: the store refuses a "preview" that is the untagged master itself.
    fs.copyFileSync(path.join(ROOT, 'storage/beats', seeded[3].slug, `${seeded[3].slug}_untagged.mp3`), path.join(files, 'Cold Harbor.mp3'));
    fs.copyFileSync('public/photos/drums-600.webp', path.join(files, 'Cold Harbor.webp'));
    const all = fs.readdirSync(files).map((f) => path.join(files, f));

    const page = await signIn('beats');
    await page.getByRole('row').nth(3).waitFor();
    await shot(page, '17-admin-beats');
    await button(page, 'Add a beat').click();
    const d = page.getByRole('dialog');
    await d.locator('input[type=file][multiple]').setInputFiles(all);
    assert.strictEqual(await d.getByLabel('Title').inputValue(), 'Cold Harbor');
    assert.strictEqual(await d.getByRole('spinbutton', { name: 'BPM' }).inputValue(), '151');
    assert.strictEqual(await d.getByLabel('Key', { exact: true }).inputValue(), 'F# Minor');
    await shot(page, '17-admin-editor');
    await button(d, 'Save and publish').click();
    await page.getByText('is saved and published').waitFor({ timeout: 20000 });
    assert.ok((await publicBeats()).some((b) => b.title === 'Cold Harbor' && b.purchasable));

    const row = page.getByRole('row', { name: /Cold Harbor/ });
    await button(row, 'Hide').click();
    await page.getByText('is hidden from the store').waitFor();
    assert.ok(!(await publicBeats()).some((b) => b.title === 'Cold Harbor'));
    await button(page, /^Drafts/).click();
    await button(row, 'Remove').click();
    await button(row.getByRole('alertdialog'), 'Remove').click();
    await page.getByText('Moved to Removed').waitFor();
    await button(page, /^Removed/).click();
    await button(row, 'Restore').click();
    await page.getByText('is back in the store').waitFor();
    assert.ok((await publicBeats()).some((b) => b.title === 'Cold Harbor'));

    // Several beats at once. A second name makes a second draft.
    fs.copyFileSync(path.join(files, 'Cold Harbor.wav'), path.join(files, 'Night Shift 90bpm Cmaj.wav'));
    await button(page, 'Upload several').click();
    await d.locator('input[type=file][multiple]').setInputFiles(fs.readdirSync(files).map((f) => path.join(files, f)));
    await button(d, 'Save 2 as drafts').waitFor();
    await shot(page, '17-admin-batch');
    await button(d, 'Save 2 as drafts').click();
    await page.getByText('2 drafts saved.').waitFor({ timeout: 30000 });
    await page.context().close();
  });

  await journey('18 Change the design: live preview, publish, and every visitor sees it', async () => {
    const page = await signIn('design');
    const preview = page.frameLocator('iframe[title="Store preview"]');
    await preview.locator('h1').waitFor();
    await shot(page, '18-admin-design');
    await button(page, /Obsidian & Emerald/).click();
    await page.locator('summary', { hasText: 'First screen' }).click();
    await page.getByLabel('Headline', { exact: true }).first().fill('Made after midnight.');
    await preview.getByRole('heading', { name: 'Made after midnight.' }).waitFor();
    assert.ok(!(await (await fetch(`${BASE}/api/config`)).text()).includes('Made after midnight'), 'not public before publishing');
    await button(page, 'Preview on phone').click();
    await shot(page, '18-admin-design-phone');
    await button(page, /^Publish/).click();
    await page.getByText('Visitors see the new design now').waitFor();
    const store = await open('/');
    assert.match((await text(store, 'h1')).replace(/\s+/g, ' '), /made after midnight/i);
    await shot(store, '18-store-obsidian');
    await button(page, /Forest Emerald/).click();
    await button(page, /^Publish/).click();
    await page.waitForTimeout(600);
    await store.context().close();
    await page.context().close();
  });

  await journey('19 Private vault: create, password, listen, revoke', async () => {
    const page = await signIn('vaults');
    await button(page, 'Create a vault').click();
    const d = page.getByRole('dialog');
    await d.getByLabel('Title').fill('For Atlas Records');
    await d.getByLabel('Recipient (optional)').fill('Atlas Records');
    await d.getByLabel('Add a track').selectOption({ label: seeded[1].title });
    await d.getByLabel('Add a track').selectOption({ label: seeded[2].title });
    await d.getByLabel('Password (optional)').fill('open-sesame');
    await shot(page, '19-admin-vault-form');
    await button(d, 'Create vault').click();
    await page.getByRole('heading', { name: /For Atlas Records/ }).waitFor();
    const token = await page.evaluate(async () => {
      const r = await fetch('/api/admin/vaults', { headers: { Authorization: `Bearer ${sessionStorage.getItem('dil0.admin')}` } });
      return (await r.json()).vaults[0].token as string;
    });
    const guest = await open(`/vault/${token}`, { width: 390, height: 844 });
    assert.ok(!(await text(guest)).includes('Atlas'), 'the title stays hidden behind the password');
    await guest.getByLabel('Password').fill('wrong');
    await button(guest, 'Open').click();
    await guest.getByText('That password is not correct.').waitFor();
    await guest.getByLabel('Password').fill('open-sesame');
    await button(guest, 'Open').click();
    await guest.getByRole('heading', { name: 'For Atlas Records' }).waitFor();
    await button(guest, /^Play /).first().click();
    await guest.waitForFunction(() => Number(document.querySelector('[role="slider"]')?.getAttribute('aria-valuenow')) > 0);
    await shot(guest, '19-vault');
    assert.strictEqual((await fetch(`${BASE}/vault/${token}`)).headers.get('x-robots-tag'), 'noindex, nofollow');
    await page.reload({ waitUntil: 'networkidle' });
    await shot(page, '19-admin-vaults');
    await button(page, 'Revoke').click();
    await button(page.getByRole('alertdialog'), 'Revoke').click();
    await page.getByText('The link is closed.').waitFor();
    await guest.reload({ waitUntil: 'networkidle' });
    await guest.getByRole('heading', { name: 'This link has closed' }).waitFor();
    await guest.context().close();
    await page.context().close();
  });

  group = 'checkout';
  await journey('20 Restart: orders, downloads, uploads, design and sign-in survive', async () => {
    const before = (await publicBeats()).map((b) => b.id).sort();
    await stopServer();
    await startServer();
    assert.deepStrictEqual((await publicBeats()).map((b) => b.id).sort(), before);
    const page = await open(new URL(paidOrder.url).pathname + new URL(paidOrder.url).search);
    await page.getByRole('heading', { name: 'Your files' }).waitFor();
    const admin = await signIn('orders');
    await admin.getByRole('row').nth(4).waitFor();
    await shot(admin, '20-admin-orders');
    await page.context().close();
    await admin.context().close();
  });

  group = 'studio';
  await journey('Visitors: a visit from another country appears on the globe, on the lists and in the totals', async () => {
    const visit = (id: string, headers: Record<string, string>, pagePath = '/licenses') => fetch(`${BASE}/api/analytics/visit`, { method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify({ sessionId: id, pagePath, deviceType: 'mobile' }) });
    const page = await signIn('visitors');
    await page.getByRole('heading', { name: 'Countries' }).waitFor();
    await visit('e2e_visitor_atlanta', { 'cf-ipcountry': 'US', 'cf-ipcity': 'Atlanta', 'cf-iplatitude': '33.749', 'cf-iplongitude': '-84.388' });
    await visit('e2e_visitor_brazil', { 'cf-ipcountry': 'BR' });
    await visit('e2e_visitor_long', { 'cf-ipcountry': 'GB', 'cf-ipcity': 'Llanfairpwllgwyngyllgogerychwyrndrobwllllantysiliogogogoch', 'cf-iplatitude': '53.22', 'cf-iplongitude': '-4.2' }, '/beat/a-very-long-beat-name-that-keeps-going-for-a-while');
    // No reload: the page has to notice by itself.
    await page.getByRole('row', { name: /Atlanta/ }).waitFor({ timeout: 14000 });
    const atlanta = button(page, /^Atlanta, United States, 1 visitor, 1 online now/);
    await page.locator('section', { hasText: 'Online now' }).getByRole('button', { name: /^Atlanta, United States/ }).first().click();
    await atlanta.waitFor({ state: 'visible' });
    await page.waitForTimeout(1000);
    const pin = await page.locator('.pin[data-open]').boundingBox();
    const map = await page.locator('canvas').boundingBox();
    assert.ok(Math.abs(pin.x + pin.width / 2 - (map.x + map.width / 2)) < 25, 'the globe turned to the visitor');
    await shot(page, 'visitors-globe');
    await page.locator('section', { hasText: 'Countries' }).getByRole('button', { name: /^Brazil/ }).first().click();
    await page.getByText('Only the country is known').first().waitFor();
    await button(page, 'Show a flat map').click();
    await page.waitForTimeout(300);
    assert.strictEqual(await page.locator('.pin:visible').count(), 3, 'every known place is on the flat map');
    await shot(page, 'visitors-map');
    for (const width of [1440, 390, 320]) {
      await page.setViewportSize({ width, height: 900 });
      const [list, stats] = await Promise.all([page.locator('section', { hasText: 'Online now' }).first().boundingBox(), page.locator('main h1').boundingBox()]);
      assert.ok(list!.x + list!.width <= width && list!.x >= stats!.x - 1, `long places and addresses stay inside the page at ${width}`);
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), `visitors overflow at ${width}`);
    }
    await page.context().close();
  });

  await journey('Every admin section loads, on a desktop and on a phone, without sideways scrolling', async () => {
    const page = await signIn('overview');
    const sections = ['overview', 'launch', 'beats', 'vaults', 'orders', 'projects', 'customers', 'discounts', 'payments', 'emails', 'design', 'prices', 'visitors', 'settings', 'backups'];
    for (const width of [1440, 390]) {
      await page.setViewportSize({ width, height: 900 });
      for (const tab of sections) {
        await page.goto(`${BASE}/studio-admin?tab=${tab}`, { waitUntil: 'networkidle' });
        await page.getByRole('button', { name: width > 1000 ? 'Sign out' : 'Open menu' }).waitFor();
        await page.locator('main h1').waitFor();
        assert.strictEqual(await page.getByText('Studio sign in').count(), 0);
        assert.strictEqual(await page.locator('main [role="alert"]').count(), 0, `${tab} shows an error`);
        assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), `${tab} overflows at ${width}`);
        await shot(page, `admin-${width}-${tab}`, true);
      }
    }
    await page.context().close();
  });

  group = 'sizes';
  await journey('Ten screen sizes: no sideways scrolling, no layout shift above 0.1, all main pages', async () => {
    const beat = (await publicBeats())[0];
    const jobs: Array<Promise<string[]>> = [320, 375, 390, 430, 768, 1024, 1280, 1440, 1920, 2560].map(async (width) => {
      const bad: string[] = [];
      const height = width < 700 ? 800 : width < 1100 ? 1024 : Math.round(width * 0.56);
      const page = await open('/', { width, height }, { reducedMotion: 'reduce' });
      for (const url of ['/', `/beat/${beat.slug}`, '/licenses', '/services', '/orders', '/favorites', '/cart']) {
        await page.goto(BASE + url, { waitUntil: 'networkidle' });
        const r = await page.evaluate(() => new Promise<{ over: number; cls: number }>((resolve) => {
          let cls = 0;
          new PerformanceObserver((l) => l.getEntries().forEach((e: any) => !e.hadRecentInput && (cls += e.value))).observe({ type: 'layout-shift', buffered: true });
          setTimeout(() => resolve({ over: document.documentElement.scrollWidth - window.innerWidth, cls }), 250);
        }));
        if (r.over > 0) bad.push(`${url} at ${width}: ${r.over}px too wide`);
        if (r.cls > 0.1) bad.push(`${url} at ${width}: layout shift ${r.cls.toFixed(3)}`);
        if (url === '/') await shot(page, `size-${width}`);
      }
      await page.context().close();
      return bad;
    });
    assert.deepStrictEqual((await Promise.all(jobs)).flat(), []);
  });

  group = 'store';
  await journey('Keyboard: skip link, visible focus, dialog keeps and returns focus', async () => {
    const page = await open('/');
    await page.keyboard.press('Tab');
    assert.match(await page.evaluate(() => document.activeElement?.textContent || ''), /skip/i);
    const license = page.locator('#catalog button[aria-label^="Waveform and details"]').first();
    await license.focus();
    await page.keyboard.press('Enter');
    await page.getByRole('dialog').waitFor();
    for (let i = 0; i < 14; i++) await page.keyboard.press('Tab');
    assert.ok(await page.evaluate(() => document.activeElement === document.body || Boolean(document.activeElement?.closest('dialog'))), 'focus stays inside');
    await page.keyboard.press('Escape');
    await page.getByRole('dialog').waitFor({ state: 'detached' });
    assert.match(await page.evaluate(() => document.activeElement?.getAttribute('aria-label') || ''), /^Waveform and details/);
    await page.context().close();
  });

  group = 'checkout';
  await journey('Hosted Buttons mode: the store never says "paid" on its own, the studio confirms', async () => {
    await stopServer();
    await startServer({ PAYPAL_CLIENT_SECRET: '' });
    const beat = (await publicBeats())[1];
    const page = await open(`/beat/${beat.slug}`);
    await button(page.locator('section[aria-labelledby="license-this"]'), 'Buy', true).first().click();
    const d = page.getByRole('dialog');
    await d.getByLabel('Name on the license').fill('Hosted Buyer');
    await d.getByLabel('Email').fill('hosted@example.com');
    await d.getByRole('checkbox').check();
    await button(d, 'Continue to payment').click();
    await button(d, /Hosted (PZJ83EHPPB5LN|QB2KMZ75PUNU6)/).waitFor();
    await d.getByLabel('PayPal transaction ID').fill('5TY05013RG002845M');
    await shot(page, '21-hosted');
    await button(d, 'Send transaction ID').click();
    await page.getByRole('heading', { name: 'Your payment is being checked' }).waitFor();
    assert.strictEqual(await page.getByRole('link', { name: /^Download / }).count(), 0);
    const admin = await signIn('payments');
    await shot(admin, '21-admin-confirm');
    const price = /\$(\d+\.\d\d)/.exec(await admin.locator('main li').first().innerText())![1];
    await admin.getByLabel('Amount received, USD').fill(price);
    await admin.getByRole('checkbox').check();
    await button(admin, 'Confirm payment').click();
    await admin.getByText('Saved. The customer has been told.').waitFor();
    await page.reload({ waitUntil: 'networkidle' });
    await page.getByRole('heading', { name: 'Your files' }).waitFor();
    await admin.goto(admin.url().replace('payments', 'orders'));
    await admin.locator('main').getByText('Hosted Buyer').first().waitFor();
    await admin.locator('main tr', { hasText: 'Hosted Buyer' }).getByRole('button').first().click();
    await admin.getByLabel('Total refunded so far, USD').fill(price);
    await button(admin, 'Record refund').click();
    await admin.getByText('Refund recorded. The customer has been told.').waitFor();
    await page.reload({ waitUntil: 'networkidle' });
    assert.strictEqual(await page.getByRole('link', { name: /^Download / }).count(), 0, 'files stay open after a full refund');
    await shot(page, '21-refunded');
    await page.context().close();
    await admin.context().close();
  });

  group = 'every';
  await journey('No console warnings, page errors or server errors in any journey', async () => assert.deepStrictEqual([...new Set(problems)], []));
  console.log(`\n${passed} passed, ${failed} failed.`);
} finally {
  await browser.close();
  await stopServer();
  paypal.close();
  fs.rmSync(ROOT, { recursive: true, force: true });
  if (failed && process.env.E2E_LOG) console.error(serverLog.slice(-3000));
  process.exit(failed ? 1 : 0);
}

async function signIn(tab: string) {
  const page = await open(`/studio-admin?tab=${tab}`);
  await page.getByLabel('Password').fill(PASSWORD);
  await button(page, 'Sign in').click();
  await page.getByRole('button', { name: 'Sign out' }).waitFor({ state: 'attached' });
  return page;
}
