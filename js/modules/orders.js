// Field orders: review, approve, turn into invoices (one by one or in bulk), pick list and sharing.
import * as idb from '../db/idb.js';
import * as UI from '../core/ui.js';
import { esc, fmtNum, fmtQty, fmtDate, fmtDateTime, today, round2, round3, debounce, AppError } from '../core/utils.js';
import { money, pager, kpiRow, statusBadge, bonusTag } from '../core/views.js';
import { getSettings } from '../core/settings.js';
import * as Auth from '../services/auth.js';
import * as Catalog from '../services/catalog.js';
import * as Dist from '../services/distribution.js';
import { printHTML } from '../printer/printer.js';

const $ = window.jQuery;
const isOpen = (o) => o.status === 'pending' || o.status === 'approved';

// Warehouse pick list: total quantity per product across orders, with rack and the batch to pick first.
function printPickList(orders) {
  const map = new Map();
  for (const o of orders) {
    for (const l of o.items) {
      const x = map.get(l.productId) || { name: l.name, units: 0, bonus: 0, orders: new Set() };
      x.units = round3(x.units + (l.qty + (l.bonus || 0)) * (l.factor || 1)); x.bonus = round3(x.bonus + (l.bonus || 0) * (l.factor || 1)); x.orders.add(o.number); map.set(l.productId, x);
    }
  }
  const rows = [...map.entries()].map(([id, x]) => ({ ...x, p: Catalog.product(id) })).sort((a, b) => (a.p?.rack || '~').localeCompare(b.p?.rack || '~') || a.name.localeCompare(b.name));
  printHTML(`<div class="print-report"><h2>${esc(getSettings().business.name)} — Warehouse pick list</h2><div>${orders.length} order(s) · ${fmtDate(today())} · ${esc(orders.map((o) => o.number).join(', '))}</div><br>
    <table><thead><tr><th>Rack</th><th>Product</th><th>Batch (first expiry)</th><th class="num">Packs</th><th class="num">Loose</th><th class="num">Incl. bonus</th><th>Picked ✓</th></tr></thead><tbody>
    ${rows.map((r) => { const n = Number(r.p?.packQty) > 1 ? Number(r.p.packQty) : 1; const b = r.p && Catalog.nextBatch(r.p.id); const packs = n > 1 ? Math.floor(r.units / n + 1e-9) : 0;
      return `<tr><td>${esc(r.p?.rack || '')}</td><td>${esc(r.name)}</td><td>${b ? `${esc(b.batchNo)}${b.expiry ? ' · ' + esc(b.expiry) : ''}` : 'NO STOCK'}</td><td class="num">${n > 1 ? fmtQty(packs) : ''}</td><td class="num">${fmtQty(r.units - packs * n)}</td><td class="num">${r.bonus ? fmtQty(r.bonus) : ''}</td><td></td></tr>`; }).join('')}
    </tbody></table></div>`, { page: 'A4' });
}

async function invoiceOne(order, { ask = true } = {}) {
  try {
    return await Dist.invoiceOrder(order.id);
  } catch (e) {
    if (!(ask && e.code === 'CREDIT' && Auth.can('credit.override'))) throw e;
    const reason = await UI.formModal({
      title: `Credit approval — ${order.number}`, submitLabel: 'Approve & invoice', submitClass: 'btn-danger',
      body: `<div class="alert alert-danger small">${(e.violations || [{ msg: e.message }]).map((v) => esc(v.msg)).join('<br>')}</div><label class="form-label">Reason for approving</label><input name="reason" class="form-control" maxlength="200">`,
      onSubmit: (v) => { if (!v.reason.trim()) throw new AppError('Type the reason for the override.'); return v.reason.trim(); },
    });
    if (!reason) return null;
    return Dist.invoiceOrder(order.id, { overrideReason: reason });
  }
}

const shortText = (s) => s.map((x) => `${x.name}: ${fmtQty(x.supplied)} of ${fmtQty(x.ordered)}`).join('; ');

async function importDialog() {
  return UI.formModal({
    title: 'Import order from salesman', submitLabel: 'Import',
    body: '<p class="small text-body-secondary">Paste the WhatsApp message containing the order code (starts with <code>DERP1:</code>).</p><textarea name="code" class="form-control font-monospace small" rows="6" placeholder="DERP1:…"></textarea>',
    onSubmit: async (v) => (await Dist.importOrderCode(v.code)).doc,
  });
}

