// Sales, purchases and returns: history lists, document views, returns and voiding.
import * as idb from '../db/idb.js';
import * as UI from '../core/ui.js';
import { esc, fmtNum, fmtQty, fmtDate, fmtDateTime, fmtTime, today, uuid, num, round2, AppError, debounce } from '../core/utils.js';
import { money, dateFilter, bindDateFilter, pager, fmtExpiry, statusBadge as stateBadge, bonusTag, DELIVERY_STATUS } from '../core/views.js';
import * as Catalog from '../services/catalog.js';
import * as Auth from '../services/auth.js';
import * as Posting from '../services/posting.js';
import * as Printer from '../printer/printer.js';

const $ = window.jQuery;
const loadWA = () => import('../services/whatsapp.js');

// "Batch X · Exp …" details under a document line.
function batchLine(i) {
  const list = i.batches?.length ? i.batches : i.batchNo ? [{ batchNo: i.batchNo, expiry: i.expiry, qty: i.qty }] : [];
  const shown = list.filter((b) => b.batchNo !== 'OPENING' || b.expiry);
  if (!shown.length) return '';
  return `<div class="small text-body-secondary">${shown.map((b) => `Batch ${esc(b.batchNo)}${b.expiry ? ` · exp ${esc(fmtExpiry(b.expiry))}` : ''}${list.length > 1 ? ` (${fmtQty(b.qty)})` : ''}`).join('<br>')}</div>`;
}

const K = {
  sale: { store: 'sales', items: 'saleItems', fk: 'saleId', list: 'sales', party: 'customerName', partyId: 'customerId', partyRoute: 'customers', label: 'Invoice', retKind: 'saleReturn', retStore: 'saleReturns', editRoute: 'pos' },
  purchase: { store: 'purchases', items: 'purchaseItems', fk: 'purchaseId', list: 'purchases', party: 'supplierName', partyId: 'supplierId', partyRoute: 'suppliers', label: 'Purchase', retKind: 'purchaseReturn', retStore: 'purchaseReturns', editRoute: 'purchase' },
};

function statusBadge(d) {
  if (d.status === 'void') return '<span class="badge text-bg-danger">Void</span>';
  if (d.balance > 0.004) return `<span class="badge text-bg-warning">${d.paid > 0 ? 'Partial' : 'Credit'}</span>`;
  return '';
}

