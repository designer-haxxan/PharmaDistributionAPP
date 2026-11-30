// Trade pricing and trade schemes (bonus quantity, quantity discount).
import { round2, round3, round4, num, today } from '../core/utils.js';
import { getSettings } from '../core/settings.js';

export const packOf = (p) => (Number(p?.packQty) > 1 ? Number(p.packQty) : 1);
// Trade price (TP) of one single unit.
export const tpUnit = (p) => (num(p?.wholesalePrice) > 0 ? num(p.wholesalePrice) : round4(num(p?.salePrice) * num(getSettings().tpPercent, 85) / 100));
// Trade price of one single unit (factor 1) or one pack (factor = units per pack).
export function tradePrice(p, factor = 1) {
  if (factor > 1 && factor === packOf(p) && num(p.tradePackPrice) > 0) return num(p.tradePackPrice);
  return round2(tpUnit(p) * factor);
}
// Retail price (MRP) for the same quantity.
export function retailPrice(p, factor = 1) {
  if (factor > 1 && factor === packOf(p) && num(p.packPrice) > 0) return num(p.packPrice);
  return round2(num(p.salePrice) * factor);
}

export const SCHEME_TYPES = { bonus: 'Bonus quantity (buy X get Y free)', discount: 'Quantity discount (buy X or more, get %)' };
export const PHARMACY_CLASSES = ['A', 'B', 'C'];

export function schemeActive(s, date = today()) {
  return s.active !== 0 && s.active !== false && (!s.from || s.from <= date) && (!s.to || s.to >= date);
}
export function schemeApplies(s, p, party) {
  if (s.productId) { if (s.productId !== p.id) return false; }
  else if (!s.company || String(s.company).toLowerCase() !== String(p.company || '').toLowerCase()) return false;
  return !s.partyClass || s.partyClass === party?.pharmacyClass;
}
export const schemeLabel = (s) => (s.type === 'bonus' ? `${s.minQty}+${s.bonusQty}` : `${s.discPct}% on ${s.minQty}+`);

// Scheme quantities are counted in packs (or single units for products without packs).
// A scheme tied to the product beats a company-wide one; among those, the highest slab reached wins.
export function bestSchemes(schemes, p, packs, party, date = today()) {
  const pick = (type) => schemes
    .filter((s) => s.type === type && schemeActive(s, date) && schemeApplies(s, p, party) && num(s.minQty) > 0 && packs >= num(s.minQty) - 1e-9)
    .sort((a, b) => (b.productId ? 1 : 0) - (a.productId ? 1 : 0) || num(b.minQty) - num(a.minQty))[0] || null;
  return { bonus: pick('bonus'), discount: pick('discount') };
}

// Re-prices bonus and discount of a cart/order line from the active schemes and the pharmacy's own discount.
// Lines edited by hand (`manual`) are left alone.
export function applySchemes(schemes, p, line, party, date = today()) {
  if (!p || line.manual) return line;
  const pk = packOf(p);
  const factor = num(line.factor, 1) || 1;
  const packs = (num(line.qty) * factor) / pk;
  const { bonus, discount } = bestSchemes(schemes, p, packs, party, date);
  let free = 0;
  if (bonus) {
    const freeUnits = Math.floor(packs / num(bonus.minQty) + 1e-9) * num(bonus.bonusQty) * pk;
    free = Math.floor(round3(freeUnits / factor) + 1e-9);
  }
  line.bonus = free;
  line.discPct = discount ? num(discount.discPct) : num(party?.discountPct);
  line.discount = round2(num(line.qty) * num(line.rate) * line.discPct / 100);
  const used = [free ? bonus : null, discount].filter(Boolean);
  line.schemeId = used[0]?.id || '';
  line.schemeName = used.map(schemeLabel).join(' · ');
  return line;
}

// Short text of the offers currently running on a product, for tiles and search results.
export function offerText(schemes, p, party, date = today()) {
  return schemes.filter((s) => schemeActive(s, date) && schemeApplies(s, p, party)).sort((a, b) => num(a.minQty) - num(b.minQty)).map(schemeLabel).join(', ');
}

export function advanceTaxRate(party) {
  const a = getSettings().advanceTax;
  if (!a?.enabled) return 0;
  return num(party?.taxStatus === 'filer' ? a.filer : a.nonFiler);
}
