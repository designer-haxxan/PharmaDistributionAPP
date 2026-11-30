// Derived figures for dashboards and reports. Everything is computed from the records themselves.
import * as idb from '../db/idb.js';
import { round2, round3, num, today, addDays, daysBetween } from '../core/utils.js';
import * as Catalog from './catalog.js';
import * as Posting from './posting.js';
import { tpUnit, packOf } from './pricing.js';
import { salesmanAccountId } from './distribution.js';

const live = (x) => x.filter((d) => d.status !== 'void');
const inRange = (store, from, to) => idb.getAllByIndex(store, 'date', IDBKeyRange.bound(from, to));
export const netValue = (d) => d.total - (d.tax || 0) - (d.advTax || 0);

// Money collected from pharmacies: paid with the invoice, cash receipts, and cheques that have not bounced.
export async function collections(from, to) {
  const [sales, vouchers, cheques] = await Promise.all([inRange('sales', from, to), inRange('vouchers', from, to), inRange('cheques', from, to)]);
  const out = [];
  for (const s of live(sales)) if (s.paid > 0) out.push({ date: s.date, amount: s.paid, salesmanId: s.salesmanId || '', customerId: s.customerId, customerName: s.customerName, refNo: s.number, mode: 'With invoice', href: `#/sales/${s.id}`, account: s.paymentAccountName });
  for (const v of live(vouchers)) if (v.type === 'receipt' && v.counterType === 'customer') out.push({ date: v.date, amount: v.amount, salesmanId: v.salesmanId || '', customerId: v.counterAccountId.slice(2), customerName: v.counterName, refNo: v.number, mode: 'Receipt', href: `#/vouchers/${v.id}`, account: v.accountName });
  for (const c of cheques) if (!['bounced', 'cancelled'].includes(c.status)) out.push({ date: c.date, amount: c.amount, salesmanId: c.salesmanId || '', customerId: c.customerId, customerName: c.customerName, refNo: c.number, mode: 'Cheque', href: '#/recovery/cheques', account: c.bank });
  return out.sort((a, b) => a.date.localeCompare(b.date));
}

export async function salesmanPerformance(from, to) {
  const [sales, returns, money, orders, visits, aging, balances] = await Promise.all([
    inRange('sales', from, to), inRange('saleReturns', from, to), collections(from, to), inRange('orders', from, to), inRange('visits', from, to), Posting.customerAging(), Posting.allBalances(),
  ]);
  // Monthly targets are scaled to the length of the period (a calendar month counts as one month).
  const wholeMonth = from.slice(0, 7) === to.slice(0, 7) && from.endsWith('-01');
  const months = wholeMonth ? 1 : (daysBetween(from, to) + 1) / 30;
  const map = new Map();
  const row = (id) => {
    if (!map.has(id)) map.set(id, { id, sales: 0, returns: 0, net: 0, invoices: 0, buyers: new Set(), recovery: 0, orders: 0, orderValue: 0, visits: 0, productive: 0, outstanding: 0, overdue: 0, pharmacies: 0, cashInHand: 0 });
    return map.get(id);
  };
  for (const s of Catalog.allSalesmen()) row(s.id);
  for (const d of live(sales)) { const r = row(d.salesmanId || ''); r.sales += netValue(d); r.invoices++; if (d.customerId) r.buyers.add(d.customerId); }
  for (const d of live(returns)) row(d.salesmanId || '').returns += netValue(d);
  for (const c of money) row(c.salesmanId).recovery += c.amount;
  for (const o of orders) if (o.status !== 'cancelled') { const r = row(o.salesmanId || ''); r.orders++; r.orderValue += o.total; }
  const seen = new Set();
  for (const v of visits) {
    const key = `${v.salesmanId}|${v.date}|${v.customerId}`;
    const r = row(v.salesmanId || '');
    if (!seen.has(key)) { r.visits++; seen.add(key); }
    if (v.result !== 'no_order' && !seen.has(key + '|p')) { r.productive++; seen.add(key + '|p'); }
  }
  for (const c of Catalog.allParties('customers')) {
    if (!c.salesmanId) continue;
    const r = row(c.salesmanId); if (c.active) r.pharmacies++;
    const a = aging.get(c.id);
    if (a) { r.outstanding += a.balance; r.overdue += a.overdue; }
  }
  for (const r of map.values()) {
    const s = Catalog.salesman(r.id);
    r.name = s?.name || 'Office / no salesman'; r.salesman = s || null;
    ['sales', 'returns', 'recovery', 'orderValue', 'outstanding', 'overdue'].forEach((k) => { r[k] = round2(r[k]); });
    r.net = round2(r.sales - r.returns);
    r.cashInHand = s ? round2(balances.get(salesmanAccountId(r.id))?.balance || 0) : 0;
    r.salesTarget = round2(num(s?.salesTarget) * months); r.recoveryTarget = round2(num(s?.recoveryTarget) * months);
    r.salesPct = r.salesTarget ? (r.net / r.salesTarget) * 100 : null;
    r.recoveryPct = r.recoveryTarget ? (r.recovery / r.recoveryTarget) * 100 : null;
    r.commission = round2(Math.max(0, r.net) * num(s?.commissionSales) / 100 + r.recovery * num(s?.commissionRecovery) / 100);
    r.strikeRate = r.visits ? (r.productive / r.visits) * 100 : null;
  }
  return [...map.values()].filter((r) => r.salesman || r.sales || r.recovery).sort((a, b) => b.net - a.net);
}