async function renderList(el) {
  const $el = $(el);
  const filter = { status: 'open', salesman: '', q: '' };
  let all = []; const selected = new Set();
  const canInvoice = Auth.can('sale.create');
  $el.html(UI.pageHeader('Orders', `<button class="btn btn-light btn-sm btn-import"><i class="bi bi-box-arrow-in-down"></i><span class="d-none d-sm-inline"> Import</span></button><a class="btn btn-primary btn-sm" href="#/order"><i class="bi bi-plus-lg"></i> Book order</a>`) + `
    <div class="kpis"></div>
    <div class="chips mb-2">${[['open', 'Open'], ['pending', 'Pending'], ['approved', 'Approved'], ['invoiced', 'Invoiced'], ['cancelled', 'Cancelled'], ['', 'All']].map(([k, l]) => `<span class="chip ${k === 'open' ? 'active' : ''}" data-status="${k}">${l}</span>`).join('')}</div>
    <div class="filters"><input type="search" class="form-control flex-grow-2 q" placeholder="Search order no. or pharmacy…">
      <select class="form-select f-sm"><option value="">All salesmen</option>${UI.options(Catalog.allSalesmen(), '')}</select></div>
    <div class="d-flex flex-wrap gap-2 mb-2 align-items-center bulk">
      <div class="form-check mb-0 me-2"><input class="form-check-input chk-all" type="checkbox" id="chk-all"><label class="form-check-label small" for="chk-all">Select all open</label></div>
      <span class="small text-body-secondary sel-info me-auto"></span>
      ${Auth.can('order.approve') ? '<button class="btn btn-outline-primary btn-sm btn-approve" disabled><i class="bi bi-check2"></i> Approve</button>' : ''}
      <button class="btn btn-light btn-sm btn-pick" disabled><i class="bi bi-list-check"></i> Pick list</button>
      ${canInvoice ? '<button class="btn btn-primary btn-sm btn-invoice" disabled><i class="bi bi-receipt"></i> Make invoices</button>' : ''}
    </div>
    <div class="list-card list"></div>`);

  const shown = () => all.filter((o) => (!filter.status || (filter.status === 'open' ? isOpen(o) : o.status === filter.status))
    && (!filter.salesman || o.salesmanId === filter.salesman) && (!filter.q || `${o.number} ${o.customerName} ${Catalog.area(o.areaId)?.name || ''}`.toLowerCase().includes(filter.q)));
  const picked = () => all.filter((o) => selected.has(o.id) && isOpen(o));
  const syncBulk = () => {
    const p = picked();
    $el.find('.sel-info').text(p.length ? `${p.length} selected · ${getSettings().currency} ${fmtNum(p.reduce((s, o) => s + o.total, 0))}` : '');
    $el.find('.btn-approve').prop('disabled', !p.some((o) => o.status === 'pending'));
    $el.find('.btn-pick, .btn-invoice').prop('disabled', !p.length);
  };
  const draw = () => {
    const list = shown();
    pager($el.find('.list'), list, (o) => `<div class="list-row ${selected.has(o.id) ? 'selected' : ''}">
      ${isOpen(o) ? `<input class="form-check-input chk" type="checkbox" data-id="${esc(o.id)}" ${selected.has(o.id) ? 'checked' : ''} aria-label="Select ${esc(o.number)}">` : '<i class="bi bi-dot fs-4 text-body-secondary"></i>'}
      <a class="main text-reset text-decoration-none" href="#/orders/${encodeURIComponent(o.id)}"><div class="title">${esc(o.customerName)} ${statusBadge(Dist.ORDER_STATUS, o.status)} ${o.source === 'field' ? '<i class="bi bi-phone text-body-secondary" title="Imported from the field"></i>' : ''}</div>
        <div class="sub">${esc(o.number)} · ${fmtDate(o.date)} · ${o.itemCount} item(s)${o.salesmanName ? ' · ' + esc(o.salesmanName) : ''}${Catalog.area(o.areaId) ? ' · ' + esc(Catalog.area(o.areaId).name) : ''}${o.saleNo ? ' · ' + esc(o.saleNo) : ''}</div></a>
      <div class="end fw-semibold money">${fmtNum(o.total)}</div></div>`, 60, UI.emptyState('No orders here yet', 'clipboard-check', '<a class="btn btn-primary btn-sm mt-3" href="#/order">Book an order</a>'));
    syncBulk();
  };
  const load = async () => {
    all = (await idb.getAll('orders')).sort((a, b) => b.createdAt.localeCompare(a.createdAt));
    const open = all.filter(isOpen); const todays = all.filter((o) => o.date === today() && o.status !== 'cancelled');
    const done = all.filter((o) => o.status === 'invoiced');
    const ordered = done.reduce((s, o) => s + o.items.reduce((a, l) => a + l.qty * (l.factor || 1), 0), 0);
    const short = done.reduce((s, o) => s + (o.shortages || []).reduce((a, x) => a + (x.ordered - x.supplied) * (o.items.find((l) => l.productId === x.productId)?.factor || 1), 0), 0);
    $el.find('.kpis').html(kpiRow([
      { label: 'Booked today', value: money(todays.reduce((s, o) => s + o.total, 0)), icon: 'calendar-check', sub: `${todays.length} order(s)` },
      { label: 'Waiting', value: open.length, icon: 'hourglass-split', tone: open.length ? 'warning' : 'success', sub: money(open.reduce((s, o) => s + o.total, 0)) },
      { label: 'Approved', value: open.filter((o) => o.status === 'approved').length, icon: 'check2-circle', tone: 'info' },
      { label: 'Fill rate', value: ordered ? `${Math.round(((ordered - short) / ordered) * 100)}%` : '—', icon: 'speedometer2', tone: short ? 'warning' : 'success', sub: 'ordered qty supplied' },
    ]));
    draw();
  };
  await load();

  $el.on('click', '.chip[data-status]', function () { filter.status = this.dataset.status; $el.find('.chip[data-status]').removeClass('active'); $(this).addClass('active'); draw(); });
  $el.on('input', '.q', debounce(() => { filter.q = $el.find('.q').val().trim().toLowerCase(); draw(); }, 150));
  $el.on('change', '.f-sm', function () { filter.salesman = this.value; draw(); });
  $el.on('change', '.chk', function () { if (this.checked) selected.add(this.dataset.id); else selected.delete(this.dataset.id); $(this).closest('.list-row').toggleClass('selected', this.checked); syncBulk(); });
  $el.on('change', '.chk-all', function () { selected.clear(); if (this.checked) shown().filter(isOpen).forEach((o) => selected.add(o.id)); draw(); });
  $el.on('click', '.btn-import', async () => { const o = await importDialog(); if (o) { UI.toast(`${o.number} imported`); load(); } });
  $el.on('click', '.btn-pick', () => printPickList(picked()));
  $el.on('click', '.btn-approve', async () => {
    try { for (const o of picked().filter((x) => x.status === 'pending')) await Dist.setOrderStatus(o.id, 'approved'); UI.toast('Orders approved'); } catch (e) { UI.toastError(e); }
    load();
  });
  $el.on('click', '.btn-invoice', async () => {
    const list = picked().sort((a, b) => a.createdAt.localeCompare(b.createdAt));
    if (!await UI.confirmDialog(`Make invoices for ${list.length} order(s)? Stock is taken earliest expiry first, in the order the orders were booked. Orders that break credit rules are skipped.`, { okLabel: 'Make invoices' })) return;
    const done = []; const failed = [];
    UI.loading(true, 'Invoicing…');
    for (const o of list) {
      try { const r = await Dist.invoiceOrder(o.id); done.push({ o, ...r }); selected.delete(o.id); } catch (e) { failed.push({ o, msg: e.message }); }
    }
    UI.loading(false);
    await load();
    UI.modal({ title: 'Invoicing finished', body: `<p><b>${done.length}</b> invoice(s) created${failed.length ? `, <b>${failed.length}</b> skipped` : ''}.</p>
      ${done.length ? `<div class="list-card mb-3">${done.map((d) => `<a class="list-row wrap" href="#/sales/${encodeURIComponent(d.doc.id)}" data-bs-dismiss="modal"><div class="main"><div class="title">${esc(d.doc.number)} · ${esc(d.o.customerName)}</div>${d.shortages.length ? `<div class="sub text-warning-emphasis">Short: ${esc(shortText(d.shortages))}</div>` : ''}</div><div class="end money">${fmtNum(d.doc.total)}</div></a>`).join('')}</div>` : ''}
      ${failed.length ? `<div class="list-card">${failed.map((f) => `<a class="list-row wrap" href="#/orders/${encodeURIComponent(f.o.id)}" data-bs-dismiss="modal"><div class="main"><div class="title">${esc(f.o.number)} · ${esc(f.o.customerName)}</div><div class="sub text-danger">${esc(f.msg)}</div></div></a>`).join('')}</div>` : ''}`,
      footer: `${done.length ? '<a class="btn btn-primary" href="#/delivery/new" data-bs-dismiss="modal">Create load sheet</a>' : ''}<button class="btn btn-light" data-bs-dismiss="modal">Close</button>` })
      .$el.on('click', 'a[href]', function () { setTimeout(() => { location.hash = this.getAttribute('href'); }, 50); });
  });
}

