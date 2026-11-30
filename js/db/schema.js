// IndexedDB schema definition and migrations.

// Own database name, so this app never collides with the retail pharmacy app on a shared origin.
// Backups made by the pharmacy app can still be restored here (Backup & Restore).
export const DB_NAME = 'disterp_pharma';
export const DB_VERSION = 1;

// Stores that make up the business data (included in backups).
export const DATA_STORES = [
  'categories', 'products', 'customers', 'suppliers', 'accounts',
  'sales', 'saleItems', 'purchases', 'purchaseItems', 'saleReturns', 'purchaseReturns',
  'vouchers', 'entries', 'stockMoves', 'adjustments', 'holds', 'auditLog', 'meta', 'batches', 'waLog',
  'salesmen', 'areas', 'schemes', 'orders', 'visits', 'cheques', 'claims', 'loadsheets',
];

const STORES = {
  meta: { keyPath: 'key', indexes: {} },
  categories: { indexes: { nameLc: 'nameLc' } },
  products: { indexes: { nameLc: 'nameLc', barcode: 'barcode', sku: 'sku', categoryId: 'categoryId' } },
  customers: { indexes: { nameLc: 'nameLc', phone: 'phone' } },
  suppliers: { indexes: { nameLc: 'nameLc', phone: 'phone' } },
  accounts: { indexes: { type: 'type' } },
  sales: { indexes: { number: ['number', true], date: 'date', customerId: 'customerId', salesmanId: 'salesmanId' } },
  saleItems: { indexes: { saleId: 'saleId', productId: 'productId', date: 'date' } },
  purchases: { indexes: { number: ['number', true], date: 'date', supplierId: 'supplierId' } },
  purchaseItems: { indexes: { purchaseId: 'purchaseId', productId: 'productId', date: 'date' } },
  saleReturns: { indexes: { number: ['number', true], date: 'date', saleId: 'saleId', customerId: 'customerId' } },
  purchaseReturns: { indexes: { number: ['number', true], date: 'date', purchaseId: 'purchaseId', supplierId: 'supplierId' } },
  vouchers: { indexes: { number: ['number', true], date: 'date', type: 'type' } },
  entries: { indexes: { accountId: 'accountId', txnId: 'txnId', date: 'date', acctDate: [['accountId', 'date'], false] } },
  stockMoves: { indexes: { productId: 'productId', refId: 'refId', date: 'date', batchId: 'batchId', prodDate: [['productId', 'date'], false] } },
  adjustments: { indexes: { number: ['number', true], date: 'date' } },
  holds: { indexes: { createdAt: 'createdAt' } },
  auditLog: { indexes: { at: 'at' } },
  batches: { indexes: { productId: 'productId', expiry: 'expiry', refId: 'refId' } },
  waLog: { indexes: { at: 'at', partyId: 'partyId' } },
  // Distribution
  salesmen: { indexes: { nameLc: 'nameLc' } },
  areas: { indexes: { nameLc: 'nameLc' } },
  schemes: { indexes: { productId: 'productId' } },
  orders: { indexes: { number: ['number', true], date: 'date', customerId: 'customerId', status: 'status' } },
  visits: { indexes: { date: 'date', salesmanId: 'salesmanId', customerId: 'customerId' } },
  cheques: { indexes: { number: ['number', true], date: 'date', chequeDate: 'chequeDate', status: 'status' } },
  claims: { indexes: { number: ['number', true], date: 'date', supplierId: 'supplierId' } },
  loadsheets: { indexes: { number: ['number', true], date: 'date' } },
};

export const DEFAULT_CATEGORIES = ['Tablet', 'Capsule', 'Syrup / Suspension', 'Injection', 'Drops (eye / ear / nasal)', 'Cream / Ointment / Gel', 'Inhaler', 'Sachet / Powder', 'Infusion / Drip', 'Surgical / Disposable', 'Medical device', 'Nutrition & milk', 'OTC / General'];

export const SYSTEM_ACCOUNTS = [
  { id: 'cash', name: 'Cash in Hand', type: 'cash' },
  { id: 'sales', name: 'Sales', type: 'income' },
  { id: 'sales_returns', name: 'Sales Returns', type: 'income' },
  { id: 'purchases', name: 'Purchases', type: 'expense' },
  { id: 'purchase_returns', name: 'Purchase Returns', type: 'expense' },
  { id: 'tax', name: 'Sales Tax Payable', type: 'liability' },
  { id: 'adv_tax', name: 'Advance Tax (236H) Payable', type: 'liability' },
  { id: 'cheques_in_hand', name: 'Cheques in Hand', type: 'asset' },
  { id: 'claims_income', name: 'Company Claims Received', type: 'income' },
  { id: 'equity', name: 'Opening Balance Equity', type: 'equity' },
  { id: 'income', name: 'Other Income', type: 'income' },
  { id: 'expense', name: 'General Expenses', type: 'expense' },
  { id: 'freight', name: 'Delivery & Vehicle Expense', type: 'expense' },
  { id: 'salaries', name: 'Salaries & Commission', type: 'expense' },
];

function createStores(db, defs) {
  for (const [name, def] of Object.entries(defs)) {
    const os = db.createObjectStore(name, { keyPath: def.keyPath || 'id' });
    for (const [idx, spec] of Object.entries(def.indexes)) {
      const [keyPath, unique] = Array.isArray(spec) ? spec : [spec, false];
      os.createIndex(idx, keyPath, { unique: !!unique });
    }
  }
}

// `t` is the raw versionchange transaction.
export function upgrade(db, oldVersion, t) {
  if (oldVersion < 1) {
    createStores(db, STORES);
    const now = new Date().toISOString();
    const acc = t.objectStore('accounts');
    for (const a of SYSTEM_ACCOUNTS) acc.put({ ...a, system: true, active: 1, createdAt: now, updatedAt: now });
    t.objectStore('meta').put({ key: 'schemaVersion', value: 3 });
    t.objectStore('meta').put({ key: 'createdAt', value: now });
    const cats = t.objectStore('categories');
    DEFAULT_CATEGORIES.forEach((name, i) => cats.put({ id: `cat-${i + 1}`, name, nameLc: name.toLowerCase(), createdAt: now, updatedAt: now }));
  }
  // Future migrations: if (oldVersion < 2) { ... }
}
