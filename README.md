# DistERP Pharma

Offline-first, mobile-first software for **pharmaceutical distributors**, as a static PWA (no build step).
HTML5 · ES modules · jQuery · Bootstrap 5 · Bootstrap Icons · IndexedDB · Service Worker · eposwala login API.

Built for the way distribution works in Pakistan: order bookers on weekly routes, trade price and bonus schemes, credit to pharmacies, recovery and post-dated cheques, load sheets, and claims on companies.

## What it does

### Field sales
- **Today's route** — each salesman's pharmacies for the weekday, with balance and overdue, one-tap *Order*, *Collect*, *No order* (with reason, optional GPS), call, WhatsApp and map. Progress and monthly targets on top.
- **Order booking** — schemes apply automatically; the pharmacy's credit position is shown while booking; stock already promised to other open orders is reserved.
- **Orders** — approve, print a warehouse pick list, invoice one or many at once. Short stock is supplied partially and recorded (fill rate).
- **Order sharing between phones** — a salesman can send an order to the office as a WhatsApp code; the office imports it (no server needed; both devices need the same products and pharmacies, e.g. from a backup).
- **Invoices** — batch and expiry (FEFO), bonus quantity, discount % or amount, bill discount, sales tax, advance tax (236H), cash/credit, previous balance, drug warranty text. A4, A5 or thermal. *Repeat last purchase* and held drafts.
- **Delivery** — load sheets per delivery man, printed loading sheet (product × batch, cold-chain flag) and delivery/recovery sheet, settlement with cash collected per invoice, undelivered invoices back to the queue.

### Money
- **Credit control** — limit and credit days per pharmacy, overdue block, credit hold, expired drug licence block, maximum manual discount, salesman market-credit ceiling, and **linked branches** sharing a group limit. *Block* (manager override with reason, logged) or *warn only*.
- **Recovery** — bill-wise collection, recovery sheets, collections by salesman.
- **Cheques (PDC)** — received → deposited → cleared / bounced (with charges) / returned.
- **Salesman cash** — every salesman has a cash account; money collected stays there until handed over.
- Cash book, accounts, double-entry ledgers.

### Schemes, stock and companies
- **Schemes** — bonus (10+1, slabs) and quantity discounts, per product or company, dated, optionally by pharmacy class, marked claimable.
- **Stock statement** between any two dates, company-wise: opening, purchased, bonus in, sale return, sold, bonus out, purchase return, claims, adjustments, closing, with values at cost and TP. Packs or units, print and CSV.
- Batches and expiry, expiry write-off, reorder list, **purchase planner** (sales speed and days of cover), non-moving stock.
- **Company claims** — expiry and breakage (goods leave stock), bonus scheme claims calculated from invoices, discount / price difference; submitted → approved → settled by credit note or payment, or rejected.

### Management
- Dashboard: today, month vs target, sales and recovery trend, ageing, salesman scorecard, top products / pharmacies / companies, and a *needs attention* list.
- **Salesmen** — monthly sales and recovery targets, achievement, strike rate, commission, outstanding and cash in hand.
- **Areas & routes** — weekly beat plan.
- 40 reports, including a printable **customer price list** (pamphlet of available products with trade price, MRP and running offers — never cost) for showing pharmacies (DSR, salesman performance, area / company / pharmacy sales, bonus & discount given, bill-wise outstanding, cheque register, credit overrides, tax, drug licences, controlled drugs register, batch traceability, profit…).
- Search everything with **Ctrl+K**. Light and dark theme. WhatsApp invoices, order confirmations, reminders, statements and owner alerts.

## First run

On an empty database, *Settings* offers **Load sample data** (fictitious companies, products, salesmen, pharmacies and six weeks of activity) so every screen can be tried.

To set up for real: Settings (business, licence, NTN, credit rules, tax, invoice warranty) → Companies → Products → Salesmen → Areas → Pharmacies → first purchase.

## Check before using for real

- **Tax rates** (sales tax, advance tax u/s 236H) are settings and are **off by default**. Confirm current FBR rates with your tax adviser.
- **Invoice warranty wording** is a starting draft. Confirm it against your drug licence and legal adviser (*Settings → Invoice*).
- **Trade price** defaults to 85 % of MRP only when a product has none; change the percentage or enter each product's TP.

## Limitations

- **Data lives on one device.** There is no live multi-device sync. Salesmen on their own phones can send orders as codes; full real-time field automation needs a server.
- GPS is captured only when a salesman ticks it on a visit; there is no live tracking.
- Login needs the eposwala API (see below). The offline session gate is client-side, so protect the device itself. The server decides roles (`admin`, `manager`, `cashier`, `salesman`); without a role the account is the owner.
- WhatsApp messages are click-to-chat: you press *Send* in WhatsApp.
- Web Bluetooth printing is unavailable on iOS; use the browser print dialog.

## Architecture

```
index.html              App shell (splash, login, layout)
css/app.css             Design system, light and dark
js/app.js               Boot, auth gate, router, search, SW updates
js/core/                utils, settings, UI helpers, shared views, charts, command palette
js/db/                  IndexedDB wrapper (atomic multi-store transactions) + schema
js/services/posting.js       Posting engine: invoices, purchases, returns, vouchers, stock, ledgers
js/services/credit.js        Bill-wise ageing and credit rules
js/services/pricing.js       Trade price, schemes, advance tax
js/services/distribution.js  Salesmen, areas, schemes, orders, load sheets, cheques, claims
js/services/analytics.js     Performance, stock statement, trends, velocity
js/services/…                auth, catalog cache, backup, WhatsApp, sample data
js/modules/             Screens
js/reports/             Reports
js/printer/             A4 invoice, receipts, ESC/POS, Bluetooth / RawBT / browser printing
js/scanner/             Camera and keyboard-wedge barcode scanning
```

**Data integrity.** Each operation runs in one IndexedDB transaction that writes the document, its lines, stock moves, balanced double-entry ledger entries, the document number and an audit record; any failure aborts everything. Balances, ageing, stock statements and reports are derived from those records. *Settings → App & data* can check and rebuild stock caches.

**Bonus goods** leave and arrive as real stock (`free` on the stock move). Sale lines store `costTotal` including bonus, so profit includes the cost of goods given away.

**Storage.** IndexedDB database `disterp_pharma`; LocalStorage keeps settings, preferences and drafts.

### Authentication

```
POST {AUTH_API_BASE}/login   { "username", "password", "deviceId" }
2xx  → { "token", "expiresAt": <unix ms>, "username", "role"? }
!2xx → { "error": "missing_fields" | "invalid_credentials" | "device_mismatch" | "account_disabled" }
```

Set `AUTH_API_BASE` and `SUPPORT_PHONE` in `js/config.js`. Login needs internet; after that the app works offline until the session expires. `https://eposwala.com/api/login` sends no CORS headers, so serve the app from `https://eposwala.com` or have the API allow your origin.

## Run and deploy

```bash
python -m http.server 8766
```

Open http://localhost:8766. Deploy the folder to any HTTPS static host (HTTPS is required for the service worker, camera and Bluetooth).

When you change any file, bump `VERSION` in `service-worker.js`; add new files to its `SHELL` list.

## Backup & restore

*Backup & restore* exports one JSON file with a checksum and validates it before restoring (**replace** or **merge**). Backups from the retail **PharmaSale POS** app can also be restored, which carries products, parties, stock and ledgers across.