// Daily net sales and recovery for the trend chart.
export async function dailyTrend(from, to) {
  const [sales, returns, money] = await Promise.all([inRange('sales', from, to), inRange('saleReturns', from, to), collections(from, to)]);
  const days = [];
  for (let d = from; d <= to; d = addDays(d, 1)) days.push({ date: d, sales: 0, recovery: 0 });
  const at = new Map(days.map((d) => [d.date, d]));
  for (const s of live(sales)) at.get(s.date).sales += netValue(s);
  for (const r of live(returns)) at.get(r.date).sales -= netValue(r);
  for (const c of money) at.get(c.date).recovery += c.amount;
  days.forEach((d) => { d.sales = round2(d.sales); d.recovery = round2(d.recovery); });
  return days;
}

export function agingBuckets(aging) {
  const b = [{ label: 'Not due', value: 0 }, { label: '1–15 days late', value: 0 }, { label: '16–30 days late', value: 0 }, { label: '31–60 days late', value: 0 }, { label: '60+ days late', value: 0 }];
  for (const a of aging.values()) for (const c of a.open) b[c.overdueDays <= 0 ? 0 : c.overdueDays <= 15 ? 1 : c.overdueDays <= 30 ? 2 : c.overdueDays <= 60 ? 3 : 4].value += c.amount;
  b.forEach((x) => { x.value = round2(x.value); });
  return b;
}

// Stock & sales statement between two dates, in single units:
// opening + purchases + bonus received + sales returns − sales − bonus given − purchase returns − claims ± adjustments = closing.
export async function stockStatement(from, to) {
  const moves = await idb.getAllByIndex('stockMoves', 'date', IDBKeyRange.upperBound(to));
  const map = new Map();
  const blank = () => ({ opening: 0, purchased: 0, bonusIn: 0, saleReturn: 0, sold: 0, bonusOut: 0, purReturn: 0, claims: 0, adjust: 0, closing: 0 });
  for (const m of moves) {
    if (!map.has(m.productId)) map.set(m.productId, blank());
    const r = map.get(m.productId); const free = m.free || 0;
    r.closing += m.qty;
    if (m.date < from) { r.opening += m.qty; continue; }
    if (m.type === 'purchase') { r.purchased += m.qty - free; r.bonusIn += free; }
    else if (m.type === 'sale') { r.sold -= m.qty - free; r.bonusOut -= free; }
    else if (m.type === 'sale_return') r.saleReturn += m.qty;
    else if (m.type === 'purchase_return') r.purReturn -= m.qty;
    else if (m.type === 'claim') r.claims -= m.qty;
    else r.adjust += m.qty;
  }
  const rows = [];
  for (const p of Catalog.allProducts()) {
    if (p.trackStock === false) continue;
    const r = map.get(p.id) || blank();
    for (const k of Object.keys(r)) r[k] = round3(r[k]);
    if (!p.active && !Object.values(r).some(Boolean)) continue;
    rows.push({ p, ...r, costValue: round2(r.closing * (p.purchasePrice || 0)), tpValue: round2(r.closing * tpUnit(p)), openingValue: round2(r.opening * (p.purchasePrice || 0)) });
  }
  return rows.sort((a, b) => (a.p.company || '~').localeCompare(b.p.company || '~') || a.p.name.localeCompare(b.p.name));
}

