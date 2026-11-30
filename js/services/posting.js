// Posting engine. Every business operation runs inside ONE IndexedDB transaction that writes the
// document, its lines, stock movements, double-entry ledger entries, the number counter and the audit
// record together. If any step fails the whole transaction aborts, leaving no partial data behind.
import * as idb from '../db/idb.js';
import { uuid, round2, round3, round4, num, nowISO, today, addDays, AppError, clean, lc, fmtQty } from '../core/utils.js';
import { getSettings } from '../core/settings.js';
import * as Auth from './auth.js';
import * as Catalog from './catalog.js';
import { openingBatchId, openingBatch, normalizeBatches } from '../db/batches.js';
import { ageEntries, creditStatus, creditViolations, creditDaysFor } from './credit.js';

const EPS = 0.0005;
const NUMBER_STORE = {
  sale: 'sales', purchase: 'purchases', saleReturn: 'saleReturns', purchaseReturn: 'purchaseReturns',
  receipt: 'vouchers', payment: 'vouchers', transfer: 'vouchers', adjustment: 'adjustments',
  order: 'orders', cheque: 'cheques', claim: 'claims', loadsheet: 'loadsheets',
};
export const ACCOUNT_TYPES = { cash: 'Cash', bank: 'Bank / Wallet', income: 'Income', expense: 'Expense', asset: 'Other Asset', liability: 'Liability', equity: 'Equity' };
const DEBIT_NORMAL = new Set(['cash', 'bank', 'asset', 'expense', 'customer']);
export const isDebitNormal = (type) => DEBIT_NORMAL.has(type);

export const partyAccount = (kind, id) => (kind === 'customers' ? 'C:' : 'S:') + id;
export function parseAccount(accId) {
  if (accId?.startsWith('C:')) return { kind: 'customers', id: accId.slice(2), type: 'customer' };
  if (accId?.startsWith('S:')) return { kind: 'suppliers', id: accId.slice(2), type: 'supplier' };
  return { kind: 'accounts', id: accId };
}

// ---------- helpers ----------
export const newCtx = () => ({ touched: new Set(), parties: [], duplicate: false });

export async function finish(ctx) {
  if (ctx.touched.size) await Catalog.refreshProducts([...ctx.touched]);
  for (const [kind, id] of ctx.parties) await Catalog.refreshParty(kind, id);
  document.dispatchEvent(new CustomEvent('data:changed'));
}

export async function nextNumber(t, kind) {
  const prefix = clean(getSettings().prefixes[kind] || kind.toUpperCase(), 12);
  const key = 'seq:' + kind;
  const rec = (await t.get('meta', key)) || { key, value: 0 };
  let n = rec.value; let number;
  do { n++; number = `${prefix}-${String(n).padStart(6, '0')}`; }
  while (await t.getByIndex(NUMBER_STORE[kind], 'number', number));
  await t.put('meta', { key, value: n });
  return number;
}

function mkEntries(doc, refType, lines) {
  const at = nowISO();
  const out = lines.filter((l) => round2(l[1]) !== 0 || round2(l[2]) !== 0).map(([accountId, dr, cr, memo, extra]) => {
    if (dr < 0 || cr < 0) throw new AppError('Internal error: negative ledger amount');
    return { id: uuid(), txnId: doc.id, refType, refNo: doc.number, date: doc.date, accountId, debit: round2(dr), credit: round2(cr), memo: memo || '', createdAt: at, ...(extra || {}) };
  });
  const d = round2(out.reduce((s, e) => s + e.debit, 0)); const c = round2(out.reduce((s, e) => s + e.credit, 0));
  if (Math.abs(d - c) > 0.009) throw new AppError(`Internal error: unbalanced entries (${d} / ${c})`);
  return out;
}
export async function addEntries(t, doc, refType, lines) {
  for (const e of mkEntries(doc, refType, lines)) await t.add('entries', e);
}

// ---------- batches & expiry ----------
const NO_EXPIRY = '9999-12-31';
const fefoCmp = (a, b) => (a.expiry || NO_EXPIRY).localeCompare(b.expiry || NO_EXPIRY) || (a.createdAt || '').localeCompare(b.createdAt || '');
// First-Expiry-First-Out order: earliest expiry first, batches without expiry last.
export const fefoSort = (list) => [...list].sort(fefoCmp);
export const isExpired = (b, on = today()) => !!b?.expiry && b.expiry < on;
export function daysToExpiry(b, on = today()) {
  if (!b?.expiry) return null;
  return Math.round((new Date(b.expiry + 'T00:00:00') - new Date(on + 'T00:00:00')) / 86400000);
}
export const isDate = (d) => /^\d{4}-\d{2}-\d{2}$/.test(d || '');

async function ensureOpeningBatch(t, p) {
  const b = await t.get('batches', openingBatchId(p.id));
  if (b) return b;
  const nb = openingBatch(p, nowISO());
  await t.put('batches', nb);
  return nb;
}

// Finds (or creates) the batch a purchase / stock-in line goes into. Same product + batch no + expiry → same batch.
export async function inboundBatch(t, p, { batchNo, expiry, mfgDate, cost, doc }) {
  expiry = expiry || ''; mfgDate = mfgDate || '';
  if (expiry && !isDate(expiry)) throw new AppError(`Invalid expiry date for "${p.name}".`);
  if (mfgDate && !isDate(mfgDate)) throw new AppError(`Invalid manufacturing date for "${p.name}".`);
  if (expiry && mfgDate && mfgDate > expiry) throw new AppError(`Manufacturing date is after the expiry date for "${p.name}".`);
  const no = clean(batchNo, 40) || doc.number;
  const now = nowISO();
  const same = (await t.getAllByIndex('batches', 'productId', p.id))
    .find((b) => b.id !== openingBatchId(p.id) && b.batchNoLc === lc(no) && (b.expiry || '') === expiry);
  if (same) {
    same.cost = round4(cost ?? same.cost); if (mfgDate) same.mfgDate = mfgDate; same.updatedAt = now;
    await t.put('batches', same);
    return same;
  }
  const b = { id: uuid(), productId: p.id, batchNo: no, batchNoLc: lc(no), expiry, mfgDate, cost: round4(cost ?? p.purchasePrice ?? 0), qty: 0,
    refId: doc.id, refNo: doc.number, createdAt: now, updatedAt: now };
  await t.add('batches', b);
  return b;
}

// Chooses batches for an outgoing quantity: the batch picked by the user, otherwise First-Expiry-First-Out.
// Expired batches are skipped (or rejected when picked) unless expired sales are allowed.
export async function allocate(t, p, qty, { batchId = null, date = today(), allowExpired = getSettings().allowExpiredSale, minExpiry = '' } = {}) {
  if (p.trackStock === false) return [];
  if (batchId) {
    const b = await t.get('batches', batchId);
    if (!b || b.productId !== p.id) throw new AppError(`The selected batch of "${p.name}" no longer exists.`);
    if (isExpired(b, date) && !allowExpired) throw new AppError(`Batch ${b.batchNo} of "${p.name}" expired on ${b.expiry} and cannot be sold.`);
    return [{ batch: b, qty }];
  }
  const out = []; let left = qty; let expiredQty = 0;
  for (const b of fefoSort((await t.getAllByIndex('batches', 'productId', p.id)).filter((x) => x.qty > EPS))) {
    if (left <= EPS) break;
    if (!allowExpired && (isExpired(b, date) || (minExpiry && b.expiry && b.expiry < minExpiry))) { expiredQty = round3(expiredQty + b.qty); continue; }
    const take = round3(Math.min(left, b.qty));
    out.push({ batch: b, qty: take }); left = round3(left - take);
  }
  if (left > EPS) {
    if (!getSettings().allowNegativeStock) {
      throw new AppError(`Insufficient stock for "${p.name}". Available: ${fmtQty(qty - left)}${expiredQty > EPS ? ` (${fmtQty(expiredQty)} more is expired or short-dated and cannot be supplied)` : ''}`);
    }
    const last = out[out.length - 1];
    if (last) last.qty = round3(last.qty + left); else out.push({ batch: await ensureOpeningBatch(t, p), qty: left });
  }
  return out;
}
// Pack/loose selling: a document line is in packs (factor = units per pack) or single units (factor 1).
// Stock, batches and product prices are always kept in single units.
const factorOf = (l) => { const f = round3(num(l?.factor)); return f > 0 ? f : 1; };
export const SCHEDULES = { otc: 'OTC', rx: 'Prescription (Rx)', controlled: 'Controlled / narcotic' };
export const batchRef = (b, qty, p) => ({ batchId: b.id, batchNo: b.batchNo, expiry: b.expiry || '', qty: round3(qty), cost: round4(b.cost || p.purchasePrice || 0) });
// Marks the last `free` units of a batch allocation as bonus goods (they leave free of charge).
function splitFree(batches, free) {
  let left = round3(free);
  for (let i = batches.length - 1; i >= 0 && left > EPS; i--) {
    const take = round3(Math.min(left, batches[i].qty));
    batches[i].free = take; left = round3(left - take);
  }
  return batches;
}
const costOf = (batches) => round2(batches.reduce((s, b) => s + b.qty * b.cost, 0));