// ---------- lists ----------
async function renderList(el, kind) {
  const k = K[kind];
  const $el = $(el);
  let from = today(); let to = today();
  const newBtn = kind === 'sale' ? (Auth.can('sale.create') ? '<a class="btn btn-primary btn-sm" href="#/pos"><i class="bi bi-plus-lg"></i> New invoice</a>' : '')
    : '<a class="btn btn-primary btn-sm" href="#/purchase/new"><i class="bi bi-plus-lg"></i> New purchase</a>';
  $el.html(UI.pageHeader(kind === 'sale' ? 'Invoices' : 'Purchases', (kind === 'sale' ? '<button class="btn btn-light btn-sm btn-print-all" title="Print the invoices shown"><i class="bi bi-printer"></i><span class="d-none d-sm-inline"> Print all</span></button>' : '') + newBtn) + dateFilter(from, to, `<div class="flex-grow-2"><label class="form-label small mb-0">Search</label><input type="search" name="q" class="form-control form-control-sm" placeholder="Number or ${kind === 'sale' ? 'pharmacy' : 'company'}"></div>
      ${kind === 'sale' ? `<div><label class="form-label small mb-0">Salesman</label><select name="salesman" class="form-select form-select-sm"><option value="">All</option>${UI.options(Catalog.allSalesmen(), '')}</select></div>` : ''}
      <div><label class="form-label small mb-0">Status</label><select name="status" class="form-select form-select-sm"><option value="">All</option><option value="due">Unpaid / partial</option>${kind === 'sale' ? '<option value="pending">To dispatch</option><option value="dispatched">On the way</option>' : ''}<option value="void">Void</option></select></div>`) + `
    <div class="row g-2 mb-2 summary"></div><div class="list-card list"></div>`);
  let docs = []; let shown = [];
  const draw = () => {
    const q = ($el.find('[name=q]').val() || '').toLowerCase();
    const s = $el.find('[name=status]').val();
    const sm = $el.find('[name=salesman]').val();
    const list = docs.filter((d) => (!q || `${d.number} ${d[k.party]}`.toLowerCase().includes(q)) && (!sm || d.salesmanId === sm)
      && (!s || (s === 'void' ? d.status === 'void' : d.status !== 'void' && (s === 'due' ? d.balance > 0.004 : d.delivery?.status === s))));
    shown = list;
    const live = list.filter((d) => d.status !== 'void');
    const tot = live.reduce((a, d) => a + d.total, 0); const paid = live.reduce((a, d) => a + d.paid, 0);
    $el.find('.summary').html([['Documents', live.length, false], ['Total', tot, true], ['Paid', paid, true], ['Due', tot - paid, true]]
      .map(([l, v, m]) => `<div class="col-6 col-md-3"><div class="card stat-card"><div class="card-body py-2"><div class="stat-label">${l}</div><div class="fw-bold money">${m ? money(v) : v}</div></div></div></div>`).join(''));
    pager($el.find('.list'), list, (d) => `<a class="list-row" href="#/${k.list}/${encodeURIComponent(d.id)}">
      <div class="main"><div class="title">${esc(d[k.party])} ${statusBadge(d)} ${d.status !== 'void' && d.delivery && d.delivery.status !== 'delivered' && d.customerId ? stateBadge(DELIVERY_STATUS, d.delivery.status) : ''}</div><div class="sub">${esc(d.number)} · ${d.date === today() ? fmtTime(d.createdAt) : fmtDate(d.date)} · ${d.itemCount} item(s)${d.salesmanName ? ' · ' + esc(d.salesmanName) : ''}</div></div>
      <div class="end"><div class="fw-semibold money ${d.status === 'void' ? 'text-decoration-line-through text-body-secondary' : ''}">${fmtNum(d.total)}</div>${d.balance > 0.004 && d.status !== 'void' ? `<div class="sub text-warning-emphasis">due ${fmtNum(d.balance)}</div>` : ''}</div></a>`,
    50, UI.emptyState(`No ${kind === 'sale' ? 'sales' : 'purchases'} found for this period`, 'receipt'));
  };
  const load = async () => {
    docs = (await idb.getAllByIndex(k.store, 'date', IDBKeyRange.bound(from, to))).sort((a, b) => b.date.localeCompare(a.date) || b.createdAt.localeCompare(a.createdAt));
    draw();
  };
  bindDateFilter($el, (f, t) => { from = f; to = t; load(); });
  $el.on('input', '[name=q]', debounce(draw, 150));
  $el.on('change', '[name=status], [name=salesman]', draw);
  $el.on('click', '.btn-print-all', async () => {
    const list = shown.filter((d) => d.status !== 'void');
    if (!list.length) return UI.toast('Nothing to print', 'info');
    if (list.length > 20 && !await UI.confirmDialog(`Print ${list.length} invoices?`, { okLabel: 'Print' })) return;
    Printer.printInvoices(list.slice().reverse());
  });
  await load();
}

