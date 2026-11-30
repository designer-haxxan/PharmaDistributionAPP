// Distribution operations: salesmen, areas & routes, trade schemes, visits, order booking,
// load sheets (delivery), post-dated cheques and company claims.
import * as idb from '../db/idb.js';
import { uuid, round2, round3, round4, num, nowISO, today, addDays, AppError, clean, lc } from '../core/utils.js';
import { getSettings } from '../core/settings.js';
import * as Auth from './auth.js';
import * as Catalog from './catalog.js';
import * as Posting from './posting.js';
import { applySchemes, advanceTaxRate } from './pricing.js';

export const SALESMAN_ROLES = { booker: 'Order booker', salesman: 'Salesman (book & deliver)', delivery: 'Delivery man', recovery: 'Recovery officer' };
export const salesmanAccountId = (id) => 'sman:' + id;

const changed = async (store) => { if (store) await Catalog.refreshMaster(store); document.dispatchEvent(new CustomEvent('data:changed')); };

// ---------- salesmen ----------
export async function saveSalesman(data) {
  Auth.require('salesman.manage');
  const name = clean(data.name, 100);
  if (!name) throw new AppError('Salesman name is required.');
  const id = data.id || uuid();
  const now = nowISO();
  const amount = (k) => { const v = round2(num(data[k])); if (v < 0) throw new AppError('Targets, limits and commission cannot be negative.'); return v; };
  const rec = await idb.write(['salesmen', 'accounts', 'auditLog'], async (t) => {
    const old = data.id ? await t.get('salesmen', id) : null;
    const r = { ...(old || { createdAt: now }), id, name, nameLc: lc(name), phone: clean(data.phone, 40), cnic: clean(data.cnic, 30), role: SALESMAN_ROLES[data.role] ? data.role : 'booker',
      salesTarget: amount('salesTarget'), recoveryTarget: amount('recoveryTarget'), commissionSales: amount('commissionSales'), commissionRecovery: amount('commissionRecovery'),
      salary: amount('salary'), creditLimit: amount('creditLimit'), vehicle: clean(data.vehicle, 40), note: clean(data.note, 300), active: data.active === false ? 0 : 1, updatedAt: now };
    await t.put('salesmen', r);
    // Cash this salesman has collected but not yet handed over is held in their own cash account.
    const accId = salesmanAccountId(id);
    const acc = await t.get('accounts', accId);
    await t.put('accounts', { ...(acc || { createdAt: now, system: false }), id: accId, salesmanId: id, name: `Cash with ${name}`, type: 'cash', active: 1, updatedAt: now });
    await Posting.audit(t, old ? 'update_salesman' : 'create_salesman', { name });
    return r;
  });
  await changed('salesmen');
  return rec;
}

export async function deleteSalesman(id) {
  Auth.require('salesman.manage');
  const accId = salesmanAccountId(id);
  const res = await idb.write(['salesmen', 'accounts', 'entries', 'sales', 'orders', 'visits', 'customers', 'areas', 'auditLog'], async (t) => {
    const s = await t.get('salesmen', id);
    if (!s) throw new AppError('Salesman not found.');
    const used = (await t.countByIndex('sales', 'salesmanId', id)) || (await t.countByIndex('entries', 'accountId', accId))
      || (await t.countByIndex('visits', 'salesmanId', id)) || (await t.getAll('orders')).some((o) => o.salesmanId === id);
    if (used) { await t.put('salesmen', { ...s, active: 0, updatedAt: nowISO() }); await Posting.audit(t, 'deactivate_salesman', { name: s.name }); return 'deactivated'; }
    for (const c of await t.getAll('customers')) if (c.salesmanId === id) await t.put('customers', { ...c, salesmanId: '', updatedAt: nowISO() });
    for (const a of await t.getAll('areas')) if (a.salesmanId === id) await t.put('areas', { ...a, salesmanId: '', updatedAt: nowISO() });
    await t.delete('salesmen', id); await t.delete('accounts', accId);
    await Posting.audit(t, 'delete_salesman', { name: s.name });
    return 'deleted';
  });
  await Catalog.load();
  await changed();
  return res;
}

