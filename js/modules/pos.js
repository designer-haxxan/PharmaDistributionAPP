// Fast entry screen for invoices (#/pos), field orders (#/order) and purchases (#/purchase/new).
// Edit: #/pos/edit/:id, #/order/edit/:id, #/purchase/edit/:id. Start for a pharmacy: #/pos/for/:id, #/order/for/:id
import * as idb from '../db/idb.js';
import * as UI from '../core/ui.js';
import { esc, fmtNum, fmtQty, fmtDate, uuid, round2, round3, num, debounce, today, addDays, AppError } from '../core/utils.js';
import { getSettings, pref } from '../core/settings.js';
import * as Auth from '../services/auth.js';
import * as Catalog from '../services/catalog.js';
import * as Posting from '../services/posting.js';
import * as Dist from '../services/distribution.js';
import { packOf, tradePrice, retailPrice, applySchemes, offerText, advanceTaxRate } from '../services/pricing.js';
import { creditStatus, creditViolations, creditDaysFor, CREDIT_STORES } from '../services/credit.js';
import * as Printer from '../printer/printer.js';
import * as Scanner from '../scanner/scanner.js';
import { partyPicker } from './parties.js';
import { expiryBadge, expiryState, fmtExpiry, stockText, productSub, scheduleBadge, bonusTag, licenceBadge } from '../core/views.js';
import * as WA from '../services/whatsapp.js';

const $ = window.jQuery;
let st; let $root; let detachWedge = null; let payAccounts = [];
let credit = null; // credit picture of the selected pharmacy
let reserved = new Map(); // units promised to other open orders

const isSale = () => st.mode === 'sale';
const isOrder = () => st.mode === 'order';
const isBuy = () => st.mode === 'purchase';
const selling = () => !isBuy();
const draftKey = (mode = st.mode) => 'disterp.draft.' + mode;
const cur = () => getSettings().currency;
const party = () => (st.partyId ? Catalog.party(selling() ? 'customers' : 'suppliers', st.partyId) : null);
const MODE = { sale: { noun: 'invoice', party: 'Counter sale (cash)', save: 'Complete invoice', pay: 'Checkout', icon: 'cash-coin', list: 'sales', route: 'pos' },
  order: { noun: 'order', party: 'Select pharmacy', save: 'Save order', pay: 'Book order', icon: 'clipboard-check', list: 'orders', route: 'order' },
  purchase: { noun: 'purchase', party: 'Select company / supplier', save: 'Save purchase', pay: 'Save', icon: 'bag-check', list: 'purchases', route: 'purchase' } };

function fresh(mode) {
  return { mode, id: uuid(), editId: null, date: today(), partyId: null, partyName: '', salesmanId: '', lines: [], discount: 0, note: '', refNo: '', tendered: null, priceMode: pref.get('priceMode', 'trade') };
}
function persist() { if (!st.editId) localStorage.setItem(draftKey(), JSON.stringify(st)); }
function taxRate() {
  if (isBuy()) return num(st.taxRate);
  if (st.editId && isSale()) return st.taxRate || 0;
  const s = getSettings(); return s.taxEnabled ? num(s.taxRate) : 0;
}
function advRate() {
  if (isBuy()) return 0;
  if (st.editId && isSale()) return st.advRate || 0;
  return advanceTaxRate(party());
}
const needsBatch = (l) => { const p = Catalog.product(l.productId); return isBuy() && p && p.trackStock !== false && p.hasExpiry !== false && !l.expiry; };
const factorOf = (l) => Number(l.factor) || 1;
const uomLabel = (p, factor) => (factor > 1 ? p.packUnit || 'pack' : p.unit || '');
// Price of one single unit (factor 1) or one pack (factor = units per pack).
function priceOf(p, factor = 1) {
  if (isBuy()) return round2((p.purchasePrice || 0) * factor);
  return st.priceMode === 'retail' ? retailPrice(p, factor) : tradePrice(p, factor);
}
// Distribution trades in packs; products without packs trade in single units.
const defaultFactor = (p) => packOf(p);

// Applies running schemes and the pharmacy's discount to a line (hand-edited lines keep their values).
function reprice(l) {
  const p = Catalog.product(l.productId);
  if (selling() && !l.manual && p) applySchemes(Catalog.allSchemes(), p, l, party(), st.date);
  else if (l.discPct > 0) l.discount = round2(l.qty * l.rate * l.discPct / 100);
  else if (l.discount > l.qty * l.rate) l.discount = round2(l.qty * l.rate);
  return l;
}

// Units that can still be supplied for this line.
function available(p) {
  if (isSale() && st.editId) return Infinity;
  return Catalog.availableUnits(p.id) - (isOrder() ? reserved.get(p.id) || 0 : 0);
}
const needUnits = (p) => st.lines.filter((l) => l.productId === p.id).reduce((s, l) => s + (l.qty + (l.bonus || 0)) * factorOf(l), 0);
const overStock = (p) => selling() && p && p.trackStock !== false && !getSettings().allowNegativeStock && needUnits(p) > available(p) + 0.0005;
const stockShort = (p, units) => { const n = packOf(p); return n > 1 ? `${fmtQty(Math.floor(units / n + 1e-9))} ${p.packUnit || 'pack'}` : `${fmtQty(units)} ${p.unit}`; };

// Batch info shown under a cart line.
function batchInfo(l, p) {
  if (!p || p.trackStock === false || isOrder()) return '';
  if (isBuy()) {
    if (!l.expiry && !l.batchNo) return p.hasExpiry !== false ? ' · <span class="text-danger fw-semibold">enter batch &amp; expiry</span>' : '';
    return ` · batch ${esc(l.batchNo || 'auto')} ${l.expiry ? expiryBadge(l.expiry, { short: true }) : ''}`;
  }
  const b = l.batchId ? Catalog.batches(p.id).find((x) => x.id === l.batchId) : Catalog.nextBatch(p.id, getSettings().allowExpiredSale);
  if (!b) return '';
  return ` · ${l.batchId ? '<i class="bi bi-pin-angle" title="Batch chosen manually"></i> ' : ''}${esc(b.batchNo)} ${expiryBadge(b.expiry, { short: true })}`;
}

function totals() {
  return Posting.previewDoc(st.lines, st.discount, taxRate(), advRate()) || { subtotal: 0, discount: 0, tax: 0, advTax: 0, total: 0, qtyTotal: 0, bonusTotal: 0, lineDiscount: 0, lines: [] };
}

