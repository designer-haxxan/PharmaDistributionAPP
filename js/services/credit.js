// Credit control: bill-wise aging and the checks run before goods leave on credit.
import { round2, num, addDays, daysBetween, today, fmtNum } from '../core/utils.js';
import { getSettings } from '../core/settings.js';

// Ledger entries of ONE customer account → open bills. Credits that name a bill (`against`, or the
// payment taken on the bill itself) are applied to it first; all other credits clear the oldest bills.
export function ageEntries(list, { sales = new Map(), creditDays = 0, asOf = today() } = {}) {
  const sorted = [...list].filter((e) => e.date <= asOf).sort((a, b) => a.date.localeCompare(b.date) || (a.createdAt || '').localeCompare(b.createdAt || ''));
  const charges = new Map();
  for (const e of sorted) {
    if (!e.debit) continue;
    const c = charges.get(e.txnId);
    if (c) { c.amount = round2(c.amount + e.debit); continue; }
    const s = sales.get(e.txnId);
    charges.set(e.txnId, { txnId: e.txnId, refNo: e.refNo, refType: e.refType, date: e.date, amount: e.debit,
      dueDate: s?.dueDate || (creditDays > 0 ? addDays(e.date, creditDays) : ''), salesmanId: s?.salesmanId || '' });
  }
  for (const c of charges.values()) { c.original = c.amount; c.left = c.amount; }
  let pool = 0;
  for (const e of sorted) {
    if (!e.credit) continue;
    let amt = e.credit;
    const target = charges.get(e.against || (e.refType === 'sale' ? e.txnId : ''));
    if (target) { const use = Math.min(amt, target.left); target.left = round2(target.left - use); amt = round2(amt - use); }
    pool = round2(pool + amt);
  }
  const open = [];
  for (const c of charges.values()) {
    const use = Math.min(pool, c.left); pool = round2(pool - use);
    const left = round2(c.left - use);
    if (left <= 0.004) continue;
    open.push({ ...c, amount: left, days: daysBetween(c.date, asOf), overdueDays: c.dueDate && c.dueDate < asOf ? daysBetween(c.dueDate, asOf) : 0 });
  }
  const balance = round2(open.reduce((s, c) => s + c.amount, 0) - pool);
  const od = open.filter((c) => c.overdueDays > 0);
  return { balance, open, overdue: round2(od.reduce((s, c) => s + c.amount, 0)), oldestDue: od[0]?.dueDate || '', maxOverdueDays: Math.max(0, ...od.map((c) => c.overdueDays)) };
}

export const creditDaysFor = (party) => num(party?.creditDays) || num(getSettings().creditDays);
export const PENDING_CHEQUE = new Set(['pending', 'deposited']);

const sumBalance = (entries, excludeTxn) => round2(entries.reduce((s, e) => s + (e.txnId === excludeTxn ? 0 : e.debit - e.credit), 0));

