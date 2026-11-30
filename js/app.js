// Application bootstrap: service worker, database, authentication gate, navigation and routing.
import { CONFIG } from './config.js';
import { applyTheme, getSettings, saveSettings } from './core/settings.js';
import * as UI from './core/ui.js';
import { esc, today, debounce } from './core/utils.js';
import { openDB, getAll, getAllByIndex } from './db/idb.js';
import * as Auth from './services/auth.js';
import * as Catalog from './services/catalog.js';

const $ = window.jQuery;

// Route table: name → [loader, title, permission|null, icon, menu section]
const salesmen = () => import('./modules/salesmen.js');
const documents = () => import('./modules/documents.js');
const stock = () => import('./modules/stock.js');
const pos = () => import('./modules/pos.js');
const ROUTES = {
  dashboard: [() => import('./modules/dashboard.js'), 'Dashboard', null, 'grid-1x2', 'Overview'],
  route: [() => import('./modules/route.js'), "Today's route", 'order.manage', 'signpost-split', 'Field sales'],
  order: [pos, 'Book order', 'order.manage', 'clipboard-plus', 'Field sales'],
  orders: [() => import('./modules/orders.js'), 'Orders', 'order.manage', 'clipboard-check', 'Field sales'],
  pos: [pos, 'New invoice', 'sale.create', 'file-earmark-plus', 'Field sales'],
  sales: [documents, 'Invoices', null, 'receipt', 'Field sales'],
  delivery: [() => import('./modules/delivery.js'), 'Delivery & load sheets', 'delivery.manage', 'truck', 'Field sales'],
  returns: [documents, 'Returns', null, 'arrow-return-left', 'Field sales'],
  recovery: [() => import('./modules/recovery.js'), 'Recovery & cheques', 'voucher.create', 'wallet2', 'Recovery'],
  credit: [() => import('./modules/recovery.js'), 'Credit control', null, 'shield-check', 'Recovery'],
  vouchers: [() => import('./modules/vouchers.js'), 'Cash book', 'voucher.create', 'cash-coin', 'Recovery'],
  customers: [() => import('./modules/parties.js'), 'Pharmacies', null, 'hospital', 'Network'],
  salesmen: [salesmen, 'Salesmen & targets', null, 'person-badge', 'Network'],
  areas: [salesmen, 'Areas & routes', null, 'geo-alt', 'Network'],
  suppliers: [() => import('./modules/parties.js'), 'Companies', 'purchase.manage', 'building', 'Network'],
  whatsapp: [() => import('./modules/whatsapp.js'), 'WhatsApp', null, 'whatsapp', 'Network'],
  products: [() => import('./modules/products.js'), 'Products', null, 'capsule', 'Inventory'],
  stock: [stock, 'Current stock', null, 'boxes', 'Inventory'],
  statement: [() => import('./modules/statement.js'), 'Stock statement', null, 'table', 'Inventory'],
  expiry: [stock, 'Expiry & batches', null, 'hourglass-split', 'Inventory'],
  schemes: [() => import('./modules/schemes.js'), 'Schemes & bonus', null, 'gift', 'Inventory'],
  purchase: [pos, 'New purchase', 'purchase.manage', null, null],
  purchases: [documents, 'Purchases', 'purchase.manage', 'bag', 'Inventory'],
  claims: [() => import('./modules/claims.js'), 'Company claims', 'claims.manage', 'clipboard2-pulse', 'Inventory'],
  reports: [() => import('./reports/reports.js'), 'Reports', 'reports.view', 'bar-chart-line', 'Finance'],
  accounts: [() => import('./modules/accounts.js'), 'Accounts', 'account.manage', 'bank', 'Finance'],
  backup: [() => import('./modules/backup.js'), 'Backup & restore', 'backup.export', 'cloud-arrow-down', 'Administration'],
  settings: [() => import('./modules/settings.js'), 'Settings', null, 'gear', 'Administration'],
};
const FOCUS_ROUTES = new Set(['pos', 'order', 'purchase']);
const visibleRoutes = () => Object.entries(ROUTES).filter(([, [, , perm, , sec]]) => sec && (!perm || Auth.can(perm)));

let currentModule = null;
let routeToken = 0;
let deferredInstall = null;

function showView(name) {
  $('#splash').addClass('d-none');
  $('#view-login').toggleClass('d-none', name !== 'login');
  $('#view-app').toggleClass('d-none', name !== 'app');
}

function fatal(msg) {
  $('#splash-error').text(msg);
  $('#splash .spinner-border').addClass('d-none');
}