// ---------- rendering ----------
function layout() {
  const m = MODE[st.mode];
  const salesmen = Catalog.allSalesmen({ activeOnly: true });
  return `<div class="pos">
    <div class="pos-left">
      <div class="d-flex gap-2 mb-2">
        <input type="search" class="form-control browse-q" placeholder="Filter by product, generic or company…" autocomplete="off">
        <button class="btn btn-light d-lg-none btn-close-browse" aria-label="Close"><i class="bi bi-x-lg"></i></button>
      </div>
      <div class="chips mb-2 company-chips"></div>
      <div class="product-grid"></div>
    </div>
    <div class="pos-right">
      <div class="pos-search">
        <div class="input-group input-group-lg">
          <span class="input-group-text bg-body"><i class="bi bi-search"></i></span>
          <input type="search" class="form-control pos-q" placeholder="Search or scan product" autocomplete="off" enterkeyhint="search" aria-label="Search product">
          <button class="btn btn-outline-secondary btn-scan" title="Scan with camera" aria-label="Scan barcode"><i class="bi bi-upc-scan"></i></button>
          <button class="btn btn-outline-secondary btn-browse d-lg-none" title="Browse products" aria-label="Browse"><i class="bi bi-grid-3x3-gap"></i></button>
        </div>
        <div class="search-results d-none"></div>
      </div>
      <div class="pos-meta">
        <button class="btn btn-light btn-party text-truncate"><i class="bi bi-${selling() ? 'hospital' : 'building'} me-1"></i><span class="party-name"></span></button>
        ${selling() && salesmen.length ? `<select class="form-select f-salesman" aria-label="Salesman" title="Salesman"><option value="">No salesman</option>${UI.options(salesmen, st.salesmanId)}</select>` : ''}
        ${!isBuy() ? '<button class="btn btn-light btn-holds" title="Held drafts" aria-label="Held drafts"><i class="bi bi-pause-circle"></i> <span class="badge text-bg-secondary holds-count"></span></button>' : ''}
        <div class="dropdown">
          <button class="btn btn-light" data-bs-toggle="dropdown" aria-label="More options"><i class="bi bi-three-dots-vertical"></i></button>
          <ul class="dropdown-menu dropdown-menu-end">
            ${!isBuy() ? `<li><button class="dropdown-item btn-hold"><i class="bi bi-pause-circle me-2"></i>Hold this ${m.noun}</button></li>
            <li><button class="dropdown-item btn-price-mode"><i class="bi bi-tags me-2"></i>Use <span class="pm-label"></span> prices</button></li>
            <li><button class="dropdown-item btn-last-order"><i class="bi bi-arrow-repeat me-2"></i>Repeat last purchase of this pharmacy</button></li>` : ''}
            <li><button class="dropdown-item btn-scan-cont"><i class="bi bi-upc-scan me-2"></i>Continuous scan</button></li>
            <li><button class="dropdown-item btn-quick-add"><i class="bi bi-plus-square me-2"></i>Add new product</button></li>
            <li><hr class="dropdown-divider"></li>
            <li><button class="dropdown-item text-danger btn-clear"><i class="bi bi-trash me-2"></i>${st.editId ? 'Cancel editing' : 'Clear all'}</button></li>
          </ul>
        </div>
      </div>
      ${st.editId ? `<div class="alert alert-warning rounded-0 m-0 py-1 px-3 small"><i class="bi bi-pencil me-1"></i>Editing ${esc(st.editNumber)}</div>` : ''}
      <div class="credit-box"></div>
      <div class="pos-lines"></div>
      <div class="pos-footer">
        <div class="d-flex justify-content-between small text-body-secondary gap-2"><span class="footer-count"></span><span class="footer-sub text-end"></span></div>
        <div class="d-flex align-items-center gap-2 mt-1">
          <div class="flex-grow-1"><div class="small text-body-secondary">Net total</div><div class="total money"></div></div>
          <button class="btn btn-primary btn-pay"><i class="bi bi-${m.icon} me-1"></i>${m.pay}</button>
        </div>
      </div>
    </div>
  </div>`;
}

function renderLines() {
  const $l = $root.find('.pos-lines');
  if (!st.lines.length) {
    $l.html(UI.emptyState(isBuy() ? 'No products yet. Search or scan to add goods received.' : 'Add products by search, scan or from the product panel. Schemes apply automatically.', 'cart'));
  } else {
    $l.html(st.lines.map((l, i) => {
      const p = Catalog.product(l.productId);
      const low = overStock(p);
      const amt = round2(l.qty * l.rate - (l.discount || 0));
      const pk = packOf(p);
      return `<div class="cart-line ${needsBatch(l) ? 'needs-batch' : low ? 'short-stock' : ''}" data-i="${i}">
        <div class="info btn-line" role="button" tabindex="0">
          <div class="name">${scheduleBadge(p)} ${esc(l.name)} ${bonusTag(l.bonus, l.schemeName)}</div>
          <div class="meta">${fmtNum(l.rate)}/${esc(l.unit || '')}${l.discount ? ` · <span class="text-success">disc ${l.discPct ? `${fmtQty(l.discPct)}% ` : ''}${fmtNum(l.discount)}</span>` : ''}${p && p.trackStock !== false && selling() ? ` · <span class="${low ? 'text-danger fw-semibold' : ''}">avail ${stockShort(p, Math.max(0, Number.isFinite(available(p)) ? available(p) : p.stock))}</span>` : ''}${batchInfo(l, p)}${l.schemeName ? ` · <span class="text-warning-emphasis">${esc(l.schemeName)}</span>` : ''}</div>
          ${pk > 1 ? `<button type="button" class="btn btn-sm btn-outline-secondary py-0 px-2 mt-1 btn-uom" title="Switch between packs and single units">${factorOf(l) > 1 ? `${esc(p.packUnit || 'pack')} of ${fmtQty(pk)} ⇄ ${esc(p.unit)}` : `${esc(p.unit)} ⇄ ${esc(p.packUnit || 'pack')}`}</button>` : ''}
        </div>
        <div class="qty-col"><div class="qty-ctl"><button class="btn-dec" aria-label="Decrease">−</button><input class="qty-in" inputmode="decimal" value="${String(l.qty)}" aria-label="Quantity"><button class="btn-inc" aria-label="Increase">+</button></div></div>
        <div class="amt">${fmtNum(amt)}</div>
      </div>`;
    }).join(''));
  }
  renderTotals();
}

function renderTotals() {
  const t = totals();
  $root.find('.total').text(`${cur()} ${fmtNum(t.total)}`);
  $root.find('.footer-count').text(`${st.lines.length} item(s) · qty ${fmtQty(t.qtyTotal)}${t.bonusTotal ? ` + ${fmtQty(t.bonusTotal)} free` : ''}`);
  $root.find('.footer-sub').text([t.lineDiscount + t.discount ? `Discount ${fmtNum(t.lineDiscount + t.discount)}` : '', t.tax ? `Tax ${fmtNum(t.tax)}` : '', t.advTax ? `236H ${fmtNum(t.advTax)}` : ''].filter(Boolean).join(' · '));
  $root.find('.btn-pay').prop('disabled', !st.lines.length);
  $root.find('.party-name').text(st.partyName || MODE[st.mode].party);
  $root.find('.pm-label').text(st.priceMode === 'retail' ? 'trade (TP)' : 'retail (MRP)');
  renderCredit();
  persist();
}

// ---------- credit strip ----------
async function loadCredit() {
  const id = selling() ? st.partyId : null;
  const next = id ? await idb.read(CREDIT_STORES, (t) => creditStatus(t, id, { excludeTxn: st.editId, salesmanId: st.salesmanId })) : null;
  if (!$root || (selling() ? st.partyId : null) !== id) return;
  credit = next;
  renderCredit();
}
const violations = (newCredit) => (selling() ? creditViolations(credit, newCredit, { lines: totals().lines, date: st.date }) : []);
function renderCredit() {
  const $c = $root.find('.credit-box');
  if (!selling() || !credit || credit.party.id !== st.partyId) return $c.empty();
  const t = totals();
  const after = credit.available === null ? null : round2(credit.available - t.total);
  const v = violations(t.total);
  $c.html(`<div class="credit-strip">
      <div><small>Outstanding</small><b>${fmtNum(credit.balance)}</b>${credit.pdc ? `<small title="Cheques not yet cleared">+${fmtNum(credit.pdc)} PDC</small>` : ''}</div>
      <div><small>Credit limit</small><b>${credit.limit ? fmtNum(credit.limit) : 'Not set'}</b></div>
      <div><small>Left after this</small><b class="${after !== null && after < 0 ? 'text-danger' : 'text-success'}">${after === null ? '—' : fmtNum(after)}</b></div>
      <div><small>Overdue</small><b class="${credit.overdue > 0.004 ? 'text-danger' : ''}">${fmtNum(credit.overdue)}</b></div>
    </div>${v.length ? `<div class="credit-flags">${v.map((x) => `<div><i class="bi bi-exclamation-triangle-fill me-1"></i>${esc(x.msg)}</div>`).join('')}</div>` : ''}`);
}

