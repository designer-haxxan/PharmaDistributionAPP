// Delivery: load sheets for delivery men, printed loading/delivery sheets and cash settlement.
import * as idb from '../db/idb.js';
import * as UI from '../core/ui.js';
import { esc, fmtNum, fmtQty, fmtDate, today, uuid, num, round2, round3, AppError } from '../core/utils.js';
import { money, pager, kpiRow, statusBadge, fmtExpiry } from '../core/views.js';
import { getSettings } from '../core/settings.js';
import * as Catalog from '../services/catalog.js';
import * as Posting from '../services/posting.js';
import * as Dist from '../services/distribution.js';
import { printHTML } from '../printer/printer.js';
import * as Printer from '../printer/printer.js';

const $ = window.jQuery;
const LS_STATUS = { open: ['Out for delivery', 'info'], closed: ['Settled', 'success'], cancelled: ['Cancelled', 'secondary'] };
const LINE_STATUS = { dispatched: ['On the way', 'info'], delivered: ['Delivered', 'success'], undelivered: ['Not delivered', 'danger'] };
const pendingSales = async () => (await idb.getAll('sales')).filter((s) => s.status !== 'void' && s.customerId && s.delivery?.status === 'pending');

async function printLoading(ls) {
  const map = new Map();
  for (const line of ls.lines) {
    for (const i of await idb.getAllByIndex('saleItems', 'saleId', line.saleId)) {
      for (const b of i.batches?.length ? i.batches : [{ batchNo: '', expiry: '', qty: i.baseQty + (i.bonusBase || 0), free: i.bonusBase || 0 }]) {
        const key = i.productId + '|' + b.batchNo;
        const x = map.get(key) || { productId: i.productId, name: i.name, batchNo: b.batchNo, expiry: b.expiry, units: 0, free: 0 };
        x.units = round3(x.units + b.qty); x.free = round3(x.free + (b.free || 0)); map.set(key, x);
      }
    }
  }
  const rows = [...map.values()].sort((a, b) => a.name.localeCompare(b.name));
  printHTML(`<div class="print-report"><h2>${esc(getSettings().business.name)} — Loading sheet ${esc(ls.number)}</h2>
    <div>${fmtDate(ls.date)} · Delivery man: <b>${esc(ls.deliveryManName)}</b>${ls.vehicle ? ' · Vehicle: ' + esc(ls.vehicle) : ''} · ${ls.lines.length} invoice(s)</div><br>
    <table><thead><tr><th>#</th><th>Product</th><th>Batch</th><th>Expiry</th><th class="num">Packs</th><th class="num">Loose</th><th class="num">Of which bonus</th><th>Loaded ✓</th></tr></thead><tbody>
    ${rows.map((r, n) => { const p = Catalog.product(r.productId); const size = Number(p?.packQty) > 1 ? Number(p.packQty) : 1; const packs = size > 1 ? Math.floor(r.units / size + 1e-9) : 0;
      return `<tr><td>${n + 1}</td><td>${esc(r.name)}${p?.coldChain ? ' <b>[COLD CHAIN]</b>' : ''}</td><td>${esc(r.batchNo)}</td><td>${r.expiry ? esc(fmtExpiry(r.expiry)) : ''}</td><td class="num">${size > 1 ? `${fmtQty(packs)} ${esc(p.packUnit || '')}` : ''}</td><td class="num">${fmtQty(r.units - packs * size)}</td><td class="num">${r.free ? fmtQty(r.free) : ''}</td><td></td></tr>`; }).join('')}
    </tbody></table><div class="invoice"><div class="signs"><div>Store keeper</div><div>Delivery man</div><div>Checked by</div></div></div></div>`, { page: 'A4' });
}

async function printDeliverySheet(ls) {
  const aging = await Posting.customerAging();
  const rows = ls.lines.map((l) => { const bal = aging.get(l.customerId)?.balance || 0; return { ...l, previous: round2(Math.max(0, bal - l.balance)), c: Catalog.party('customers', l.customerId) }; });
  printHTML(`<div class="print-report"><h2>${esc(getSettings().business.name)} — Delivery &amp; recovery sheet ${esc(ls.number)}</h2>
    <div>${fmtDate(ls.date)} · Delivery man: <b>${esc(ls.deliveryManName)}</b>${ls.vehicle ? ' · ' + esc(ls.vehicle) : ''}</div><br>
    <table><thead><tr><th>#</th><th>Invoice</th><th>Pharmacy</th><th>Area / phone</th><th class="num">Invoice amount</th><th class="num">Previous balance</th><th class="num">Cash received</th><th>Signature / stamp</th></tr></thead><tbody>
    ${rows.map((r, n) => `<tr><td>${n + 1}</td><td>${esc(r.saleNo)}</td><td>${esc(r.customerName)}</td><td>${esc([r.areaName, r.c?.phone].filter(Boolean).join(' · '))}</td><td class="num">${fmtNum(r.total)}</td><td class="num">${fmtNum(r.previous)}</td><td style="width:90px"></td><td style="width:130px;height:28px"></td></tr>`).join('')}
    <tr><td colspan="4"><b>Total</b></td><td class="num"><b>${fmtNum(ls.total)}</b></td><td class="num"><b>${fmtNum(rows.reduce((s, r) => s + r.previous, 0))}</b></td><td></td><td></td></tr></tbody></table></div>`, { page: 'A4 landscape' });
}

