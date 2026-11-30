// Trade schemes: bonus quantity (10+1) and quantity discounts, per product or per company.
import * as UI from '../core/ui.js';
import { esc, fmtNum, fmtQty, fmtDate, today, addDays, num } from '../core/utils.js';
import { statusBadge, pager } from '../core/views.js';
import * as Auth from '../services/auth.js';
import * as Catalog from '../services/catalog.js';
import * as Dist from '../services/distribution.js';
import { SCHEME_TYPES, PHARMACY_CLASSES, schemeActive, schemeLabel, tradePrice, packOf } from '../services/pricing.js';

const $ = window.jQuery;
const STATE = { running: ['Running', 'success'], upcoming: ['Upcoming', 'info'], ended: ['Ended', 'secondary'], off: ['Paused', 'warning'] };
const stateOf = (s) => (!s.active ? 'off' : schemeActive(s) ? 'running' : s.from > today() ? 'upcoming' : 'ended');
const targetName = (s) => (s.productId ? Catalog.product(s.productId)?.name || 'Deleted product' : `All ${s.company} products`);

export async function editScheme(s = null, preset = {}) {
  const v = s || { type: 'bonus', active: 1, from: today(), to: addDays(today(), 30), claimable: true, ...preset };
  const products = Catalog.allProducts().filter((p) => p.active).sort((a, b) => a.name.localeCompare(b.name));
  return UI.formModal({
    title: s ? 'Edit scheme' : 'New scheme',
    body: `<div class="row g-2">
      <div class="col-12"><label class="form-label">Scheme type</label><select name="type" class="form-select">${Object.entries(SCHEME_TYPES).map(([k, l]) => `<option value="${k}" ${v.type === k ? 'selected' : ''}>${l}</option>`).join('')}</select></div>
      <div class="col-12"><label class="form-label">Product</label><select name="productId" class="form-select"><option value="">— whole company (choose below) —</option>${UI.options(products, v.productId)}</select></div>
      <div class="col-12 co-box"><label class="form-label">Company</label><select name="company" class="form-select"><option value="">Select…</option>${Catalog.companies().map((c) => `<option ${v.company === c ? 'selected' : ''}>${esc(c)}</option>`).join('')}</select></div>
      <div class="col-4"><label class="form-label">Buy (packs)</label><input name="minQty" class="form-control" inputmode="decimal" value="${v.minQty || ''}" placeholder="10"></div>
      <div class="col-4 t-bonus"><label class="form-label">Free (packs)</label><input name="bonusQty" class="form-control" inputmode="decimal" value="${v.bonusQty || ''}" placeholder="1"></div>
      <div class="col-4 t-disc"><label class="form-label">Discount %</label><input name="discPct" class="form-control" inputmode="decimal" value="${v.discPct || ''}"></div>
      <div class="col-4"><label class="form-label">Pharmacy class</label><select name="partyClass" class="form-select"><option value="">All</option>${PHARMACY_CLASSES.map((c) => `<option ${v.partyClass === c ? 'selected' : ''}>${c}</option>`).join('')}</select></div>
      <div class="col-6"><label class="form-label">From</label><input type="date" name="from" class="form-control" value="${esc(v.from)}"></div>
      <div class="col-6"><label class="form-label">To</label><input type="date" name="to" class="form-control" value="${esc(v.to)}"></div>
      <div class="col-12 small text-body-secondary hint"></div>
      <div class="col-12"><label class="form-label">Note / company circular no.</label><input name="note" class="form-control" value="${esc(v.note)}"></div>
      <div class="col-6"><div class="form-check form-switch"><input class="form-check-input" type="checkbox" name="claimable" id="sc-claim" ${v.claimable ? 'checked' : ''}><label class="form-check-label" for="sc-claim">Company reimburses</label></div></div>
      <div class="col-6"><div class="form-check form-switch"><input class="form-check-input" type="checkbox" name="active" id="sc-active" ${v.active ? 'checked' : ''}><label class="form-check-label" for="sc-active">Active</label></div></div></div>`,
    onShown: ($m) => {
      const sync = () => {
        const bonus = $m.find('[name=type]').val() === 'bonus';
        const p = Catalog.product($m.find('[name=productId]').val());
        $m.find('.t-bonus').toggleClass('d-none', !bonus); $m.find('.t-disc').toggleClass('d-none', bonus);
        $m.find('.co-box').toggleClass('d-none', !!p);
        const min = num($m.find('[name=minQty]').val()); const free = num($m.find('[name=bonusQty]').val());
        $m.find('.hint').text(bonus && min > 0 && free > 0 ? `Every ${fmtQty(min)} pack(s) earn ${fmtQty(free)} free — an effective discount of ${((free / (min + free)) * 100).toFixed(2)}%.${p ? ` Free goods are worth ${fmtNum(tradePrice(p, packOf(p)) * free)} at TP.` : ''}` : 'Quantities are counted in packs (single units for products without packs).');
      };
      $m.on('input change', 'select, input', sync); sync();
    },
    onSubmit: (f) => Dist.saveScheme({ ...f, id: s?.id }),
  });
}

