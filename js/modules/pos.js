// Fast POS screen used for both sales (#/pos) and purchases (#/purchase/new). Edit: #/pos/edit/:id, #/purchase/edit/:id
import * as idb from '../db/idb.js';
import * as UI from '../core/ui.js';
import { esc, fmtNum, fmtQty, uuid, round2, round3, num, debounce, today, AppError } from '../core/utils.js';
import { getSettings, pref } from '../core/settings.js';
import * as Auth from '../services/auth.js';
import * as Catalog from '../services/catalog.js';
import * as Posting from '../services/posting.js';
import * as Printer from '../printer/printer.js';
import * as Scanner from '../scanner/scanner.js';
import { partyPicker } from './parties.js';
import { expiryBadge, expiryState, fmtExpiry, stockText, productSub, scheduleBadge } from '../core/views.js';
import * as WA from '../services/whatsapp.js';

const $ = window.jQuery;
let st; let $root; let detachWedge = null; let payAccounts = [];

const isSale = () => st.mode === 'sale';
const draftKey = () => 'pos.draft.' + st.mode;
const cur = () => getSettings().currency;

function fresh(mode) {
  return { mode, id: uuid(), editId: null, date: today(), partyId: null, partyName: '', lines: [], discount: 0, note: '', refNo: '', tendered: null, priceMode: pref.get('priceMode', 'retail') };
}
function persist() { if (!st.editId) localStorage.setItem(draftKey(), JSON.stringify(st)); }
function taxRate() {
  if (!isSale()) return 0;
  if (st.editId) return st.taxRate || 0;
  const s = getSettings(); return s.taxEnabled ? num(s.taxRate) : 0;
}
const needsBatch = (l) => { const p = Catalog.product(l.productId); return !isSale() && p && p.trackStock !== false && p.hasExpiry !== false && !l.expiry; };
function addDays(n) { const d = new Date(); d.setDate(d.getDate() + n); return new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 10); }

// Batch info shown under a cart line.
function batchInfo(l, p) {
  if (!p || p.trackStock === false) return '';
  if (!isSale()) {
    if (!l.expiry && !l.batchNo) return p.hasExpiry !== false ? ' · <span class="text-danger fw-semibold">enter batch &amp; expiry</span>' : '';
    return ` · batch ${esc(l.batchNo || 'auto')} ${l.expiry ? expiryBadge(l.expiry, { short: true }) : ''}`;
  }
  const b = l.batchId ? Catalog.batches(p.id).find((x) => x.id === l.batchId) : Catalog.nextBatch(p.id, getSettings().allowExpiredSale);
  if (!b) return '';
  return ` · ${l.batchId ? '<i class="bi bi-pin-angle" title="Batch chosen manually"></i> ' : ''}${esc(b.batchNo)} ${expiryBadge(b.expiry, { short: true })}`;
}

function totals() {
  return Posting.previewDoc(st.lines, st.discount, taxRate()) || { subtotal: 0, discount: 0, tax: 0, total: 0, qtyTotal: 0, lines: [] };
}

// ---------- rendering ----------
function layout() {
  const sale = isSale();
  return `<div class="pos">
    <div class="pos-left">
      <div class="d-flex gap-2 mb-2">
        <input type="search" class="form-control browse-q" placeholder="Filter products…" autocomplete="off">
        <button class="btn btn-light d-lg-none btn-close-browse" aria-label="Close"><i class="bi bi-x-lg"></i></button>
      </div>
      <div class="chips mb-2 cat-chips"></div>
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
        <button class="btn btn-light btn-party text-truncate"><i class="bi bi-person me-1"></i><span class="party-name"></span></button>
        ${sale ? `<button class="btn btn-light flex-grow-0 btn-holds" title="Held sales"><i class="bi bi-pause-circle"></i> <span class="badge text-bg-secondary holds-count"></span></button>` : ''}
        <div class="dropdown flex-grow-0">
          <button class="btn btn-light" data-bs-toggle="dropdown" aria-label="More options"><i class="bi bi-three-dots-vertical"></i></button>
          <ul class="dropdown-menu dropdown-menu-end">
            ${sale ? `<li><button class="dropdown-item btn-hold"><i class="bi bi-pause-circle me-2"></i>Hold this sale</button></li>
            <li><button class="dropdown-item btn-price-mode"><i class="bi bi-tags me-2"></i>Use <span class="pm-label"></span> prices</button></li>` : ''}
            <li><button class="dropdown-item btn-scan-cont"><i class="bi bi-upc-scan me-2"></i>Continuous scan</button></li>
            <li><button class="dropdown-item btn-quick-add"><i class="bi bi-plus-square me-2"></i>Add new product</button></li>
            <li><hr class="dropdown-divider"></li>
            <li><button class="dropdown-item text-danger btn-clear"><i class="bi bi-trash me-2"></i>${st.editId ? 'Cancel editing' : 'Clear cart'}</button></li>
          </ul>
        </div>
      </div>
      ${st.editId ? `<div class="alert alert-warning rounded-0 m-0 py-1 px-3 small"><i class="bi bi-pencil me-1"></i>Editing ${esc(st.editNumber)}</div>` : ''}
      <div class="pos-lines"></div>
      <div class="pos-footer">
        <div class="d-flex justify-content-between small text-body-secondary footer-sub"></div>
        <div class="d-flex align-items-center gap-2 mt-1">
          <div class="flex-grow-1"><div class="small text-body-secondary">Total</div><div class="total money"></div></div>
          <button class="btn btn-primary btn-pay"><i class="bi bi-${sale ? 'cash-coin' : 'bag-check'} me-1"></i>${sale ? 'Pay' : 'Save'}</button>
        </div>
      </div>
    </div>
  </div>`;
}