// ---------- areas & routes ----------
export async function saveArea(data) {
  Auth.require('salesman.manage');
  const name = clean(data.name, 80);
  if (!name) throw new AppError('Area name is required.');
  const id = data.id || uuid();
  const days = (data.days || []).map(Number).filter((d) => d >= 0 && d <= 6);
  const rec = await idb.write(['areas', 'auditLog'], async (t) => {
    const dup = (await t.getAllByIndex('areas', 'nameLc', lc(name))).find((a) => a.id !== id);
    if (dup) throw new AppError('An area with this name already exists.');
    const old = data.id ? await t.get('areas', id) : null;
    const r = { ...(old || { createdAt: nowISO() }), id, name, nameLc: lc(name), city: clean(data.city, 60), salesmanId: data.salesmanId || '', days, updatedAt: nowISO() };
    await t.put('areas', r);
    return r;
  });
  await changed('areas');
  return rec;
}
export async function deleteArea(id) {
  Auth.require('salesman.manage');
  await idb.write(['areas', 'customers'], async (t) => {
    if ((await t.getAll('customers')).some((c) => c.areaId === id)) throw new AppError('Pharmacies are assigned to this area. Move them first.');
    await t.delete('areas', id);
  });
  await changed('areas');
}

// ---------- trade schemes ----------
export async function saveScheme(data) {
  Auth.require('scheme.manage');
  const type = data.type === 'discount' ? 'discount' : 'bonus';
  const productId = data.productId || '';
  const company = productId ? '' : clean(data.company, 80);
  if (!productId && !company) throw new AppError('Choose a product or a company for the scheme.');
  const minQty = round3(num(data.minQty)); const bonusQty = round3(num(data.bonusQty)); const discPct = round2(num(data.discPct));
  if (!(minQty > 0)) throw new AppError('Minimum quantity must be greater than zero.');
  if (type === 'bonus' && !(bonusQty > 0)) throw new AppError('Enter the free (bonus) quantity.');
  if (type === 'discount' && !(discPct > 0 && discPct <= 100)) throw new AppError('Enter a discount between 0 and 100 %.');
  if (data.from && data.to && data.from > data.to) throw new AppError('The start date is after the end date.');
  const id = data.id || uuid();
  await idb.write(['schemes', 'auditLog'], async (t) => {
    const old = data.id ? await t.get('schemes', id) : null;
    await t.put('schemes', { ...(old || { createdAt: nowISO() }), id, type, productId, company, minQty, bonusQty: type === 'bonus' ? bonusQty : 0, discPct: type === 'discount' ? discPct : 0,
      from: data.from || '', to: data.to || '', partyClass: data.partyClass || '', claimable: !!data.claimable, note: clean(data.note, 200), active: data.active === false ? 0 : 1, updatedAt: nowISO() });
    await Posting.audit(t, old ? 'update_scheme' : 'create_scheme', {});
  });
  await changed('schemes');
  return id;
}
export async function deleteScheme(id) {
  Auth.require('scheme.manage');
  await idb.write(['schemes'], (t) => t.delete('schemes', id));
  await changed('schemes');
}

// ---------- visits ----------
export const NO_ORDER_REASONS = ['Stock available at shop', 'Shop closed', 'Owner not available', 'Payment pending', 'Rate / discount issue', 'Competitor offer', 'Will order later', 'Other'];
export async function saveVisit(data) {
  Auth.require('order.manage');
  if (!data.customerId) throw new AppError('Select the pharmacy visited.');
  const v = { id: data.id || uuid(), date: data.date || today(), at: nowISO(), customerId: data.customerId, salesmanId: data.salesmanId || '',
    result: ['order', 'collection', 'no_order'].includes(data.result) ? data.result : 'no_order', reason: clean(data.reason, 80), note: clean(data.note, 300),
    lat: data.lat ?? null, lng: data.lng ?? null, updatedAt: nowISO() };
  await idb.write(['visits'], (t) => t.put('visits', v));
  await changed();
  return v;
}

// ---------- orders ----------
export const ORDER_STATUS = { pending: ['Pending', 'warning'], approved: ['Approved', 'info'], invoiced: ['Invoiced', 'success'], cancelled: ['Cancelled', 'secondary'] };

