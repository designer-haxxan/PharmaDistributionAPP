// Customer price list: a printable pamphlet of the products on offer to pharmacies.
// It shows trade price, MRP and running bonus offers only — never cost or margin.
import { esc, fmtNum, fmtDate, today, num } from '../core/utils.js';
import { getSettings } from '../core/settings.js';
import * as Catalog from '../services/catalog.js';
import { tradePrice, retailPrice, packOf, schemeActive, schemeApplies, schemeLabel } from '../services/pricing.js';

const C = (label, type = 'text') => ({ label, type });

// Offers running today for a product, e.g. "10+1 (till 31 Dec 2026)".
const offersOf = (p) => Catalog.allSchemes().filter((s) => schemeActive(s) && schemeApplies(s, p, null))
  .sort((a, b) => num(a.minQty) - num(b.minQty)).map((s) => `${schemeLabel(s)}${s.to ? ` (till ${fmtDate(s.to)})` : ''}`).join(', ');
const packText = (p) => (packOf(p) > 1 ? `${p.packUnit || 'pack'} of ${packOf(p)}` : p.packSize || p.unit || '');
const available = (p) => p.trackStock === false || Catalog.availableUnits(p.id) > 0;

function pamphlet(rows, o) {
  const b = getSettings().business;
  const groups = new Map();
  for (const r of rows) { const k = r.company || 'Other products'; if (!groups.has(k)) groups.set(k, []); groups.get(k).push(r); }
  // Fixed column widths keep every company block lined up.
  const cols = [['Product', ''], ['Pack', 'pm-pack'], ...(o.tp ? [['Trade price', 'num pm-price']] : []), ...(o.mrp ? [['MRP', 'num pm-price']] : []), ...(o.offers ? [['Offer', 'pm-offerh']] : []), ...(o.status ? [['Availability', 'pm-pack']] : [])];
  let n = 0;
  const body = [...groups.entries()].map(([co, list]) => `<div class="pm-co">${esc(co)}</div>
    <table class="pm-table"><thead><tr><th class="pm-n">#</th>${cols.map(([l, c]) => `<th class="${c}">${l}</th>`).join('')}</tr></thead><tbody>
    ${list.map((r) => `<tr><td class="pm-n">${++n}</td><td><b>${esc(r.name)}</b>${r.sub ? `<div class="pm-sub">${esc(r.sub)}</div>` : ''}</td><td>${esc(r.pack)}</td>
      ${o.tp ? `<td class="num">${fmtNum(r.tp)}</td>` : ''}${o.mrp ? `<td class="num">${fmtNum(r.mrp)}</td>` : ''}${o.offers ? `<td class="pm-offer">${esc(r.offer)}</td>` : ''}${o.status ? `<td>${r.avail ? 'Available' : 'Out of stock'}</td>` : ''}</tr>`).join('')}
    </tbody></table>`).join('');
  const hasBonus = o.offers && rows.some((r) => /\d\+\d/.test(r.offer));
  const hasDisc = o.offers && rows.some((r) => /%/.test(r.offer));
  return `<div class="pamphlet">
    <div class="pm-head"><h1>${esc(b.name)}</h1><div>${esc([b.address, b.city].filter(Boolean).join(', '))}${b.phone ? ` · Phone: ${esc(b.phone)}` : ''}</div>
      ${b.licenseNo ? `<div class="pm-small">Drug sale licence: ${esc(b.licenseNo)}</div>` : ''}</div>
    <div class="pm-title"><span>PRODUCT PRICE LIST</span><span>${esc(fmtDate(today()))}</span></div>
    ${body || '<p>No products to show.</p>'}
    <div class="pm-foot">
      ${hasBonus ? '<div><b>10+1</b> means buy 10 packs and get 1 pack free.</div>' : ''}${hasDisc ? '<div><b>3% on 20+</b> means 3% discount when you buy 20 or more packs.</div>' : ''}
      <div>Prices are in ${esc(b.currency || getSettings().currency)} per pack, are subject to change without notice and apply to products in stock. Offers last while stock lasts.</div>
      ${b.phone ? `<div><b>To order, call ${esc(b.phone)}</b></div>` : ''}</div></div>`;
}

export const PRICE_LIST_REPORT = {
  title: 'Customer price list (pamphlet)', icon: 'file-earmark-richtext', group: 'Customer handouts', filters: ['company', 'category', 'pricelist'],
  async run({ company = '', category = '', prices = 'both', stock = 'in', offers = 'show' }) {
    const o = { tp: prices === 'both' || prices === 'tp', mrp: prices === 'both' || prices === 'mrp', offers: offers === 'show', status: stock === 'all' };
    const list = Catalog.allProducts().filter((p) => p.active && (!company || p.company === company) && (!category || p.categoryId === category) && (o.status || available(p)))
      .sort((a, b) => (a.company || '~').localeCompare(b.company || '~') || a.name.localeCompare(b.name));
    const rows = list.map((p) => ({ name: p.name, sub: [p.activeIngredient, p.strength].filter(Boolean).join(' · '), company: p.company || '', pack: packText(p),
      tp: tradePrice(p, packOf(p)), mrp: retailPrice(p, packOf(p)), offer: o.offers ? offersOf(p) : '', avail: available(p), id: p.id }));
    const cols = [C('Company'), C('Product'), C('Generic / strength'), C('Pack'), ...(o.tp ? [C('Trade price', 'money')] : []), ...(o.mrp ? [C('MRP', 'money')] : []), ...(o.offers ? [C('Offer')] : []), ...(o.status ? [C('Availability')] : [])];
    return {
      summary: [['Products', rows.length], ['Companies', new Set(rows.map((r) => r.company)).size], ...(o.offers ? [['With an offer', rows.filter((r) => r.offer).length]] : []), ...(o.status ? [['Out of stock', rows.filter((r) => !r.avail).length]] : [])],
      note: 'Customer-facing list: it shows selling prices and offers only, never cost. Press Print for the pamphlet.',
      cols,
      rows: rows.map((r) => [r.company, { v: r.name, href: `#/stock/${r.id}` }, r.sub, r.pack, ...(o.tp ? [r.tp] : []), ...(o.mrp ? [r.mrp] : []), ...(o.offers ? [r.offer] : []), ...(o.status ? [r.avail ? 'Available' : 'Out of stock'] : [])]),
      printHTML: pamphlet(rows, o),
    };
  },
};
