# Changelog

## 3.0.0

### New
- Store redesigned around the music: first beat playable on the first screen, real waveforms, 3D emblem that reacts to the playing beat, new theme Obsidian & Electric Lime. The four themes from version 2 are still there.
- A page and a shareable link for every beat, with artwork in link previews.
- Player with queue, shuffle, repeat, keyboard seeking, phone lock-screen controls. Keeps playing between pages.
- Search, filters and sorting that stay in the address. Favorites and a cart.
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
- Visitors without a known location appeared on the map at 0°, 0°.

### Changed
- Node.js 22.12 or newer.
- Demo beats cannot be bought in production.
- The first admin password can be set on the computer that runs the store. From anywhere else it needs the setup code from the server log.
- Price changes block an item in Hosted Button mode, because the button would charge the old price.

### No longer shown
The small lines above headlines, the three hero numbers, the header button label and the button prefixes. The saved values stay in the database.

### Removed
- Packages that were not used, and the simulated payment outside of tests.
