# Changelog

## 3.0.0

### New
- The look of version 2 stays: Forest Emerald & Rose, the studio photo and FUTURISTIC UNDERGROUND. Around it: real waveforms, a featured rotation you can play from the first screen, five studio photos, larger type, calmer copy and animations made with CSS only. They stop for visitors who ask for less motion.
- Two more themes: Obsidian & Emerald and Obsidian & Electric Lime.
- A page and a shareable link for every beat, with artwork in link previews.
- Player with queue, shuffle, repeat, keyboard seeking, phone lock-screen controls. Keeps playing between pages.
- Search, filters and sorting that stay in the address. Favorites, grid or list, and a track drawer with its own address (`/?beat=name`).
- One order for a whole cart, with a license PDF for every beat and one receipt.
- Promo codes in the cart, with a minimum subtotal, end date, limited uses and pause.
- Service customers can add their audio before they pay.
- Launch check in the studio: what is set up and what is missing, without showing any key.
- Top beats by plays, with sales and revenue.
- PayPal Orders API with signed webhooks, refunds, partial refunds, declined cards and recovery of lost answers.
- Clear flow for Hosted Buttons: the customer sends the transaction ID, the owner confirms, and refunds can be recorded by hand.
- Private vaults with password, end date, downloads on or off, statistics and revoke.
- Studio admin rewritten: attention list, revenue chart, best sellers, plays, visitors, batch upload by drag and drop, drafts, scheduled releases, featured beat, discount codes, payment log, email log, CSV export, backup and restore, live design preview for phone, tablet and desktop.
- Service orders with file upload, project status and delivery of finished work.
- Sitemap, robots.txt, structured data, link previews.
- Complete backup command, `BACKUP.bat` and `UPDATE.bat`.

### Fixed
- `npm install` stopped with a package conflict.
- PayPal charged the customer before the store checked whether the exclusive beat was still free. The check now comes first.
- If handling a PayPal message failed once, PayPal's repeat was ignored as a duplicate and the payment was lost.
- A small partial refund cancelled the whole order and its downloads.
- Without `SESSION_SECRET`, admin sessions and order PDFs signed before a restart stopped working.
- Database backups copied only the main file and could miss the latest orders.
- Whoever opened the admin first on a new public server could set its password.
- Waveforms came from the beat's name, not its audio.
- Visitors in the studio: the counters stopped at 500 visits, visitors with a known country but no city were missing from the map, visits with a long referrer were not counted, people who stayed on one page for five minutes dropped out of Online now, and visitors without a location sat on the map at 0°, 0°. The globe and the flat map were rebuilt, refresh every 10 seconds, and each country and visitor can be clicked.

### Changed
- Node.js 22.12 or newer.
- Demo beats cannot be bought in production.
- The first admin password can be set on the computer that runs the store. From anywhere else it needs the setup code from the server log.
- Price changes block an item in Hosted Button mode, because the button would charge the old price.

### No longer shown
The small lines above some headlines and the header button label. The saved values stay in the database.

### Removed
- Packages that were not used, and the simulated payment outside of tests.