function renderLines() {
  const s = getSettings();
  const $l = $root.find('.pos-lines');
  if (!st.lines.length) {
    $l.html(UI.emptyState(isSale() ? 'Cart is empty. Search, scan or browse to add products.' : 'No products yet. Search or scan to add purchased items.', 'cart'));
  } else {
    $l.html(st.lines.map((l, i) => {
      const p = Catalog.product(l.productId);
      const low = overStock(l, p);
      const amt = round2(l.qty * l.rate - (l.discount || 0));
      const pk = packOf(p);
      return `<div class="cart-line ${needsBatch(l) ? 'needs-batch' : ''}" data-i="${i}">
        <div class="info btn-line" role="button" tabindex="0">
          <div class="name">${scheduleBadge(p)} ${esc(l.name)}</div>
          <div class="meta">${fmtNum(l.rate)}/${esc(l.unit || '')}${l.discount ? ` · disc ${fmtNum(l.discount)}` : ''}${p && p.trackStock !== false ? ` · <span class="${low ? 'text-danger fw-semibold' : ''}">stock ${fmtQty(p.stock)}</span>` : ''}${p?.rack ? ` · <i class="bi bi-geo-alt"></i>${esc(p.rack)}` : ''}${batchInfo(l, p)}</div>
          ${pk > 1 ? `<button type="button" class="btn btn-sm btn-outline-secondary py-0 px-2 mt-1 btn-uom" title="Switch between single units and packs">${factorOf(l) > 1 ? `${esc(p.packUnit || 'pack')} of ${fmtQty(pk)} ⇄ ${esc(p.unit)}` : `${esc(p.unit)} ⇄ ${esc(p.packUnit || 'pack')}`}</button>` : ''}
        </div>
        <div class="qty-ctl"><button class="btn-dec" aria-label="Decrease">−</button><input class="qty-in" inputmode="decimal" value="${fmtQty(l.qty).replace(/,/g, '')}" aria-label="Quantity"><button class="btn-inc" aria-label="Increase">+</button></div>
        <div class="amt money">${fmtNum(amt)}</div>
      </div>`;
    }).join(''));
  }
  renderTotals();
}

function renderTotals() {
  const t = totals();
  $root.find('.total').text(`${cur()} ${fmtNum(t.total)}`);
  $root.find('.footer-sub').html(`<span>${st.lines.length} item(s) · qty ${fmtQty(t.qtyTotal)}</span><span>${t.discount ? `Disc ${fmtNum(t.discount)} · ` : ''}${t.tax ? `Tax ${fmtNum(t.tax)}` : ''}</span>`);
  $root.find('.btn-pay').prop('disabled', !st.lines.length);
  $root.find('.party-name').text(st.partyName || (isSale() ? 'Walk-in Customer' : 'Select supplier'));
  $root.find('.pm-label').text(st.priceMode === 'retail' ? 'wholesale' : 'retail');
  persist();
}

async function renderHoldCount() {
  if (!isSale()) return;
  const n = await idb.count('holds');
  $root.find('.holds-count').text(n || '');
}

// ---------- browse grid ----------
let browseCat = null;
function renderGrid() {
  const q = $root.find('.browse-q').val() || '';
  const list = Catalog.searchProducts(q, { limit: 120, categoryId: browseCat });
  const cats = Catalog.allCategories();
  $root.find('.cat-chips').html(`<span class="chip ${!browseCat ? 'active' : ''}" data-cat="">All</span>` + cats.map((c) => `<span class="chip ${browseCat === c.id ? 'active' : ''}" data-cat="${esc(c.id)}">${esc(c.name)}</span>`).join(''));
  $root.find('.product-grid').html(list.length ? list.map((p) => `
    <button class="product-tile" data-id="${esc(p.id)}">
      ${p.image ? `<img src="${p.image}" alt="" loading="lazy">` : '<div class="ph"><i class="bi bi-box"></i></div>'}
      <div class="n">${esc(p.name)}</div>
      <div class="p">${fmtNum(priceOf(p, defaultFactor(p)))}</div>
      ${p.trackStock !== false ? `<div class="s">Stock: ${fmtQty(p.stock)}</div>` : ''}
      ${Catalog.nearestExpiry(p.id) && expiryState(Catalog.nearestExpiry(p.id)) !== 'ok' ? `<div class="s">${expiryBadge(Catalog.nearestExpiry(p.id), { short: true })}</div>` : ''}
    </button>`).join('') : UI.emptyState('No products', 'box'));
}

// ---------- cart operations ----------
// Units per pack (1 = sold only as single units).
const packOf = (p) => (Number(p?.packQty) > 1 ? Number(p.packQty) : 1);
const factorOf = (l) => Number(l.factor) || 1;
const uomLabel = (p, factor) => (factor > 1 ? p.packUnit || 'pack' : p.unit || '');
// Price of one single unit (factor 1) or one pack (factor = units per pack).
function priceOf(p, factor = 1) {
  if (!isSale()) return round2((p.purchasePrice || 0) * factor);
  if (st.priceMode === 'wholesale' && p.wholesalePrice) return round2(p.wholesalePrice * factor);
  if (factor > 1 && p.packPrice && factor === packOf(p)) return p.packPrice;
  return round2((p.salePrice || 0) * factor);
}
// Purchases are entered in packs by default; sales start with single units (switch per line).
const defaultFactor = (p) => (isSale() ? 1 : packOf(p));
// Switches a cart line between single units and packs, re-pricing it.
function setLineFactor(l, factor) {
  const p = Catalog.product(l.productId);
  if (!p || factorOf(l) === factor) return;
  Object.assign(l, { factor, unit: uomLabel(p, factor), rate: priceOf(p, factor), discount: 0 });
}
const overStock = (l, p) => isSale() && !st.editId && p && p.trackStock !== false && !getSettings().allowNegativeStock && l.qty * factorOf(l) > (p.stock || 0);

