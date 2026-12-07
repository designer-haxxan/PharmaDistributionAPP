// Settings: distributor profile, trade & credit rules, tax, invoice, numbering, printer, appearance, account and data tools.
import { CONFIG } from '../config.js';
import * as UI from '../core/ui.js';
import { esc, num, fmtDateTime } from '../core/utils.js';
import { getSettings, saveSettings, DEFAULT_WARRANTY } from '../core/settings.js';
import * as Demo from '../services/demo.js';
import * as Auth from '../services/auth.js';
import * as Posting from '../services/posting.js';
import * as Printer from '../printer/printer.js';
import { TEMPLATES, normalizePhone, compose } from '../services/whatsapp.js';

const $ = window.jQuery;

function section(title, icon, body) {
  return `<div class="card mb-3"><div class="card-body"><h2 class="h6 mb-3"><i class="bi bi-${icon} me-2"></i>${title}</h2>${body}</div></div>`;
}

export default {
  async render(el) {
    const $el = $(el);
    const s = getSettings();
    const u = Auth.user();
    const manage = Auth.can('settings.manage');
    const cap = Printer.capabilities();
    const ro = manage ? '' : 'disabled';
    const P = s.prefixes;
    $el.html(UI.pageHeader('Settings') + `<div class="row g-3"><div class="col-lg-6">
      <div class="demo-box"></div>
      ${section('Distributor profile', 'building', `<form class="f-business row g-2">
        <div class="col-12"><label class="form-label">Business name</label><input name="name" class="form-control" value="${esc(s.business.name)}" ${ro}></div>
        <div class="col-8"><label class="form-label">Address</label><input name="address" class="form-control" value="${esc(s.business.address)}" ${ro}></div>
        <div class="col-4"><label class="form-label">City</label><input name="city" class="form-control" value="${esc(s.business.city || '')}" ${ro}></div>
        <div class="col-6"><label class="form-label">Phone</label><input name="phone" class="form-control" value="${esc(s.business.phone)}" ${ro}></div>
        <div class="col-6"><label class="form-label">NTN</label><input name="taxNo" class="form-control" value="${esc(s.business.taxNo)}" ${ro}></div>
        <div class="col-6"><label class="form-label">STRN</label><input name="strn" class="form-control" value="${esc(s.business.strn || '')}" ${ro}></div>
        <div class="col-6"><label class="form-label">Drug sale licence no.</label><input name="licenseNo" class="form-control" value="${esc(s.business.licenseNo || '')}" ${ro}></div>
        <div class="col-6"><label class="form-label">Licence valid to</label><input type="date" name="licenseExpiry" class="form-control" value="${esc(s.business.licenseExpiry || '')}" ${ro}></div>
        <div class="col-12"><label class="form-label">Invoice footer / return policy</label><input name="footer" class="form-control" value="${esc(s.business.footer)}" ${ro}></div>
        <div class="col-4"><label class="form-label">Currency</label><input name="currency" class="form-control" maxlength="5" value="${esc(s.currency)}" ${ro}></div>
        ${manage ? '<div class="col-12"><button class="btn btn-primary">Save</button></div>' : ''}</form>`)}
      ${section('Credit control', 'shield-check', `<form class="f-credit row g-2">
        <div class="col-12"><label class="form-label">When a rule is broken</label><select name="mode" class="form-select" ${ro}><option value="block" ${s.credit.mode === 'block' ? 'selected' : ''}>Block the invoice (manager may override with a reason)</option><option value="warn" ${s.credit.mode === 'warn' ? 'selected' : ''}>Warn only</option></select></div>
        <div class="col-6"><label class="form-label">Default credit days</label><input name="creditDays" type="number" min="0" max="730" class="form-control" value="${esc(s.creditDays)}" ${ro}></div>
        <div class="col-6"><label class="form-label">Block when overdue by (days)</label><input name="overdueDays" type="number" min="0" max="365" class="form-control" value="${esc(s.credit.overdueDays)}" ${ro}><div class="form-text">0 = ignore overdue</div></div>
        <div class="col-6"><label class="form-label">Maximum manual discount %</label><input name="maxDiscPct" class="form-control" inputmode="decimal" value="${s.credit.maxDiscPct || ''}" placeholder="no limit" ${ro}></div>
        <div class="col-12"><div class="form-check form-switch"><input class="form-check-input" type="checkbox" name="includeCheques" id="s-chq" ${s.credit.includeCheques ? 'checked' : ''} ${ro}><label class="form-check-label" for="s-chq">Count uncleared cheques against the credit limit</label></div></div>
        <div class="col-12"><div class="form-check form-switch"><input class="form-check-input" type="checkbox" name="licenseCheck" id="s-lic" ${s.credit.licenseCheck ? 'checked' : ''} ${ro}><label class="form-check-label" for="s-lic">Stop supply to pharmacies with an expired drug licence</label></div></div>
        ${manage ? '<div class="col-12"><button class="btn btn-primary">Save</button></div>' : ''}</form>`)}
      ${section('Invoice', 'file-earmark-text', `<form class="f-invoice row g-2">
        <div class="col-6"><label class="form-label">Invoice paper</label><select name="format" class="form-select" ${ro}>${[['a4', 'A4 page'], ['a5', 'A5 half page'], ['thermal', 'Thermal receipt']].map(([v, l]) => `<option value="${v}" ${s.invoice.format === v ? 'selected' : ''}>${l}</option>`).join('')}</select></div>
        <div class="col-6 d-flex flex-column justify-content-end"><div class="form-check form-switch"><input class="form-check-input" type="checkbox" name="showMrp" id="s-mrp" ${s.invoice.showMrp ? 'checked' : ''} ${ro}><label class="form-check-label" for="s-mrp">Show MRP</label></div><div class="form-check form-switch"><input class="form-check-input" type="checkbox" name="showPreviousBalance" id="s-prev" ${s.invoice.showPreviousBalance ? 'checked' : ''} ${ro}><label class="form-check-label" for="s-prev">Show previous balance</label></div><div class="form-check form-switch"><input class="form-check-input" type="checkbox" name="showSignatures" id="s-sign" ${s.invoice.showSignatures !== false ? 'checked' : ''} ${ro}><label class="form-check-label" for="s-sign">Show signature lines</label></div></div>
        <div class="col-12"><label class="form-label">Drug warranty printed on invoices</label><textarea name="warranty" class="form-control small" rows="4" ${ro}>${esc(s.invoice.warranty)}</textarea><div class="form-text">Confirm this wording against your drug licence and legal adviser before use.</div></div>
        ${manage ? '<div class="col-12 d-flex gap-2"><button class="btn btn-primary">Save</button><button type="button" class="btn btn-outline-secondary btn-warranty-reset">Default wording</button></div>' : ''}</form>`)}
      ${section('Pricing, tax, stock & numbering', 'sliders', `<form class="f-sales row g-2">
        <div class="col-12"><label class="form-label">Trade price when a product has none (% of MRP)</label><input name="tpPercent" class="form-control" inputmode="decimal" value="${s.tpPercent}" ${ro}></div>
        <div class="col-6"><div class="form-check form-switch"><input class="form-check-input" type="checkbox" name="taxEnabled" id="s-tax" ${s.taxEnabled ? 'checked' : ''} ${ro}><label class="form-check-label" for="s-tax">Charge sales tax</label></div></div>
        <div class="col-6"><label class="form-label">Sales tax rate (%)</label><input name="taxRate" class="form-control" inputmode="decimal" value="${s.taxRate}" ${ro}></div>
        <div class="col-12"><div class="form-check form-switch"><input class="form-check-input" type="checkbox" name="advEnabled" id="s-adv" ${s.advanceTax.enabled ? 'checked' : ''} ${ro}><label class="form-check-label" for="s-adv">Collect advance income tax from pharmacies (u/s 236H)</label></div></div>
        <div class="col-6"><label class="form-label">Filer rate (%)</label><input name="advFiler" class="form-control" inputmode="decimal" value="${s.advanceTax.filer}" ${ro}></div>
        <div class="col-6"><label class="form-label">Non-filer rate (%)</label><input name="advNonFiler" class="form-control" inputmode="decimal" value="${s.advanceTax.nonFiler}" ${ro}></div>
        <div class="col-12 form-text">Tax rates change with each Finance Act. Check the current FBR rates with your tax adviser.</div>
        <div class="col-12"><div class="form-check form-switch"><input class="form-check-input" type="checkbox" name="allowNegativeStock" id="s-neg" ${s.allowNegativeStock ? 'checked' : ''} ${ro}><label class="form-check-label" for="s-neg">Allow selling when stock is insufficient</label></div></div>
        <div class="col-12"><div class="form-check form-switch"><input class="form-check-input" type="checkbox" name="updatePurchasePrice" id="s-upp" ${s.updatePurchasePrice ? 'checked' : ''} ${ro}><label class="form-check-label" for="s-upp">Update product cost price from latest purchase</label></div></div>
        <div class="col-12 small text-body-secondary mt-2">Document number prefixes (use a different prefix on each device if several devices sell at the same time)</div>
        ${[['sale', 'Invoice'], ['order', 'Order'], ['purchase', 'Purchase'], ['saleReturn', 'Sale return'], ['purchaseReturn', 'Purchase return'], ['receipt', 'Receipt'], ['payment', 'Payment'], ['transfer', 'Transfer'], ['adjustment', 'Adjustment'], ['cheque', 'Cheque'], ['claim', 'Claim'], ['loadsheet', 'Load sheet']]
          .map(([k, l]) => `<div class="col-6 col-md-3"><label class="form-label small">${l}</label><input name="p_${k}" class="form-control form-control-sm" maxlength="12" value="${esc(P[k])}" ${ro} pattern="[A-Za-z0-9]+"></div>`).join('')}
        ${manage ? '<div class="col-12"><button class="btn btn-primary">Save</button></div>' : ''}</form>`)}
      ${section('Batches, expiry & controlled drugs', 'hourglass-split', `<form class="f-expiry row g-2">
        <div class="col-6"><label class="form-label">"Expiring soon" warning</label><div class="input-group"><input name="nearExpiryDays" type="number" min="0" max="730" class="form-control" value="${esc(s.nearExpiryDays)}" ${ro}><span class="input-group-text">days</span></div></div>
        <div class="col-6"><label class="form-label">Minimum shelf life to supply</label><div class="input-group"><input name="minShelfDays" type="number" min="0" max="730" class="form-control" value="${esc(s.minShelfDays)}" ${ro}><span class="input-group-text">days</span></div><div class="form-text">Shorter-dated batches are not picked for pharmacies</div></div>
        <div class="col-12"><div class="form-check form-switch"><input class="form-check-input" type="checkbox" name="allowExpiredSale" id="s-exps" ${s.allowExpiredSale ? 'checked' : ''} ${ro}><label class="form-check-label" for="s-exps">Allow selling expired batches (not recommended)</label></div></div>
        <div class="col-12"><div class="form-check form-switch"><input class="form-check-input" type="checkbox" name="rxControlled" id="s-rxc" ${s.rx.requireForControlled ? 'checked' : ''} ${ro}><label class="form-check-label" for="s-rxc">Require receiver &amp; doctor on invoices with controlled drugs</label></div></div>
        <div class="col-12"><div class="form-check form-switch"><input class="form-check-input" type="checkbox" name="rxAsk" id="s-rxa" ${s.rx.askForRx ? 'checked' : ''} ${ro}><label class="form-check-label" for="s-rxa">Offer prescription fields for Rx and controlled drugs (optional)</label></div></div>
        <div class="col-12 small text-body-secondary">Sales always take stock from the batch with the earliest expiry first (FEFO). A specific batch can still be chosen on each cart line.</div>
        ${manage ? '<div class="col-12"><button class="btn btn-primary">Save</button></div>' : ''}</form>`)}
      ${section('Appearance', 'palette', `<select class="form-select f-theme"><option value="auto">Follow device</option><option value="light">Light</option><option value="dark">Dark</option></select>`)}
    </div><div class="col-lg-6">
      ${section('Receipt printer', 'printer', `<div class="small text-body-secondary mb-2">Used for payment receipts, and for invoices when the invoice paper is set to Thermal.</div>
        <div class="alert ${cap.webBluetooth ? 'alert-info' : 'alert-secondary'} small py-2">${esc(cap.note)}</div>
        <form class="f-printer row g-2">
          <div class="col-12"><label class="form-label">Print method</label><select name="method" class="form-select">
            <option value="browser" ${s.printer.method === 'browser' ? 'selected' : ''}>Browser print dialog (any printer, PDF, AirPrint)</option>
            <option value="bluetooth" ${s.printer.method === 'bluetooth' ? 'selected' : ''} ${cap.webBluetooth ? '' : 'disabled'}>Bluetooth ESC/POS printer (Web Bluetooth, BLE)${cap.webBluetooth ? '' : ' — not supported here'}</option>
            <option value="rawbt" ${s.printer.method === 'rawbt' ? 'selected' : ''}>RawBT app (Android, Classic Bluetooth printers)</option></select></div>
          <div class="col-6"><label class="form-label">Paper width</label><select name="width" class="form-select"><option value="58" ${s.printer.width == 58 ? 'selected' : ''}>58 mm (32 chars)</option><option value="80" ${s.printer.width == 80 ? 'selected' : ''}>80 mm (48 chars)</option></select></div>
          <div class="col-6"><label class="form-label">Copies</label><input name="copies" type="number" min="1" max="5" class="form-control" value="${s.printer.copies || 1}"></div>
          <div class="col-12"><div class="form-check form-switch"><input class="form-check-input" type="checkbox" name="autoPrint" id="s-ap" ${s.printer.autoPrint ? 'checked' : ''}><label class="form-check-label" for="s-ap">Print receipt automatically after each sale</label></div></div>
        </form>
        <div class="bt-box mt-3 ${s.printer.method === 'bluetooth' ? '' : 'd-none'}">
          <div class="d-flex align-items-center gap-2 mb-2"><i class="bi bi-bluetooth"></i><span class="bt-status small flex-grow-1"></span></div>
          <div class="d-flex gap-2"><button class="btn btn-outline-primary btn-bt-connect">Connect printer</button><button class="btn btn-outline-secondary btn-bt-disconnect">Disconnect</button></div>
          <label class="form-label mt-3">Transfer speed</label>
          <select class="form-select f-chunk">${Object.entries(Printer.CHUNK_SIZES).map(([v, l]) => `<option value="${v}" ${Number(s.printer.chunkSize || 20) === Number(v) ? 'selected' : ''}>${l}</option>`).join('')}</select>
          <div class="form-text">If receipts come out cut off or garbled, choose Safe.</div>
        </div>
        <div class="rawbt-box small text-body-secondary mt-2 ${s.printer.method === 'rawbt' ? '' : 'd-none'}">Install the free <b>RawBT</b> app from Google Play, pair your printer in RawBT, then print from here. Receipts are sent as ESC/POS data.</div>
        <button class="btn btn-outline-secondary mt-3 btn-test"><i class="bi bi-printer me-1"></i>Test print</button>`)}
      ${section('WhatsApp', 'whatsapp', `<form class="f-wa row g-2">
        <div class="col-4"><label class="form-label">Country code</label><div class="input-group"><span class="input-group-text">+</span><input name="countryCode" class="form-control" inputmode="numeric" maxlength="4" value="${esc(s.whatsapp.countryCode)}"></div></div>
        <div class="col-8"><label class="form-label">Open messages in</label><select name="mode" class="form-select">
          ${[['auto', 'Automatic (app on phones, WhatsApp Web on computers)'], ['web', 'WhatsApp Web (web.whatsapp.com)'], ['wame', 'wa.me link (lets you choose app or web)'], ['app', 'WhatsApp desktop / phone app']].map(([v, l]) => `<option value="${v}" ${s.whatsapp.mode === v ? 'selected' : ''}>${l}</option>`).join('')}</select></div>
        <div class="col-6"><label class="form-label">Owner / manager WhatsApp</label><input name="ownerPhone" type="tel" class="form-control" value="${esc(s.whatsapp.ownerPhone)}" placeholder="03xx xxxxxxx"></div>
        <div class="col-6"><label class="form-label">Statement rows</label><input name="statementRows" type="number" min="5" max="100" class="form-control" value="${esc(s.whatsapp.statementRows)}"></div>
        <div class="col-12"><div class="form-check form-switch"><input class="form-check-input" type="checkbox" name="offerAfterSale" id="s-waas" ${s.whatsapp.offerAfterSale ? 'checked' : ''}><label class="form-check-label" for="s-waas">Highlight "Send on WhatsApp" after each sale to a customer with a number</label></div></div>
        <div class="col-12"><button class="btn btn-primary">Save</button> <button type="button" class="btn btn-outline-success btn-wa-test"><i class="bi bi-whatsapp me-1"></i>Test</button></div></form>
        <hr><div class="small fw-semibold mb-1">Message templates</div>
        <div class="small text-body-secondary mb-2">Placeholders like <code>{name}</code> are filled in automatically. A line whose placeholders are all empty is left out. You can write templates in Urdu.</div>
        <select class="form-select mb-2 tpl-key">${Object.entries(TEMPLATES).map(([k, t]) => `<option value="${k}">${esc(t.label)}</option>`).join('')}</select>
        <textarea class="form-control font-monospace small tpl-text" rows="12"></textarea>
        <div class="small text-body-secondary mt-1 tpl-vars"></div>
        <div class="d-flex gap-2 mt-2"><button class="btn btn-primary btn-sm btn-tpl-save">Save template</button><button class="btn btn-outline-secondary btn-sm btn-tpl-reset">Reset to default</button></div>`)}
      ${section('My account', 'person-circle', `<div class="mb-2"><b>${esc(u.username)}</b><div class="small text-body-secondary">${esc(Auth.ROLES[u.role] || u.role)}</div></div>
        <div class="small">Session valid until <b>${esc(fmtDateTime(new Date(Auth.expiresAt()).toISOString()))}</b>. After that, sign in again while online.</div>
        <div class="small mt-1">Device ID: <code class="user-select-all">${esc(Auth.deviceId())}</code></div>
        <div class="form-text">This account is linked to this device. To move it to another phone or change the password, call ${esc(CONFIG.SUPPORT_PHONE)}.</div>`)}
      ${section('App & data', 'phone', `<div class="small mb-2">Version ${esc(CONFIG.APP_VERSION)} · <span class="storage-info">checking storage…</span></div>
        <div class="d-flex flex-wrap gap-2">
          <button class="btn btn-outline-secondary btn-install d-none"><i class="bi bi-download me-1"></i>Install app</button>
          ${manage ? '<button class="btn btn-outline-secondary btn-integrity"><i class="bi bi-shield-check me-1"></i>Check data integrity</button><button class="btn btn-outline-secondary btn-rebuild"><i class="bi bi-arrow-repeat me-1"></i>Recalculate stock</button>' : ''}
        </div>
        <div class="small text-body-secondary mt-2 ios-hint d-none">On iPhone/iPad: tap <i class="bi bi-box-arrow-up"></i> Share → <b>Add to Home Screen</b> to install.</div>`)}
    </div></div>`);

    $el.find('.f-theme').val(s.theme).on('change', function () { saveSettings({ theme: this.value }); });
    $el.on('submit', '.f-business', (e) => {
      e.preventDefault();
      const v = Object.fromEntries(new FormData(e.target).entries());
      if (!v.name.trim()) return UI.toast('Business name is required', 'warning');
      saveSettings({ business: { name: v.name.trim(), address: v.address.trim(), city: v.city.trim(), phone: v.phone.trim(), taxNo: v.taxNo.trim(), strn: v.strn.trim(), licenseNo: v.licenseNo.trim(), licenseExpiry: v.licenseExpiry, footer: v.footer.trim() }, currency: v.currency.trim() || 'Rs' });
      UI.toast('Business profile saved');
    });
    $el.on('submit', '.f-sales', (e) => {
      e.preventDefault();
      const f = e.target; const v = Object.fromEntries(new FormData(f).entries());
      const rate = num(v.taxRate);
      if (rate < 0 || rate > 100) return UI.toast('Tax rate must be between 0 and 100', 'warning');
      const prefixes = {};
      for (const k of Object.keys(P)) {
        const p = String(v['p_' + k] || '').trim().toUpperCase();
        if (!/^[A-Z0-9]{1,12}$/.test(p)) return UI.toast(`Invalid prefix for ${k}. Use letters and digits only.`, 'warning');
        prefixes[k] = p;
      }
      const pct = (x) => num(x) >= 0 && num(x) <= 100;
      if (!(num(v.tpPercent) > 0 && pct(v.tpPercent)) || !pct(v.advFiler) || !pct(v.advNonFiler)) return UI.toast('Enter percentages between 0 and 100', 'warning');
      saveSettings({ taxEnabled: f.taxEnabled.checked, taxRate: rate, allowNegativeStock: f.allowNegativeStock.checked, updatePurchasePrice: f.updatePurchasePrice.checked, prefixes,
        tpPercent: num(v.tpPercent), advanceTax: { enabled: f.advEnabled.checked, filer: num(v.advFiler), nonFiler: num(v.advNonFiler) } });
      UI.toast('Settings saved');
    });
    $el.on('submit', '.f-expiry', (e) => {
      e.preventDefault();
      const f = e.target;
      const nd = parseInt(f.nearExpiryDays.value, 10); const ms = parseInt(f.minShelfDays.value, 10);
      if (!(nd >= 0 && nd <= 730) || !(ms >= 0 && ms <= 730)) return UI.toast('Enter days between 0 and 730', 'warning');
      saveSettings({ nearExpiryDays: nd, minShelfDays: ms, allowExpiredSale: f.allowExpiredSale.checked,
        rx: { requireForControlled: f.rxControlled.checked, askForRx: f.rxAsk.checked } });
      UI.toast('Expiry settings saved');
    });
    $el.on('submit', '.f-credit', (e) => {
      e.preventDefault();
      const f = e.target;
      const cd = parseInt(f.creditDays.value, 10); const od = parseInt(f.overdueDays.value, 10); const md = num(f.maxDiscPct.value);
      if (!(cd >= 0 && cd <= 730) || !(od >= 0 && od <= 365) || md < 0 || md > 100) return UI.toast('Check the days and discount values', 'warning');
      saveSettings({ creditDays: cd, credit: { mode: f.mode.value, overdueDays: od, maxDiscPct: md, includeCheques: f.includeCheques.checked, licenseCheck: f.licenseCheck.checked } });
      UI.toast('Credit rules saved');
    });
    $el.on('submit', '.f-invoice', (e) => {
      e.preventDefault();
      const f = e.target;
      saveSettings({ invoice: { format: f.format.value, warranty: f.warranty.value.trim(), showMrp: f.showMrp.checked, showPreviousBalance: f.showPreviousBalance.checked, showSignatures: f.showSignatures.checked } });
      UI.toast('Invoice settings saved');
    });
    $el.on('click', '.btn-warranty-reset', () => $el.find('.f-invoice [name=warranty]').val(DEFAULT_WARRANTY));
    if (manage && await Demo.isEmpty()) {
      $el.find('.demo-box').html(`<div class="card mb-3 border-primary"><div class="card-body"><h2 class="h6"><i class="bi bi-database-add me-2"></i>Try it with sample data</h2><p class="small text-body-secondary">Adds fictitious companies, products, salesmen, areas, pharmacies and six weeks of purchases, invoices, recovery, cheques, orders and a claim, so every screen has something to show. Offered only while the database is empty. To clear it later, restore an empty backup — download one now from Backup &amp; Restore if you want that option.</p><button class="btn btn-primary btn-demo"><i class="bi bi-magic me-1"></i>Load sample data</button> <span class="small demo-progress ms-2"></span></div></div>`);
    }
    $el.on('click', '.btn-demo', async function () {
      if (!await UI.confirmDialog('Load sample data into this empty database?', { okLabel: 'Load sample data' })) return;
      $(this).prop('disabled', true);
      UI.loading(true, 'Creating sample data…');
      try {
        await Demo.loadDemoData((msg) => $('#loading-overlay .loading-text').text(msg));
        UI.toast('Sample data loaded'); location.hash = '#/dashboard';
      } catch (e) { UI.toastError(e); } finally { UI.loading(false); }
    });
    $el.on('submit', '.f-wa', (e) => {
      e.preventDefault();
      const f = e.target;
      const cc = f.countryCode.value.replace(/\D/g, '');
      if (!cc) return UI.toast('Enter the country code (92 for Pakistan)', 'warning');
      if (f.ownerPhone.value.trim() && !normalizePhone(f.ownerPhone.value)) return UI.toast('The owner number is not valid', 'warning');
      saveSettings({ whatsapp: { countryCode: cc, mode: f.mode.value, ownerPhone: f.ownerPhone.value.trim(), offerAfterSale: f.offerAfterSale.checked,
        statementRows: Math.max(5, Math.min(100, parseInt(f.statementRows.value, 10) || 30)) } });
      UI.toast('WhatsApp settings saved');
    });
    $el.on('click', '.btn-wa-test', () => compose({ title: 'Test message', phone: getSettings().whatsapp.ownerPhone, text: `Test message from ${getSettings().business.name}.` }));
    const tplShow = () => {
      const k = $el.find('.tpl-key').val();
      $el.find('.tpl-text').val(getSettings().whatsapp.templates?.[k] || TEMPLATES[k].text);
      $el.find('.tpl-vars').html(TEMPLATES[k].vars.map((x) => `<code>{${x}}</code>`).join(' '));
    };
    tplShow();
    $el.on('change', '.tpl-key', tplShow);
    const saveTpl = (k, text) => {
      const templates = { ...(getSettings().whatsapp.templates || {}) };
      if (text === null) delete templates[k]; else templates[k] = text;
      // saveSettings merges objects, so the whole templates map is replaced explicitly.
      const s2 = getSettings(); s2.whatsapp.templates = {};
      saveSettings({ whatsapp: { templates } });
    };
    $el.on('click', '.btn-tpl-save', () => { const t = $el.find('.tpl-text').val(); if (!t.trim()) return UI.toast('Template is empty', 'warning'); saveTpl($el.find('.tpl-key').val(), t); UI.toast('Template saved'); });
    $el.on('click', '.btn-tpl-reset', () => { saveTpl($el.find('.tpl-key').val(), null); tplShow(); UI.toast('Default template restored'); });
    const btStatus = () => $el.find('.bt-status').text(Printer.isConnected() ? `Connected: ${Printer.connectedName()}` : getSettings().printer.deviceName ? `Not connected (last: ${getSettings().printer.deviceName})` : 'No printer connected');
    btStatus();
    const onPrinter = () => btStatus();
    document.addEventListener('printer:changed', onPrinter);
    this._off = () => document.removeEventListener('printer:changed', onPrinter);
    $el.on('change', '.f-printer', (e) => {
      const f = e.currentTarget;
      const copies = Math.max(1, Math.min(5, parseInt(f.copies.value, 10) || 1));
      saveSettings({ printer: { method: f.method.value, width: Number(f.width.value), autoPrint: f.autoPrint.checked, copies } });
      $el.find('.bt-box').toggleClass('d-none', f.method.value !== 'bluetooth');
      $el.find('.rawbt-box').toggleClass('d-none', f.method.value !== 'rawbt');
    });
    $el.on('change', '.f-chunk', function () { saveSettings({ printer: { chunkSize: Number(this.value) } }); UI.toast('Printer speed saved'); });
    $el.on('click', '.btn-bt-connect', async () => { try { const n = await Printer.connectBluetooth(); UI.toast(`Connected to ${n || 'printer'}`); } catch (e) { UI.toastError(e); } btStatus(); });
    $el.on('click', '.btn-bt-disconnect', () => { Printer.disconnect(); btStatus(); });
    $el.on('click', '.btn-test', async () => { try { await Printer.testPrint(); } catch (e) { UI.toastError(e); } });
    const { canInstall, promptInstall } = await import('../app.js');
    if (canInstall()) $el.find('.btn-install').removeClass('d-none').on('click', promptInstall);
    if (Printer.capabilities().ios && !window.matchMedia('(display-mode: standalone)').matches) $el.find('.ios-hint').removeClass('d-none');
    if (navigator.storage?.estimate) {
      const [est, persisted] = await Promise.all([navigator.storage.estimate(), navigator.storage.persisted?.() ?? false]);
      $el.find('.storage-info').text(`${(est.usage / 1048576).toFixed(1)} MB used · storage ${persisted ? 'persistent' : 'best-effort (may be cleared by the browser under pressure)'}`);
    } else $el.find('.storage-info').text('');
    $el.on('click', '.btn-integrity', async () => {
      const r = await UI.withLoading(() => Posting.integrityCheck(), 'Checking…');
      await UI.confirmDialog(`<p>Checked ${r.checked.entries} ledger entries, ${r.checked.stockMoves} stock movements and ${r.checked.products} products.</p>${r.issues.length ? `<div class="alert alert-warning small">${r.issues.slice(0, 50).map(esc).join('<br>')}</div>` : '<div class="alert alert-success mb-0">No problems found.</div>'}`, { html: true, title: 'Data integrity', okLabel: 'OK' });
    });
    $el.on('click', '.btn-rebuild', async () => {
      try {
        const fixed = await UI.withLoading(() => Posting.rebuildStock(), 'Recalculating…');
        UI.toast(fixed.length ? `Corrected stock for ${fixed.length} product(s)` : 'All stock quantities already match the stock ledger', fixed.length ? 'warning' : 'success');
      } catch (e) { UI.toastError(e); }
    });
  },
  destroy() { this._off?.(); this._off = null; },
};
