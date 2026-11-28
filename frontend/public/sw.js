/*
 * Offline service worker for the VITE_LOCAL_ONLY build.
 *
 * Caching strategy:
 * - App shell: navigations are network-first with a cached fallback. A
 *   successful online navigation replaces the cached index.html, so a new
 *   deploy is visible on the next online load instead of being masked by the
 *   previous shell. Install also fetches index.html, the entry JS/CSS it
 *   references and the fonts referenced by that CSS, so the first online load
 *   leaves a complete shell behind for offline reloads.
 * - Hashed Vite assets under /assets/ are immutable, so they are cache-first.
 * - /offline-materials/: install precaches catalog.json and every material.json
 *   / stage_A_parameters.json URL it lists. Requests are network-first with a
 *   cached fallback so a refreshed offline material snapshot is picked up
 *   online and still works offline.
 * - /wasm-local/: keeps the runtime behavior. manifest.json is network-first
 *   with a cached fallback, and the syncedAt value keys the runtime cache. When
 *   the generated manifest lists its files, install prefetches them into that
 *   versioned cache; other runtime files are cached on demand. A runtime
 *   update therefore replaces the whole runtime cache.
 *
 * Never intercepted or cached: backend paths (/api, /health, /convert*,
 * /extractor*), cross-origin requests, non-GET requests, and every same-origin
 * path outside the allowlist below. Blob downloads (generated 3MF/ZIP) and
 * user-uploaded images are handled in page memory, so they never enter a cache.
 *
 * A new deploy updates the shell through network-first navigation; sw.js itself
 * is only replaced when its bytes change (or the runtime version query changes).
 */
const runtimeVersion = new URL(self.location.href).searchParams.get("runtime") || "v1";
const RUNTIME_CACHE = `lumina-wasm-local-${runtimeVersion}`;
const SHELL_CACHE = "lumina-shell-v1";
const MATERIALS_CACHE = "lumina-offline-materials-v1";

const SHELL_URL = "/index.html";
const ASSET_PREFIX = "/assets/";
const FONT_PREFIX = "/fonts/";
const MATERIALS_PREFIX = "/offline-materials/";
const MATERIALS_CATALOG = "/offline-materials/catalog.json";
const RUNTIME_PREFIX = "/wasm-local/";
const MANIFEST_PATH = "/wasm-local/manifest.json";

function isBackendPath(pathname) {
  return (
    pathname === "/health" ||
    pathname === "/api" ||
    pathname.startsWith("/api/") ||
    pathname.startsWith("/convert") ||
    pathname.startsWith("/extractor")
  );
}

function sameOriginUrl(value, base) {
  try {
    const url = new URL(value, base);
    return url.origin === self.location.origin ? url : null;
  } catch {
    return null;
  }
}

async function cacheStatic(cache, url) {
  try {
    const response = await fetch(url, { cache: "reload" });
    if (response.ok) await cache.put(url, response.clone());
    return response;
  } catch {
    return null;
  }
}

async function eachLimit(items, limit, task) {
  let next = 0;
  const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (next < items.length) {
      const item = items[next];
      next += 1;
      try {
        await task(item);
      } catch {
        // A single missing precache file must not fail the whole install.
      }
    }
  });
  await Promise.all(workers);
}

function referencedAssets(html) {
  const urls = new Set();
  const attribute = /\b(?:src|href)\s*=\s*["']([^"']+)["']/gi;
  let match = attribute.exec(html);
  while (match) {
    const url = sameOriginUrl(match[1], self.location.origin);
    if (url && (url.pathname.startsWith(ASSET_PREFIX) || url.pathname.startsWith(FONT_PREFIX))) {
      urls.add(url.pathname + url.search);
    }
    match = attribute.exec(html);
  }
  return [...urls];
}

function referencedFonts(css) {
  const urls = new Set();
  const pattern = /url\(\s*(?:"([^"]+)"|'([^']+)'|([^)'"\s]+))\s*\)/gi;
  let match = pattern.exec(css);
  while (match) {
    const url = sameOriginUrl(match[1] || match[2] || match[3], self.location.origin);
    if (url && (url.pathname.startsWith(ASSET_PREFIX) || url.pathname.startsWith(FONT_PREFIX))) {
      urls.add(url.pathname + url.search);
    }
    match = pattern.exec(css);
  }
  return [...urls];
}

async function precacheShell() {
  const cache = await caches.open(SHELL_CACHE);
  const response = await fetch(SHELL_URL, { cache: "reload" });
  if (!response.ok) return;
  const html = await response.clone().text();
  await cache.put(SHELL_URL, response.clone());
  // The entry bundle and stylesheet are referenced by index.html; fonts are
  // referenced from the stylesheet rather than the HTML.
  const assets = referencedAssets(html);
  await eachLimit(assets, 4, async (url) => {
    const assetResponse = await cacheStatic(cache, url);
    if (!assetResponse || !assetResponse.ok) return;
    const pathname = new URL(url, self.location.origin).pathname;
    if (pathname.endsWith(".css")) {
      const css = await assetResponse.text();
      await eachLimit(referencedFonts(css), 4, (fontUrl) => cacheStatic(cache, fontUrl));
    }
  });
}

function offlineMaterialUrl(value) {
  if (typeof value !== "string" || !value) return null;
  const url = sameOriginUrl(value, self.location.origin);
  if (!url || !url.pathname.startsWith(MATERIALS_PREFIX)) return null;
  return url.pathname + url.search;
}

