// Recovery: bill-wise collection, recovery sheets, post-dated cheques (#/recovery) and credit control (#/credit).
import * as idb from '../db/idb.js';
import * as UI from '../core/ui.js';
import { esc, fmtNum, fmtDate, today, addDays, daysBetween, uuid, num, round2, debounce, AppError } from '../core/utils.js';
import { money, kpiRow, statusBadge, licenceBadge, pager } from '../core/views.js';
import { getSettings, pref } from '../core/settings.js';
import * as Auth from '../services/auth.js';
import * as Catalog from '../services/catalog.js';
import * as Posting from '../services/posting.js';
import * as Dist from '../services/distribution.js';
import { PENDING_CHEQUE } from '../services/credit.js';
import { agingBuckets, collections } from '../services/analytics.js';
import { donut } from '../core/charts.js';
import { printHTML } from '../printer/printer.js';

const $ = window.jQuery;
const payAccounts = async () => (await idb.getAll('accounts')).filter((a) => ['cash', 'bank'].includes(a.type) && a.active);

// Collect money from a pharmacy, applying it to chosen bills. Cash/bank saves a receipt; cheques enter the PDC register.
export async function collectDialog(customerId, { salesmanId = '', saleId = '' } = {}) {
  const c = Catalog.party('customers', customerId);
  const [aging, accounts] = await Promise.all([Posting.customerAging(), payAccounts()]);
  const a = aging.get(customerId) || { balance: 0, open: [] };
  // Every open charge can be paid against: invoices, opening balance, bounced cheques.
  const bills = a.open.map((o) => ({ ...o, refNo: o.refNo === 'OPENING' || !o.refNo ? 'Opening balance' : o.refNo }));
  const salesmen = Catalog.allSalesmen({ activeOnly: true });
  const sm = salesmanId || c.salesmanId || '';
  const smAcc = sm ? Dist.salesmanAccountId(sm) : '';
  const id = uuid();
  return UI.formModal({
    title: `Collect — ${c.name}`, submitLabel: 'Save collection', submitClass: 'btn-primary', size: 'lg',
    body: `<div class="d-flex justify-content-between mb-2"><span class="text-body-secondary">Outstanding</span><b class="money">${money(a.balance)}</b></div>
      <div class="btn-group w-100 mb-3" role="group">${[['cash', 'Cash / online', 'cash'], ['cheque', 'Cheque', 'bank']].map(([v, l, i], n) => `<input type="radio" class="btn-check" name="mode" id="cm-${v}" value="${v}" ${n === 0 ? 'checked' : ''}><label class="btn btn-outline-primary" for="cm-${v}"><i class="bi bi-${i} me-1"></i>${l}</label>`).join('')}</div>
      <div class="row g-2 mb-2">
        <div class="col-6"><label class="form-label">Amount *</label><input name="amount" class="form-control form-control-lg money" inputmode="decimal"></div>
        <div class="col-6"><label class="form-label">Collected by</label><select name="salesmanId" class="form-select form-select-lg"><option value="">Office</option>${UI.options(salesmen, sm)}</select></div>
        <div class="col-6 m-cash"><label class="form-label">Received into</label><select name="account" class="form-select">${UI.options(accounts, smAcc && accounts.some((x) => x.id === smAcc) ? smAcc : 'cash')}</select></div>
        <div class="col-6 m-cash"><label class="form-label">Reference</label><input name="method" class="form-control" placeholder="Cash, JazzCash, IBFT no…"></div>
        <div class="col-4 m-chq d-none"><label class="form-label">Cheque no. *</label><input name="chequeNo" class="form-control"></div>
        <div class="col-4 m-chq d-none"><label class="form-label">Bank</label><input name="bank" class="form-control"></div>
        <div class="col-4 m-chq d-none"><label class="form-label">Cheque date *</label><input type="date" name="chequeDate" class="form-control" value="${addDays(today(), 7)}"></div>
        <div class="col-6"><label class="form-label">Date</label><input type="date" name="date" class="form-control" value="${today()}" max="${today()}" ${Auth.can('account.manage') ? '' : 'readonly'}></div>
        <div class="col-6"><label class="form-label">Note</label><input name="note" class="form-control"></div>
      </div>
      ${bills.length ? `<div class="d-flex justify-content-between align-items-center"><label class="form-label mb-0">Apply to bills <span class="fw-normal">(oldest first unless you change it)</span></label><span class="small unalloc text-body-secondary"></span></div>
      <div class="list-card">${bills.map((b, i) => `<div class="list-row"><div class="main"><div class="title">${esc(b.refNo)}</div><div class="sub">${fmtDate(b.date)} · ${b.days} day(s)${b.overdueDays ? ` · <span class="text-danger">${b.overdueDays} late</span>` : ''} · due ${fmtNum(b.amount)}</div></div>
        <input class="form-control form-control-sm text-end alloc" data-i="${i}" style="width:120px" inputmode="decimal" placeholder="0"></div>`).join('')}</div>` : ''}
      <div class="form-check form-switch mt-2"><input class="form-check-input" type="checkbox" name="wa" id="c-wa" ${c.phone || c.whatsapp ? 'checked' : ''}><label class="form-check-label" for="c-wa"><i class="bi bi-whatsapp text-success"></i> Send confirmation on WhatsApp</label></div>`,
    onShown: ($m) => {
      let manual = !!saleId;
      const unalloc = () => { const rest = round2(num($m.find('[name=amount]').val()) - $m.find('.alloc').toArray().reduce((s, i) => s + num(i.value), 0)); $m.find('.unalloc').text(rest > 0.004 ? `${fmtNum(rest)} on account` : rest < -0.004 ? `${fmtNum(-rest)} over the amount` : ''); };
      const auto = () => {
        let left = num($m.find('[name=amount]').val());
        $m.find('.alloc').each(function () { const use = Math.min(left, bills[this.dataset.i].amount); this.value = use > 0 ? round2(use) : ''; left = round2(left - use); });
      };
      $m.on('input', '[name=amount]', () => { if (!manual) auto(); unalloc(); });
      $m.on('input', '.alloc', () => { manual = true; const total = $m.find('.alloc').toArray().reduce((s, i) => s + num(i.value), 0); if (total > num($m.find('[name=amount]').val())) $m.find('[name=amount]').val(round2(total)); unalloc(); });
      $m.on('change', '[name=mode]', function () { $m.find('.m-chq').toggleClass('d-none', this.value !== 'cheque'); $m.find('.m-cash').toggleClass('d-none', this.value === 'cheque'); });
      $m.on('change', '[name=salesmanId]', function () { const v = this.value ? Dist.salesmanAccountId(this.value) : 'cash'; if (accounts.some((x) => x.id === v)) $m.find('[name=account]').val(v); });
      const bill = bills.findIndex((b) => b.txnId === saleId);
      if (bill >= 0) { $m.find('[name=amount]').val(bills[bill].amount); $m.find(`.alloc[data-i=${bill}]`).val(bills[bill].amount); }
      $m.find('[name=amount]').trigger('select');
    },
    onSubmit: async (v, $m) => {
      const amount = round2(num(v.amount));
      if (!(amount > 0)) throw new AppError('Enter the amount received.');
      const allocations = $m.find('.alloc').toArray().map((i) => ({ saleId: bills[i.dataset.i].txnId, saleNo: bills[i.dataset.i].refNo, type: bills[i.dataset.i].refType, amount: round2(num(i.value)) })).filter((x) => x.amount > 0);
      if (allocations.some((x) => x.amount > bills.find((b) => b.txnId === x.saleId).amount + 0.004)) throw new AppError('A bill amount is more than what is due on it.');
      let doc;
      if (v.mode === 'cheque') doc = (await Dist.saveCheque({ id, customerId, salesmanId: v.salesmanId, amount, chequeNo: v.chequeNo, bank: v.bank, chequeDate: v.chequeDate, date: v.date, note: v.note, allocations })).doc;
      else doc = (await Posting.saveVoucher({ id, type: 'receipt', date: v.date, accountId: v.account, counterAccountId: 'C:' + customerId, amount, method: v.method, note: v.note, salesmanId: v.salesmanId, allocations })).doc;
      UI.toast(`${doc.number} saved — ${money(amount).replace(/&amp;/g, '&')}`);
      if (v.wa && v.mode === 'cash') setTimeout(async () => (await import('../services/whatsapp.js')).shareVoucher(doc), 350);
      return doc;
    },
  });
}