function addProduct(p, qty = 1, factor = defaultFactor(p)) {
  if (!p) return;
  if (!p.active) { UI.toast(`"${p.name}" is inactive`, 'warning'); return; }
  // Sales merge into the FEFO line of the product; purchases merge into the line still waiting for its batch details.
  const i = st.lines.findIndex((l) => l.productId === p.id && factorOf(l) === factor && !l.discount && (isSale() ? !l.batchId : !l.batchNo && !l.expiry));
  let isNew = false;
  if (i >= 0) {
    st.lines[i].qty = round3(st.lines[i].qty + qty);
    const [line] = st.lines.splice(i, 1); st.lines.unshift(line);
  } else {
    st.lines.unshift({ productId: p.id, name: p.name, unit: uomLabel(p, factor), factor, qty, rate: priceOf(p, factor), discount: 0 });
    isNew = true;
  }
  renderLines();
  if (isNew && needsBatch(st.lines[0])) { editLine(0); return; }
  $root.find('.cart-line').first().addClass('bg-success-subtle');
  setTimeout(() => $root.find('.cart-line').first().removeClass('bg-success-subtle'), 400);
  if (overStock(st.lines[0], p)) {
    const subs = Catalog.substitutes(p).filter((x) => x.stock > 0).length;
    UI.toast(`Only ${fmtQty(p.stock)} ${p.unit} in stock for ${p.name}${subs ? ` · ${subs} substitute(s) available — tap the line` : ''}`, 'warning', 3500);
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
  const q = $root.find('.pos-q').val().trim();
  if (!q) return hideResults();
  results = Catalog.searchProducts(q, { limit: 25 });
  $root.find('.search-results').removeClass('d-none').html(results.length ? results.map((p, i) => `
    <button class="list-row ${i === 0 ? 'bg-body-secondary' : ''}" data-i="${i}">
      <div class="main"><div class="title">${esc(p.name)} ${scheduleBadge(p)}</div><div class="sub">${esc(productSub(p) || p.sku || p.barcode || '')}${p.rack ? ` · <i class="bi bi-geo-alt"></i>${esc(p.rack)}` : ''}</div>
        ${isSale() && p.trackStock !== false && p.stock <= 0 && Catalog.substitutes(p).some((x) => x.stock > 0) ? '<div class="sub text-primary"><i class="bi bi-arrow-left-right"></i> Out of stock — substitutes available</div>' : ''}</div>
      <div class="end"><div class="fw-semibold money">${fmtNum(priceOf(p, defaultFactor(p)))}${defaultFactor(p) > 1 ? `<span class="small fw-normal">/${esc(p.packUnit || 'pack')}</span>` : ''}</div>${p.trackStock !== false ? `<div class="sub ${p.stock <= 0 ? 'text-danger' : ''}">stock ${stockText(p)}</div>` : ''}${isSale() && Catalog.nearestExpiry(p.id) && expiryState(Catalog.nearestExpiry(p.id)) !== 'ok' ? expiryBadge(Catalog.nearestExpiry(p.id), { short: true }) : ''}</div>
    </button>`).join('') : `<div class="p-3 text-body-secondary small">No products match "${esc(q)}".${Auth.can('product.edit') ? ' <a href="#" class="quick-add-link">Add new product</a>' : ''}</div>`);
}, 120);

