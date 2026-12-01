/*
 * Keeps the site's own files on the device, so the installed app opens quickly
 * and still opens without a connection.
 *
 * Always tries the network first, so a new deploy shows up straight away; the
 * saved copy is used only when the network fails or takes more than 4 seconds.
 * Audio, Google and Firebase requests are never touched: they go straight to
 * the network as usual.
 */
const CACHE = 'discourse-library-v1';
const SHELL = [
  '/',
  '/styles.css',
  '/js/app.js',
  '/js/shared.js',
  '/js/config.js',
  '/js/library.js',
  '/js/cloud.js',
  '/data/catalog.json',
  '/manifest.webmanifest',
  '/icons/icon-192.png',
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches
      .open(CACHE)
      .then((cache) => cache.addAll(SHELL))
      .then(() => self.skipWaiting()),
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim()),
  );
});

self.addEventListener('fetch', (event) => {
  const req = event.request;
  const url = new URL(req.url);
  if (req.method !== 'GET' || url.origin !== self.location.origin || req.headers.has('range')) return;
  event.respondWith(networkFirst(req));
});

async function networkFirst(req) {
  const cache = await caches.open(CACHE);
  const network = fetch(req).then((res) => {
    if (res.ok && res.type === 'basic') cache.put(req, res.clone());
    return res;
  });
  const slow = new Promise((resolve) => setTimeout(resolve, 4000, null));
  try {
    const res = await Promise.race([network, slow]);
    if (res) return res;
  } catch {
    /* offline: fall back to the saved copy */
  }
  const saved =
    (await cache.match(req, { ignoreSearch: true })) ||
    (req.mode === 'navigate' ? await cache.match('/') : undefined); // any page: the app shell can show it
  return saved || network; // nothing saved: keep waiting for the network
}
