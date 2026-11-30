// Pharmacies (#/customers) and companies / suppliers (#/suppliers): profile, credit terms, ledger and payments.
import * as UI from '../core/ui.js';
import * as idb from '../db/idb.js';
import { esc, today, monthStart, debounce, fmtDate, fmtNum, num, addDays, daysBetween } from '../core/utils.js';
import { balText, dateFilter, bindDateFilter, ledgerTable, pager, money, kpiRow, licenceBadge, initials, statusBadge } from '../core/views.js';
import * as Auth from '../services/auth.js';
import * as Catalog from '../services/catalog.js';
import * as Posting from '../services/posting.js';
import { printHTML } from '../printer/printer.js';
import { getSettings } from '../core/settings.js';
import { PHARMACY_CLASSES } from '../services/pricing.js';
import { PENDING_CHEQUE, creditDaysFor } from '../services/credit.js';

const $ = window.jQuery;
const LABEL = { customers: ['Pharmacy', 'Pharmacies', 'Receivable'], suppliers: ['Company', 'Companies', 'Payable'] };
const canEdit = (kind) => Auth.can(kind === 'customers' ? 'party.edit' : 'purchase.manage');

// Extra fields that make a customer a pharmacy account.
function pharmacyFields(p) {
  const heads = Catalog.allParties('customers').filter((c) => c.active && !c.parentId && c.id !== p.id).sort((a, b) => a.name.localeCompare(b.name));
  const input = (name, label, cls, attrs = '') => `<div class="${cls}"><label class="form-label">${label}</label><input name="${name}" class="form-control" value="${esc(p[name] || '')}" ${attrs}></div>`;
  const select = (name, label, cls, options, blank = '—') => `<div class="${cls}"><label class="form-label">${label}</label><select name="${name}" class="form-select">${blank !== null ? `<option value="">${blank}</option>` : ''}${options.map(([v, l]) => `<option value="${esc(v)}" ${String(p[name] || '') === String(v) ? 'selected' : ''}>${esc(l)}</option>`).join('')}</select></div>`;
  return `<div class="col-12 form-section">Route</div>
    ${select('areaId', 'Area / route', 'col-6 col-md-4', Catalog.allAreas().map((a) => [a.id, a.name]))}
    ${select('salesmanId', 'Salesman', 'col-6 col-md-4', Catalog.allSalesmen({ activeOnly: true }).map((s) => [s.id, s.name]), 'Area salesman')}
    ${select('pharmacyClass', 'Class', 'col-6 col-md-2', PHARMACY_CLASSES.map((c) => [c, c]))}
    ${select('pharmacyType', 'Type', 'col-6 col-md-2', Posting.PHARMACY_TYPES.map((c) => [c, c]))}
    ${input('location', 'Map location (latitude,longitude or place name)', 'col-12', 'placeholder="31.5204,74.3587"')}
    <div class="col-12 form-section">Licence &amp; tax</div>
    ${input('licenseNo', 'Drug sale licence no.', 'col-6 col-md-4')}${input('licenseExpiry', 'Licence valid to', 'col-6 col-md-4', 'type="date"')}${input('ownerName', 'Owner / pharmacist', 'col-md-4')}
    ${input('cnic', 'CNIC', 'col-6 col-md-4')}${input('ntn', 'NTN', 'col-6 col-md-4')}
    ${select('taxStatus', 'Income tax status', 'col-md-4', [['nonfiler', 'Non-filer'], ['filer', 'Active filer']], null)}
    <div class="col-12 form-section">Credit terms</div>
    ${input('creditLimit', 'Credit limit', 'col-6 col-md-3', 'inputmode="decimal" placeholder="no limit"')}${input('creditDays', 'Credit days', 'col-6 col-md-3', `inputmode="numeric" placeholder="${getSettings().creditDays}"`)}
    ${input('discountPct', 'Standard discount %', 'col-6 col-md-3', 'inputmode="decimal"')}
    ${input('groupLimit', 'Group limit (head account)', 'col-6 col-md-3', 'inputmode="decimal" placeholder="for branches"')}
    ${select('parentId', 'Branch of (head account)', 'col-md-6', heads.map((c) => [c.id, c.name]), 'Not a branch')}
    <div class="col-md-6"><label class="form-label">Credit hold</label><div class="form-check form-switch mt-1"><input class="form-check-input" type="checkbox" name="creditHold" id="pa-hold" ${p.creditHold ? 'checked' : ''}><label class="form-check-label" for="pa-hold">Stop credit supply</label></div></div>
    ${input('holdReason', 'Hold reason', 'col-12')}`;
}