const smSelect = (value) => `<select class="form-select f-sm" aria-label="Salesman"><option value="">All salesmen</option>${UI.options(Catalog.allSalesmen(), value)}</select>`;
const areaSelect = (value) => `<select class="form-select f-area" aria-label="Area"><option value="">All areas</option>${UI.options(Catalog.allAreas(), value)}</select>`;
const tabs = (active) => `<ul class="nav nav-pills mb-3 flex-nowrap overflow-auto">${[['outstanding', 'Outstanding bills', 'receipt-cutoff'], ['cheques', 'Cheques (PDC)', 'bank'], ['collections', 'Collections', 'cash-stack']]
  .map(([k, l, i]) => `<li class="nav-item"><a class="nav-link text-nowrap ${k === active ? 'active' : ''}" href="#/recovery/${k}"><i class="bi bi-${i} me-1"></i>${l}</a></li>`).join('')}</ul>`;

// ---------- outstanding ----------
async function renderOutstanding(el) {
  const $el = $(el);
  let sm = pref.get('recoverySalesman', ''); let area = ''; let f = 'all'; let q = '';
  let aging = new Map();
  $el.html(UI.pageHeader('Recovery', '<button class="btn btn-light btn-sm btn-print"><i class="bi bi-printer"></i><span class="d-none d-sm-inline"> Recovery sheet</span></button>') + tabs('outstanding') + `
    <div class="row g-3 mb-3"><div class="col-lg-7 summary"></div><div class="col-lg-5"><div class="card h-100"><div class="card-body aging"></div></div></div></div>
    <div class="filters"><input type="search" class="form-control flex-grow-2 q" placeholder="Search pharmacy…">${smSelect(sm)}${areaSelect('')}
      <select class="form-select f"><option value="all">All outstanding</option><option value="overdue">Overdue only</option><option value="d30">30+ days late</option></select></div>
    <div class="list"></div>`);
  const rows = () => [...aging.entries()].map(([id, a]) => ({ c: Catalog.party('customers', id), a }))
    .filter((r) => r.c && r.a.balance > 0.5 && (!sm || r.c.salesmanId === sm) && (!area || r.c.areaId === area) && (!q || r.c.name.toLowerCase().includes(q))
      && (f === 'all' || (f === 'overdue' && r.a.overdue > 0.004) || (f === 'd30' && r.a.maxOverdueDays >= 30)))
    .sort((x, y) => y.a.overdue - x.a.overdue || y.a.balance - x.a.balance);
  const draw = () => {
    const list = rows();
    const total = list.reduce((s, r) => s + r.a.balance, 0); const od = list.reduce((s, r) => s + r.a.overdue, 0);
    $el.find('.summary').html(kpiRow([
      { label: 'Outstanding', value: money(total), icon: 'wallet2', sub: `${list.length} pharmacies` },
      { label: 'Overdue', value: money(od), icon: 'exclamation-octagon', tone: od ? 'danger' : 'success', sub: total ? `${Math.round((od / total) * 100)}% of outstanding` : '' },
    ], 'col-6'));
    $el.find('.aging').html(donut(agingBuckets(new Map(list.map((r) => [r.c.id, r.a]))), { center: 'outstanding', size: 130 }));
    pager($el.find('.list'), list, (r) => `<div class="list-card mb-2" data-id="${esc(r.c.id)}"><div class="list-row">
        <div class="main"><a class="title d-block text-reset text-decoration-none" href="#/customers/${encodeURIComponent(r.c.id)}">${esc(r.c.name)}</a><div class="sub">${esc([Catalog.area(r.c.areaId)?.name, Catalog.salesman(r.c.salesmanId)?.name, r.c.phone].filter(Boolean).join(' · '))}</div></div>
        <div class="end"><div class="fw-bold money">${fmtNum(r.a.balance)}</div>${r.a.overdue > 0.004 ? `<span class="badge text-bg-danger">${fmtNum(r.a.overdue)} · ${r.a.maxOverdueDays}d</span>` : ''}</div>
        <button class="btn btn-sm btn-light btn-bills" aria-label="Show bills"><i class="bi bi-chevron-down"></i></button>
        <button class="btn btn-sm btn-primary btn-collect"><i class="bi bi-cash-coin"></i><span class="d-none d-sm-inline"> Collect</span></button></div>
      <div class="bills d-none">${r.a.open.map((o) => `<div class="list-row bg-body-tertiary"><div class="main"><div class="title fw-normal">${o.refType === 'sale' ? `<a href="#/sales/${encodeURIComponent(o.txnId)}">${esc(o.refNo)}</a>` : esc(o.refNo || 'Opening balance')}</div><div class="sub">${fmtDate(o.date)}${o.dueDate ? ` · due ${fmtDate(o.dueDate)}` : ''}${o.overdueDays ? ` · <span class="text-danger">${o.overdueDays} days late</span>` : ''}</div></div><div class="end money">${fmtNum(o.amount)}</div></div>`).join('')}
        <div class="list-row bg-body-tertiary"><button class="btn btn-sm btn-outline-success btn-remind"><i class="bi bi-whatsapp"></i> Send reminder</button></div></div></div>`,
    40, UI.emptyState('Nothing outstanding for this filter', 'check2-circle'));
  };
  const load = async () => { aging = await Posting.customerAging(); draw(); };
  await load();
  $el.on('input', '.q', debounce(() => { q = $el.find('.q').val().toLowerCase(); draw(); }, 150));
  $el.on('change', '.f-sm', function () { sm = this.value; pref.set('recoverySalesman', sm); draw(); });
  $el.on('change', '.f-area', function () { area = this.value; draw(); });
  $el.on('change', '.f', function () { f = this.value; draw(); });
  const idOf = (n) => $(n).closest('[data-id]').data('id');
  $el.on('click', '.btn-bills', function () { $(this).closest('[data-id]').find('.bills').toggleClass('d-none'); $(this).find('i').toggleClass('bi-chevron-down bi-chevron-up'); });
  $el.on('click', '.btn-collect', async function () { if (await collectDialog(idOf(this), { salesmanId: sm })) load(); });
  $el.on('click', '.btn-remind', async function () { (await import('../services/whatsapp.js')).sendReminder(idOf(this), aging.get(idOf(this))); });
  $el.on('click', '.btn-print', () => {
    const list = rows();
    printHTML(`<div class="print-report"><h2>${esc(getSettings().business.name)} — Recovery sheet</h2><div>${fmtDate(today())} · ${esc(Catalog.salesman(sm)?.name || 'All salesmen')}${area ? ' · ' + esc(Catalog.area(area)?.name) : ''}</div><br>
      <table><thead><tr><th>Pharmacy</th><th>Bill</th><th>Date</th><th class="num">Days</th><th class="num">Due amount</th><th class="num">Received</th><th>Remarks</th></tr></thead><tbody>
      ${list.map((r) => r.a.open.map((o, i) => `<tr><td>${i === 0 ? `<b>${esc(r.c.name)}</b><br>${esc([Catalog.area(r.c.areaId)?.name, r.c.phone].filter(Boolean).join(' · '))}` : ''}</td><td>${esc(o.refNo || 'Opening')}</td><td>${fmtDate(o.date)}</td><td class="num">${o.days}</td><td class="num">${fmtNum(o.amount)}</td><td style="width:90px"></td><td style="width:110px"></td></tr>`).join('') + `<tr><td colspan="4" class="num"><b>${esc(r.c.name)} total</b></td><td class="num"><b>${fmtNum(r.a.balance)}</b></td><td></td><td></td></tr>`).join('')}
      <tr><td colspan="4" class="num"><b>Grand total</b></td><td class="num"><b>${fmtNum(list.reduce((s, r) => s + r.a.balance, 0))}</b></td><td></td><td></td></tr></tbody></table></div>`, { page: 'A4' });
  });
}

