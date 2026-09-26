// Lightweight settings/preferences stored in LocalStorage (never operational data or secrets).

const KEY = 'pos.settings';

export const DEFAULT_SETTINGS = {
  business: { name: 'My Pharmacy', address: '', phone: '', taxNo: '', licenseNo: '', footer: 'Get well soon! Keep this receipt for returns.' },
  currency: 'Rs',
  taxEnabled: false,
  taxRate: 0,
  allowNegativeStock: false,
  updatePurchasePrice: true,
  // Batches & expiry
  nearExpiryDays: 90,
  allowExpiredSale: false,
  creditDays: 0,
  // Prescriptions: patient/doctor details for Rx and controlled drugs
  rx: { requireForControlled: true, askForRx: true },
  // WhatsApp messaging (click-to-chat; the user presses Send in WhatsApp)
  whatsapp: { countryCode: '92', mode: 'auto', ownerPhone: '', offerAfterSale: true, statementRows: 30, templates: {} },
  prefixes: { sale: 'SALE', purchase: 'PUR', saleReturn: 'SRN', purchaseReturn: 'PRN', receipt: 'RCV', payment: 'PAY', transfer: 'TRF', adjustment: 'ADJ' },
  printer: { method: 'browser', width: 58, autoPrint: false, copies: 1, chunkSize: 20, deviceName: '', deviceId: '' },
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
  get(k, d = null) { try { const v = localStorage.getItem('pos.pref.' + k); return v === null ? d : JSON.parse(v); } catch { return d; } },
  set(k, v) { localStorage.setItem('pos.pref.' + k, JSON.stringify(v)); },
};

export function applyTheme() {
  const t = getSettings().theme;
  const dark = t === 'dark' || (t === 'auto' && window.matchMedia('(prefers-color-scheme: dark)').matches);
  document.documentElement.setAttribute('data-bs-theme', dark ? 'dark' : 'light');
  document.querySelector('meta[name="theme-color"]')?.setAttribute('content', dark ? '#1a1d21' : '#198754');
}