export async function editParty(kind, party = null, preset = {}) {
  const [one] = LABEL[kind];
  const p = party || preset;
  const isPharmacy = kind === 'customers';
  return UI.formModal({
    title: party ? `Edit ${one.toLowerCase()}` : `New ${one.toLowerCase()}`, size: isPharmacy ? 'lg' : '',
    body: `<div class="row g-2">
      <div class="col-12"><label class="form-label">${isPharmacy ? 'Shop name' : 'Name'} *</label><input name="name" class="form-control" required maxlength="120" value="${esc(p.name)}"></div>
      <div class="col-6"><label class="form-label">Phone</label><input name="phone" type="tel" class="form-control" value="${esc(p.phone)}" placeholder="03xx xxxxxxx"></div>
      <div class="col-6"><label class="form-label">WhatsApp <span class="small text-body-secondary">(if different)</span></label><input name="whatsapp" type="tel" class="form-control" value="${esc(p.whatsapp)}"></div>
      <div class="col-12"><label class="form-label">Address</label><input name="address" class="form-control" value="${esc(p.address)}"></div>
      <div class="col-12"><label class="form-label">Email</label><input name="email" type="email" class="form-control" value="${esc(p.email)}"></div>
      ${isPharmacy ? pharmacyFields(p) : `<div class="col-12"><label class="form-label">Brands / manufacturers supplied <span class="fw-normal">(comma separated, as written on products)</span></label><input name="companies" class="form-control" value="${esc(p.companies || '')}"></div>
      <div class="col-6"><label class="form-label">Licence no.</label><input name="licenseNo" class="form-control" value="${esc(p.licenseNo || '')}"></div><div class="col-6"><label class="form-label">NTN</label><input name="ntn" class="form-control" value="${esc(p.ntn || '')}"></div>`}
      <div class="col-12 form-section">Opening balance</div>
      <div class="col-6"><label class="form-label">Opening ${LABEL[kind][2].toLowerCase()}</label><input name="openingBalance" class="form-control" inputmode="decimal" value="${p.openingBalance || ''}" placeholder="0"><div class="form-text">Use a negative amount for an advance.</div></div>
      <div class="col-6"><label class="form-label">As of date</label><input name="openingDate" type="date" class="form-control" value="${esc(p.openingDate || today())}"></div>
      <div class="col-12"><label class="form-label">Note</label><textarea name="note" class="form-control" rows="2">${esc(p.note)}</textarea></div>
      ${party ? `<div class="col-12"><div class="form-check form-switch"><input class="form-check-input" type="checkbox" name="active" id="pa-active" ${p.active ? 'checked' : ''}><label class="form-check-label" for="pa-active">Active</label></div></div>` : ''}
    </div>`,
    onSubmit: (v) => {
      // A new pharmacy without its own salesman follows the area's salesman.
      if (isPharmacy && !v.salesmanId && v.areaId) v.salesmanId = Catalog.area(v.areaId)?.salesmanId || '';
      return Posting.saveParty(kind, { ...v, id: party?.id, active: party ? v.active : true });
    },
  });
}

// Picker returning a party, null (none) or undefined (cancelled).
export async function partyPicker(kind, { noneLabel = null } = {}) {
  const bal = await Posting.allBalances();
  const r = await UI.pick({
    title: `Select ${LABEL[kind][0].toLowerCase()}`, noneLabel,
    placeholder: 'Search name or phone…',
    addNew: canEdit(kind) ? { label: `New ${LABEL[kind][0].toLowerCase()}`, create: () => editParty(kind) } : null,
    search: async (q) => Catalog.searchParties(kind, q).map((p) => {
      const b = bal.get(Posting.partyAccount(kind, p.id))?.balance || 0;
      return { id: p.id, title: p.name, subtitle: [Catalog.area(p.areaId)?.name, p.phone || p.email, p.creditHold ? 'ON HOLD' : ''].filter(Boolean).join(' · '), right: b ? balText(b, kind === 'customers').replace(/&amp;/g, '&') : '', value: p };
    }),
  });
  if (r === undefined || r === null) return r;
  return r.value || r; // created parties are returned directly
}