// ---------- cheques ----------
async function chequeAction(ch, action) {
  const accounts = (await payAccounts()).filter((a) => !a.salesmanId);
  const banks = accounts.filter((a) => a.type === 'bank');
  const title = { deposit: 'Deposit cheque', clear: 'Cheque cleared', bounce: 'Cheque bounced', cancel: 'Cancel cheque' }[action];
  return UI.formModal({
    title: `${title} — ${ch.chequeNo}`, submitLabel: title, submitClass: action === 'bounce' || action === 'cancel' ? 'btn-danger' : 'btn-primary',
    body: `<p><b>${esc(ch.customerName)}</b> · ${money(ch.amount)} · dated ${fmtDate(ch.chequeDate)}</p>
      <div class="row g-2">
      ${action === 'deposit' || action === 'clear' ? `<div class="col-6"><label class="form-label">Bank account</label><select name="accountId" class="form-select">${UI.options(banks.length ? banks : accounts, ch.depositAccountId)}</select>${banks.length ? '' : '<div class="form-text">Add a bank account under Accounts.</div>'}</div>` : ''}
      ${action === 'bounce' ? '<div class="col-6"><label class="form-label">Charges to recover</label><input name="charges" class="form-control" inputmode="decimal" placeholder="0"></div><div class="col-12"><label class="form-label">Reason</label><input name="reason" class="form-control" placeholder="Insufficient funds, signature…"></div>' : ''}
      ${action === 'cancel' ? '<div class="col-12 small text-body-secondary">The cheque is returned to the pharmacy and the amount becomes due again.</div>' : `<div class="col-6"><label class="form-label">Date</label><input type="date" name="date" class="form-control" value="${today()}" max="${today()}"></div>`}</div>`,
    onSubmit: (v) => Dist.updateCheque(ch.id, action, v),
  });
}
const chequeButtons = (c) => (!PENDING_CHEQUE.has(c.status) ? '' : [
  c.status === 'pending' ? '<button class="btn btn-sm btn-outline-primary" data-act="deposit">Deposit</button>' : '',
  '<button class="btn btn-sm btn-primary" data-act="clear">Cleared</button>', '<button class="btn btn-sm btn-outline-danger" data-act="bounce">Bounced</button>',
  c.status === 'pending' ? '<button class="btn btn-sm btn-light" data-act="cancel">Return</button>' : ''].join(''));

