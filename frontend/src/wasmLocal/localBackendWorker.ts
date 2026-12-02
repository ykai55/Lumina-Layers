/// <reference lib="webworker" />

/*
 * Dedicated Pyodide worker for the generic browser-local FastAPI runtime.
 *
 * The worker only moves bytes and boots the Python runtime: HTTP-shaped
 * requests arrive from `localBackendClient.ts`, request/file bytes are written
 * into MEMFS, `api.local_runtime` runs the real ASGI app, and the response body
 * is read back from MEMFS. All route/core/file/session behavior lives in the
 * shared backend tree loaded from `python-app.zip`; optional packaged backend
 * data comes from `python-data.zip`.
 */

import { unzipSync } from "fflate";

const scope = self as unknown as DedicatedWorkerGlobalScope;
const baseUrl = new URL(
  `${(import.meta.env.BASE_URL || "/").replace(/\/?$/, "/")}wasm-local/`,
  scope.location.origin,
).href;

const PYODIDE_INDEX = `${baseUrl}offline-runtime/vendor/pyodide/v0.28.0/`;
const PYTHON_PACKAGES = `${baseUrl}offline-runtime/vendor/python-packages/`;
const FATCAT_WHEEL = `${baseUrl}vendor/fatcat/fatcat_metadata-0.1.8-cp313-cp313-pyodide_2025_0_wasm32.whl`;
const NEROUED_WHEEL = `${baseUrl}vendor/neroued/neroued_3mf-0.4.2-cp313-cp313-pyodide_2025_0_wasm32.whl`;
const APP_ARCHIVE = `${baseUrl}python-app.zip`;
const DATA_ARCHIVE = `${baseUrl}python-data.zip`;
const APP_ROOT = "/tmp/lumina-app";
const RUNTIME_ROOT = "/tmp/lumina-local-backend";
const REQUEST_DIR = `${RUNTIME_ROOT}/requests`;
const RESPONSE_DIR = `${RUNTIME_ROOT}/responses`;

const PYODIDE_PACKAGES = [
  "numpy",
  "opencv-python",
  "pillow",
  "ssl",
  "msgpack",
  "scipy",
  "geos",
  "shapely",
  "rasterio",
  "lxml",
  "cryptography",
  "cffi",
  "packaging",
  "pydantic",
  "anyio",
  "httpx",
  "httpcore",
  "h11",
  "certifi",
  "sqlite3",
];

const PURE_WHEELS = [
  "fastapi-0.115.12-py3-none-any.whl",
  "starlette-0.46.2-py3-none-any.whl",
  "python_multipart-0.0.20-py3-none-any.whl",
  "svgelements-1.9.6-py2.py3-none-any.whl",
  "networkx-3.4.2-py3-none-any.whl",
  "trimesh-5.2.2-py3-none-any.whl",
  "colormath-3.0.0-py3-none-any.whl",
  "lumina_svg_core-0.3.0-cp313-cp313-pyodide_2025_0_wasm32.whl",
  "mapbox_earcut-2.1.0-cp313-cp313-pyodide_2025_0_wasm32.whl",
  "manifold3d-3.5.5-cp313-cp313-pyodide_2025_0_wasm32.whl",
  "resvg_py-0.5.0-cp313-cp313-pyodide_2025_0_wasm32.whl",
  "rawpy-0.28.0-cp313-cp313-pyodide_2025_0_wasm32.whl",
  "neroued_vectorizer-0.2.0-cp313-cp313-pyodide_2025_0_wasm32.whl",
];

type PyodideRuntime = {
  FS: {
    mkdirTree(path: string): void;
    writeFile(path: string, data: Uint8Array | string): void;
    readFile(path: string): Uint8Array;
    unlink(path: string): void;
  };
  globals: { set(name: string, value: string): void };
  loadPackage(packages: string[]): Promise<void>;
  runPython(code: string): unknown;
  runPythonAsync(code: string): Promise<unknown>;
};

type Runtime = {
  pyodide: PyodideRuntime;
};

