import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import { describe, expect, it, vi } from "vitest";

const ORIGIN = "https://lumina.test";
const SW_URL = `${ORIGIN}/sw.js?runtime=test-runtime`;

const INDEX_HTML = `<!doctype html>
<html><head>
<link rel="stylesheet" href="/assets/app-hash.css">
<script type="module" src="/assets/app-hash.js"></script>
</head><body><div id="root"></div></body></html>`;

const APP_CSS = `@font-face { font-family: "MiSans"; src: url("/fonts/misans/test.woff2") format("woff2"); }`;

const CATALOG = {
  status: "ok",
  materials: [
    {
      directory_name: "Test/Blue",
      material_file_url: "/offline-materials/Test/Blue/material.json",
      stage_a_params_url: "/offline-materials/Test/Blue/stage_A_parameters.json",
    },
  ],
};

const MANIFEST = {
  schema: "lumina-wasm-local-v1",
  syncedAt: "2026-01-01T00:00:00.000Z",
  fileList: ["pipeline-worker.js", "wasm/kernel.wasm"],
};

function urlKey(input: string | Request): string {
  return typeof input === "string" ? new URL(input, ORIGIN).href : input.url;
}

function createCache() {
  const entries = new Map<string, Response>();
  return {
    put: vi.fn(async (input: string | Request, response: Response) => {
      entries.set(urlKey(input), response);
    }),
    match: vi.fn(async (input: string | Request) => entries.get(urlKey(input))),
    keys: vi.fn(async () => [...entries.keys()].map((url) => new Request(url))),
  };
}

interface FakeFetchEvent {
  request?: { url: string; method: string; mode?: string; destination?: string };
  waitUntil: (promise: Promise<unknown>) => void;
  respondWith?: (promise: Promise<Response>) => void;
}

function bootServiceWorker() {
  const listeners = new Map<string, (event: FakeFetchEvent) => void>();
  const stores = new Map<string, ReturnType<typeof createCache>>();
  const responses = new Map<string, () => Response>([
    [`${ORIGIN}/index.html`, () => new Response(INDEX_HTML, { headers: { "content-type": "text/html" } })],
    [`${ORIGIN}/assets/app-hash.js`, () => new Response("console.log('app')", { headers: { "content-type": "text/javascript" } })],
    [`${ORIGIN}/assets/app-hash.css`, () => new Response(APP_CSS, { headers: { "content-type": "text/css" } })],
    [`${ORIGIN}/fonts/misans/test.woff2`, () => new Response("font-bytes", { headers: { "content-type": "font/woff2" } })],
    [`${ORIGIN}/offline-materials/catalog.json`, () => new Response(JSON.stringify(CATALOG), { headers: { "content-type": "application/json" } })],
    [`${ORIGIN}/offline-materials/Test/Blue/material.json`, () => new Response("{}", { headers: { "content-type": "application/json" } })],
    [`${ORIGIN}/offline-materials/Test/Blue/stage_A_parameters.json`, () => new Response("{}", { headers: { "content-type": "application/json" } })],
    [`${ORIGIN}/wasm-local/manifest.json`, () => new Response(JSON.stringify(MANIFEST), { headers: { "content-type": "application/json" } })],
    [`${ORIGIN}/wasm-local/pipeline-worker.js`, () => new Response("worker", { headers: { "content-type": "text/javascript" } })],
    [`${ORIGIN}/wasm-local/wasm/kernel.wasm`, () => new Response("wasm", { headers: { "content-type": "application/wasm" } })],
  ]);
  const fetchMock = vi.fn(async (input: string | Request) => {
    const factory = responses.get(urlKey(input));
    if (!factory) throw new TypeError(`offline: ${urlKey(input)}`);
    return factory();
  });
  const caches = {
    open: vi.fn(async (name: string) => {
      let cache = stores.get(name);
      if (!cache) {
        cache = createCache();
        stores.set(name, cache);
      }
      return cache;
    }),
    keys: vi.fn(async () => [...stores.keys()]),
    delete: vi.fn(async (name: string) => stores.delete(name)),
  };
  const self = {
    location: { href: SW_URL, origin: ORIGIN },
    addEventListener: (type: string, listener: (event: FakeFetchEvent) => void) => listeners.set(type, listener),
    skipWaiting: vi.fn(async () => undefined),
    clients: { claim: vi.fn(async () => undefined) },
  };
  runInNewContext(readFileSync("public/sw.js", "utf8"), {
    self,
    caches,
    fetch: fetchMock,
    URL,
    Request,
    Response,
    Promise,
    console,
  });

  async function dispatchInstall() {
    const waits: Promise<unknown>[] = [];
    listeners.get("install")!({ waitUntil: (promise: Promise<unknown>) => waits.push(promise) });
    await Promise.all(waits);
  }

  function dispatchFetch(input: string | Request | { url: string; method: string; mode?: string; destination?: string }) {
    const request = typeof input === "string" ? new Request(input) : input;
    let response: Promise<Response> | undefined;
    listeners.get("fetch")!({
      request,
      waitUntil: () => undefined,
      respondWith: (promise: Promise<Response>) => { response = promise; },
    });
    return response;
  }

  return { stores, caches, fetchMock, dispatchInstall, dispatchFetch };
}

