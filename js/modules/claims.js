// Claims on companies: expiry and breakage returns, bonus-scheme and price-difference reimbursements.
import * as idb from '../db/idb.js';
import * as UI from '../core/ui.js';
import { esc, fmtNum, fmtQty, fmtDate, today, monthStart, uuid, num, round2, lc, AppError } from '../core/utils.js';
import { money, kpiRow, statusBadge, pager, fmtExpiry, expiryDays } from '../core/views.js';
import { getSettings } from '../core/settings.js';
import * as Catalog from '../services/catalog.js';
import * as Dist from '../services/distribution.js';
import { printHTML } from '../printer/printer.js';

const $ = window.jQuery;
const isOpen = (c) => c.status === 'submitted' || c.status === 'approved';

// Company names a supplier covers: their own name plus any listed on the supplier record.
const companiesOf = (supplier) => {
  const listed = String(supplier?.companies || '').split(',').map(lc).filter(Boolean);
  const name = lc(supplier?.name);
  return Catalog.companies().filter((c) => listed.includes(lc(c)) || name.includes(lc(c)) || lc(c).includes(name));
};

async function renderList(el) {
  const $el = $(el);
  const claims = (await idb.getAll('claims')).sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  let f = claims.some(isOpen) ? 'open' : '';
  const sum = (list, k = 'amount') => list.reduce((s, c) => s + (c[k] || 0), 0);
  const open = claims.filter(isOpen); const settled = claims.filter((c) => c.status === 'settled');
  $el.html(UI.pageHeader('Company claims', '<a class="btn btn-primary btn-sm" href="#/claims/new"><i class="bi bi-plus-lg"></i> New claim</a>') + kpiRow([
    { label: 'Waiting from companies', value: money(sum(open)), icon: 'hourglass-split', tone: open.length ? 'warning' : 'success', sub: `${open.length} open claim(s)` },
    { label: 'Older than 60 days', value: money(sum(open.filter((c) => expiryDays(c.date) < -60))), icon: 'alarm', tone: 'danger' },
    { label: 'Settled', value: money(sum(settled, 'approvedAmount')), icon: 'check2-circle', tone: 'success' },
    { label: 'Not recovered', value: money(sum(settled) - sum(settled, 'approvedAmount') + sum(claims.filter((c) => c.status === 'rejected'))), icon: 'x-octagon', tone: 'secondary', sub: 'short-settled or rejected' },
  ]) + `<div class="chips mb-2">${[['open', 'Open'], ['settled', 'Settled'], ['rejected', 'Rejected'], ['', 'All']].map(([k, l]) => `<span class="chip ${k === f ? 'active' : ''}" data-f="${k}">${l}</span>`).join('')}</div><div class="list-card list"></div>`);
  const draw = () => pager($el.find('.list'), claims.filter((c) => !f || (f === 'open' ? isOpen(c) : c.status === f)), (c) => `<a class="list-row" href="#/claims/${encodeURIComponent(c.id)}"><div class="thumb"><i class="bi bi-clipboard2-pulse"></i></div>
    <div class="main"><div class="title">${esc(c.supplierName)} ${statusBadge(Dist.CLAIM_STATUS, c.status)}</div><div class="sub">${esc(c.number)} · ${esc(Dist.CLAIM_TYPES[c.type])} · ${fmtDate(c.date)} · ${-expiryDays(c.date)} day(s) ago</div></div>
    <div class="end"><div class="fw-semibold money">${fmtNum(c.amount)}</div>${c.status === 'settled' && c.approvedAmount < c.amount ? `<div class="sub">got ${fmtNum(c.approvedAmount)}</div>` : ''}</div></a>`, 50, UI.emptyState('No claims here', 'clipboard2-pulse'));
  draw();
  $el.on('click', '.chip[data-f]', function () { f = this.dataset.f; $el.find('.chip').removeClass('active'); $(this).addClass('active'); draw(); });
}

