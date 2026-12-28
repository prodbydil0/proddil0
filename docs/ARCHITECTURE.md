# Architecture decisions

**One process, SQLite, files on disk.** Kept from version 2. The store has one seller and few writes, so a database server or cloud storage would add cost and failure points without a benefit. The price is one instance and a persistent disk.

**The server decides about money.** Prices, discounts and availability are read from the database, never from the browser. An order becomes paid in one function, in one transaction, and only from three sources: a capture confirmed by PayPal's API, a signed webhook, or an administrator who looked the payment up. All three can arrive at once and still create one transaction, one receipt and one email.

**Two payment modes.** PayPal Hosted Buttons cannot tell the store which order was paid. So in that mode the customer sends the transaction ID and the order stays pending until the owner confirms it. With the API secret set, the store switches to the Orders API and confirms by itself.

**Exclusive sales.** Starting an exclusive checkout holds the beat for 15 minutes. The hold is checked again before the charge. If money still arrives for a beat that is already sold, the order goes to manual review with a note to refund, and no files are released.

**License terms are frozen.** Every change creates a new version. An order stores the version it was sold with, and its PDF is always made from that.

**Private means outside the web root.** Masters and customer files are served only through signed links that expire and count downloads. Vault links are random, never indexed, and can have a password, an end date and a revoke button. The vault page does not reveal its title before the password is right.

**The browser is told as little as needed.** Public beat data lists what a license contains, never file paths. The admin is a separate bundle.

**Audio is analysed on the server.** Waveforms are computed from the real preview at upload, so the catalog draws them without downloading audio.

**The 3D emblem is optional.** The page loads a rendered still image. Desktop computers with a graphics chip then load Three.js when the browser is idle. Phones, data saver, reduced motion and slow machines keep the image. While a beat plays, the plates move with the bass and mids of what is really playing.

**No router, state or UI library.** Nine routes, a small player store and native `<dialog>`, `<details>` and form controls cover the needs.

**Existing settings win.** The database upgrade changes a design value only if it still equals the old default.

**Strict Content Security Policy.** Scripts from other sites are blocked except PayPal, and inline scripts need a one-time code. It was written from PayPal's documentation and tested with a stand-in, not with PayPal's live script. `CSP_MODE=report-only` is the way out if something is missing.

## Limits to know

- One order per license. The cart is a list of licenses to check out one after the other, because each license is its own contract.
- Rate limits are kept in memory and start again with the server.
- A full database restore replaces everything, including orders made since. That is why it asks for a typed confirmation and saves the current state first.