// ---------- document view ----------
async function renderDoc(el, kind, id) {
  const k = K[kind];
  const $el = $(el).off();
  const d = await idb.get(k.store, id);
  if (!d) { $el.html(UI.pageHeader(k.label, '', `#/${k.list}`) + UI.emptyState('Document not found', 'x-circle')); return; }
  const items = d.status === 'void' ? (d.voidedItems || []) : await idb.getAllByIndex(k.items, k.fk, id);
  items.sort((a, b) => a.line - b.line);
  const returns = (await idb.getAllByIndex(k.retStore, k.fk, id)).sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  const liveReturns = returns.filter((r) => r.status !== 'void');
  const isVoid = d.status === 'void';
  const canEdit = !isVoid && !liveReturns.length && Auth.can(kind === 'sale' ? 'sale.edit' : 'purchase.manage');
  const canReturn = !isVoid && Auth.can(kind === 'sale' ? 'sale.return' : 'purchase.manage');
  const canVoid = !isVoid && !liveReturns.length && Auth.can(kind === 'sale' ? 'sale.void' : 'purchase.manage');
  const partyLink = d[k.partyId] ? `<a href="#/${k.partyRoute}/${encodeURIComponent(d[k.partyId])}">${esc(d[k.party])}</a>` : esc(d[k.party]);
  $el.html(UI.pageHeader(d.number, `${kind === 'sale' ? '<button class="btn btn-success btn-sm btn-wa"><i class="bi bi-whatsapp"></i><span class="d-none d-sm-inline"> WhatsApp</span></button>' : ''}<button class="btn btn-light btn-sm btn-print"><i class="bi bi-printer"></i><span class="d-none d-sm-inline"> Print</span></button>
      <div class="dropdown"><button class="btn btn-light btn-sm" data-bs-toggle="dropdown" aria-label="Actions"><i class="bi bi-three-dots-vertical"></i></button><ul class="dropdown-menu dropdown-menu-end">
        ${canEdit ? `<li><a class="dropdown-item" href="#/${k.editRoute}/edit/${encodeURIComponent(id)}"><i class="bi bi-pencil me-2"></i>Edit</a></li>` : ''}
        ${canReturn ? `<li><button class="dropdown-item btn-return"><i class="bi bi-arrow-return-left me-2"></i>Return items</button></li>` : ''}
        ${canVoid ? `<li><button class="dropdown-item text-danger btn-void"><i class="bi bi-x-circle me-2"></i>Void</button></li>` : ''}
        ${!canEdit && !canReturn && !canVoid ? '<li><span class="dropdown-item-text small text-body-secondary">No actions available</span></li>' : ''}
      </ul></div>`, `#/${k.list}`) + `
    ${isVoid ? `<div class="alert alert-danger">Voided ${fmtDateTime(d.voidedAt)} by ${esc(d.voidedBy)}${d.voidReason ? ': ' + esc(d.voidReason) : ''}. Stock and ledger effects were reversed.</div>` : ''}
    <div class="row g-3">
      <div class="col-lg-8">
        <div class="card mb-3"><div class="card-body">
          <div class="d-flex justify-content-between flex-wrap gap-2 mb-2">
            <div><div class="small text-body-secondary">${kind === 'sale' ? 'Pharmacy' : 'Company'}</div><div class="fw-semibold">${partyLink}</div>${d.salesmanName || d.areaName ? `<div class="small text-body-secondary">${esc([d.areaName, d.salesmanName].filter(Boolean).join(' · '))}</div>` : ''}</div>
            <div class="text-end"><div class="small text-body-secondary">Date</div><div>${fmtDate(d.date)} <span class="text-body-secondary small">${fmtTime(d.createdAt)}</span></div></div>
          </div>
          <div class="table-responsive"><table class="table table-sm table-report mb-0">
            <thead><tr><th>Item</th><th class="num">Qty</th><th class="num">Bonus</th><th class="num">Rate</th><th class="num">Disc</th><th class="num">Amount</th></tr></thead>
            <tbody>${items.map((i) => `<tr><td>${esc(i.name)}${i.schemeName ? `<div class="small text-warning-emphasis">${esc(i.schemeName)}</div>` : ''}${batchLine(i)}</td><td class="num">${fmtQty(i.qty)} ${esc(i.unit || '')}</td><td class="num">${bonusTag(i.bonus)}</td><td class="num">${fmtNum(i.rate)}</td><td class="num">${i.discount ? `${fmtNum(i.discount)}${i.discPct ? `<div class="small text-body-secondary">${fmtQty(i.discPct)}%</div>` : ''}` : ''}</td><td class="num">${fmtNum(i.amount)}</td></tr>`).join('')}</tbody>
          </table></div></div></div>
        ${returns.length ? `<h2 class="h6">Returns</h2><div class="list-card mb-3">${returns.map((r) => `<a class="list-row" href="#/returns/${kind}/${encodeURIComponent(r.id)}"><div class="main"><div class="title">${esc(r.number)} ${r.status === 'void' ? '<span class="badge text-bg-danger">Void</span>' : ''}</div><div class="sub">${fmtDate(r.date)} · ${r.items.length} item(s)</div></div><div class="end money">${fmtNum(r.total)}</div></a>`).join('')}</div>` : ''}
      </div>
      <div class="col-lg-4">
        <div class="card mb-3"><div class="card-body">
          <table class="table table-sm mb-0 table-borderless">
            <tr><td>Subtotal</td><td class="text-end money">${fmtNum(d.subtotal)}</td></tr>
            ${d.discount ? `<tr><td>Discount</td><td class="text-end money">−${fmtNum(d.discount)}</td></tr>` : ''}
            ${d.tax ? `<tr><td>Sales tax (${d.taxRate}%)</td><td class="text-end money">${fmtNum(d.tax)}</td></tr>` : ''}
            ${d.advTax ? `<tr><td>Advance tax (${d.advRate}%)</td><td class="text-end money">${fmtNum(d.advTax)}</td></tr>` : ''}
            <tr class="fw-bold border-top"><td>Total</td><td class="text-end money">${money(d.total)}</td></tr>
            <tr><td>Paid (${esc(d.paymentAccountName)})</td><td class="text-end money">${fmtNum(d.paid)}</td></tr>
            ${d.change ? `<tr><td>Change given</td><td class="text-end money">${fmtNum(d.change)}</td></tr>` : ''}
            <tr class="${d.balance > 0.004 ? 'text-warning-emphasis fw-semibold' : ''}"><td>Balance due</td><td class="text-end money">${fmtNum(d.balance)}</td></tr>
            ${d.dueDate && d.balance > 0.004 ? `<tr><td>Due date</td><td class="text-end ${d.dueDate < today() ? 'text-danger fw-semibold' : ''}">${fmtDate(d.dueDate)}</td></tr>` : ''}
            ${liveReturns.length ? `<tr><td>Returned</td><td class="text-end money">−${fmtNum(liveReturns.reduce((s, r) => s + r.total, 0))}</td></tr>` : ''}
          </table>
          ${kind === 'sale' && !isVoid && d.balance > 0.004 && d.customerId && Auth.can('voucher.create') ? '<button class="btn btn-primary w-100 mt-2 btn-collect"><i class="bi bi-cash-coin me-1"></i>Collect payment</button>' : ''}</div></div>
        ${kind === 'sale' && !isVoid && d.customerId && d.delivery ? `<div class="card mb-3"><div class="card-body small d-flex align-items-center gap-2"><i class="bi bi-truck fs-5"></i><div class="flex-grow-1">${stateBadge(DELIVERY_STATUS, d.delivery.status)}${d.delivery.loadsheetId ? ` <a href="#/delivery/${encodeURIComponent(d.delivery.loadsheetId)}">Load sheet</a>` : ''}</div>${d.delivery.status === 'pending' && Auth.can('delivery.manage') ? '<button class="btn btn-sm btn-outline-primary btn-delivered">Mark delivered</button>' : ''}</div></div>` : ''}
        ${d.creditBreaches?.length ? `<div class="alert alert-warning small"><b>Credit rules were broken</b><br>${d.creditBreaches.map(esc).join('<br>')}${d.overrideReason ? `<br><b>Approved by ${esc(d.overrideBy)}:</b> ${esc(d.overrideReason)}` : ''}</div>` : ''}
        <div class="card"><div class="card-body small">
          <div><span class="text-body-secondary">Entered by:</span> ${esc(d.userName || '—')}</div>
          <div><span class="text-body-secondary">Created:</span> ${fmtDateTime(d.createdAt)}</div>
          ${d.edited ? `<div><span class="text-body-secondary">Last edited:</span> ${fmtDateTime(d.updatedAt)}</div>` : ''}
          ${d.refNo ? `<div><span class="text-body-secondary">Company invoice:</span> ${esc(d.refNo)}</div>` : ''}
          ${d.orderId ? `<div><span class="text-body-secondary">Order:</span> <a href="#/orders/${encodeURIComponent(d.orderId)}">${esc(d.orderNo)}</a></div>` : ''}
          ${d.note ? `<div><span class="text-body-secondary">Note:</span> ${esc(d.note)}</div>` : ''}
        </div></div>
        ${d.rx ? `<div class="card mt-3"><div class="card-body small"><h2 class="h6"><i class="bi bi-file-medical me-1"></i>Prescription${d.hasControlled ? ' <span class="badge text-bg-danger">Controlled</span>' : ''}</h2>
          ${d.rx.patient ? `<div><span class="text-body-secondary">Patient:</span> ${esc(d.rx.patient)}</div>` : ''}
          ${d.rx.doctor ? `<div><span class="text-body-secondary">Doctor:</span> ${esc(d.rx.doctor)}</div>` : ''}
          ${d.rx.rxNo ? `<div><span class="text-body-secondary">Rx no:</span> ${esc(d.rx.rxNo)}</div>` : ''}</div></div>` : ''}
      </div></div>`);
  $el.on('click', '.btn-print', () => Printer.printDocument(kind, d));
  $el.on('click', '.btn-collect', async () => { const { collectDialog } = await import('./recovery.js'); if (await collectDialog(d.customerId, { salesmanId: d.salesmanId, saleId: d.id })) renderDoc(el, kind, id); });
  $el.on('click', '.btn-delivered', async () => {
    try { await idb.write(['sales'], async (t) => { const s = await t.get('sales', id); await t.put('sales', { ...s, delivery: { status: 'delivered', at: new Date().toISOString() }, updatedAt: new Date().toISOString() }); }); renderDoc(el, kind, id); } catch (e) { UI.toastError(e); }
  });
  $el.on('click', '.btn-wa', async () => (await loadWA()).shareSale(d));
  $el.on('click', '.btn-return', async () => { const r = await returnDialog(kind, d); if (r) location.hash = `#/returns/${kind}/${r.id}`; });
  $el.on('click', '.btn-void', async () => {
    const reason = await UI.formModal({ title: `Void ${d.number}`, submitLabel: 'Void document', submitClass: 'btn-danger',
      body: `<p>Voiding reverses stock and all ledger entries of this ${k.label.toLowerCase()}. The number stays reserved for audit purposes. This cannot be undone.</p><label class="form-label">Reason</label><input name="reason" class="form-control" required>`,
      onSubmit: (v) => { if (!v.reason.trim()) throw new AppError('Enter a reason.'); return v.reason; } });
    if (!reason) return;
    try { await Posting.voidDocument(kind, id, reason); UI.toast(`${d.number} voided`); renderDoc(el, kind, id); } catch (e) { UI.toastError(e); }
  });
}

