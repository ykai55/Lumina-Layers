/*
 * Register the offline service worker for the local-only build.
 *
 * The service worker is versioned by the runtime manifest's syncedAt value so
 * a copied /wasm-local runtime replaces the previous runtime cache. Register
 * after the first load so shell and runtime precaching do not compete with the
 * page's own assets.
 */
const MANIFEST_URL = "/wasm-local/manifest.json";

interface LocalRuntimeManifest {
  schema?: string;
  syncedAt?: string;
}

async function readRuntimeVersion(): Promise<string | null> {
  try {
    const response = await fetch(MANIFEST_URL, { cache: "no-store" });
    if (!response.ok) return null;
    const manifest = (await response.json()) as LocalRuntimeManifest | null;
    if (manifest?.schema !== "lumina-wasm-local-v1") return null;
    return manifest.syncedAt || "v1";
  } catch {
    return null;
  }
}

export async function registerLocalServiceWorker(runtimeVersion?: string): Promise<void> {
  if (!import.meta.env.PROD || !("serviceWorker" in navigator)) return;
  const version = runtimeVersion ?? (await readRuntimeVersion());
  if (version === null) {
    // Offline without a cached manifest: keep an existing registration (and
    // its versioned runtime cache) instead of replacing it with the fallback.
    const existing = await navigator.serviceWorker.getRegistration();
    if (existing) return;
  }
  try {
    await navigator.serviceWorker.register(
      `/sw.js?runtime=${encodeURIComponent(version ?? "v1")}`,
      { scope: "/" },
    );
  } catch {
    // Runtime caching is best-effort; the local path still works online.
  }
}
