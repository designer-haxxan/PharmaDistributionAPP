// Products & categories.
import * as UI from '../core/ui.js';
import { getSettings } from '../core/settings.js';
import { tradePrice, retailPrice, packOf, offerText } from '../services/pricing.js';
import { esc, fmtNum, fmtQty, num, debounce, compressImage, AppError } from '../core/utils.js';
import { money, pager, expiryBadge, expiryState, stockText, productSub, scheduleBadge } from '../core/views.js';
import * as Auth from '../services/auth.js';
import * as Catalog from '../services/catalog.js';
import * as Posting from '../services/posting.js';
import * as Scanner from '../scanner/scanner.js';

const $ = window.jQuery;
const UNITS = ['tablet', 'capsule', 'bottle', 'vial', 'ampoule', 'tube', 'sachet', 'inhaler', 'drip', 'strip', 'box', 'pack', 'pcs', 'pair'];
const PACKS = ['strip', 'box', 'pack', 'carton', 'dozen'];

// Internal EAN-13 barcode in the "in-store" 20-29 prefix range.
function generateBarcode() {
  let tries = 0; let code;
  do {
    const digits = '2' + String(Math.floor(Math.random() * 10)) + Array.from(crypto.getRandomValues(new Uint8Array(10)), (b) => b % 10).join('');
    const sum = [...digits].reduce((s, d, i) => s + Number(d) * (i % 2 ? 3 : 1), 0);
    code = digits + ((10 - (sum % 10)) % 10);
  } while (Catalog.findByCode(code) && ++tries < 20);
  return code;
}

