/* Last line of defence for a broken shell.
   If any part of the app fails to load or boot, this shows a readable
   screen with a way forward instead of a blank page. */
(function () {
  'use strict';

  var TRIED_KEY = 'api.repairedAt';

  function appLoaded() {
    try { return typeof PROVIDERS !== 'undefined'; } catch (e) { return false; }
  }

  function bootRan() {
    try { return window.__API_BOOTED === true; } catch (e) { return false; }
  }

  function somethingVisible() {
    var l = document.getElementById('lockScreen');
    var a = document.getElementById('appShell');
    var f = document.getElementById('bootFail');
    if (f) return true;
    return !!((l && !l.hidden) || (a && !a.hidden));
  }

  function stylesheetOk() {
    var link = document.querySelector('link[rel="stylesheet"]');
    if (!link) return true;
    try {
      return !!(link.sheet && link.sheet.cssRules && link.sheet.cssRules.length > 0);
    } catch (e) {
      return true;
    }
  }

  function why() {
    if (!appLoaded()) return 'app.js did not load';
    if (!bootRan()) return 'the app started but did not open';
    if (!stylesheetOk()) return 'app.css did not load';
    return 'the app did not finish opening';
  }

  function repair(reload) {
    var jobs = [];
    try {
      if (navigator.serviceWorker && navigator.serviceWorker.getRegistrations) {
        jobs.push(navigator.serviceWorker.getRegistrations().then(function (rs) {
          return Promise.all(rs.map(function (r) { return r.unregister(); }));
        }).catch(function () {}));
      }
    } catch (e) {}
    try {
      if (window.caches && caches.keys) {
        jobs.push(caches.keys().then(function (ks) {
          return Promise.all(ks.map(function (k) { return caches.delete(k); }));
        }).catch(function () {}));
      }
    } catch (e) {}
    Promise.all(jobs).then(function () { if (reload) location.reload(); }, function () { if (reload) location.reload(); });
  }

  function showPanel(reason) {
    if (document.getElementById('bootFail')) return;
    var wrap = document.createElement('div');
    wrap.id = 'bootFail';
    wrap.setAttribute('dir', 'rtl');
    wrap.setAttribute('role', 'alert');
    wrap.style.cssText = [
      'position:fixed', 'inset:0', 'z-index:99999',
      'display:flex', 'flex-direction:column', 'align-items:center', 'justify-content:center',
      'gap:14px', 'padding:28px', 'text-align:center',
      'background:#0b0d12', 'color:#e9edf6',
      'font:16px/1.55 -apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,system-ui,sans-serif'
    ].join(';');

    var mark = document.createElement('div');
    mark.style.cssText = 'width:56px;height:56px;border-radius:16px;background:linear-gradient(135deg,#6f8cff,#b06bff);display:grid;place-items:center;font-weight:800;color:#0b0d12;font-size:20px';
    mark.textContent = 'API';

    var h = document.createElement('div');
    h.style.cssText = 'font-size:19px;font-weight:700;max-width:20em';
    h.textContent = 'التطبيق ما قدرش يتحمل';

    var p = document.createElement('div');
    p.style.cssText = 'font-size:14px;color:#aab3c8;max-width:24em';
    p.textContent = 'شي حاجة ناقصة ولا ما تحملاتش مزيان. عاود جرب، وإلا بقا نفس الشي ضغط على «صلح» باش يتحيد الكاش القديم.';
    var p2 = document.createElement('div');
    p2.style.cssText = 'font-size:12.5px;color:#8a93a8;max-width:24em;direction:ltr';
    p2.textContent = 'The app could not start (' + (reason || 'unknown') + '). Reload, or tap Repair to clear the old cache.';

    function btn(label, bg, color, handler) {
      var b = document.createElement('button');
      b.type = 'button';
      b.textContent = label;
      b.style.cssText = 'min-width:180px;height:50px;border:0;border-radius:15px;font-size:15px;font-weight:700;cursor:pointer;background:' + bg + ';color:' + color;
      b.addEventListener('click', handler);
      return b;
    }

    var reloadBtn = btn('عاود التحميل', 'linear-gradient(135deg,#6f8cff,#b06bff)', '#0b0d12', function () { location.reload(); });
    var repairBtn = btn('صلح', '#1c2231', '#e9edf6', function () {
      repairBtn.textContent = '...';
      repair(true);
    });
    var stack = document.createElement('div');
    stack.style.cssText = 'display:flex;flex-direction:column;gap:10px;margin-top:6px';
    stack.appendChild(reloadBtn);
    stack.appendChild(repairBtn);

    wrap.appendChild(mark);
    wrap.appendChild(h);
    wrap.appendChild(p);
    wrap.appendChild(p2);
    wrap.appendChild(stack);
    document.body.appendChild(wrap);
  }

  window.__apiFail = function (reason) {
    try { showPanel(typeof reason === 'string' ? reason : why()); } catch (e) {}
  };

  function check() {
    if (document.getElementById('bootFail')) return;
    if (somethingVisible() && bootRan() && appLoaded()) return;
    showPanel(why());
  }

  window.addEventListener('load', function () {
    setTimeout(check, 1200);
    setTimeout(check, 4000);
  });
  window.addEventListener('error', function (e) {
    var t = e && e.target;
    if (t && (t.tagName === 'LINK' || t.tagName === 'SCRIPT')) setTimeout(check, 400);
  }, true);
})();