export async function saveOrder(input) {
  Auth.require('order.manage');
  const id = input.editId || input.id;
  if (!id) throw new AppError('Missing order id.');
  if (!input.customerId) throw new AppError('Select the pharmacy for this order.');
  const calc = Posting.calcDoc(input.items, input.discount, input.taxRate, input.advRate);
  if (!calc.lines.length) throw new AppError('The order is empty.');
  const ctx = Posting.newCtx();
  const doc = await idb.write(['orders', 'customers', 'salesmen', 'visits', 'meta', 'auditLog'], async (t) => {
    const old = await t.get('orders', id);
    if (old && !input.editId) { ctx.duplicate = true; return old; }
    if (old && !['pending', 'approved'].includes(old.status)) throw new AppError(`A ${old.status} order cannot be edited.`);
    const c = await t.get('customers', input.customerId);
    if (!c) throw new AppError('Pharmacy not found.');
    const smId = input.salesmanId || c.salesmanId || '';
    const sm = smId ? await t.get('salesmen', smId) : null;
    const number = old?.number || await Posting.nextNumber(t, 'order');
    const now = nowISO();
    const d = {
      id, number, date: input.date || old?.date || today(), createdAt: old?.createdAt || now, updatedAt: now, status: old?.status || 'pending',
      customerId: c.id, customerName: c.name, salesmanId: sm?.id || '', salesmanName: sm?.name || '', areaId: c.areaId || '',
      items: calc.lines.map((l) => ({ productId: l.productId, name: l.name, unit: l.unit, factor: l.factor || 1, qty: l.qty, bonus: l.bonus, rate: l.rate, discPct: l.discPct,
        discount: l.discount, amount: l.amount, schemeId: l.schemeId || '', schemeName: l.schemeName || '', manual: !!l.manual })),
      itemCount: calc.lines.length, subtotal: calc.subtotal, discount: calc.discount, tax: calc.tax, advTax: calc.advTax, total: calc.total,
      deliveryDate: input.deliveryDate || '', note: clean(input.note, 500), source: input.source || old?.source || 'office', ...Posting.stamp(),
    };
    await t.put('orders', d);
    // A booked order counts as a productive visit.
    if (!old && d.salesmanId) await t.put('visits', { id: 'ord:' + id, date: d.date, at: now, customerId: c.id, salesmanId: d.salesmanId, result: 'order', reason: '', note: number, updatedAt: now });
    await Posting.audit(t, old ? 'order_edited' : 'order_created', { number, total: d.total });
    return d;
  });
  await Posting.finish(ctx);
  return { doc, duplicate: ctx.duplicate };
}

export async function setOrderStatus(id, status, reason = '') {
  Auth.require(status === 'approved' ? 'order.approve' : 'order.manage');
  const d = await idb.write(['orders', 'auditLog'], async (t) => {
    const o = await t.get('orders', id);
    if (!o) throw new AppError('Order not found.');
    if (o.status === 'invoiced') throw new AppError('This order is already invoiced. Void the invoice to change it.');
    const r = { ...o, status, updatedAt: nowISO(), ...(status === 'cancelled' ? { cancelReason: clean(reason, 200) } : {}) };
    await t.put('orders', r);
    await Posting.audit(t, 'order_' + status, { number: o.number });
    return r;
  });
  await changed();
  return d;
}

// Quantity (single units) promised to open orders, by product.
export async function reservedUnits(excludeOrderId = '') {
  const map = new Map();
  const open = [...await idb.getAllByIndex('orders', 'status', 'pending'), ...await idb.getAllByIndex('orders', 'status', 'approved')];
  for (const o of open) {
    if (o.id === excludeOrderId) continue;
    for (const l of o.items) map.set(l.productId, round3((map.get(l.productId) || 0) + (l.qty + (l.bonus || 0)) * (l.factor || 1)));
  }
  return map;
}

// Fits order lines to the stock that can actually be supplied; returns the lines and what is short.
export function allocateOrder(order) {
  const s = getSettings();
  const minExpiry = num(s.minShelfDays) > 0 ? addDays(today(), num(s.minShelfDays)) : '';
  const used = new Map(); const items = []; const shortages = [];
  const party = Catalog.party('customers', order.customerId);
  for (const l of order.items) {
    const p = Catalog.product(l.productId);
    if (!p) { shortages.push({ productId: l.productId, name: l.name, ordered: l.qty, supplied: 0 }); continue; }
    const line = { ...l };
    const f = line.factor || 1;
    if (p.trackStock !== false && !s.allowNegativeStock) {
      const avail = round3(Catalog.availableUnits(p.id, minExpiry) - (used.get(p.id) || 0));
      if ((line.qty + line.bonus) * f > avail + 0.0005) {
        line.qty = Math.max(0, Math.min(line.qty, Math.floor(avail / f + 1e-9)));
        // Recalculate the offer for the reduced quantity, then trim until charged + free goods fit.
        while (line.qty > 0) {
          if (!line.manual) applySchemes(Catalog.allSchemes(), p, line, party, today()); else line.bonus = Math.min(line.bonus, Math.max(0, Math.floor(avail / f - line.qty)));
          if ((line.qty + line.bonus) * f <= avail + 0.0005) break;
          line.qty -= 1;
        }
        if (line.discPct) line.discount = round2(line.qty * line.rate * line.discPct / 100); else line.discount = round2((l.discount || 0) * line.qty / l.qty);
        shortages.push({ productId: p.id, name: p.name, ordered: l.qty, supplied: line.qty });
      }
      used.set(p.id, round3((used.get(p.id) || 0) + (line.qty > 0 ? (line.qty + line.bonus) * f : 0)));
    }
    if (line.qty > 0) items.push(line);
  }
  return { items, shortages };
}

