// Distribution reports: field force, pharmacies, recovery, schemes, purchase planning and compliance.
import * as idb from '../db/idb.js';
import { today, round2, round3, daysBetween } from '../core/utils.js';
import { money } from '../core/views.js';
import * as Catalog from '../services/catalog.js';
import * as Posting from '../services/posting.js';
import * as Auth from '../services/auth.js';
import { salesmanPerformance, salesBy, collections, dailyTrend, salesVelocity, netValue } from '../services/analytics.js';
import { tradePrice, packOf } from '../services/pricing.js';
import { SALESMAN_ROLES, CHEQUE_STATUS, ORDER_STATUS } from '../services/distribution.js';
import { PRICE_LIST_REPORT } from './pricelist.js';

const live = (x) => x.filter((d) => d.status !== 'void');
const byDate = (store, from, to) => idb.getAllByIndex(store, 'date', IDBKeyRange.bound(from, to));
const sum = (arr, f) => round2(arr.reduce((s, x) => s + ((typeof f === 'function' ? f(x) : x[f]) || 0), 0));
const C = (label, type = 'text') => ({ label, type });
const col = (rows, i) => sum(rows, (r) => r[i]);
const areaName = (id) => Catalog.area(id)?.name || '';
const smName = (id) => Catalog.salesman(id)?.name || '';
const pharmacy = (id, name) => ({ v: Catalog.party('customers', id)?.name || name || id, href: `#/customers/${id}` });
const matches = (c, { salesman, area }) => (!salesman || c?.salesmanId === salesman) && (!area || c?.areaId === area);

