/* تخزين اللعبة للعب بدون نت: الشبكة أولاً (عشان توصلك التحديثات)، والمخزّن إذا انقطعت */
const CACHE = 'kalima-v1';
const SOUNDS = ['tap1', 'tap2', 'tap3', 'tap4', 'tap5', 'place1', 'place2', 'place3', 'send1', 'send2', 'win', 'start'];
const FILES = ['./', 'index.html', 'style.css', 'peerjs.min.js', 'i18n.js', 'game.js', 'room.js', 'fx.js', 'app.js',
  'manifest.webmanifest', 'icons/icon-192.png', 'icons/icon-512.png', 'icons/apple-180.png', ...SOUNDS.map(n => `sounds/${n}.mp3`)];

self.addEventListener('install', e => e.waitUntil(caches.open(CACHE).then(c => c.addAll(FILES)).then(() => self.skipWaiting())));
self.addEventListener('activate', e => e.waitUntil(
  caches.keys().then(keys => Promise.all(keys.filter(k => k.startsWith('kalima-') && k !== CACHE).map(k => caches.delete(k))))
    .then(() => self.clients.claim())));

self.addEventListener('fetch', e => {
  const url = new URL(e.request.url);
  const font = /^fonts\.(googleapis|gstatic)\.com$/.test(url.hostname);
  if (e.request.method !== 'GET' || (url.origin !== location.origin && !font)) return;
  e.respondWith((async () => {
    const cache = await caches.open(CACHE);
    const cached = () => cache.match(e.request, { ignoreSearch: !font });
    const net = fetch(e.request).then(res => {
      if (res.ok || res.type === 'opaque') cache.put(font ? e.request : url.origin + url.pathname, res.clone());
      return res;
    });
    // شبكة ضعيفة: بعد 3 ثواني نرجع للمخزّن
    const slow = new Promise(r => setTimeout(r, 3000)).then(cached);
    try { return (await Promise.race([net, slow])) || (await net); }
    catch (err) { const hit = await cached(); if (hit) return hit; throw err; }
  })());
});