// Moves stock of one product within one batch (the opening batch when none is given).
export async function moveStock(t, ctx, { productId, qty, type, doc, cost, note = '', batchId = null, lineId = null, free = 0 }) {
  const p = await t.get('products', productId);
  if (!p) throw new AppError('Product not found.');
  if (p.trackStock === false) return p;
  const b = batchId ? await t.get('batches', batchId) : await ensureOpeningBatch(t, p);
  if (!b || b.productId !== productId) throw new AppError(`Batch not found for "${p.name}".`);
  const now = nowISO();
  p.stock = round3((p.stock || 0) + qty); p.updatedAt = now;
  await t.put('products', p);
  b.qty = round3((b.qty || 0) + qty); b.updatedAt = now;
  await t.put('batches', b);
  await t.add('stockMoves', { id: uuid(), productId, batchId: b.id, date: doc.date, qty: round3(qty), type, refId: doc.id, refNo: doc.number,
    cost: round4(cost ?? (b.cost || p.purchasePrice || 0)), note, createdAt: now, ...(lineId ? { lineId } : {}), ...(free ? { free: round3(free) } : {}) });
  ctx.touched.add(productId);
  if (qty < 0 && !getSettings().allowNegativeStock) {
    if (p.stock < -EPS) throw new AppError(`Insufficient stock for "${p.name}". Available: ${fmtQty(p.stock - qty)}`);
    if (b.qty < -EPS) throw new AppError(`Insufficient stock in batch ${b.batchNo} of "${p.name}". Available: ${fmtQty(b.qty - qty)}`);
  }
  return p;
}

// Remove all stock moves & ledger entries of a document (used by edit and void).
export async function revertDoc(t, ctx, docId) {
  const moves = await t.getAllByIndex('stockMoves', 'refId', docId);
  const allowNeg = getSettings().allowNegativeStock;
  for (const m of moves) {
    const p = await t.get('products', m.productId);
    if (p) {
      p.stock = round3((p.stock || 0) - m.qty); p.updatedAt = nowISO();
      if (m.qty > 0 && p.stock < -EPS && !allowNeg) throw new AppError(`Cannot reverse: stock of "${p.name}" has already been sold/used.`);
      await t.put('products', p); ctx.touched.add(p.id);
    }
    const b = m.batchId && await t.get('batches', m.batchId);
    if (b) {
      b.qty = round3((b.qty || 0) - m.qty); b.updatedAt = nowISO();
      if (m.qty > 0 && b.qty < -EPS && !allowNeg) throw new AppError(`Cannot reverse: batch ${b.batchNo} of "${p?.name || 'product'}" has already been sold/used.`);
      await t.put('batches', b);
    }
    await t.delete('stockMoves', m.id);
  }
  // Batches created by this document that no longer have any movement are removed.
  for (const b of await t.getAllByIndex('batches', 'refId', docId)) {
    if (!(await t.countByIndex('stockMoves', 'batchId', b.id))) await t.delete('batches', b.id);
  }
  await t.deleteByIndex('entries', 'txnId', docId);
}

export async function audit(t, action, details = {}) {
  const u = Auth.user();
  const rec = { id: uuid(), at: nowISO(), userId: u?.id || null, userName: u?.name || '', action, details };
  await t.add('auditLog', rec);
}

export const stamp = () => { const u = Auth.user(); return { userId: u?.id || null, userName: u?.name || '' }; };

export async function paymentAccount(t, id) {
  const acc = await t.get('accounts', id || 'cash');
  if (!acc || !['cash', 'bank'].includes(acc.type) || !acc.active) throw new AppError('Select a valid cash/bank payment account.');
  return acc;
}

// ---------- document calculation (shared with the UI for live totals) ----------
// qty is charged, bonus is supplied free. A line discount can be given as a percentage (discPct) or an amount.
// Totals: lines − bill discount, then sales tax, then advance income tax (236H) on the taxed amount.
export function calcDoc(items, billDiscount = 0, taxRate = 0, advRate = 0) {
  const lines = [];
  for (const it of items) {
    const qty = round3(num(it.qty)); const rate = round2(num(it.rate)); const bonus = round3(num(it.bonus));
    if (!(qty > 0)) throw new AppError(`Quantity must be greater than zero (${it.name || 'item'}).`);
    if (rate < 0) throw new AppError(`Rate cannot be negative (${it.name || 'item'}).`);
    if (bonus < 0) throw new AppError(`Bonus cannot be negative (${it.name || 'item'}).`);
    const gross = round2(qty * rate);
    const discPct = num(it.discPct);
    if (discPct < 0 || discPct > 100) throw new AppError(`Discount % must be between 0 and 100 (${it.name || 'item'}).`);
    const disc = discPct > 0 ? round2(gross * discPct / 100) : round2(num(it.discount));
    if (disc < 0 || disc > gross + EPS) throw new AppError(`Invalid discount for ${it.name || 'item'}.`);
    lines.push({ ...it, qty, bonus, rate, discPct, discount: disc, gross, amount: round2(gross - disc) });
  }
  const sumOf = (k) => lines.reduce((s, l) => s + l[k], 0);
  const subtotal = round2(sumOf('amount'));
  const discount = round2(num(billDiscount));
  if (discount < 0 || discount > subtotal + EPS) throw new AppError('Bill discount cannot exceed the subtotal.');
  const taxable = round2(subtotal - discount);
  const tax = round2(taxable * num(taxRate) / 100);
  const advTax = round2((taxable + tax) * num(advRate) / 100);
  return { lines, gross: round2(sumOf('gross')), lineDiscount: round2(sumOf('discount')), subtotal, discount, taxRate: num(taxRate), tax, advRate: num(advRate), advTax,
    total: round2(taxable + tax + advTax), qtyTotal: round3(sumOf('qty')), bonusTotal: round3(sumOf('bonus')) };
}
// Same calculation without throwing, for live UI previews.
export function previewDoc(items, billDiscount, taxRate, advRate) {
  try { return calcDoc(items, billDiscount, taxRate, advRate); } catch { return null; }
}

// ---------- SALES ----------
const SALE_STORES = ['sales', 'saleItems', 'products', 'batches', 'stockMoves', 'entries', 'meta', 'customers', 'accounts', 'saleReturns', 'auditLog', 'salesmen', 'areas', 'cheques', 'orders'];