// ---------- browse grid ----------
let browseCompany = null;
function renderGrid() {
  const q = $root.find('.browse-q').val() || '';
  const list = Catalog.searchProducts(q, { limit: Infinity }).filter((p) => !browseCompany || p.company === browseCompany).slice(0, 120);
  const companies = Catalog.companies();
  $root.find('.company-chips').html(`<span class="chip ${!browseCompany ? 'active' : ''}" data-co="">All companies</span>` + companies.map((c) => `<span class="chip ${browseCompany === c ? 'active' : ''}" data-co="${esc(c)}">${esc(c)}</span>`).join(''));
  $root.find('.product-grid').html(list.length ? list.map((p) => {
    const offer = selling() ? offerText(Catalog.allSchemes(), p, party(), st.date) : '';
    const near = Catalog.nearestExpiry(p.id);
    return `<button class="product-tile" data-id="${esc(p.id)}">
      ${p.image ? `<img src="${p.image}" alt="" loading="lazy">` : ''}
      <div class="c">${esc(p.company || Catalog.category(p.categoryId)?.name || '')}</div>
      <div class="n">${esc(p.name)}</div>
      ${offer ? `<div><span class="bonus-tag"><i class="bi bi-gift"></i>${esc(offer)}</span></div>` : ''}
      <div class="p">${fmtNum(priceOf(p, defaultFactor(p)))}<span class="small fw-normal text-body-secondary">/${esc(uomLabel(p, defaultFactor(p)))}</span></div>
      ${p.trackStock !== false ? `<div class="s ${p.stock <= 0 ? 'text-danger' : ''}">${p.stock <= 0 ? 'Out of stock' : `Stock ${stockShort(p, p.stock)}`}</div>` : ''}
      ${near && expiryState(near) !== 'ok' ? `<div class="s">${expiryBadge(near, { short: true })}</div>` : ''}
    </button>`;
  }).join('') : UI.emptyState('No products', 'box'));
}

// ---------- cart operations ----------
function addProduct(p, qty = 1, factor = defaultFactor(p)) {
  if (!p) return;
  if (!p.active) { UI.toast(`"${p.name}" is inactive`, 'warning'); return; }
  // Selling lines merge per product and unit; purchase lines merge into the line still waiting for its batch details.
  const i = st.lines.findIndex((l) => l.productId === p.id && factorOf(l) === factor && (selling() ? !l.batchId : !l.batchNo && !l.expiry));
  let isNew = false;
  if (i >= 0) {
    st.lines[i].qty = round3(st.lines[i].qty + qty);
    const [line] = st.lines.splice(i, 1); st.lines.unshift(reprice(line));
  } else {
    st.lines.unshift(reprice({ productId: p.id, name: p.name, unit: uomLabel(p, factor), factor, qty, bonus: 0, rate: priceOf(p, factor), discPct: 0, discount: 0 }));
    isNew = true;
  }
  renderLines();
  if (isNew && needsBatch(st.lines[0])) { editLine(0); return; }
  $root.find('.cart-line').first().addClass('bg-success-subtle');
  setTimeout(() => $root?.find('.cart-line').first().removeClass('bg-success-subtle'), 400);
  if (overStock(p)) {
    const subs = Catalog.substitutes(p).filter((x) => x.stock > 0).length;
    UI.toast(`Only ${stockShort(p, Math.max(0, available(p)))} of ${p.name} available${subs ? ` · ${subs} substitute(s) — tap the line` : ''}`, 'warning', 3500);
  }
}

function addByCode(code) {
  const p = Catalog.findByCode(code);
  if (p) { UI.beep(); addProduct(p); return true; }
  UI.toast(`No product found for "${code}"`, 'warning');
  return false;
}

function hideResults() { $root.find('.search-results').addClass('d-none').empty(); }

let results = [];
const doSearch = debounce(() => {
  if (!$root) return;
  const q = $root.find('.pos-q').val().trim();
  if (!q) return hideResults();
  results = Catalog.searchProducts(q, { limit: 25 });
  $root.find('.search-results').removeClass('d-none').html(results.length ? results.map((p, i) => {
    const offer = selling() ? offerText(Catalog.allSchemes(), p, party(), st.date) : '';
    return `<button class="list-row ${i === 0 ? 'selected' : ''}" data-i="${i}">
      <div class="main"><div class="title">${esc(p.name)} ${scheduleBadge(p)} ${offer ? `<span class="bonus-tag"><i class="bi bi-gift"></i>${esc(offer)}</span>` : ''}</div><div class="sub">${esc(productSub(p) || p.sku || p.barcode || '')}</div>
        ${selling() && p.trackStock !== false && p.stock <= 0 && Catalog.substitutes(p).some((x) => x.stock > 0) ? '<div class="sub text-primary"><i class="bi bi-arrow-left-right"></i> Out of stock — substitutes available</div>' : ''}</div>
      <div class="end"><div class="fw-semibold money">${fmtNum(priceOf(p, defaultFactor(p)))}<span class="small fw-normal">/${esc(uomLabel(p, defaultFactor(p)))}</span></div>${p.trackStock !== false ? `<div class="sub ${p.stock <= 0 ? 'text-danger' : ''}">stock ${stockShort(p, p.stock)}</div>` : ''}</div>
    </button>`;
  }).join('') : `<div class="p-3 text-body-secondary small">No products match "${esc(q)}".${Auth.can('product.edit') ? ' <a href="#" class="quick-add-link">Add new product</a>' : ''}</div>`);
}, 120);