export async function invoiceOrder(orderId, { overrideReason = '', date = today() } = {}) {
  Auth.require('sale.create');
  const order = await idb.get('orders', orderId);
  if (!order) throw new AppError('Order not found.');
  if (!['pending', 'approved'].includes(order.status)) throw new AppError(`Order ${order.number} is ${order.status}.`);
  const { items, shortages } = allocateOrder(order);
  if (!items.length) throw new AppError(`No stock available for order ${order.number}.`);
  const s = getSettings();
  const party = Catalog.party('customers', order.customerId);
  const subtotal = items.reduce((a, l) => a + l.qty * l.rate - (l.discount || 0), 0);
  const { doc } = await Posting.saveSale({
    id: uuid(), orderId, date, items, customerId: order.customerId, salesmanId: order.salesmanId, discount: Math.min(order.discount || 0, round2(subtotal)),
    taxRate: s.taxEnabled ? num(s.taxRate) : 0, advRate: advanceTaxRate(party), tendered: 0, paymentAccountId: 'cash', note: order.note, overrideReason,
  });
  if (shortages.length) await idb.write(['orders'], async (t) => { const o = await t.get('orders', orderId); await t.put('orders', { ...o, shortages, updatedAt: nowISO() }); });
  return { doc, shortages };
}

// ---------- order sharing between phones (no server): a compact code sent over WhatsApp ----------
const SHARE_PREFIX = 'DERP1:';
export function orderShareCode(o) {
  const payload = { id: o.id, n: o.number, d: o.date, c: [o.customerId, o.customerName], s: [o.salesmanId, o.salesmanName], dc: o.discount, dd: o.deliveryDate, nt: o.note,
    i: o.items.map((l) => [l.productId, l.name, l.unit, l.factor, l.qty, l.bonus, l.rate, l.discPct, l.discount]) };
  return SHARE_PREFIX + btoa(String.fromCharCode(...new TextEncoder().encode(JSON.stringify(payload))));
}
export async function importOrderCode(text) {
  const m = String(text || '').match(/DERP1:([A-Za-z0-9+/=]+)/);
  if (!m) throw new AppError('No order code found in the text.');
  let p;
  try { p = JSON.parse(new TextDecoder().decode(Uint8Array.from(atob(m[1]), (ch) => ch.charCodeAt(0)))); } catch { throw new AppError('The order code is damaged. Copy the whole message again.'); }
  if (!p?.id || !Array.isArray(p.i)) throw new AppError('The order code is incomplete.');
  if (await idb.get('orders', p.id)) throw new AppError('This order has already been imported.');
  const customer = Catalog.party('customers', p.c?.[0]) || Catalog.allParties('customers').find((c) => lc(c.name) === lc(p.c?.[1]));
  if (!customer) throw new AppError(`Pharmacy "${p.c?.[1]}" does not exist here. Add it first.`);
  const salesman = Catalog.salesman(p.s?.[0]) || Catalog.allSalesmen().find((s) => lc(s.name) === lc(p.s?.[1]));
  const items = p.i.map(([pid, name, unit, factor, qty, bonus, rate, discPct, discount]) => {
    const prod = Catalog.product(pid) || Catalog.allProducts().find((x) => lc(x.name) === lc(name));
    if (!prod) throw new AppError(`Product "${name}" does not exist here. Add it first.`);
    return { productId: prod.id, name: prod.name, unit, factor, qty, bonus, rate, discPct, discount, manual: true };
  });
  return saveOrder({ id: p.id, date: p.d, customerId: customer.id, salesmanId: salesman?.id || '', items, discount: p.dc, deliveryDate: p.dd, note: [p.nt, `Imported (${p.n})`].filter(Boolean).join(' · '), source: 'field' });
}