export async function saveSale(input) {
  const editing = !!input.editId;
  Auth.require(editing ? 'sale.edit' : 'sale.create');
  const id = input.editId || input.id;
  if (!id) throw new AppError('Missing invoice id.');
  const calc = calcDoc(input.items, input.discount, input.taxRate, input.advRate);
  if (!calc.lines.length) throw new AppError('The invoice is empty.');
  const customerId = input.customerId || null;
  const tendered = round2(num(input.tendered));
  if (tendered < 0) throw new AppError('Paid amount cannot be negative.');
  const paid = round2(Math.min(tendered, calc.total));
  if (!customerId && paid < calc.total - 0.001) throw new AppError('Counter sales must be fully paid. Select a pharmacy to sell on credit.');
  const credit = round2(calc.total - paid);
  const rx = { patient: clean(input.rx?.patient, 100), doctor: clean(input.rx?.doctor, 100), rxNo: clean(input.rx?.rxNo, 60) };
  const hasControlled = calc.lines.some((l) => Catalog.product(l.productId)?.schedule === 'controlled');
  if (hasControlled && getSettings().rx.requireForControlled && (!rx.patient || !rx.doctor)) {
    throw new AppError('Controlled drugs need the patient and the prescribing doctor. Enter them before completing the sale.');
  }
  const overrideReason = clean(input.overrideReason, 200);
  const ctx = newCtx();

  const sale = await idb.write(SALE_STORES, async (t) => {
    const existing = await t.get('sales', id);
    if (existing && !editing) { ctx.duplicate = true; return existing; }
    if (editing) {
      if (!existing) throw new AppError('Invoice not found.');
      if (existing.status === 'void') throw new AppError('A voided invoice cannot be edited.');
      if (await t.countByIndex('saleReturns', 'saleId', id)) throw new AppError('This invoice has returns and can no longer be edited.');
      await revertDoc(t, ctx, id);
      await t.deleteByIndex('saleItems', 'saleId', id);
    }
    const date = input.date || existing?.date || today();
    let customer = null;
    if (customerId) {
      customer = await t.get('customers', customerId);
      if (!customer) throw new AppError('Pharmacy not found.');
      ctx.parties.push(['customers', customerId]);
    }
    const salesmanId = (input.salesmanId !== undefined ? input.salesmanId : existing?.salesmanId ?? customer?.salesmanId) || '';
    const salesman = salesmanId ? await t.get('salesmen', salesmanId) : null;
    const area = customer?.areaId ? await t.get('areas', customer.areaId) : null;

    // Credit control (the entries of this invoice were already reverted above when editing).
    const status = customer ? await creditStatus(t, customerId, { salesmanId: salesman?.id }) : null;
    const breaches = creditViolations(status, credit, { lines: calc.lines, date });
    const blocking = breaches.filter((b) => getSettings().credit.mode === 'block' || b.code === 'discount');
    if (blocking.length && !(overrideReason && Auth.can('credit.override'))) {
      const err = new AppError(blocking.map((b) => b.msg).join(' '), 'CREDIT');
      err.violations = blocking;
      throw err;
    }
    const dueDays = creditDaysFor(customer);
    const dueDate = credit > 0.001 ? (isDate(input.dueDate) ? input.dueDate : dueDays > 0 ? addDays(date, dueDays) : '') : '';

    const acc = await paymentAccount(t, input.paymentAccountId);
    let order = null;
    const orderId = input.orderId || existing?.orderId || '';
    if (orderId) {
      order = await t.get('orders', orderId);
      if (order && order.status === 'invoiced' && order.saleId !== id) throw new AppError(`Order ${order.number} has already been invoiced.`);
    }
    const number = existing?.number || await nextNumber(t, 'sale');
    const now = nowISO();
    const delivery = input.delivery || existing?.delivery || { status: 'pending' };
    const doc = {
      id, number, date, createdAt: existing?.createdAt || now, updatedAt: now,
      customerId, customerName: customer?.name || 'Counter Sale', itemCount: calc.lines.length, qtyTotal: calc.qtyTotal, bonusTotal: calc.bonusTotal,
      gross: calc.gross, lineDiscount: calc.lineDiscount, subtotal: calc.subtotal, discount: calc.discount, taxRate: calc.taxRate, tax: calc.tax, advRate: calc.advRate, advTax: calc.advTax, total: calc.total,
      tendered, paid, change: round2(Math.max(0, tendered - calc.total)), balance: credit,
      paymentAccountId: acc.id, paymentAccountName: acc.name,
      paymentType: paid >= calc.total ? 'paid' : paid > 0 ? 'partial' : 'credit', dueDate,
      salesmanId: salesman?.id || '', salesmanName: salesman?.name || '', areaId: area?.id || '', areaName: area?.name || '',
      orderId: order?.id || '', orderNo: order?.number || '', delivery,
      ...(breaches.length ? { creditBreaches: breaches.map((b) => b.msg), overrideReason, overrideBy: overrideReason ? Auth.user()?.name || '' : '' } : {}),
      status: 'completed', note: clean(input.note, 500), edited: editing || !!existing?.edited, ...stamp(),
      ...(rx.patient || rx.doctor || rx.rxNo ? { rx } : {}), hasControlled,
    };
    await t.put('sales', doc);
    const minShelf = num(getSettings().minShelfDays);
    let i = 0;
    for (const l of calc.lines) {
      const p = await t.get('products', l.productId);
      if (!p) throw new AppError('A product in the invoice no longer exists.');
      if (!p.active && !editing) throw new AppError(`"${p.name}" is inactive.`);
      const factor = factorOf(l); const baseQty = round3(l.qty * factor); const bonusBase = round3(l.bonus * factor);
      const alloc = await allocate(t, p, round3(baseQty + bonusBase), { batchId: l.batchId || null, date: doc.date, minExpiry: minShelf > 0 && customerId ? addDays(date, minShelf) : '' });
      const batches = splitFree(alloc.map((a) => batchRef(a.batch, a.qty, p)), bonusBase);
      const costTotal = batches.length ? costOf(batches) : round2((p.purchasePrice || 0) * (baseQty + bonusBase));
      // cost is per charged document unit, so qty × cost = cost of everything supplied (bonus included).
      const item = { id: uuid(), saleId: id, saleNo: number, date: doc.date, line: i++, productId: p.id, name: p.name, sku: p.sku || '', company: p.company || '',
        unit: clean(l.unit, 20) || p.unit || '', factor, baseQty, bonusBase, generic: p.activeIngredient || '', schedule: p.schedule || 'otc',
        qty: l.qty, bonus: l.bonus, rate: l.rate, mrp: round2(factor > 1 && factor === Number(p.packQty) && p.packPrice ? p.packPrice : (p.salePrice || 0) * factor),
        discPct: l.discPct, discount: l.discount, amount: l.amount, cost: round4(costTotal / l.qty), costTotal, batches, pickedBatchId: l.batchId || null,
        schemeId: l.schemeId || '', schemeName: clean(l.schemeName, 80) };
      await t.add('saleItems', item);
      for (const b of batches) await moveStock(t, ctx, { productId: p.id, qty: -b.qty, free: -(b.free || 0), type: 'sale', doc, cost: b.cost, batchId: b.batchId, lineId: item.id });
    }
    const net = round2(calc.total - calc.tax - calc.advTax);
    const C = customerId && partyAccount('customers', customerId);
    const income = [['sales', 0, net, 'Sale'], ['tax', 0, calc.tax, 'Sales tax'], ['adv_tax', 0, calc.advTax, 'Advance tax 236H']];
    await addEntries(t, doc, 'sale', customerId
      ? [[C, calc.total, 0, 'Sale invoice'], ...income, [acc.id, paid, 0, 'Received with invoice'], [C, 0, paid, 'Received with invoice']]
      : [[acc.id, calc.total, 0, 'Counter sale'], ...income]);
    if (order) await t.put('orders', { ...order, status: 'invoiced', saleId: id, saleNo: number, updatedAt: now });
    await audit(t, editing ? 'sale_edited' : 'sale_created', { number, total: calc.total, ...(breaches.length && overrideReason ? { creditOverride: overrideReason } : {}) });
    return doc;
  });
  await finish(ctx);
  return { doc: sale, duplicate: ctx.duplicate };
}

// ---------- PURCHASES ----------
const PUR_STORES = ['purchases', 'purchaseItems', 'products', 'batches', 'stockMoves', 'entries', 'meta', 'suppliers', 'accounts', 'purchaseReturns', 'auditLog'];

