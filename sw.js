// The offline copy. Registered by pwa.js; publish.py stamps VERSION, so each publish starts a clean cache.
// - the shell (pages, scripts, fonts, icons) is saved at install and refreshed in the background;
// - data files are saved as they are asked for, newest 800 kept;
// - the basemap (25 MB) is one range-read file: it is fetched whole once, unless the visitor asked to save data,
//   then read from here, so the base map works offline. The other tile files (buildings, lighting) are not kept.
// Nothing leaves this origin, and what the visitor keeps (houses, scores) is in localStorage, not here.
const VERSION = "20261217164126";
const SHELL = `sottocasa-shell-${VERSION}`;
const DATA = `sottocasa-data-${VERSION}`;
const MAX_DATA = 800;
const BASEMAP = /\/basemap\.pmtiles$/;

// every file of web/ but licences and notes: tests/pwa.test.mjs keeps this list whole
const SHELL_FILES = [
  "app.js",
  "houses.js",
  "i18n.js",
  "icons/apple-touch-icon.png",
  "icons/icon-192.png",
  "icons/icon-32.png",
  "icons/icon-512.png",
  "icons/icon-96.png",
  "icons/icon-maskable-512.png",
  "index.html",
  "indicators.js",
  "it.js",
  "locate.js",
  "manifest.webmanifest",
  "pwa.js",
  "score.js",
  "shadows.js",
  "sheet.js",
  "style.css",
  "sun.js",
  "theme.js",
  "trees.js",
  "vendor/basemaps.js",
  "vendor/fonts/Noto Sans Italic/0-255.pbf",
  "vendor/fonts/Noto Sans Italic/256-511.pbf",
  "vendor/fonts/Noto Sans Italic/512-767.pbf",
  "vendor/fonts/Noto Sans Italic/768-1023.pbf",
  "vendor/fonts/Noto Sans Italic/7680-7935.pbf",
  "vendor/fonts/Noto Sans Italic/8192-8447.pbf",
  "vendor/fonts/Noto Sans Medium/0-255.pbf",
  "vendor/fonts/Noto Sans Medium/256-511.pbf",
  "vendor/fonts/Noto Sans Medium/512-767.pbf",
  "vendor/fonts/Noto Sans Medium/768-1023.pbf",
  "vendor/fonts/Noto Sans Medium/7680-7935.pbf",
  "vendor/fonts/Noto Sans Medium/8192-8447.pbf",
  "vendor/fonts/Noto Sans Regular/0-255.pbf",
  "vendor/fonts/Noto Sans Regular/256-511.pbf",
  "vendor/fonts/Noto Sans Regular/512-767.pbf",
  "vendor/fonts/Noto Sans Regular/768-1023.pbf",
  "vendor/fonts/Noto Sans Regular/7680-7935.pbf",
  "vendor/fonts/Noto Sans Regular/8192-8447.pbf",
  "vendor/fonts/quicksand.woff2",
  "vendor/fonts/righteous.woff2",
  "vendor/h3-js.es.js",
  "vendor/maplibre-gl-shared.mjs",
  "vendor/maplibre-gl-worker.mjs",
  "vendor/maplibre-gl.css",
  "vendor/maplibre-gl.mjs",
  "vendor/pmtiles.js",
  "vendor/sprites/dark.json",
  "vendor/sprites/dark.png",
  "vendor/sprites/dark@2x.json",
  "vendor/sprites/dark@2x.png",
  "vendor/sprites/light.json",
  "vendor/sprites/light.png",
  "vendor/sprites/light@2x.json",
  "vendor/sprites/light@2x.png",
];

self.addEventListener("install", (event) => {
  event.waitUntil((async () => {
    const cache = await caches.open(SHELL);
    await cache.addAll(SHELL_FILES.map((file) => new Request(encodeURI(file), { cache: "reload" })));
    await self.skipWaiting();
  })());
});

self.addEventListener("activate", (event) => {
  event.waitUntil((async () => {
    for (const name of await caches.keys()) if (![SHELL, DATA].includes(name) && name.startsWith("sottocasa-")) await caches.delete(name);
    await self.clients.claim();
  })());
});

async function trim(cache) {
  const keys = await cache.keys();
  for (const key of keys.slice(0, Math.max(0, keys.length - MAX_DATA))) await cache.delete(key);
}

// what is saved at once, and the network's answer saved for next time
async function fresh(event, name, ignoreSearch) {
  const request = event.request;
  const cache = await caches.open(name);
  const saved = await cache.match(request, { ignoreSearch });
  const network = fetch(request).then(async (response) => {
    if (response.status === 200) {
      await cache.put(request, response.clone());
      if (name === DATA) await trim(cache);
    }
    return response;
  }).catch(() => null);
  if (saved) {
    event.waitUntil(network);
    return saved;
  }
  const response = await network;
  if (response) return response;
  if (request.mode === "navigate") return (await cache.match("index.html")) ?? Response.error();
  return Response.error();
}

// a range of the basemap, cut from the whole file once that is saved; until then the network answers
async function basemap(event) {
  const request = event.request;
  const cache = await caches.open(DATA);
  const key = request.url.split("?")[0];
  const whole = await cache.match(key);
  const range = /^bytes=(\d+)-(\d*)$/.exec(request.headers.get("range") ?? "");
  if (!whole || !range) {
    if (!whole && !self.navigator.connection?.saveData) event.waitUntil(fetch(key, { cache: "no-store" }).then((r) => (r.status === 200 ? cache.put(key, r) : null)).catch(() => null));
    return fetch(request).catch(() => Response.error());
  }
  const blob = await whole.blob();
  const first = Number(range[1]);
  const last = Math.min(range[2] === "" ? blob.size - 1 : Number(range[2]), blob.size - 1);
  return new Response(blob.slice(first, last + 1), {
    status: 206,
    headers: { "Content-Type": "application/octet-stream", "Content-Range": `bytes ${first}-${last}/${blob.size}`, "Content-Length": String(last - first + 1) },
  });
}

self.addEventListener("fetch", (event) => {
  const { request } = event;
  const url = new URL(request.url);
  if (request.method !== "GET" || url.origin !== location.origin) return;
  if (BASEMAP.test(url.pathname)) return event.respondWith(basemap(event));
  if (request.headers.has("range")) return;
  const data = url.pathname.includes("/data/");
  event.respondWith(fresh(event, data ? DATA : SHELL, request.mode === "navigate"));
});
