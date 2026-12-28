# Test and security report

Version 3.0.0, 28 December 2026. Linux, Node.js 22.24, Chromium. Every number here was measured on this version.

## Results

| Check | Result |
| --- | --- |
| Type check (`npm run lint`) | No errors |
| Server tests (`npm test`) | 36 passed, 0 failed |
| Browser tests (`npm run test:e2e`) | 24 passed, 0 failed |
| Production build | Works |
| Accessibility, axe with WCAG 2.0 to 2.2 A and AA | 0 violations in 24 page states |
| Known vulnerabilities (`npm audit`) | 0 |
| Upgrade from version 2, and back | Works with a copy of a version 2 database |
| Complete backup restored into an empty folder | Store starts with all beats |

PayPal is a local stand-in in these tests. No real payment was made and PayPal's own servers were never contacted.

## What the browser tests do

1. Find, play and buy: catalog, search, filters, shared link, favorites, cart, keyboard use.
2. Pay: verified payment, cancelled payment, declined card, exclusive sale with two buyers, Hosted Buttons with confirmation and refund by the owner.
3. Receive: three files, license PDF, receipt, service order with files in both directions.
4. Run the studio: upload one and several beats, schedule, hide, remove, restore, change the design, private vault with password and revoke, all 14 sections on desktop and phone.
5. Restart the server: orders, files, design and sign-in are still there.
6. Ten screen sizes from 320 to 2560 pixels: no sideways scrolling, layout shift below 0.1.
7. No console warnings, page errors or server errors anywhere.

## Speed

Local production server, Chromium, first visit. Real visitors also have network delay.

| | Version 2 | Version 3 |
| --- | --- | --- |
| Desktop, largest element visible | 436 ms | 208 ms |
| Desktop, downloaded | 1,618 kB | 366 kB, plus 141 kB for the 3D emblem on computers with a graphics chip |
| Phone, largest element visible | 316 ms | 120 ms |
| Phone, downloaded | 693 kB | 328 kB |
| Layout shift, desktop | 0.052 | 0 |
| JavaScript on first load, compressed | 163 kB | 90 kB |

Slow phone (1.6 Mbit/s, 150 ms delay, processor 4 times slower): home 1.7 s, beat page 2.3 s, slowest reaction to a tap 80 ms.

These are lab values. The 3D emblem was checked with software graphics only, so its frame rate on real graphics chips was not measured. If frames take too long, the page returns to the still image by itself.

## Security

- Prices, discounts, availability and payment status are decided on the server.
- An order needs a capture confirmed by PayPal, a signed webhook, or a check by the owner. Amount, currency and account must match, otherwise the order waits for a person.
- Masters and customer files are outside the web folder. Links are signed, expire and count downloads.
- Uploads are checked by content, not by name. A master cannot be published as a preview.
- Admin sign-in uses scrypt and slows down after wrong passwords. Every admin route needs a session.
- Private beats, drafts and vaults are absent from the public API, the sitemap and search engines.
- Content Security Policy, HTTPS enforcement, no secrets in the public configuration (tested).
- CSV exports cannot run spreadsheet formulas.

## Not tested, needs your accounts

- PayPal with real sandbox or live keys, and PayPal's real script under the security policy
- Email delivery through Resend or Brevo
- A public server with a domain and HTTPS
- The Windows `.bat` files. They were written on Linux and not run on Windows
- Safari and Firefox. Only Chromium was available

## Screenshots

In [`screenshots/`](screenshots). The buttons in `checkout.png` are the PayPal stand-in.