export async function editProduct(product = null, prefill = {}) {
  const p = { unit: 'tablet', trackStock: true, hasExpiry: true, active: 1, schedule: 'otc', ...prefill, ...(product || {}) };
  let image = p.image || '';
  const cats = Catalog.allCategories();
  const ob = product ? Catalog.batches(product.id).find((b) => b.id === 'ob:' + product.id) : null;
  const companies = [...new Set(Catalog.allProducts().map((x) => x.company).filter(Boolean))].sort();
  const generics = [...new Set(Catalog.allProducts().map((x) => x.activeIngredient).filter(Boolean))].sort();
  return UI.formModal({
    title: product ? 'Edit product' : 'New product', size: 'lg',
    body: `<div class="row g-2">
      <div class="col-12"><label class="form-label">Product name *</label><input name="name" class="form-control" required maxlength="150" value="${esc(p.name)}"></div>
      <div class="col-6 col-md-4"><label class="form-label">SKU / code</label><input name="sku" class="form-control" value="${esc(p.sku)}"></div>
      <div class="col-6 col-md-4"><label class="form-label">Barcode</label><div class="input-group">
        <input name="barcode" class="form-control" value="${esc(p.barcode)}" inputmode="numeric">
        <button type="button" class="btn btn-outline-secondary btn-scan-bc" title="Scan" aria-label="Scan barcode"><i class="bi bi-upc-scan"></i></button>
        <button type="button" class="btn btn-outline-secondary btn-gen-bc" title="Generate" aria-label="Generate barcode"><i class="bi bi-magic"></i></button></div></div>
      <div class="col-6 col-md-2"><label class="form-label">Category</label><select name="categoryId" class="form-select"><option value="">—</option>${UI.options(cats, p.categoryId)}</select></div>
      <div class="col-12 col-md-8"><label class="form-label">Generic name / formula</label><input name="activeIngredient" class="form-control" list="generic-list" maxlength="150" value="${esc(p.activeIngredient)}" placeholder="e.g. Paracetamol, Amoxicillin + Clavulanic acid"><datalist id="generic-list">${generics.map((c) => `<option value="${esc(c)}">`).join('')}</datalist></div>
      <div class="col-6 col-md-4"><label class="form-label">Strength</label><input name="strength" class="form-control" maxlength="40" value="${esc(p.strength)}" placeholder="e.g. 500 mg, 250 mg/5 ml"></div>
      <div class="col-6 col-md-4"><label class="form-label">Company (manufacturer) *</label><input name="company" class="form-control" list="company-list" maxlength="80" value="${esc(p.company)}" placeholder="e.g. GSK, Getz, Searle"><datalist id="company-list">${companies.map((c) => `<option value="${esc(c)}">`).join('')}</datalist></div>
      <div class="col-6 col-md-4"><label class="form-label">Registration no.</label><input name="regNo" class="form-control" maxlength="60" value="${esc(p.regNo)}" placeholder="DRAP reg. no."></div>
      <div class="col-6 col-md-4"><label class="form-label">Rack / shelf</label><input name="rack" class="form-control" maxlength="30" value="${esc(p.rack)}" placeholder="e.g. A3"></div>
      <div class="col-12 col-md-6"><label class="form-label">Schedule</label><select name="schedule" class="form-select">${Object.entries(Posting.SCHEDULES).map(([k, l]) => `<option value="${k}" ${(p.schedule || 'otc') === k ? 'selected' : ''}>${l}</option>`).join('')}</select>
        <div class="form-text">Controlled drugs need patient &amp; doctor on every sale and appear in the controlled drugs register.</div></div>
      <div class="col-12 small fw-semibold mt-3">Units &amp; packs <span class="fw-normal text-body-secondary">— stock is counted in single units; sell loose or by the pack</span></div>
      <div class="col-4"><label class="form-label">Single unit</label><input name="unit" class="form-control" list="unit-list" value="${esc(p.unit)}"><datalist id="unit-list">${UNITS.map((u) => `<option value="${u}">`).join('')}</datalist></div>
      <div class="col-4"><label class="form-label">Pack name</label><input name="packUnit" class="form-control" list="pack-list" maxlength="20" value="${esc(p.packUnit || '')}" placeholder="strip / box"><datalist id="pack-list">${PACKS.map((u) => `<option value="${u}">`).join('')}</datalist></div>
      <div class="col-4"><label class="form-label">Units per pack</label><input name="packQty" class="form-control" inputmode="decimal" value="${(p.packQty || 1) > 1 ? p.packQty : ''}" placeholder="1"></div>
      <div class="col-12 form-section">Prices</div>
      <div class="col-6 col-md-4 pack-f"><label class="form-label">MRP / pack</label><input name="packPrice" class="form-control" inputmode="decimal" value="${p.packPrice || ''}" placeholder="auto"></div>
      <div class="col-6 col-md-4 pack-f"><label class="form-label">Trade price (TP) / pack</label><input name="tradePackPrice" class="form-control" inputmode="decimal" value="${p.tradePackPrice || ''}" placeholder="${getSettings().tpPercent}% of MRP"></div>
      <div class="col-6 col-md-4 pack-f"><label class="form-label">Cost / pack <span class="fw-normal">(from company)</span></label><input class="form-control f-costpack" inputmode="decimal" value="${(p.packQty || 1) > 1 && p.purchasePrice ? Math.round(p.purchasePrice * p.packQty * 100) / 100 : ''}"></div>
      <div class="col-6 col-md-4"><label class="form-label">MRP / unit *</label><input name="salePrice" class="form-control" inputmode="decimal" value="${p.salePrice ?? ''}"></div>
      <div class="col-6 col-md-4"><label class="form-label">TP / unit</label><input name="wholesalePrice" class="form-control" inputmode="decimal" value="${p.wholesalePrice || ''}" placeholder="${getSettings().tpPercent}% of MRP"></div>
      <div class="col-6 col-md-4"><label class="form-label">Cost / unit</label><input name="purchasePrice" class="form-control" inputmode="decimal" value="${p.purchasePrice ?? ''}"></div>
      <div class="col-12 small text-body-secondary">Distribution invoices charge the trade price. Enter pack prices and the unit prices are worked out; a trade price left empty is ${getSettings().tpPercent}% of MRP.</div>
      <div class="col-12"><div class="form-check form-switch"><input class="form-check-input" type="checkbox" name="coldChain" id="pr-cold" ${p.coldChain ? 'checked' : ''}><label class="form-check-label" for="pr-cold"><i class="bi bi-snow text-info"></i> Cold chain item (2–8 °C) — flagged on loading sheets</label></div></div>
      <div class="col-12"><div class="form-check form-switch"><input class="form-check-input" type="checkbox" name="trackStock" id="pr-track" ${p.trackStock !== false ? 'checked' : ''}><label class="form-check-label" for="pr-track">Track stock (turn off for services, e.g. BP check, injection fee)</label></div></div>
      <div class="col-12 stock-f"><div class="form-check form-switch"><input class="form-check-input" type="checkbox" name="hasExpiry" id="pr-exp" ${p.hasExpiry !== false ? 'checked' : ''}><label class="form-check-label" for="pr-exp">Has batches with expiry dates — expiry required on purchase</label></div></div>
      <div class="col-4 stock-f"><label class="form-label">Opening stock (units)</label><input name="openingStock" class="form-control" inputmode="decimal" value="${p.openingStock ?? ''}"></div>
      <div class="col-4 stock-f"><label class="form-label">Opening batch no.</label><input name="openingBatchNo" class="form-control" maxlength="40" value="${esc(ob && ob.batchNo !== 'OPENING' ? ob.batchNo : '')}" placeholder="OPENING"></div>
      <div class="col-4 stock-f"><label class="form-label">Opening expiry</label><input type="date" name="openingExpiry" class="form-control" value="${esc(ob?.expiry || '')}"></div>
      <div class="col-4 stock-f"><label class="form-label">Minimum stock</label><input name="minStock" class="form-control" inputmode="decimal" value="${p.minStock ?? ''}"></div>
      <div class="col-4 stock-f"><label class="form-label">Current stock</label><input class="form-control" value="${fmtQty(p.stock || 0)}" disabled></div>
      <div class="col-12"><label class="form-label">Image</label><div class="d-flex align-items-center gap-2">
        <div class="thumb img-prev">${image ? `<img src="${image}" alt="" class="thumb">` : '<i class="bi bi-image"></i>'}</div>
        <input type="file" accept="image/*" class="form-control img-file"><button type="button" class="btn btn-outline-danger btn-img-rm ${image ? '' : 'd-none'}" aria-label="Remove image"><i class="bi bi-x"></i></button></div></div>
      ${product ? `<div class="col-12"><div class="form-check form-switch"><input class="form-check-input" type="checkbox" name="active" id="pr-active" ${p.active ? 'checked' : ''}><label class="form-check-label" for="pr-active">Active (available for sale)</label></div></div>` : ''}
    </div>`,
    onShown: ($m) => {
      const sync = () => $m.find('.stock-f').toggleClass('d-none', !$m.find('#pr-track').prop('checked'));
      $m.on('change', '#pr-track', sync); sync();
      const syncPack = () => $m.find('.pack-f').toggleClass('d-none', !(num($m.find('[name=packQty]').val()) > 1));
      $m.on('input', '[name=packQty]', syncPack); syncPack();
      // Pack prices → unit prices.
      const per = (from, to) => { const n = num($m.find('[name=packQty]').val()); const v = num($m.find(from).val()); if (n > 1 && v > 0) $m.find(to).val(Math.round((v / n) * 10000) / 10000); };
      $m.on('input', '[name=packPrice], [name=packQty]', () => per('[name=packPrice]', '[name=salePrice]'));
      $m.on('input', '[name=tradePackPrice], [name=packQty]', () => per('[name=tradePackPrice]', '[name=wholesalePrice]'));
      $m.on('input', '.f-costpack', () => per('.f-costpack', '[name=purchasePrice]'));
      $m.find('.btn-gen-bc').on('click', () => $m.find('[name=barcode]').val(generateBarcode()));
      $m.find('.btn-scan-bc').on('click', async () => {
        $m.addClass('d-none'); $('.modal-backdrop').last().addClass('d-none');
        const code = await Scanner.scan();
        $m.removeClass('d-none'); $('.modal-backdrop').first().removeClass('d-none');
        if (code) $m.find('[name=barcode]').val(code);
      });
      $m.find('.img-file').on('change', async function () {
        const f = this.files[0]; if (!f) return;
        try { image = await compressImage(f); $m.find('.img-prev').html(`<img src="${image}" alt="" class="thumb">`); $m.find('.btn-img-rm').removeClass('d-none'); } catch (e) { UI.toastError(e); }
      });
      $m.find('.btn-img-rm').on('click', function () { image = ''; $m.find('.img-prev').html('<i class="bi bi-image"></i>'); $(this).addClass('d-none'); $m.find('.img-file').val(''); });
      $m.find('[name=name]').trigger('focus');
    },
    onSubmit: async (v) => {
      if (v.salePrice === '' && !product) throw new AppError('Enter a sale price.');
      if (v.trackStock && v.hasExpiry && num(v.openingStock) > 0 && !v.openingExpiry && !product) throw new AppError('Enter the expiry date of the opening stock (or turn off expiry tracking).');
      if (!v.company.trim()) throw new AppError('Enter the company (manufacturer): schemes, claims and stock statements are grouped by it.');
      const saved = await Posting.saveProduct({ ...v, id: product?.id, image, active: product ? v.active : true });
      UI.toast(product ? 'Product updated' : 'Product added');
      return saved;
    },
  });
}