export async function savePurchase(input) {
  Auth.require('purchase.manage');
  const editing = !!input.editId;
  const id = input.editId || input.id;
  const calc = calcDoc(input.items, input.discount, input.taxRate);
  if (!calc.lines.length) throw new AppError('Add at least one product.');
  const supplierId = input.supplierId || null;
  const paid = round2(num(input.tendered));
  if (paid < 0 || paid > calc.total + 0.001) throw new AppError('Paid amount must be between 0 and the total.');
  if (!supplierId && paid < calc.total - 0.001) throw new AppError('Select a supplier for credit purchases, or pay the full amount.');
  const s = getSettings();
  const ctx = newCtx();

  const pur = await idb.write(PUR_STORES, async (t) => {
    const existing = await t.get('purchases', id);
    if (existing && !editing) { ctx.duplicate = true; return existing; }
    if (editing) {
      if (!existing) throw new AppError('Purchase not found.');
      if (existing.status === 'void') throw new AppError('A voided purchase cannot be edited.');
      if (await t.countByIndex('purchaseReturns', 'purchaseId', id)) throw new AppError('This purchase has returns and can no longer be edited.');
      await revertDoc(t, ctx, id);
      await t.deleteByIndex('purchaseItems', 'purchaseId', id);
    }
    let supplierName = 'Cash Purchase';
    if (supplierId) {
      const sp = await t.get('suppliers', supplierId);
      if (!sp) throw new AppError('Supplier not found.');
      supplierName = sp.name; ctx.parties.push(['suppliers', supplierId]);
    }
    const acc = await paymentAccount(t, input.paymentAccountId);
    const number = existing?.number || await nextNumber(t, 'purchase');
    const now = nowISO();
    const doc = {
      id, number, date: input.date || existing?.date || today(), createdAt: existing?.createdAt || now, updatedAt: now,
      supplierId, supplierName, refNo: clean(input.refNo, 60), itemCount: calc.lines.length, qtyTotal: calc.qtyTotal,
      bonusTotal: calc.bonusTotal, subtotal: calc.subtotal, discount: calc.discount, taxRate: calc.taxRate, tax: calc.tax, total: calc.total, paid, balance: round2(calc.total - paid),
      paymentAccountId: acc.id, paymentAccountName: acc.name, status: 'completed', note: clean(input.note, 500),
      edited: editing || !!existing?.edited, ...stamp(),
    };
    await t.put('purchases', doc);
    const factor = calc.subtotal > 0 ? calc.total / calc.subtotal : 1;
    let i = 0;
    for (const l of calc.lines) {
      const p = await t.get('products', l.productId);
      if (!p) throw new AppError('A product in this purchase no longer exists.');
      // unitCost: effective cost per document unit received (bonus goods lower it); baseCost: per single unit.
      const unitCost = round4((l.amount * factor) / (l.qty + l.bonus));
      const lf = factorOf(l); const baseQty = round3(l.qty * lf); const bonusBase = round3(l.bonus * lf); const baseCost = round4(unitCost / lf);
      const tracked = p.trackStock !== false;
      if (tracked && p.hasExpiry !== false && !l.expiry) throw new AppError(`Enter the expiry date for "${p.name}".`);
      const b = tracked ? await inboundBatch(t, p, { batchNo: l.batchNo, expiry: l.expiry, mfgDate: l.mfgDate, cost: baseCost, doc }) : null;
      const itemId = uuid();
      await t.add('purchaseItems', { id: itemId, purchaseId: id, purchaseNo: number, date: doc.date, line: i++, productId: p.id, name: p.name, sku: p.sku || '',
        unit: clean(l.unit, 20) || p.unit || '', factor: lf, baseQty, bonusBase, company: p.company || '',
        qty: l.qty, bonus: l.bonus, rate: l.rate, discPct: l.discPct, discount: l.discount, amount: l.amount, unitCost,
        batchId: b?.id || null, batchNo: b?.batchNo || '', expiry: b?.expiry || '', mfgDate: b?.mfgDate || '' });
      await moveStock(t, ctx, { productId: p.id, qty: round3(baseQty + bonusBase), free: bonusBase, type: 'purchase', doc, cost: baseCost, batchId: b?.id, lineId: itemId });
      if (s.updatePurchasePrice) {
        const p2 = await t.get('products', p.id);
        p2.purchasePrice = baseCost; p2.updatedAt = nowISO();
        await t.put('products', p2); ctx.touched.add(p.id);
      }
    }
    const S = supplierId && partyAccount('suppliers', supplierId);
    await addEntries(t, doc, 'purchase', supplierId ? [
      ['purchases', calc.total, 0, 'Purchase'], [S, 0, calc.total, 'Purchase'],
      [S, paid, 0, 'Payment made'], [acc.id, 0, paid, 'Payment made'],
    ] : [['purchases', calc.total, 0, 'Cash purchase'], [acc.id, 0, calc.total, 'Cash purchase']]);
    await audit(t, editing ? 'purchase_edited' : 'purchase_created', { number, total: calc.total });
    return doc;
  });
  await finish(ctx);
  return { doc: pur, duplicate: ctx.duplicate };
}

// ---------- RETURNS ----------
async function returnedQtyMap(t, store, fk, docId) {
  const map = {};
  for (const r of await t.getAllByIndex(store, fk, docId)) {
    if (r.status === 'void') continue;
    for (const it of r.items) {
      const m = map[it.lineId] || (map[it.lineId] = { qty: 0, bonus: 0 });
      m.qty = round3(m.qty + it.qty); m.bonus = round3(m.bonus + (it.bonus || 0));
    }
  }
  return map;
}

// Returnable lines of a sale/purchase: [{...item, returned, remaining, remainingBonus}]
export async function returnableLines(kind, docId) {
  const [itemStore, fk, retStore] = kind === 'sale' ? ['saleItems', 'saleId', 'saleReturns'] : ['purchaseItems', 'purchaseId', 'purchaseReturns'];
  return idb.read([itemStore, retStore], async (t) => {
    const items = (await t.getAllByIndex(itemStore, fk, docId)).sort((a, b) => a.line - b.line);
    const map = await returnedQtyMap(t, retStore, fk, docId);
    return items.map((it) => ({ ...it, returned: map[it.id]?.qty || 0, remaining: round3(it.qty - (map[it.id]?.qty || 0)), remainingBonus: round3((it.bonus || 0) - (map[it.id]?.bonus || 0)) }));
  });
}

export const RETURN_REASONS = ['Expired', 'Short expiry', 'Damaged / breakage', 'Wrong item supplied', 'Excess / not ordered', 'Slow moving', 'Recall', 'Undelivered', 'Other'];

