# Deployment, upgrade, backup and rollback

## What the server needs

- Node.js 22.12 or newer, one process. SQLite allows one writer, so do not run several instances.
- A **persistent disk**. Beats, orders and customer files live in `data/`, `storage/` and `public/uploads/`. Free plans without a disk erase them at every restart.
- HTTPS. PayPal webhooks and the security headers need it.
- 1 GB of memory is comfortable. Uploads go straight to disk.

## Option A: Render, with the recipe in this repository

1. Sign in at [render.com](https://render.com), then New, Blueprint, and pick this repository.
2. Render reads `render.yaml`: a paid plan with a 10 GB disk, the build, the start command and all fixed settings. It asks you for the rest. Leave empty what you do not have yet, except `APP_URL` and `ADMIN_PASSWORD`.
3. Open the service, Settings, Custom Domains, and add your domain. Render shows the DNS records to enter where you bought it, and fetches the HTTPS certificate.
4. Open `https://your-domain.com/studio-admin` and go through **Launch check**.

The settings in the recipe were run in production mode on a local machine, not on Render.

## Option B: another platform with disks (Railway, Fly.io)

1. Create a web service from this repository.
2. Build command: `npm ci --include=dev && npm run build`. Start command: `npm start`.
3. Add a persistent disk, for example at `/var/data`.
4. Set the environment variables:

```bash
NODE_ENV=production
APP_URL=https://your-domain.com
DATABASE_PATH=/var/data/proddil0.db
STORAGE_DIR=/var/data/private
PUBLIC_UPLOADS_DIR=/var/data/uploads
ADMIN_PASSWORD=a long password
SESSION_SECRET=64 random characters
PAYPAL_MODE=live
PAYPAL_CLIENT_ID=...
PAYPAL_CLIENT_SECRET=...
PAYPAL_WEBHOOK_ID=...
RESEND_API_KEY=...
EMAIL_FROM=prod.dil0 <orders@your-domain.com>
ADMIN_NOTIFICATION_EMAIL=...
```

A random secret: `node -e "console.log(require('crypto').randomBytes(48).toString('hex'))"`

5. Health check path: `/api/health`.

## Option C: your own Linux server

```bash
git clone <your repository> /opt/proddil0 && cd /opt/proddil0
npm ci && npm run build
cp .env.example .env    # NODE_ENV=production, APP_URL, keys
```

`/etc/systemd/system/proddil0.service`:

```ini
[Unit]
After=network.target
[Service]
User=proddil0
WorkingDirectory=/opt/proddil0
ExecStart=/usr/bin/npm start
Restart=always
[Install]
WantedBy=multi-user.target
```

Caddy fetches the HTTPS certificate by itself. `/etc/caddy/Caddyfile`:

```
your-domain.com {
  request_body { max_size 1GB }
  reverse_proxy 127.0.0.1:3000
}
```

Close port 3000 in the firewall so visitors can only come through Caddy. Logs: `journalctl -u proddil0`.

The options are instructions. They were not run on a real host as part of this work.

## PayPal

1. Open [developer.paypal.com](https://developer.paypal.com/dashboard/), Apps & Credentials. Use the app that owns your client ID.
2. Copy the secret into `PAYPAL_CLIENT_SECRET`.
3. Add the webhook `https://your-domain.com/api/webhooks/paypal` with these events: `PAYMENT.CAPTURE.COMPLETED`, `PAYMENT.CAPTURE.DENIED`, `PAYMENT.CAPTURE.REFUNDED`, `PAYMENT.CAPTURE.REVERSED`.
4. Copy the webhook ID into `PAYPAL_WEBHOOK_ID`.

Try it first with `PAYPAL_MODE=sandbox` and a sandbox client ID and secret on a separate copy of the store.

| | Hosted Buttons (now) | Orders API (with the secret) |
| --- | --- | --- |
| Who confirms the payment | You, in the admin | The server, with PayPal |
| Files unlock | After your confirmation | Within seconds |
| Several beats in one payment | One at a time | Work |
| Promo codes, changed prices | Not possible | Work |

**Moldova.** PayPal accounts in Moldova appear to be able to receive payments, but this comes from unofficial sources. Moldova was not found among the countries for card fields on your own page. The full official list could not be opened from the development environment. Check both in your PayPal account before launch. The store offers PayPal only and shows no other method.

## Upgrade from version 2

The database updates itself on the first start. Before it changes anything it saves a copy in `data/backups/`.

1. Stop the store.
2. Copy `data/`, `storage/`, `public/uploads/` and `.env` to a safe place.
3. Get the new code, then `npm ci && npm run build`.
4. Compare your `.env` with `.env.example`. Old values keep working.
5. Start, open the admin and check beats, orders and prices.

What happens to your content:

- Beats, files, orders, customers, licenses, receipts, PayPal IDs, prices and customer links stay.
- Licenses that were already sold keep their exact terms.
- Texts, colors and images you changed stay. Only texts that still equal the old defaults are replaced. The theme stays Forest Emerald & Rose, and the others are one click away in Design and text.

## Backup

- **Automatic:** a database copy every day in `data/backups/`, 14 days kept.
- **Admin:** Backup and export. Database only.
- **Complete:** `npm run backup -- /path/to/folder` or `BACKUP.bat`. Works while the store is running. Keep a copy on another machine.

A nightly complete backup on Linux: `0 4 * * * cd /opt/proddil0 && npm run -s backup -- /mnt/backup`

## Restore

- **Database only:** admin, Backup and export, Restore. The current state is saved first.
- **Everything:** stop the store, unpack the ZIP and put `data/proddil0.db`, `data/.session-secret`, `storage/private` and `public/uploads` where your `.env` points. Delete leftover `proddil0.db-wal` and `proddil0.db-shm` files, then start.

## Go back to version 2

1. Stop the store.
2. `git checkout 394f830`
3. Put the copy from `data/backups/` that was made before the update back as `data/proddil0.db`. Delete `proddil0.db-wal` and `proddil0.db-shm`.
4. `npm install --legacy-peer-deps`, then `npm run build && npm start`.

This path was tested with a version 2 database: upgrade, then back, with beats, orders and custom texts intact.

Orders made after the upgrade are not in that copy. Export them first: Backup and export, Orders.

## If something is wrong

| Problem | Look here |
| --- | --- |
| "Your payment is being checked" | Admin, Payments. Hosted Buttons need your confirmation |
| Payments do not confirm by themselves | Admin, Payments, Connection. Then the webhook list at PayPal |
| Emails do not arrive | Admin, Emails shows the reason. Usually the domain is not verified |
| PayPal buttons are missing | The browser console. If it names Content-Security-Policy, set `CSP_MODE=report-only` and report it |
| Everybody hits the request limit | `TRUST_PROXY` must equal the number of proxies |
| Forgot the admin password | Set `ADMIN_PASSWORD` and restart |