async function manageCategories() {
  const render = () => Catalog.allCategories().map((c) => {
    const n = Catalog.allProducts().filter((p) => p.categoryId === c.id).length;
    return `<div class="list-row"><div class="main"><div class="title">${esc(c.name)}</div><div class="sub">${n} product(s)</div></div>
      <button class="btn btn-sm btn-light btn-cat-edit" data-id="${esc(c.id)}" aria-label="Rename"><i class="bi bi-pencil"></i></button>
      <button class="btn btn-sm btn-light btn-cat-del" data-id="${esc(c.id)}" aria-label="Delete"><i class="bi bi-trash"></i></button></div>`;
  }).join('') || UI.emptyState('No categories yet', 'tags');
  const m = UI.modal({ title: 'Categories', body: `<form class="input-group mb-3 cat-add"><input class="form-control" placeholder="New category name" required><button class="btn btn-primary">Add</button></form><div class="list-card cat-list">${render()}</div>` });
  const refresh = () => m.$el.find('.cat-list').html(render());
  m.$el.find('.cat-add').on('submit', async (e) => {
    e.preventDefault();
    const $i = $(e.target).find('input');
    try { await Posting.saveCategory({ name: $i.val() }); $i.val(''); refresh(); } catch (err) { UI.toastError(err); }
  });
  m.$el.on('click', '.btn-cat-edit', async function () {
    const c = Catalog.category(this.dataset.id);
    const name = prompt('Category name', c.name);
    if (name === null) return;
    try { await Posting.saveCategory({ id: c.id, name }); refresh(); } catch (err) { UI.toastError(err); }
  });
  m.$el.on('click', '.btn-cat-del', async function () {
    try { await Posting.deleteCategory(this.dataset.id); refresh(); } catch (err) { UI.toastError(err); }
  });
  await m.closed;
}