export async function saveReturn(kind, input) {
  const isSale = kind === 'sale';
  Auth.require(isSale ? 'sale.return' : 'purchase.manage');
  const [docStore, itemStore, retStore, fk, partyStore, partyKey] = isSale
    ? ['sales', 'saleItems', 'saleReturns', 'saleId', 'customers', 'customerId']
    : ['purchases', 'purchaseItems', 'purchaseReturns', 'purchaseId', 'suppliers', 'supplierId'];
  const ctx = newCtx();
  const ret = await idb.write([docStore, itemStore, retStore, 'products', 'batches', 'stockMoves', 'entries', 'meta', 'accounts', 'auditLog'], async (t) => {
    const existing = await t.get(retStore, input.id);
    if (existing) { ctx.duplicate = true; return existing; }
    const src = await t.get(docStore, input.docId);
    if (!src || src.status === 'void') throw new AppError('Original document not found or voided.');
    const items = await t.getAllByIndex(itemStore, fk, src.id);
    const done = await returnedQtyMap(t, retStore, fk, src.id);
    // Quantity already returned per line and batch (sale returns go back into the batches they were sold from).
    const doneBatch = {};
    for (const r of await t.getAllByIndex(retStore, fk, src.id)) {
      if (r.status === 'void') continue;
      for (const it of r.items) for (const b of it.batches || []) { const k = it.lineId + '|' + b.batchId; doneBatch[k] = round3((doneBatch[k] || 0) + b.qty); }
    }
    const factor = src.subtotal > 0 ? src.total / src.subtotal : 1;
    const lines = [];
    for (const l of input.lines) {
      const qty = round3(num(l.qty)); const bonus = round3(num(l.bonus));
      if (qty < 0 || bonus < 0) throw new AppError('Return quantities cannot be negative.');
      if (!(qty > 0 || bonus > 0)) continue;
      const it = items.find((x) => x.id === l.lineId);
      if (!it) throw new AppError('Invalid return line.');
      const remaining = round3(it.qty - (done[it.id]?.qty || 0));
      const remainingBonus = round3((it.bonus || 0) - (done[it.id]?.bonus || 0));
      if (qty > remaining + EPS) throw new AppError(`Cannot return ${fmtQty(qty)} of "${it.name}" (max ${fmtQty(remaining)}).`);
      if (bonus > remainingBonus + EPS) throw new AppError(`Cannot return ${fmtQty(bonus)} bonus of "${it.name}" (max ${fmtQty(remainingBonus)}).`);
      const amount = round2(it.amount * factor * qty / it.qty);
      const p = await t.get('products', it.productId);
      // qty is in the line's unit (pack or single unit); batches and stock moves are in single units.
      const lf = factorOf(it); const baseQty = round3(qty * lf); const bonusBase = round3(bonus * lf); const units = round3(baseQty + bonusBase);
      const perUnit = isSale ? (it.costTotal ?? it.qty * it.cost) / (it.qty + (it.bonus || 0)) : it.unitCost;
      const costTotal = round2(perUnit * (qty + bonus)); const baseCost = round4(perUnit / lf);
      let batches = [];
      if (p && p.trackStock !== false) {
        if (isSale && it.batches?.length) {
          let left = units;
          for (const sb of [...it.batches].reverse()) {
            const take = round3(Math.min(left, sb.qty - (doneBatch[it.id + '|' + sb.batchId] || 0)));
            if (take > EPS) { batches.push({ batchId: sb.batchId, batchNo: sb.batchNo, expiry: sb.expiry, cost: sb.cost, qty: take }); left = round3(left - take); }
            if (left <= EPS) break;
          }
          if (left > EPS) batches.push({ batchId: openingBatchId(p.id), batchNo: 'OPENING', expiry: '', qty: left, cost: baseCost });
        } else {
          const b = (!isSale && it.batchId) ? await t.get('batches', it.batchId) : null;
          batches = [b ? batchRef(b, units, p) : { batchId: openingBatchId(p.id), batchNo: 'OPENING', expiry: '', qty: units, cost: baseCost }];
        }
        // Bonus goods going back are taken from the front of the (reversed) allocation, where they came from.
        let freeLeft = bonusBase;
        for (const b of batches) { const take = round3(Math.min(freeLeft, b.qty)); if (take > EPS) { b.free = take; freeLeft = round3(freeLeft - take); } }
      }
      lines.push({ lineId: it.id, productId: it.productId, name: it.name, company: it.company || '', unit: it.unit, factor: lf, baseQty, bonusBase, qty, bonus,
        rate: qty ? round2(amount / qty) : 0, amount, lineAmount: round2(it.amount * qty / it.qty), cost: qty ? round4(costTotal / qty) : 0, costTotal, baseCost, batches });
    }
    if (!lines.length) throw new AppError('Enter a quantity to return.');
    const total = round2(lines.reduce((s, l) => s + l.amount, 0));
    const share = (v) => (isSale && src.total > 0 ? round2(total * (v || 0) / src.total) : 0);
    const tax = share(src.tax); const advTax = share(src.advTax);
    const partyId = src[partyKey] || null;
    let refund = partyId ? round2(num(input.refund)) : total;
    if (refund < 0 || refund > total + 0.001) throw new AppError('Refund must be between 0 and the return total.');
    const acc = await paymentAccount(t, input.refundAccountId);
    const number = await nextNumber(t, isSale ? 'saleReturn' : 'purchaseReturn');
    const doc = {
      id: input.id, number, date: input.date || today(), createdAt: nowISO(), [fk]: src.id, docNo: src.number,
      [partyKey]: partyId, partyName: isSale ? src.customerName : src.supplierName, salesmanId: src.salesmanId || '', salesmanName: src.salesmanName || '',
      items: lines, total, tax, advTax, refund, refundAccountId: acc.id, refundAccountName: acc.name, reason: clean(input.reason, 60),
      status: 'completed', note: clean(input.note, 500), ...stamp(),
    };
    await t.add(retStore, doc);
    for (const l of lines) {
      const type = isSale ? 'sale_return' : 'purchase_return';
      const sign = isSale ? 1 : -1;
      if (!l.batches.length) { await moveStock(t, ctx, { productId: l.productId, qty: sign * round3(l.baseQty + l.bonusBase), free: sign * l.bonusBase, type, doc, cost: l.baseCost, lineId: l.lineId }); continue; }
      for (const b of l.batches) {
        if (b.batchId === openingBatchId(l.productId)) await ensureOpeningBatch(t, await t.get('products', l.productId));
        await moveStock(t, ctx, { productId: l.productId, qty: sign * b.qty, free: sign * (b.free || 0), type, doc, cost: isSale ? b.cost : l.baseCost, batchId: b.batchId, lineId: l.lineId, note: doc.reason });
      }
    }
    if (partyId) ctx.parties.push([partyStore, partyId]);
    if (isSale) {
      const C = partyId ? partyAccount('customers', partyId) : acc.id;
      await addEntries(t, doc, 'saleReturn', [
        ['sales_returns', round2(total - tax - advTax), 0, 'Sales return'], ['tax', tax, 0, 'Tax reversal'], ['adv_tax', advTax, 0, 'Advance tax reversal'],
        [C, 0, total, 'Sales return', partyId ? { against: src.id } : null],
        ...(partyId ? [[C, refund, 0, 'Refund paid'], [acc.id, 0, refund, 'Refund paid']] : []),
      ]);
    } else {
      const S = partyId ? partyAccount('suppliers', partyId) : acc.id;
      await addEntries(t, doc, 'purchaseReturn', [
        [S, total, 0, 'Purchase return'], ['purchase_returns', 0, total, 'Purchase return'],
        ...(partyId ? [[acc.id, refund, 0, 'Refund received'], [S, 0, refund, 'Refund received']] : []),
      ]);
    }
    await audit(t, isSale ? 'sale_return' : 'purchase_return', { number, total });
    return doc;
  });
  await finish(ctx);
  return { doc: ret, duplicate: ctx.duplicate };
}

// ---------- VOID ----------
const VOID_DEF = {
  sale: { store: 'sales', perm: 'sale.void', items: 'saleItems', fk: 'saleId', returns: 'saleReturns', party: ['customers', 'customerId'] },
  purchase: { store: 'purchases', perm: 'purchase.manage', items: 'purchaseItems', fk: 'purchaseId', returns: 'purchaseReturns', party: ['suppliers', 'supplierId'] },
  saleReturn: { store: 'saleReturns', perm: 'sale.void', party: ['customers', 'customerId'] },
  purchaseReturn: { store: 'purchaseReturns', perm: 'purchase.manage', party: ['suppliers', 'supplierId'] },
  voucher: { store: 'vouchers', perm: 'voucher.void' },
  adjustment: { store: 'adjustments', perm: 'stock.adjust' },
};

export async function voidDocument(kind, id, reason = '') {
  const def = VOID_DEF[kind];
  Auth.require(def.perm);
  const ctx = newCtx();
  const stores = [def.store, 'products', 'batches', 'stockMoves', 'entries', 'auditLog', ...(def.items ? [def.items, def.returns] : []), ...(kind === 'sale' ? ['orders'] : [])];
  const doc = await idb.write(stores, async (t) => {
    const d = await t.get(def.store, id);
    if (!d) throw new AppError('Document not found.');
    if (d.status === 'void') throw new AppError('Already voided.');
    if (def.returns) {
      const rets = (await t.getAllByIndex(def.returns, def.fk, id)).filter((r) => r.status !== 'void');
      if (rets.length) throw new AppError('Void the returns of this document first.');
    }
    await revertDoc(t, ctx, id);
    if (kind === 'sale' && d.orderId) {
      const o = await t.get('orders', d.orderId);
      if (o && o.saleId === id) await t.put('orders', { ...o, status: 'approved', saleId: '', saleNo: '', updatedAt: nowISO() });
    }
    if (def.items) {
      d.voidedItems = await t.getAllByIndex(def.items, def.fk, id);
      await t.deleteByIndex(def.items, def.fk, id);
    }
    Object.assign(d, { status: 'void', voidedAt: nowISO(), voidedBy: Auth.user()?.name || '', voidReason: clean(reason, 200), updatedAt: nowISO() });
    await t.put(def.store, d);
    if (def.party && d[def.party[1]]) ctx.parties.push([def.party[0], d[def.party[1]]]);
    if (kind === 'voucher') for (const a of [d.accountId, d.counterAccountId]) { const pa = parseAccount(a); if (pa.kind !== 'accounts') ctx.parties.push([pa.kind, pa.id]); }
    await audit(t, kind + '_voided', { number: d.number });
    return d;
  });
  await finish(ctx);
  return doc;
}

// ---------- VOUCHERS (receipts, payments, transfers) ----------
async function accountInfo(t, accId) {
  const pa = parseAccount(accId);
  const rec = await t.get(pa.kind, pa.id);
  if (!rec) return null;
  return { id: accId, name: rec.name, type: pa.type || rec.type, active: rec.active };
}