async function precacheOfflineMaterials() {
  const cache = await caches.open(MATERIALS_CACHE);
  const response = await fetch(MATERIALS_CATALOG, { cache: "reload" });
  if (!response.ok) return;
  let catalog;
  try {
    catalog = await response.clone().json();
  } catch {
    return;
  }
  await cache.put(MATERIALS_CATALOG, response.clone());
  const urls = new Set();
  const materials = Array.isArray(catalog?.materials) ? catalog.materials : [];
  for (const material of materials) {
    if (!material || typeof material !== "object") continue;
    for (const value of [material.material_file_url, material.stage_a_params_url]) {
      const url = offlineMaterialUrl(value);
      if (url) urls.add(url);
    }
  }
  await eachLimit([...urls], 6, (url) => cacheStatic(cache, url));
}

async function precacheRuntime(cache) {
  let manifest;
  try {
    const response = await fetch(MANIFEST_PATH, { cache: "reload" });
    if (!response.ok) return;
    manifest = await response.clone().json();
    await cache.put(MANIFEST_PATH, response.clone());
  } catch {
    return;
  }
  const files = Array.isArray(manifest?.fileList) ? manifest.fileList : [];
  const urls = new Set();
  for (const value of files) {
    if (typeof value !== "string" || !value) continue;
    const url = sameOriginUrl(value, `${self.location.origin}${RUNTIME_PREFIX}`);
    if (!url || !url.pathname.startsWith(RUNTIME_PREFIX)) continue;
    urls.add(url.pathname + url.search);
  }
  await eachLimit([...urls], 4, (url) => cacheStatic(cache, url));
}

self.addEventListener("install", (event) => {
  event.waitUntil((async () => {
    const runtimeCache = await caches.open(RUNTIME_CACHE);
    await Promise.allSettled([
      precacheShell(),
      precacheOfflineMaterials(),
      precacheRuntime(runtimeCache),
    ]);
    await self.skipWaiting();
  })());
});

self.addEventListener("activate", (event) => {
  event.waitUntil((async () => {
    const keys = await caches.keys();
    await Promise.all(
      keys
        .filter((key) => {
          if (key.startsWith("lumina-wasm-local-")) return key !== RUNTIME_CACHE;
          if (key.startsWith("lumina-shell-")) return key !== SHELL_CACHE;
          if (key.startsWith("lumina-offline-materials-")) return key !== MATERIALS_CACHE;
          return false;
        })
        .map((key) => caches.delete(key)),
    );
    await self.clients.claim();
  })());
});

function offlineResponse() {
  return new Response("Offline and not cached", {
    status: 504,
    statusText: "Offline",
  });
}

async function cacheFirst(cacheName, request) {
  const cache = await caches.open(cacheName);
  const cached = await cache.match(request, { ignoreSearch: true });
  if (cached) return cached;
  try {
    const response = await fetch(request);
    if (response.ok) await cache.put(request, response.clone());
    return response;
  } catch {
    return offlineResponse();
  }
}

async function staleWhileRevalidate(cacheName, request, event) {
  const cache = await caches.open(cacheName);
  const cached = await cache.match(request, { ignoreSearch: true });
  const network = fetch(request)
    .then(async (response) => {
      if (response.ok) await cache.put(request, response.clone());
      return response;
    })
    .catch(() => null);
  if (cached) {
    event.waitUntil(network);
    return cached;
  }
  const response = await network;
  return response || offlineResponse();
}

async function networkFirst(cacheName, request) {
  try {
    const response = await fetch(request, { cache: "no-cache" });
    if (response.ok) {
      const cache = await caches.open(cacheName);
      await cache.put(request, response.clone());
    }
    return response;
  } catch {
    const cache = await caches.open(cacheName);
    const cached = await cache.match(request, { ignoreSearch: true });
    return cached || offlineResponse();
  }
}

async function networkFirstShell(request) {
  try {
    const response = await fetch(request, { cache: "no-cache" });
    const contentType = response.headers.get("content-type") || "";
    if (response.ok && contentType.includes("text/html")) {
      const cache = await caches.open(SHELL_CACHE);
      await cache.put(SHELL_URL, response.clone());
    }
    return response;
  } catch {
    const cache = await caches.open(SHELL_CACHE);
    const cached = await cache.match(SHELL_URL, { ignoreSearch: true });
    return cached || offlineResponse();
  }
}

self.addEventListener("fetch", (event) => {
  const request = event.request;
  if (request.method !== "GET") return;
  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;
  const pathname = url.pathname;
  if (isBackendPath(pathname)) return;

  if (request.mode === "navigate" || request.destination === "document") {
    event.respondWith(networkFirstShell(request));
    return;
  }
  if (pathname.startsWith(ASSET_PREFIX)) {
    event.respondWith(cacheFirst(SHELL_CACHE, request));
    return;
  }
  if (pathname.startsWith(FONT_PREFIX)) {
    event.respondWith(staleWhileRevalidate(SHELL_CACHE, request, event));
    return;
  }
  if (pathname.startsWith(MATERIALS_PREFIX)) {
    event.respondWith(networkFirst(MATERIALS_CACHE, request));
    return;
  }
  if (pathname.startsWith(RUNTIME_PREFIX)) {
    // The sync timestamp in the manifest keys the runtime cache. Fetch it
    // from the network when online so a copied runtime can invalidate the
    // previous service-worker cache; fall back to the cached copy offline.
    if (pathname === MANIFEST_PATH) {
      event.respondWith(networkFirst(RUNTIME_CACHE, request));
      return;
    }
    event.respondWith(cacheFirst(RUNTIME_CACHE, request));
  }
});