export type LocalBackendWorkerFile = {
  field: string;
  filename: string;
  contentType: string;
  data: ArrayBuffer;
};

export type LocalBackendWorkerRequest = {
  type: "request";
  id: string;
  method: string;
  path: string;
  query: string;
  headers: [string, string][];
  body?: ArrayBuffer;
  fields?: [string, string][];
  files?: LocalBackendWorkerFile[];
};

type BootState = Runtime & {
  bootMs: number;
  packageLoadMs: number;
  nerouedLoadMs: number;
  appImportMs: number;
  appArchiveBytes: number;
  dataArchiveBytes: number;
  dataFileCount: number;
};

let bootPromise: Promise<BootState> | null = null;
let requestChain: Promise<unknown> = Promise.resolve();

function post(message: unknown, transfer: Transferable[] = []): void {
  scope.postMessage(message, transfer);
}

function now(): number {
  return performance.now();
}

async function fetchBytes(url: string): Promise<Uint8Array> {
  const response = await fetch(url);
  if (!response.ok) throw new Error(`${url}: HTTP ${response.status}`);
  return new Uint8Array(await response.arrayBuffer());
}

async function boot(): Promise<BootState> {
  const started = now();
  post({ type: "progress", text: "loading Pyodide 0.28.0…" });
  const module = await import(/* @vite-ignore */ `${PYODIDE_INDEX}pyodide.mjs`);
  const pyodide = (await module.loadPyodide({ indexURL: PYODIDE_INDEX })) as PyodideRuntime;
  const packageStarted = now();

  post({ type: "progress", text: "loading backend Python packages…" });
  await pyodide.loadPackage(PYODIDE_PACKAGES);
  for (const wheel of PURE_WHEELS) {
    await pyodide.loadPackage([`${PYTHON_PACKAGES}${wheel}`]);
  }
  await pyodide.loadPackage([FATCAT_WHEEL]);
  const nerouedStarted = now();
  post({ type: "progress", text: "loading 3MF writer…" });
  await pyodide.loadPackage([NEROUED_WHEEL]);
  const nerouedLoadMs = now() - nerouedStarted;
  const packageLoadMs = now() - packageStarted;

  post({ type: "progress", text: "unpacking backend application…" });
  const appStarted = now();
  const archive = await fetchBytes(APP_ARCHIVE);
  pyodide.FS.mkdirTree("/tmp");
  pyodide.FS.writeFile("/tmp/lumina-app.zip", archive);
  pyodide.runPython(`
import sys, zipfile
with zipfile.ZipFile('/tmp/lumina-app.zip') as archive:
    archive.extractall('/tmp/lumina-app')
for path in ('/tmp/lumina-app',):
    if path not in sys.path:
        sys.path.insert(0, path)
`);
  let dataArchiveBytes = 0;
  let dataFileCount = 0;
  try {
    const dataResponse = await fetch(DATA_ARCHIVE);
    if (dataResponse.ok) {
      const dataArchive = new Uint8Array(await dataResponse.arrayBuffer());
      dataArchiveBytes = dataArchive.byteLength;
      const entries = unzipSync(dataArchive);
      for (const [relativePath, data] of Object.entries(entries)) {
        const segments = relativePath.split("/").filter(Boolean);
        if (
          segments.length === 0 ||
          segments.some((segment) => segment === "." || segment === "..")
        ) {
          continue;
        }
        const target = `${APP_ROOT}/${segments.join("/")}`;
        pyodide.FS.mkdirTree(target.slice(0, target.lastIndexOf("/")));
        pyodide.FS.writeFile(target, data);
        dataFileCount += 1;
      }
    }
  } catch (error) {
    // The backend data archive is an optional build input. A missing or
    // unreadable archive must not prevent the shared app from booting.
    post({
      type: "progress",
      text: `backend data archive unavailable: ${
        error instanceof Error ? error.message : String(error)
      }`,
    });
  }
  const appModule = String(pyodide.runPython("import api.local_runtime; api.local_runtime.create_local_app(); 'ok'"));
  if (appModule !== "ok") throw new Error("local backend app did not initialise");
  const appImportMs = now() - appStarted;

  pyodide.FS.mkdirTree(REQUEST_DIR);
  pyodide.FS.mkdirTree(RESPONSE_DIR);

  const state: BootState = {
    pyodide,
    bootMs: now() - started,
    packageLoadMs,
    nerouedLoadMs,
    appImportMs,
    appArchiveBytes: archive.byteLength,
    dataArchiveBytes,
    dataFileCount,
  };
  post({
    type: "ready",
    boot_ms: state.bootMs,
    package_load_ms: state.packageLoadMs,
    neroued_load_ms: state.nerouedLoadMs,
    app_import_ms: state.appImportMs,
    app_archive_bytes: state.appArchiveBytes,
    data_archive_bytes: state.dataArchiveBytes,
    data_file_count: state.dataFileCount,
  });
  return state;
}