async function renderList(el, kind) {
  const [one, many, balLabel] = LABEL[kind];
  const $el = $(el);
  const isPharmacy = kind === 'customers';
  $el.html(UI.pageHeader(many, canEdit(kind) ? `<button class="btn btn-primary btn-sm btn-add"><i class="bi bi-plus-lg"></i> Add</button>` : '') + `
    <div class="filters"><input type="search" class="form-control flex-grow-2 q" placeholder="Search ${many.toLowerCase()}…">
      ${isPharmacy ? `<select class="form-select f-area" aria-label="Area"><option value="">All areas</option>${UI.options(Catalog.allAreas(), '')}</select><select class="form-select f-sm" aria-label="Salesman"><option value="">All salesmen</option>${UI.options(Catalog.allSalesmen(), '')}</select>` : ''}
      <select class="form-select f-status"><option value="active">Active</option><option value="balance">With balance</option><option value="inactive">Inactive</option><option value="all">All</option></select></div>
    <div class="small text-body-secondary mb-2 summary"></div>
    <div class="list-card list"></div>`);
  const bal = await Posting.allBalances();
  const debitNormal = kind === 'customers';
  const draw = () => {
    const q = $el.find('.q').val().toLowerCase();
    const f = $el.find('.f-status').val();
    const list = Catalog.allParties(kind).filter((p) => {
      const b = bal.get(Posting.partyAccount(kind, p.id))?.balance || 0;
      if (f === 'active' && !p.active) return false;
      if (f === 'inactive' && p.active) return false;
      if (f === 'balance' && Math.abs(b) < 0.005) return false;
      if (isPharmacy && $el.find('.f-area').val() && p.areaId !== $el.find('.f-area').val()) return false;
      if (isPharmacy && $el.find('.f-sm').val() && p.salesmanId !== $el.find('.f-sm').val()) return false;
      return !q || `${p.name} ${p.phone} ${p.email} ${p.ownerName || ''} ${p.licenseNo || ''}`.toLowerCase().includes(q);
    }).sort((a, b) => a.name.localeCompare(b.name));
    const total = list.reduce((s, p) => s + (bal.get(Posting.partyAccount(kind, p.id))?.balance || 0), 0);
    $el.find('.summary').html(`${list.length} ${many.toLowerCase()} · Total ${balLabel.toLowerCase()}: <b>${balText(total, debitNormal)}</b>`);
    pager($el.find('.list'), list, (p) => {
      const b = bal.get(Posting.partyAccount(kind, p.id))?.balance || 0;
      return `<a class="list-row" href="#/${kind}/${encodeURIComponent(p.id)}">
        <div class="thumb">${esc(initials(p.name))}</div>
        <div class="main"><div class="title">${esc(p.name)} ${p.active ? '' : '<span class="badge text-bg-secondary">Inactive</span>'} ${p.creditHold ? '<span class="badge text-bg-danger">On hold</span>' : ''} ${isPharmacy ? licenceBadge(p) : ''}</div><div class="sub">${esc([Catalog.area(p.areaId)?.name, Catalog.salesman(p.salesmanId)?.name, p.phone || p.email].filter(Boolean).join(' · ') || '—')}</div></div>
        <div class="end"><div class="fw-semibold money ${Math.abs(b) > 0.005 ? '' : 'text-body-secondary'}">${balText(b, debitNormal)}</div></div></a>`;
    }, 50, UI.emptyState(`No ${many.toLowerCase()} found`, 'people', canEdit(kind) ? `<button class="btn btn-primary btn-sm mt-3 btn-add">Add ${one.toLowerCase()}</button>` : ''));
  };
  draw();
  $el.on('input', '.q', debounce(draw, 150));
  $el.on('change', '.f-status, .f-area, .f-sm', draw);
  $el.on('click', '.btn-add', async () => { const p = await editParty(kind); if (p) location.hash = `#/${kind}/${p.id}`; });
}

