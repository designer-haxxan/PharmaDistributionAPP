// Stock & sales statement between two dates, company-wise — what principals ask their distributor for.
import * as UI from '../core/ui.js';
import { esc, fmtNum, fmtQty, fmtDate, today, monthStart, addDays, toCSV, downloadFile, round2, round3, debounce } from '../core/utils.js';
import { money, kpiRow } from '../core/views.js';
import { getSettings } from '../core/settings.js';
import * as Catalog from '../services/catalog.js';
import { stockStatement } from '../services/analytics.js';
import { packOf } from '../services/pricing.js';
import { printHTML } from '../printer/printer.js';

const $ = window.jQuery;
const COLS = [['opening', 'Opening'], ['purchased', 'Purchased'], ['bonusIn', 'Bonus in'], ['saleReturn', 'Sale return'], ['sold', 'Sold'], ['bonusOut', 'Bonus out'], ['purReturn', 'Pur. return'], ['claims', 'Claims'], ['adjust', 'Adjust ±'], ['closing', 'Closing']];

function previousMonth() {
  const end = addDays(monthStart(), -1);
  return [monthStart(end), end];
}

export default {
  async render(el) {
    const $el = $(el);
    let [from, to] = [monthStart(), today()]; let rows = [];
    const f = { company: '', category: '', q: '', packs: true, moved: true };
    $el.html(UI.pageHeader('Stock statement', '<button class="btn btn-light btn-sm btn-print"><i class="bi bi-printer"></i><span class="d-none d-sm-inline"> Print</span></button><button class="btn btn-light btn-sm btn-csv"><i class="bi bi-filetype-csv"></i><span class="d-none d-sm-inline"> Excel / CSV</span></button>') + `
      <div class="card mb-3"><div class="card-body py-2"><div class="filters mb-2">
        <div><label class="form-label">From</label><input type="date" class="form-control form-control-sm f-from" value="${from}"></div>
        <div><label class="form-label">To</label><input type="date" class="form-control form-control-sm f-to" value="${to}"></div>
        <div><label class="form-label">Company</label><select class="form-select form-select-sm f-co"><option value="">All companies</option>${Catalog.companies().map((c) => `<option>${esc(c)}</option>`).join('')}</select></div>
        <div><label class="form-label">Category</label><select class="form-select form-select-sm f-cat"><option value="">All</option>${UI.options(Catalog.allCategories(), '')}</select></div>
        <div class="flex-grow-2"><label class="form-label">Product</label><input type="search" class="form-control form-control-sm f-q" placeholder="Search…"></div></div>
        <div class="d-flex flex-wrap gap-3 align-items-center">
          <div class="btn-group btn-group-sm"><button class="btn btn-outline-secondary" data-range="today">Today</button><button class="btn btn-outline-secondary" data-range="week">7 days</button><button class="btn btn-outline-secondary" data-range="month">This month</button><button class="btn btn-outline-secondary" data-range="last">Last month</button></div>
          <div class="form-check form-switch mb-0"><input class="form-check-input f-packs" type="checkbox" id="st-packs" checked><label class="form-check-label small" for="st-packs">Show in packs</label></div>
          <div class="form-check form-switch mb-0"><input class="form-check-input f-moved" type="checkbox" id="st-moved" checked><label class="form-check-label small" for="st-moved">Only products with stock or movement</label></div></div></div></div>
      <div class="kpis"></div><div class="card"><div class="card-body p-0 out"></div></div>
      <div class="form-text">Opening + Purchased + Bonus in + Sale return − Sold − Bonus out − Purchase return − Claims ± Adjustments = Closing. Values use current cost and trade prices.</div>`);

    const shown = () => rows.filter((r) => (!f.company || r.p.company === f.company) && (!f.category || r.p.categoryId === f.category) && (!f.q || `${r.p.name} ${r.p.activeIngredient || ''}`.toLowerCase().includes(f.q))
      && (!f.moved || COLS.some(([k]) => r[k] !== 0)));
    // Packs are shown as decimals-free "packs+loose" so figures can be checked against the shelf.
    const qty = (p, v) => {
      const n = packOf(p);
      if (!f.packs || n <= 1) return v ? fmtQty(v) : '';
      if (!v) return '';
      const a = Math.abs(v); const packs = Math.floor(a / n + 1e-9); const loose = round3(a - packs * n);
      return `${v < 0 ? '-' : ''}${fmtQty(packs)}${loose ? '+' + fmtQty(loose) : ''}`;
    };
    const table = (list) => {
      const groups = new Map();
      for (const r of list) { const k = r.p.company || 'Other'; if (!groups.has(k)) groups.set(k, []); groups.get(k).push(r); }
      const sum = (l, k) => round2(l.reduce((s, r) => s + r[k], 0));
      return `<div class="table-responsive table-scroll"><table class="table table-sm table-hover table-report mb-0"><thead><tr><th>Product</th>${COLS.map(([, l]) => `<th class="num">${l}</th>`).join('')}<th class="num">Value (cost)</th><th class="num">Value (TP)</th></tr></thead><tbody>
        ${[...groups.entries()].map(([co, l]) => `<tr class="group-row"><td colspan="${COLS.length + 3}">${esc(co)}</td></tr>
          ${l.map((r) => `<tr><td><a href="#/stock/${encodeURIComponent(r.p.id)}">${esc(r.p.name)}</a>${packOf(r.p) > 1 ? ` <span class="small text-body-secondary">${fmtQty(packOf(r.p))}'s</span>` : ''}</td>${COLS.map(([k]) => `<td class="num ${k === 'closing' ? 'fw-bold' : ''} ${r[k] < 0 && k === 'closing' ? 'text-danger' : ''}">${k === 'closing' && !r[k] ? '0' : qty(r.p, r[k])}</td>`).join('')}<td class="num">${fmtNum(r.costValue)}</td><td class="num">${fmtNum(r.tpValue)}</td></tr>`).join('')}
          <tr class="fw-semibold"><td colspan="${COLS.length + 1}" class="num">${esc(co)} closing value</td><td class="num">${fmtNum(sum(l, 'costValue'))}</td><td class="num">${fmtNum(sum(l, 'tpValue'))}</td></tr>`).join('')
        || `<tr><td colspan="${COLS.length + 3}" class="text-center text-body-secondary py-4">No stock or movement for this selection</td></tr>`}
        ${list.length ? `<tr class="fw-bold table-light"><td colspan="${COLS.length + 1}" class="num">Grand total</td><td class="num">${fmtNum(sum(list, 'costValue'))}</td><td class="num">${fmtNum(sum(list, 'tpValue'))}</td></tr>` : ''}
        </tbody></table></div>`;
    };
    const draw = () => {
      const list = shown();
      const value = (fn) => round2(list.reduce((s, r) => s + fn(r), 0));
      $el.find('.kpis').html(kpiRow([
        { label: 'Opening value', value: money(value((r) => r.openingValue)), icon: 'box', tone: 'secondary', sub: fmtDate(from) },
        { label: 'Received', value: money(value((r) => (r.purchased + r.bonusIn) * (r.p.purchasePrice || 0))), icon: 'box-arrow-in-down', tone: 'info', sub: 'at cost' },
        { label: 'Issued', value: money(value((r) => (r.sold + r.bonusOut - r.saleReturn) * (r.p.purchasePrice || 0))), icon: 'box-arrow-up', tone: 'warning', sub: 'at cost, net of returns' },
        { label: 'Closing value', value: money(value((r) => r.costValue)), icon: 'boxes', sub: `${money(value((r) => r.tpValue))} at TP` },
      ]));
      $el.find('.out').html(table(list));
    };
    const load = async () => {
      if (from > to) return UI.toast('The start date is after the end date', 'warning');
      $el.find('.out').html(UI.spinner('Calculating…'));
      rows = await stockStatement(from, to); draw();
    };
    await load();
    $el.on('change', '.f-from, .f-to', () => { from = $el.find('.f-from').val() || from; to = $el.find('.f-to').val() || to; load(); });
    $el.on('click', '[data-range]', function () {
      const r = this.dataset.range;
      [from, to] = r === 'today' ? [today(), today()] : r === 'week' ? [addDays(today(), -6), today()] : r === 'last' ? previousMonth() : [monthStart(), today()];
      $el.find('.f-from').val(from); $el.find('.f-to').val(to); load();
    });
    $el.on('change', '.f-co, .f-cat, .f-packs, .f-moved', () => { Object.assign(f, { company: $el.find('.f-co').val(), category: $el.find('.f-cat').val(), packs: $el.find('.f-packs').prop('checked'), moved: $el.find('.f-moved').prop('checked') }); draw(); });
    $el.on('input', '.f-q', debounce(() => { f.q = $el.find('.f-q').val().toLowerCase(); draw(); }, 150));
    $el.on('click', '.btn-print', () => printHTML(`<div class="print-report" style="font-size:9px"><h2>${esc(getSettings().business.name)} — Stock &amp; sales statement</h2><div>${fmtDate(from)} to ${fmtDate(to)}${f.company ? ' · ' + esc(f.company) : ''} · ${f.packs ? 'packs + loose units' : 'single units'}</div><br>${table(shown())}</div>`, { page: 'A4 landscape' }));
    $el.on('click', '.btn-csv', () => {
      const data = [['Company', 'Product', 'Units per pack', ...COLS.map(([, l]) => l + ' (units)'), 'Value at cost', 'Value at TP'],
        ...shown().map((r) => [r.p.company || '', r.p.name, packOf(r.p), ...COLS.map(([k]) => r[k]), r.costValue, r.tpValue])];
      downloadFile(`stock-statement-${from}_${to}.csv`, '﻿' + toCSV(data), 'text/csv;charset=utf-8');
    });
  },
};