// ---------- load sheets & delivery ----------
export async function createLoadSheet(input) {
  Auth.require('delivery.manage');
  if (!input.deliveryManId) throw new AppError('Select the delivery man.');
  if (!input.saleIds?.length) throw new AppError('Select at least one invoice to load.');
  const doc = await idb.write(['loadsheets', 'sales', 'salesmen', 'meta', 'auditLog'], async (t) => {
    const existing = await t.get('loadsheets', input.id);
    if (existing) return existing;
    const man = await t.get('salesmen', input.deliveryManId);
    if (!man) throw new AppError('Delivery man not found.');
    const number = await Posting.nextNumber(t, 'loadsheet');
    const now = nowISO();
    const lines = [];
    for (const sid of input.saleIds) {
      const s = await t.get('sales', sid);
      if (!s || s.status === 'void') throw new AppError('One of the invoices no longer exists.');
      if (s.delivery?.status !== 'pending') throw new AppError(`${s.number} is already on a load sheet or delivered.`);
      await t.put('sales', { ...s, delivery: { status: 'dispatched', loadsheetId: input.id, deliveryManId: man.id, at: now }, updatedAt: now });
      lines.push({ saleId: sid, saleNo: s.number, customerId: s.customerId, customerName: s.customerName, areaName: s.areaName || '', total: s.total, balance: s.balance, status: 'dispatched', cash: 0 });
    }
    const d = { id: input.id, number, date: input.date || today(), createdAt: now, updatedAt: now, deliveryManId: man.id, deliveryManName: man.name, vehicle: clean(input.vehicle, 40),
      note: clean(input.note, 300), lines, total: round2(lines.reduce((a, l) => a + l.total, 0)), status: 'open', ...Posting.stamp() };
    await t.add('loadsheets', d);
    await Posting.audit(t, 'loadsheet_created', { number, invoices: lines.length });
    return d;
  });
  await changed();
  return doc;
}

// results: [{saleId, status: 'delivered' | 'undelivered', cash}]. Cash collected is receipted to the delivery man.
export async function settleLoadSheet(id, results, { date = today() } = {}) {
  Auth.require('delivery.manage');
  const ls = await idb.get('loadsheets', id);
  if (!ls || ls.status !== 'open') throw new AppError('This load sheet is not open.');
  const todo = results.filter((r) => ls.lines.some((l) => l.saleId === r.saleId && l.status === 'dispatched'));
  if (!todo.length) throw new AppError('Mark at least one invoice as delivered or not delivered.');
  for (const r of todo) {
    const cash = round2(num(r.cash));
    if (cash < 0) throw new AppError('Cash collected cannot be negative.');
    if (r.status !== 'delivered' || !(cash > 0)) continue;
    const s = await idb.get('sales', r.saleId);
    if (!s.customerId) continue;
    await Posting.saveVoucher({ id: `ls:${id}:${s.id}`, type: 'receipt', date, accountId: salesmanAccountId(ls.deliveryManId), counterAccountId: 'C:' + s.customerId, amount: cash,
      salesmanId: s.salesmanId || ls.deliveryManId, loadsheetId: id, allocations: [{ saleId: s.id, saleNo: s.number, amount: Math.min(cash, s.balance) }], note: `Collected on delivery ${ls.number}` });
  }
  await idb.write(['loadsheets', 'sales', 'auditLog'], async (t) => {
    const d = await t.get('loadsheets', id);
    const now = nowISO();
    for (const r of todo) {
      const line = d.lines.find((l) => l.saleId === r.saleId);
      line.status = r.status === 'delivered' ? 'delivered' : 'undelivered';
      line.cash = r.status === 'delivered' ? round2(num(r.cash)) : 0;
      const s = await t.get('sales', r.saleId);
      if (s && s.status !== 'void') {
        await t.put('sales', { ...s, delivery: line.status === 'delivered' ? { ...s.delivery, status: 'delivered', at: now } : { status: 'pending', lastLoadsheetId: id }, updatedAt: now });
      }
    }
    d.cash = round2(d.lines.reduce((a, l) => a + (l.cash || 0), 0));
    if (!d.lines.some((l) => l.status === 'dispatched')) d.status = 'closed';
    d.updatedAt = now;
    await t.put('loadsheets', d);
    await Posting.audit(t, 'loadsheet_settled', { number: d.number, cash: d.cash });
  });
  await changed();
}

export async function cancelLoadSheet(id) {
  Auth.require('delivery.manage');
  await idb.write(['loadsheets', 'sales', 'auditLog'], async (t) => {
    const d = await t.get('loadsheets', id);
    if (!d || d.status !== 'open') throw new AppError('Only an open load sheet can be cancelled.');
    if (d.lines.some((l) => l.status === 'delivered')) throw new AppError('Some invoices are already delivered. Settle the remaining ones instead.');
    const now = nowISO();
    for (const l of d.lines) {
      const s = await t.get('sales', l.saleId);
      if (s && s.delivery?.loadsheetId === id) await t.put('sales', { ...s, delivery: { status: 'pending' }, updatedAt: now });
    }
    await t.put('loadsheets', { ...d, status: 'cancelled', updatedAt: now });
    await Posting.audit(t, 'loadsheet_cancelled', { number: d.number });
  });
  await changed();
}

