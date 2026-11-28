/*
 * Cache only the browser-local WASM runtime. Never cache the Lumina app shell,
 * API responses, user images, material files or generated 3MF archives.
 *
 * Bump CACHE_VERSION when the copied runtime changes so a new service worker
 * drops the previous cache.
 */
const runtimeVersion = new URL(self.location.href).searchParams.get("runtime") || "v1";
const CACHE_NAME = `lumina-wasm-local-${runtimeVersion}`;
const RUNTIME_PREFIX = "/wasm-local/";
const MANIFEST_PATH = "/wasm-local/manifest.json";

self.addEventListener("install", () => {
  self.skipWaiting();
});

self.addEventListener("activate", (event) => {
  event.waitUntil((async () => {
    const keys = await caches.keys();
    await Promise.all(
      keys
        .filter((key) => key.startsWith("lumina-wasm-local-") && key !== CACHE_NAME)
        .map((key) => caches.delete(key)),
    );
    await self.clients.claim();
  })());
});

self.addEventListener("fetch", (event) => {
  const request = event.request;
  if (request.method !== "GET") return;
  const url = new URL(request.url);
  if (url.origin !== self.location.origin || !url.pathname.startsWith(RUNTIME_PREFIX)) {
    return;
  }
  event.respondWith((async () => {
    const cache = await caches.open(CACHE_NAME);
    if (url.pathname === MANIFEST_PATH) {
      // The sync timestamp in the manifest keys the runtime cache. Fetch it
      // from the network when online so a copied runtime can invalidate the
      // previous service-worker cache; fall back to the cached copy offline.
      try {
        const response = await fetch(request);
        if (response.ok) {
          await cache.put(request, response.clone());
        }
        return response;
      } catch {
        const cached = await cache.match(request, { ignoreSearch: true });
        if (cached) return cached;
        throw new Error("offline and no cached runtime manifest");
      }
    }
    const cached = await cache.match(request, { ignoreSearch: true });
    if (cached) return cached;
    const response = await fetch(request);
    if (response.ok) {
      await cache.put(request, response.clone());
    }
    return response;
  })());
});