// ---------- return dialog ----------
export async function returnDialog(kind, d) {
  const lines = (await Posting.returnableLines(kind, d.id)).filter((l) => l.remaining > 0 || l.remainingBonus > 0);
  if (!lines.length) { UI.toast('Everything in this document has already been returned.', 'info'); return null; }
  const factor = d.subtotal > 0 ? d.total / d.subtotal : 1;
  const hasParty = !!d[K[kind].partyId];
  const payAccounts = (await idb.getAll('accounts')).filter((a) => ['cash', 'bank'].includes(a.type) && a.active);
  const retId = uuid();
  const calc = ($m) => round2(lines.reduce((s, l, i) => s + round2(l.amount * factor * num($m.find(`[name=q${i}]`).val()) / l.qty), 0));
  return UI.formModal({
    title: `Return — ${d.number}`, submitLabel: 'Save return', size: 'lg',
    body: `<div class="d-flex justify-content-end mb-2"><button type="button" class="btn btn-sm btn-outline-secondary btn-all">Return all</button></div>
      <div class="list-card mb-3">${lines.map((l, i) => `<div class="list-row wrap"><div class="main"><div class="title">${esc(l.name)}</div>
        <div class="sub">${kind === 'sale' ? 'Sold' : 'Bought'} ${fmtQty(l.qty)}${l.bonus ? ` + ${fmtQty(l.bonus)} bonus` : ''} · returned ${fmtQty(l.returned)} · max ${fmtQty(l.remaining)} ${esc(l.unit || '')} · @ ${fmtNum(round2(l.amount * factor / l.qty))}</div></div>
        <input name="q${i}" class="form-control text-end" style="width:84px" inputmode="decimal" placeholder="Qty" aria-label="Quantity" data-max="${l.remaining}">
        ${l.remainingBonus > 0 ? `<input name="b${i}" class="form-control text-end" style="width:84px" inputmode="decimal" placeholder="Bonus" aria-label="Bonus" title="Bonus returned (max ${fmtQty(l.remainingBonus)})" data-max="${l.remainingBonus}">` : ''}</div>`).join('')}</div>
      <div class="d-flex justify-content-between fs-5 mb-2"><span>Return total</span><b class="money rt">0.00</b></div>
      <div class="row g-2">
        <div class="col-6"><label class="form-label">${kind === 'sale' ? 'Refund paid' : 'Refund received'}</label><input name="refund" class="form-control" inputmode="decimal" ${hasParty ? '' : 'readonly'}>
          <div class="form-text">${hasParty ? `Unrefunded amount is adjusted in the ${kind === 'sale' ? 'pharmacy' : 'company'} account.` : 'Counter and cash documents are refunded in full.'}</div></div>
        <div class="col-6"><label class="form-label">Account</label><select name="account" class="form-select">${UI.options(payAccounts, d.paymentAccountId)}</select></div>
        <div class="col-6"><label class="form-label">Date</label><input type="date" name="date" class="form-control" value="${today()}" max="${today()}"></div>
        <div class="col-6"><label class="form-label">Reason</label><select name="reason" class="form-select">${Posting.RETURN_REASONS.map((r) => `<option>${r}</option>`).join('')}</select></div>
        <div class="col-12"><label class="form-label">Note</label><input name="note" class="form-control"></div>
      </div>`,
    onShown: ($m) => {
      let refundTouched = false;
      const upd = () => { const t = calc($m); $m.find('.rt').text(money(t).replace(/&amp;/g, '&')); if (!refundTouched || !hasParty) $m.find('[name=refund]').val(hasParty && d.balance > 0.004 ? 0 : t); };
      $m.on('input', '[name^=q]', upd);
      $m.on('input', '[name=refund]', () => { refundTouched = true; });
      $m.find('.btn-all').on('click', () => { $m.find('[data-max]').each(function () { this.value = this.dataset.max; }); upd(); });
      $m.find('[name=q0]').trigger('focus');
    },
    onSubmit: async (v) => {
      const input = { id: retId, docId: d.id, date: v.date, refund: v.refund, refundAccountId: v.account, note: v.note, reason: v.reason,
        lines: lines.map((l, i) => ({ lineId: l.id, qty: v['q' + i], bonus: v['b' + i] })) };
      const { doc } = await Posting.saveReturn(kind, input);
      UI.toast(`${doc.number} saved`);
      return doc;
    },
  });
}