async function editLine(i) {
  const l = st.lines[i];
  const p = Catalog.product(l.productId);
  const tracked = p && p.trackStock !== false;
  const allowExp = getSettings().allowExpiredSale;
  // Invoices: choose a batch or let FEFO decide. Purchases: batch number, expiry and manufacturing dates.
  const batchField = !tracked || isOrder() ? '' : isSale()
    ? `<div class="col-12"><label class="form-label">Batch</label><select name="batchId" class="form-select">
        <option value="">Automatic — earliest expiry first (FEFO)</option>
        ${Catalog.batches(p.id).filter((b) => b.qty > 0).map((b) => { const ex = expiryState(b.expiry) === 'expired';
          return `<option value="${esc(b.id)}" ${l.batchId === b.id ? 'selected' : ''} ${ex && !allowExp ? 'disabled' : ''}>${esc(b.batchNo)} · ${b.expiry ? 'exp ' + esc(fmtExpiry(b.expiry)) : 'no expiry'} · ${fmtQty(b.qty)} ${esc(p.unit)}${ex ? ' · EXPIRED' : ''}</option>`; }).join('')}
      </select></div>`
    : `<div class="col-4"><label class="form-label">Batch no.</label><input name="batchNo" class="form-control" maxlength="40" value="${esc(l.batchNo || '')}" placeholder="auto"></div>
       <div class="col-4"><label class="form-label">Expiry${p.hasExpiry !== false ? ' *' : ''}</label><input type="date" name="expiry" class="form-control" value="${esc(l.expiry || '')}"></div>
       <div class="col-4"><label class="form-label">Mfg date</label><input type="date" name="mfgDate" class="form-control" value="${esc(l.mfgDate || '')}" max="${today()}"></div>`;
  const pk = packOf(p);
  const unitField = p && pk > 1 ? `<div class="col-12"><label class="form-label">Unit</label><select name="factor" class="form-select">
      <option value="${pk}" ${factorOf(l) === pk ? 'selected' : ''}>${esc(p.packUnit || 'pack')} of ${fmtQty(pk)} ${esc(p.unit)} — ${fmtNum(priceOf(p, pk))}</option>
      <option value="1" ${factorOf(l) === 1 ? 'selected' : ''}>Single ${esc(p.unit)} — ${fmtNum(priceOf(p, 1))}</option></select></div>` : '';
  const subs = selling() && p ? Catalog.substitutes(p) : [];
  const subsField = subs.length ? `<div class="col-12"><div class="small fw-semibold mt-2 mb-1">Substitutes (same generic)</div><div class="list-card">${subs.slice(0, 6).map((x) => `
      <button type="button" class="list-row btn-sub" data-id="${esc(x.id)}"><div class="main"><div class="title">${esc(x.name)}</div><div class="sub">${esc(productSub(x))}</div></div>
      <div class="end"><div class="money">${fmtNum(priceOf(x, defaultFactor(x)))}</div><div class="sub ${x.stock > 0 ? '' : 'text-danger'}">${x.trackStock === false ? '' : `stock ${stockShort(x, x.stock)}`}</div></div></button>`).join('')}</div></div>` : '';
  let swapTo = null; let resetScheme = false; let touched = false;
  const r = await UI.formModal({
    title: l.name, submitLabel: 'Update',
    body: `<div class="row g-2">${unitField}${batchField}
      <div class="col-4"><label class="form-label">Quantity</label><input name="qty" class="form-control form-control-lg" inputmode="decimal" value="${l.qty}"></div>
      <div class="col-4"><label class="form-label">Bonus (free)</label><input name="bonus" class="form-control form-control-lg" inputmode="decimal" value="${l.bonus || ''}" placeholder="0"></div>
      <div class="col-4"><label class="form-label">${isBuy() ? 'Cost rate' : st.priceMode === 'retail' ? 'MRP rate' : 'TP rate'}</label><input name="rate" class="form-control form-control-lg" inputmode="decimal" value="${l.rate}"></div>
      <div class="col-6"><label class="form-label">Discount %</label><input name="discPct" class="form-control" inputmode="decimal" value="${l.discPct || ''}" placeholder="0"></div>
      <div class="col-6"><label class="form-label">Or discount amount</label><input name="discount" class="form-control" inputmode="decimal" value="${l.discPct ? '' : l.discount || ''}" placeholder="${l.discPct ? fmtNum(l.discount) : '0'}"></div>
      ${selling() ? `<div class="col-12 d-flex justify-content-between align-items-center small text-body-secondary"><span>${l.manual ? 'Bonus and discount were set by hand.' : l.schemeName ? `Scheme applied: <b>${esc(l.schemeName)}</b>` : 'Bonus and discount follow active schemes.'}</span>${l.manual ? '<button type="button" class="btn btn-sm btn-outline-secondary btn-reset-scheme">Use schemes again</button>' : ''}</div>` : ''}
      ${p ? `<div class="col-12 small text-body-secondary">${[p.activeIngredient, p.strength].filter(Boolean).map(esc).join(' ')}${p.activeIngredient ? ' · ' : ''}MRP ${fmtNum(retailPrice(p, factorOf(l)))} · TP ${fmtNum(tradePrice(p, factorOf(l)))}${Auth.can('reports.profit') ? ` · Cost ${fmtNum((p.purchasePrice || 0) * factorOf(l))}` : ''}/${esc(l.unit)}${p.trackStock !== false ? ` · Stock ${stockText(p)}` : ''}${p.rack ? ` · Rack ${esc(p.rack)}` : ''}</div>` : ''}
      ${subsField}
      <div class="col-12"><button type="button" class="btn btn-outline-danger w-100 btn-remove-line"><i class="bi bi-trash me-1"></i>Remove item</button></div></div>`,
    onShown: ($m) => {
      const close = () => $m.find('[data-bs-dismiss=modal]').first().trigger('click');
      $m.find(needsBatch(l) ? '[name=batchNo]' : '[name=qty]').trigger('select');
      $m.find('.btn-remove-line').on('click', () => { st.lines.splice(i, 1); renderLines(); close(); });
      $m.on('input', '[name=bonus], [name=discPct], [name=discount]', () => { touched = true; });
      $m.on('input', '[name=discount]', () => $m.find('[name=discPct]').val(''));
      $m.find('[name=factor]').on('change', function () { $m.find('[name=rate]').val(priceOf(p, Number(this.value))); });
      $m.find('.btn-reset-scheme').on('click', () => { resetScheme = true; close(); });
      $m.find('.btn-sub').on('click', function () { swapTo = Catalog.product(this.dataset.id); close(); });
    },
    onSubmit: (v) => {
      const qty = round3(num(v.qty)); const rate = round2(num(v.rate)); const bonus = round3(num(v.bonus)); const discPct = num(v.discPct);
      const discount = discPct > 0 ? round2(qty * rate * discPct / 100) : round2(num(v.discount));
      if (!(qty > 0)) throw new AppError('Quantity must be greater than zero.');
      if (rate < 0 || bonus < 0) throw new AppError('Rate and bonus cannot be negative.');
      if (discPct < 0 || discPct > 100 || discount < 0 || discount > qty * rate + 0.001) throw new AppError('Discount must be between 0 and the line amount.');
      const out = { qty, rate, bonus, discPct, discount };
      if (selling() && touched) Object.assign(out, { manual: true, schemeId: '', schemeName: '' });
      const factor = v.factor ? Number(v.factor) : factorOf(l);
      if (p && factor !== factorOf(l)) Object.assign(out, { factor, unit: uomLabel(p, factor) });
      if (tracked && isSale()) {
        out.batchId = v.batchId || null;
        const b = out.batchId && Catalog.batches(p.id).find((x) => x.id === out.batchId);
        if (b && (qty + bonus) * factor > b.qty && !getSettings().allowNegativeStock) throw new AppError(`Batch ${b.batchNo} has only ${fmtQty(b.qty)} ${p.unit}.`);
      } else if (tracked && isBuy()) {
        if (p.hasExpiry !== false && !v.expiry) throw new AppError('Enter the expiry date printed on the pack.');
        if (v.expiry && v.mfgDate && v.mfgDate > v.expiry) throw new AppError('Manufacturing date must be before the expiry date.');
        if (v.expiry && expiryState(v.expiry) === 'expired') UI.toast('Warning: this batch is already expired.', 'warning', 4000);
        Object.assign(out, { batchNo: (v.batchNo || '').trim(), expiry: v.expiry || '', mfgDate: v.mfgDate || '' });
      }
      return out;
    },
  });
  if (!$root || st.lines[i] !== l) return;
  if (r) { Object.assign(l, r); if (!l.manual) reprice(l); renderLines(); }
  if (resetScheme) { l.manual = false; reprice(l); renderLines(); }
  // Replace the line with a substitute, keeping the quantity in single units.
  if (swapTo) {
    const f = packOf(swapTo) === factorOf(l) ? factorOf(l) : defaultFactor(swapTo);
    st.lines[i] = reprice({ productId: swapTo.id, name: swapTo.name, unit: uomLabel(swapTo, f), factor: f, qty: Math.max(1, Math.round((l.qty * factorOf(l)) / f)), bonus: 0, rate: priceOf(swapTo, f), discPct: 0, discount: 0 });
    renderLines();
    UI.toast(`Replaced with ${swapTo.name}`, 'success', 1500);
  }
}

// Selecting a party applies its salesman, discount and schemes.
function setParty(p) {
  st.partyId = p?.id || null; st.partyName = p?.name || '';
  if (selling()) {
    credit = null;
    if (p?.salesmanId) st.salesmanId = p.salesmanId;
    $root.find('.f-salesman').val(st.salesmanId || '');
    st.lines.forEach(reprice);
    loadCredit();
    renderGrid();
  }
  renderLines();
}
async function choosePartyFn() {
  const kind = selling() ? 'customers' : 'suppliers';
  const p = await partyPicker(kind, { noneLabel: isSale() ? 'Counter sale (cash)' : isBuy() ? 'No supplier (cash purchase)' : null });
  if (p === undefined || !$root) return;
  setParty(p);
}

// Loads the products of this pharmacy's most recent invoice at today's prices.
async function repeatLast() {
  if (!st.partyId) return UI.toast('Select the pharmacy first', 'warning');
  const last = (await idb.getAllByIndex('sales', 'customerId', st.partyId)).filter((s) => s.status !== 'void').sort((a, b) => b.createdAt.localeCompare(a.createdAt))[0];
  if (!last) return UI.toast('No earlier invoice for this pharmacy', 'info');
  const items = (await idb.getAllByIndex('saleItems', 'saleId', last.id)).sort((a, b) => b.line - a.line);
  let n = 0;
  for (const it of items) {
    const p = Catalog.product(it.productId);
    if (!p?.active || st.lines.some((l) => l.productId === p.id)) continue;
    addProduct(p, it.qty, it.factor || 1); n++;
  }
  UI.toast(`${n} product(s) copied from ${last.number} (${fmtDate(last.date)})`);
}

async function loadPayAccounts() {
  payAccounts = (await idb.getAll('accounts')).filter((a) => ['cash', 'bank'].includes(a.type) && a.active).sort((a, b) => (a.id === 'cash' ? -1 : b.id === 'cash' ? 1 : a.name.localeCompare(b.name)));
}