async function renderNew(el, presetType) {
  const $el = $(el);
  const id = uuid();
  const suppliers = Catalog.allParties('suppliers').filter((s) => s.active).sort((a, b) => a.name.localeCompare(b.name));
  let lines = [];
  $el.html(UI.pageHeader('New claim', '', '#/claims') + `
    <div class="card mb-3"><div class="card-body"><div class="row g-2">
      <div class="col-md-4"><label class="form-label">Claim type</label><select class="form-select f-type">${Object.entries(Dist.CLAIM_TYPES).map(([k, l]) => `<option value="${k}" ${k === presetType ? 'selected' : ''}>${l}</option>`).join('')}</select></div>
      <div class="col-md-5"><label class="form-label">Company *</label><select class="form-select f-sup"><option value="">Select…</option>${UI.options(suppliers, '')}</select>${suppliers.length ? '' : '<div class="form-text"><a href="#/suppliers">Add the company first</a></div>'}</div>
      <div class="col-md-3"><label class="form-label">Date</label><input type="date" class="form-control f-date" value="${today()}" max="${today()}"></div>
      <div class="col-12 auto-box"></div>
      <div class="col-md-4"><label class="form-label">Company reference</label><input class="form-control f-ref"></div>
      <div class="col-md-8"><label class="form-label">Note</label><input class="form-control f-note"></div>
    </div></div></div>
    <div class="lines mb-3"></div>
    <div class="card"><div class="card-body d-flex flex-wrap gap-3 align-items-center"><div class="me-auto"><div class="kpi-label">Claim value</div><div class="fs-4 fw-bold money total">0.00</div></div>
      <div class="manual-amt d-none"><label class="form-label">Amount</label><input class="form-control f-amount" inputmode="decimal"></div>
      <button class="btn btn-primary btn-lg btn-save"><i class="bi bi-send-check me-1"></i>Save claim</button></div></div>`);
  const type = () => $el.find('.f-type').val();
  const stockType = () => Dist.STOCK_CLAIMS.has(type());
  const total = () => (lines.length ? round2(lines.reduce((s, l) => s + num(l.qty) * num(l.rate), 0)) : num($el.find('.f-amount').val()));
  const drawLines = () => {
    $el.find('.manual-amt').toggleClass('d-none', lines.length > 0 || stockType() || type() === 'scheme');
    $el.find('.lines').html(lines.length ? `<div class="list-card">${lines.map((l, i) => `<div class="list-row wrap flex-wrap" data-i="${i}"><div class="main" style="min-width:200px"><div class="title">${esc(l.name)}</div><div class="sub">${l.batchNo ? `Batch ${esc(l.batchNo)}${l.expiry ? ' · exp ' + esc(fmtExpiry(l.expiry)) : ''} · ` : ''}${l.max ? `in stock ${fmtQty(l.max)}` : 'units'}</div></div>
      <div><label class="form-label small mb-0">Units</label><input class="form-control form-control-sm l-qty text-end" style="width:90px" inputmode="decimal" value="${l.qty}"></div>
      <div><label class="form-label small mb-0">Rate / unit</label><input class="form-control form-control-sm l-rate text-end" style="width:110px" inputmode="decimal" value="${l.rate}"></div>
      <button class="btn btn-sm btn-light l-rm align-self-end" aria-label="Remove"><i class="bi bi-x-lg"></i></button></div>`).join('')}</div>` : '');
    $el.find('.total').text(fmtNum(total()));
  };
  const drawAuto = () => {
    const sup = Catalog.party('suppliers', $el.find('.f-sup').val());
    const mine = companiesOf(sup);
    const $b = $el.find('.auto-box');
    const coSel = `<select class="form-select f-co"><option value="">${mine.length ? 'All of this supplier\'s brands' : 'Select manufacturer…'}</option>${Catalog.companies().map((c) => `<option ${mine.length === 1 && mine[0] === c ? 'selected' : ''}>${esc(c)}</option>`).join('')}</select>`;
    if (stockType()) {
      $b.html(`<div class="border rounded-3 p-2"><div class="small fw-semibold mb-2">Add stock to the claim — it leaves your saleable stock when saved</div><div class="row g-2">
        <div class="col-md-5">${coSel}</div><div class="col-md-3"><button type="button" class="btn btn-outline-primary w-100 btn-expired">Add expired &amp; near-expiry</button></div>
        <div class="col-md-4"><input type="search" class="form-control q" placeholder="Or search a product…"><div class="list-card results d-none mt-1"></div></div></div></div>`);
    } else if (type() === 'scheme') {
      $b.html(`<div class="border rounded-3 p-2"><div class="small fw-semibold mb-2">Calculate the bonus goods given to pharmacies (valued at cost)</div><div class="row g-2">
        <div class="col-md-4">${coSel}</div><div class="col-6 col-md-3"><input type="date" class="form-control f-from" value="${monthStart()}"></div><div class="col-6 col-md-3"><input type="date" class="form-control f-to" value="${today()}"></div><div class="col-md-2"><button type="button" class="btn btn-outline-primary w-100 btn-bonus">Calculate</button></div></div></div>`);
    } else $b.empty();
    drawLines();
  };
  const addBatch = (p, b) => { if (!lines.some((l) => l.batchId === b.id)) lines.push({ productId: p.id, name: p.name, batchId: b.id, batchNo: b.batchNo, expiry: b.expiry, qty: b.qty, max: b.qty, rate: b.cost || p.purchasePrice || 0 }); };
  const chosen = () => { const v = $el.find('.f-co').val(); return v ? [v] : companiesOf(Catalog.party('suppliers', $el.find('.f-sup').val())); };
  drawAuto();
  $el.on('change', '.f-type', () => { lines = []; drawAuto(); });
  $el.on('change', '.f-sup', drawAuto);
  $el.on('input', '.f-amount', () => $el.find('.total').text(fmtNum(total())));
  $el.on('click', '.btn-expired', () => {
    const cos = chosen();
    if (!cos.length) return UI.toast('Choose the manufacturer', 'warning');
    const days = Number(getSettings().nearExpiryDays || 0);
    let n = 0;
    for (const b of Catalog.allBatches()) {
      const p = Catalog.product(b.productId);
      if (p && b.qty > 0 && b.expiry && cos.includes(p.company) && (type() === 'breakage' ? false : expiryDays(b.expiry) <= days)) { addBatch(p, b); n++; }
    }
    UI.toast(n ? `${n} batch(es) added` : 'No expired or near-expiry stock for this manufacturer', n ? 'success' : 'info');
    drawLines();
  });
  let found = [];
  $el.on('input', '.q', function () {
    const q = this.value.trim();
    found = q ? Catalog.searchProducts(q, { limit: 6, includeInactive: true }).flatMap((p) => Catalog.batches(p.id).filter((b) => b.qty > 0).map((b) => ({ p, b }))).slice(0, 10) : [];
    $el.find('.results').toggleClass('d-none', !q).html(found.map(({ p, b }, i) => `<button type="button" class="list-row" data-r="${i}"><div class="main"><div class="title">${esc(p.name)}</div><div class="sub">Batch ${esc(b.batchNo)}${b.expiry ? ' · ' + esc(fmtExpiry(b.expiry)) : ''}</div></div><div class="end">${fmtQty(b.qty)}</div></button>`).join('') || '<div class="p-2 small text-body-secondary">No batch in stock</div>');
  });
  $el.on('click', '[data-r]', function () { const x = found[+this.dataset.r]; addBatch(x.p, x.b); $el.find('.q').val(''); $el.find('.results').addClass('d-none'); drawLines(); });
  $el.on('click', '.btn-bonus', async () => {
    const cos = chosen();
    if (!cos.length) return UI.toast('Choose the manufacturer', 'warning');
    const from = $el.find('.f-from').val(); const to = $el.find('.f-to').val();
    if (!from || !to || from > to) return UI.toast('Choose a valid period', 'warning');
    lines = (await Promise.all(cos.map((c) => Dist.bonusClaimLines(c, from, to)))).flat();
    if (!lines.length) UI.toast('No bonus was given for this manufacturer in the period', 'info');
    drawLines();
  });
  $el.on('input', '.l-qty, .l-rate', function () { const l = lines[+$(this).closest('[data-i]').data('i')]; l[$(this).hasClass('l-qty') ? 'qty' : 'rate'] = this.value; delete l.amount; $el.find('.total').text(fmtNum(total())); });
  $el.on('click', '.l-rm', function () { lines.splice(+$(this).closest('[data-i]').data('i'), 1); drawLines(); });
  $el.on('click', '.btn-save', async function () {
    $(this).prop('disabled', true);
    try {
      if (stockType() && !lines.length) throw new AppError('Add the batches being claimed.');
      const { doc } = await Dist.saveClaim({ id, type: type(), supplierId: $el.find('.f-sup').val(), date: $el.find('.f-date').val(), reference: $el.find('.f-ref').val(), note: $el.find('.f-note').val(),
        periodFrom: $el.find('.f-from').val() || '', periodTo: $el.find('.f-to').val() || '', amount: $el.find('.f-amount').val(),
        items: lines.map((l) => ({ ...l, amount: round2(num(l.qty) * num(l.rate)) })) });
      UI.toast(`${doc.number} saved`); location.hash = `#/claims/${doc.id}`;
    } catch (e) { UI.toastError(e); $(this).prop('disabled', false); }
  });
}