export async function saveVoucher(input) {
  const type = input.type;
  if (!['receipt', 'payment', 'transfer'].includes(type)) throw new AppError('Invalid voucher type.');
  Auth.require(type === 'receipt' ? 'voucher.create' : 'account.manage');
  const amount = round2(num(input.amount));
  if (!(amount > 0)) throw new AppError('Amount must be greater than zero.');
  if (!input.counterAccountId) throw new AppError(type === 'transfer' ? 'Select the destination account.' : 'Select who/what this is for.');
  if (input.counterAccountId === input.accountId) throw new AppError('The two accounts must be different.');
  const ctx = newCtx();
  const doc = await idb.write(['vouchers', 'entries', 'meta', 'accounts', 'customers', 'suppliers', 'salesmen', 'auditLog'], async (t) => {
    const existing = await t.get('vouchers', input.id);
    if (existing) { ctx.duplicate = true; return existing; }
    const acc = await paymentAccount(t, input.accountId);
    const counter = await accountInfo(t, input.counterAccountId);
    if (!counter || !counter.active) throw new AppError('The selected account/party does not exist or is inactive.');
    if (type === 'transfer' && !['cash', 'bank'].includes(counter.type)) throw new AppError('Transfers must be between cash/bank accounts.');
    // Bill-wise collection: the receipt may name the invoices it pays.
    const allocations = (type === 'receipt' && counter.type === 'customer' ? input.allocations || [] : [])
      .map((a) => ({ saleId: a.saleId, saleNo: clean(a.saleNo, 40), type: a.type || 'sale', amount: round2(num(a.amount)) })).filter((a) => a.saleId && a.amount > 0);
    const allocated = round2(allocations.reduce((s, a) => s + a.amount, 0));
    if (allocated > amount + 0.001) throw new AppError('Bill-wise amounts add up to more than the receipt.');
    const salesman = input.salesmanId ? await t.get('salesmen', input.salesmanId) : null;
    const number = await nextNumber(t, type);
    const d = {
      id: input.id, number, type, date: input.date || today(), createdAt: nowISO(), amount,
      accountId: acc.id, accountName: acc.name, counterAccountId: counter.id, counterName: counter.name, counterType: counter.type,
      method: clean(input.method, 40), note: clean(input.note, 500), status: 'completed', ...stamp(),
      ...(salesman ? { salesmanId: salesman.id, salesmanName: salesman.name } : {}), ...(allocations.length ? { allocations } : {}), ...(input.loadsheetId ? { loadsheetId: input.loadsheetId } : {}),
    };
    await t.add('vouchers', d);
    const memo = d.note || { receipt: 'Received', payment: 'Paid', transfer: 'Transfer' }[type];
    const credits = [...allocations.map((a) => [counter.id, 0, a.amount, `${memo} · ${a.saleNo}`, { against: a.saleId }]),
      [counter.id, 0, round2(amount - allocated), memo]];
    await addEntries(t, d, type, type === 'receipt'
      ? [[acc.id, amount, 0, memo], ...credits]
      : type === 'payment' ? [[counter.id, amount, 0, memo], [acc.id, 0, amount, memo]]
        : [[counter.id, amount, 0, memo], [acc.id, 0, amount, memo]]);
    const pa = parseAccount(counter.id);
    if (pa.kind !== 'accounts') ctx.parties.push([pa.kind, pa.id]);
    await audit(t, 'voucher_' + type, { number, amount });
    return d;
  });
  await finish(ctx);
  return { doc, duplicate: ctx.duplicate };
}

// ---------- MASTER DATA ----------
async function setOpening(t, txnId, accountId, debitAmount, date, label) {
  await t.deleteByIndex('entries', 'txnId', txnId);
  const amt = round2(debitAmount);
  if (!amt) return;
  const doc = { id: txnId, number: 'OPENING', date: date || today() };
  await addEntries(t, doc, 'opening', amt > 0 ? [[accountId, amt, 0, label], ['equity', 0, amt, label]] : [[accountId, 0, -amt, label], ['equity', -amt, 0, label]]);
}

export const PHARMACY_TYPES = ['Pharmacy', 'Medical store', 'Wholesaler', 'Hospital', 'Clinic', 'Doctor', 'Institution'];
// Distribution details kept on pharmacies (licence and tax numbers on companies too). Fields a caller does not send are kept.
function extraPartyFields(kind, data, old) {
  const out = {};
  const text = (k, max = 80) => { if (data[k] !== undefined) out[k] = clean(data[k], max); else if (!old) out[k] = ''; };
  const money = (k) => { if (data[k] !== undefined) { const v = round2(num(data[k])); if (v < 0) throw new AppError('Limits and discounts cannot be negative.'); out[k] = v; } else if (!old) out[k] = 0; };
  ['licenseNo', 'ntn'].forEach((k) => text(k));
  if (kind === 'suppliers') { text('companies', 300); return out; }
  ['ownerName', 'cnic', 'licenseExpiry', 'areaId', 'salesmanId', 'parentId', 'pharmacyClass', 'pharmacyType', 'location'].forEach((k) => text(k, 120));
  text('holdReason', 200);
  ['creditLimit', 'creditDays', 'groupLimit', 'discountPct'].forEach(money);
  if (out.discountPct > 100) throw new AppError('Discount % cannot exceed 100.');
  if (out.licenseExpiry && !isDate(out.licenseExpiry)) throw new AppError('Invalid licence expiry date.');
  if (data.taxStatus !== undefined || !old) out.taxStatus = data.taxStatus === 'filer' ? 'filer' : 'nonfiler';
  if (data.creditHold !== undefined || !old) out.creditHold = data.creditHold === true || data.creditHold === 'on';
  return out;
}

export async function saveParty(kind, data) {
  Auth.require(kind === 'customers' ? 'party.edit' : 'purchase.manage');
  const name = clean(data.name, 120);
  if (!name) throw new AppError('Name is required.');
  const email = clean(data.email, 120);
  if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw new AppError('Enter a valid email address.');
  const opening = round2(num(data.openingBalance));
  const id = data.id || uuid();
  const now = nowISO();
  const rec = await idb.write([kind, 'entries', 'auditLog'], async (t) => {
    const old = data.id ? await t.get(kind, id) : null;
    const r = { ...(old || { createdAt: now }), id, name, nameLc: lc(name), phone: clean(data.phone, 40), whatsapp: clean(data.whatsapp, 40), email, address: clean(data.address, 300),
      note: clean(data.note, 500), openingBalance: opening, openingDate: data.openingDate || old?.openingDate || today(), active: data.active === false ? 0 : 1, updatedAt: now,
      ...extraPartyFields(kind, data, old) };
    if (r.parentId) {
      if (r.parentId === id) throw new AppError('A pharmacy cannot be linked to itself.');
      const head = await t.get(kind, r.parentId);
      if (!head) throw new AppError('The head account no longer exists.');
      if (head.parentId) throw new AppError(`"${head.name}" is itself a branch. Link to the head account.`);
      if ((await t.getAll(kind)).some((c) => c.parentId === id)) throw new AppError('This account has branches of its own and cannot become a branch.');
    }
    await t.put(kind, r);
    const acc = partyAccount(kind, id);
    // Customers: opening = receivable (debit). Suppliers: opening = payable (credit).
    await setOpening(t, 'open:' + acc, acc, kind === 'customers' ? opening : -opening, r.openingDate, 'Opening balance');
    await audit(t, (old ? 'update_' : 'create_') + kind.slice(0, -1), { name });
    return r;
  });
  await Catalog.refreshParty(kind, id);
  document.dispatchEvent(new CustomEvent('data:changed'));
  return rec;
}

export async function deleteParty(kind, id) {
  Auth.require('party.delete');
  const acc = partyAccount(kind, id);
  const res = await idb.write([kind, 'entries', 'sales', 'purchases', 'orders', 'cheques', 'claims', 'auditLog'], async (t) => {
    const p = await t.get(kind, id);
    if (!p) throw new AppError('Not found.');
    if (kind === 'customers' && (await t.getAll(kind)).some((c) => c.parentId === id)) throw new AppError('Unlink the branches of this account first.');
    const used = (await t.getAllByIndex('entries', 'accountId', acc)).some((e) => e.refType !== 'opening')
      || (await t.countByIndex(kind === 'customers' ? 'sales' : 'purchases', kind === 'customers' ? 'customerId' : 'supplierId', id)) > 0
      || (await t.countByIndex(kind === 'customers' ? 'orders' : 'claims', kind === 'customers' ? 'customerId' : 'supplierId', id)) > 0;
    if (used) {
      p.active = 0; p.updatedAt = nowISO(); await t.put(kind, p);
      await audit(t, 'deactivate_' + kind.slice(0, -1), { name: p.name });
      return 'deactivated';
    }
    await t.deleteByIndex('entries', 'txnId', 'open:' + acc);
    await t.delete(kind, id);
    await audit(t, 'delete_' + kind.slice(0, -1), { name: p.name });
    return 'deleted';
  });
  await Catalog.refreshParty(kind, id);
  document.dispatchEvent(new CustomEvent('data:changed'));
  return res;
}

