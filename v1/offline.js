// Save for offline. Game Night's page and every game's service worker load this one file.
// Nothing here runs for someone who hasn't chosen to save.
"use strict";
const Offline = (() => {
  const worker = 'ServiceWorkerGlobalScope' in self;
  const BASE = worker ? new URL('../', self.location) : new URL('../../', document.currentScript.src);
  const CACHE = 'astrobytes-offline', PATIENCE = 2500;
  /* files */
  const FILES = {
    "game-kit": ["", "icons/icon-180.png", "icons/icon-192.png", "icons/icon-512.png", "icons/icon.svg", "manifest.webmanifest", "night.js", "v1/avatars.js", "v1/core.js", "v1/jsqr.min.js", "v1/offline.js", "v1/peerjs.min.js", "v1/qrcode.js", "v1/scan.js", "v1/style.css"],
    "bank": ["", "app.js", "favicon.ico", "game.js", "icon-180.png", "icon.svg", "manifest.webmanifest", "privacy.html", "terms.html"],
    "tally-ho-ho": ["", "app.js", "favicon.ico", "game.js", "icon-180.png", "icon.svg", "manifest.webmanifest", "privacy.html", "terms.html"],
    "track-record": ["", "app.js", "favicon.ico", "game.js", "icon-180.png", "icon.svg", "manifest.webmanifest", "maps.js", "privacy.html", "terms.html"],
    "roll-call": ["", "app.js", "favicon.ico", "game.js", "icon-180.png", "icon.svg", "manifest.webmanifest", "privacy.html", "terms.html"],
    "fishbowl": ["", "app.js", "favicon.ico", "game.js", "icon-180.png", "icon.svg", "manifest.webmanifest", "privacy.html", "terms.html"],
    "bunco": ["", "app.js", "favicon.ico", "game.js", "icon-180.png", "icon.svg", "manifest.webmanifest", "privacy.html", "terms.html"],
    "sketchy-business": ["", "app.js", "favicon.ico", "game.js", "icon-180.png", "icon.svg", "manifest.webmanifest", "privacy.html", "terms.html"],
    "just-a-phase": ["", "app.js", "favicon.ico", "game.js", "icon-180.png", "icon.svg", "manifest.webmanifest", "privacy.html", "terms.html"],
    "hearts": ["", "app.js", "favicon.ico", "game.js", "icon-180.png", "icon.svg", "manifest.webmanifest", "privacy.html", "terms.html"],
    "round-up": ["", "app.js", "favicon.ico", "game.js", "icon-180.png", "icon.svg", "manifest.webmanifest", "privacy.html", "terms.html"],
  };
  /* end */
  const all = () => Object.entries(FILES).flatMap(([dir, names]) => names.map(n => new URL(`${dir}/${n}`, BASE).href));

  // Get everything first and only then store it, so a dropped connection can't leave half a set.
  async function save() {
    if (!('serviceWorker' in navigator) || !self.caches) throw new Error('unsupported');
    const got = await Promise.all(all().map(async url => { const r = await fetch(url, { cache: 'no-cache' }); if (!r.ok) throw new Error(url); return [url, r]; }));
    const cache = await caches.open(CACHE), keep = new Set(got.map(([url]) => url));
    for (const [url, r] of got) await cache.put(url, r);
    for (const old of await cache.keys()) if (!keep.has(old.url)) await cache.delete(old);
    await Promise.all(Object.keys(FILES).map(async dir => {
      const scope = new URL(dir + '/', BASE).href, reg = await navigator.serviceWorker.register(scope + 'sw.js', { scope }), next = reg.installing || reg.waiting;
      if (next && next.state !== 'activated') await new Promise((done, fail) => next.addEventListener('statechange', () => { if (next.state === 'activated') done(); if (next.state === 'redundant') fail(new Error(dir)); }));
    }));
    try { localStorage.setItem('astrobytes-saved', Date.now()); } catch { /* private browsing */ }
  }
  async function remove() {
    for (const dir of Object.keys(FILES)) { const reg = await navigator.serviceWorker.getRegistration(new URL(dir + '/', BASE).href); if (reg) await reg.unregister(); }
    await caches.delete(CACHE);
    try { localStorage.removeItem('astrobytes-saved'); } catch { /* private browsing */ }
  }

  if (worker) {
    let down = 0;                             // until when to skip the internet, after it failed or was too slow
    const ours = new Set(all());
    const answer = async (request, url) => {
      const cache = await caches.open(CACHE), kept = await cache.match(url);
      if (!kept) return fetch(request);
      if (Date.now() < down) return kept;
      const live = fetch(url, { cache: 'no-cache' }).then(async r => { if (!r.ok) return null; await cache.put(url, r.clone()); return r; }).catch(() => null);
      const first = await Promise.race([live, new Promise(done => setTimeout(done, PATIENCE, null))]);
      if (first) return first;
      down = Date.now() + 30000;
      return kept;
    };
    self.addEventListener('install', () => self.skipWaiting());
    self.addEventListener('activate', e => e.waitUntil(self.clients.claim()));
    self.addEventListener('fetch', e => {
      const url = e.request.url.replace(/[?#].*$/, '');
      if (e.request.method === 'GET' && ours.has(url)) e.respondWith(answer(e.request, url));
    });
  }
  return { save, remove, games: Object.keys(FILES).length - 1 };
})();