async function renderDetail(el, kind, id) {
  const [one, many, balLabel] = LABEL[kind];
  const $el = $(el).off();
  const p = Catalog.party(kind, id);
  if (!p) { $el.html(UI.pageHeader(one, '', `#/${kind}`) + UI.emptyState(`${one} not found`, 'person-x')); return; }
  const acc = Posting.partyAccount(kind, id);
  const debitNormal = kind === 'customers';
  let from = monthStart(); let to = today();
  const payType = kind === 'customers' ? 'receipt' : 'payment';
  const canPay = Auth.can(payType === 'receipt' ? 'voucher.create' : 'account.manage');
  $el.html(UI.pageHeader(p.name, `
      ${canEdit(kind) ? `<button class="btn btn-light btn-sm btn-edit" title="Edit"><i class="bi bi-pencil"></i></button>` : ''}
      ${Auth.can('party.delete') ? `<button class="btn btn-light btn-sm btn-del" title="Delete"><i class="bi bi-trash"></i></button>` : ''}`, `#/${kind}`) + `
    <div class="card stat-card mb-3"><div class="card-body d-flex flex-wrap align-items-center gap-3">
      <div class="flex-grow-1"><div class="stat-label">${balLabel} balance</div><div class="stat-value money bal"></div>
        <div class="small text-body-secondary">${esc([p.ownerName, p.phone, p.email, p.address].filter(Boolean).join(' · ') || 'No contact details')}</div></div>
      <div class="d-flex gap-2 flex-wrap">
        ${canPay ? `<button class="btn btn-success btn-pay"><i class="bi bi-cash-coin me-1"></i>${kind === 'customers' ? 'Receive payment' : 'Make payment'}</button>` : ''}
        ${kind === 'customers' && Auth.can('order.manage') ? `<a class="btn btn-outline-primary" href="#/order/for/${encodeURIComponent(id)}"><i class="bi bi-clipboard-plus me-1"></i>Order</a>` : ''}
        ${kind === 'customers' && Auth.can('sale.create') ? `<a class="btn btn-outline-primary" href="#/pos/for/${encodeURIComponent(id)}"><i class="bi bi-file-earmark-plus me-1"></i>Invoice</a>` : ''}
        <button class="btn btn-outline-secondary btn-print"><i class="bi bi-printer me-1"></i>Statement</button>
        <div class="dropdown"><button class="btn btn-success dropdown-toggle" data-bs-toggle="dropdown"><i class="bi bi-whatsapp me-1"></i>WhatsApp</button>
          <ul class="dropdown-menu dropdown-menu-end">
            ${kind === 'customers' ? '<li><button class="dropdown-item btn-wa-remind"><i class="bi bi-bell me-2"></i>Balance / credit reminder</button></li>' : ''}
            <li><button class="dropdown-item btn-wa-stmt"><i class="bi bi-journal-text me-2"></i>Ledger statement (selected period)</button></li>
            <li><button class="dropdown-item btn-wa-chat"><i class="bi bi-chat-dots me-2"></i>Blank message</button></li>
          </ul></div>
      </div></div></div>
    ${p.active ? '' : '<div class="alert alert-secondary py-2">This account is inactive.</div>'}
    <div class="profile"></div>
    <div class="aging mb-3"></div>
    <h2 class="h6">Ledger</h2>
    ${dateFilter(from, to)}
    <div class="card"><div class="card-body p-0 ledger"></div></div>`);
  let led;
  const load = async () => {
    const total = await Posting.accountBalance(acc);
    $el.find('.bal').html(balText(total, debitNormal));
    led = await Posting.ledger(acc, from, to);
    $el.find('.ledger').html(ledgerTable(led, { debitNormal }));
    if (kind === 'customers') {
      const a = (await Posting.customerAging()).get(id);
      await drawProfile($el.find('.profile'), Catalog.party(kind, id), total, a);
      $el.find('.aging').html(a && a.open.length ? `<h2 class="section-title">Unpaid bills ${a.overdue > 0.004 ? `<span class="badge text-bg-danger">Overdue ${fmtNum(a.overdue)}</span>` : ''}</h2>
        <div class="list-card">${a.open.map((o) => `<div class="list-row"><div class="main"><div class="title">${o.refType === 'sale' ? `<a href="#/sales/${encodeURIComponent(o.txnId)}">${esc(o.refNo)}</a>` : esc(o.refNo || 'Opening balance')}</div><div class="sub">${fmtDate(o.date)} · ${o.days} day(s) old${o.dueDate ? ` · due <span class="${o.dueDate < today() ? 'text-danger fw-semibold' : ''}">${fmtDate(o.dueDate)}</span>` : ''}</div></div><div class="end fw-semibold money">${fmtNum(o.amount)}</div>
          ${canPay && o.refType === 'sale' ? `<button class="btn btn-sm btn-outline-primary btn-pay" data-sale="${esc(o.txnId)}">Collect</button>` : ''}</div>`).join('')}</div>` : '');
    }
  };
  await load();
  bindDateFilter($el, (f, t) => { from = f; to = t; load(); });
  $el.on('click', '.btn-edit', async () => { if (await editParty(kind, Catalog.party(kind, id))) renderDetail(el, kind, id); });
  $el.on('click', '.btn-del', async () => {
    if (!await UI.confirmDialog(`Delete ${p.name}? If there are transactions, the ${one.toLowerCase()} will be deactivated instead.`, { okLabel: 'Delete', okClass: 'btn-danger' })) return;
    try { const r = await Posting.deleteParty(kind, id); UI.toast(r === 'deleted' ? `${one} deleted` : `${one} deactivated (has transactions)`); location.hash = `#/${kind}`; } catch (e) { UI.toastError(e); }
  });
  $el.on('click', '.btn-pay', async function () {
    if (kind === 'customers') {
      const { collectDialog } = await import('./recovery.js');
      if (await collectDialog(id, { saleId: this.dataset.sale || '' })) load();
      return;
    }
    const { newVoucher } = await import('./vouchers.js');
    if (await newVoucher({ type: payType, counterAccountId: acc })) load();
  });
  const WA = () => import('../services/whatsapp.js');
  $el.on('click', '.btn-wa-remind', async () => (await WA()).sendReminder(id));
  $el.on('click', '.btn-wa-stmt', async () => (await WA()).sendStatement(kind, id, from, to));
  $el.on('click', '.btn-wa-chat', async () => { const w = await WA(); w.compose({ name: p.name, phone: w.partyPhone(Catalog.party(kind, id)), text: `Dear ${p.name},\n\n— ${getSettings().business.name}`, partyKind: kind, partyId: id }); });
  $el.on('click', '.btn-print', () => {
    const b = getSettings().business;
    printHTML(`<div class="print-report"><h2>${esc(b.name)}</h2><div>${esc(one)} statement: <b>${esc(p.name)}</b> ${esc(p.phone || '')}</div>
      <div>Period: ${esc(from)} to ${esc(to)}</div><br>${ledgerTable(led, { debitNormal })}</div>`, { page: 'A4' });
  });
}

