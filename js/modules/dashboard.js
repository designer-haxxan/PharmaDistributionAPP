// Dashboard: today's business, work waiting to be done, trends and leaders — all from transaction records.
import * as idb from '../db/idb.js';
import * as UI from '../core/ui.js';
import { esc, fmtNum, fmtQty, fmtTime, fmtDate, today, monthStart, addDays, daysBetween, round2, debounce } from '../core/utils.js';
import { money, expiryBadge, expiryDays, kpiRow } from '../core/views.js';
import { pref, getSettings } from '../core/settings.js';
import * as Auth from '../services/auth.js';
import * as Catalog from '../services/catalog.js';
import * as Posting from '../services/posting.js';
import { dailyTrend, salesmanPerformance, salesBy, agingBuckets, collections } from '../services/analytics.js';
import { barChart, donut, rankBars, meter, compact } from '../core/charts.js';

const $ = window.jQuery;

export async function todayFigures(date = today()) {
  const r = IDBKeyRange.only(date);
  const [sales, purchases, sret, pret, vouchers, entries, accounts, orders] = await idb.read(['sales', 'purchases', 'saleReturns', 'purchaseReturns', 'vouchers', 'entries', 'accounts', 'orders'], (t) => Promise.all([
    t.getAllByIndex('sales', 'date', r), t.getAllByIndex('purchases', 'date', r), t.getAllByIndex('saleReturns', 'date', r),
    t.getAllByIndex('purchaseReturns', 'date', r), t.getAllByIndex('vouchers', 'date', r), t.getAllByIndex('entries', 'date', r), t.getAll('accounts'), t.getAllByIndex('orders', 'date', r),
  ]));
  const live = (x) => x.filter((d) => d.status !== 'void');
  const cashIds = new Set(accounts.filter((a) => ['cash', 'bank'].includes(a.type)).map((a) => a.id));
  const cashEntries = entries.filter((e) => cashIds.has(e.accountId) && e.refType !== 'opening' && e.refType !== 'transfer');
  const s = live(sales); const p = live(purchases); const o = orders.filter((x) => x.status !== 'cancelled');
  const money_ = await collections(date, date);
  return {
    sales: round2(s.reduce((a, d) => a + d.total, 0)), salesCount: s.length,
    purchases: round2(p.reduce((a, d) => a + d.total, 0)), purchasesCount: p.length,
    saleReturns: round2(live(sret).reduce((a, d) => a + d.total, 0)),
    purchaseReturns: round2(live(pret).reduce((a, d) => a + d.total, 0)),
    cashIn: round2(cashEntries.reduce((a, e) => a + e.debit, 0)),
    cashOut: round2(cashEntries.reduce((a, e) => a + e.credit, 0)),
    recovery: round2(money_.reduce((a, c) => a + c.amount, 0)),
    orders: o.length, orderValue: round2(o.reduce((a, d) => a + d.total, 0)),
    txCount: s.length + p.length + live(sret).length + live(pret).length + live(vouchers).length,
    recent: s.sort((a, b) => b.createdAt.localeCompare(a.createdAt)).slice(0, 6),
  };
}

