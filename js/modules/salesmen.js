// Salesmen (targets, performance, commission, cash handover) and areas / beat plan (#/areas).
import * as idb from '../db/idb.js';
import * as UI from '../core/ui.js';
import { esc, fmtNum, fmtDate, today, monthStart, addDays, WEEKDAYS } from '../core/utils.js';
import { money, kpiRow, initials, bindDateFilter, dateFilter, pager } from '../core/views.js';
import * as Auth from '../services/auth.js';
import * as Catalog from '../services/catalog.js';
import * as Dist from '../services/distribution.js';
import { salesmanPerformance, collections } from '../services/analytics.js';
import { meter, barChart } from '../core/charts.js';
import { printHTML } from '../printer/printer.js';
import { getSettings } from '../core/settings.js';

const $ = window.jQuery;
const manage = () => Auth.can('salesman.manage');

export async function editSalesman(s = null) {
  const v = s || { role: 'booker', active: 1 };
  const field = (name, label, ph = '', cls = 'col-6') => `<div class="${cls}"><label class="form-label">${label}</label><input name="${name}" class="form-control" inputmode="decimal" value="${v[name] || ''}" placeholder="${ph}"></div>`;
  return UI.formModal({
    title: s ? 'Edit salesman' : 'New salesman', size: 'lg',
    body: `<div class="row g-2">
      <div class="col-md-6"><label class="form-label">Name *</label><input name="name" class="form-control" maxlength="100" value="${esc(v.name)}"></div>
      <div class="col-md-6"><label class="form-label">Role</label><select name="role" class="form-select">${Object.entries(Dist.SALESMAN_ROLES).map(([k, l]) => `<option value="${k}" ${v.role === k ? 'selected' : ''}>${l}</option>`).join('')}</select></div>
      <div class="col-6 col-md-4"><label class="form-label">Phone</label><input name="phone" type="tel" class="form-control" value="${esc(v.phone)}"></div>
      <div class="col-6 col-md-4"><label class="form-label">CNIC</label><input name="cnic" class="form-control" value="${esc(v.cnic)}" placeholder="xxxxx-xxxxxxx-x"></div>
      <div class="col-md-4"><label class="form-label">Vehicle / bike no.</label><input name="vehicle" class="form-control" value="${esc(v.vehicle)}"></div>
      <div class="col-12 form-section">Monthly targets</div>
      ${field('salesTarget', 'Sales target (net)', 'e.g. 1500000')}${field('recoveryTarget', 'Recovery target', 'e.g. 1200000')}
      <div class="col-12 form-section">Pay &amp; limits</div>
      ${field('salary', 'Monthly salary', '', 'col-6 col-md-3')}${field('commissionSales', 'Commission % on sales', '', 'col-6 col-md-3')}${field('commissionRecovery', 'Commission % on recovery', '', 'col-6 col-md-3')}${field('creditLimit', 'Market credit limit', 'no limit', 'col-6 col-md-3')}
      <div class="col-12 small text-body-secondary">The market credit limit caps the total outstanding of all pharmacies assigned to this salesman.</div>
      <div class="col-12"><label class="form-label">Note</label><input name="note" class="form-control" value="${esc(v.note)}"></div>
      ${s ? `<div class="col-12"><div class="form-check form-switch"><input class="form-check-input" type="checkbox" name="active" id="sm-active" ${v.active ? 'checked' : ''}><label class="form-check-label" for="sm-active">Active</label></div></div>` : ''}</div>`,
    onSubmit: (f) => Dist.saveSalesman({ ...f, id: s?.id, active: s ? f.active : true }),
  });
}

const targetLine = (label, value, target, pct) => `<div class="small d-flex justify-content-between"><span>${label} <b>${fmtNum(value)}</b></span><span class="text-body-secondary">${target ? `${Math.round(pct)}% of ${fmtNum(target)}` : 'no target'}</span></div>${meter(pct)}`;