// ---------- Service worker & install ----------
function registerSW() {
  if (!('serviceWorker' in navigator)) return;
  if (location.protocol === 'file:') return;
  navigator.serviceWorker.register('service-worker.js').then((reg) => {
    const promptUpdate = (w) => {
      const $t = $(`<div class="toast show text-bg-dark border-0" role="alert"><div class="d-flex align-items-center p-2 gap-2">
        <div class="toast-body py-1">A new version is available.</div>
        <button class="btn btn-sm btn-primary ms-auto">Update</button></div></div>`);
      $t.find('button').on('click', () => w.postMessage({ type: 'SKIP_WAITING' }));
      $('#toast-container').append($t);
    };
    if (reg.waiting && navigator.serviceWorker.controller) promptUpdate(reg.waiting);
    reg.addEventListener('updatefound', () => {
      const w = reg.installing;
      w?.addEventListener('statechange', () => { if (w.state === 'installed' && navigator.serviceWorker.controller) promptUpdate(w); });
    });
    setInterval(() => navigator.onLine && reg.update().catch(() => {}), 60 * 60 * 1000);
  }).catch((e) => console.warn('Service worker registration failed:', e));
  // Reload only when an update replaced an existing worker (not on the very first install).
  const hadController = !!navigator.serviceWorker.controller;
  let reloading = false;
  navigator.serviceWorker.addEventListener('controllerchange', () => { if (hadController && !reloading) { reloading = true; location.reload(); } });
}

window.addEventListener('beforeinstallprompt', (e) => { e.preventDefault(); deferredInstall = e; $('#install-btn').removeClass('d-none'); });
window.addEventListener('appinstalled', () => { deferredInstall = null; $('#install-btn').addClass('d-none'); UI.toast('App installed'); });
export async function promptInstall() {
  if (!deferredInstall) return false;
  deferredInstall.prompt();
  await deferredInstall.userChoice;
  deferredInstall = null; $('#install-btn').addClass('d-none');
  return true;
}
export const canInstall = () => !!deferredInstall;

// ---------- Connection badge ----------
function renderConn(status) {
  const map = { online: ['wifi', 'Online'], offline: ['wifi-off', 'Offline'] };
  const [icon, label] = map[status] || map.offline;
  $('#conn-badge').attr('class', `badge rounded-pill conn-${status}`).html(`<i class="bi bi-${icon}"></i> <span>${label}</span>`);
  $('#login-conn').html(navigator.onLine ? '<i class="bi bi-wifi text-success"></i> Online' : '<i class="bi bi-wifi-off text-danger"></i> Offline — connect to the internet to sign in');
}
window.addEventListener('online', () => renderConn('online'));
window.addEventListener('offline', () => renderConn('offline'));

// ---------- Navigation ----------
function buildMenu() {
  let html = ''; let section = '';
  for (const [name, [, title, , icon, sec]] of visibleRoutes()) {
    if (sec !== section) { section = sec; html += `<div class="nav-section">${esc(sec)}</div>`; }
    html += `<a class="nav-link" href="#/${name}" data-route="${name}"><i class="bi bi-${icon}"></i><span class="text-truncate">${esc(title)}</span></a>`;
  }
  $('.nav-menu').html(html);
  const u = Auth.user();
  $('#user-name').text(u.name);
  $('#user-role').text(Auth.ROLES[u.role] || u.role);
  $('#brand-name').text(getSettings().business.name || CONFIG.APP_NAME);
  $('#bottom-nav [data-route="order"]').toggleClass('d-none', !Auth.can('order.manage'));
  $('#bottom-nav [data-route="route"]').toggleClass('d-none', !Auth.can('order.manage'));
  markActive();
  updateCounts();
}

// Small badges on the menu for work waiting to be done.
const updateCounts = debounce(async () => {
  if (!Auth.user()) return;
  try {
    const [pending, approved, cheques] = await Promise.all([getAllByIndex('orders', 'status', 'pending'), getAllByIndex('orders', 'status', 'approved'), getAll('cheques')]);
    const due = cheques.filter((c) => c.status === 'pending' && c.chequeDate <= today()).length;
    const set = (route, n) => {
      const $a = $(`.nav-menu [data-route="${route}"]`);
      $a.find('.nav-count').remove();
      if (n) $a.append(`<span class="nav-count">${n}</span>`);
    };
    set('orders', pending.length + approved.length);
    set('recovery', due);
  } catch (e) { console.warn(e); }
}, 250);

let activeRoute = 'dashboard';
function markActive() {
  $('.nav-menu .nav-link, #bottom-nav a').removeClass('active');
  $(`.nav-menu [data-route="${activeRoute}"], #bottom-nav [data-route="${activeRoute}"]`).addClass('active');
}

