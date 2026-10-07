(function () {
  var params = new URLSearchParams(location.hash.replace(/^#/, ''));
  var u = params.get('u'), p = params.get('p');
  if (u === null || p === null) return;
  try { history.replaceState(null, '', location.pathname + location.search); } catch (e) {}
  var tries = 0;
  (function fill() {
    var user = document.querySelector('#login-username'), pass = document.querySelector('#login-password'), btn = document.querySelector('#login-btn'), notice = document.querySelector('#login-notice');
    if (!user || !pass) { if (++tries < 100) setTimeout(fill, 100); return; }
    user.value = u; pass.value = p;
    user.dispatchEvent(new Event('input', { bubbles: true }));
    pass.dispatchEvent(new Event('input', { bubbles: true }));
    u = p = null;
    if (notice) {
      notice.classList.remove('d-none');
      notice.innerHTML = 'یوزر نیم اور پاس ورڈ خود بخود بھر دیے گئے ہیں۔ بس <strong>لاگ ان</strong> دبائیں';
    }
    if (btn) btn.classList.add('autofill-pulse');
  })();
})();