async function editLine(i) {
  const l = st.lines[i];
  const p = Catalog.product(l.productId);
  const tracked = p && p.trackStock !== false;
  const allowExp = getSettings().allowExpiredSale;
  // Sales: choose a batch or let FEFO decide. Purchases: batch number, expiry and manufacturing dates.
  const batchField = !tracked ? '' : isSale()
    ? `<div class="col-12"><label class="form-label">Batch</label><select name="batchId" class="form-select">
        <option value="">Automatic — earliest expiry first (FEFO)</option>
        ${Catalog.batches(p.id).filter((b) => b.qty > 0).map((b) => { const ex = expiryState(b.expiry) === 'expired';
          return `<option value="${esc(b.id)}" ${l.batchId === b.id ? 'selected' : ''} ${ex && !allowExp ? 'disabled' : ''}>${esc(b.batchNo)} · ${b.expiry ? 'exp ' + esc(fmtExpiry(b.expiry)) : 'no expiry'} · ${fmtQty(b.qty)} ${esc(p.unit)}${ex ? ' · EXPIRED' : ''}</option>`; }).join('')}
      </select></div>`
    : `<div class="col-5"><label class="form-label">Batch no.</label><input name="batchNo" class="form-control" maxlength="40" value="${esc(l.batchNo || '')}" placeholder="auto"></div>
       <div class="col-7"><label class="form-label">Expiry date${p.hasExpiry !== false ? ' *' : ''}</label><input type="date" name="expiry" class="form-control" value="${esc(l.expiry || '')}"></div>
       <div class="col-7"><label class="form-label">Manufacturing date</label><input type="date" name="mfgDate" class="form-control" value="${esc(l.mfgDate || '')}" max="${today()}"></div>`;
  const pk = packOf(p);
  const unitField = p && pk > 1 ? `<div class="col-12"><label class="form-label">${isSale() ? 'Sell as' : 'Bought as'}</label><select name="factor" class="form-select">
      <option value="1" ${factorOf(l) === 1 ? 'selected' : ''}>Single ${esc(p.unit)} — ${fmtNum(priceOf(p, 1))}</option>
      <option value="${pk}" ${factorOf(l) === pk ? 'selected' : ''}>${esc(p.packUnit || 'pack')} of ${fmtQty(pk)} ${esc(p.unit)} — ${fmtNum(priceOf(p, pk))}</option></select></div>` : '';
  const subs = isSale() && p ? Catalog.substitutes(p) : [];
  const subsField = subs.length ? `<div class="col-12"><div class="small fw-semibold mt-2 mb-1">Substitutes (same generic)</div><div class="list-card">${subs.slice(0, 8).map((x) => `
      <button type="button" class="list-row btn-sub" data-id="${esc(x.id)}"><div class="main"><div class="title">${esc(x.name)}</div><div class="sub">${esc(productSub(x))}</div></div>
      <div class="end"><div class="money">${fmtNum(priceOf(x, 1))}</div><div class="sub ${x.stock > 0 ? '' : 'text-danger'}">${x.trackStock === false ? '' : `stock ${fmtQty(x.stock)}`}</div></div></button>`).join('')}</div></div>` : '';
  let swapTo = null;
  const r = await UI.formModal({
    title: l.name, submitLabel: 'Update',
    body: `<div class="row g-2">${unitField}${batchField}
      <div class="col-4"><label class="form-label">Quantity</label><input name="qty" class="form-control form-control-lg" inputmode="decimal" value="${l.qty}"></div>
      <div class="col-4"><label class="form-label">${isSale() ? 'Rate' : 'Cost rate'}</label><input name="rate" class="form-control form-control-lg" inputmode="decimal" value="${l.rate}"></div>
      <div class="col-4"><label class="form-label">Discount</label><input name="discount" class="form-control form-control-lg" inputmode="decimal" value="${l.discount || 0}"></div>
      ${p ? `<div class="col-12 small text-body-secondary">${[p.activeIngredient, p.strength].filter(Boolean).map(esc).join(' ')}${p.activeIngredient ? ' · ' : ''}Retail ${fmtNum(p.salePrice)}/${esc(p.unit)} · Cost ${fmtNum(p.purchasePrice)}${p.trackStock !== false ? ` · Stock ${stockText(p)}` : ''}${p.rack ? ` · Rack ${esc(p.rack)}` : ''}</div>` : ''}
      ${subsField}
      <div class="col-12"><button type="button" class="btn btn-outline-danger w-100 btn-remove-line"><i class="bi bi-trash me-1"></i>Remove item</button></div></div>`,
    onShown: ($m) => {
      $m.find(needsBatch(l) ? '[name=batchNo]' : '[name=qty]').trigger('select');
      $m.find('.btn-remove-line').on('click', () => { st.lines.splice(i, 1); renderLines(); $m.find('[data-bs-dismiss=modal]').first().trigger('click'); });
      $m.find('[name=factor]').on('change', function () { $m.find('[name=rate]').val(priceOf(p, Number(this.value))); $m.find('[name=discount]').val(0); });
      $m.find('.btn-sub').on('click', function () { swapTo = Catalog.product(this.dataset.id); $m.find('[data-bs-dismiss=modal]').first().trigger('click'); });
    },
    onSubmit: (v) => {
      const qty = round3(num(v.qty)); const rate = round2(num(v.rate)); const discount = round2(num(v.discount));
      if (!(qty > 0)) throw new AppError('Quantity must be greater than zero.');
      if (rate < 0) throw new AppError('Rate cannot be negative.');
      if (discount < 0 || discount > qty * rate) throw new AppError('Discount must be between 0 and the line amount.');
      const out = { qty, rate, discount };
      const factor = v.factor ? Number(v.factor) : factorOf(l);
      if (p && factor !== factorOf(l)) Object.assign(out, { factor, unit: uomLabel(p, factor) });
      if (tracked && isSale()) {
        out.batchId = v.batchId || null;
        const b = out.batchId && Catalog.batches(p.id).find((x) => x.id === out.batchId);
        if (b && qty * factor > b.qty && !getSettings().allowNegativeStock) throw new AppError(`Batch ${b.batchNo} has only ${fmtQty(b.qty)} ${p.unit}.`);
      } else if (tracked) {
        if (p.hasExpiry !== false && !v.expiry) throw new AppError('Enter the expiry date printed on the pack.');
        if (v.expiry && v.mfgDate && v.mfgDate > v.expiry) throw new AppError('Manufacturing date must be before the expiry date.');
        if (v.expiry && expiryState(v.expiry) === 'expired') UI.toast('Warning: this batch is already expired.', 'warning', 4000);
        Object.assign(out, { batchNo: (v.batchNo || '').trim(), expiry: v.expiry || '', mfgDate: v.mfgDate || '' });
      }
      return out;
    },
  });
  if (r && st.lines[i] === l) { Object.assign(l, r); renderLines(); }
  // Replace the line with a substitute, keeping the quantity in single units.
  if (swapTo && st.lines[i] === l) {
    const f = packOf(swapTo) === factorOf(l) ? factorOf(l) : 1;
    st.lines[i] = { productId: swapTo.id, name: swapTo.name, unit: uomLabel(swapTo, f), factor: f, qty: round3((l.qty * factorOf(l)) / f), rate: priceOf(swapTo, f), discount: 0 };
    renderLines();
    UI.toast(`Replaced with ${swapTo.name}`, 'success', 1500);
  }
}

async function choosePartyFn() {
  const kind = isSale() ? 'customers' : 'suppliers';
  const p = await partyPicker(kind, { noneLabel: isSale() ? 'Walk-in Customer' : 'No supplier (cash purchase)' });
  if (p === undefined) return;
  st.partyId = p?.id || null; st.partyName = p?.name || '';
  renderTotals();
}

async function loadPayAccounts() {
  payAccounts = (await idb.getAll('accounts')).filter((a) => ['cash', 'bank'].includes(a.type) && a.active).sort((a, b) => (a.id === 'cash' ? -1 : b.id === 'cash' ? 1 : a.name.localeCompare(b.name)));
}