// ---------- returns ----------
async function renderReturns(el) {
  const $el = $(el);
  let from = today(); let to = today();
  $el.html(UI.pageHeader('Returns', '') + `<div class="alert alert-light border small py-2"><i class="bi bi-info-circle me-1"></i>To create a return, open the original sale or purchase and choose <b>Return items</b>.</div>
    ${dateFilter(from, to, `<div><label class="form-label small mb-0">Type</label><select name="kind" class="form-select form-select-sm">${Auth.can('purchase.manage') ? '<option value="">All</option>' : ''}<option value="sale">Sale returns</option>${Auth.can('purchase.manage') ? '<option value="purchase">Purchase returns</option>' : ''}</select></div>`)}
    <div class="list-card list"></div>`);
  const load = async (kind = $el.find('[name=kind]').val()) => {
    const range = IDBKeyRange.bound(from, to);
    const [s, p] = await Promise.all([
      !kind || kind === 'sale' ? idb.getAllByIndex('saleReturns', 'date', range) : [],
      (!kind || kind === 'purchase') && Auth.can('purchase.manage') ? idb.getAllByIndex('purchaseReturns', 'date', range) : [],
    ]);
    const list = [...s.map((r) => ({ ...r, kind: 'sale' })), ...p.map((r) => ({ ...r, kind: 'purchase' }))].sort((a, b) => b.createdAt.localeCompare(a.createdAt));
    pager($el.find('.list'), list, (r) => `<a class="list-row" href="#/returns/${r.kind}/${encodeURIComponent(r.id)}">
      <div class="thumb"><i class="bi bi-arrow-return-left"></i></div>
      <div class="main"><div class="title">${esc(r.number)} ${r.status === 'void' ? '<span class="badge text-bg-danger">Void</span>' : ''}</div><div class="sub">${r.kind === 'sale' ? 'Sale' : 'Purchase'} return · ${esc(r.docNo)} · ${esc(r.partyName || '')} · ${fmtDate(r.date)}</div></div>
      <div class="end fw-semibold money">${fmtNum(r.total)}</div></a>`, 50, UI.emptyState('No returns in this period', 'arrow-return-left'));
  };
  bindDateFilter($el, (f, t, fd) => { from = f; to = t; load(fd.kind); });
  await load();
}

