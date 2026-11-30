// Command palette (Ctrl+K): jump to any screen, pharmacy, product, salesman or document.
import * as idb from '../db/idb.js';
import * as UI from './ui.js';
import { esc, debounce, lc, fmtNum } from './utils.js';
import * as Catalog from '../services/catalog.js';

const $ = window.jQuery;
let open = false;

const DOCS = [['sales', 'Invoice', 'receipt', 'customerName', (d) => `#/sales/${d.id}`], ['orders', 'Order', 'clipboard-check', 'customerName', (d) => `#/orders/${d.id}`],
  ['purchases', 'Purchase', 'bag', 'supplierName', (d) => `#/purchases/${d.id}`], ['vouchers', 'Voucher', 'cash-coin', 'counterName', (d) => `#/vouchers/${d.id}`]];

export async function openPalette(pages) {
  if (open) return;
  open = true;
  const m = UI.modal({ title: 'Search', scrollable: false, fullscreenMobile: false, body: '<input type="search" class="form-control pl-q" placeholder="Search pharmacies, products, invoice numbers, screens…" autocomplete="off"><div class="results"></div>' });
  m.$el.addClass('palette').find('.modal-header').addClass('d-none');
  m.$el.find('.modal-body').addClass('p-0');
  const docs = (await Promise.all(DOCS.map(async ([store, label, icon, party, href]) => (await idb.getAll(store)).map((d) => ({ title: d.number, sub: `${label} · ${d[party] || ''}`, right: fmtNum(d.total ?? d.amount), icon, href: href(d), at: d.createdAt }))))).flat()
    .sort((a, b) => b.at.localeCompare(a.at));
  let list = []; let sel = 0;
  const render = () => {
    const q = lc(m.$el.find('.pl-q').val());
    const terms = q.split(/\s+/).filter(Boolean);
    const match = (s) => terms.every((t) => lc(s).includes(t));
    const screens = pages.filter((p) => match(p.title)).map((p) => ({ title: p.title, sub: 'Screen', icon: p.icon, href: `#/${p.name}` }));
    list = !q ? screens.slice(0, 12) : [
      ...screens.slice(0, 4),
      ...Catalog.searchParties('customers', q, 6).map((c) => ({ title: c.name, sub: ['Pharmacy', Catalog.area(c.areaId)?.name, c.phone].filter(Boolean).join(' · '), icon: 'hospital', href: `#/customers/${c.id}` })),
      ...Catalog.searchProducts(q, { limit: 6 }).map((p) => ({ title: p.name, sub: ['Product', p.company, p.activeIngredient].filter(Boolean).join(' · '), icon: 'capsule', href: `#/stock/${p.id}` })),
      ...Catalog.searchParties('suppliers', q, 3).map((c) => ({ title: c.name, sub: 'Company', icon: 'building', href: `#/suppliers/${c.id}` })),
      ...Catalog.allSalesmen().filter((s) => match(`${s.name} ${s.phone}`)).slice(0, 3).map((s) => ({ title: s.name, sub: 'Salesman', icon: 'person-badge', href: `#/salesmen/${s.id}` })),
      ...docs.filter((d) => match(`${d.title} ${d.sub}`)).slice(0, 8),
    ];
    sel = 0;
    m.$el.find('.results').html(list.map((r, i) => `<a class="list-row ${i === 0 ? 'sel' : ''}" href="${esc(r.href)}" data-i="${i}"><div class="thumb"><i class="bi bi-${r.icon}"></i></div><div class="main"><div class="title">${esc(r.title)}</div><div class="sub">${esc(r.sub)}</div></div>${r.right ? `<div class="end money small">${esc(r.right)}</div>` : ''}</a>`).join('') || UI.emptyState('Nothing found', 'search'));
  };
  const go = (r) => { m.close(); if (r) location.hash = r.href; };
  m.$el.on('input', '.pl-q', debounce(render, 90));
  m.$el.on('keydown', '.pl-q', (e) => {
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      sel = Math.max(0, Math.min(list.length - 1, sel + (e.key === 'ArrowDown' ? 1 : -1)));
      m.$el.find('.results .list-row').removeClass('sel').eq(sel).addClass('sel')[0]?.scrollIntoView({ block: 'nearest' });
    } else if (e.key === 'Enter') { e.preventDefault(); go(list[sel]); }
  });
  m.$el.on('click', '.results a', () => m.close());
  m.$el.on('shown.bs.modal', () => m.$el.find('.pl-q').trigger('focus'));
  $(window).one('hashchange.palette', () => m.close());
  render();
  setTimeout(() => m.$el.find('.pl-q').trigger('focus'), 200);
  m.closed.then(() => { open = false; $(window).off('hashchange.palette'); });
}
