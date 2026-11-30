// Reusable view fragments: document links, ledger tables, date filters, balance formatting.
import { esc, fmtNum, fmtQty, fmtDate, today, monthStart } from './utils.js';
import { getSettings } from './settings.js';

export const cur = () => getSettings().currency;
export const money = (n) => `${esc(cur())} ${fmtNum(n)}`;

const REF_ROUTES = {
  sale: (id) => `#/sales/${id}`, purchase: (id) => `#/purchases/${id}`,
  saleReturn: (id) => `#/returns/sale/${id}`, purchaseReturn: (id) => `#/returns/purchase/${id}`,
  receipt: (id) => `#/vouchers/${id}`, payment: (id) => `#/vouchers/${id}`, transfer: (id) => `#/vouchers/${id}`,
  cheque: (id) => `#/recovery/cheque/${id}`, chequeClear: (id) => `#/recovery/cheque/${id}`, chequeBounce: (id) => `#/recovery/cheque/${id}`, claim: (id) => `#/claims/${id}`,
};
export const REF_LABELS = { sale: 'Invoice', purchase: 'Purchase', saleReturn: 'Sale return', purchaseReturn: 'Purchase return', receipt: 'Receipt', payment: 'Payment', transfer: 'Transfer', opening: 'Opening balance',
  cheque: 'Cheque received', chequeClear: 'Cheque cleared', chequeBounce: 'Cheque bounced', claim: 'Claim settled' };

export function refLink(refType, id, text) {
  const r = REF_ROUTES[refType];
  return r ? `<a href="${r(encodeURIComponent(String(id).replace(/:(clear|bounce|settle)$/, '')))}">${esc(text)}</a>` : esc(text);
}

// Balance with Dr/Cr suffix. debitNormal: true for customers/cash/bank/assets/expenses.
export function balText(balance, debitNormal = true) {
  const v = debitNormal ? balance : -balance;
  if (Math.abs(v) < 0.005) return money(0);
  return v > 0 ? money(v) : `${money(-v)} ${debitNormal ? 'Cr' : 'Dr'}`;
}

export function dateFilter(from, to, extra = '') {
  return `<form class="filters date-filter">
    <div><label class="form-label small mb-0">From</label><input type="date" name="from" class="form-control form-control-sm" value="${esc(from)}"></div>
    <div><label class="form-label small mb-0">To</label><input type="date" name="to" class="form-control form-control-sm" value="${esc(to)}"></div>
    ${extra}
    <div class="d-flex align-items-end gap-1" style="flex:0 0 auto">
      <div class="btn-group btn-group-sm">
        <button type="button" class="btn btn-outline-secondary" data-range="today">Today</button>
        <button type="button" class="btn btn-outline-secondary" data-range="month">Month</button>
        <button type="button" class="btn btn-outline-secondary" data-range="all">All</button>
      </div>
      <button class="btn btn-primary btn-sm">Apply</button>
    </div></form>`;
}
export function rangeFor(key) {
  if (key === 'today') return [today(), today()];
  if (key === 'month') return [monthStart(), today()];
  return ['2000-01-01', today()];
}
// Wires the quick-range buttons; calls cb(from, to) on apply.
export function bindDateFilter($root, cb) {
  $root.on('click', '.date-filter [data-range]', function () {
    const [f, t] = rangeFor(this.dataset.range);
    const $f = $(this).closest('form');
    $f.find('[name=from]').val(f); $f.find('[name=to]').val(t);
    $f.trigger('submit');
  });
  $root.on('submit', '.date-filter', function (e) {
    e.preventDefault();
    const fd = Object.fromEntries(new FormData(this).entries());
    cb(fd.from || '2000-01-01', fd.to || today(), fd);
  });
}

export function ledgerTable(led, { debitNormal = true, showAccount = false, accountName = null } = {}) {
  const rows = led.rows.map((e) => `<tr>
      <td class="text-nowrap">${fmtDate(e.date)}</td>
      <td class="text-nowrap">${refLink(e.refType, e.txnId, e.refNo || '')}<div class="small text-body-secondary">${esc(REF_LABELS[e.refType] || e.refType)}</div></td>
      ${showAccount ? `<td>${esc(accountName ? accountName(e.accountId) : e.accountId)}</td>` : ''}
      <td class="small">${esc(e.memo)}</td>
      <td class="num">${e.debit ? fmtNum(e.debit) : ''}</td>
      <td class="num">${e.credit ? fmtNum(e.credit) : ''}</td>
      <td class="num fw-semibold">${balText(e.running, debitNormal)}</td></tr>`).join('');
  return `<div class="table-responsive"><table class="table table-sm table-hover table-report align-middle mb-0">
    <thead><tr><th>Date</th><th>Ref</th>${showAccount ? '<th>Account</th>' : ''}<th>Details</th><th class="num">Debit</th><th class="num">Credit</th><th class="num">Balance</th></tr></thead>
    <tbody><tr class="table-light"><td colspan="${showAccount ? 6 : 5}">Opening balance</td><td class="num fw-semibold">${balText(led.opening, debitNormal)}</td></tr>
    ${rows || `<tr><td colspan="${showAccount ? 7 : 6}" class="text-center text-body-secondary py-3">No transactions in this period</td></tr>`}</tbody>
    <tfoot><tr class="fw-semibold"><td colspan="${showAccount ? 4 : 3}">Totals / closing</td><td class="num">${fmtNum(led.debit)}</td><td class="num">${fmtNum(led.credit)}</td><td class="num">${balText(led.closing, debitNormal)}</td></tr></tfoot>
    </table></div>`;
}