function finishDraft() {
  localStorage.removeItem(draftKey());
  const salesmanId = isOrder() ? st.salesmanId : '';
  const wasEdit = !!st.editId; const mode = st.mode;
  st = { ...fresh(mode), salesmanId };
  credit = null;
  return wasEdit;
}
async function resetScreen() {
  if (isOrder()) reserved = await Dist.reservedUnits();
  if (!$root) return;
  $root.html(layout()); renderLines(); renderHoldCount(); renderGrid();
}

// ---------- order booking ----------
async function bookOrder() {
  if (!st.partyId) { UI.toast('Select the pharmacy for this order', 'warning'); return choosePartyFn(); }
  const t = Posting.previewDoc(st.lines, 0, 0);
  if (!t) return UI.toast('Please fix invalid quantities or rates.', 'warning');
  const v = violations(totals().total);
  const short = st.lines.filter((l) => overStock(Catalog.product(l.productId)));
  const input = () => ({ id: st.id, editId: st.editId, date: st.date, customerId: st.partyId, salesmanId: st.salesmanId, items: st.lines, taxRate: taxRate(), advRate: advRate() });
  const doc = await UI.formModal({
    title: st.editId ? 'Update order' : 'Book order', submitLabel: 'Save order',
    body: `<div class="text-center mb-3"><div class="small text-body-secondary">${esc(st.partyName)}</div><div class="checkout-total money f-total"></div><div class="small text-body-secondary">${st.lines.length} item(s)${t.bonusTotal ? ` · ${fmtQty(t.bonusTotal)} bonus` : ''}</div></div>
      ${v.length ? `<div class="alert alert-warning small py-2"><b>Credit check:</b> ${v.map((x) => esc(x.msg)).join(' ')} The order is saved, but invoicing it may need approval.</div>` : ''}
      ${short.length ? `<div class="alert alert-warning small py-2">Not enough stock for ${short.map((l) => esc(l.name)).join(', ')}. The invoice will supply what is available.</div>` : ''}
      <div class="row g-2">
        <div class="col-6"><label class="form-label">Bill discount</label><input name="discount" class="form-control" inputmode="decimal" value="${st.discount || ''}" placeholder="0"></div>
        <div class="col-6"><label class="form-label">Delivery date</label><input type="date" name="deliveryDate" class="form-control" value="${esc(st.deliveryDate || addDays(today(), 1))}" min="${today()}"></div>
        <div class="col-12"><label class="form-label">Note for the office</label><input name="note" class="form-control" value="${esc(st.note)}"></div>
      </div>`,
    onShown: ($m) => {
      const upd = () => { const c = Posting.previewDoc(st.lines, num($m.find('[name=discount]').val()), taxRate(), advRate()); $m.find('.f-total').text(c ? `${cur()} ${fmtNum(c.total)}` : '—'); };
      $m.on('input', '[name=discount]', upd); upd();
    },
    onSubmit: async (f) => {
      Object.assign(st, { discount: num(f.discount), deliveryDate: f.deliveryDate, note: f.note });
      return (await Dist.saveOrder({ ...input(), discount: st.discount, deliveryDate: f.deliveryDate, note: f.note })).doc;
    },
  });
  if (!doc || !$root) return;
  if (finishDraft()) { location.hash = `#/orders/${doc.id}`; UI.toast(`${doc.number} updated`); return; }
  await resetScreen();
  const m = UI.modal({
    title: 'Order booked', fullscreenMobile: false, scrollable: false,
    body: `<div class="text-center"><i class="bi bi-check-circle-fill text-success display-5"></i><div class="h5 mt-2 mb-0">${esc(doc.number)}</div><div class="text-body-secondary">${esc(doc.customerName)} · ${cur()} ${fmtNum(doc.total)}</div></div>`,
    footer: `<button class="btn btn-outline-success btn-wa"><i class="bi bi-whatsapp me-1"></i>Send</button><a class="btn btn-outline-secondary" href="#/orders/${encodeURIComponent(doc.id)}">View</a><a class="btn btn-outline-secondary" href="#/route">Route</a><button class="btn btn-primary flex-grow-1" data-bs-dismiss="modal">Next order</button>`,
  });
  m.$el.find('.btn-wa').on('click', async () => { m.close(); await m.closed; await WA.shareOrder(doc); });
  m.$el.find('a').on('click', () => m.close());
}