describe("offline service worker", () => {
  it("precaches the shell, material files and runtime files", async () => {
    const { stores, dispatchInstall } = bootServiceWorker();
    await dispatchInstall();

    const shell = [...(await stores.get("lumina-shell-v1")!.keys()).map((request) => request.url)];
    expect(shell).toEqual(expect.arrayContaining([
      `${ORIGIN}/index.html`,
      `${ORIGIN}/assets/app-hash.js`,
      `${ORIGIN}/assets/app-hash.css`,
      `${ORIGIN}/fonts/misans/test.woff2`,
    ]));

    const materials = [...(await stores.get("lumina-offline-materials-v1")!.keys()).map((request) => request.url)];
    expect(materials).toEqual(expect.arrayContaining([
      `${ORIGIN}/offline-materials/catalog.json`,
      `${ORIGIN}/offline-materials/Test/Blue/material.json`,
      `${ORIGIN}/offline-materials/Test/Blue/stage_A_parameters.json`,
    ]));

    const runtime = [...(await stores.get("lumina-wasm-local-test-runtime")!.keys()).map((request) => request.url)];
    expect(runtime).toEqual(expect.arrayContaining([
      `${ORIGIN}/wasm-local/manifest.json`,
      `${ORIGIN}/wasm-local/pipeline-worker.js`,
      `${ORIGIN}/wasm-local/wasm/kernel.wasm`,
    ]));
  });

  it("serves the cached shell and static data offline", async () => {
    const { dispatchInstall, dispatchFetch } = bootServiceWorker();
    await dispatchInstall();

    const navigation = dispatchFetch({ url: `${ORIGIN}/`, method: "GET", mode: "navigate", destination: "document" });
    expect(navigation).toBeDefined();
    expect(await (await navigation!).text()).toContain('id="root"');

    const asset = dispatchFetch(`${ORIGIN}/assets/app-hash.js`);
    expect(await (await asset!).text()).toContain("console.log");

    const catalog = dispatchFetch(`${ORIGIN}/offline-materials/catalog.json`);
    expect(await (await catalog!).json()).toMatchObject({ status: "ok" });

    const runtime = dispatchFetch(`${ORIGIN}/wasm-local/wasm/kernel.wasm`);
    expect(await (await runtime!).text()).toBe("wasm");
  });

  it("does not intercept backend, download or cross-origin requests", async () => {
    const { dispatchInstall, dispatchFetch } = bootServiceWorker();
    await dispatchInstall();

    expect(dispatchFetch(`${ORIGIN}/api/system`)).toBeUndefined();
    expect(dispatchFetch(`${ORIGIN}/health`)).toBeUndefined();
    expect(dispatchFetch(`${ORIGIN}/convert/generate`)).toBeUndefined();
    expect(dispatchFetch(`${ORIGIN}/extractor/gradient-card-materials`)).toBeUndefined();
    expect(dispatchFetch(`${ORIGIN}/downloads/generated.3mf`)).toBeUndefined();
    expect(dispatchFetch("https://example.com/anything")).toBeUndefined();
  });
});