async function route() {
  if (!Auth.user()) return;
  if (checkExpiry()) return;
  const token = ++routeToken;
  const parts = (location.hash.replace(/^#\/?/, '').split('?')[0] || 'dashboard').split('/').map(decodeURIComponent);
  const name = ROUTES[parts[0]] ? parts[0] : 'dashboard';
  const [loader, title, perm] = ROUTES[name];
  try { currentModule?.destroy?.(); } catch (e) { console.warn(e); }
  currentModule = null;
  bootstrap.Offcanvas.getInstance('#menu-offcanvas')?.hide();
  activeRoute = name; markActive();
  $('body').toggleClass('focus-mode', FOCUS_ROUTES.has(name));
  $('#topbar-title').text(title);
  document.title = `${title} · ${CONFIG.APP_NAME}`;
  // A fresh container per screen: handlers a screen delegates on it disappear with it.
  const $c = $('<div class="screen"></div>');
  $('#content').off().empty().append($c);
  if (perm && !Auth.can(perm)) { $c.html(UI.emptyState('You do not have permission to open this page.', 'shield-lock')); return; }
  $c.html(UI.spinner());
  try {
    const mod = (await loader()).default;
    if (token !== routeToken) return;
    currentModule = mod;
    window.scrollTo(0, 0);
    await mod.render($c[0], { route: name, params: parts.slice(1), setTitle: (t) => $('#topbar-title').text(t) });
  } catch (e) {
    console.error(e);
    if (token === routeToken) $c.html(UI.errorState(e));
  }
}

// ---------- Auth gate ----------
async function startApp() {
  await Catalog.load();
  buildMenu();
  showView('app');
  renderConn(navigator.onLine ? 'online' : 'offline');
  clearInterval(expiryTimer);
  expiryTimer = setInterval(checkExpiry, 60000);
  if (navigator.storage?.persist) navigator.storage.persisted().then((p) => { if (!p) navigator.storage.persist().catch(() => {}); });
  route();
}

async function doLogout(forced = false, reason = '') {
  if (!forced && !await UI.confirmDialog('Log out of this device? Your data stays on this device, but signing in again requires an internet connection.', { okLabel: 'Log out', okClass: 'btn-danger' })) return;
  clearInterval(expiryTimer);
  try { currentModule?.destroy?.(); } catch { /* ignore */ }
  currentModule = null;
  Auth.logout();
  $('#content').empty();
  showLogin(reason);
}

// Sessions are valid until expiresAt (set by the server); after that an online sign-in is required.
let expiryTimer = null;
function checkExpiry() {
  if (!Auth.sessionExpired()) return false;
  UI.toast('Your session has expired. Please sign in again.', 'warning', 6000);
  doLogout(true, 'Your session has expired. Connect to the internet and sign in again.');
  return true;
}

function showLogin(reason = '') {
  showView('login');
  renderConn(navigator.onLine ? 'online' : 'offline');
  const notices = [];
  if (reason) notices.push(esc(reason));
  $('#login-notice').toggleClass('d-none', !notices.length).html(notices.join('<br>'));
  setTimeout(() => $('#login-username').trigger('focus'), 50);
}

$('#login-form').on('submit', async (e) => {
  e.preventDefault();
  const $btn = $('#login-btn').prop('disabled', true).html('<span class="spinner-border spinner-border-sm me-2"></span>Signing in…');
  $('#login-error').addClass('d-none');
  try {
    await Auth.login($('#login-username').val(), $('#login-password').val());
    $('#login-password').val('');
    await startApp();
  } catch (err) {
    $('#login-error').text(err.message || String(err)).removeClass('d-none');
  } finally { $btn.prop('disabled', false).text('Sign in'); }
});
$('#toggle-pw').on('click', () => {
  const $i = $('#login-password'); const show = $i.attr('type') === 'password';
  $i.attr('type', show ? 'text' : 'password');
  $('#toggle-pw i').attr('class', show ? 'bi bi-eye-slash' : 'bi bi-eye');
});
$('#logout-btn').on('click', () => doLogout(false));
$('#install-btn').on('click', promptInstall);

const themeIcon = () => $('#theme-toggle i').attr('class', document.documentElement.getAttribute('data-bs-theme') === 'dark' ? 'bi bi-sun' : 'bi bi-moon-stars');
$('#theme-toggle').on('click', () => saveSettings({ theme: document.documentElement.getAttribute('data-bs-theme') === 'dark' ? 'light' : 'dark' }));

async function search() {
  if (!Auth.user() || $('.modal.show').length) return;
  const { openPalette } = await import('./core/palette.js');
  openPalette(visibleRoutes().map(([name, [, title, , icon]]) => ({ name, title, icon })));
}
$('#open-search').on('click', search);
document.addEventListener('keydown', (e) => { if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') { e.preventDefault(); search(); } });

window.addEventListener('hashchange', route);
document.addEventListener('data:changed', updateCounts);
document.addEventListener('settings:changed', () => { applyTheme(); themeIcon(); if (Auth.user()) $('#brand-name').text(getSettings().business.name || CONFIG.APP_NAME); });
document.addEventListener('auth:changed', () => { if (Auth.user()) buildMenu(); });
window.matchMedia('(prefers-color-scheme: dark)').addEventListener?.('change', () => { applyTheme(); themeIcon(); });

// ---------- Boot ----------
(async function boot() {
  applyTheme();
  themeIcon();
  registerSW();
  if (!window.jQuery || !window.bootstrap) return fatal('Required libraries failed to load. Connect to the internet once so the app can be cached for offline use.');
  try { await openDB(); } catch (e) { return fatal('Could not open the local database: ' + (e.message || e)); }
  const { user, reason } = Auth.restoreSession();
  if (user) {
    try { await startApp(); } catch (e) { console.error(e); fatal(e.message || String(e)); }
  } else showLogin(reason);
})();
