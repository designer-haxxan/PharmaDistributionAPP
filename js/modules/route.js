// Today's route: the pharmacies a salesman has to visit, with money due and one-tap actions.
import * as idb from '../db/idb.js';
import * as UI from '../core/ui.js';
import { esc, fmtNum, fmtDate, today, weekday, WEEKDAYS, monthStart, daysBetween } from '../core/utils.js';
import { money, kpiRow, initials, licenceBadge } from '../core/views.js';
import { pref } from '../core/settings.js';
import * as Auth from '../services/auth.js';
import * as Catalog from '../services/catalog.js';
import * as Posting from '../services/posting.js';
import * as Dist from '../services/distribution.js';
import { salesmanPerformance } from '../services/analytics.js';
import { meter } from '../core/charts.js';

const $ = window.jQuery;

export const salesmanOf = (c) => c.salesmanId || Catalog.area(c.areaId)?.salesmanId || '';
// A pharmacy is on the beat when its area is visited on that weekday.
export const onBeat = (c, day) => !!Catalog.area(c.areaId)?.days?.includes(day);

function position() {
  return new Promise((resolve) => {
    if (!navigator.geolocation) return resolve({});
    navigator.geolocation.getCurrentPosition((p) => resolve({ lat: +p.coords.latitude.toFixed(6), lng: +p.coords.longitude.toFixed(6) }), () => resolve({}), { timeout: 4000, maximumAge: 60000 });
  });
}

export async function noOrderDialog(customer, salesmanId) {
  return UI.formModal({
    title: `Visit without order — ${customer.name}`, submitLabel: 'Save visit',
    body: `<label class="form-label">Why no order?</label><select name="reason" class="form-select mb-2">${Dist.NO_ORDER_REASONS.map((r) => `<option>${r}</option>`).join('')}</select>
      <label class="form-label">Note</label><input name="note" class="form-control mb-2" placeholder="e.g. asked to come on Thursday">
      <div class="form-check form-switch"><input class="form-check-input" type="checkbox" name="gps" id="v-gps" ${pref.get('visitGps', false) ? 'checked' : ''}><label class="form-check-label" for="v-gps">Attach my current location</label></div>`,
    onSubmit: async (v) => {
      pref.set('visitGps', v.gps);
      const pos = v.gps ? await position() : {};
      return Dist.saveVisit({ customerId: customer.id, salesmanId, result: 'no_order', reason: v.reason, note: v.note, ...pos });
    },
  });
}