function ensureBooted(): Promise<BootState> {
  if (!bootPromise) {
    bootPromise = boot().catch((error) => {
      bootPromise = null;
      throw error;
    });
  }
  return bootPromise;
}

async function handleRequest(state: BootState, request: LocalBackendWorkerRequest): Promise<void> {
  const { pyodide } = state;
  const id = request.id;
  const requestStarted = now();
  const bodyPath = `${REQUEST_DIR}/${id}.bin`;
  const files: Record<string, unknown>[] = [];
  try {
    if (request.body) {
      pyodide.FS.writeFile(bodyPath, new Uint8Array(request.body));
    }
    for (const [index, file] of (request.files ?? []).entries()) {
      const filePath = `${REQUEST_DIR}/${id}-file-${index}.bin`;
      pyodide.FS.writeFile(filePath, new Uint8Array(file.data));
      files.push({
        field: file.field,
        filename: file.filename,
        content_type: file.contentType,
        path: filePath,
      });
    }

    const payload = {
      request_id: id,
      method: request.method,
      path: request.path,
      query: request.query,
      headers: request.headers,
      body_path: request.body ? bodyPath : null,
      fields: request.fields ?? [],
      files,
      response_dir: RESPONSE_DIR,
    };
    pyodide.globals.set("LOCAL_BACKEND_REQUEST_JSON", JSON.stringify(payload));
    const resultJson = await pyodide.runPythonAsync(
      "import json\n" +
        "from api.local_runtime import handle_request_json\n" +
        "await handle_request_json(LOCAL_BACKEND_REQUEST_JSON)",
    );
    const result = JSON.parse(String(resultJson));
    let body = new ArrayBuffer(0);
    if (result.body_path) {
      const bytes = pyodide.FS.readFile(result.body_path);
      try {
        pyodide.FS.unlink(result.body_path);
      } catch {
        // Best-effort MEMFS cleanup.
      }
      body = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
    }
    post(
      {
        type: "response",
        id,
        status: result.status,
        headers: result.headers,
        body,
        body_length: result.body_length,
        duration_ms: result.duration_ms,
        runtime_ms: now() - requestStarted,
        error: result.error ?? null,
        traceback: result.traceback ?? null,
      },
      [body],
    );
  } catch (error) {
    post({
      type: "error",
      id,
      message: error instanceof Error ? error.message : String(error),
      traceback: error instanceof Error && error.stack ? error.stack : null,
    });
  } finally {
    for (const path of [
      bodyPath,
      ...((request.files ?? []).map((_file, index) => `${REQUEST_DIR}/${id}-file-${index}.bin`)),
    ]) {
      try {
        pyodide.FS.unlink(path);
      } catch {
        // Best-effort MEMFS cleanup.
      }
    }
  }
}

scope.onmessage = (event: MessageEvent) => {
  const message = event.data;
  if (!message || message.type !== "request") return;
  const request = message as LocalBackendWorkerRequest;
  requestChain = requestChain.then(async () => {
    const state = await ensureBooted();
    await handleRequest(state, request);
  }).catch((error) => {
    post({
      type: "error",
      id: request.id,
      message: error instanceof Error ? error.message : String(error),
      traceback: error instanceof Error && error.stack ? error.stack : null,
    });
  });
};