async function renderReturn(el, kind, id) {
  const $el = $(el).off();
  const store = kind === 'sale' ? 'saleReturns' : 'purchaseReturns';
  const r = await idb.get(store, id);
  if (!r) { $el.html(UI.pageHeader('Return', '', '#/returns') + UI.emptyState('Return not found', 'x-circle')); return; }
  const retKind = kind === 'sale' ? 'saleReturn' : 'purchaseReturn';
  const canVoid = r.status !== 'void' && Auth.can(kind === 'sale' ? 'sale.void' : 'purchase.manage');
  $el.html(UI.pageHeader(r.number, `${kind === 'sale' ? '<button class="btn btn-success btn-sm btn-wa"><i class="bi bi-whatsapp"></i><span class="d-none d-sm-inline"> WhatsApp</span></button>' : ''}<button class="btn btn-light btn-sm btn-print"><i class="bi bi-printer"></i> Print</button>${canVoid ? '<button class="btn btn-outline-danger btn-sm btn-void"><i class="bi bi-x-circle"></i> Void</button>' : ''}`, '#/returns') + `
    ${r.status === 'void' ? `<div class="alert alert-danger">Voided ${fmtDateTime(r.voidedAt)} by ${esc(r.voidedBy)}</div>` : ''}
    <div class="card"><div class="card-body">
      <div class="mb-2">${kind === 'sale' ? 'Sale' : 'Purchase'} return against <a href="#/${K[kind].list}/${encodeURIComponent(r[K[kind].fk])}">${esc(r.docNo)}</a> · ${esc(r.partyName || '')} · ${fmtDate(r.date)}</div>
      <div class="table-responsive"><table class="table table-sm table-report"><thead><tr><th>Item</th><th class="num">Qty</th><th class="num">Rate</th><th class="num">Amount</th></tr></thead>
      <tbody>${r.items.map((i) => `<tr><td>${esc(i.name)}${batchLine(i)}</td><td class="num">${fmtQty(i.qty)} ${esc(i.unit || '')} ${bonusTag(i.bonus)}</td><td class="num">${fmtNum(i.rate)}</td><td class="num">${fmtNum(i.amount)}</td></tr>`).join('')}</tbody>
      <tfoot><tr class="fw-bold"><td colspan="3">Total</td><td class="num">${money(r.total)}</td></tr>
      <tr><td colspan="3">Refund (${esc(r.refundAccountName)})</td><td class="num">${fmtNum(r.refund)}</td></tr></tfoot></table></div>
      <div class="small text-body-secondary">By ${esc(r.userName)} · ${fmtDateTime(r.createdAt)}${r.reason ? ' · ' + esc(r.reason) : ''}${r.note ? ' · ' + esc(r.note) : ''}</div>
    </div></div>`);
  $el.on('click', '.btn-print', () => Printer.printDocument(retKind, r));
  $el.on('click', '.btn-wa', async () => (await loadWA()).shareReturn(kind, r));
  $el.on('click', '.btn-void', async () => {
    if (!await UI.confirmDialog(`Void ${r.number}? Stock and ledger effects of this return will be reversed.`, { okLabel: 'Void', okClass: 'btn-danger' })) return;
    try { await Posting.voidDocument(retKind, id); UI.toast('Return voided'); renderReturn(el, kind, id); } catch (e) { UI.toastError(e); }
  });
}

export default {
  async render(el, { route, params }) {
    if (route === 'returns') {
      if (params[0] && params[1]) await renderReturn(el, params[0], params[1]); else await renderReturns(el);
      return;
    }
    const kind = route === 'sales' ? 'sale' : 'purchase';
    if (params[0]) await renderDoc(el, kind, params[0]); else await renderList(el, kind);
  },
};