export default {
  async render(el) {
    Auth.require('order.manage');
    const $el = $(el).off();
    const salesmen = Catalog.allSalesmen({ activeOnly: true });
    let sm = pref.get('routeSalesman', '');
    if (!salesmen.some((s) => s.id === sm)) sm = salesmen[0]?.id || '';
    let day = weekday(); let showAll = false;

    const draw = async () => {
      const t = today();
      const isToday = day === weekday();
      const [aging, visits, orders, sales, perf] = await Promise.all([
        Posting.customerAging(), idb.getAllByIndex('visits', 'date', IDBKeyRange.only(t)), idb.getAllByIndex('orders', 'date', IDBKeyRange.only(t)), idb.getAll('sales'), salesmanPerformance(monthStart(), t),
      ]);
      const lastSale = new Map();
      for (const s of sales) if (s.status !== 'void' && s.customerId && (!lastSale.get(s.customerId) || s.date > lastSale.get(s.customerId).date)) lastSale.set(s.customerId, s);
      const mine = Catalog.allParties('customers').filter((c) => c.active && (!sm || salesmanOf(c) === sm));
      const list = mine.filter((c) => showAll || onBeat(c, day)).sort((a, b) => (Catalog.area(a.areaId)?.name || '~').localeCompare(Catalog.area(b.areaId)?.name || '~') || a.name.localeCompare(b.name));
      const visit = new Map();
      if (isToday) for (const v of visits) { const cur = visit.get(v.customerId); if (!cur || cur.result === 'no_order') visit.set(v.customerId, v); }
      const visited = list.filter((c) => visit.has(c.id)).length;
      const myOrders = orders.filter((o) => (!sm || o.salesmanId === sm) && o.status !== 'cancelled');
      const due = list.reduce((s, c) => s + Math.max(0, aging.get(c.id)?.balance || 0), 0);
      const overdue = list.reduce((s, c) => s + (aging.get(c.id)?.overdue || 0), 0);
      const p = perf.find((r) => r.id === sm);
      $el.html(UI.pageHeader("Today's route", sm ? `<a class="btn btn-light btn-sm" href="#/salesmen/${encodeURIComponent(sm)}"><i class="bi bi-graph-up"></i><span class="d-none d-sm-inline"> Performance</span></a>` : '') + `
        <div class="filters">
          <select class="form-select f-sm" aria-label="Salesman"><option value="">All salesmen</option>${UI.options(salesmen, sm)}</select>
          <select class="form-select f-day" aria-label="Day">${WEEKDAYS.map((d, i) => `<option value="${i}" ${i === day ? 'selected' : ''}>${d}${i === weekday() ? ' (today)' : ''}</option>`).join('')}</select>
          <div class="form-check form-switch align-self-center" style="flex:0 0 auto"><input class="form-check-input f-all" type="checkbox" id="r-all" ${showAll ? 'checked' : ''}><label class="form-check-label small" for="r-all">All my pharmacies</label></div>
        </div>
        <div class="hero mb-3"><div class="row g-3 align-items-center">
          <div class="col-6 col-md-3"><div class="hero-label">Visited</div><div class="hero-value">${visited}<span class="fs-6 opacity-75"> / ${list.length}</span></div><div class="progress mt-2"><div class="progress-bar" style="width:${list.length ? (visited / list.length) * 100 : 0}%"></div></div></div>
          <div class="col-6 col-md-3"><div class="hero-label">Orders today</div><div class="hero-value">${fmtNum(myOrders.reduce((s, o) => s + o.total, 0)).replace(/\.00$/, '')}</div><div class="small opacity-75">${myOrders.length} order(s)</div></div>
          <div class="col-6 col-md-3"><div class="hero-label">To recover on route</div><div class="hero-value">${fmtNum(due).replace(/\.00$/, '')}</div><div class="small opacity-75">${fmtNum(overdue)} overdue</div></div>
          <div class="col-6 col-md-3"><div class="hero-label">Cash with me</div><div class="hero-value">${fmtNum(p?.cashInHand || 0).replace(/\.00$/, '')}</div><div class="small opacity-75">to hand over</div></div>
        </div></div>
        ${p?.salesTarget || p?.recoveryTarget ? `<div class="row g-2 mb-3">
          ${p.salesTarget ? `<div class="col-md-6"><div class="card"><div class="card-body py-2"><div class="d-flex justify-content-between small"><b>Monthly sales target</b><span>${fmtNum(p.net)} / ${fmtNum(p.salesTarget)} (${Math.round(p.salesPct)}%)</span></div>${meter(p.salesPct)}</div></div></div>` : ''}
          ${p.recoveryTarget ? `<div class="col-md-6"><div class="card"><div class="card-body py-2"><div class="d-flex justify-content-between small"><b>Monthly recovery target</b><span>${fmtNum(p.recovery)} / ${fmtNum(p.recoveryTarget)} (${Math.round(p.recoveryPct)}%)</span></div>${meter(p.recoveryPct)}</div></div></div>` : ''}</div>` : ''}
        <div class="list-card">${list.map((c, n) => {
          const a = aging.get(c.id); const v = visit.get(c.id); const last = lastSale.get(c.id);
          const idle = last ? daysBetween(last.date, t) : null;
          const maps = c.location ? `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(c.location)}` : '';
          return `<div class="route-card ${v ? 'done' : ''}" data-id="${esc(c.id)}">
            <div class="d-flex gap-2 align-items-start">
              <div class="thumb">${v ? '<i class="bi bi-check-lg"></i>' : n + 1}</div>
              <div class="flex-grow-1 min-w-0"><a class="fw-bold text-reset text-decoration-none" href="#/customers/${encodeURIComponent(c.id)}">${esc(c.name)}</a> ${licenceBadge(c)} ${c.creditHold ? '<span class="badge text-bg-danger">On hold</span>' : ''}
                <div class="small text-body-secondary">${esc([Catalog.area(c.areaId)?.name, c.ownerName, c.address].filter(Boolean).join(' · ') || 'No address')}</div>
                <div class="small">${last ? `Last order ${idle === 0 ? 'today' : `${idle} day(s) ago`} · ${fmtNum(last.total)}` : '<span class="text-primary">New — no order yet</span>'}${v ? ` · <b class="text-success">${v.result === 'order' ? 'Order booked' : v.result === 'collection' ? 'Payment collected' : 'No order: ' + esc(v.reason)}</b>` : ''}</div></div>
              <div class="text-end"><div class="fw-bold money">${fmtNum(a?.balance || 0)}</div>${a?.overdue > 0.004 ? `<span class="badge text-bg-danger">${fmtNum(a.overdue)} overdue</span>` : '<div class="small text-body-secondary">due</div>'}</div>
            </div>
            <div class="route-actions">
              <a class="btn btn-primary btn-sm" href="#/order/for/${encodeURIComponent(c.id)}"><i class="bi bi-clipboard-plus"></i> Order</a>
              <button class="btn btn-outline-primary btn-sm btn-collect"><i class="bi bi-cash-coin"></i> Collect</button>
              <button class="btn btn-light btn-sm btn-noorder"><i class="bi bi-slash-circle"></i> No order</button>
              ${c.phone ? `<a class="btn btn-light btn-sm" href="tel:${esc(c.phone.replace(/[^\d+]/g, ''))}" aria-label="Call"><i class="bi bi-telephone"></i></a>` : ''}
              <button class="btn btn-light btn-sm btn-remind" aria-label="WhatsApp reminder"><i class="bi bi-whatsapp text-success"></i></button>
              ${maps ? `<a class="btn btn-light btn-sm" href="${esc(maps)}" target="_blank" rel="noopener" aria-label="Open map"><i class="bi bi-geo-alt"></i></a>` : ''}
            </div></div>`;
        }).join('') || UI.emptyState(salesmen.length ? `No pharmacies on the ${WEEKDAYS[day]} route. Set visit days on areas, or show all pharmacies.` : 'Add salesmen and areas to plan routes.', 'signpost-split', salesmen.length ? '<a class="btn btn-primary btn-sm mt-3" href="#/areas">Areas &amp; routes</a>' : '<a class="btn btn-primary btn-sm mt-3" href="#/salesmen">Add salesman</a>')}</div>`);
    };

    await draw();
    $el.on('change', '.f-sm', function () { sm = this.value; pref.set('routeSalesman', sm); draw(); });
    $el.on('change', '.f-day', function () { day = Number(this.value); draw(); });
    $el.on('change', '.f-all', function () { showAll = this.checked; draw(); });
    const customerOf = (node) => Catalog.party('customers', $(node).closest('[data-id]').data('id'));
    $el.on('click', '.btn-noorder', async function () { const c = customerOf(this); if (await noOrderDialog(c, sm || salesmanOf(c))) { UI.toast('Visit saved'); draw(); } });
    $el.on('click', '.btn-collect', async function () {
      const c = customerOf(this); const who = sm || salesmanOf(c);
      const { collectDialog } = await import('./recovery.js');
      if (await collectDialog(c.id, { salesmanId: who })) { if (who) await Dist.saveVisit({ customerId: c.id, salesmanId: who, result: 'collection' }); draw(); }
    });
    $el.on('click', '.btn-remind', async function () { (await import('../services/whatsapp.js')).sendReminder(customerOf(this).id); });
  },
};