export default {
  async render(el) {
    const $el = $(el);
    const canEdit = Auth.can('scheme.manage');
    let f = 'running';
    $el.html(UI.pageHeader('Schemes & bonus', canEdit ? '<button class="btn btn-primary btn-sm btn-add"><i class="bi bi-plus-lg"></i> New scheme</button>' : '') + `
      <div class="alert alert-light border small py-2"><i class="bi bi-gift me-1"></i>Running schemes are applied automatically to orders and invoices. When more than one slab fits, the highest quantity reached wins; a product scheme beats a company-wide one.</div>
      <div class="chips mb-2"></div><div class="list-card list"></div>`);
    const draw = () => {
      const all = Catalog.allSchemes().sort((a, b) => targetName(a).localeCompare(targetName(b)) || a.minQty - b.minQty);
      $el.find('.chips').html([['running', 'Running'], ['upcoming', 'Upcoming'], ['ended', 'Ended'], ['off', 'Paused'], ['', 'All']].map(([k, l]) => `<span class="chip ${k === f ? 'active' : ''}" data-f="${k}">${l} <b>${all.filter((s) => !k || stateOf(s) === k).length}</b></span>`).join(''));
      pager($el.find('.list'), all.filter((s) => !f || stateOf(s) === f), (s) => `<div class="list-row wrap" data-id="${esc(s.id)}"><div class="thumb">${s.type === 'bonus' ? '<i class="bi bi-gift"></i>' : '<i class="bi bi-percent"></i>'}</div>
        <div class="main"><div class="title">${esc(targetName(s))} <span class="bonus-tag">${esc(schemeLabel(s))}</span> ${statusBadge(STATE, stateOf(s))}</div>
          <div class="sub">${s.from ? fmtDate(s.from) : 'Any time'} → ${s.to ? fmtDate(s.to) : 'open'}${s.partyClass ? ` · class ${esc(s.partyClass)} only` : ''}${s.claimable ? ' · claimable from company' : ''}${s.note ? ' · ' + esc(s.note) : ''}</div></div>
        ${canEdit ? '<button class="btn btn-sm btn-light btn-edit" aria-label="Edit"><i class="bi bi-pencil"></i></button><button class="btn btn-sm btn-light btn-del" aria-label="Delete"><i class="bi bi-trash"></i></button>' : ''}</div>`,
      60, UI.emptyState(f === 'running' ? 'No running schemes' : 'Nothing here', 'gift', canEdit ? '<button class="btn btn-primary btn-sm mt-3 btn-add">Create a 10+1 scheme</button>' : ''));
    };
    draw();
    const schemeOf = (n) => Catalog.allSchemes().find((s) => s.id === $(n).closest('[data-id]').data('id'));
    $el.on('click', '.chip[data-f]', function () { f = this.dataset.f; draw(); });
    $el.on('click', '.btn-add', async () => { if (await editScheme()) draw(); });
    $el.on('click', '.btn-edit', async function () { if (await editScheme(schemeOf(this))) draw(); });
    $el.on('click', '.btn-del', async function () {
      const s = schemeOf(this);
      if (!await UI.confirmDialog(`Delete the ${schemeLabel(s)} scheme on ${targetName(s)}? Past invoices keep their bonus.`, { okLabel: 'Delete', okClass: 'btn-danger' })) return;
      try { await Dist.deleteScheme(s.id); draw(); } catch (e) { UI.toastError(e); }
    });
  },
};
