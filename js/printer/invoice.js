// A4 / A5 pharmaceutical sale invoice with batch, expiry, bonus, balances and drug warranty.
import * as idb from '../db/idb.js';
import { getSettings } from '../core/settings.js';
import { esc, fmtNum, fmtQty, fmtDate, round2 } from '../core/utils.js';
import * as Catalog from '../services/catalog.js';

const mmyy = (d) => (d ? `${d.slice(5, 7)}/${d.slice(2, 4)}` : '');
const ONES = ['', 'One', 'Two', 'Three', 'Four', 'Five', 'Six', 'Seven', 'Eight', 'Nine', 'Ten', 'Eleven', 'Twelve', 'Thirteen', 'Fourteen', 'Fifteen', 'Sixteen', 'Seventeen', 'Eighteen', 'Nineteen'];
const TENS = ['', '', 'Twenty', 'Thirty', 'Forty', 'Fifty', 'Sixty', 'Seventy', 'Eighty', 'Ninety'];
const below1000 = (n) => [n >= 100 ? `${ONES[Math.floor(n / 100)]} Hundred` : '', n % 100 < 20 ? ONES[n % 100] : `${TENS[Math.floor((n % 100) / 10)]} ${ONES[n % 10]}`.trim()].filter(Boolean).join(' ');
// Amount in words, South Asian grouping (thousand, lac, crore).
export function inWords(amount) {
  let n = Math.floor(amount); const paisa = Math.round((amount - n) * 100);
  const parts = [];
  for (const [size, name] of [[10000000, 'Crore'], [100000, 'Lac'], [1000, 'Thousand']]) {
    if (n >= size) { const q = Math.floor(n / size); parts.push(`${q >= 1000 ? inWords(q).replace(/ only$/, '') : below1000(q)} ${name}`); n %= size; }
  }
  if (n) parts.push(below1000(n));
  return `${parts.join(' ') || 'Zero'}${paisa ? ` and ${paisa}/100` : ''} only`;
}