async function renderCheques(el) {
  const $el = $(el);
  let f = 'open'; let all = [];
  $el.html(UI.pageHeader('Recovery', '') + tabs('cheques') + `<div class="kpis"></div>
    <div class="chips mb-2">${[['open', 'In hand / deposited'], ['due', 'Due to deposit'], ['cleared', 'Cleared'], ['bounced', 'Bounced'], ['', 'All']].map(([k, l]) => `<span class="chip ${k === f ? 'active' : ''}" data-f="${k}">${l}</span>`).join('')}</div><div class="list-card list"></div>`);
  const draw = () => {
    const list = all.filter((c) => !f || (f === 'open' ? PENDING_CHEQUE.has(c.status) : f === 'due' ? c.status === 'pending' && c.chequeDate <= today() : c.status === f));
    pager($el.find('.list'), list, (c) => `<div class="list-row wrap flex-wrap" data-id="${esc(c.id)}"><div class="thumb"><i class="bi bi-bank"></i></div>
      <a class="main text-reset text-decoration-none" href="#/recovery/cheque/${encodeURIComponent(c.id)}" style="min-width:180px"><div class="title">${esc(c.customerName)} ${statusBadge(Dist.CHEQUE_STATUS, c.status)}</div><div class="sub">Cheque ${esc(c.chequeNo)}${c.bank ? ' · ' + esc(c.bank) : ''} · dated <b class="${c.status === 'pending' && c.chequeDate <= today() ? 'text-danger' : ''}">${fmtDate(c.chequeDate)}</b>${c.salesmanName ? ' · ' + esc(c.salesmanName) : ''}</div></a>
      <div class="end fw-bold money">${fmtNum(c.amount)}</div><div class="d-flex gap-1 flex-wrap">${chequeButtons(c)}</div></div>`, 50, UI.emptyState('No cheques here', 'bank'));
  };
  const load = async () => {
    all = (await idb.getAll('cheques')).sort((a, b) => a.chequeDate.localeCompare(b.chequeDate));
    const open = all.filter((c) => PENDING_CHEQUE.has(c.status));
    const total = (l) => l.reduce((s, c) => s + c.amount, 0);
    const due = open.filter((c) => c.status === 'pending' && c.chequeDate <= today());
    const week = open.filter((c) => c.chequeDate > today() && c.chequeDate <= addDays(today(), 7));
    const bounced = all.filter((c) => c.status === 'bounced');
    $el.find('.kpis').html(kpiRow([
      { label: 'Uncleared', value: money(total(open)), icon: 'hourglass-split', sub: `${open.length} cheque(s)` },
      { label: 'Due to deposit', value: money(total(due)), icon: 'calendar-event', tone: due.length ? 'danger' : 'success', sub: `${due.length} cheque(s)` },
      { label: 'Next 7 days', value: money(total(week)), icon: 'calendar-week', tone: 'info', sub: `${week.length} cheque(s)` },
      { label: 'Bounced', value: money(total(bounced)), icon: 'x-octagon', tone: bounced.length ? 'warning' : 'secondary', sub: `${bounced.length} cheque(s)` },
    ]));
    draw();
  };
  await load();
  $el.on('click', '.chip[data-f]', function () { f = this.dataset.f; $el.find('.chip').removeClass('active'); $(this).addClass('active'); draw(); });
  $el.on('click', '[data-act]', async function () { if (await chequeAction(all.find((c) => c.id === $(this).closest('[data-id]').data('id')), this.dataset.act)) load(); });
}