// ---------- checkout (invoice & purchase) ----------
async function checkout() {
  if (!st.lines.length) return;
  if (isOrder()) return bookOrder();
  if (!Posting.previewDoc(st.lines, 0, 0)) { UI.toast('Please fix invalid quantities or rates.', 'warning'); return; }
  const missing = st.lines.findIndex(needsBatch);
  if (missing >= 0) { UI.toast(`Enter batch & expiry for ${st.lines[missing].name}`, 'warning'); editLine(missing); return; }
  const sale = isSale();
  const s = getSettings();
  const canDate = Auth.can(sale ? 'sale.edit' : 'purchase.manage');
  const lastAcc = pref.get('payAccount', 'cash');
  if (sale) await loadCredit();
  const scheds = new Set(st.lines.map((l) => Catalog.product(l.productId)?.schedule || 'otc'));
  const needRx = sale && (scheds.has('controlled') && s.rx.requireForControlled);
  const askRx = sale && (needRx || (s.rx.askForRx && (scheds.has('rx') || scheds.has('controlled'))) || !!(st.rx?.patient || st.rx?.doctor));
  const rx = st.rx || {};
  const rxBlock = askRx ? `<div class="border rounded p-2 mb-2 ${needRx ? 'border-danger' : ''}">
      <div class="small fw-semibold mb-1"><i class="bi bi-file-medical me-1"></i>Controlled / prescription details ${needRx ? '<span class="text-danger">— required</span>' : '<span class="fw-normal text-body-secondary">(optional)</span>'}</div>
      <div class="row g-2">
        <div class="col-6"><input name="rxPatient" class="form-control form-control-sm" placeholder="Patient / receiver${needRx ? ' *' : ''}" maxlength="100" value="${esc(rx.patient || '')}"></div>
        <div class="col-6"><input name="rxDoctor" class="form-control form-control-sm" placeholder="Doctor / pharmacist${needRx ? ' *' : ''}" maxlength="100" value="${esc(rx.doctor || '')}"></div>
        <div class="col-12"><input name="rxNo" class="form-control form-control-sm" placeholder="Reference no." maxlength="60" value="${esc(rx.rxNo || '')}"></div>
      </div></div>` : '';
  const dueDefault = () => { const d = creditDaysFor(party()); return d > 0 ? addDays(st.date, d) : ''; };
  const delivery = st.delivery?.status || 'pending';
  const m = UI.modal({
    title: sale ? 'Checkout' : 'Save purchase', static: true,
    body: `<form class="checkout" autocomplete="off">
      <div class="text-center mb-2"><div class="small text-body-secondary">Net payable</div><div class="checkout-total money co-total"></div><div class="small text-body-secondary co-breakdown"></div></div>
      <button type="button" class="btn btn-light w-100 mb-3 text-start co-party"><i class="bi bi-${sale ? 'hospital' : 'building'} me-2"></i><span></span><i class="bi bi-chevron-right float-end"></i></button>
      <div class="co-credit"></div>
      <div class="row g-2 mb-2">
        <div class="col-6"><label class="form-label">Bill discount</label><div class="input-group"><input name="discount" class="form-control" inputmode="decimal" value="${st.discount || ''}" placeholder="0"><button type="button" class="btn btn-outline-secondary co-pct" title="Discount as percent">%</button></div></div>
        <div class="col-6"><label class="form-label">${sale ? 'Receive into' : 'Pay from'}</label><select name="account" class="form-select">${UI.options(payAccounts, st.payAccount || lastAcc)}</select></div>
        ${!sale ? `<div class="col-6"><label class="form-label">Sales tax % <span class="fw-normal">(on this invoice)</span></label><input name="taxRate" class="form-control" inputmode="decimal" value="${st.taxRate || ''}" placeholder="0"></div>
        <div class="col-6"><label class="form-label">Company invoice no.</label><input name="refNo" class="form-control" value="${esc(st.refNo)}"></div>` : ''}
      </div>
      <label class="form-label">${sale ? 'Amount received now' : 'Amount paid now'}</label>
      <input name="tendered" class="form-control form-control-lg mb-2 money" inputmode="decimal" placeholder="0">
      <div class="d-flex flex-wrap gap-2 pay-quick mb-2"></div>
      <div class="alert py-2 mb-2 co-result"></div>
      ${sale ? `<div class="row g-2 mb-2">
        <div class="col-6 co-due d-none"><label class="form-label">Due date</label><input type="date" name="dueDate" class="form-control" value="${esc(st.dueDate || dueDefault())}" min="${esc(st.date)}"></div>
        <div class="col-6"><label class="form-label">Delivery</label><select name="delivery" class="form-select">
          <option value="pending" ${delivery === 'pending' ? 'selected' : ''}>Send on load sheet</option><option value="delivered" ${delivery === 'delivered' ? 'selected' : ''}>Handed over now</option>
          ${delivery === 'dispatched' ? '<option value="dispatched" selected>Already on the way</option>' : ''}</select></div></div>` : ''}
      ${rxBlock}
      <div class="row g-2">
        ${canDate ? `<div class="col-6"><label class="form-label">Date</label><input type="date" name="date" class="form-control" value="${esc(st.date)}" max="${today()}"></div>` : ''}
        <div class="${canDate ? 'col-6' : 'col-12'}"><label class="form-label">Note</label><input name="note" class="form-control" value="${esc(st.note)}"></div>
      </div>
      ${sale ? `<div class="form-check form-switch mt-3"><input class="form-check-input" type="checkbox" id="co-print" ${s.printer.autoPrint ? 'checked' : ''}><label class="form-check-label" for="co-print">Print invoice</label></div>` : ''}
      <div class="alert alert-danger py-2 small d-none co-error mt-2 mb-0"></div>
    </form>`,
    footer: `<button class="btn btn-light" data-bs-dismiss="modal">Back</button><button class="btn btn-primary btn-lg flex-grow-1 co-complete"><i class="bi bi-check2-circle me-1"></i>${MODE[st.mode].save}</button>`,
  });
  const $m = m.$el;
  let tenderedTouched = st.tendered !== null && !!st.editId;
  const calc = () => Posting.previewDoc(st.lines, num($m.find('[name=discount]').val()), sale ? taxRate() : num($m.find('[name=taxRate]').val()), advRate());
  const update = () => {
    const c = calc();
    $m.find('.co-party span').text(st.partyName || (sale ? 'Counter sale (cash)' : 'No supplier (cash purchase)'));
    if (!c) { $m.find('.co-total').text('—'); $m.find('.co-result').attr('class', 'alert alert-danger py-2 mb-2 co-result').text('Discount cannot exceed the subtotal.'); $m.find('.co-complete').prop('disabled', true); return; }
    $m.find('.co-total').text(`${cur()} ${fmtNum(c.total)}`);
    $m.find('.co-breakdown').text(`Goods ${fmtNum(c.subtotal)}${c.discount ? ` − discount ${fmtNum(c.discount)}` : ''}${c.tax ? ` + sales tax ${fmtNum(c.tax)}` : ''}${c.advTax ? ` + 236H ${fmtNum(c.advTax)}` : ''}`);
    const $tin = $m.find('[name=tendered]');
    // Distribution default: pharmacies buy on credit, everything else is paid in full.
    if (!tenderedTouched) $tin.val(sale && st.partyId ? (st.tendered ?? '') : c.total);
    const tendered = num($tin.val());
    const diff = round2(tendered - c.total);
    let cls = 'success'; let msg;
    if (diff >= 0) msg = sale ? `Change: <b>${cur()} ${fmtNum(diff)}</b>` : (diff > 0 ? '<b>Paid amount exceeds total</b>' : 'Fully paid');
    else if (st.partyId) { cls = 'warning'; msg = `${sale ? 'On credit' : 'Payable'}: <b>${cur()} ${fmtNum(-diff)}</b> (added to ${sale ? 'pharmacy' : 'company'} account)`; }
    else { cls = 'danger'; msg = `Short by ${cur()} ${fmtNum(-diff)}. Select a ${sale ? 'pharmacy' : 'supplier'} for credit.`; }
    if (!sale && diff > 0) cls = 'danger';
    $m.find('.co-result').attr('class', `alert alert-${cls} py-2 mb-2 co-result`).html(msg);
    $m.find('.co-complete').prop('disabled', cls === 'danger');
    $m.find('.co-due').toggleClass('d-none', !(sale && st.partyId && diff < 0));
    const quick = new Set([c.total]);
    if (sale) [100, 500, 1000, 5000].forEach((u) => { const v = Math.ceil(c.total / u) * u; if (v > c.total && quick.size < 4) quick.add(v); });
    $m.find('.pay-quick').html((st.partyId ? `<button type="button" class="btn btn-outline-primary" data-v="0">${sale ? 'Full credit' : 'Unpaid'}</button>` : '')
      + [...quick].map((v, i) => `<button type="button" class="btn btn-outline-primary" data-v="${v}">${i === 0 ? 'Exact' : fmtNum(v)}</button>`).join(''));
    // Credit control
    if (sale) {
      const found = creditViolations(credit && credit.party.id === st.partyId ? credit : null, Math.max(0, -diff), { lines: c.lines, date: st.date });
      const blocking = found.filter((x) => s.credit.mode === 'block' || x.code === 'discount');
      const reason = $m.find('[name=override]').val() || '';
      $m.find('.co-credit').html(found.length ? `<div class="alert ${blocking.length ? 'alert-danger' : 'alert-warning'} py-2 small">
          <b><i class="bi bi-shield-exclamation me-1"></i>${blocking.length ? 'Credit control blocks this invoice' : 'Credit warning'}</b><ul class="mb-0 ps-3">${found.map((x) => `<li>${esc(x.msg)}</li>`).join('')}</ul>
          ${blocking.length ? (Auth.can('credit.override') ? `<input name="override" class="form-control form-control-sm mt-2" placeholder="Manager override: type the reason" maxlength="200" value="${esc(reason)}">` : '<div class="mt-1">Take payment, or ask a manager to approve.</div>') : ''}</div>` : '');
      if (blocking.length && !reason.trim()) $m.find('.co-complete').prop('disabled', true);
    }
  };
  $m.on('input', '[name=discount], [name=taxRate]', update);
  $m.on('input', '[name=override]', function () { const blocked = !this.value.trim(); $m.find('.co-complete').prop('disabled', blocked); });
  $m.on('input', '[name=tendered]', () => { tenderedTouched = true; update(); });
  $m.on('click', '.pay-quick [data-v]', function () { tenderedTouched = true; $m.find('[name=tendered]').val(this.dataset.v); update(); });
  $m.on('click', '.co-pct', () => {
    const base = Posting.previewDoc(st.lines, 0, 0)?.subtotal || 0;
    const pct = prompt('Discount percent (%)', '');
    if (pct !== null && num(pct) >= 0 && num(pct) <= 100) { $m.find('[name=discount]').val(round2(base * num(pct) / 100)); update(); }
  });
  $m.on('click', '.co-party', async () => {
    m.bs.hide(); await new Promise((r) => $m.one('hidden.bs.modal', r));
    await choosePartyFn();
    if (sale) { await loadCredit(); $m.find('[name=dueDate]').val(dueDefault()); }
    m.bs.show(); tenderedTouched = false; update();
  });
  // Our modal helper removes the element on hide; keep it alive while choosing a party.
  $m.off('hidden.bs.modal');
  let finished = false;
  const closeAll = () => { finished = true; m.bs.hide(); $m.one('hidden.bs.modal', () => { m.bs.dispose(); $m.remove(); }); };
  $m.find('[data-bs-dismiss=modal]').on('click', (e) => { e.preventDefault(); closeAll(); });
  $m.on('keydown', (e) => { if (e.key === 'Escape') { e.preventDefault(); closeAll(); } });
  $m.find('form').on('submit', (e) => { e.preventDefault(); $m.find('.co-complete').not(':disabled').trigger('click'); });
  $m.on('shown.bs.modal', () => { if (!finished) $m.find('[name=tendered]').trigger('select'); });

  let busy = false;
  $m.find('.co-complete').on('click', async function () {
    if (busy) return; busy = true;
    const label = $(this).html();
    const $b = $(this).prop('disabled', true).html('<span class="spinner-border spinner-border-sm me-2"></span>Saving…');
    $m.find('.co-error').addClass('d-none');
    try {
      const account = $m.find('[name=account]').val();
      pref.set('payAccount', account);
      st.discount = num($m.find('[name=discount]').val());
      st.note = $m.find('[name=note]').val() || '';
      if (canDate) st.date = $m.find('[name=date]').val() || today();
      if (!sale) { st.refNo = $m.find('[name=refNo]').val() || ''; st.taxRate = num($m.find('[name=taxRate]').val()); }
      if (sale) st.dueDate = $m.find('[name=dueDate]').val() || '';
      if (askRx) {
        st.rx = { patient: ($m.find('[name=rxPatient]').val() || '').trim(), doctor: ($m.find('[name=rxDoctor]').val() || '').trim(), rxNo: ($m.find('[name=rxNo]').val() || '').trim() };
        if (needRx && (!st.rx.patient || !st.rx.doctor)) throw new AppError('Enter the receiver and doctor for the controlled drug(s).');
      }
      const deliveryStatus = $m.find('[name=delivery]').val();
      const input = {
        id: st.id, editId: st.editId, date: st.date, items: st.lines, discount: st.discount, taxRate: taxRate(), advRate: advRate(),
        tendered: num($m.find('[name=tendered]').val()), paymentAccountId: account, note: st.note, refNo: st.refNo,
        customerId: sale ? st.partyId : undefined, supplierId: sale ? undefined : st.partyId, dueDate: sale ? st.dueDate : undefined,
        salesmanId: sale ? st.salesmanId : undefined, rx: sale ? st.rx : undefined, overrideReason: $m.find('[name=override]').val() || '',
        delivery: sale ? (st.delivery && st.delivery.status === deliveryStatus ? st.delivery : { status: st.partyId ? deliveryStatus : 'delivered' }) : undefined,
      };
      const { doc, duplicate } = sale ? await Posting.saveSale(input) : await Posting.savePurchase(input);
      const doPrint = sale && $m.find('#co-print').prop('checked');
      closeAll();
      if (finishDraft()) { location.hash = `#/${sale ? 'sales' : 'purchases'}/${doc.id}`; UI.toast(`${doc.number} updated`); return; }
      await resetScreen();
      UI.toast(duplicate ? `${doc.number} was already saved` : `${doc.number} saved — ${cur()} ${fmtNum(doc.total)}`);
      if (doPrint) await Printer.printDocument('sale', doc, { silentFail: true });
      afterSave(doc);
    } catch (err) {
      console.warn(err);
      $m.find('.co-error').text(err.message || String(err)).removeClass('d-none');
      $b.prop('disabled', false).html(label);
    } finally { busy = false; }
  });
  update();
}