async function renderList(el) {
  const $el = $(el);
  const [sheets, pending] = await Promise.all([idb.getAll('loadsheets'), pendingSales()]);
  sheets.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  const open = sheets.filter((s) => s.status === 'open');
  const onRoad = open.reduce((s, l) => s + l.lines.filter((x) => x.status === 'dispatched').reduce((a, x) => a + x.total, 0), 0);
  $el.html(UI.pageHeader('Delivery & load sheets', '<a class="btn btn-primary btn-sm" href="#/delivery/new"><i class="bi bi-plus-lg"></i> New load sheet</a>') + kpiRow([
    { label: 'Waiting for dispatch', value: pending.length, icon: 'box-seam', tone: pending.length ? 'warning' : 'success', sub: money(pending.reduce((s, x) => s + x.total, 0)), href: '#/delivery/new' },
    { label: 'On the road', value: open.length, icon: 'truck', tone: 'info', sub: money(onRoad) },
    { label: 'Delivered today', value: sheets.filter((s) => s.date === today()).reduce((a, s) => a + s.lines.filter((l) => l.status === 'delivered').length, 0), icon: 'check2-all', tone: 'success' },
    { label: 'Collected today', value: money(sheets.filter((s) => s.date === today()).reduce((a, s) => a + (s.cash || 0), 0)), icon: 'cash-stack' },
  ]) + '<div class="list-card list"></div>');
  pager($el.find('.list'), sheets, (s) => {
    const done = s.lines.filter((l) => l.status !== 'dispatched').length;
    return `<a class="list-row" href="#/delivery/${encodeURIComponent(s.id)}"><div class="thumb"><i class="bi bi-truck"></i></div><div class="main"><div class="title">${esc(s.number)} · ${esc(s.deliveryManName)} ${statusBadge(LS_STATUS, s.status)}</div><div class="sub">${fmtDate(s.date)} · ${s.lines.length} invoice(s) · ${done} settled${s.vehicle ? ' · ' + esc(s.vehicle) : ''}</div></div><div class="end"><div class="fw-semibold money">${fmtNum(s.total)}</div>${s.cash ? `<div class="sub text-success">cash ${fmtNum(s.cash)}</div>` : ''}</div></a>`;
  }, 40, UI.emptyState('No load sheets yet. Invoices marked "Send on load sheet" wait here for dispatch.', 'truck'));
}