// ---------- post-dated cheques ----------
export const CHEQUE_STATUS = { pending: ['In hand', 'warning'], deposited: ['Deposited', 'info'], cleared: ['Cleared', 'success'], bounced: ['Bounced', 'danger'], cancelled: ['Cancelled', 'secondary'] };
const CHQ_STORES = ['cheques', 'entries', 'meta', 'customers', 'salesmen', 'accounts', 'auditLog'];

export async function saveCheque(input) {
  Auth.require('voucher.create');
  const amount = round2(num(input.amount));
  if (!(amount > 0)) throw new AppError('Cheque amount must be greater than zero.');
  const chequeNo = clean(input.chequeNo, 40);
  if (!chequeNo) throw new AppError('Enter the cheque number.');
  if (!Posting.isDate(input.chequeDate)) throw new AppError('Enter the date written on the cheque.');
  const ctx = Posting.newCtx();
  const doc = await idb.write(CHQ_STORES, async (t) => {
    const existing = await t.get('cheques', input.id);
    if (existing) { ctx.duplicate = true; return existing; }
    const c = await t.get('customers', input.customerId);
    if (!c) throw new AppError('Select the pharmacy that gave the cheque.');
    const allocations = (input.allocations || []).map((a) => ({ saleId: a.saleId, saleNo: clean(a.saleNo, 40), type: a.type || 'sale', amount: round2(num(a.amount)) })).filter((a) => a.saleId && a.amount > 0);
    const allocated = round2(allocations.reduce((s, a) => s + a.amount, 0));
    if (allocated > amount + 0.001) throw new AppError('Bill-wise amounts add up to more than the cheque.');
    const smId = input.salesmanId || c.salesmanId || '';
    const sm = smId ? await t.get('salesmen', smId) : null;
    const number = await Posting.nextNumber(t, 'cheque');
    const d = { id: input.id, number, date: input.date || today(), createdAt: nowISO(), updatedAt: nowISO(), customerId: c.id, customerName: c.name, salesmanId: sm?.id || '', salesmanName: sm?.name || '',
      amount, chequeNo, bank: clean(input.bank, 80), chequeDate: input.chequeDate, status: 'pending', allocations, note: clean(input.note, 300), ...Posting.stamp() };
    await t.add('cheques', d);
    const C = Posting.partyAccount('customers', c.id);
    await Posting.addEntries(t, d, 'cheque', [['cheques_in_hand', amount, 0, `Cheque ${chequeNo}`],
      ...allocations.map((a) => [C, 0, a.amount, `Cheque ${chequeNo} · ${a.saleNo}`, { against: a.saleId }]), [C, 0, round2(amount - allocated), `Cheque ${chequeNo}`]]);
    ctx.parties.push(['customers', c.id]);
    await Posting.audit(t, 'cheque_received', { number, amount });
    return d;
  });
  await Posting.finish(ctx);
  return { doc, duplicate: ctx.duplicate };
}

// action: deposit | clear | bounce | cancel
export async function updateCheque(id, action, data = {}) {
  Auth.require('voucher.create');
  const ctx = Posting.newCtx();
  const doc = await idb.write(CHQ_STORES, async (t) => {
    const d = await t.get('cheques', id);
    if (!d) throw new AppError('Cheque not found.');
    const date = data.date || today();
    const now = nowISO();
    const open = d.status === 'pending' || d.status === 'deposited';
    if (!open) throw new AppError(`This cheque is already ${d.status}.`);
    if (action === 'deposit') {
      const acc = await Posting.paymentAccount(t, data.accountId);
      Object.assign(d, { status: 'deposited', depositAccountId: acc.id, depositAccountName: acc.name, depositDate: date });
    } else if (action === 'clear') {
      if (date < d.chequeDate) throw new AppError(`This is a post-dated cheque: it cannot clear before ${d.chequeDate}.`);
      const acc = await Posting.paymentAccount(t, data.accountId || d.depositAccountId);
      await Posting.addEntries(t, { id: d.id + ':clear', number: d.number, date }, 'chequeClear', [[acc.id, d.amount, 0, `Cheque ${d.chequeNo} cleared`], ['cheques_in_hand', 0, d.amount, `Cheque ${d.chequeNo} cleared`]]);
      Object.assign(d, { status: 'cleared', depositAccountId: acc.id, depositAccountName: acc.name, clearedDate: date });
    } else if (action === 'bounce') {
      const charges = round2(num(data.charges));
      if (charges < 0) throw new AppError('Charges cannot be negative.');
      const C = Posting.partyAccount('customers', d.customerId);
      await Posting.addEntries(t, { id: d.id + ':bounce', number: d.number, date }, 'chequeBounce', [[C, d.amount, 0, `Cheque ${d.chequeNo} bounced`], ['cheques_in_hand', 0, d.amount, `Cheque ${d.chequeNo} bounced`],
        [C, charges, 0, `Charges on bounced cheque ${d.chequeNo}`], ['income', 0, charges, `Cheque bounce charges ${d.customerName}`]]);
      Object.assign(d, { status: 'bounced', bouncedDate: date, bounceCharges: charges, bounceReason: clean(data.reason, 120) });
    } else if (action === 'cancel') {
      await t.deleteByIndex('entries', 'txnId', d.id);
      Object.assign(d, { status: 'cancelled', cancelledDate: date });
    } else throw new AppError('Unknown cheque action.');
    d.updatedAt = now;
    await t.put('cheques', d);
    ctx.parties.push(['customers', d.customerId]);
    await Posting.audit(t, 'cheque_' + action, { number: d.number });
    return d;
  });
  await Posting.finish(ctx);
  return doc;
}