export async function invoiceHTML(doc) {
  const s = getSettings(); const b = s.business;
  const items = (doc.status === 'void' ? doc.voidedItems || [] : await idb.getAllByIndex('saleItems', 'saleId', doc.id)).sort((x, y) => x.line - y.line);
  const c = doc.customerId ? Catalog.party('customers', doc.customerId) : null;
  // Balance the pharmacy carried when this invoice was raised, so a reprint shows the same figures.
  let previous = null;
  if (c && s.invoice.showPreviousBalance) {
    const entries = await idb.getAllByIndex('entries', 'accountId', 'C:' + c.id);
    previous = round2(entries.filter((e) => e.txnId !== doc.id && (e.date < doc.date || (e.date === doc.date && e.createdAt < doc.createdAt))).reduce((a, e) => a + e.debit - e.credit, 0));
  }
  const showMrp = s.invoice.showMrp;
  const row = (l, v) => (v ? `<tr><td>${l}</td><td class="num">${v}</td></tr>` : '');
  return `<div class="invoice">
    <div class="inv-head">
      <div><h1>${esc(b.name)}</h1><div>${esc([b.address, b.city].filter(Boolean).join(', '))}</div><div>${b.phone ? 'Phone: ' + esc(b.phone) : ''}</div></div>
      <div class="inv-title"><div>${doc.status === 'void' ? 'VOID INVOICE' : 'SALE INVOICE'}</div>
        <div style="font-size:10px;font-weight:400">${[b.licenseNo && `Drug sale licence: ${esc(b.licenseNo)}`, b.licenseExpiry && `Valid to: ${fmtDate(b.licenseExpiry)}`, b.taxNo && `NTN: ${esc(b.taxNo)}`, b.strn && `STRN: ${esc(b.strn)}`].filter(Boolean).join('<br>')}</div></div>
    </div>
    <div class="inv-info">
      <table><tr><td><b>Customer</b></td><td><b>${esc(doc.customerName)}</b>${c?.ownerName ? ` (${esc(c.ownerName)})` : ''}</td></tr>
        ${c?.address ? `<tr><td>Address</td><td>${esc(c.address)}</td></tr>` : ''}${c?.phone ? `<tr><td>Phone</td><td>${esc(c.phone)}</td></tr>` : ''}
        ${c?.licenseNo ? `<tr><td>Drug licence</td><td>${esc(c.licenseNo)}${c.licenseExpiry ? ` (valid to ${fmtDate(c.licenseExpiry)})` : ''}</td></tr>` : ''}${c?.ntn || c?.cnic ? `<tr><td>NTN / CNIC</td><td>${esc(c.ntn || c.cnic)}</td></tr>` : ''}</table>
      <table><tr><td><b>Invoice no.</b></td><td><b>${esc(doc.number)}</b></td></tr><tr><td>Date</td><td>${fmtDate(doc.date)}</td></tr>
        ${doc.orderNo ? `<tr><td>Order</td><td>${esc(doc.orderNo)}</td></tr>` : ''}${doc.salesmanName ? `<tr><td>Salesman</td><td>${esc(doc.salesmanName)}</td></tr>` : ''}${doc.areaName ? `<tr><td>Area</td><td>${esc(doc.areaName)}</td></tr>` : ''}
        <tr><td>Terms</td><td>${doc.balance > 0.004 ? `Credit${doc.dueDate ? ', due ' + fmtDate(doc.dueDate) : ''}` : 'Cash'}</td></tr></table>
    </div>
    <table class="inv-items"><thead><tr><th>#</th><th>Product</th><th>Pack</th><th>Batch</th><th>Exp</th><th class="num">Qty</th><th class="num">Bonus</th>${showMrp ? '<th class="num">MRP</th>' : ''}<th class="num">TP / rate</th><th class="num">Disc%</th><th class="num">Discount</th><th class="num">Amount</th></tr></thead><tbody>
    ${items.map((i, n) => {
      const p = Catalog.product(i.productId);
      const pack = i.factor > 1 ? `${fmtQty(i.factor)}'s` : p?.packSize || i.unit || '';
      const bs = (i.batches || []).filter((x) => x.batchNo !== 'OPENING' || x.expiry);
      const pct = i.discPct || (i.discount ? round2((i.discount / (i.qty * i.rate)) * 100) : 0);
      return `<tr><td>${n + 1}</td><td>${esc(i.name)}${p?.company ? ` <small>· ${esc(p.company)}</small>` : ''}</td><td>${esc(pack)}</td><td>${bs.map((x) => esc(x.batchNo)).join('<br>')}</td><td>${bs.map((x) => mmyy(x.expiry)).join('<br>')}</td>
        <td class="num">${fmtQty(i.qty)}</td><td class="num">${i.bonus ? fmtQty(i.bonus) : ''}</td>${showMrp ? `<td class="num">${fmtNum(i.mrp || 0)}</td>` : ''}<td class="num">${fmtNum(i.rate)}</td><td class="num">${pct ? fmtQty(pct) : ''}</td><td class="num">${i.discount ? fmtNum(i.discount) : ''}</td><td class="num">${fmtNum(i.amount)}</td></tr>`;
    }).join('')}
    </tbody></table>
    <div class="inv-foot">
      <div><div><b>Amount in words:</b> ${esc(s.currency === 'Rs' ? 'Rupees ' : '')}${inWords(doc.total)}</div>
        <div>Items: ${items.length} · Quantity: ${fmtQty(items.reduce((a, i) => a + i.qty, 0))}${doc.bonusTotal ? ` · Bonus: ${fmtQty(doc.bonusTotal)}` : ''}</div>
        ${doc.note ? `<div>Note: ${esc(doc.note)}</div>` : ''}${b.footer ? `<div style="margin-top:4px">${esc(b.footer)}</div>` : ''}</div>
      <table class="inv-totals">
        <tr><td>Gross amount</td><td class="num">${fmtNum(doc.gross ?? doc.subtotal)}</td></tr>
        ${row('Item discount', doc.lineDiscount ? '−' + fmtNum(doc.lineDiscount) : '')}${row('Bill discount', doc.discount ? '−' + fmtNum(doc.discount) : '')}
        ${row(`Sales tax ${doc.taxRate}%`, doc.tax ? fmtNum(doc.tax) : '')}${row(`Advance tax 236H ${doc.advRate}%`, doc.advTax ? fmtNum(doc.advTax) : '')}
        <tr class="grand"><td>Net amount</td><td class="num">${fmtNum(doc.total)}</td></tr>
        ${row('Received', doc.paid ? fmtNum(doc.paid) : '')}
        ${previous !== null ? `<tr><td>Previous balance</td><td class="num">${fmtNum(previous)}</td></tr><tr><td><b>Total outstanding</b></td><td class="num"><b>${fmtNum(previous + (doc.status === 'void' ? 0 : doc.balance))}</b></td></tr>` : row('Balance', doc.balance ? fmtNum(doc.balance) : '')}
      </table>
    </div>
    ${s.invoice.warranty ? `<div class="warranty">${esc(s.invoice.warranty)}</div>` : ''}
    ${s.invoice.showSignatures !== false ? `<div class="signs"><div>Prepared by${doc.userName ? ` (${esc(doc.userName)})` : ''}</div><div>For ${esc(b.name)}<br>Warrantor signature &amp; stamp</div><div>Received by (signature &amp; stamp)</div></div>` : ''}
  </div>`;
}