// ---------- checkout ----------
async function checkout() {
  const t = Posting.previewDoc(st.lines, 0, 0);
  if (!t) { UI.toast('Please fix invalid quantities/rates in the cart.', 'warning'); return; }
  if (!st.lines.length) return;
  const missing = st.lines.findIndex(needsBatch);
  if (missing >= 0) { UI.toast(`Enter batch & expiry for ${st.lines[missing].name}`, 'warning'); editLine(missing); return; }
  const sale = isSale();
  const s = getSettings();
  const canDate = Auth.can(sale ? 'sale.edit' : 'purchase.manage');
  const lastAcc = pref.get('payAccount', 'cash');
  // Prescription details: required for controlled drugs, optional for Rx-only medicines.
  const scheds = new Set(st.lines.map((l) => Catalog.product(l.productId)?.schedule || 'otc'));
  const needRx = sale && (scheds.has('controlled') && s.rx.requireForControlled);
  const askRx = sale && (needRx || (s.rx.askForRx && (scheds.has('rx') || scheds.has('controlled'))) || !!(st.rx?.patient || st.rx?.doctor));
  const rx = st.rx || {};
  const rxBlock = askRx ? `<div class="border rounded p-2 mb-2 ${needRx ? 'border-danger' : ''}">
      <div class="small fw-semibold mb-1"><i class="bi bi-file-medical me-1"></i>Prescription ${needRx ? '<span class="text-danger">— required for controlled drugs</span>' : '<span class="fw-normal text-body-secondary">(optional)</span>'}</div>
      <div class="row g-2">
        <div class="col-6"><input name="rxPatient" class="form-control form-control-sm" placeholder="Patient name${needRx ? ' *' : ''}" maxlength="100" value="${esc(rx.patient || (st.partyId ? st.partyName : ''))}"></div>
        <div class="col-6"><input name="rxDoctor" class="form-control form-control-sm" placeholder="Doctor${needRx ? ' *' : ''}" maxlength="100" value="${esc(rx.doctor || '')}" list="rx-doctors"><datalist id="rx-doctors">${pref.get('doctors', []).map((d) => `<option value="${esc(d)}">`).join('')}</datalist></div>
        <div class="col-12"><input name="rxNo" class="form-control form-control-sm" placeholder="Prescription / slip no." maxlength="60" value="${esc(rx.rxNo || '')}"></div>
      </div></div>` : '';
  const m = UI.modal({
    title: sale ? 'Payment' : 'Save purchase', static: true,
    body: `<form class="checkout" autocomplete="off">
      <div class="text-center mb-2"><div class="small text-body-secondary">Amount due</div><div class="checkout-total money co-total"></div></div>
      <button type="button" class="btn btn-light w-100 mb-3 text-start co-party"><i class="bi bi-person me-2"></i><span></span><i class="bi bi-chevron-right float-end"></i></button>
      <div class="row g-2 mb-2">
        <div class="col-6"><label class="form-label">Bill discount</label><div class="input-group"><input name="discount" class="form-control" inputmode="decimal" value="${st.discount || ''}" placeholder="0"><button type="button" class="btn btn-outline-secondary co-pct" title="Discount as percent">%</button></div></div>
        <div class="col-6"><label class="form-label">Pay via</label><select name="account" class="form-select">${UI.options(payAccounts, st.payAccount || lastAcc)}</select></div>
      </div>
      <div class="small text-body-secondary co-breakdown mb-2"></div>
      <label class="form-label">${sale ? 'Amount received' : 'Amount paid'}</label>
      <input name="tendered" class="form-control form-control-lg mb-2 money" inputmode="decimal" placeholder="0">
      <div class="d-flex flex-wrap gap-2 pay-quick mb-2"></div>
      <div class="alert py-2 mb-2 co-result"></div>
      ${!sale ? `<div class="mb-2"><label class="form-label">Supplier invoice no.</label><input name="refNo" class="form-control" value="${esc(st.refNo)}"></div>` : ''}
      ${sale ? `<div class="mb-2 co-due d-none"><label class="form-label">Credit due date <span class="text-body-secondary small">(for reminders)</span></label>
        <div class="input-group"><input type="date" name="dueDate" class="form-control" value="${esc(st.dueDate || (num(s.creditDays) > 0 ? addDays(num(s.creditDays)) : ''))}" min="${today()}">
        ${[30, 90, 180].map((d) => `<button type="button" class="btn btn-outline-secondary co-due-add" data-d="${d}">${d}d</button>`).join('')}</div></div>` : ''}
      ${rxBlock}
      <div class="row g-2">
        ${canDate ? `<div class="col-6"><label class="form-label">Date</label><input type="date" name="date" class="form-control" value="${esc(st.date)}" max="${today()}"></div>` : ''}
        <div class="${canDate ? 'col-6' : 'col-12'}"><label class="form-label">Note</label><input name="note" class="form-control" value="${esc(st.note)}"></div>
      </div>
      ${sale ? `<div class="form-check form-switch mt-3"><input class="form-check-input" type="checkbox" id="co-print" ${s.printer.autoPrint ? 'checked' : ''}><label class="form-check-label" for="co-print">Print receipt</label></div>` : ''}
      <div class="alert alert-danger py-2 small d-none co-error mt-2 mb-0"></div>
    </form>`,
    footer: `<button class="btn btn-light" data-bs-dismiss="modal">Back</button><button class="btn btn-success btn-lg flex-grow-1 co-complete"><i class="bi bi-check2-circle me-1"></i>${sale ? 'Complete sale' : 'Save purchase'}</button>`,
  });
  const $m = m.$el;
  let tenderedTouched = st.tendered !== null && st.editId;
  const calc = () => Posting.previewDoc(st.lines, num($m.find('[name=discount]').val()), taxRate());
  const update = () => {
    const c = calc();
    $m.find('.co-party span').text(st.partyName || (sale ? 'Walk-in Customer' : 'No supplier (cash purchase)'));
    if (!c) { $m.find('.co-total').text('—'); $m.find('.co-result').attr('class', 'alert alert-danger py-2 mb-2 co-result').text('Discount cannot exceed the subtotal.'); $m.find('.co-complete').prop('disabled', true); return; }
    $m.find('.co-total').text(`${cur()} ${fmtNum(c.total)}`);
    $m.find('.co-breakdown').text(`Subtotal ${fmtNum(c.subtotal)}${c.discount ? ` − discount ${fmtNum(c.discount)}` : ''}${c.tax ? ` + tax ${fmtNum(c.tax)} (${c.taxRate}%)` : ''}`);
    const $tin = $m.find('[name=tendered]');
    if (!tenderedTouched) $tin.val(st.partyId ? (st.tendered ?? '') : c.total);
    const tendered = num($tin.val());
    const diff = round2(tendered - c.total);
    let cls = 'success'; let msg;
    if (diff >= 0) msg = sale ? `Change: <b>${cur()} ${fmtNum(diff)}</b>` : (diff > 0 ? '<b>Paid amount exceeds total</b>' : 'Fully paid');
    else if (st.partyId) { cls = 'warning'; msg = `${sale ? 'Balance due' : 'Payable'}: <b>${cur()} ${fmtNum(-diff)}</b> (added to ${sale ? 'customer' : 'supplier'} account)`; }
    else { cls = 'danger'; msg = `Short by ${cur()} ${fmtNum(-diff)}. Select a ${sale ? 'customer' : 'supplier'} for credit.`; }
    if (!sale && diff > 0) cls = 'danger';
    $m.find('.co-result').attr('class', `alert alert-${cls} py-2 mb-2 co-result`).html(msg);
    $m.find('.co-complete').prop('disabled', cls === 'danger');
    $m.find('.co-due').toggleClass('d-none', !(sale && st.partyId && diff < 0));
    const quick = new Set([c.total]);
    if (sale) [10, 50, 100, 500, 1000, 5000].forEach((u) => { const v = Math.ceil(c.total / u) * u; if (v > c.total && quick.size < 5) quick.add(v); });
    $m.find('.pay-quick').html([...quick].map((v, i) => `<button type="button" class="btn btn-outline-primary" data-v="${v}">${i === 0 ? 'Exact' : fmtNum(v)}</button>`).join('')
      + (st.partyId ? `<button type="button" class="btn btn-outline-secondary" data-v="0">${sale ? 'Credit' : 'Unpaid'}</button>` : ''));
  };
  $m.on('click', '.co-due-add', function () { $m.find('[name=dueDate]').val(addDays(+this.dataset.d)); });
  $m.on('input', '[name=discount]', update);
  $m.on('input', '[name=tendered]', () => { tenderedTouched = true; update(); });
  $m.on('click', '.pay-quick [data-v]', function () { tenderedTouched = true; $m.find('[name=tendered]').val(this.dataset.v); update(); });
  $m.on('click', '.co-pct', () => {
    const base = Posting.previewDoc(st.lines, 0, 0)?.subtotal || 0;
    const pct = prompt('Discount percent (%)', '');
    if (pct !== null && num(pct) >= 0 && num(pct) <= 100) { $m.find('[name=discount]').val(round2(base * num(pct) / 100)); update(); }
  });
  $m.on('click', '.co-party', async () => {
    m.bs.hide(); await new Promise((r) => $m.one('hidden.bs.modal', r));
    await choosePartyFn(); m.bs.show(); tenderedTouched = false; update();
  });
  // Our modal helper removes the element on hide; keep it alive while choosing a party.
  $m.off('hidden.bs.modal');
  let finished = false;
  const closeAll = () => { finished = true; m.bs.hide(); $m.one('hidden.bs.modal', () => { m.bs.dispose(); $m.remove(); }); };
  $m.find('[data-bs-dismiss=modal]').on('click', (e) => { e.preventDefault(); closeAll(); });
  $m.find('.btn-close').on('click', (e) => { e.preventDefault(); closeAll(); });
  $m.on('keydown', (e) => { if (e.key === 'Escape') { e.preventDefault(); closeAll(); } });
  $m.find('form').on('submit', (e) => { e.preventDefault(); $m.find('.co-complete').trigger('click'); });
  $m.on('shown.bs.modal', () => { if (!finished) $m.find('[name=tendered]').trigger('select'); });

  let busy = false;
  $m.find('.co-complete').on('click', async function () {
    if (busy) return; busy = true;
    const $b = $(this).prop('disabled', true).html('<span class="spinner-border spinner-border-sm me-2"></span>Saving…');
    $m.find('.co-error').addClass('d-none');
    try {
      const account = $m.find('[name=account]').val();
      pref.set('payAccount', account);
      st.discount = num($m.find('[name=discount]').val());
      st.note = $m.find('[name=note]').val() || '';
      if (canDate) st.date = $m.find('[name=date]').val() || today();
      if (!sale) st.refNo = $m.find('[name=refNo]').val() || '';
      if (sale) st.dueDate = $m.find('[name=dueDate]').val() || '';
      if (askRx) {
        st.rx = { patient: ($m.find('[name=rxPatient]').val() || '').trim(), doctor: ($m.find('[name=rxDoctor]').val() || '').trim(), rxNo: ($m.find('[name=rxNo]').val() || '').trim() };
        if (needRx && (!st.rx.patient || !st.rx.doctor)) throw new AppError('Enter the patient and doctor for the controlled drug(s).');
        if (st.rx.doctor) pref.set('doctors', [st.rx.doctor, ...pref.get('doctors', []).filter((d) => d !== st.rx.doctor)].slice(0, 50));
      }
      const input = {
        id: st.id, editId: st.editId, date: st.date, items: st.lines, discount: st.discount, taxRate: taxRate(),
        tendered: num($m.find('[name=tendered]').val()), paymentAccountId: account, note: st.note, refNo: st.refNo,
        customerId: sale ? st.partyId : undefined, supplierId: sale ? undefined : st.partyId, dueDate: sale ? st.dueDate : undefined,
        rx: sale ? st.rx : undefined,
      };
      const { doc, duplicate } = sale ? await Posting.saveSale(input) : await Posting.savePurchase(input);
      const doPrint = sale && $m.find('#co-print').prop('checked');
      closeAll();
      const wasEdit = !!st.editId;
      localStorage.removeItem(draftKey());
      st = fresh(st.mode);
      if (wasEdit) { location.hash = `#/${sale ? 'sales' : 'purchases'}/${doc.id}`; UI.toast(`${doc.number} updated`); return; }
      $root.html(layout()); renderLines(); renderHoldCount(); renderGrid();
      UI.toast(duplicate ? `${doc.number} was already saved` : `${doc.number} saved — ${cur()} ${fmtNum(doc.total)}`);
      if (doPrint) await Printer.printDocument('sale', doc, { silentFail: true });
      afterSave(doc);
    } catch (err) {
      console.warn(err);
      $m.find('.co-error').text(err.message || String(err)).removeClass('d-none');
      $b.prop('disabled', false).html(`<i class="bi bi-check2-circle me-1"></i>${sale ? 'Complete sale' : 'Save purchase'}`);
    } finally { busy = false; }
  });
  update();
}