async function renderCheque(el, id) {
  const $el = $(el).off();
  const c = await idb.get('cheques', id);
  if (!c) { $el.html(UI.pageHeader('Cheque', '', '#/recovery/cheques') + UI.emptyState('Cheque not found', 'x-circle')); return; }
  $el.html(UI.pageHeader(c.number, '', '#/recovery/cheques') + `<div class="card"><div class="card-body">
    <div class="d-flex justify-content-between align-items-start flex-wrap gap-2 mb-3"><div><a class="fw-bold fs-5 text-decoration-none" href="#/customers/${encodeURIComponent(c.customerId)}">${esc(c.customerName)}</a><div class="text-body-secondary">Cheque ${esc(c.chequeNo)}${c.bank ? ' · ' + esc(c.bank) : ''}</div></div><div class="text-end">${statusBadge(Dist.CHEQUE_STATUS, c.status)}<div class="fs-3 fw-bold money">${money(c.amount)}</div></div></div>
    <dl class="row small mb-3">${[['Received', fmtDate(c.date)], ['Cheque date', fmtDate(c.chequeDate)], ['Collected by', c.salesmanName || 'Office'], ['Deposit account', c.depositAccountName], ['Cleared', c.clearedDate && fmtDate(c.clearedDate)], ['Bounced', c.bouncedDate && `${fmtDate(c.bouncedDate)}${c.bounceReason ? ' — ' + c.bounceReason : ''}`], ['Charges', c.bounceCharges && fmtNum(c.bounceCharges)], ['Applied to', (c.allocations || []).map((a) => `${a.saleNo}: ${fmtNum(a.amount)}`).join(', ')], ['Note', c.note]]
      .filter(([, v]) => v).map(([k, v]) => `<dt class="col-5 col-sm-3">${k}</dt><dd class="col-7 col-sm-9">${esc(v)}</dd>`).join('')}</dl>
    <div class="d-flex gap-2 flex-wrap">${chequeButtons(c)}</div></div></div>`);
  $el.on('click', '[data-act]', async function () { if (await chequeAction(c, this.dataset.act)) renderCheque(el, id); });
}