// ---------- company claims ----------
export const CLAIM_TYPES = { expiry: 'Expiry claim', breakage: 'Breakage / damage claim', scheme: 'Bonus scheme claim', discount: 'Discount claim', price: 'Price difference claim', other: 'Other claim' };
export const STOCK_CLAIMS = new Set(['expiry', 'breakage']);
export const CLAIM_STATUS = { submitted: ['Submitted', 'warning'], approved: ['Approved', 'info'], settled: ['Settled', 'success'], rejected: ['Rejected', 'danger'], void: ['Void', 'secondary'] };
const CLAIM_STORES = ['claims', 'products', 'batches', 'stockMoves', 'entries', 'meta', 'suppliers', 'accounts', 'auditLog'];

export async function saveClaim(input) {
  Auth.require('claims.manage');
  if (!CLAIM_TYPES[input.type]) throw new AppError('Select the claim type.');
  if (!input.supplierId) throw new AppError('Select the company the claim is made to.');
  const removeStock = STOCK_CLAIMS.has(input.type) && input.removeStock !== false;
  const ctx = Posting.newCtx();
  const doc = await idb.write(CLAIM_STORES, async (t) => {
    const existing = await t.get('claims', input.id);
    if (existing) { ctx.duplicate = true; return existing; }
    const sup = await t.get('suppliers', input.supplierId);
    if (!sup) throw new AppError('Company not found.');
    const number = await Posting.nextNumber(t, 'claim');
    const now = nowISO();
    const d = { id: input.id, number, date: input.date || today(), createdAt: now, updatedAt: now, type: input.type, supplierId: sup.id, supplierName: sup.name,
      reference: clean(input.reference, 60), periodFrom: input.periodFrom || '', periodTo: input.periodTo || '', note: clean(input.note, 500), items: [], stockRemoved: false, status: 'submitted', ...Posting.stamp() };
    for (const l of input.items || []) {
      const qty = round3(num(l.qty)); const rate = round4(num(l.rate));
      if (!(qty > 0)) continue;
      const p = l.productId ? await t.get('products', l.productId) : null;
      const item = { productId: p?.id || '', name: p?.name || clean(l.name, 150), unit: p?.unit || '', qty, rate, amount: round2(l.amount !== undefined ? num(l.amount) : qty * rate), batchId: l.batchId || '', batchNo: l.batchNo || '', expiry: l.expiry || '' };
      if (removeStock) {
        if (!p) throw new AppError('Choose a product for every claim line.');
        const parts = await Posting.allocate(t, p, qty, { batchId: l.batchId || null, date: d.date, allowExpired: true });
        for (const a of parts) {
          if (a.qty > a.batch.qty + 0.0005) throw new AppError(`Batch ${a.batch.batchNo} of "${p.name}" has only ${a.batch.qty} in stock.`);
          await Posting.moveStock(t, ctx, { productId: p.id, qty: -a.qty, type: 'claim', doc: d, cost: a.batch.cost, batchId: a.batch.id, note: CLAIM_TYPES[d.type] });
          item.batchNo = a.batch.batchNo; item.expiry = a.batch.expiry || '';
        }
        d.stockRemoved = true;
      }
      d.items.push(item);
    }
    d.amount = round2(d.items.length ? d.items.reduce((s, i) => s + i.amount, 0) : num(input.amount));
    if (!(d.amount > 0)) throw new AppError('The claim amount must be greater than zero.');
    await t.add('claims', d);
    await Posting.audit(t, 'claim_created', { number, amount: d.amount });
    return d;
  });
  await Posting.finish(ctx);
  return { doc, duplicate: ctx.duplicate };
}