// Pharmacy at a glance: credit position, business done, licence and linked branches.
async function drawProfile($box, c, balance, aging) {
  const [sales, cheques, balances] = await Promise.all([idb.getAllByIndex('sales', 'customerId', c.id), idb.getAll('cheques'), Posting.allBalances()]);
  const live = sales.filter((s) => s.status !== 'void').sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  const since = addDays(today(), -89);
  const recent = live.filter((s) => s.date >= since);
  const pdc = cheques.filter((x) => x.customerId === c.id && PENDING_CHEQUE.has(x.status)).reduce((s, x) => s + x.amount, 0);
  const limit = num(c.creditLimit);
  const exposure = balance + (getSettings().credit.includeCheques ? pdc : 0);
  const head = c.parentId ? Catalog.party('customers', c.parentId) : null;
  const branches = Catalog.allParties('customers').filter((x) => x.parentId === (head?.id || c.id));
  const group = branches.length ? [head || c, ...branches] : [];
  const groupBalance = group.reduce((s, x) => s + (balances.get('C:' + x.id)?.balance || 0), 0);
  const groupLimit = num((head || c).groupLimit);
  const facts = [['Area', Catalog.area(c.areaId)?.name], ['Salesman', Catalog.salesman(c.salesmanId)?.name], ['Type', [c.pharmacyType, c.pharmacyClass && 'class ' + c.pharmacyClass].filter(Boolean).join(', ')], ['Drug licence', c.licenseNo && `${c.licenseNo}${c.licenseExpiry ? ' · valid to ' + fmtDate(c.licenseExpiry) : ''}`], ['NTN / CNIC', [c.ntn, c.cnic].filter(Boolean).join(' / ')], ['Tax status', c.taxStatus === 'filer' ? 'Active filer' : 'Non-filer'], ['Discount', c.discountPct ? c.discountPct + '%' : ''], ['Note', c.note]].filter(([, v]) => v);
  $box.html(`${c.creditHold ? `<div class="alert alert-danger py-2"><i class="bi bi-pause-circle me-1"></i>Credit is on hold${c.holdReason ? ': ' + esc(c.holdReason) : ''}</div>` : ''}
    ${kpiRow([
      { label: 'Credit limit', value: limit ? money(limit) : 'Not set', icon: 'shield-check', tone: limit && exposure > limit ? 'danger' : 'primary', sub: limit ? `${money(Math.max(0, limit - exposure))} available` : `${creditDaysFor(c)} credit days` },
      { label: 'Overdue', value: money(aging?.overdue || 0), icon: 'alarm', tone: aging?.overdue > 0.004 ? 'danger' : 'success', sub: aging?.maxOverdueDays ? `oldest ${aging.maxOverdueDays} days late` : 'nothing late' },
      { label: 'Sales, last 90 days', value: money(recent.reduce((s, x) => s + x.total, 0)), icon: 'graph-up', tone: 'info', sub: live[0] ? `${recent.length} invoices · last ${daysBetween(live[0].date, today())}d ago` : 'no invoices yet' },
      { label: 'Cheques not cleared', value: money(pdc), icon: 'bank', tone: pdc ? 'warning' : 'secondary' },
    ])}
    <div class="row g-3 mb-3"><div class="col-lg-${group.length ? 7 : 12}"><div class="card h-100"><div class="card-body"><h2 class="section-title">Profile ${licenceBadge(c)}</h2><div class="row small g-2">${facts.map(([k, v]) => `<div class="col-6 col-md-4"><div class="text-body-secondary">${k}</div><div class="fw-semibold">${esc(v)}</div></div>`).join('') || '<div class="col-12 text-body-secondary">Add the licence, area and credit terms by editing this pharmacy.</div>'}</div></div></div></div>
      ${group.length ? `<div class="col-lg-5"><div class="card h-100"><div class="card-body"><h2 class="section-title">Linked branches</h2><div class="small mb-2">Group outstanding <b>${money(groupBalance)}</b>${groupLimit ? ` of ${money(groupLimit)} limit` : ''}</div>${group.map((x) => `<a class="d-flex justify-content-between text-decoration-none py-1 ${x.id === c.id ? 'fw-bold text-reset' : ''}" href="#/customers/${encodeURIComponent(x.id)}"><span class="text-truncate">${x.id === (head || c).id ? '<i class="bi bi-diagram-3 me-1"></i>' : '<i class="bi bi-arrow-return-right me-1"></i>'}${esc(x.name)}</span><span class="money">${fmtNum(balances.get('C:' + x.id)?.balance || 0)}</span></a>`).join('')}</div></div></div>` : ''}</div>
    ${live.length ? `<h2 class="section-title">Recent invoices</h2><div class="list-card mb-3">${live.slice(0, 5).map((s) => `<a class="list-row" href="#/sales/${encodeURIComponent(s.id)}"><div class="main"><div class="title">${esc(s.number)}</div><div class="sub">${fmtDate(s.date)} · ${s.itemCount} item(s)${s.salesmanName ? ' · ' + esc(s.salesmanName) : ''}</div></div><div class="end fw-semibold money">${fmtNum(s.total)}</div></a>`).join('')}</div>` : ''}`);
}

export default {
  async render(el, { route, params, setTitle }) {
    const kind = route;
    if (params[0]) {
      await renderDetail(el, kind, params[0]);
      setTitle(LABEL[kind][0]);
    } else await renderList(el, kind);
  },
};

