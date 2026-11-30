// Sample distribution data, created through the same posting functions the app uses, so stock, ledgers
// and balances are consistent. Only offered on an empty database. All names are fictitious.
import * as idb from '../db/idb.js';
import { uuid, round2, today, addDays, weekday, AppError } from '../core/utils.js';
import { getSettings, saveSettings } from '../core/settings.js';
import * as Auth from './auth.js';
import * as Catalog from './catalog.js';
import * as Posting from './posting.js';
import * as Dist from './distribution.js';
import { tradePrice, packOf, applySchemes } from './pricing.js';

const COMPANIES = ['Indus Pharma', 'Crescent Labs', 'Margalla Healthcare', 'Ravi Biotech'];
// name, generic, strength, company, unit, pack unit, units per pack, MRP per pack, category, min packs
const PRODUCTS = [
  ['Indacet 500', 'Paracetamol', '500 mg', 0, 'tablet', 'box', 200, 600, 1, 20],
  ['Indoxil 500', 'Amoxicillin', '500 mg', 0, 'capsule', 'box', 100, 1850, 2, 10],
  ['Indo-Zole 40', 'Omeprazole', '40 mg', 0, 'capsule', 'box', 14, 420, 2, 30],
  ['Indofen Syrup', 'Ibuprofen', '100 mg/5 ml', 0, 'bottle', 'pack', 1, 165, 3, 40],
  ['Crescef 400', 'Cefixime', '400 mg', 1, 'capsule', 'box', 5, 520, 2, 30],
  ['Cresvas 20', 'Rosuvastatin', '20 mg', 1, 'tablet', 'box', 10, 480, 1, 20],
  ['Cresglip 50', 'Sitagliptin', '50 mg', 1, 'tablet', 'box', 14, 690, 1, 15],
  ['Cresdol Inj', 'Diclofenac sodium', '75 mg/3 ml', 1, 'ampoule', 'box', 10, 350, 4, 20],
  ['Margacin 250', 'Ciprofloxacin', '250 mg', 2, 'tablet', 'box', 10, 290, 1, 20],
  ['Margalyte ORS', 'Oral rehydration salts', '20.5 g', 2, 'sachet', 'box', 20, 400, 8, 25],
  ['Margavit D3', 'Cholecalciferol', '200000 IU', 2, 'ampoule', 'pack', 1, 210, 4, 40],
  ['Margasol Drops', 'Xylometazoline', '0.05 %', 2, 'bottle', 'pack', 1, 95, 5, 30],
  ['Ravimont 10', 'Montelukast', '10 mg', 3, 'tablet', 'box', 14, 540, 1, 20],
  ['Raviderm Cream', 'Betamethasone + Neomycin', '15 g', 3, 'tube', 'pack', 1, 140, 6, 30],
  ['Ravinsulin 70/30', 'Human insulin', '100 IU/ml', 3, 'vial', 'pack', 1, 1150, 4, 15],
  ['Ravizole IV', 'Metronidazole', '500 mg/100 ml', 3, 'drip', 'carton', 24, 2880, 9, 5],
];
const SALESMEN = [
  ['Bilal Ahmed', 'booker', 200000, 160000, 1, 0.5], ['Usman Tariq', 'salesman', 140000, 130000, 1.2, 0.5], ['Kashif Mehmood', 'booker', 220000, 150000, 1, 0.5], ['Rashid Ali', 'delivery', 0, 0, 0, 0],
];
const AREAS = [['Saddar', 0, [1, 4]], ['Model Town', 0, [2, 5]], ['Cantt', 1, [3, 6]], ['Gulberg', 1, [1, 4]], ['Satellite Town', 2, [2, 5, 6]], ['Railway Road', 2, [0, 3]]];
const PHARMACIES = ['Al-Shifa Pharmacy', 'City Medicos', 'Bismillah Medical Store', 'Care Plus Pharmacy', 'New Punjab Medicos', 'Al-Noor Pharmacy', 'Health Point', 'Madina Medical Hall', 'Fazal Din Medicos', 'Rehman Pharmacy', 'Medix Pharmacy', 'Awami Medical Store',
  'Shaheen Medicos', 'Al-Madad Clinic Pharmacy', 'Green Cross Pharmacy', 'Hamza Medical Store', 'Iqra Pharmacy', 'Servaid Corner'];