async function build($el) {
  const t = today(); const from = monthStart();
  const u = Auth.user();
  const s = getSettings();
  const [f, bal, aging, trend, perf, topProducts, topPharmacies, topCompanies, pendingOrders, approvedOrders, cheques, sales] = await Promise.all([
    todayFigures(), Posting.allBalances(), Posting.customerAging(), dailyTrend(addDays(t, -29), t), salesmanPerformance(from, t),
    salesBy(from, t, 'line', (i) => ({ key: i.productId, label: i.name })),
    salesBy(from, t, 'doc', (d) => (d.customerId ? { key: d.customerId, label: d.customerName } : null)),
    salesBy(from, t, 'line', (i) => ({ key: i.company || 'Other', label: i.company || 'Other' })),
    idb.getAllByIndex('orders', 'status', 'pending'), idb.getAllByIndex('orders', 'status', 'approved'), idb.getAll('cheques'), idb.getAll('sales'),
  ]);
  const nearDays = Number(s.nearExpiryDays || 0);
  const expBatches = Catalog.allBatches().filter((b) => b.qty > 0 && b.expiry && expiryDays(b.expiry) <= nearDays).sort((a, b) => a.expiry.localeCompare(b.expiry));
  const expired = expBatches.filter((b) => expiryDays(b.expiry) < 0);
  const prods = Catalog.allProducts().filter((p) => p.active && p.trackStock !== false);
  const stockValue = prods.reduce((a, p) => a + Math.max(0, p.stock) * (p.purchasePrice || 0), 0);
  const low = prods.filter((p) => p.stock <= (p.minStock || 0));
  let receivable = 0; let payable = 0; let cashSm = 0; let cashOffice = 0;
  for (const [id, b] of bal) { if (id.startsWith('C:') && b.balance > 0) receivable += b.balance; if (id.startsWith('S:') && b.balance < 0) payable -= b.balance; if (id.startsWith('sman:')) cashSm += b.balance; }
  for (const a of await idb.getAll('accounts')) if (['cash', 'bank'].includes(a.type) && !a.salesmanId) cashOffice += bal.get(a.id)?.balance || 0;
  let overdue = 0; let overdueCount = 0;
  for (const a of aging.values()) if (a.overdue > 0.004) { overdue += a.overdue; overdueCount++; }
  const monthSales = trend.filter((d) => d.date >= from).reduce((a, d) => a + d.sales, 0);
  const monthRecovery = trend.filter((d) => d.date >= from).reduce((a, d) => a + d.recovery, 0);
  const target = Catalog.allSalesmen({ activeOnly: true }).reduce((a, m) => a + Number(m.salesTarget || 0), 0);
  const toDispatch = sales.filter((x) => x.status !== 'void' && x.customerId && x.delivery?.status === 'pending');
  const chequeDue = cheques.filter((c) => c.status === 'pending' && c.chequeDate <= t);
  const licences = Catalog.allParties('customers').filter((c) => c.active && c.licenseExpiry && daysBetween(t, c.licenseExpiry) <= 60);
  const lastBackup = pref.get('lastBackupAt');
  const backupDays = lastBackup ? Math.floor((Date.now() - new Date(lastBackup)) / 86400000) : null;

  const todo = [
    pendingOrders.length + approvedOrders.length && ['clipboard-check', 'warning', `${pendingOrders.length + approvedOrders.length} order(s) to invoice`, money([...pendingOrders, ...approvedOrders].reduce((a, o) => a + o.total, 0)), '#/orders', 'order.manage'],
    toDispatch.length && ['truck', 'info', `${toDispatch.length} invoice(s) to dispatch`, money(toDispatch.reduce((a, x) => a + x.total, 0)), '#/delivery/new', 'delivery.manage'],
    chequeDue.length && ['bank', 'danger', `${chequeDue.length} cheque(s) due for deposit`, money(chequeDue.reduce((a, c) => a + c.amount, 0)), '#/recovery/cheques', 'voucher.create'],
    overdueCount && ['alarm', 'danger', `${overdueCount} pharmacies overdue`, money(overdue), '#/recovery'],
    cashSm > 0.5 && ['safe', 'warning', 'Cash not yet handed over', money(cashSm), '#/salesmen'],
    expired.length && ['exclamation-octagon', 'danger', `${expired.length} expired batch(es) in stock`, 'Claim from the company', '#/expiry?f=expired'],
    expBatches.length - expired.length > 0 && ['hourglass-split', 'warning', `${expBatches.length - expired.length} batch(es) expiring in ${nearDays} days`, money(expBatches.slice(expired.length).reduce((a, b) => a + b.qty * (b.cost || 0), 0)), '#/expiry'],
    low.length && ['box-seam', 'warning', `${low.length} product(s) below minimum`, 'Open the purchase planner', '#/reports/planner', 'reports.view'],
    licences.length && ['file-earmark-medical', 'danger', `${licences.length} pharmacy licence(s) expired or ending`, licences.slice(0, 2).map((c) => esc(c.name)).join(', '), '#/credit'],
  ].filter((x) => x && (!x[5] || Auth.can(x[5])));

  const act = (href, icon, label, perm) => (!perm || Auth.can(perm) ? `<a class="btn btn-sm" href="${href}"><i class="bi bi-${icon} me-1"></i>${label}</a>` : '');
  const heroStat = (label, value, sub) => `<div class="col-6 col-lg-3"><div class="hero-label">${label}</div><div class="hero-value">${value}</div><div class="small opacity-75">${sub}</div></div>`;
  const card = (title, body, more = null, cls = 'col-lg-6') => `<div class="${cls}"><div class="card h-100"><div class="card-body"><h2 class="section-title">${title}${more ? `<a class="more" href="${more}">View all</a>` : ''}</h2>${body}</div></div></div>`;
  const empty = (text) => `<div class="text-center text-body-secondary small py-4">${text}</div>`;
  const leaders = perf.filter((r) => r.salesman && (r.salesman.role !== 'delivery' || r.net));

  if (!Catalog.allProducts().length && !Catalog.allParties('customers').length) {
    $el.html(`<div class="hero mb-3"><h1 class="h4 fw-bold">Welcome, ${esc(u.name.split(' ')[0])}</h1><p class="mb-3 opacity-75">Set up your distribution in this order, or load sample data to look around first.</p><div class="hero-actions">${Auth.can('settings.manage') ? '<a class="btn" href="#/settings"><i class="bi bi-database-add me-1"></i>Load sample data</a>' : ''}</div></div>
      <div class="list-card">${[['gear', 'Business details', 'Name, drug sale licence, NTN and invoice warranty', '#/settings'], ['building', 'Companies', 'The manufacturers and importers you buy from', '#/suppliers'], ['capsule', 'Products', 'Packs, MRP, trade price and opening batches', '#/products'], ['person-badge', 'Salesmen', 'Order bookers and delivery men with targets', '#/salesmen'], ['geo-alt', 'Areas & routes', 'Visit days for each area', '#/areas'], ['hospital', 'Pharmacies', 'Licence, credit limit, area and salesman', '#/customers'], ['bag', 'First purchase', 'Receive stock with batch and expiry', '#/purchase/new']]
        .map(([i, title, sub, href], n) => `<a class="list-row" href="${href}"><div class="thumb">${n + 1}</div><div class="main"><div class="title"><i class="bi bi-${i} me-2"></i>${title}</div><div class="sub">${sub}</div></div><i class="bi bi-chevron-right"></i></a>`).join('')}</div>`);
    return;
  }

  $el.html(`
    <div class="hero mb-3">
      <div class="d-flex flex-wrap justify-content-between gap-2 mb-3"><div><div class="small opacity-75">${new Date().toLocaleDateString(undefined, { weekday: 'long', day: 'numeric', month: 'long' })}</div><h1 class="h5 fw-bold mb-0">Hello, ${esc(u.name.split(' ')[0])}</h1></div>
        <div class="hero-actions">${act('#/order', 'clipboard-plus', 'Book order', 'order.manage')}${act('#/pos', 'file-earmark-plus', 'Invoice', 'sale.create')}${act('#/recovery', 'cash-coin', 'Collect', 'voucher.create')}${act('#/purchase/new', 'bag-plus', 'Purchase', 'purchase.manage')}</div></div>
      <div class="row g-3">
        ${heroStat('Sales today', compact(f.sales), `${f.salesCount} invoice(s)`)}
        ${heroStat('Recovered today', compact(f.recovery), 'cash, bank and cheques')}
        ${heroStat('Orders today', compact(f.orderValue), `${f.orders} order(s)`)}
        <div class="col-6 col-lg-3"><div class="hero-label">Month to date</div><div class="hero-value">${compact(monthSales)}</div><div class="small opacity-75">${target ? `${Math.round((monthSales / target) * 100)}% of ${compact(target)} target` : `${compact(monthRecovery)} recovered`}</div>${target ? `<div class="progress mt-1"><div class="progress-bar" style="width:${Math.min(100, (monthSales / target) * 100)}%"></div></div>` : ''}</div>
      </div></div>
    ${!navigator.onLine ? '<div class="alert alert-secondary py-2 small"><i class="bi bi-wifi-off me-1"></i>You are offline. Everything you do is saved on this device.</div>' : ''}
    ${Auth.can('backup.export') && (backupDays === null || backupDays >= 7) ? `<div class="alert alert-warning py-2 small d-flex align-items-center gap-2"><i class="bi bi-exclamation-triangle"></i><div class="flex-grow-1">${backupDays === null ? 'No backup has been made on this device yet.' : `Last backup was ${backupDays} days ago.`} Your data only lives on this device.</div><a class="btn btn-sm btn-warning" href="#/backup">Back up</a></div>` : ''}
    ${kpiRow([
      { label: 'Market outstanding', value: money(receivable), icon: 'wallet2', tone: 'warning', href: '#/recovery', sub: `${money(overdue)} overdue` },
      Auth.can('purchase.manage') && { label: 'Payable to companies', value: money(payable), icon: 'building', tone: 'danger', href: '#/suppliers' },
      { label: 'Stock value (cost)', value: money(stockValue), icon: 'boxes', href: '#/statement', sub: `${prods.length} products` },
      Auth.can('account.manage') && { label: 'Cash & bank', value: money(cashOffice), icon: 'safe', tone: 'success', href: '#/accounts', sub: cashSm > 0.5 ? `+ ${money(cashSm)} with salesmen` : 'office accounts' },
    ])}
    <div class="row g-3 mb-3">
      ${card('Sales and recovery — last 30 days', barChart(trend, [{ key: 'sales', label: 'Net sales', color: 'var(--chart-1)' }, { key: 'recovery', label: 'Recovery', color: 'var(--chart-2)' }]), '#/reports/sales', 'col-xl-8')}
      <div class="col-xl-4"><div class="card h-100"><div class="card-body"><h2 class="section-title">Needs attention</h2>${todo.length ? `<div class="d-flex flex-column gap-1">${todo.map(([icon, tone, title, sub, href]) => `<a class="d-flex align-items-center gap-2 text-reset text-decoration-none py-1" href="${href}"><span class="kpi-icon tone-${tone}" style="width:34px;height:34px;font-size:1rem"><i class="bi bi-${icon}"></i></span><span class="min-w-0 flex-grow-1"><span class="d-block fw-semibold small">${title}</span><span class="d-block small text-body-secondary text-truncate">${sub}</span></span><i class="bi bi-chevron-right small text-body-secondary"></i></a>`).join('')}</div>` : empty('<i class="bi bi-check-circle fs-3 d-block mb-1"></i>Nothing is waiting.')}</div></div></div>
    </div>
    <div class="row g-3 mb-3">
      ${card('Outstanding by age', donut(agingBuckets(aging).map((b, i) => ({ ...b, color: ['var(--chart-1)', 'var(--chart-3)', 'var(--chart-2)', '#f97316', 'var(--chart-4)'][i] })), { center: 'receivable' }), '#/reports/credit-aging', 'col-lg-5')}
      ${card('Salesman scorecard — this month', leaders.length ? leaders.slice(0, 6).map((r) => `<a class="d-block text-reset text-decoration-none mb-2" href="#/salesmen/${encodeURIComponent(r.id)}"><div class="d-flex justify-content-between small"><b>${esc(r.name)}</b><span>${fmtNum(r.net)}${r.salesTarget ? ` <span class="text-body-secondary">· ${Math.round(r.salesPct)}%</span>` : ''}</span></div>${meter(r.salesTarget ? r.salesPct : r.net > 0 ? 100 : 0)}<div class="small text-body-secondary">Recovery ${fmtNum(r.recovery)} · outstanding ${fmtNum(r.outstanding)}</div></a>`).join('') : empty('Add salesmen to see their performance.'), '#/salesmen', 'col-lg-7')}
    </div>
    <div class="row g-3 mb-3">
      ${card('Top products', topProducts.length ? rankBars(topProducts.slice(0, 7).map((x) => ({ label: x.label, value: x.net, href: `#/stock/${encodeURIComponent(x.key)}` }))) : empty('No sales this month yet.'), '#/reports/product-sales', 'col-lg-4')}
      ${card('Top pharmacies', topPharmacies.length ? rankBars(topPharmacies.slice(0, 7).map((x) => ({ label: x.label, value: x.net, href: `#/customers/${encodeURIComponent(x.key)}` }))) : empty('No sales this month yet.'), '#/reports/pharmacy-sales', 'col-lg-4')}
      ${card('Sales by company', topCompanies.length ? rankBars(topCompanies.slice(0, 7).map((x) => ({ label: x.label, value: x.net }))) : empty('No sales this month yet.'), '#/reports/company-sales', 'col-lg-4')}
    </div>
    <div class="row g-3">
      <div class="col-lg-6"><h2 class="section-title">Today's invoices<a class="more" href="#/sales">View all</a></h2><div class="list-card">${f.recent.map((x) => `<a class="list-row" href="#/sales/${encodeURIComponent(x.id)}"><div class="main"><div class="title">${esc(x.customerName)}</div><div class="sub">${esc(x.number)} · ${fmtTime(x.createdAt)}${x.salesmanName ? ' · ' + esc(x.salesmanName) : ''}</div></div><div class="end fw-semibold money">${fmtNum(x.total)}</div></a>`).join('') || UI.emptyState('No invoices yet today', 'receipt')}</div></div>
      <div class="col-lg-6"><h2 class="section-title">Expiring soonest<a class="more" href="#/expiry">View all</a></h2><div class="list-card">${expBatches.slice(0, 6).map((b) => { const p = Catalog.product(b.productId); return p ? `<a class="list-row" href="#/stock/${encodeURIComponent(p.id)}"><div class="main"><div class="title">${esc(p.name)}</div><div class="sub">Batch ${esc(b.batchNo)} · ${fmtQty(b.qty)} ${esc(p.unit)}</div></div><div class="end">${expiryBadge(b.expiry, { short: true })}</div></a>` : ''; }).join('') || UI.emptyState(`Nothing expires within ${nearDays} days`, 'check-circle')}</div></div>
    </div>`);
}

export default {
  async render(el) {
    this.destroy();
    const $el = $(el);
    await build($el);
    this._h = debounce(() => { if (el.isConnected) build($el); }, 300);
    document.addEventListener('data:changed', this._h);
  },
  destroy() { if (this._h) document.removeEventListener('data:changed', this._h); this._h = null; },
};