function afterSave(doc) {
  const sale = isSale();
  const cust = sale && doc.customerId ? Catalog.party('customers', doc.customerId) : null;
  const waFirst = sale && getSettings().whatsapp.offerAfterSale && WA.partyPhone(cust);
  const m = UI.modal({
    title: sale ? 'Invoice saved' : 'Purchase saved', fullscreenMobile: false, scrollable: false,
    body: `<div class="text-center"><i class="bi bi-check-circle-fill text-success display-5"></i>
      <div class="h5 mt-2 mb-0">${esc(doc.number)}</div><div class="text-body-secondary">${cur()} ${fmtNum(doc.total)}</div>
      ${doc.change ? `<div class="alert alert-success mt-3 mb-0 py-2 fs-5">Change: <b>${cur()} ${fmtNum(doc.change)}</b></div>` : ''}
      ${doc.balance ? `<div class="alert alert-warning mt-3 mb-0 py-2">On credit: <b>${cur()} ${fmtNum(doc.balance)}</b>${doc.dueDate ? ` · due ${fmtDate(doc.dueDate)}` : ''}</div>` : ''}</div>`,
    footer: `${sale ? `<button class="btn ${waFirst ? 'btn-success' : 'btn-outline-success'} btn-wa"><i class="bi bi-whatsapp me-1"></i>WhatsApp</button>` : ''}
      <button class="btn btn-outline-secondary btn-print"><i class="bi bi-printer me-1"></i>Print</button>
      <a class="btn btn-outline-secondary" href="#/${sale ? 'sales' : 'purchases'}/${doc.id}"><i class="bi bi-eye me-1"></i>View</a>
      <button class="btn btn-primary flex-grow-1" data-bs-dismiss="modal">New ${MODE[st.mode].noun}</button>`,
  });
  m.$el.find('.btn-print').on('click', () => Printer.printDocument(sale ? 'sale' : 'purchase', doc));
  m.$el.find('.btn-wa').on('click', async () => { m.close(); await m.closed; await WA.shareSale(doc); });
  m.$el.find('a').on('click', () => m.close());
  m.closed.then(() => $root?.find('.pos-q').trigger('focus'));
}

// ---------- held drafts ----------
async function renderHoldCount() {
  if (isBuy()) return;
  const n = (await idb.getAll('holds')).filter((h) => (h.state.mode || 'sale') === st.mode).length;
  $root?.find('.holds-count').text(n || '');
}
async function holdDraft() {
  if (!st.lines.length) return UI.toast('Nothing to hold', 'warning');
  await Posting.saveHold({ id: uuid(), label: st.partyName || `Draft ${new Date().toLocaleTimeString()}`, state: { ...st }, total: totals().total });
  finishDraft();
  await resetScreen();
  UI.toast('Draft held');
}
async function showHolds() {
  const holds = (await idb.getAll('holds')).filter((h) => (h.state.mode || 'sale') === st.mode).sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  if (!holds.length) return UI.toast('No held drafts', 'info');
  const picked = await UI.pick({ title: 'Held drafts', search: async (q) => holds.filter((h) => h.label.toLowerCase().includes(q.toLowerCase())).map((h) => ({ id: h.id, title: h.label, subtitle: `${h.state.lines.length} item(s) · ${new Date(h.createdAt).toLocaleString()}`, right: fmtNum(h.total), value: h })) });
  if (!picked) return;
  if (st.lines.length && !await UI.confirmDialog('Replace what is on screen with the held draft? (Hold it first if you need it.)')) return;
  st = { ...fresh(st.mode), ...picked.value.state, id: uuid(), editId: null };
  // The resumed draft is now the active one; remove it from the held list so it cannot be resumed twice.
  await Posting.deleteHold(picked.id);
  credit = null;
  await resetScreen(); loadCredit();
}

// ---------- quick product add ----------
async function quickAdd(prefill = '') {
  if (!Auth.can('product.edit')) return UI.toast('You do not have permission to add products', 'warning');
  const { editProduct } = await import('./products.js');
  const p = await editProduct(null, /^\d{6,}$/.test(prefill) ? { barcode: prefill } : { name: prefill });
  if (p && $root) { addProduct(Catalog.product(p.id)); $root.find('.pos-q').val(''); hideResults(); }
}