export async function saveAccount(data) {
  Auth.require('account.manage');
  const id = data.id || uuid();
  const now = nowISO();
  const rec = await idb.write(['accounts', 'entries', 'auditLog'], async (t) => {
    const old = data.id ? await t.get('accounts', id) : null;
    const type = old?.system ? old.type : data.type;
    if (!ACCOUNT_TYPES[type]) throw new AppError('Select an account type.');
    const name = old?.system ? old.name : clean(data.name, 80);
    if (!name) throw new AppError('Account name is required.');
    const opening = round2(num(data.openingBalance));
    const r = { ...(old || { createdAt: now, system: false }), id, name, type, note: clean(data.note, 300), openingBalance: opening,
      openingDate: data.openingDate || old?.openingDate || today(), active: old?.system ? 1 : (data.active === false ? 0 : 1), updatedAt: now };
    await t.put('accounts', r);
    if (!['income', 'expense'].includes(type) && id !== 'equity') {
      await setOpening(t, 'open:' + id, id, isDebitNormal(type) ? opening : -opening, r.openingDate, 'Opening balance');
    }
    await audit(t, old ? 'update_account' : 'create_account', { name });
    return r;
  });
  document.dispatchEvent(new CustomEvent('data:changed'));
  return rec;
}

export async function deleteAccount(id) {
  Auth.require('account.manage');
  return idb.write(['accounts', 'entries', 'auditLog'], async (t) => {
    const a = await t.get('accounts', id);
    if (!a) throw new AppError('Account not found.');
    if (a.system) throw new AppError('System accounts cannot be deleted.');
    if (a.salesmanId) throw new AppError('This is a salesman cash account. Manage it from the Salesmen screen.');
    const used = (await t.getAllByIndex('entries', 'accountId', id)).some((e) => e.refType !== 'opening');
    if (used) { a.active = 0; a.updatedAt = nowISO(); await t.put('accounts', a); await audit(t, 'deactivate_account', { name: a.name }); return 'deactivated'; }
    await t.deleteByIndex('entries', 'txnId', 'open:' + id);
    await t.delete('accounts', id);
    await audit(t, 'delete_account', { name: a.name });
    return 'deleted';
  });
}

export async function saveCategory(data) {
  Auth.require('product.edit');
  const name = clean(data.name, 80);
  if (!name) throw new AppError('Category name is required.');
  const id = data.id || uuid();
  await idb.write(['categories'], async (t) => {
    const dup = (await t.getAllByIndex('categories', 'nameLc', lc(name))).find((c) => c.id !== id);
    if (dup) throw new AppError('A category with this name already exists.');
    const old = data.id ? await t.get('categories', id) : null;
    await t.put('categories', { ...(old || { createdAt: nowISO() }), id, name, nameLc: lc(name), updatedAt: nowISO() });
  });
  await Catalog.refreshCategories();
  return id;
}
export async function deleteCategory(id) {
  Auth.require('product.edit');
  await idb.write(['categories', 'products'], async (t) => {
    if (await t.countByIndex('products', 'categoryId', id)) throw new AppError('This category is used by products. Reassign them first.');
    await t.delete('categories', id);
  });
  await Catalog.refreshCategories();
}

export async function saveProduct(data) {
  Auth.require('product.edit');
  const name = clean(data.name, 150);
  if (!name) throw new AppError('Product name is required.');
  const id = data.id || uuid();
  const sku = clean(data.sku, 60); const barcode = clean(data.barcode, 60);
  const salePrice = round4(num(data.salePrice)); const purchasePrice = round4(num(data.purchasePrice));
  const tradePackPrice = round2(num(data.tradePackPrice));
  const wholesalePrice = round4(num(data.wholesalePrice) || (tradePackPrice && num(data.packQty) > 1 ? tradePackPrice / num(data.packQty) : 0));
  const packPrice = round2(num(data.packPrice));
  if (salePrice < 0 || purchasePrice < 0 || wholesalePrice < 0 || packPrice < 0 || tradePackPrice < 0) throw new AppError('Prices cannot be negative.');
  const packQty = round3(num(data.packQty)) || 1;
  if (packQty < 1) throw new AppError('Units per pack must be 1 or more.');
  const schedule = SCHEDULES[data.schedule] ? data.schedule : 'otc';
  const openingStock = round3(num(data.openingStock));
  const openingExpiry = data.openingExpiry || '';
  if (openingExpiry && !isDate(openingExpiry)) throw new AppError('Invalid opening stock expiry date.');
  const ctx = newCtx();
  const rec = await idb.write(['products', 'batches', 'stockMoves', 'auditLog'], async (t) => {
    if (barcode) {
      const dup = (await t.getAllByIndex('products', 'barcode', barcode)).find((p) => p.id !== id);
      if (dup) throw new AppError(`Barcode already used by "${dup.name}".`);
    }
    if (sku) {
      const dup = (await t.getAllByIndex('products', 'sku', sku)).find((p) => p.id !== id);
      if (dup) throw new AppError(`SKU already used by "${dup.name}".`);
    }
    const old = data.id ? await t.get('products', id) : null;
    if (data.id && !old) throw new AppError('Product not found.');
    const now = nowISO();
    const trackStock = data.trackStock !== false;
    const p = { ...(old || { createdAt: now, stock: 0 }), id, name, nameLc: lc(name), sku, barcode, categoryId: data.categoryId || '', unit: clean(data.unit, 20) || 'pcs',
      purchasePrice, salePrice, wholesalePrice, minStock: round3(num(data.minStock)), openingStock: trackStock ? openingStock : 0, trackStock,
      hasExpiry: trackStock && data.hasExpiry !== false, company: clean(data.company, 80), activeIngredient: clean(data.activeIngredient, 150),
      strength: clean(data.strength, 40), packSize: clean(data.packSize ?? old?.packSize, 40), regNo: clean(data.regNo, 60), rack: clean(data.rack, 30),
      packQty, packUnit: packQty > 1 ? (clean(data.packUnit, 20) || 'pack') : '', packPrice: packQty > 1 ? packPrice : 0, schedule,
      tradePackPrice: packQty > 1 ? tradePackPrice : 0, coldChain: data.coldChain === true || data.coldChain === 'on',
      image: data.image === undefined ? (old?.image || '') : data.image, active: data.active === false ? 0 : 1, updatedAt: now };
    const openRef = 'open:' + id;
    const [openMove] = await t.getAllByIndex('stockMoves', 'refId', openRef);
    const newOpening = trackStock ? openingStock : 0;
    const delta = round3(newOpening - (openMove?.qty || 0));
    p.stock = round3((p.stock || 0) + delta);
    await t.put('products', p);
    let ob = await t.get('batches', openingBatchId(id));
    if (newOpening || ob) {
      ob = ob || openingBatch(p, now);
      const no = clean(data.openingBatchNo, 40) || ob.batchNo || 'OPENING';
      Object.assign(ob, { batchNo: no, batchNoLc: lc(no), expiry: data.openingExpiry === undefined ? ob.expiry : openingExpiry,
        cost: purchasePrice || ob.cost, qty: round3((ob.qty || 0) + delta), updatedAt: now });
      await t.put('batches', ob);
    }
    if (openMove) await t.delete('stockMoves', openMove.id);
    if (newOpening) {
      await t.add('stockMoves', { id: uuid(), productId: id, batchId: openingBatchId(id), date: openMove?.date || today(), qty: newOpening, type: 'opening', refId: openRef, refNo: 'OPENING', cost: purchasePrice, note: 'Opening stock', createdAt: now });
    }
    ctx.touched.add(id);
    await audit(t, old ? 'update_product' : 'create_product', { name });
    return p;
  });
  await finish(ctx);
  return rec;
}

export async function deleteProduct(id) {
  Auth.require('product.delete');
  const ctx = newCtx();
  const res = await idb.write(['products', 'batches', 'stockMoves', 'saleItems', 'purchaseItems', 'schemes', 'auditLog'], async (t) => {
    const p = await t.get('products', id);
    if (!p) throw new AppError('Product not found.');
    const moves = await t.getAllByIndex('stockMoves', 'productId', id);
    const used = moves.some((m) => m.type !== 'opening') || await t.countByIndex('saleItems', 'productId', id) || await t.countByIndex('purchaseItems', 'productId', id);
    ctx.touched.add(id);
    if (used) { p.active = 0; p.updatedAt = nowISO(); await t.put('products', p); await audit(t, 'deactivate_product', { name: p.name }); return 'deactivated'; }
    for (const m of moves) await t.delete('stockMoves', m.id);
    await t.deleteByIndex('batches', 'productId', id);
    await t.deleteByIndex('schemes', 'productId', id);
    await t.delete('products', id);
    await audit(t, 'delete_product', { name: p.name });
    return 'deleted';
  });
  await finish(ctx);
  return res;
}