async function renderDetail(el, id) {
  const $el = $(el).off();
  const o = await idb.get('orders', id);
  if (!o) { $el.html(UI.pageHeader('Order', '', '#/orders') + UI.emptyState('Order not found', 'x-circle')); return; }
  const open = isOpen(o);
  const reserved = await Dist.reservedUnits(o.id);
  const c = Catalog.party('customers', o.customerId);
  $el.html(UI.pageHeader(o.number, `
      <button class="btn btn-success btn-sm btn-wa"><i class="bi bi-whatsapp"></i><span class="d-none d-sm-inline"> WhatsApp</span></button>
      <div class="dropdown"><button class="btn btn-light btn-sm" data-bs-toggle="dropdown" aria-label="Actions"><i class="bi bi-three-dots-vertical"></i></button><ul class="dropdown-menu dropdown-menu-end">
        ${open ? `<li><a class="dropdown-item" href="#/order/edit/${encodeURIComponent(o.id)}"><i class="bi bi-pencil me-2"></i>Edit</a></li>` : ''}
        <li><button class="dropdown-item btn-share"><i class="bi bi-send me-2"></i>Send order code to office</button></li>
        <li><button class="dropdown-item btn-pick"><i class="bi bi-list-check me-2"></i>Print pick list</button></li>
        ${open ? '<li><button class="dropdown-item text-danger btn-cancel"><i class="bi bi-x-circle me-2"></i>Cancel order</button></li>' : ''}
        ${o.status === 'cancelled' ? '<li><button class="dropdown-item btn-reopen"><i class="bi bi-arrow-counterclockwise me-2"></i>Reopen</button></li>' : ''}
      </ul></div>`, '#/orders') + `
    <div class="card mb-3"><div class="card-body d-flex flex-wrap gap-3 align-items-center">
      <div class="flex-grow-1"><a class="fw-bold fs-5 text-decoration-none" href="#/customers/${encodeURIComponent(o.customerId)}">${esc(o.customerName)}</a>
        <div class="small text-body-secondary">${esc([Catalog.area(o.areaId)?.name, c?.phone, o.salesmanName && 'Booked by ' + o.salesmanName].filter(Boolean).join(' · '))}</div>
        <div class="small text-body-secondary">${fmtDateTime(o.createdAt)}${o.deliveryDate ? ` · deliver ${fmtDate(o.deliveryDate)}` : ''}${o.note ? ' · ' + esc(o.note) : ''}</div></div>
      <div class="text-end">${statusBadge(Dist.ORDER_STATUS, o.status)}<div class="fs-4 fw-bold money">${money(o.total)}</div></div>
      <div class="w-100 d-flex flex-wrap gap-2">
        ${o.status === 'pending' && Auth.can('order.approve') ? '<button class="btn btn-outline-primary btn-approve"><i class="bi bi-check2 me-1"></i>Approve</button>' : ''}
        ${open && Auth.can('sale.create') ? '<button class="btn btn-primary btn-invoice"><i class="bi bi-receipt me-1"></i>Make invoice</button>' : ''}
        ${o.saleId ? `<a class="btn btn-outline-primary" href="#/sales/${encodeURIComponent(o.saleId)}"><i class="bi bi-receipt me-1"></i>Invoice ${esc(o.saleNo)}</a>` : ''}
      </div></div></div>
    ${o.status === 'cancelled' && o.cancelReason ? `<div class="alert alert-secondary py-2">Cancelled: ${esc(o.cancelReason)}</div>` : ''}
    ${o.shortages?.length ? `<div class="alert alert-warning py-2 small"><b>Supplied short:</b> ${esc(shortText(o.shortages))}</div>` : ''}
    <div class="card"><div class="card-body p-0"><div class="table-responsive"><table class="table table-sm table-report mb-0 align-middle">
      <thead><tr><th>Product</th><th class="num">Qty</th><th class="num">Bonus</th><th class="num">Rate</th><th class="num">Disc</th><th class="num">Amount</th>${open ? '<th class="num">Available</th>' : ''}</tr></thead>
      <tbody>${o.items.map((l) => {
        const p = Catalog.product(l.productId); const f = l.factor || 1;
        const avail = p ? Math.max(0, Catalog.availableUnits(p.id) - (reserved.get(p.id) || 0)) / f : 0;
        return `<tr><td>${esc(l.name)}${l.schemeName ? `<div class="small text-warning-emphasis">${esc(l.schemeName)}</div>` : ''}</td><td class="num">${fmtQty(l.qty)} ${esc(l.unit || '')}</td><td class="num">${bonusTag(l.bonus)}</td><td class="num">${fmtNum(l.rate)}</td><td class="num">${l.discount ? fmtNum(l.discount) : ''}</td><td class="num">${fmtNum(l.amount ?? round2(l.qty * l.rate - l.discount))}</td>
          ${open ? `<td class="num ${p && p.trackStock !== false && avail < l.qty + (l.bonus || 0) ? 'text-danger fw-semibold' : ''}">${p?.trackStock === false ? '—' : fmtQty(Math.floor(avail * 100) / 100)}</td>` : ''}</tr>`;
      }).join('')}</tbody>
      <tfoot>${o.discount ? `<tr><td colspan="5">Bill discount</td><td class="num">−${fmtNum(o.discount)}</td>${open ? '<td></td>' : ''}</tr>` : ''}${o.tax || o.advTax ? `<tr><td colspan="5">Taxes</td><td class="num">${fmtNum((o.tax || 0) + (o.advTax || 0))}</td>${open ? '<td></td>' : ''}</tr>` : ''}
        <tr class="fw-bold"><td colspan="5">Order total</td><td class="num">${money(o.total)}</td>${open ? '<td></td>' : ''}</tr></tfoot></table></div></div></div>`);

  const again = () => renderDetail(el, id);
  $el.on('click', '.btn-approve', async () => { try { await Dist.setOrderStatus(id, 'approved'); UI.toast('Order approved'); again(); } catch (e) { UI.toastError(e); } });
  $el.on('click', '.btn-reopen', async () => { try { await Dist.setOrderStatus(id, 'pending'); again(); } catch (e) { UI.toastError(e); } });
  $el.on('click', '.btn-cancel', async () => {
    const reason = await UI.formModal({ title: `Cancel ${o.number}`, submitLabel: 'Cancel order', submitClass: 'btn-danger', body: '<label class="form-label">Reason</label><input name="reason" class="form-control">', onSubmit: (v) => v.reason.trim() || 'Cancelled' });
    if (reason) try { await Dist.setOrderStatus(id, 'cancelled', reason); again(); } catch (e) { UI.toastError(e); }
  });
  $el.on('click', '.btn-invoice', async function () {
    $(this).prop('disabled', true);
    try {
      const r = await invoiceOne(o);
      if (!r) { $(this).prop('disabled', false); return; }
      UI.toast(`${r.doc.number} created${r.shortages.length ? ' with short supply' : ''}`, r.shortages.length ? 'warning' : 'success');
      location.hash = `#/sales/${r.doc.id}`;
    } catch (e) { UI.toastError(e); $(this).prop('disabled', false); }
  });
  $el.on('click', '.btn-pick', () => printPickList([o]));
  $el.on('click', '.btn-wa', async () => (await import('../services/whatsapp.js')).shareOrder(o));
  $el.on('click', '.btn-share', async () => {
    const WA = await import('../services/whatsapp.js');
    await WA.compose({ title: 'Send order to office', name: 'Office', phone: getSettings().whatsapp.ownerPhone, kind: 'order',
      text: `Order ${o.number} — ${o.customerName}\n${o.itemCount} item(s), ${money(o.total).replace(/&amp;/g, '&')}\n\n${Dist.orderShareCode(o)}` });
  });
}

export default {
  async render(el, { params }) {
    Auth.require('order.manage');
    if (params[0]) await renderDetail(el, params[0]); else await renderList(el);
  },
};