// action: approve {approvedAmount} | settle {date, via: 'credit' | accountId} | reject {returnStock, reason} | void
export async function updateClaim(id, action, data = {}) {
  Auth.require('claims.manage');
  const ctx = Posting.newCtx();
  const doc = await idb.write(CLAIM_STORES, async (t) => {
    const d = await t.get('claims', id);
    if (!d) throw new AppError('Claim not found.');
    const date = data.date || today();
    if (action === 'approve') {
      if (d.status !== 'submitted') throw new AppError('Only a submitted claim can be approved.');
      const a = round2(num(data.approvedAmount, d.amount));
      if (!(a > 0) || a > d.amount + 0.001) throw new AppError('Approved amount must be between 0 and the claimed amount.');
      Object.assign(d, { status: 'approved', approvedAmount: a, approvedDate: date });
    } else if (action === 'settle') {
      if (!['submitted', 'approved'].includes(d.status)) throw new AppError('This claim is already closed.');
      const a = round2(num(data.approvedAmount, d.approvedAmount ?? d.amount));
      if (!(a > 0) || a > d.amount + 0.001) throw new AppError('Settled amount must be between 0 and the claimed amount.');
      // A company credit note reduces what we owe them; otherwise the money arrives in cash/bank.
      const debit = !data.via || data.via === 'credit' ? Posting.partyAccount('suppliers', d.supplierId) : (await Posting.paymentAccount(t, data.via)).id;
      await Posting.addEntries(t, { id: d.id + ':settle', number: d.number, date }, 'claim', [[debit, a, 0, CLAIM_TYPES[d.type]], ['claims_income', 0, a, `${CLAIM_TYPES[d.type]} — ${d.supplierName}`]]);
      Object.assign(d, { status: 'settled', approvedAmount: a, settledDate: date, settledVia: data.via || 'credit', creditNoteNo: clean(data.creditNoteNo, 60) });
      ctx.parties.push(['suppliers', d.supplierId]);
    } else if (action === 'reject' || action === 'void') {
      if (action === 'reject' && !['submitted', 'approved'].includes(d.status)) throw new AppError('This claim is already closed.');
      if (d.status === 'void') throw new AppError('Already voided.');
      if (action === 'void' || data.returnStock) { await Posting.revertDoc(t, ctx, d.id); d.stockRemoved = false; }
      if (action === 'void') await t.deleteByIndex('entries', 'txnId', d.id + ':settle');
      Object.assign(d, { status: action === 'void' ? 'void' : 'rejected', closedDate: date, rejectReason: clean(data.reason, 200) });
    } else throw new AppError('Unknown claim action.');
    d.updatedAt = nowISO();
    await t.put('claims', d);
    await Posting.audit(t, 'claim_' + action, { number: d.number });
    return d;
  });
  await Posting.finish(ctx);
  return doc;
}

// Bonus goods given away in a period for one company's products, valued at cost: the basis of a scheme claim.
export async function bonusClaimLines(company, from, to) {
  const range = IDBKeyRange.bound(from, to);
  const [items, sales, returns] = await Promise.all([idb.getAllByIndex('saleItems', 'date', range), idb.getAllByIndex('sales', 'date', range), idb.getAllByIndex('saleReturns', 'date', range)]);
  const voided = new Set(sales.filter((s) => s.status === 'void').map((s) => s.id));
  const map = new Map();
  const add = (productId, units, value) => { const x = map.get(productId) || { qty: 0, amount: 0 }; x.qty = round3(x.qty + units); x.amount = round2(x.amount + value); map.set(productId, x); };
  const mine = (id) => lc(Catalog.product(id)?.company) === lc(company);
  for (const i of items) {
    if (voided.has(i.saleId) || !(i.bonusBase > 0) || !mine(i.productId)) continue;
    add(i.productId, i.bonusBase, (i.costTotal / (i.baseQty + i.bonusBase)) * i.bonusBase);
  }
  for (const r of returns) {
    if (r.status === 'void') continue;
    for (const i of r.items) if (i.bonusBase > 0 && mine(i.productId)) add(i.productId, -i.bonusBase, -(i.baseCost || 0) * i.bonusBase);
  }
  return [...map.entries()].filter(([, x]) => x.qty > 0).map(([productId, x]) => ({ productId, name: Catalog.product(productId)?.name || productId, qty: x.qty, rate: round4(x.amount / x.qty), amount: x.amount }));
}