// Simple incremental "load more" list rendering (keeps the DOM small).
export function pager($container, items, rowFn, pageSize = 50, empty = '') {
  let shown = 0;
  const more = () => {
    const chunk = items.slice(shown, shown + pageSize);
    shown += chunk.length;
    $container.find('.pager-more').remove();
    $container.append(chunk.map(rowFn).join(''));
    if (shown < items.length) $container.append(`<button class="list-row pager-more justify-content-center text-primary">Show more (${items.length - shown} remaining)</button>`);
  };
  $container.empty();
  if (!items.length) { $container.html(empty); return; }
  $container.off('click.pager').on('click.pager', '.pager-more', more);
  more();
}

// ---------- pharmacy: packs, schedules ----------
// Stock is kept in single units (tablets, bottles…). Products sold in packs show "45 tablet (4 strip + 5)".
export function stockText(p, qty = p?.stock || 0) {
  if (!p) return fmtQty(qty);
  const base = `${fmtQty(qty)} ${esc(p.unit || '')}`;
  const n = Number(p.packQty) || 1;
  if (n <= 1 || qty <= 0) return base;
  const packs = Math.floor(qty / n + 1e-9); const rest = Math.round((qty - packs * n) * 1000) / 1000;
  return `${base} <span class="text-body-secondary">(${packs} ${esc(p.packUnit || 'pack')}${rest ? ` + ${fmtQty(rest)}` : ''})</span>`;
}
// Product description line: generic, strength, company, pack.
export const productSub = (p) => [p.activeIngredient, p.strength, p.company, (Number(p.packQty) || 1) > 1 ? `${p.packUnit || 'pack'} of ${fmtQty(p.packQty)}` : p.packSize].filter(Boolean).join(' · ');
export function scheduleBadge(p) {
  if (p?.schedule === 'controlled') return '<span class="badge text-bg-danger" title="Controlled drug: patient and doctor required">CD</span>';
  if (p?.schedule === 'rx') return '<span class="badge text-bg-info" title="Prescription only">Rx</span>';
  return '';
}

// ---------- distribution ----------
// Headline figure tile. tone: primary | success | warning | danger | info | secondary
export function kpi({ label, value, icon, tone = 'primary', href = null, sub = '' }) {
  const tag = href ? 'a' : 'div';
  return `<${tag} class="card kpi" ${href ? `href="${esc(href)}"` : ''}><div class="kpi-icon tone-${tone}"><i class="bi bi-${icon}"></i></div>
    <div class="min-w-0"><div class="kpi-label">${label}</div><div class="kpi-value">${value}</div>${sub ? `<div class="kpi-sub">${sub}</div>` : ''}</div></${tag}>`;
}
export const kpiRow = (tiles, cols = 'col-6 col-xl-3') => `<div class="row g-2 mb-3">${tiles.filter(Boolean).map((t) => `<div class="${cols}">${kpi(t)}</div>`).join('')}</div>`;
export const statusBadge = (map, status) => { const [label, tone] = map[status] || [status, 'secondary']; return `<span class="badge text-bg-${tone}">${esc(label)}</span>`; };
export const initials = (name) => String(name || '?').split(/\s+/).slice(0, 2).map((w) => w[0] || '').join('').toUpperCase();
export const bonusTag = (bonus, title = '') => (bonus > 0 ? `<span class="bonus-tag" title="${esc(title || 'Bonus (free) quantity')}"><i class="bi bi-gift"></i>+${fmtQty(bonus)}</span>` : '');
export const DELIVERY_STATUS = { pending: ['To dispatch', 'warning'], dispatched: ['On the way', 'info'], delivered: ['Delivered', 'success'] };
export function licenceBadge(party) {
  const d = expiryDays(party?.licenseExpiry);
  if (d === null) return party?.licenseNo ? '' : '<span class="badge text-bg-light border">No licence on file</span>';
  if (d < 0) return '<span class="badge text-bg-danger">Licence expired</span>';
  return d <= 60 ? `<span class="badge text-bg-warning">Licence ends in ${d}d</span>` : '';
}

// ---------- expiry ----------
export function expiryDays(expiry, on = today()) {
  if (!expiry) return null;
  return Math.round((new Date(expiry + 'T00:00:00') - new Date(on + 'T00:00:00')) / 86400000);
}
// 'expired' | 'near' | 'ok' | 'none'
export function expiryState(expiry) {
  const d = expiryDays(expiry);
  if (d === null) return 'none';
  if (d < 0) return 'expired';
  return d <= Number(getSettings().nearExpiryDays || 0) ? 'near' : 'ok';
}
export function fmtExpiry(expiry) {
  if (!expiry) return 'No expiry';
  const d = new Date(expiry + 'T00:00:00');
  return d.toLocaleDateString(undefined, { day: '2-digit', month: 'short', year: 'numeric' });
}
export function expiryBadge(expiry, { short = false } = {}) {
  const st = expiryState(expiry);
  if (st === 'none') return short ? '' : '<span class="badge text-bg-light border">No expiry</span>';
  const d = expiryDays(expiry);
  const cls = { expired: 'text-bg-danger', near: 'text-bg-warning', ok: 'text-bg-light border' }[st];
  const left = st === 'expired' ? `expired ${-d}d ago` : `${d}d left`;
  return `<span class="badge ${cls}" title="Expiry ${esc(expiry)}">Exp ${esc(fmtExpiry(expiry))}${st !== 'ok' || !short ? ` · ${left}` : ''}</span>`;
}
