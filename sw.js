'use strict';

/* Cache name carries the version. Bump it on every release. */
const CACHE = 'api-v6';
const SHELL = [
  './', 'index.html', 'app.css', 'app.js', 'app2.js', 'recovery.js',
  'manifest.webmanifest', 'icon-192.png', 'icon-512.png'
];
const SHELL_NAMES = new Set(['index.html', 'app.css', 'app.js', 'app2.js', 'recovery.js', 'manifest.webmanifest', 'icon-192.png', 'icon-512.png']);

self.addEventListener('install', e => {
  e.waitUntil((async () => {
    const cache = await caches.open(CACHE);
    await Promise.all(SHELL.map(async url => {
      try {
        const res = await fetch(new Request(url, { cache: 'reload' }));
        if (res && res.ok && res.status === 200) await cache.put(url, res.clone());
      } catch (err) { /* leave it out */ }
    }));
    await self.skipWaiting();
  })());
});

self.addEventListener('activate', e => {
  e.waitUntil((async () => {
    const keys = await caches.keys();
    const wasUpdate = keys.some(k => k !== CACHE);
    await Promise.all(keys.filter(k => k !== CACHE).map(k => caches.delete(k)));
    await self.clients.claim();
    if (wasUpdate) {
      const clients = await self.clients.matchAll({ type: 'window' });
      clients.forEach(c => { try { c.navigate(c.url); } catch (err) {} });
    }
  })());
});

self.addEventListener('fetch', e => {
  const req = e.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;

  const name = url.pathname.split('/').pop() || 'index.html';
  const isShell = url.pathname === '/' || SHELL_NAMES.has(name);
  if (!isShell) return;

  e.respondWith((async () => {
    try {
      const res = await fetch(new Request(req, { cache: 'no-cache' }));
      if (res && res.ok && res.status === 200) {
        const cache = await caches.open(CACHE);
        await cache.put(req, res.clone());
      }
      return res;
    } catch (err) {
      const hit = await caches.match(req);
      if (hit) return hit;
      if (url.pathname === '/' || name === 'index.html') {
        const idx = await caches.match('index.html');
        if (idx) return idx;
      }
      throw err;
    }
  })());
});