async function renderList(el) {
  const $el = $(el);
  let from = monthStart(); let to = today();
  $el.html(UI.pageHeader('Salesmen & targets', `<a class="btn btn-light btn-sm" href="#/areas"><i class="bi bi-geo-alt"></i><span class="d-none d-sm-inline"> Areas &amp; routes</span></a><button class="btn btn-light btn-sm btn-print"><i class="bi bi-printer"></i></button>${manage() ? '<button class="btn btn-primary btn-sm btn-add"><i class="bi bi-plus-lg"></i> Add</button>' : ''}`) + dateFilter(from, to) + '<div class="kpis"></div><div class="row g-3 cards"></div>');
  let rows = [];
  const load = async () => {
    rows = await salesmanPerformance(from, to);
    const total = (k) => rows.reduce((s, r) => s + r[k], 0);
    $el.find('.kpis').html(kpiRow([
      { label: 'Net sales', value: money(total('net')), icon: 'graph-up-arrow' }, { label: 'Recovery', value: money(total('recovery')), icon: 'cash-coin', tone: 'success' },
      { label: 'Market outstanding', value: money(total('outstanding')), icon: 'wallet2', tone: 'warning', sub: `${money(total('overdue'))} overdue` }, { label: 'Cash with salesmen', value: money(total('cashInHand')), icon: 'safe', tone: total('cashInHand') > 0 ? 'danger' : 'success' },
    ]));
    const withPeople = rows.filter((r) => r.salesman);
    $el.find('.cards').html(withPeople.map((r, i) => `<div class="col-md-6 col-xl-4"><a class="card h-100 text-reset text-decoration-none" href="#/salesmen/${encodeURIComponent(r.id)}"><div class="card-body">
        <div class="d-flex gap-2 align-items-center mb-3"><div class="thumb">${esc(initials(r.name))}</div><div class="min-w-0 flex-grow-1"><div class="fw-bold text-truncate">${esc(r.name)} ${r.salesman.active ? '' : '<span class="badge text-bg-secondary">Inactive</span>'}</div><div class="small text-body-secondary">${esc(Dist.SALESMAN_ROLES[r.salesman.role])} · ${r.pharmacies} pharmacies</div></div>${i === 0 && r.net > 0 ? '<span class="badge text-bg-warning"><i class="bi bi-trophy"></i> Top</span>' : ''}</div>
        <div class="mb-2">${targetLine('Sales', r.net, r.salesTarget, r.salesPct)}</div><div class="mb-3">${targetLine('Recovery', r.recovery, r.recoveryTarget, r.recoveryPct)}</div>
        <div class="row g-1 small text-center">
          <div class="col-3"><div class="text-body-secondary">Orders</div><b>${r.orders}</b></div><div class="col-3"><div class="text-body-secondary">Strike</div><b>${r.strikeRate === null ? '—' : Math.round(r.strikeRate) + '%'}</b></div>
          <div class="col-3"><div class="text-body-secondary">Due</div><b>${fmtNum(r.outstanding).replace(/\.\d+$/, '')}</b></div><div class="col-3"><div class="text-body-secondary">Cash</div><b class="${r.cashInHand > 0 ? 'text-danger' : ''}">${fmtNum(r.cashInHand).replace(/\.\d+$/, '')}</b></div></div></div></a></div>`).join('')
      || `<div class="col-12">${UI.emptyState('Add your order bookers, salesmen and delivery men.', 'person-badge', manage() ? '<button class="btn btn-primary btn-sm mt-3 btn-add">Add salesman</button>' : '')}</div>`);
  };
  await load();
  bindDateFilter($el, (f, t) => { from = f; to = t; load(); });
  $el.on('click', '.btn-add', async () => { if (await editSalesman()) load(); });
  $el.on('click', '.btn-print', () => printHTML(`<div class="print-report"><h2>${esc(getSettings().business.name)} — Salesman performance</h2><div>${fmtDate(from)} to ${fmtDate(to)}</div><br><table><thead><tr><th>Salesman</th><th class="num">Net sales</th><th class="num">Target</th><th class="num">%</th><th class="num">Recovery</th><th class="num">Target</th><th class="num">%</th><th class="num">Outstanding</th><th class="num">Overdue</th><th class="num">Commission</th></tr></thead><tbody>
    ${rows.map((r) => `<tr><td>${esc(r.name)}</td><td class="num">${fmtNum(r.net)}</td><td class="num">${r.salesTarget ? fmtNum(r.salesTarget) : ''}</td><td class="num">${r.salesPct === null ? '' : Math.round(r.salesPct)}</td><td class="num">${fmtNum(r.recovery)}</td><td class="num">${r.recoveryTarget ? fmtNum(r.recoveryTarget) : ''}</td><td class="num">${r.recoveryPct === null ? '' : Math.round(r.recoveryPct)}</td><td class="num">${fmtNum(r.outstanding)}</td><td class="num">${fmtNum(r.overdue)}</td><td class="num">${fmtNum(r.commission)}</td></tr>`).join('')}</tbody></table></div>`, { page: 'A4 landscape' }));
}