function afterSave(doc) {
  const sale = isSale();
  const cust = sale && doc.customerId ? Catalog.party('customers', doc.customerId) : null;
  const waFirst = sale && getSettings().whatsapp.offerAfterSale && WA.partyPhone(cust);
  const m = UI.modal({
    title: sale ? 'Sale completed' : 'Purchase saved', fullscreenMobile: false, scrollable: false,
    body: `<div class="text-center"><i class="bi bi-check-circle-fill text-success display-5"></i>
      <div class="h5 mt-2 mb-0">${esc(doc.number)}</div><div class="text-body-secondary">${cur()} ${fmtNum(doc.total)}</div>
      ${doc.change ? `<div class="alert alert-success mt-3 mb-0 py-2 fs-5">Change: <b>${cur()} ${fmtNum(doc.change)}</b></div>` : ''}
      ${doc.balance ? `<div class="alert alert-warning mt-3 mb-0 py-2">Balance due: <b>${cur()} ${fmtNum(doc.balance)}</b></div>` : ''}</div>`,
    footer: `${sale ? `<button class="btn ${waFirst ? 'btn-success' : 'btn-outline-success'} btn-wa"><i class="bi bi-whatsapp me-1"></i>WhatsApp</button>` : ''}
      <button class="btn btn-outline-secondary btn-print"><i class="bi bi-printer me-1"></i>Print</button>
      <a class="btn btn-outline-secondary" href="#/${sale ? 'sales' : 'purchases'}/${doc.id}"><i class="bi bi-eye me-1"></i>View</a>
      <button class="btn btn-primary flex-grow-1" data-bs-dismiss="modal">New ${sale ? 'sale' : 'purchase'}</button>`,
  });
  m.$el.find('.btn-print').on('click', () => Printer.printDocument(sale ? 'sale' : 'purchase', doc));
  m.$el.find('.btn-wa').on('click', async () => { m.close(); await m.closed; await WA.shareSale(doc); });
  m.$el.find('a').on('click', () => m.close());
  m.closed.then(() => $root?.find('.pos-q').trigger('focus'));
}

