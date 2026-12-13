/* Last line of defence for a broken shell. */
(function () {
  'use strict';

  function stylesheetOk() {
    var link = document.querySelector('link[rel="stylesheet"]');
    if (!link) return true;
    try {
      return !!(link.sheet && link.sheet.cssRules && link.sheet.cssRules.length > 0);
    } catch (e) {
      return true;
    }
  }

  function scriptOk() {
    try { return typeof PROVIDERS !== 'undefined'; } catch (e) { return false; }
  }

  function broken() { return !stylesheetOk() || !scriptOk(); }

  function reload() { location.reload(); }

  function recover() {
    var last = 0;
    try { last = parseInt(localStorage.getItem('api.recoveredAt') || '0', 10) || 0; } catch (e) {}
    if (Date.now() - last < 30000) return false;
    try { localStorage.setItem('api.recoveredAt', String(Date.now())); } catch (e) {}

    var jobs = [];
    if (navigator.serviceWorker && navigator.serviceWorker.getRegistrations) {
      jobs.push(navigator.serviceWorker.getRegistrations().then(function (rs) {
        return Promise.all(rs.map(function (r) { return r.unregister(); }));
      }).catch(function () {}));
    }
    if (window.caches && caches.keys) {
      jobs.push(caches.keys().then(function (ks) {
        return Promise.all(ks.map(function (k) { return caches.delete(k); }));
      }).catch(function () {}));
    }
    Promise.all(jobs).then(reload, reload);
    return true;
  }

  function check() { if (broken()) recover(); }

  window.addEventListener('load', function () { setTimeout(check, 400); });
  window.addEventListener('error', function (e) {
    var t = e && e.target;
    if (t && (t.tagName === 'LINK' || t.tagName === 'SCRIPT')) setTimeout(check, 60);
  }, true);
})();