// Opens an existing order or invoice for editing.
async function loadForEdit(mode, id) {
  const store = { sale: 'sales', order: 'orders', purchase: 'purchases' }[mode];
  const doc = await idb.get(store, id);
  if (!doc) throw new AppError('Document not found.');
  if (doc.status === 'void') throw new AppError('Voided documents cannot be edited.');
  if (mode === 'order' && !['pending', 'approved'].includes(doc.status)) throw new AppError(`This order is ${doc.status} and cannot be edited.`);
  const items = mode === 'order' ? doc.items : (await idb.getAllByIndex(mode === 'sale' ? 'saleItems' : 'purchaseItems', mode === 'sale' ? 'saleId' : 'purchaseId', doc.id)).sort((a, b) => a.line - b.line);
  return { ...fresh(mode), id: doc.id, editId: doc.id, editNumber: doc.number, date: doc.date, partyId: doc.customerId || doc.supplierId || null,
    partyName: doc.customerId ? doc.customerName : doc.supplierId ? doc.supplierName : '', salesmanId: doc.salesmanId || '', discount: doc.discount, note: doc.note || '', refNo: doc.refNo || '',
    tendered: mode === 'sale' ? doc.tendered : mode === 'purchase' ? doc.paid : null, taxRate: doc.taxRate || 0, advRate: doc.advRate || 0, payAccount: doc.paymentAccountId, dueDate: doc.dueDate || '',
    deliveryDate: doc.deliveryDate || '', delivery: mode === 'sale' ? doc.delivery : null, rx: doc.rx || null,
    // Saved lines open unchanged. Lines priced by schemes follow them again if the quantity changes;
    // bonus or discount given by hand stays as it was.
    lines: items.map((i) => ({ productId: i.productId, name: i.name, unit: i.unit, factor: i.factor || 1, qty: i.qty, bonus: i.bonus || 0, rate: i.rate, discPct: i.discPct || 0, discount: i.discount, schemeId: i.schemeId || '', schemeName: i.schemeName || '',
      manual: mode === 'order' ? !!i.manual : !!((i.bonus || i.discount) && !i.schemeId),
      ...(mode === 'sale' ? { batchId: i.pickedBatchId || null } : mode === 'purchase' ? { batchNo: i.batchNo || '', expiry: i.expiry || '', mfgDate: i.mfgDate || '' } : {}) })) };
}

// ---------- module ----------
export default {
  async render(el, { route, params, setTitle }) {
    const mode = route === 'purchase' ? 'purchase' : route === 'order' ? 'order' : 'sale';
    credit = null; browseCompany = null;
    await loadPayAccounts();
    if (params[0] === 'edit' && params[1]) {
      Auth.require({ sale: 'sale.edit', order: 'order.manage', purchase: 'purchase.manage' }[mode]);
      st = await loadForEdit(mode, params[1]);
      setTitle(`Edit ${st.editNumber}`);
    } else {
      st = fresh(mode);
      try { const d = JSON.parse(localStorage.getItem(draftKey(mode)) || 'null'); if (d && d.mode === mode && !d.editId) st = { ...st, ...d }; } catch { /* ignore */ }
      if (st.date !== today()) st.date = today();
    }
    reserved = mode === 'order' ? await Dist.reservedUnits(st.editId || '') : new Map();
    $root = $(el);
    $root.html(layout());
    if (params[0] === 'for' && params[1]) {
      const p = Catalog.party(mode === 'purchase' ? 'suppliers' : 'customers', params[1]);
      history.replaceState(null, '', `#/${MODE[mode].route}`);
      if (p) setParty(p);
    }
    if (st.partyId && !st.editId) st.lines.forEach(reprice);
    renderLines(); renderHoldCount(); renderGrid(); loadCredit();
    const $q = $root.find('.pos-q');
    if (window.matchMedia('(min-width: 992px)').matches) $q.trigger('focus');

    $root.on('input', '.pos-q', doSearch);
    $root.on('keydown', '.pos-q', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        const q = $q.val().trim();
        if (!q) return;
        const q2 = $root.find('.pos-q');
        const exact = Catalog.findByCode(q);
        if (exact) { addProduct(exact); UI.beep(); }
        else { const r = Catalog.searchProducts(q, { limit: 2 }); if (r.length) addProduct(r[0]); else { UI.toast(`No product found for "${q}"`, 'warning'); return; } }
        q2.val(''); hideResults();
      } else if (e.key === 'Escape') { $root.find('.pos-q').val(''); hideResults(); }
    });
    $root.on('click', '.search-results [data-i]', function () { addProduct(results[+this.dataset.i]); $root.find('.pos-q').val('').trigger('focus'); hideResults(); });
    $root.on('click', '.quick-add-link', (e) => { e.preventDefault(); quickAdd($root.find('.pos-q').val().trim()); });
    $(document).on('click.posres', (e) => { if ($root && !$(e.target).closest('.pos-search').length) hideResults(); });

    const lineAt = (node) => +$(node).closest('.cart-line').data('i');
    $root.on('click', '.btn-inc, .btn-dec', function () {
      const i = lineAt(this); const l = st.lines[i];
      const q = round3(l.qty + ($(this).hasClass('btn-inc') ? 1 : -1));
      if (q <= 0) st.lines.splice(i, 1); else { l.qty = q; reprice(l); }
      renderLines();
    });
    $root.on('change', '.qty-in', function () {
      const i = lineAt(this); const q = round3(num(this.value));
      if (q > 0) { st.lines[i].qty = q; reprice(st.lines[i]); } else st.lines.splice(i, 1);
      renderLines();
    });
    $root.on('focus', '.qty-in', function () { this.select(); });
    $root.on('click', '.btn-uom', function (e) {
      e.stopPropagation();
      const l = st.lines[lineAt(this)];
      const p = Catalog.product(l.productId);
      const factor = factorOf(l) > 1 ? 1 : packOf(p);
      Object.assign(l, { factor, unit: uomLabel(p, factor), rate: priceOf(p, factor), discPct: l.discPct, discount: 0, bonus: 0 });
      reprice(l); renderLines();
    });
    $root.on('click keydown', '.btn-line', function (e) { if ($(e.target).closest('.btn-uom').length || (e.type === 'keydown' && e.key !== 'Enter')) return; editLine(lineAt(this)); });
    $root.on('change', '.f-salesman', function () { st.salesmanId = this.value; persist(); loadCredit(); });
    $root.on('click', '.btn-pay', checkout);
    $root.on('click', '.btn-party', choosePartyFn);
    $root.on('click', '.btn-clear', async () => {
      if (st.editId) { if (await UI.confirmDialog('Discard changes to this document?')) history.back(); return; }
      if (st.lines.length && !await UI.confirmDialog('Clear all items?', { okLabel: 'Clear', okClass: 'btn-danger' })) return;
      finishDraft(); await resetScreen();
    });
    $root.on('click', '.btn-hold', holdDraft);
    $root.on('click', '.btn-holds', showHolds);
    $root.on('click', '.btn-last-order', repeatLast);
    $root.on('click', '.btn-price-mode', () => {
      st.priceMode = st.priceMode === 'retail' ? 'trade' : 'retail'; pref.set('priceMode', st.priceMode);
      st.lines.forEach((l) => { const p = Catalog.product(l.productId); if (p) { l.rate = priceOf(p, factorOf(l)); reprice(l); } });
      UI.toast(`Using ${st.priceMode === 'retail' ? 'retail (MRP)' : 'trade (TP)'} prices`, 'info'); renderLines(); renderGrid();
    });
    $root.on('click', '.btn-quick-add', () => quickAdd(''));
    $root.on('click', '.btn-scan', async () => { const code = await Scanner.scan(); if (code) addByCode(code); });
    $root.on('click', '.btn-scan-cont', () => Scanner.scan({ continuous: true, title: 'Continuous scan', onCode: addByCode }));
    $root.on('click', '.btn-browse', () => { $root.find('.pos').addClass('show-browse'); renderGrid(); });
    $root.on('click', '.btn-close-browse', () => $root.find('.pos').removeClass('show-browse'));
    $root.on('input', '.browse-q', debounce(() => $root && renderGrid(), 150));
    $root.on('click', '.company-chips [data-co]', function () { browseCompany = this.dataset.co || null; renderGrid(); });
    $root.on('click', '.product-tile', function () {
      addProduct(Catalog.product(this.dataset.id));
      if (!window.matchMedia('(min-width: 992px)').matches) UI.toast('Added', 'success', 800);
    });
    detachWedge = Scanner.attachWedge(addByCode);
  },
  destroy() {
    detachWedge?.(); detachWedge = null;
    $(document).off('click.posres');
    $root?.off(); $root = null;
  },
};