// ---------- holds ----------
async function holdSale() {
  if (!st.lines.length) return UI.toast('Cart is empty', 'warning');
  await Posting.saveHold({ id: uuid(), label: st.partyName || `Sale ${new Date().toLocaleTimeString()}`, state: { ...st }, total: totals().total });
  localStorage.removeItem(draftKey());
  st = fresh('sale');
  renderLines(); renderHoldCount();
  UI.toast('Sale held');
}
async function showHolds() {
  const holds = (await idb.getAll('holds')).sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  if (!holds.length) return UI.toast('No held sales', 'info');
  const picked = await UI.pick({ title: 'Held sales', search: async (q) => holds.filter((h) => h.label.toLowerCase().includes(q.toLowerCase())).map((h) => ({ id: h.id, title: h.label, subtitle: `${h.state.lines.length} item(s) · ${new Date(h.createdAt).toLocaleString()}`, right: fmtNum(h.total), value: h })) });
  if (!picked) return;
  if (st.lines.length && !await UI.confirmDialog('Replace the current cart with the held sale? (Hold the current cart first if you need it.)')) return;
  st = { ...fresh('sale'), ...picked.value.state, id: uuid(), editId: null };
  // The resumed cart is now the (persisted) active draft; remove it from the held list so it cannot be resumed twice.
  await Posting.deleteHold(picked.id);
  renderLines(); renderHoldCount();
}

// ---------- quick product add ----------
async function quickAdd(prefill = '') {
  if (!Auth.can('product.edit')) return UI.toast('You do not have permission to add products', 'warning');
  const { editProduct } = await import('./products.js');
  const p = await editProduct(null, /^\d{6,}$/.test(prefill) ? { barcode: prefill } : { name: prefill });
  if (p) { addProduct(Catalog.product(p.id)); $root.find('.pos-q').val(''); hideResults(); }
}