export const DISTRIBUTION_REPORTS = {
  'price-list': PRICE_LIST_REPORT,
  dsr: {
    title: 'Daily sales report (DSR)', icon: 'calendar3', group: 'Sales', filters: ['range'],
    async run({ from, to }) {
      const [orders, sales] = await Promise.all([byDate('orders', from, to), byDate('sales', from, to)]);
      // "All" starts at the first invoice or order rather than at an arbitrary old date.
      const first = [...sales, ...orders].reduce((a, d) => (d.date < a ? d.date : a), to);
      const trend = await dailyTrend(from > first ? from : first, to);
      const rows = trend.map((d) => {
        const o = orders.filter((x) => x.date === d.date && x.status !== 'cancelled'); const s = live(sales).filter((x) => x.date === d.date);
        return [d.date, o.length, sum(o, 'total'), s.length, new Set(s.map((x) => x.customerId).filter(Boolean)).size, d.sales, d.recovery];
      }).filter((r) => r.slice(1).some(Boolean));
      return { summary: [['Net sales', money(col(rows, 5))], ['Recovery', money(col(rows, 6))], ['Order value', money(col(rows, 2))], ['Invoices', col(rows, 3)]],
        cols: [C('Date', 'date'), C('Orders', 'qty'), C('Order value', 'money'), C('Invoices', 'qty'), C('Pharmacies', 'qty'), C('Net sales', 'money'), C('Recovery', 'money')], rows,
        foot: ['Total', col(rows, 1), col(rows, 2), col(rows, 3), '', col(rows, 5), col(rows, 6)] };
    },
  },
  'salesman-performance': {
    title: 'Salesman targets & commission', icon: 'person-badge', group: 'Field force', filters: ['range'],
    async run({ from, to }) {
      const list = await salesmanPerformance(from, to);
      const rows = list.map((r) => [r.salesman ? { v: r.name, href: `#/salesmen/${r.id}` } : r.name, SALESMAN_ROLES[r.salesman?.role] || '', r.net, r.salesTarget, r.salesPct === null ? '' : `${Math.round(r.salesPct)}%`, r.recovery, r.recoveryTarget, r.recoveryPct === null ? '' : `${Math.round(r.recoveryPct)}%`, r.outstanding, r.cashInHand, r.commission]);
      return { summary: [['Net sales', money(col(rows, 2))], ['Recovery', money(col(rows, 5))], ['Commission', money(col(rows, 10))], ['Cash in hand', money(col(rows, 9))]],
        note: 'Net sales exclude taxes and are net of returns. Targets are monthly and scaled to the period. Commission = sales % × net sales + recovery % × recovery.',
        cols: [C('Salesman'), C('Role'), C('Net sales', 'money'), C('Sales target', 'money'), C('Achieved'), C('Recovery', 'money'), C('Recovery target', 'money'), C('Achieved'), C('Outstanding', 'money'), C('Cash in hand', 'money'), C('Commission', 'money')], rows,
        foot: ['Total', '', col(rows, 2), col(rows, 3), '', col(rows, 5), col(rows, 6), '', col(rows, 8), col(rows, 9), col(rows, 10)] };
    },
  },
  visits: {
    title: 'Visits & no-order reasons', icon: 'geo-alt', group: 'Field force', filters: ['range', 'salesman'],
    async run({ from, to, salesman }) {
      const list = (await byDate('visits', from, to)).filter((v) => !salesman || v.salesmanId === salesman).sort((a, b) => b.at.localeCompare(a.at));
      const reasons = {};
      for (const v of list) if (v.result === 'no_order') reasons[v.reason || 'Not given'] = (reasons[v.reason || 'Not given'] || 0) + 1;
      const top = Object.entries(reasons).sort((a, b) => b[1] - a[1])[0];
      return { summary: [['Visits', list.length], ['Productive', list.filter((v) => v.result !== 'no_order').length], ['No order', list.filter((v) => v.result === 'no_order').length], ['Top reason', top ? `${top[0]} (${top[1]})` : '—']],
        cols: [C('Date', 'date'), C('Salesman'), C('Pharmacy'), C('Result'), C('Reason / note'), C('Location')],
        rows: list.map((v) => [v.date, smName(v.salesmanId), pharmacy(v.customerId), { order: 'Order', collection: 'Collection', no_order: 'No order' }[v.result], [v.reason, v.note].filter(Boolean).join(' — '), v.lat ? { v: `${v.lat}, ${v.lng}`, href: `https://www.google.com/maps/search/?api=1&query=${v.lat},${v.lng}` } : '']) };
    },
  },
  'order-fill': {
    title: 'Orders & fill rate', icon: 'speedometer2', group: 'Field force', filters: ['range', 'salesman'],
    async run({ from, to, salesman }) {
      const list = (await byDate('orders', from, to)).filter((o) => !salesman || o.salesmanId === salesman).sort((a, b) => a.date.localeCompare(b.date));
      const rows = list.map((o) => {
        const ordered = o.items.reduce((s, l) => s + l.qty, 0);
        const short = (o.shortages || []).reduce((s, x) => s + x.ordered - x.supplied, 0);
        return [{ v: o.number, href: `#/orders/${o.id}` }, o.date, o.customerName, o.salesmanName, ORDER_STATUS[o.status]?.[0] || o.status, o.total, ordered, o.status === 'invoiced' ? round3(ordered - short) : '', o.status === 'invoiced' && ordered ? `${Math.round(((ordered - short) / ordered) * 100)}%` : '', (o.shortages || []).map((x) => x.name).join(', ')];
      });
      const done = rows.filter((r) => r[7] !== '');
      return { summary: [['Orders', rows.length], ['Order value', money(col(rows, 5))], ['Invoiced', done.length], ['Fill rate', col(done, 6) ? `${Math.round((col(done, 7) / col(done, 6)) * 100)}%` : '—']],
        cols: [C('Order'), C('Date', 'date'), C('Pharmacy'), C('Salesman'), C('Status'), C('Value', 'money'), C('Ordered qty', 'qty'), C('Supplied', 'qty'), C('Fill'), C('Short items')], rows };
    },
  },
  'pharmacy-sales': {
    title: 'Pharmacy-wise sales', icon: 'hospital', group: 'Sales', filters: ['range', 'salesman', 'area'],
    async run({ from, to, salesman, area }) {
      const list = (await salesBy(from, to, 'doc', (d) => (d.customerId ? { key: d.customerId, label: d.customerName } : { key: 'counter', label: 'Counter sale' })))
        .filter((x) => matches(Catalog.party('customers', x.key), { salesman, area }));
      const rows = list.map((x) => { const c = Catalog.party('customers', x.key); return [c ? pharmacy(x.key) : x.label, areaName(c?.areaId), smName(c?.salesmanId), x.count, x.amount, x.returns, x.net, x.discount]; });
      return { summary: [['Pharmacies', rows.length], ['Net sales', money(col(rows, 6))], ['Returns', money(col(rows, 5))], ['Discount given', money(col(rows, 7))]],
        cols: [C('Pharmacy'), C('Area'), C('Salesman'), C('Invoices', 'qty'), C('Sales', 'money'), C('Returns', 'money'), C('Net', 'money'), C('Discount', 'money')], rows,
        foot: ['Total', '', '', col(rows, 3), col(rows, 4), col(rows, 5), col(rows, 6), col(rows, 7)] };
    },
  },
  'area-sales': {
    title: 'Area-wise sales', icon: 'map', group: 'Sales', filters: ['range'],
    async run({ from, to }) {
      const list = await salesBy(from, to, 'doc', (d) => ({ key: d.areaId || 'none', label: d.areaName || 'No area' }));
      const aging = await Posting.customerAging();
      const rows = list.map((x) => { const cs = Catalog.allParties('customers').filter((c) => (c.areaId || 'none') === x.key); return [x.label, x.count, x.amount, x.returns, x.net, round2(cs.reduce((s, c) => s + (aging.get(c.id)?.balance || 0), 0))]; });
      return { summary: [['Areas', rows.length], ['Net sales', money(col(rows, 4))], ['Outstanding', money(col(rows, 5))]],
        cols: [C('Area'), C('Invoices', 'qty'), C('Sales', 'money'), C('Returns', 'money'), C('Net', 'money'), C('Outstanding now', 'money')], rows, foot: ['Total', col(rows, 1), col(rows, 2), col(rows, 3), col(rows, 4), col(rows, 5)] };
    },
  },
  'company-sales': {
    title: 'Company-wise sales', icon: 'building', group: 'Sales', filters: ['range'],
    async run({ from, to }) {
      const list = await salesBy(from, to, 'line', (i) => ({ key: i.company || 'Other', label: i.company || 'Other' }));
      const total = sum(list, 'net');
      const rows = list.map((x) => [x.label, x.qty, x.bonus, x.discount, x.net, total ? `${round2((x.net / total) * 100)}%` : '', x.cost, round2(x.net - x.cost)]);
      const profit = Auth.can('reports.profit');
      const cut = (r) => (profit ? r : r.slice(0, 6));
      return { summary: [['Companies', rows.length], ['Net amount', money(total)], ...(profit ? [['Gross profit', money(col(rows, 7))]] : [])],
        note: 'Quantities are single units. Amounts are line amounts (after item discount, before bill discount and tax).',
        cols: cut([C('Company'), C('Qty sold', 'qty'), C('Bonus', 'qty'), C('Discount', 'money'), C('Net amount', 'money'), C('Share'), C('Cost', 'money'), C('Profit', 'money')]), rows: rows.map(cut),
        foot: cut(['Total', col(rows, 1), col(rows, 2), col(rows, 3), col(rows, 4), '', col(rows, 6), col(rows, 7)]) };
    },
  },
  'bonus-discount': {
    title: 'Bonus & discount given', icon: 'gift', group: 'Sales', filters: ['range'],
    async run({ from, to }) {
      const list = (await salesBy(from, to, 'line', (i) => ({ key: i.productId, label: i.name }))).filter((x) => x.bonus || x.discount);
      const rows = list.map((x) => { const p = Catalog.product(x.key); const bonusValue = p ? round2(tradePrice(p, 1) * x.bonus) : 0; const given = bonusValue + x.discount; return [{ v: x.label, href: `#/stock/${x.key}` }, p?.company || '', x.qty, x.bonus, bonusValue, x.discount, x.net, x.net + given ? `${round2((given / (x.net + given)) * 100)}%` : '']; });
      rows.sort((a, b) => b[4] + b[5] - a[4] - a[5]);
      return { summary: [['Bonus value (TP)', money(col(rows, 4))], ['Item discount', money(col(rows, 5))], ['Total given', money(col(rows, 4) + col(rows, 5))]],
        cols: [C('Product'), C('Company'), C('Qty sold', 'qty'), C('Bonus units', 'qty'), C('Bonus value', 'money'), C('Discount', 'money'), C('Net sales', 'money'), C('Effective give-away')], rows, foot: ['Total', '', col(rows, 2), col(rows, 3), col(rows, 4), col(rows, 5), col(rows, 6), ''] };
    },
  },
  'inactive-pharmacies': {
    title: 'Pharmacies not buying', icon: 'person-x', group: 'Field force', filters: ['salesman', 'area'],
    async run({ salesman, area }) {
      const sales = live(await idb.getAll('sales'));
      const last = new Map();
      for (const s of sales) if (s.customerId && (!last.get(s.customerId) || s.date > last.get(s.customerId))) last.set(s.customerId, s.date);
      const rows = Catalog.allParties('customers').filter((c) => c.active && matches(c, { salesman, area })).map((c) => ({ c, d: last.get(c.id) ? daysBetween(last.get(c.id), today()) : null }))
        .filter((x) => x.d === null || x.d >= 15).sort((a, b) => (b.d ?? 1e9) - (a.d ?? 1e9))
        .map(({ c, d }) => [pharmacy(c.id), areaName(c.areaId), smName(c.salesmanId), c.phone || '', last.get(c.id) || '', d === null ? 'Never' : d]);
      return { summary: [['Pharmacies', rows.length], ['Never billed', rows.filter((r) => r[5] === 'Never').length]], note: 'Active pharmacies with no invoice in the last 15 days — the list to chase on the next visit.',
        cols: [C('Pharmacy'), C('Area'), C('Salesman'), C('Phone'), C('Last invoice', 'date'), C('Days since', 'qty')], rows };
    },
  },
  recovery: {
    title: 'Recovery report', icon: 'cash-stack', group: 'Recovery', filters: ['range', 'salesman', 'area'],
    async run({ from, to, salesman, area }) {
      const list = (await collections(from, to)).filter((r) => (!salesman || r.salesmanId === salesman) && (!area || Catalog.party('customers', r.customerId)?.areaId === area));
      const rows = list.map((r) => [r.date, { v: r.refNo, href: r.href }, pharmacy(r.customerId, r.customerName), smName(r.salesmanId) || 'Office', r.mode, r.account || '', r.amount]);
      const mode = (m) => money(sum(list.filter((r) => r.mode === m), 'amount'));
      return { summary: [['Collected', money(col(rows, 6))], ['Cash receipts', mode('Receipt')], ['With invoices', mode('With invoice')], ['Cheques', mode('Cheque')]],
        cols: [C('Date', 'date'), C('Ref'), C('Pharmacy'), C('Salesman'), C('Mode'), C('Account / bank'), C('Amount', 'money')], rows, foot: ['Total', '', '', '', '', '', col(rows, 6)] };
    },
  },
  'bill-outstanding': {
    title: 'Bill-wise outstanding', icon: 'receipt-cutoff', group: 'Recovery', filters: ['asof', 'salesman', 'area'],
    async run({ date, salesman, area }) {
      const aging = await Posting.customerAging(date);
      const rows = [];
      for (const [id, a] of aging) {
        const c = Catalog.party('customers', id);
        if (!c || !matches(c, { salesman, area })) continue;
        for (const o of a.open) rows.push([pharmacy(id), areaName(c.areaId), smName(c.salesmanId), o.refType === 'sale' ? { v: o.refNo, href: `#/sales/${o.txnId}` } : o.refNo || 'Opening', o.date, o.dueDate, o.days, o.overdueDays, o.amount]);
      }
      rows.sort((a, b) => b[7] - a[7] || b[6] - a[6]);
      return { summary: [['Bills', rows.length], ['Outstanding', money(col(rows, 8))], ['Overdue', money(sum(rows.filter((r) => r[7] > 0), (r) => r[8]))]],
        cols: [C('Pharmacy'), C('Area'), C('Salesman'), C('Bill'), C('Date', 'date'), C('Due', 'date'), C('Age', 'qty'), C('Days late', 'qty'), C('Amount', 'money')], rows, foot: ['Total', '', '', '', '', '', '', '', col(rows, 8)] };
    },
  },
  cheques: {
    title: 'Cheque register (PDC)', icon: 'bank', group: 'Recovery', filters: ['range', 'salesman'],
    async run({ from, to, salesman }) {
      const list = (await byDate('cheques', from, to)).filter((c) => !salesman || c.salesmanId === salesman).sort((a, b) => a.chequeDate.localeCompare(b.chequeDate));
      const rows = list.map((c) => [{ v: c.number, href: `#/recovery/cheque/${c.id}` }, c.date, c.chequeDate, c.chequeNo, c.bank, pharmacy(c.customerId, c.customerName), c.salesmanName || '', CHEQUE_STATUS[c.status]?.[0] || c.status, c.amount]);
      const st = (...s) => money(sum(list.filter((c) => s.includes(c.status)), 'amount'));
      return { summary: [['Uncleared', st('pending', 'deposited')], ['Cleared', st('cleared')], ['Bounced', st('bounced')]], note: 'Filtered by the date the cheque was received.',
        cols: [C('No'), C('Received', 'date'), C('Cheque date', 'date'), C('Cheque no'), C('Bank'), C('Pharmacy'), C('Salesman'), C('Status'), C('Amount', 'money')], rows, foot: ['Total', '', '', '', '', '', '', '', col(rows, 8)] };
    },
  },
  'credit-overrides': {
    title: 'Credit rule overrides', icon: 'shield-exclamation', group: 'Recovery', filters: ['range'],
    async run({ from, to }) {
      const list = live(await byDate('sales', from, to)).filter((s) => s.creditBreaches?.length);
      return { summary: [['Invoices', list.length], ['Value', money(sum(list, 'total'))]], note: 'Invoices saved although a credit rule was broken, with who approved it.',
        cols: [C('Date', 'date'), C('Invoice'), C('Pharmacy'), C('Amount', 'money'), C('Rules broken'), C('Approved by'), C('Reason')],
        rows: list.map((s) => [s.date, { v: s.number, href: `#/sales/${s.id}` }, pharmacy(s.customerId, s.customerName), s.total, s.creditBreaches.join(' '), s.overrideBy || '', s.overrideReason || '']) };
    },
  },
  planner: {
    title: 'Purchase planner', icon: 'cart-check', group: 'Inventory', filters: ['velocity'],
    async run({ days = 30, cover = 30 }) {
      const list = (await salesVelocity(Number(days), Number(cover))).filter((x) => x.orderPacks > 0)
        .sort((a, b) => (a.p.company || '~').localeCompare(b.p.company || '~') || (a.daysCover ?? 1e9) - (b.daysCover ?? 1e9));
      const rows = list.map((x) => [x.p.company || '—', { v: x.p.name, href: `#/stock/${x.p.id}` }, x.sold, x.perDay, x.stock, x.daysCover === null ? '—' : x.daysCover, `${x.orderPacks} ${packOf(x.p) > 1 ? x.p.packUnit || 'pack' : x.p.unit}`, round2(x.orderPacks * packOf(x.p) * (x.p.purchasePrice || 0))]);
      return { summary: [['Products to order', rows.length], ['Order value (cost)', money(col(rows, 7))], ['Out of stock', rows.filter((r) => r[4] <= 0).length], ['Companies', new Set(rows.map((r) => r[0])).size]],
        note: `Based on sales (with bonus, net of returns) in the last ${days} days. Suggested quantity covers ${cover} days of sales, and at least the product's minimum stock.`,
        cols: [C('Company'), C('Product'), C(`Sold ${days}d`, 'qty'), C('Per day', 'qty'), C('Saleable stock', 'qty'), C('Days cover'), C('Suggested order'), C('Value', 'money')], rows, foot: ['Total', '', '', '', '', '', '', col(rows, 7)] };
    },
  },
  'non-moving': {
    title: 'Non-moving & slow stock', icon: 'snow2', group: 'Inventory', filters: ['velocity'],
    async run({ days = 90 }) {
      const list = (await salesVelocity(Number(days), 0)).filter((x) => x.p.stock > 0 && (x.daysCover === null || x.daysCover > Number(days)));
      const rows = list.map((x) => [x.p.company || '—', { v: x.p.name, href: `#/stock/${x.p.id}` }, x.p.stock, x.sold, x.daysCover === null ? 'No sales' : x.daysCover, Catalog.nearestExpiry(x.p.id), round2(x.p.stock * (x.p.purchasePrice || 0))]).sort((a, b) => b[6] - a[6]);
      return { summary: [['Products', rows.length], ['Money tied up (cost)', money(col(rows, 6))]], note: `Stock that will take longer than ${days} days to sell at the current speed, or has not sold at all.`,
        cols: [C('Company'), C('Product'), C('Stock', 'qty'), C(`Sold ${days}d`, 'qty'), C('Days cover'), C('Nearest expiry', 'date'), C('Value', 'money')], rows, foot: ['Total', '', '', '', '', '', col(rows, 6)] };
    },
  },
  tax: {
    title: 'Sales tax & advance tax', icon: 'percent', group: 'Accounts', filters: ['range'],
    async run({ from, to }) {
      const [sales, rets] = await Promise.all([byDate('sales', from, to), byDate('saleReturns', from, to)]);
      const row = (d, href, sign, name) => { const c = Catalog.party('customers', d.customerId); return [d.date, { v: d.number, href }, name, c?.ntn || c?.cnic || '', c ? (c.taxStatus === 'filer' ? 'Filer' : 'Non-filer') : '', sign * netValue(d), sign * (d.tax || 0), sign * (d.advTax || 0), sign * d.total]; };
      const rows = [...live(sales).filter((d) => d.tax || d.advTax).map((d) => row(d, `#/sales/${d.id}`, 1, d.customerName)),
        ...live(rets).filter((d) => d.tax || d.advTax).map((d) => row(d, `#/returns/sale/${d.id}`, -1, d.partyName))].sort((a, b) => a[0].localeCompare(b[0]));
      return { summary: [['Value excl. tax', money(col(rows, 5))], ['Sales tax', money(col(rows, 6))], ['Advance tax 236H', money(col(rows, 7))]], note: 'Invoices carrying tax, net of returns. Use it to prepare your returns and withholding statements.',
        cols: [C('Date', 'date'), C('Document'), C('Pharmacy'), C('NTN / CNIC'), C('Status'), C('Value', 'money'), C('Sales tax', 'money'), C('Advance tax', 'money'), C('Total', 'money')], rows, foot: ['Total', '', '', '', '', col(rows, 5), col(rows, 6), col(rows, 7), col(rows, 8)] };
    },
  },
  licences: {
    title: 'Pharmacy drug licences', icon: 'file-earmark-medical', group: 'Compliance', filters: [],
    async run() {
      const rows = Catalog.allParties('customers').filter((c) => c.active).map((c) => [pharmacy(c.id), areaName(c.areaId), c.licenseNo || '', c.licenseExpiry || '', c.licenseExpiry ? daysBetween(today(), c.licenseExpiry) : '', !c.licenseNo ? 'Missing' : !c.licenseExpiry ? 'No expiry date' : c.licenseExpiry < today() ? 'EXPIRED' : daysBetween(today(), c.licenseExpiry) <= 60 ? 'Ending soon' : 'Valid'])
        .sort((a, b) => (a[4] === '' ? -1e9 : a[4]) - (b[4] === '' ? -1e9 : b[4]));
      const n = (s) => rows.filter((r) => r[5] === s).length;
      return { summary: [['Expired', n('EXPIRED')], ['Ending in 60 days', n('Ending soon')], ['Missing', n('Missing')], ['Valid', n('Valid')]],
        cols: [C('Pharmacy'), C('Area'), C('Licence no'), C('Valid to', 'date'), C('Days left', 'qty'), C('Status')], rows };
    },
  },
};