async function renderDetail(el, id) {
  const $el = $(el).off();
  const s = Catalog.salesman(id);
  if (!s) { $el.html(UI.pageHeader('Salesman', '', '#/salesmen') + UI.emptyState('Salesman not found', 'x-circle')); return; }
  let from = monthStart(); let to = today();
  $el.html(UI.pageHeader(s.name, manage() ? '<button class="btn btn-light btn-sm btn-edit" aria-label="Edit"><i class="bi bi-pencil"></i></button><button class="btn btn-light btn-sm btn-del" aria-label="Delete"><i class="bi bi-trash"></i></button>' : '', '#/salesmen') + dateFilter(from, to) + '<div class="body"></div>');
  const load = async () => {
    const since = addDays(today(), -13);
    const [perf, money_, sales, recent] = await Promise.all([salesmanPerformance(from, to), collections(from, to), idb.getAllByIndex('sales', 'salesmanId', id), collections(since, today())]);
    const r = perf.find((x) => x.id === id) || { net: 0, sales: 0, returns: 0, recovery: 0, orders: 0, visits: 0, productive: 0, outstanding: 0, overdue: 0, pharmacies: 0, cashInHand: 0, commission: 0, salesTarget: 0, recoveryTarget: 0, salesPct: null, recoveryPct: null, strikeRate: null, invoices: 0, buyers: new Set() };
    const mine = money_.filter((m) => m.salesmanId === id).reverse();
    const invoices = sales.filter((d) => d.status !== 'void' && d.date >= from && d.date <= to).sort((a, b) => b.createdAt.localeCompare(a.createdAt));
    const byDay = new Map(Array.from({ length: 14 }, (_, i) => addDays(since, i)).map((date) => [date, { date, sales: 0, recovery: 0 }]));
    for (const d of sales) if (d.status !== 'void' && byDay.has(d.date)) byDay.get(d.date).sales += d.total;
    for (const m of recent) if (m.salesmanId === id && byDay.has(m.date)) byDay.get(m.date).recovery += m.amount;
    const areas = Catalog.allAreas().filter((a) => a.salesmanId === id);
    $el.find('.body').html(`
      <div class="card mb-3"><div class="card-body d-flex flex-wrap gap-3 align-items-center"><div class="thumb">${esc(initials(s.name))}</div>
        <div class="flex-grow-1"><div class="fw-bold">${esc(Dist.SALESMAN_ROLES[s.role])} ${s.active ? '' : '<span class="badge text-bg-secondary">Inactive</span>'}</div><div class="small text-body-secondary">${esc([s.phone, s.cnic, s.vehicle, areas.length && 'Areas: ' + areas.map((a) => a.name).join(', ')].filter(Boolean).join(' · ') || 'No details')}</div></div>
        <div class="d-flex gap-2 flex-wrap">${Auth.can('account.manage') && r.cashInHand > 0 ? '<button class="btn btn-primary btn-handover"><i class="bi bi-safe me-1"></i>Receive cash handover</button>' : ''}<a class="btn btn-outline-primary" href="#/accounts/${encodeURIComponent(Dist.salesmanAccountId(id))}"><i class="bi bi-journal-text me-1"></i>Cash ledger</a></div></div></div>
      ${kpiRow([
        { label: 'Net sales', value: money(r.net), icon: 'graph-up-arrow', sub: `${r.invoices} invoices · returns ${fmtNum(r.returns)}` },
        { label: 'Recovery', value: money(r.recovery), icon: 'cash-coin', tone: 'success' },
        { label: 'Cash not handed over', value: money(r.cashInHand), icon: 'safe', tone: r.cashInHand > 0 ? 'danger' : 'success' },
        { label: 'Commission', value: money(r.commission), icon: 'award', tone: 'info', sub: `${s.commissionSales || 0}% sales + ${s.commissionRecovery || 0}% recovery` },
        { label: 'Market outstanding', value: money(r.outstanding), icon: 'wallet2', tone: 'warning', sub: `${money(r.overdue)} overdue` },
        { label: 'Pharmacies billed', value: `${r.buyers.size} / ${r.pharmacies}`, icon: 'hospital', sub: 'billed in period / assigned' },
        { label: 'Orders booked', value: r.orders, icon: 'clipboard-check' },
        { label: 'Strike rate', value: r.strikeRate === null ? '—' : `${Math.round(r.strikeRate)}%`, icon: 'bullseye', tone: 'info', sub: `${r.productive} of ${r.visits} visits productive` },
      ])}
      <div class="row g-3 mb-3"><div class="col-lg-5"><div class="card h-100"><div class="card-body"><h2 class="section-title">Targets for this period</h2><div class="mb-3">${targetLine('Sales', r.net, r.salesTarget, r.salesPct)}</div>${targetLine('Recovery', r.recovery, r.recoveryTarget, r.recoveryPct)}</div></div></div>
        <div class="col-lg-7"><div class="card h-100"><div class="card-body"><h2 class="section-title">Last 14 days</h2>${barChart([...byDay.values()], [{ key: 'sales', label: 'Billed', color: 'var(--chart-1)' }, { key: 'recovery', label: 'Recovered', color: 'var(--chart-2)' }], { height: 170 })}</div></div></div></div>
      <div class="row g-3"><div class="col-lg-6"><h2 class="section-title">Invoices</h2><div class="list-card inv"></div></div><div class="col-lg-6"><h2 class="section-title">Collections</h2><div class="list-card col"></div></div></div>`);
    pager($el.find('.inv'), invoices, (d) => `<a class="list-row" href="#/sales/${encodeURIComponent(d.id)}"><div class="main"><div class="title">${esc(d.customerName)}</div><div class="sub">${esc(d.number)} · ${fmtDate(d.date)}</div></div><div class="end fw-semibold money">${fmtNum(d.total)}</div></a>`, 15, UI.emptyState('No invoices in this period', 'receipt'));
    pager($el.find('.col'), mine, (m) => `<a class="list-row" href="${esc(m.href)}"><div class="main"><div class="title">${esc(m.customerName)}</div><div class="sub">${esc(m.refNo)} · ${fmtDate(m.date)} · ${esc(m.mode)}</div></div><div class="end fw-semibold money">${fmtNum(m.amount)}</div></a>`, 15, UI.emptyState('No collections in this period', 'cash'));
    $el.off('click.ho').on('click.ho', '.btn-handover', async () => {
      const { newVoucher } = await import('./vouchers.js');
      if (await newVoucher({ type: 'transfer', accountId: Dist.salesmanAccountId(id), counterAccountId: 'cash', amount: r.cashInHand })) load();
    });
  };
  await load();
  bindDateFilter($el, (f, t) => { from = f; to = t; load(); });
  $el.on('click', '.btn-edit', async () => { if (await editSalesman(Catalog.salesman(id))) renderDetail(el, id); });
  $el.on('click', '.btn-del', async () => {
    if (!await UI.confirmDialog(`Delete ${s.name}? Salesmen with transactions are deactivated instead.`, { okLabel: 'Delete', okClass: 'btn-danger' })) return;
    try { const res = await Dist.deleteSalesman(id); UI.toast(res === 'deleted' ? 'Salesman deleted' : 'Salesman deactivated'); location.hash = '#/salesmen'; } catch (e) { UI.toastError(e); }
  });
}