// Repeatable pseudo-random numbers, so the sample looks the same every time.
function rng(seed) { let x = seed; return () => { x = (x * 1103515245 + 12345) % 2147483648; return x / 2147483648; }; }

export async function isEmpty() {
  const counts = await Promise.all(['products', 'customers', 'sales', 'salesmen'].map((s) => idb.count(s)));
  return counts.every((n) => n === 0);
}

export async function loadDemoData(progress = () => {}) {
  Auth.require('settings.manage');
  if (!await isEmpty()) throw new AppError('Sample data can only be loaded into an empty database.');
  const rand = rng(7);
  const int = (a, b) => a + Math.floor(rand() * (b - a + 1));
  const pick = (list) => list[int(0, list.length - 1)];
  const t = today();
  const day = (n) => addDays(t, -n);
  if (getSettings().business.name === 'My Pharma Distribution') saveSettings({ business: { name: 'Sample Pharma Distributors', address: '12 Circular Road', city: 'Lahore', phone: '042-3000000', licenseNo: 'DSL-SAMPLE-001', licenseExpiry: addDays(t, 400), taxNo: '0000000-0' } });

  progress('Companies and products…');
  const suppliers = [];
  for (const name of COMPANIES) suppliers.push(await Posting.saveParty('suppliers', { name, phone: `042-35${int(100000, 999999)}`, companies: name }));
  const cats = Catalog.allCategories();
  const catByIndex = (i) => cats.find((c) => c.id === `cat-${i}`)?.id || '';
  const products = [];
  for (let i = 0; i < PRODUCTS.length; i++) {
    const [name, generic, strength, co, unit, packUnit, packQty, mrp, cat, min] = PRODUCTS[i];
    const tp = round2(mrp * 0.85);
    products.push(await Posting.saveProduct({ name, activeIngredient: generic, strength, company: COMPANIES[co], unit, packUnit, packQty, packPrice: packQty > 1 ? mrp : 0, salePrice: mrp / packQty,
      tradePackPrice: packQty > 1 ? tp : 0, wholesalePrice: tp / packQty, purchasePrice: (tp * 0.92) / packQty, categoryId: catByIndex(cat), minStock: min * packQty, rack: `${'ABCD'[co]}${int(1, 9)}`,
      sku: `P${String(i + 1).padStart(3, '0')}`, coldChain: name.startsWith('Ravinsulin'), trackStock: true, hasExpiry: true }));
  }

  progress('Salesmen, areas and pharmacies…');
  const men = [];
  for (const [name, role, salesTarget, recoveryTarget, commissionSales, commissionRecovery] of SALESMEN) {
    men.push(await Dist.saveSalesman({ name, role, salesTarget, recoveryTarget, commissionSales, commissionRecovery, phone: `0300-${int(1000000, 9999999)}`, salary: 40000 }));
  }
  const areas = [];
  for (const [name, sm, days] of AREAS) areas.push(await Dist.saveArea({ name, city: 'Lahore', salesmanId: men[sm].id, days: [...new Set([...days, ...(name === 'Saddar' || name === 'Cantt' ? [weekday(t)] : [])])] }));
  const pharmacies = [];
  for (let i = 0; i < PHARMACIES.length; i++) {
    const area = areas[i % areas.length];
    const expiry = i === 4 ? day(12) : i === 9 ? addDays(t, 25) : addDays(t, int(120, 600));
    pharmacies.push(await Posting.saveParty('customers', { name: PHARMACIES[i], ownerName: pick(['Imran', 'Sajid', 'Nadeem', 'Farooq', 'Adeel', 'Waqas']), phone: `03${int(0, 4)}${int(0, 9)}-${int(1000000, 9999999)}`, address: `Shop ${int(1, 90)}, ${area.name}`,
      areaId: area.id, salesmanId: area.salesmanId, licenseNo: `DSL-${int(10000, 99999)}`, licenseExpiry: expiry, pharmacyClass: i % 5 === 0 ? 'A' : i % 3 === 0 ? 'C' : 'B', pharmacyType: i === 13 ? 'Clinic' : 'Pharmacy',
      creditLimit: pick([100000, 150000, 250000]), creditDays: pick([7, 15, 21]), taxStatus: i % 3 === 0 ? 'filer' : 'nonfiler', openingBalance: i % 4 === 0 ? int(5, 25) * 1000 : 0, openingDate: day(75) }));
  }
  // Two branches linked under one head account with a group limit.
  await Posting.saveParty('customers', { ...pharmacies[0], groupLimit: 300000, active: true });
  await Posting.saveParty('customers', { ...pharmacies[6], parentId: pharmacies[0].id, active: true });

  progress('Purchases from companies…');
  for (let round = 0; round < 2; round++) {
    for (let c = 0; c < COMPANIES.length; c++) {
      const date = day(round === 0 ? 60 - c : 18 - c);
      const items = products.filter((p) => p.company === COMPANIES[c]).map((p, i) => {
        // One small batch expired before billing starts and one is short-dated, to show the expiry and claim workflow.
        const odd = round === 0 && i === 1 && c % 2 === 0;
        const pk = packOf(p); const qty = odd && c === 0 ? 6 : (p.minStock / pk) * (round === 0 ? 6 : 3);
        const expiry = odd ? addDays(t, c === 0 ? -45 : 70) : addDays(t, int(240, 800));
        return { productId: p.id, name: p.name, unit: pk > 1 ? p.packUnit : p.unit, factor: pk, qty, bonus: i === 0 ? Math.floor(qty / 20) : 0, rate: round2(p.purchasePrice * pk), discount: 0, batchNo: `${p.sku}-${round + 1}${int(10, 99)}`, expiry };
      });
      const total = items.reduce((a, l) => a + l.qty * l.rate, 0);
      await Posting.savePurchase({ id: uuid(), date, supplierId: suppliers[c].id, items, discount: 0, tendered: round2(total * (round === 0 ? 0.8 : 0.3)), paymentAccountId: 'cash', refNo: `CI-${int(1000, 9999)}` });
    }
  }
  const bank = await Posting.saveAccount({ name: 'Bank — current account', type: 'bank', openingBalance: 500000, openingDate: day(75) });

  progress('Schemes…');
  await Dist.saveScheme({ type: 'bonus', productId: products[0].id, minQty: 10, bonusQty: 1, from: day(60), to: addDays(t, 30), claimable: true, note: 'Company circular 14' });
  await Dist.saveScheme({ type: 'bonus', productId: products[4].id, minQty: 10, bonusQty: 2, from: day(60), to: addDays(t, 30), claimable: true });
  await Dist.saveScheme({ type: 'discount', company: COMPANIES[2], minQty: 20, discPct: 3, from: day(60), to: addDays(t, 30), claimable: false });

  progress('Invoices and recovery…');
  const sellers = men.slice(0, 3);
  const savedSales = [];
  for (let n = 42; n >= 0; n--) {
    const date = day(n);
    if (weekday(date) === 0 && n !== 0) continue;
    const count = n === 0 ? 4 : int(2, 4);
    for (let k = 0; k < count; k++) {
      const c = Catalog.party('customers', pick(pharmacies).id);
      const used = new Set(); const items = [];
      for (let j = int(2, 5); j > 0; j--) {
        const p = Catalog.product(pick(products).id);
        if (used.has(p.id)) continue;
        used.add(p.id);
        const pk = packOf(p);
        const line = { productId: p.id, name: p.name, unit: pk > 1 ? p.packUnit : p.unit, factor: pk, qty: pick([1, 2, 3, 5, 10, 12]), bonus: 0, rate: tradePrice(p, pk), discPct: 0, discount: 0 };
        applySchemes(Catalog.allSchemes(), p, line, c, date);
        if (Catalog.availableUnits(p.id) >= (line.qty + line.bonus) * pk) items.push(line);
      }
      if (!items.length) continue;
      const r = await Posting.saveSale({ id: uuid(), date, items, customerId: c.id, salesmanId: c.salesmanId || sellers[0].id, discount: 0, tendered: 0, paymentAccountId: 'cash',
        delivery: { status: n > 1 ? 'delivered' : 'pending' }, overrideReason: 'Sample data' });
      savedSales.push(r.doc);
    }
    // Recovery against earlier invoices.
    const due = savedSales.filter((s) => !s.collected && s.date <= day(n + 6));
    for (const s of due.slice(0, int(1, 3))) {
      if (rand() < 0.25) continue;
      s.collected = true;
      const alloc = [{ saleId: s.id, saleNo: s.number, amount: s.balance }];
      if (rand() < 0.2) {
        const chq = await Dist.saveCheque({ id: uuid(), customerId: s.customerId, salesmanId: s.salesmanId, amount: s.balance, chequeNo: String(int(10000000, 99999999)), bank: pick(['HBL', 'Meezan', 'UBL', 'MCB']), chequeDate: addDays(date, int(5, 20)), date, allocations: alloc });
        if (n > 22) await Dist.updateCheque(chq.doc.id, 'clear', { accountId: bank.id, date: chq.doc.chequeDate });
      } else {
        const smCash = n < 4 ? Dist.salesmanAccountId(s.salesmanId) : 'cash';
        await Posting.saveVoucher({ id: uuid(), type: 'receipt', date, accountId: smCash, counterAccountId: 'C:' + s.customerId, amount: s.balance, salesmanId: s.salesmanId, allocations: alloc });
      }
    }
  }
  await Posting.saveVoucher({ id: uuid(), type: 'payment', date: day(5), accountId: 'cash', counterAccountId: 'freight', amount: 18500, note: 'Delivery vehicle fuel' });

  progress('Orders, visits and a claim…');
  const todays = pharmacies.filter((p) => Catalog.area(p.areaId)?.days?.includes(weekday(t)));
  for (let i = 0; i < Math.min(5, todays.length); i++) {
    const c = Catalog.party('customers', todays[i].id);
    if (i % 4 === 3) { await Dist.saveVisit({ customerId: c.id, salesmanId: c.salesmanId, result: 'no_order', reason: pick(Dist.NO_ORDER_REASONS) }); continue; }
    const used = new Set(); const items = [];
    for (let j = int(2, 4); j > 0; j--) {
      const p = Catalog.product(pick(products).id);
      if (used.has(p.id)) continue;
      used.add(p.id);
      const pk = packOf(p);
      const line = { productId: p.id, name: p.name, unit: pk > 1 ? p.packUnit : p.unit, factor: pk, qty: pick([2, 5, 10, 20]), bonus: 0, rate: tradePrice(p, pk), discPct: 0, discount: 0 };
      applySchemes(Catalog.allSchemes(), p, line, c, t); items.push(line);
    }
    await Dist.saveOrder({ id: uuid(), customerId: c.id, salesmanId: c.salesmanId, items, discount: 0, source: 'field', deliveryDate: addDays(t, 1) });
  }
  const expired = Catalog.allBatches().find((b) => b.qty > 0 && b.expiry && b.expiry < t);
  if (expired) {
    const p = Catalog.product(expired.productId);
    const sup = suppliers.find((s) => s.name === p.company);
    await Dist.saveClaim({ id: uuid(), type: 'expiry', supplierId: sup.id, date: t, items: [{ productId: p.id, batchId: expired.id, qty: Math.ceil(expired.qty / 2), rate: expired.cost }] });
  }
  await Catalog.load();
  document.dispatchEvent(new CustomEvent('data:changed'));
  progress('Done');
}
