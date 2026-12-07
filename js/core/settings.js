// Lightweight settings/preferences stored in LocalStorage (never operational data or secrets).

const KEY = 'disterp.settings';

// Warranty printed on sale invoices. Distributors must confirm the exact wording against their own
// drug licence and legal advice; it is editable under Settings → Invoice.
export const DEFAULT_WARRANTY = 'Warranty under Section 23(1)(i) of the Drugs Act, 1976: We, being a person resident in Pakistan and carrying on business at the address given above, hereby give this warranty that the drugs described in this invoice do not contravene in any way the provisions of Section 23 of the Drugs Act, 1976.';

export const DEFAULT_SETTINGS = {
  business: { name: 'My Pharma Distribution', address: '', city: '', phone: '', taxNo: '', strn: '', licenseNo: '', licenseExpiry: '', footer: 'Goods once sold are returnable only as per company expiry & breakage policy.' },
  currency: 'Rs',
  taxEnabled: false,
  taxRate: 1,
  // Advance income tax collected from retailers (u/s 236H). Confirm current rates with your tax adviser.
  advanceTax: { enabled: false, filer: 0.5, nonFiler: 2.5 },
  allowNegativeStock: false,
  updatePurchasePrice: true,
  // Trade price used when a product has none: this percentage of the retail price (MRP).
  tpPercent: 85,
  // Batches & expiry
  nearExpiryDays: 180,
  allowExpiredSale: false,
  // Minimum shelf life (days) for goods supplied to pharmacies. 0 = any unexpired batch.
  minShelfDays: 0,
  // Credit control: 'warn' shows breaches, 'block' needs a manager override with a reason.
  credit: { mode: 'block', overdueDays: 15, includeCheques: true, licenseCheck: true, maxDiscPct: 0 },
  creditDays: 15,
  rx: { requireForControlled: false, askForRx: false },
  invoice: { format: 'a4', warranty: DEFAULT_WARRANTY, showPreviousBalance: true, showMrp: true, showSignatures: true },
  // WhatsApp messaging (click-to-chat; the user presses Send in WhatsApp)
  whatsapp: { countryCode: '92', mode: 'auto', ownerPhone: '', offerAfterSale: true, statementRows: 30, templates: {} },
  prefixes: { sale: 'INV', purchase: 'PUR', saleReturn: 'SRN', purchaseReturn: 'PRN', receipt: 'RCV', payment: 'PAY', transfer: 'TRF', adjustment: 'ADJ', order: 'ORD', cheque: 'CHQ', claim: 'CLM', loadsheet: 'LS' },
  printer: { method: 'browser', width: 80, autoPrint: false, copies: 1, chunkSize: 20, deviceName: '', deviceId: '' },
  theme: 'auto',
  register: 'Main',
};

function merge(base, over) {
  const out = Array.isArray(base) ? [...base] : { ...base };
  for (const k of Object.keys(over || {})) {
    const v = over[k];
    out[k] = v && typeof v === 'object' && !Array.isArray(v) && base[k] && typeof base[k] === 'object' ? merge(base[k], v) : v;
  }
  return out;
}

let cache = null;
export function getSettings() {
  if (!cache) {
    let stored = {};
    try { stored = JSON.parse(localStorage.getItem(KEY) || '{}'); } catch { stored = {}; }
    cache = merge(DEFAULT_SETTINGS, stored);
  }
  return cache;
}

export function saveSettings(patch) {
  cache = merge(getSettings(), patch);
  localStorage.setItem(KEY, JSON.stringify(cache));
  document.dispatchEvent(new CustomEvent('settings:changed', { detail: cache }));
  return cache;
}

export function replaceSettings(all) {
  cache = merge(DEFAULT_SETTINGS, all || {});
  localStorage.setItem(KEY, JSON.stringify(cache));
  document.dispatchEvent(new CustomEvent('settings:changed', { detail: cache }));
}

// Small per-device preference helpers
export const pref = {
  get(k, d = null) { try { const v = localStorage.getItem('disterp.pref.' + k); return v === null ? d : JSON.parse(v); } catch { return d; } },
  set(k, v) { localStorage.setItem('disterp.pref.' + k, JSON.stringify(v)); },
};

export function applyTheme() {
  const t = getSettings().theme;
  const dark = t === 'dark' || (t === 'auto' && window.matchMedia('(prefers-color-scheme: dark)').matches);
  document.documentElement.setAttribute('data-bs-theme', dark ? 'dark' : 'light');
  document.querySelector('meta[name="theme-color"]')?.setAttribute('content', dark ? '#0b1220' : '#0f766e');
}