// ---------- areas & beat plan ----------
async function editArea(a = null) {
  const v = a || { days: [] };
  return UI.formModal({
    title: a ? 'Edit area' : 'New area',
    body: `<div class="row g-2"><div class="col-8"><label class="form-label">Area / route name *</label><input name="name" class="form-control" value="${esc(v.name)}" placeholder="e.g. Saddar, Model Town"></div>
      <div class="col-4"><label class="form-label">City / town</label><input name="city" class="form-control" value="${esc(v.city)}"></div>
      <div class="col-12"><label class="form-label">Salesman</label><select name="salesmanId" class="form-select"><option value="">—</option>${UI.options(Catalog.allSalesmen({ activeOnly: true }), v.salesmanId)}</select></div>
      <div class="col-12"><label class="form-label d-block">Visit days</label><div class="btn-group flex-wrap">${WEEKDAYS.map((d, i) => `<input type="checkbox" class="btn-check day" id="d${i}" value="${i}" ${v.days?.includes(i) ? 'checked' : ''}><label class="btn btn-outline-primary btn-sm" for="d${i}">${d}</label>`).join('')}</div></div></div>`,
    onSubmit: (f, $m) => Dist.saveArea({ ...f, id: a?.id, days: $m.find('.day:checked').toArray().map((x) => x.value) }),
  });
}