async function renderNew(el) {
  const $el = $(el);
  const all = (await pendingSales()).sort((a, b) => (a.areaName || '~').localeCompare(b.areaName || '~') || a.createdAt.localeCompare(b.createdAt));
  const men = Catalog.allSalesmen({ activeOnly: true }).sort((a, b) => (b.role === 'delivery') - (a.role === 'delivery'));
  const selected = new Set(); const id = uuid();
  const areas = [...new Set(all.map((s) => s.areaName).filter(Boolean))].sort();
  $el.html(UI.pageHeader('New load sheet', '', '#/delivery') + `
    <div class="card mb-3"><div class="card-body"><div class="row g-2">
      <div class="col-md-4"><label class="form-label">Delivery man *</label><select class="form-select f-man"><option value="">Select…</option>${men.map((m) => `<option value="${esc(m.id)}">${esc(m.name)} — ${esc(Dist.SALESMAN_ROLES[m.role])}</option>`).join('')}</select>${men.length ? '' : '<div class="form-text"><a href="#/salesmen">Add a delivery man first</a></div>'}</div>
      <div class="col-6 col-md-2"><label class="form-label">Vehicle</label><input class="form-control f-veh" placeholder="e.g. LEA-1234"></div>
      <div class="col-6 col-md-2"><label class="form-label">Date</label><input type="date" class="form-control f-date" value="${today()}"></div>
      <div class="col-md-4"><label class="form-label">Show area</label><select class="form-select f-area"><option value="">All areas</option>${areas.map((a) => `<option>${esc(a)}</option>`).join('')}</select></div>
    </div></div></div>
    <div class="d-flex align-items-center gap-2 mb-2"><div class="form-check mb-0 me-auto"><input class="form-check-input chk-all" type="checkbox" id="ls-all"><label class="form-check-label small" for="ls-all">Select all shown</label></div><span class="small text-body-secondary info"></span><button class="btn btn-primary btn-create" disabled><i class="bi bi-truck me-1"></i>Create load sheet</button></div>
    <div class="list-card list"></div>`);
  const shown = () => all.filter((s) => !$el.find('.f-area').val() || s.areaName === $el.find('.f-area').val());
  const sync = () => {
    const p = all.filter((s) => selected.has(s.id));
    $el.find('.info').text(p.length ? `${p.length} invoice(s) · ${getSettings().currency} ${fmtNum(p.reduce((a, s) => a + s.total, 0))}` : '');
    $el.find('.btn-create').prop('disabled', !p.length);
  };
  const draw = () => {
    $el.find('.list').html(shown().map((s) => `<label class="list-row ${selected.has(s.id) ? 'selected' : ''}"><input class="form-check-input chk" type="checkbox" data-id="${esc(s.id)}" ${selected.has(s.id) ? 'checked' : ''}>
      <div class="main"><div class="title">${esc(s.customerName)}</div><div class="sub">${esc(s.number)} · ${fmtDate(s.date)} · ${s.itemCount} item(s)${s.areaName ? ' · ' + esc(s.areaName) : ''}${s.salesmanName ? ' · ' + esc(s.salesmanName) : ''}${s.delivery.lastLoadsheetId ? ' · <span class="text-danger">returned undelivered</span>' : ''}</div></div>
      <div class="end fw-semibold money">${fmtNum(s.total)}</div></label>`).join('') || UI.emptyState('No invoices waiting for dispatch', 'check2-circle'));
    sync();
  };
  draw();
  $el.on('change', '.f-area', draw);
  $el.on('change', '.chk', function () { if (this.checked) selected.add(this.dataset.id); else selected.delete(this.dataset.id); $(this).closest('.list-row').toggleClass('selected', this.checked); sync(); });
  $el.on('change', '.chk-all', function () { shown().forEach((s) => (this.checked ? selected.add(s.id) : selected.delete(s.id))); draw(); });
  $el.on('click', '.btn-create', async function () {
    $(this).prop('disabled', true);
    try {
      const ls = await Dist.createLoadSheet({ id, deliveryManId: $el.find('.f-man').val(), vehicle: $el.find('.f-veh').val(), date: $el.find('.f-date').val(), saleIds: all.filter((s) => selected.has(s.id)).map((s) => s.id) });
      UI.toast(`${ls.number} created`); location.hash = `#/delivery/${ls.id}`;
    } catch (e) { UI.toastError(e); $(this).prop('disabled', false); }
  });
}