// Sales speed per product over the last `days` days, with the quantity needed to cover `cover` days.
export async function salesVelocity(days = 30, cover = 30) {
  const from = addDays(today(), -(days - 1));
  const moves = await idb.getAllByIndex('stockMoves', 'date', IDBKeyRange.bound(from, today()));
  const out = new Map();
  for (const m of moves) if (m.type === 'sale' || m.type === 'sale_return') out.set(m.productId, (out.get(m.productId) || 0) - m.qty);
  return Catalog.allProducts().filter((p) => p.active && p.trackStock !== false).map((p) => {
    const sold = round3(Math.max(0, out.get(p.id) || 0));
    const perDay = sold / days;
    const stock = Catalog.availableUnits(p.id);
    const need = Math.max(0, Math.max(perDay * cover, p.minStock || 0) - stock);
    return { p, sold, perDay: round3(perDay), stock, daysCover: perDay > 0 ? Math.floor(stock / perDay) : null, orderPacks: Math.ceil(need / packOf(p) - 1e-9), value: round2(stock * (p.purchasePrice || 0)) };
  });
}

// Net sales grouped by a key taken from invoice lines (product, company…) or invoices (pharmacy, area…).
export async function salesBy(from, to, level, keyOf) {
  const [sales, items, returns] = await Promise.all([inRange('sales', from, to), inRange('saleItems', from, to), inRange('saleReturns', from, to)]);
  const byId = new Map((await idb.getAll('sales')).map((s) => [s.id, s]));
  const ok = new Set(live(sales).map((s) => s.id));
  const map = new Map();
  const add = (k, f) => { if (!k) return; if (!map.has(k.key)) map.set(k.key, { ...k, qty: 0, bonus: 0, amount: 0, returns: 0, cost: 0, discount: 0, count: 0 }); f(map.get(k.key)); };
  if (level === 'line') {
    for (const i of items) if (ok.has(i.saleId)) add(keyOf(i, byId.get(i.saleId)), (x) => { x.qty += i.baseQty; x.bonus += i.bonusBase || 0; x.amount += i.amount; x.cost += i.costTotal ?? i.qty * i.cost; x.discount += i.discount || 0; x.count++; });
    for (const r of live(returns)) for (const i of r.items) add(keyOf(i, byId.get(r.saleId)), (x) => { x.qty -= i.baseQty; x.bonus -= i.bonusBase || 0; x.returns += i.amount; x.cost -= i.costTotal ?? i.qty * i.cost; });
  } else {
    for (const s of live(sales)) add(keyOf(s), (x) => { x.amount += netValue(s); x.discount += (s.discount || 0) + (s.lineDiscount || 0); x.count++; });
    for (const r of live(returns)) { const s = byId.get(r.saleId); if (s) add(keyOf(s), (x) => { x.returns += netValue(r); }); }
  }
  return [...map.values()].map((x) => ({ ...x, qty: round3(x.qty), bonus: round3(x.bonus), amount: round2(x.amount), returns: round2(x.returns), cost: round2(x.cost), discount: round2(x.discount), net: round2(x.amount - x.returns) }))
    .sort((a, b) => b.net - a.net);
}