async function renderAreas(el) {
  const $el = $(el).off();
  const draw = () => {
    const areas = Catalog.allAreas();
    const customers = Catalog.allParties('customers').filter((c) => c.active);
    const unassigned = customers.filter((c) => !c.areaId).length;
    $el.html(UI.pageHeader('Areas & routes', `<a class="btn btn-light btn-sm" href="#/salesmen"><i class="bi bi-person-badge"></i><span class="d-none d-sm-inline"> Salesmen</span></a>${manage() ? '<button class="btn btn-primary btn-sm btn-add"><i class="bi bi-plus-lg"></i> Add area</button>' : ''}`) + `
      ${unassigned ? `<div class="alert alert-warning py-2 small">${unassigned} pharmacies have no area, so they are not on any route. <a href="#/customers">Assign them</a>.</div>` : ''}
      <h2 class="section-title">Weekly beat plan</h2>
      <div class="card mb-3"><div class="card-body p-0"><div class="table-responsive"><table class="table table-report mb-0"><thead><tr><th>Salesman</th>${WEEKDAYS.map((d) => `<th>${d}</th>`).join('')}</tr></thead><tbody>
        ${Catalog.allSalesmen({ activeOnly: true }).filter((s) => s.role !== 'delivery').map((s) => `<tr><td class="fw-semibold">${esc(s.name)}</td>${WEEKDAYS.map((_, d) => `<td>${areas.filter((a) => a.salesmanId === s.id && a.days?.includes(d)).map((a) => `<span class="badge tone-primary d-block mb-1 text-start">${esc(a.name)} (${customers.filter((c) => c.areaId === a.id).length})</span>`).join('')}</td>`).join('')}</tr>`).join('') || `<tr><td colspan="8" class="text-center text-body-secondary py-3">Add salesmen to build the beat plan</td></tr>`}</tbody></table></div></div></div>
      <h2 class="section-title">Areas</h2>
      <div class="list-card">${areas.map((a) => `<div class="list-row" data-id="${esc(a.id)}"><div class="thumb"><i class="bi bi-geo-alt"></i></div><div class="main"><div class="title">${esc(a.name)}</div><div class="sub">${esc([a.city, Catalog.salesman(a.salesmanId)?.name || 'No salesman', a.days?.length ? a.days.map((d) => WEEKDAYS[d]).join(', ') : 'No visit days'].filter(Boolean).join(' · '))}</div></div>
        <div class="end small">${customers.filter((c) => c.areaId === a.id).length} pharmacies</div>
        ${manage() ? '<button class="btn btn-sm btn-light btn-assign" title="Assign these pharmacies to the area salesman" aria-label="Assign pharmacies"><i class="bi bi-person-check"></i></button><button class="btn btn-sm btn-light btn-edit" aria-label="Edit"><i class="bi bi-pencil"></i></button><button class="btn btn-sm btn-light btn-del" aria-label="Delete"><i class="bi bi-trash"></i></button>' : ''}</div>`).join('') || UI.emptyState('No areas yet', 'geo-alt')}</div>`);
  };
  draw();
  const areaOf = (n) => Catalog.area($(n).closest('[data-id]').data('id'));
  $el.on('click', '.btn-add', async () => { if (await editArea()) draw(); });
  $el.on('click', '.btn-edit', async function () { if (await editArea(areaOf(this))) draw(); });
  $el.on('click', '.btn-del', async function () { try { await Dist.deleteArea(areaOf(this).id); draw(); } catch (e) { UI.toastError(e); } });
  $el.on('click', '.btn-assign', async function () {
    const a = areaOf(this);
    if (!a.salesmanId) return UI.toast('Choose a salesman for this area first', 'warning');
    const list = Catalog.allParties('customers').filter((c) => c.areaId === a.id && c.salesmanId !== a.salesmanId);
    if (!list.length) return UI.toast('All pharmacies of this area are already assigned', 'info');
    if (!await UI.confirmDialog(`Assign ${list.length} pharmacies of ${a.name} to ${Catalog.salesman(a.salesmanId)?.name}?`)) return;
    const { saveParty } = await import('../services/posting.js');
    try { for (const c of list) await saveParty('customers', { ...c, salesmanId: a.salesmanId, active: !!c.active }); UI.toast('Pharmacies assigned'); draw(); } catch (e) { UI.toastError(e); }
  });
}

export default {
  async render(el, { route, params, setTitle }) {
    if (route === 'areas') return renderAreas(el);
    if (params[0]) { setTitle('Salesman'); return renderDetail(el, params[0]); }
    return renderList(el);
  },
};