// ---------- collections ----------
async function renderCollections(el) {
  const $el = $(el);
  let from = today(); let to = today(); let sm = ''; let rows = [];
  $el.html(UI.pageHeader('Recovery', '') + tabs('collections') + `<div class="filters"><div><label class="form-label">From</label><input type="date" class="form-control f-from" value="${from}"></div><div><label class="form-label">To</label><input type="date" class="form-control f-to" value="${to}"></div><div><label class="form-label">Salesman</label>${smSelect('')}</div></div><div class="kpis"></div><div class="list-card list"></div>`);
  const load = async () => {
    rows = (await collections(from, to)).filter((r) => !sm || r.salesmanId === sm);
    const total = (m) => rows.filter((r) => !m || r.mode === m).reduce((s, r) => s + r.amount, 0);
    $el.find('.kpis').html(kpiRow([{ label: 'Total collected', value: money(total()), icon: 'cash-stack' }, { label: 'Cash receipts', value: money(total('Receipt')), icon: 'cash', tone: 'success' }, { label: 'With invoices', value: money(total('With invoice')), icon: 'receipt', tone: 'info' }, { label: 'Cheques', value: money(total('Cheque')), icon: 'bank', tone: 'warning' }]));
    pager($el.find('.list'), [...rows].reverse(), (r) => `<a class="list-row" href="${esc(r.href)}"><div class="main"><div class="title">${esc(r.customerName)}</div><div class="sub">${esc(r.refNo)} · ${fmtDate(r.date)} · ${esc(r.mode)} · ${esc(r.account || '')} · ${esc(Catalog.salesman(r.salesmanId)?.name || 'Office')}</div></div><div class="end fw-semibold money">${fmtNum(r.amount)}</div></a>`, 60, UI.emptyState('No collections in this period', 'cash-stack'));
  };
  await load();
  $el.on('change', '.f-from, .f-to, .f-sm', () => { from = $el.find('.f-from').val() || today(); to = $el.find('.f-to').val() || today(); sm = $el.find('.f-sm').val(); load(); });
}