async function printClaim(c) {
  const b = getSettings().business;
  printHTML(`<div class="print-report"><h2>${esc(b.name)}</h2><div>${esc([b.address, b.phone, b.licenseNo && 'DSL ' + b.licenseNo].filter(Boolean).join(' · '))}</div><br>
    <div><b>${esc(Dist.CLAIM_TYPES[c.type])} ${esc(c.number)}</b> · ${fmtDate(c.date)}</div><div>To: <b>${esc(c.supplierName)}</b>${c.reference ? ' · Ref ' + esc(c.reference) : ''}${c.periodFrom ? ` · Period ${fmtDate(c.periodFrom)} – ${fmtDate(c.periodTo)}` : ''}</div><br>
    ${c.items.length ? `<table><thead><tr><th>#</th><th>Product</th><th>Batch</th><th>Expiry</th><th class="num">Units</th><th class="num">Rate</th><th class="num">Amount</th></tr></thead><tbody>${c.items.map((i, n) => `<tr><td>${n + 1}</td><td>${esc(i.name)}</td><td>${esc(i.batchNo)}</td><td>${i.expiry ? esc(fmtExpiry(i.expiry)) : ''}</td><td class="num">${fmtQty(i.qty)}</td><td class="num">${fmtNum(i.rate)}</td><td class="num">${fmtNum(i.amount)}</td></tr>`).join('')}</tbody></table>` : ''}
    <p><b>Total claimed: ${esc(getSettings().currency)} ${fmtNum(c.amount)}</b></p>${c.note ? `<p>${esc(c.note)}</p>` : ''}<div class="invoice"><div class="signs"><div>Prepared by</div><div>Authorised signature &amp; stamp</div><div>Received by company representative</div></div></div></div>`, { page: 'A4' });
}

async function renderDetail(el, id) {
  const $el = $(el).off();
  const c = await idb.get('claims', id);
  if (!c) { $el.html(UI.pageHeader('Claim', '', '#/claims') + UI.emptyState('Claim not found', 'x-circle')); return; }
  const accounts = (await idb.getAll('accounts')).filter((a) => ['cash', 'bank'].includes(a.type) && a.active && !a.salesmanId);
  $el.html(UI.pageHeader(c.number, `<button class="btn btn-light btn-sm btn-print"><i class="bi bi-printer"></i> Print</button>${c.status !== 'void' ? '<button class="btn btn-outline-danger btn-sm btn-void"><i class="bi bi-x-circle"></i> Void</button>' : ''}`, '#/claims') + `
    <div class="card mb-3"><div class="card-body d-flex flex-wrap gap-3 align-items-center"><div class="flex-grow-1"><a class="fw-bold fs-5 text-decoration-none" href="#/suppliers/${encodeURIComponent(c.supplierId)}">${esc(c.supplierName)}</a><div class="small text-body-secondary">${esc(Dist.CLAIM_TYPES[c.type])} · ${fmtDate(c.date)}${c.reference ? ' · ref ' + esc(c.reference) : ''}${c.periodFrom ? ` · ${fmtDate(c.periodFrom)} – ${fmtDate(c.periodTo)}` : ''}</div>${c.note ? `<div class="small">${esc(c.note)}</div>` : ''}</div>
      <div class="text-end">${statusBadge(Dist.CLAIM_STATUS, c.status)}<div class="fs-3 fw-bold money">${money(c.amount)}</div>${c.approvedAmount !== undefined ? `<div class="small">approved ${money(c.approvedAmount)}</div>` : ''}${c.settledDate ? `<div class="small text-body-secondary">settled ${fmtDate(c.settledDate)}${c.creditNoteNo ? ' · CN ' + esc(c.creditNoteNo) : ''}</div>` : ''}${c.rejectReason ? `<div class="small text-danger">${esc(c.rejectReason)}</div>` : ''}</div>
      ${isOpen(c) ? `<div class="w-100 d-flex gap-2 flex-wrap">${c.status === 'submitted' ? '<button class="btn btn-outline-primary btn-approve">Company approved</button>' : ''}<button class="btn btn-primary btn-settle">Settle (credit note / payment)</button><button class="btn btn-outline-danger btn-reject">Rejected</button></div>` : ''}</div></div>
    ${c.items.length ? `<div class="card"><div class="card-body p-0"><div class="table-responsive"><table class="table table-sm table-report mb-0"><thead><tr><th>Product</th><th>Batch</th><th>Expiry</th><th class="num">Units</th><th class="num">Rate</th><th class="num">Amount</th></tr></thead><tbody>${c.items.map((i) => `<tr><td>${esc(i.name)}</td><td>${esc(i.batchNo)}</td><td>${i.expiry ? esc(fmtExpiry(i.expiry)) : ''}</td><td class="num">${fmtQty(i.qty)}</td><td class="num">${fmtNum(i.rate)}</td><td class="num">${fmtNum(i.amount)}</td></tr>`).join('')}</tbody></table></div></div></div>${c.stockRemoved ? '<div class="form-text">These goods were taken out of saleable stock for this claim.</div>' : ''}` : ''}`);
  const act = async (action, data) => { try { await Dist.updateClaim(id, action, data); UI.toast('Claim updated'); renderDetail(el, id); } catch (e) { UI.toastError(e); } };
  $el.on('click', '.btn-print', () => printClaim(c));
  $el.on('click', '.btn-approve', async () => { const r = await UI.formModal({ title: 'Approved by company', body: `<label class="form-label">Approved amount</label><input name="approvedAmount" class="form-control" inputmode="decimal" value="${c.amount}">`, onSubmit: (v) => v }); if (r) act('approve', r); });
  $el.on('click', '.btn-settle', async () => {
    const r = await UI.formModal({ title: 'Settle claim', submitLabel: 'Settle', body: `<div class="row g-2"><div class="col-6"><label class="form-label">Amount received</label><input name="approvedAmount" class="form-control" inputmode="decimal" value="${c.approvedAmount ?? c.amount}"></div><div class="col-6"><label class="form-label">Date</label><input type="date" name="date" class="form-control" value="${today()}" max="${today()}"></div>
      <div class="col-12"><label class="form-label">Received as</label><select name="via" class="form-select"><option value="credit">Credit note — reduce what we owe the company</option>${accounts.map((a) => `<option value="${esc(a.id)}">Money into ${esc(a.name)}</option>`).join('')}</select></div><div class="col-12"><label class="form-label">Credit note no.</label><input name="creditNoteNo" class="form-control"></div></div>`, onSubmit: (v) => v });
    if (r) act('settle', r);
  });
  $el.on('click', '.btn-reject', async () => {
    const r = await UI.formModal({ title: 'Claim rejected', submitLabel: 'Mark rejected', submitClass: 'btn-danger', body: `<label class="form-label">Reason</label><input name="reason" class="form-control mb-2">${c.stockRemoved ? '<div class="form-check"><input class="form-check-input" type="checkbox" name="returnStock" id="rs"><label class="form-check-label" for="rs">Goods came back — return them to stock</label></div><div class="form-text">Leave unticked if the goods were destroyed or not returned; their cost stays as a loss.</div>' : ''}`, onSubmit: (v) => v });
    if (r) act('reject', r);
  });
  $el.on('click', '.btn-void', async () => { if (await UI.confirmDialog(`Void ${c.number}? Its stock and ledger effects are reversed.`, { okLabel: 'Void', okClass: 'btn-danger' })) act('void'); });
}

export default {
  async render(el, { params }) {
    if (params[0] === 'new') await renderNew(el, params[1]);
    else if (params[0]) await renderDetail(el, params[0]);
    else await renderList(el);
  },
};