// ---------- STOCK ADJUSTMENTS ----------
export async function saveAdjustment(input) {
  Auth.require('stock.adjust');
  const lines = (input.lines || []).map((l) => ({ ...l, qty: round3(num(l.qty)) })).filter((l) => l.qty !== 0);
  if (!lines.length) throw new AppError('Add at least one product with a non-zero quantity change.');
  const ctx = newCtx();
  const doc = await idb.write(['adjustments', 'products', 'batches', 'stockMoves', 'meta', 'auditLog'], async (t) => {
    const existing = await t.get('adjustments', input.id);
    if (existing) { ctx.duplicate = true; return existing; }
    const number = await nextNumber(t, 'adjustment');
    const d = { id: input.id, number, date: input.date || today(), createdAt: nowISO(), reason: clean(input.reason, 60) || 'Adjustment', note: clean(input.note, 500), items: [], status: 'completed', ...stamp() };
    for (const l of lines) {
      const p = await t.get('products', l.productId);
      if (!p) throw new AppError('Product not found.');
      if (p.trackStock === false) throw new AppError(`"${p.name}" does not track stock.`);
      // Stock out: the chosen batch, else FEFO (expired stock included, e.g. write-offs). Stock in: chosen, new or opening batch.
      const parts = l.qty < 0
        ? (await allocate(t, p, -l.qty, { batchId: l.batchId || null, date: d.date, allowExpired: true })).map((a) => ({ batch: a.batch, qty: -a.qty }))
        : [{ batch: l.batchId ? await t.get('batches', l.batchId) : l.newBatch ? await inboundBatch(t, p, { ...l.newBatch, cost: p.purchasePrice, doc: d }) : await ensureOpeningBatch(t, p), qty: l.qty }];
      const item = { productId: p.id, name: p.name, unit: p.unit, qty: l.qty, before: p.stock, cost: p.purchasePrice || 0, batches: [] };
      for (const { batch, qty } of parts) {
        if (!batch || batch.productId !== p.id) throw new AppError(`Batch not found for "${p.name}".`);
        item.batches.push(batchRef(batch, qty, p));
        await moveStock(t, ctx, { productId: p.id, qty, type: 'adjust', doc: d, cost: batch.cost || p.purchasePrice, note: d.reason, batchId: batch.id });
      }
      if (item.batches.length) item.cost = round4(item.batches.reduce((s, b) => s + b.qty * b.cost, 0) / l.qty);
      d.items.push(item);
    }
    await t.add('adjustments', d);
    await audit(t, 'stock_adjustment', { number, lines: lines.length });
    return d;
  });
  await finish(ctx);
  return { doc, duplicate: ctx.duplicate };
}

// ---------- HELD SALES ----------
export const saveHold = (hold) => idb.write(['holds'], (t) => t.put('holds', { ...hold, createdAt: hold.createdAt || nowISO() }));
export const deleteHold = (id) => idb.write(['holds'], (t) => t.delete('holds', id));

// ---------- BALANCES & LEDGERS (always derived from entries) ----------
export async function allBalances() {
  const map = new Map();
  await idb.each('entries', null, null, (e) => {
    const b = map.get(e.accountId) || { debit: 0, credit: 0 };
    b.debit += e.debit; b.credit += e.credit; map.set(e.accountId, b);
  });
  for (const b of map.values()) { b.debit = round2(b.debit); b.credit = round2(b.credit); b.balance = round2(b.debit - b.credit); }
  return map;
}

export async function accountBalance(accountId, uptoDate = '9999-12-31') {
  const rows = await idb.getAllByIndex('entries', 'acctDate', IDBKeyRange.bound([accountId, ''], [accountId, uptoDate]));
  return round2(rows.reduce((s, e) => s + e.debit - e.credit, 0));
}

// Ledger rows with running balance (debit - credit).
export async function ledger(accountId, from, to) {
  const [before, rows] = await idb.read(['entries'], (t) => Promise.all([
    t.getAllByIndex('entries', 'acctDate', IDBKeyRange.bound([accountId, ''], [accountId, from], false, true)),
    t.getAllByIndex('entries', 'acctDate', IDBKeyRange.bound([accountId, from], [accountId, to])),
  ]));
  const opening = round2(before.reduce((s, e) => s + e.debit - e.credit, 0));
  rows.sort((a, b) => a.date.localeCompare(b.date) || a.createdAt.localeCompare(b.createdAt));
  let run = opening;
  for (const r of rows) { run = round2(run + r.debit - r.credit); r.running = run; }
  return { opening, rows, closing: run, debit: round2(rows.reduce((s, r) => s + r.debit, 0)), credit: round2(rows.reduce((s, r) => s + r.credit, 0)) };
}

// ---------- CREDIT AGING ----------
// Open pharmacy bills (see credit.ageEntries for how payments are applied).
// Returns Map(customerId → { balance, open:[{txnId, refNo, refType, date, dueDate, salesmanId, amount, days, overdueDays}], overdue, oldestDue }).
export async function customerAging(asOf = today()) {
  const byCust = new Map();
  await idb.each('entries', null, null, (e) => {
    if (!e.accountId.startsWith('C:') || e.date > asOf) return;
    const id = e.accountId.slice(2);
    if (!byCust.has(id)) byCust.set(id, []);
    byCust.get(id).push(e);
  });
  const sales = new Map((await idb.getAll('sales')).map((s) => [s.id, s]));
  const out = new Map();
  for (const [id, list] of byCust) out.set(id, ageEntries(list, { sales, creditDays: creditDaysFor(Catalog.party('customers', id)), asOf }));
  return out;
}

// ---------- MAINTENANCE ----------
export async function rebuildStock() {
  Auth.require('settings.manage');
  const fixed = [];
  const ctx = newCtx();
  await idb.write(['products', 'batches', 'stockMoves'], async (t) => {
    const n = await normalizeBatches(t);
    if (n) fixed.push({ name: `${n} batch record(s)`, was: '', now: 'recalculated' });
    const moves = await t.getAll('stockMoves');
    const sums = {};
    for (const m of moves) sums[m.productId] = round3((sums[m.productId] || 0) + m.qty);
    for (const p of await t.getAll('products')) {
      if (p.trackStock === false) continue;
      const s = sums[p.id] || 0;
      if (Math.abs((p.stock || 0) - s) > EPS) { fixed.push({ name: p.name, was: p.stock, now: s }); p.stock = s; await t.put('products', p); ctx.touched.add(p.id); }
    }
  });
  await finish(ctx);
  return fixed;
}

export async function integrityCheck() {
  const issues = [];
  const [entries, products, moves, batches] = await idb.read(['entries', 'products', 'stockMoves', 'batches'], (t) => Promise.all([t.getAll('entries'), t.getAll('products'), t.getAll('stockMoves'), t.getAll('batches')]));
  const byTxn = {};
  for (const e of entries) { const b = byTxn[e.txnId] || (byTxn[e.txnId] = { d: 0, c: 0, ref: e.refNo }); b.d += e.debit; b.c += e.credit; }
  for (const [txn, b] of Object.entries(byTxn)) if (Math.abs(b.d - b.c) > 0.009) issues.push(`Unbalanced ledger for ${b.ref || txn}: Dr ${round2(b.d)} / Cr ${round2(b.c)}`);
  const sums = {};
  for (const m of moves) sums[m.productId] = round3((sums[m.productId] || 0) + m.qty);
  for (const p of products) if (p.trackStock !== false && Math.abs((p.stock || 0) - (sums[p.id] || 0)) > EPS) issues.push(`Stock mismatch for "${p.name}": cached ${p.stock}, ledger ${sums[p.id] || 0}`);
  const bsums = {};
  for (const m of moves) { if (!m.batchId) { issues.push(`Stock movement ${m.refNo} has no batch`); continue; } bsums[m.batchId] = round3((bsums[m.batchId] || 0) + m.qty); }
  const pname = Object.fromEntries(products.map((p) => [p.id, p.name]));
  for (const b of batches) if (Math.abs((b.qty || 0) - (bsums[b.id] || 0)) > EPS) issues.push(`Batch mismatch for "${pname[b.productId] || b.productId}" batch ${b.batchNo}: cached ${b.qty}, ledger ${bsums[b.id] || 0}`);
  return { issues, checked: { entries: entries.length, products: products.length, stockMoves: moves.length, batches: batches.length } };
}