// Full credit picture of a pharmacy. `t` is a wrapped transaction over
// customers, entries, sales, cheques and salesmen.
export async function creditStatus(t, customerId, { excludeTxn = null, salesmanId = null, asOf = today() } = {}) {
  const party = await t.get('customers', customerId);
  if (!party) return null;
  const acc = (id) => t.getAllByIndex('entries', 'accountId', 'C:' + id);
  const list = (await acc(customerId)).filter((e) => e.txnId !== excludeTxn);
  const sales = new Map((await t.getAllByIndex('sales', 'customerId', customerId)).map((s) => [s.id, s]));
  const aging = ageEntries(list, { sales, creditDays: creditDaysFor(party), asOf: '9999-12-31' });
  // Overdue is measured against today even though future-dated entries are counted in the balance.
  const due = aging.open.filter((c) => c.dueDate && c.dueDate < asOf);
  const maxOverdueDays = Math.max(0, ...due.map((c) => daysBetween(c.dueDate, asOf)));
  const cheques = (await t.getAll('cheques')).filter((c) => PENDING_CHEQUE.has(c.status));
  const pdc = round2(cheques.filter((c) => c.customerId === customerId).reduce((s, c) => s + c.amount, 0));
  const st = { party, balance: sumBalance(list), overdue: round2(due.reduce((s, c) => s + c.amount, 0)), maxOverdueDays, pdc, openBills: aging.open, parent: null, groupBalance: 0, salesman: null, salesmanBalance: 0 };

  // Linked branches share the head account's group limit (sub-credit).
  const all = await t.getAll('customers');
  const headId = party.parentId || (all.some((c) => c.parentId === party.id) ? party.id : null);
  if (headId) {
    st.parent = all.find((c) => c.id === headId) || null;
    for (const c of all.filter((x) => x.id === headId || x.parentId === headId)) {
      st.groupBalance = round2(st.groupBalance + sumBalance(await acc(c.id), excludeTxn));
    }
  }
  // Each salesman may carry only so much credit across all assigned pharmacies.
  const smId = salesmanId || party.salesmanId;
  if (smId) {
    st.salesman = (await t.get('salesmen', smId)) || null;
    if (num(st.salesman?.creditLimit) > 0) {
      for (const c of all.filter((x) => x.salesmanId === smId)) st.salesmanBalance = round2(st.salesmanBalance + sumBalance(await acc(c.id), excludeTxn));
    }
  }
  const limit = num(party.creditLimit);
  const exposure = round2(st.balance + (getSettings().credit.includeCheques ? pdc : 0));
  st.limit = limit; st.exposure = exposure;
  st.available = limit > 0 ? round2(limit - exposure) : null;
  return st;
}

// Breaches caused by supplying `newCredit` more on credit. `lines` are checked for excess discount.
export function creditViolations(st, newCredit, { lines = [], date = today() } = {}) {
  const cfg = getSettings().credit;
  const out = [];
  const add = (code, msg) => out.push({ code, msg });
  const maxDisc = num(cfg.maxDiscPct);
  if (maxDisc > 0) {
    for (const l of lines) {
      const gross = l.qty * l.rate;
      const pct = gross ? ((l.discount || 0) / gross) * 100 : 0;
      if (pct > maxDisc + 0.001 && !(l.schemeId && !l.manual)) add('discount', `${l.name}: discount ${pct.toFixed(1)}% is above the allowed ${maxDisc}%.`);
    }
  }
  if (!st) return out;
  const p = st.party;
  if (cfg.licenseCheck && p.licenseExpiry && p.licenseExpiry < date) add('license', `Drug sale licence of ${p.name} expired on ${p.licenseExpiry}.`);
  if (newCredit <= 0.004) return out;
  if (p.creditHold) add('hold', `${p.name} is on credit hold${p.holdReason ? ': ' + p.holdReason : ''}.`);
  if (st.limit > 0 && st.exposure + newCredit > st.limit + 0.004) add('limit', `Credit limit ${fmtNum(st.limit)} exceeded: outstanding ${fmtNum(st.exposure)} + this bill ${fmtNum(newCredit)}.`);
  const groupLimit = num(st.parent?.groupLimit);
  if (groupLimit > 0 && st.groupBalance + newCredit > groupLimit + 0.004) add('group', `Group limit ${fmtNum(groupLimit)} of ${st.parent.name} exceeded (group outstanding ${fmtNum(st.groupBalance)}).`);
  if (num(cfg.overdueDays) > 0 && st.maxOverdueDays > num(cfg.overdueDays)) add('overdue', `${fmtNum(st.overdue)} is overdue, the oldest bill by ${st.maxOverdueDays} days (allowed ${cfg.overdueDays}).`);
  const smLimit = num(st.salesman?.creditLimit);
  if (smLimit > 0 && st.salesmanBalance + newCredit > smLimit + 0.004) add('salesman', `${st.salesman.name}'s market credit limit ${fmtNum(smLimit)} exceeded (already ${fmtNum(st.salesmanBalance)}).`);
  return out;
}

export const CREDIT_STORES = ['customers', 'entries', 'sales', 'cheques', 'salesmen'];
