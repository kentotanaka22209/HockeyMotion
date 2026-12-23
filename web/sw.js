const CACHE_NAME = "hockeymotion-v2-shell-2";
const CORE_ASSETS = [
  "./",
  "./index.html",
  "./styles.css",
  "./manifest.webmanifest",
  "./icons/icon-192.png",
  "./icons/icon-512.png",
  "./js/analysis-core.js",
  "./js/pose-engine.js",
  "./js/live-coach.js",
  "./js/pro-importer.js",
  "./js/video-exporter.js",
  "./js/storage-sync.js",
  "./js/app.js",
  "./workers/analyzer-worker.js",
  "./shared/rules/biomechanics_rules.json",
  "./shared/pro_library/manifest.json",
];

self.addEventListener("install", (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME).then((cache) => cache.addAll(CORE_ASSETS).catch(() => {}))
  );
  self.skipWaiting();
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches.keys().then((keys) =>
      Promise.all(keys.filter((k) => k !== CACHE_NAME).map((k) => caches.delete(k)))
    )
  );
  self.clients.claim();
});

self.addEventListener("fetch", (event) => {
  const req = event.request;
  if (req.method !== "GET") return;
  if (req.url.includes("api.github.com")) return;

  // Network-first for JSON/HTML/JS so updated Pro library and app shell arrive promptly online,
  // while falling back seamlessly to Cache offline.
  const isDynamic = req.url.endsWith(".json") || req.url.endsWith(".html") || req.url.endsWith(".js") || req.url.endsWith(".css") || req.url.endsWith("/");
  if (isDynamic) {
    event.respondWith(
      fetch(req)
        .then((res) => {
          if (res.ok && req.url.startsWith(self.location.origin)) {
            const copy = res.clone();
            caches.open(CACHE_NAME).then((cache) => cache.put(req, copy)).catch(() => {});
          }
          return res;
        })
        .catch(() => caches.match(req))
    );
    return;
  }

  event.respondWith(
    caches.match(req).then((cached) => {
      if (cached) return cached;
      return fetch(req)
        .then((res) => {
          if (res.ok && req.url.startsWith(self.location.origin)) {
            const copy = res.clone();
            caches.open(CACHE_NAME).then((cache) => cache.put(req, copy)).catch(() => {});
          }
          return res;
        })
        .catch(() => cached);
    })
  );
});