// ---------- credit control ----------
async function renderCredit(el) {
  const $el = $(el);
  const [aging, cheques, balances] = await Promise.all([Posting.customerAging(), idb.getAll('cheques'), Posting.allBalances()]);
  const pdc = new Map();
  for (const c of cheques) if (PENDING_CHEQUE.has(c.status)) pdc.set(c.customerId, (pdc.get(c.customerId) || 0) + c.amount);
  const cfg = getSettings().credit;
  const rows = Catalog.allParties('customers').filter((c) => c.active).map((c) => {
    const a = aging.get(c.id); const bal = balances.get('C:' + c.id)?.balance || 0;
    const exposure = round2(bal + (cfg.includeCheques ? pdc.get(c.id) || 0 : 0));
    const limit = num(c.creditLimit);
    const flags = {
      hold: !!c.creditHold, over: limit > 0 && exposure > limit, near: limit > 0 && exposure <= limit && exposure >= limit * 0.8,
      overdue: (a?.maxOverdueDays || 0) > num(cfg.overdueDays), licence: !!c.licenseExpiry && daysBetween(today(), c.licenseExpiry) <= 60, nolimit: !limit && bal > 0,
    };
    return { c, bal, exposure, limit, a, flags, used: limit ? (exposure / limit) * 100 : 0 };
  });
  let f = 'risk'; let q = '';
  const FILTERS = [['risk', 'Needs attention'], ['over', 'Over limit'], ['near', 'Near limit'], ['overdue', 'Overdue'], ['hold', 'On hold'], ['licence', 'Licence ending'], ['nolimit', 'No limit set'], ['', 'All']];
  const match = (r, k) => !k || (k === 'risk' ? r.flags.hold || r.flags.over || r.flags.overdue || r.flags.licence : r.flags[k]);
  $el.html(UI.pageHeader('Credit control', '<a class="btn btn-light btn-sm" href="#/settings"><i class="bi bi-gear"></i><span class="d-none d-sm-inline"> Rules</span></a>') + `
    <div class="alert alert-light border small py-2"><i class="bi bi-shield-check me-1"></i>Invoices are <b>${cfg.mode === 'block' ? 'blocked' : 'only warned'}</b> when a pharmacy is over its limit, on hold, more than ${cfg.overdueDays} days overdue${cfg.licenseCheck ? ' or has an expired drug licence' : ''}. Linked branches share the head account's group limit.</div>
    <div class="chips mb-2">${FILTERS.map(([k, l]) => `<span class="chip ${k === f ? 'active' : ''}" data-f="${k}">${l} <b>${rows.filter((r) => match(r, k)).length}</b></span>`).join('')}</div>
    <div class="filters"><input type="search" class="form-control q" placeholder="Search pharmacy…"></div><div class="list-card list"></div>`);
  const draw = () => {
    const list = rows.filter((r) => match(r, f) && (!q || r.c.name.toLowerCase().includes(q))).sort((a, b) => b.exposure - a.exposure);
    pager($el.find('.list'), list, (r) => `<div class="list-row wrap flex-wrap" data-id="${esc(r.c.id)}">
      <a class="main text-reset text-decoration-none" href="#/customers/${encodeURIComponent(r.c.id)}" style="min-width:200px"><div class="title">${esc(r.c.name)} ${r.flags.hold ? '<span class="badge text-bg-danger">On hold</span>' : ''} ${licenceBadge(r.c)} ${r.c.parentId ? `<span class="badge text-bg-light border">Branch of ${esc(Catalog.party('customers', r.c.parentId)?.name || '')}</span>` : ''}</div>
        <div class="sub">Used ${fmtNum(r.exposure)}${r.limit ? ` of ${fmtNum(r.limit)}` : ' · no limit'}${r.a?.overdue > 0.004 ? ` · <span class="text-danger">overdue ${fmtNum(r.a.overdue)} (${r.a.maxOverdueDays}d)</span>` : ''}</div>
        ${r.limit ? `<div class="meter mt-1"><span style="width:${Math.min(100, r.used)}%;background:var(--bs-${r.used > 100 ? 'danger' : r.used >= 80 ? 'warning' : 'success'})"></span></div>` : ''}</a>
      ${Auth.can('credit.override') ? `<button class="btn btn-sm btn-light btn-limit">Limit</button><button class="btn btn-sm ${r.flags.hold ? 'btn-outline-success btn-release' : 'btn-outline-danger btn-hold'}">${r.flags.hold ? 'Release' : 'Hold'}</button>` : ''}</div>`,
    60, UI.emptyState('No pharmacies in this group', 'shield-check'));
  };
  draw();
  $el.on('click', '.chip[data-f]', function () { f = this.dataset.f; $el.find('.chip').removeClass('active'); $(this).addClass('active'); draw(); });
  $el.on('input', '.q', debounce(() => { q = $el.find('.q').val().toLowerCase(); draw(); }, 150));
  const partyOf = (n) => Catalog.party('customers', $(n).closest('[data-id]').data('id'));
  const save = async (c, patch) => { await Posting.saveParty('customers', { ...c, ...patch, active: !!c.active }); renderCredit($el.off().empty()[0]); };
  $el.on('click', '.btn-hold', async function () {
    const c = partyOf(this);
    const r = await UI.formModal({ title: `Put ${c.name} on hold`, submitLabel: 'Hold credit', submitClass: 'btn-danger', body: '<label class="form-label">Reason</label><input name="reason" class="form-control" placeholder="e.g. cheque bounced">', onSubmit: (v) => v });
    if (r) save(c, { creditHold: true, holdReason: r.reason }).catch(UI.toastError);
  });
  $el.on('click', '.btn-release', function () { save(partyOf(this), { creditHold: false, holdReason: '' }).catch(UI.toastError); });
  $el.on('click', '.btn-limit', async function () {
    const c = partyOf(this);
    const r = await UI.formModal({ title: `Credit terms — ${c.name}`, body: `<div class="row g-2"><div class="col-6"><label class="form-label">Credit limit</label><input name="creditLimit" class="form-control" inputmode="decimal" value="${c.creditLimit || ''}"></div><div class="col-6"><label class="form-label">Credit days</label><input name="creditDays" class="form-control" inputmode="numeric" value="${c.creditDays || ''}" placeholder="${getSettings().creditDays}"></div></div>`, onSubmit: (v) => v });
    if (r) save(c, r).catch(UI.toastError);
  });
}

export default {
  async render(el, { route, params }) {
    if (route === 'credit') return renderCredit(el);
    Auth.require('voucher.create');
    if (params[0] === 'cheques') return renderCheques(el);
    if (params[0] === 'cheque' && params[1]) return renderCheque(el, params[1]);
    if (params[0] === 'collections') return renderCollections(el);
    return renderOutstanding(el);
  },
};