async function renderDetail(el, id) {
  const $el = $(el).off();
  const ls = await idb.get('loadsheets', id);
  if (!ls) { $el.html(UI.pageHeader('Load sheet', '', '#/delivery') + UI.emptyState('Not found', 'x-circle')); return; }
  const open = ls.status === 'open';
  $el.html(UI.pageHeader(`${ls.number} · ${ls.deliveryManName}`, `<button class="btn btn-light btn-sm btn-loading"><i class="bi bi-box-seam"></i><span class="d-none d-md-inline"> Loading sheet</span></button>
      <button class="btn btn-light btn-sm btn-sheet"><i class="bi bi-card-checklist"></i><span class="d-none d-md-inline"> Delivery sheet</span></button>
      <button class="btn btn-light btn-sm btn-invoices"><i class="bi bi-printer"></i><span class="d-none d-md-inline"> Invoices</span></button>
      ${open ? '<button class="btn btn-outline-danger btn-sm btn-cancel" title="Cancel load sheet"><i class="bi bi-x-circle"></i></button>' : ''}`, '#/delivery') + kpiRow([
    { label: 'Invoices', value: ls.lines.length, icon: 'receipt' },
    { label: 'Load value', value: money(ls.total), icon: 'box-seam', tone: 'info' },
    { label: 'Delivered', value: ls.lines.filter((l) => l.status === 'delivered').length, icon: 'check2-all', tone: 'success' },
    { label: 'Cash collected', value: money(ls.cash || 0), icon: 'cash-stack', tone: 'warning' },
  ]) + `<div class="d-flex flex-wrap gap-2 align-items-center mb-2"><div class="me-auto small text-body-secondary">${statusBadge(LS_STATUS, ls.status)} ${fmtDate(ls.date)}${ls.vehicle ? ' · ' + esc(ls.vehicle) : ''}</div>
      ${open ? '<button class="btn btn-light btn-sm btn-all"><i class="bi bi-check2-all"></i> Mark all delivered</button>' : ''}</div>
    <div class="list-card mb-3">${ls.lines.map((l) => `<div class="list-row wrap flex-wrap" data-id="${esc(l.saleId)}">
      <div class="main" style="min-width:200px"><div class="title">${esc(l.customerName)}</div><div class="sub"><a href="#/sales/${encodeURIComponent(l.saleId)}">${esc(l.saleNo)}</a>${l.areaName ? ' · ' + esc(l.areaName) : ''} · credit ${fmtNum(l.balance)}</div></div>
      <div class="end fw-semibold money">${fmtNum(l.total)}</div>
      ${open && l.status === 'dispatched' ? `<div class="d-flex gap-2 w-100 justify-content-end">
          <select class="form-select form-select-sm st" style="width:auto"><option value="">Pending</option><option value="delivered">Delivered</option><option value="undelivered">Not delivered</option></select>
          <input class="form-control form-control-sm cash text-end" style="width:130px" inputmode="decimal" placeholder="Cash received" disabled></div>`
      : `<div>${statusBadge(LINE_STATUS, l.status)}${l.cash ? ` <span class="small text-success">cash ${fmtNum(l.cash)}</span>` : ''}</div>`}</div>`).join('')}</div>
    ${open ? '<div class="card"><div class="card-body d-flex flex-wrap gap-3 align-items-center"><div class="me-auto"><div class="kpi-label">Cash to be received now</div><div class="fs-4 fw-bold money settle-total">0.00</div></div><button class="btn btn-primary btn-lg btn-settle"><i class="bi bi-check2-circle me-1"></i>Save settlement</button></div></div><div class="form-text">Cash is receipted against each invoice into the delivery man\'s cash account. Use <b>Cash book → Transfer</b> (or the salesman page) when it is handed over. Goods not delivered return to the dispatch queue; void or return the invoice if the order is refused.</div>' : ''}`);

  const sum = () => $el.find('.settle-total').text(fmtNum($el.find('.cash:enabled').toArray().reduce((s, i) => s + num(i.value), 0)));
  const setRow = ($row, status) => { $row.find('.st').val(status); $row.find('.cash').prop('disabled', status !== 'delivered'); if (status !== 'delivered') $row.find('.cash').val(''); sum(); };
  $el.on('change', '.st', function () { setRow($(this).closest('[data-id]'), this.value); });
  $el.on('input', '.cash', sum);
  $el.on('click', '.btn-all', () => $el.find('[data-id]').each(function () { if ($(this).find('.st').length) setRow($(this), 'delivered'); }));
  $el.on('click', '.btn-settle', async function () {
    const results = $el.find('[data-id]').toArray().map((n) => ({ saleId: n.dataset.id, status: $(n).find('.st').val(), cash: $(n).find('.cash').val() })).filter((r) => r.status);
    $(this).prop('disabled', true);
    try {
      if (results.some((r) => num(r.cash) < 0)) throw new AppError('Cash cannot be negative.');
      await Dist.settleLoadSheet(id, results); UI.toast('Settlement saved'); renderDetail(el, id);
    } catch (e) { UI.toastError(e); $(this).prop('disabled', false); }
  });
  $el.on('click', '.btn-loading', () => printLoading(ls));
  $el.on('click', '.btn-sheet', () => printDeliverySheet(ls));
  $el.on('click', '.btn-invoices', async () => {
    const docs = (await Promise.all(ls.lines.map((l) => idb.get('sales', l.saleId)))).filter((d) => d && d.status !== 'void');
    Printer.printInvoices(docs);
  });
  $el.on('click', '.btn-cancel', async () => {
    if (!await UI.confirmDialog(`Cancel ${ls.number}? Its invoices go back to the dispatch queue.`, { okLabel: 'Cancel load sheet', okClass: 'btn-danger' })) return;
    try { await Dist.cancelLoadSheet(id); UI.toast('Load sheet cancelled'); renderDetail(el, id); } catch (e) { UI.toastError(e); }
  });
}

export default {
  async render(el, { params }) {
    if (params[0] === 'new') await renderNew(el);
    else if (params[0]) await renderDetail(el, params[0]);
    else await renderList(el);
  },
};