// ---------- module ----------
export default {
  async render(el, { route, params, setTitle }) {
    const mode = route === 'purchase' ? 'purchase' : 'sale';
    await loadPayAccounts();
    if (params[0] === 'edit' && params[1]) {
      Auth.require(mode === 'sale' ? 'sale.edit' : 'purchase.manage');
      const doc = await idb.get(mode === 'sale' ? 'sales' : 'purchases', params[1]);
      if (!doc) throw new AppError('Document not found.');
      if (doc.status === 'void') throw new AppError('Voided documents cannot be edited.');
      const items = (await idb.getAllByIndex(mode === 'sale' ? 'saleItems' : 'purchaseItems', mode === 'sale' ? 'saleId' : 'purchaseId', doc.id)).sort((a, b) => a.line - b.line);
      st = { ...fresh(mode), id: doc.id, editId: doc.id, editNumber: doc.number, date: doc.date, partyId: doc.customerId || doc.supplierId || null,
        partyName: doc.customerId ? doc.customerName : doc.supplierId ? doc.supplierName : '', discount: doc.discount, note: doc.note || '', refNo: doc.refNo || '',
        tendered: mode === 'sale' ? doc.tendered : doc.paid, taxRate: doc.taxRate || 0, payAccount: doc.paymentAccountId, dueDate: doc.dueDate || '', rx: doc.rx || null,
        lines: items.map((i) => ({ productId: i.productId, name: i.name, unit: i.unit, factor: i.factor || 1, qty: i.qty, rate: i.rate, discount: i.discount,
          ...(mode === 'sale' ? { batchId: i.pickedBatchId || null } : { batchNo: i.batchNo || '', expiry: i.expiry || '', mfgDate: i.mfgDate || '' }) })) };
      setTitle(`Edit ${doc.number}`);
    } else {
      st = fresh(mode);
      try { const d = JSON.parse(localStorage.getItem('pos.draft.' + mode) || 'null'); if (d && d.mode === mode && !d.editId) st = { ...st, ...d }; } catch { /* ignore */ }
      if (st.date !== today()) st.date = today();
    }
    $root = $(el);
    $root.html(layout());
    renderLines(); renderHoldCount(); renderGrid();
    const $q = $root.find('.pos-q');
    if (window.matchMedia('(min-width: 992px)').matches) $q.trigger('focus');

    $root.on('input', '.pos-q', doSearch);
    $root.on('keydown', '.pos-q', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        const q = $q.val().trim();
        if (!q) return;
        const exact = Catalog.findByCode(q);
        if (exact) { addProduct(exact); UI.beep(); }
        else { const r = Catalog.searchProducts(q, { limit: 2 }); if (r.length) addProduct(r[0]); else { UI.toast(`No product found for "${q}"`, 'warning'); return; } }
        $q.val(''); hideResults();
      } else if (e.key === 'Escape') { $q.val(''); hideResults(); }
    });
    $root.on('click', '.search-results [data-i]', function () { addProduct(results[+this.dataset.i]); $q.val(''); hideResults(); $q.trigger('focus'); });
    $root.on('click', '.quick-add-link', (e) => { e.preventDefault(); quickAdd($q.val().trim()); });
    $(document).on('click.posres', (e) => { if (!$(e.target).closest('.pos-search').length) hideResults(); });

    $root.on('click', '.btn-inc, .btn-dec', function () {
      const i = +$(this).closest('.cart-line').data('i');
      const l = st.lines[i];
      const q = round3(l.qty + ($(this).hasClass('btn-inc') ? 1 : -1));
      if (q <= 0) st.lines.splice(i, 1); else l.qty = q;
      renderLines();
    });
    $root.on('change', '.qty-in', function () {
      const i = +$(this).closest('.cart-line').data('i');
      const q = round3(num(this.value));
      if (q > 0) st.lines[i].qty = q; else st.lines.splice(i, 1);
      renderLines();
    });
    $root.on('focus', '.qty-in', function () { this.select(); });
    $root.on('click', '.btn-uom', function (e) {
      e.stopPropagation();
      const l = st.lines[+$(this).closest('.cart-line').data('i')];
      const p = Catalog.product(l.productId);
      setLineFactor(l, factorOf(l) > 1 ? 1 : packOf(p));
      renderLines();
    });
    $root.on('click keydown', '.btn-line', function (e) { if (e.type === 'keydown' && e.key !== 'Enter') return; editLine(+$(this).closest('.cart-line').data('i')); });
    $root.on('click', '.btn-pay', checkout);
    $root.on('click', '.btn-party', choosePartyFn);
    $root.on('click', '.btn-clear', async () => {
      if (st.editId) { if (await UI.confirmDialog('Discard changes to this document?')) history.back(); return; }
      if (st.lines.length && !await UI.confirmDialog('Clear all items from the cart?', { okLabel: 'Clear', okClass: 'btn-danger' })) return;
      st = fresh(st.mode); renderLines();
    });
    $root.on('click', '.btn-hold', holdSale);
    $root.on('click', '.btn-holds', showHolds);
    $root.on('click', '.btn-price-mode', () => { st.priceMode = st.priceMode === 'retail' ? 'wholesale' : 'retail'; pref.set('priceMode', st.priceMode); UI.toast(`Using ${st.priceMode} prices for new items`, 'info'); renderTotals(); renderGrid(); });
    $root.on('click', '.btn-quick-add', () => quickAdd(''));
    $root.on('click', '.btn-scan', async () => { const code = await Scanner.scan(); if (code) addByCode(code); });
    $root.on('click', '.btn-scan-cont', () => Scanner.scan({ continuous: true, title: 'Continuous scan', onCode: addByCode }));
    $root.on('click', '.btn-browse', () => { $root.find('.pos').addClass('show-browse'); renderGrid(); });
    $root.on('click', '.btn-close-browse', () => $root.find('.pos').removeClass('show-browse'));
    $root.on('input', '.browse-q', debounce(renderGrid, 150));
    $root.on('click', '.cat-chips [data-cat]', function () { browseCat = this.dataset.cat || null; renderGrid(); });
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
