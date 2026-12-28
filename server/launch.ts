import fs from 'fs';
import { getDb, listDatabaseBackups } from './db';
import { getAdminAuthStatus } from './auth';
import { getEmailConfig } from './email';
import { isDemoModeAllowed, isOrdersApiEnabled } from './paypal';
import { PUBLIC_BEAT_SQL } from './beats';
import { isGeneratedAssetPath, PRIVATE_BEATS_DIR, resolveConfinedPath } from './storage';

export type LaunchState = 'ready' | 'warning' | 'missing';
export interface LaunchItem {
  id: string;
  group: 'Payments' | 'Email' | 'Website' | 'Catalog' | 'Safety';
  label: string;
  state: LaunchState;
  detail: string;
  /** The .env line to fill in, when there is one. Names only. */
  setting?: string;
  tab?: string;
}

const has = (name: string) => Boolean(process.env[name]?.trim());

function fileExists(relative: string): boolean {
  if (!relative) return false;
  try {
    return fs.existsSync(resolveConfinedPath(PRIVATE_BEATS_DIR, relative));
  } catch {
    return false;
  }
}

/** Answers "can I open the store today?". A secret is only ever reported as present or absent. */
export function buildLaunchCheck() {
  const db = getDb();
  const count = (sql: string) => (db.prepare(sql).get() as { n: number }).n;
  const email = getEmailConfig();
  const appUrl = process.env.APP_URL?.trim() || '';
  const appHost = (() => {
    try {
      return new URL(appUrl);
    } catch {
      return null;
    }
  })();
  const localUrl = !appHost || /^(localhost|127\.|0\.0\.0\.0|\[::1\])/.test(appHost.hostname);
  const items: LaunchItem[] = [];
  const add = (item: LaunchItem) => items.push(item);

  // Payments
  const ordersApi = isOrdersApiEnabled();
  add({
    id: 'paypal_client_id',
    group: 'Payments',
    label: 'PayPal Client ID',
    state: 'ready',
    detail: has('PAYPAL_CLIENT_ID') ? 'Set in your environment.' : 'Using the Client ID that came with your store.',
    setting: 'PAYPAL_CLIENT_ID',
  });
  add({
    id: 'paypal_secret',
    group: 'Payments',
    label: 'PayPal secret',
    state: ordersApi ? 'ready' : 'missing',
    detail: ordersApi
      ? 'Set. Carts, promo codes and automatic delivery work.'
      : 'Without it customers pay through your Hosted Buttons one beat at a time, promo codes are off, and you confirm each payment by hand.',
    setting: 'PAYPAL_CLIENT_SECRET',
  });
  add({
    id: 'paypal_webhook',
    group: 'Payments',
    label: 'PayPal webhook ID',
    state: has('PAYPAL_WEBHOOK_ID') ? 'ready' : 'missing',
    detail: has('PAYPAL_WEBHOOK_ID') ? 'Set. PayPal can report payments and refunds on its own.' : 'Add the webhook address on this page in the PayPal developer dashboard, then paste the ID PayPal gives you.',
    setting: 'PAYPAL_WEBHOOK_ID',
  });
  const mode = (process.env.PAYPAL_MODE || 'live').toLowerCase();
  add({
    id: 'paypal_mode',
    group: 'Payments',
    label: 'PayPal mode',
    state: mode === 'live' ? 'ready' : 'warning',
    detail: mode === 'live' ? 'Live. Real payments.' : 'Sandbox. Payments are pretend until you switch to live.',
    setting: 'PAYPAL_MODE',
  });

  // Email
  add({
    id: 'email_key',
    group: 'Email',
    label: 'Email service key',
    state: email.hasLiveCredentials ? 'ready' : 'missing',
    detail: email.hasLiveCredentials ? `Set for ${email.provider}. Receipts are sent.` : 'Receipts are written to the email log but not sent. Buyers can still download from their order page.',
    setting: email.provider === 'brevo' ? 'BREVO_API_KEY' : 'RESEND_API_KEY',
  });
  add({
    id: 'admin_email',
    group: 'Email',
    label: 'Your notification address',
    state: email.adminEmail ? 'ready' : 'warning',
    detail: email.adminEmail ? 'Set. You get an email for every sale.' : 'You are not told about new sales by email.',
    setting: 'ADMIN_NOTIFICATION_EMAIL',
  });
  const failed = count(`SELECT COUNT(*) AS n FROM email_delivery_logs WHERE status = 'failed'`);
  add({
    id: 'failed_emails',
    group: 'Email',
    label: 'Failed emails',
    state: failed ? 'warning' : 'ready',
    detail: failed ? `${failed} waiting to be sent again.` : 'None.',
    tab: 'emails',
  });

  // Website
  add({
    id: 'app_url',
    group: 'Website',
    label: 'Website address',
    state: localUrl ? 'missing' : appHost!.protocol === 'https:' ? 'ready' : 'warning',
    detail: localUrl ? 'Set this to your domain. Links in emails and search results are built from it.' : appHost!.protocol === 'https:' ? appHost!.origin : `${appHost!.origin} is not https. PayPal webhooks need https.`,
    setting: 'APP_URL',
  });
  add({
    id: 'production',
    group: 'Website',
    label: 'Production mode',
    state: process.env.NODE_ENV === 'production' && !isDemoModeAllowed() ? 'ready' : 'warning',
    detail: process.env.NODE_ENV === 'production' ? 'On. Demo tracks cannot be sold and the test tools are off.' : 'Off. Start the live site with npm start.',
    setting: 'NODE_ENV',
  });

  // Catalog
  const beats = db.prepare(`SELECT title, preview_audio_path, private_mp3_path, private_wav_path, private_zip_path FROM beats WHERE ${PUBLIC_BEAT_SQL}`).all() as Array<Record<string, string>>;
  const demo = beats.filter((b) => isGeneratedAssetPath(b.private_wav_path));
  const own = beats.filter((b) => !isGeneratedAssetPath(b.private_wav_path));
  const broken = own.filter((b) => ![b.preview_audio_path, b.private_mp3_path, b.private_wav_path, b.private_zip_path].every(fileExists));
  const list = (rows: Array<Record<string, string>>) => rows.slice(0, 4).map((b) => b.title).join(', ') + (rows.length > 4 ? ` and ${rows.length - 4} more` : '');
  add({
    id: 'own_beats',
    group: 'Catalog',
    label: 'Your own beats',
    state: own.length ? 'ready' : 'missing',
    detail: own.length ? `${own.length} published.` : 'Only demo tracks are published. Upload a beat with its preview, WAV and stems.',
    tab: 'beats',
  });
  add({
    id: 'beat_files',
    group: 'Catalog',
    label: 'Files for published beats',
    state: broken.length ? 'missing' : 'ready',
    detail: broken.length ? `Files are missing on disk for ${list(broken)}.` : own.length ? 'Every published beat has its preview, MP3, WAV and stems.' : 'Nothing to check yet.',
    tab: 'beats',
  });
  add({
    id: 'demo_beats',
    group: 'Catalog',
    label: 'Demo tracks',
    state: demo.length ? 'warning' : 'ready',
    detail: demo.length ? `Still visible: ${list(demo)}. They cannot be bought. Move them to the trash when your own beats are up.` : 'None are visible.',
    tab: 'beats',
  });

  // Safety
  const auth = getAdminAuthStatus();
  add({
    id: 'admin_password',
    group: 'Safety',
    label: 'Admin password',
    state: auth.needsInitialSetup ? 'missing' : 'ready',
    detail: auth.needsInitialSetup ? 'Not set.' : has('ADMIN_PASSWORD') ? 'Set in your environment.' : 'Set. Only a hash of it is stored.',
  });
  add({
    id: 'session_secret',
    group: 'Safety',
    label: 'Signing key',
    state: has('SESSION_SECRET') ? 'ready' : 'warning',
    detail: has('SESSION_SECRET') ? 'Set.' : 'A key was created for you in the data folder. Setting your own keeps order links working if that folder is ever replaced.',
    setting: 'SESSION_SECRET',
  });
  const newest = listDatabaseBackups()[0] as { created_at?: string; name?: string } | undefined;
  add({
    id: 'backups',
    group: 'Safety',
    label: 'Backups',
    state: newest ? 'ready' : 'warning',
    detail: newest ? 'At least one backup exists. Download one now and then and keep it off the server.' : 'No backup yet.',
    tab: 'backups',
  });

  const points = items.reduce((sum, i) => sum + (i.state === 'ready' ? 1 : i.state === 'warning' ? 0.5 : 0), 0);
  return {
    score: Math.round((points / items.length) * 100),
    counts: { ready: items.filter((i) => i.state === 'ready').length, warning: items.filter((i) => i.state === 'warning').length, missing: items.filter((i) => i.state === 'missing').length },
    webhookUrl: `${localUrl ? 'https://your-domain.com' : appHost!.origin}/api/webhooks/paypal`,
    webhookEvents: ['PAYMENT.CAPTURE.COMPLETED', 'PAYMENT.CAPTURE.DENIED', 'PAYMENT.CAPTURE.REFUNDED', 'PAYMENT.CAPTURE.REVERSED'],
    items,
  };
}