async function renderList(el) {
  const $el = $(el).off();
  const canEdit = Auth.can('product.edit');
  $el.html(UI.pageHeader('Products', canEdit ? `<button class="btn btn-light btn-sm btn-cats"><i class="bi bi-tags"></i><span class="d-none d-sm-inline"> Categories</span></button><button class="btn btn-primary btn-sm btn-add"><i class="bi bi-plus-lg"></i> Add</button>` : '') + `
    <div class="filters">
      <div class="input-group flex-grow-2"><input type="search" class="form-control q" placeholder="Search name, generic, company, barcode…"><button class="btn btn-outline-secondary btn-scan" aria-label="Scan"><i class="bi bi-upc-scan"></i></button></div>
      <select class="form-select f-cat"><option value="">All categories</option>${UI.options(Catalog.allCategories(), '')}</select>
      <select class="form-select f-status"><option value="active">Active</option><option value="low">Low stock</option><option value="out">Out of stock</option><option value="near">Expiring soon</option><option value="expired">Has expired stock</option><option value="inactive">Inactive</option><option value="all">All</option></select>
    </div>
    <div class="small text-body-secondary mb-2 summary"></div>
    <div class="list-card list"></div>`);
  const draw = () => {
    const q = $el.find('.q').val();
    const cat = $el.find('.f-cat').val() || null;
    const f = $el.find('.f-status').val();
    const list = Catalog.searchProducts(q, { limit: Infinity, categoryId: cat, includeInactive: true }).filter((p) => {
      if (f === 'all') return true;
      if (f === 'inactive') return !p.active;
      if (!p.active) return false;
      if (f === 'low') return p.trackStock !== false && p.stock <= (p.minStock || 0);
      if (f === 'out') return p.trackStock !== false && p.stock <= 0;
      if (f === 'near' || f === 'expired') return expiryState(Catalog.nearestExpiry(p.id)) === f;
      return true;
    });
    $el.find('.summary').text(`${list.length} product(s)`);
    pager($el.find('.list'), list, (p) => {
      const low = p.trackStock !== false && p.stock <= (p.minStock || 0);
      return `<button class="list-row" data-id="${esc(p.id)}">
        ${p.image ? `<img class="thumb" src="${p.image}" alt="" loading="lazy">` : '<div class="thumb"><i class="bi bi-box"></i></div>'}
        <div class="main"><div class="title">${esc(p.name)} ${scheduleBadge(p)} ${p.active ? '' : '<span class="badge text-bg-secondary">Inactive</span>'}</div>
          <div class="sub">${esc([productSub(p), Catalog.category(p.categoryId)?.name].filter(Boolean).join(' · ') || '—')}${p.rack ? ` · <i class="bi bi-geo-alt"></i>${esc(p.rack)}` : ''}</div>
          ${Catalog.nearestExpiry(p.id) ? `<div class="sub">${expiryBadge(Catalog.nearestExpiry(p.id), { short: true })}</div>` : ''}</div>
        <div class="end"><div class="fw-semibold money">${money(tradePrice(p, packOf(p)))}<div class="sub">TP · MRP ${fmtNum(retailPrice(p, packOf(p)))}</div></div>
          <div class="sub ${low ? 'text-danger fw-semibold' : ''}">${p.trackStock === false ? 'service' : stockText(p)}</div></div></button>`;
    }, 60, UI.emptyState('No products found', 'box-seam', canEdit ? '<button class="btn btn-primary btn-sm mt-3 btn-add">Add product</button>' : ''));
  };
  draw();
  $el.on('input', '.q', debounce(draw, 150));
  $el.on('change', '.f-cat, .f-status', draw);
  $el.on('click', '.btn-add', async () => { if (await editProduct()) draw(); });
  $el.on('click', '.btn-cats', async () => { await manageCategories(); renderList(el); });
  $el.on('click', '.btn-scan', async () => {
    const code = await Scanner.scan(); if (!code) return;
    const p = Catalog.findByCode(code);
    if (p) { $el.find('.q').val(code); draw(); } else if (canEdit && await UI.confirmDialog(`No product with barcode ${code}. Add a new product?`)) { if (await editProduct(null, { barcode: code })) draw(); }
    else UI.toast('No product found', 'warning');
  });
  $el.on('click', '.list-row[data-id]', async function () {
    const p = Catalog.product(this.dataset.id);
    if (!canEdit) { location.hash = `#/stock/${encodeURIComponent(p.id)}`; return; }
    productActions(p, draw);
  });
}

async function productActions(p, redraw) {
  const subs = Catalog.substitutes(p);
  const m = UI.modal({ title: p.name, fullscreenMobile: false,
    body: `${offerText(Catalog.allSchemes(), p, null) ? `<div class="alert alert-warning py-2 small"><i class="bi bi-gift me-1"></i>Running scheme: <b>${esc(offerText(Catalog.allSchemes(), p, null))}</b></div>` : ''}<div class="row small mb-3">
        <div class="col-6">TP / ${esc(packOf(p) > 1 ? p.packUnit || 'pack' : p.unit)}: <b>${money(tradePrice(p, packOf(p)))}</b></div><div class="col-6">MRP: <b>${money(retailPrice(p, packOf(p)))}</b></div>
        ${Auth.can('reports.profit') ? `<div class="col-6">Cost: <b>${money((p.purchasePrice || 0) * packOf(p))}</b></div><div class="col-6">Margin on TP: <b>${tradePrice(p, 1) ? fmtNum(((tradePrice(p, 1) - p.purchasePrice) / tradePrice(p, 1)) * 100) + '%' : '—'}</b></div>` : ''}
        <div class="col-6">Stock: <b>${p.trackStock === false ? 'n/a' : stockText(p)}</b></div><div class="col-6">Min stock: <b>${fmtQty(p.minStock || 0)}</b></div>
        ${p.company ? `<div class="col-6">Manufacturer: <b>${esc(p.company)}</b></div>` : ''}${p.regNo ? `<div class="col-6">Reg no: <b>${esc(p.regNo)}</b></div>` : ''}
        ${p.rack ? `<div class="col-6">Rack: <b>${esc(p.rack)}</b></div>` : ''}${p.schedule && p.schedule !== 'otc' ? `<div class="col-6">Schedule: <b>${esc(Posting.SCHEDULES[p.schedule])}</b></div>` : ''}
        ${p.activeIngredient ? `<div class="col-12">Generic: <b>${esc([p.activeIngredient, p.strength].filter(Boolean).join(' '))}</b></div>` : ''}</div>
      ${subs.length ? `<h3 class="h6 small text-body-secondary">Substitutes (same generic)</h3><div class="list-card mb-3">${subs.map((x) => `<div class="list-row"><div class="main"><div class="title">${esc(x.name)}</div><div class="sub">${esc(productSub(x))}</div></div><div class="end"><div class="money">${fmtNum(x.salePrice)}</div><div class="sub ${x.stock > 0 ? '' : 'text-danger'}">${x.trackStock === false ? '' : stockText(x)}</div></div></div>`).join('')}</div>` : ''}
      ${Catalog.batches(p.id).length ? `<div class="list-card mb-3">${Catalog.batches(p.id).map((b) => `<div class="list-row"><div class="main"><div class="title">Batch ${esc(b.batchNo)}</div><div class="sub">${expiryBadge(b.expiry)}</div></div><div class="end fw-semibold">${fmtQty(b.qty)} ${esc(p.unit)}</div></div>`).join('')}</div>` : ''}
      <div class="d-grid gap-2">
        <button class="btn btn-primary btn-edit"><i class="bi bi-pencil me-1"></i>Edit product</button>
        ${Auth.can('scheme.manage') ? '<button class="btn btn-outline-secondary btn-scheme"><i class="bi bi-gift me-1"></i>Add bonus / discount scheme</button>' : ''}
        <a class="btn btn-outline-secondary" href="#/stock/${encodeURIComponent(p.id)}"><i class="bi bi-clock-history me-1"></i>Stock ledger</a>
        ${Auth.can('stock.adjust') && p.trackStock !== false ? `<a class="btn btn-outline-secondary" href="#/stock/adjust/${encodeURIComponent(p.id)}"><i class="bi bi-sliders me-1"></i>Adjust stock</a>` : ''}
        ${Auth.can('product.delete') ? '<button class="btn btn-outline-danger btn-del"><i class="bi bi-trash me-1"></i>Delete</button>' : ''}
      </div>` });
  m.$el.find('a').on('click', () => m.close());
  m.$el.find('.btn-edit').on('click', async () => { m.close(); await m.closed; if (await editProduct(p)) redraw(); });
  m.$el.find('.btn-scheme').on('click', async () => { m.close(); await m.closed; const { editScheme } = await import('./schemes.js'); if (await editScheme(null, { productId: p.id })) redraw(); });
  m.$el.find('.btn-del').on('click', async () => {
    m.close(); await m.closed;
    if (!await UI.confirmDialog(`Delete "${p.name}"? Products with transactions are deactivated instead.`, { okLabel: 'Delete', okClass: 'btn-danger' })) return;
    try { const r = await Posting.deleteProduct(p.id); UI.toast(r === 'deleted' ? 'Product deleted' : 'Product deactivated (has transactions)'); redraw(); } catch (e) { UI.toastError(e); }
  });
}

export default {
  async render(el) { await renderList(el); },
};
