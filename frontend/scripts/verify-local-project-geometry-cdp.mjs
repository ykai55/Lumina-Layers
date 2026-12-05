/*
 * Browser-local project geometry acceptance.
 *
 * Requires a built local bundle served from a static origin with no API
 * proxy, and a Chromium launched with remote debugging. The script imports a
 * saved converter project, renames and saves it through the normal project
 * toolbar, reloads, reopens it from the local project center, verifies the
 * bridge geometry/asset state, then previews and generates through the bridge.
 *
 * Env:
 *   STATIC_URL      default http://127.0.0.1:19437/
 *   CDP_URL         default http://127.0.0.1:9398
 *   PROJECT_FIXTURE default src/wasmLocal/__tests__/fixtures/local-geometry-project.lum
 *   OUT_DIR         default ../.scratch/local-project-geometry-cdp
 */

import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { unzipSync } from "fflate";

const here = path.dirname(fileURLToPath(import.meta.url));
const frontendRoot = path.resolve(here, "..");
const repoRoot = path.resolve(frontendRoot, "..");
const STATIC_URL = process.env.STATIC_URL ?? "http://127.0.0.1:19437/";
const CDP_URL = process.env.CDP_URL ?? "http://127.0.0.1:9398";
const PROJECT_FIXTURE = path.resolve(
  repoRoot,
  process.env.PROJECT_FIXTURE ?? "frontend/src/wasmLocal/__tests__/fixtures/local-geometry-project.lum",
);
const OUT_DIR = path.resolve(
  repoRoot,
  process.env.OUT_DIR ?? ".scratch/local-project-geometry-cdp",
);
const MARKER = `CDP Geometry ${new Date().toISOString().replace(/[:.]/g, "-")}`;
const downloads = path.join(OUT_DIR, "downloads");

await fs.rm(OUT_DIR, { recursive: true, force: true });
await fs.mkdir(downloads, { recursive: true });

const targets = await (await fetch(`${CDP_URL}/json`)).json();
const page = targets.find((target) => target.type === "page");
if (!page) throw new Error("No CDP page target");
const ws = new WebSocket(page.webSocketDebuggerUrl);
await new Promise((resolve, reject) => {
  ws.addEventListener("open", resolve, { once: true });
  ws.addEventListener("error", reject, { once: true });
});

let sequence = 0;
const pending = new Map();
const listeners = new Map();
ws.addEventListener("message", (event) => {
  const message = JSON.parse(event.data);
  if (message.id) {
    const entry = pending.get(message.id);
    if (!entry) return;
    pending.delete(message.id);
    if (message.error) entry.reject(new Error(JSON.stringify(message.error)));
    else entry.resolve(message.result);
    return;
  }
  for (const listener of listeners.get(message.method) ?? []) listener(message.params);
});
const send = (method, params = {}) =>
  Promise.race([
    new Promise((resolve, reject) => {
      const id = ++sequence;
      pending.set(id, { resolve, reject });
      ws.send(JSON.stringify({ id, method, params }));
    }),
    new Promise((_, reject) =>
      setTimeout(() => reject(new Error(`CDP timeout: ${method}`)), 300_000),
    ),
  ]);
const on = (method, listener) => {
  const entries = listeners.get(method) ?? [];
  entries.push(listener);
  listeners.set(method, entries);
};
const evaluate = async (expression) => {
  const result = await send("Runtime.evaluate", {
    expression,
    awaitPromise: true,
    returnByValue: true,
    userGesture: true,
  });
  if (result.exceptionDetails) {
    throw new Error(
      result.exceptionDetails.exception?.description ??
        JSON.stringify(result.exceptionDetails),
    );
  }
  return result.result.value;
};
const waitFor = async (expression, timeoutMs, label) => {
  const started = Date.now();
  for (;;) {
    if (await evaluate(expression)) return;
    if (Date.now() - started > timeoutMs) {
      const body = await evaluate("document.body?.innerText?.slice(-2000) ?? ''");
      throw new Error(`Timeout waiting for ${label}\n${body}`);
    }
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
};
const clickText = async (rootSelector, text) => {
  const ok = await evaluate(`(() => {
    const root = document.querySelector(${JSON.stringify(rootSelector)}) ?? document;
    const target = [...root.querySelectorAll('button')].find(
      (button) => button.innerText.replace(/\\s+/g, ' ').trim() === ${JSON.stringify(text)}
    );
    if (!target) return false;
    target.click();
    return true;
  })()`);
  if (!ok) throw new Error(`Button not found: ${rootSelector} / ${text}`);
};
const setFileInput = async (filePath) => {
  const documentNode = await send("DOM.getDocument", { depth: -1 });
  const node = await send("DOM.querySelector", {
    nodeId: documentNode.root.nodeId,
    selector: 'input[type="file"]',
  });
  if (!node.nodeId) throw new Error("Project upload input not found");
  await send("DOM.setFileInputFiles", {
    nodeId: node.nodeId,
    files: [filePath],
  });
};
const downloaded3mfEntries = async (file) => {
  const bytes = await fs.readFile(file);
  if (bytes.byteLength < 4 || bytes.subarray(0, 2).toString() !== "PK") {
    throw new Error(`Downloaded 3MF is not a ZIP: ${file}`);
  }
  let entries;
  try {
    entries = unzipSync(new Uint8Array(bytes));
  } catch (error) {
    throw new Error(`Downloaded 3MF ZIP is unreadable: ${String(error)}`);
  }
  for (const required of ["[Content_Types].xml", "_rels/.rels", "3D/3dmodel.model"]) {
    if (!entries[required]) throw new Error(`Downloaded 3MF is missing ${required}`);
  }
  return Object.keys(entries);
};

await send("Runtime.enable");
await send("Network.enable");
await send("Page.enable");
await send("Browser.setDownloadBehavior", {
  behavior: "allow",
  downloadPath: downloads,
  eventsEnabled: true,
});
const requests = [];
on("Network.requestWillBeSent", (params) => requests.push(params.request.url));
const consoleMessages = [];
on("Runtime.consoleAPICalled", (params) => {
  consoleMessages.push({
    type: params.type,
    text: params.args
      .map((arg) => arg.value ?? arg.description ?? "")
      .join(" "),
  });
});
on("Runtime.exceptionThrown", (params) => {
  consoleMessages.push({
    type: "exception",
    text:
      params.exceptionDetails?.exception?.description ??
      params.exceptionDetails?.text ??
      "unknown exception",
  });
});

await send("Page.addScriptToEvaluateOnNewDocument", {
  source: `
window.__backendRequests = [];
const originalFetch = window.fetch;
window.fetch = function (...args) {
  try {
    const url = String(args[0] && args[0].url ? args[0].url : args[0]);
    if (/\\/api(?:\\/|$)|\\/health|\\/convert|\\/extractor/.test(url)) window.__backendRequests.push(url);
  } catch {}
  return originalFetch.apply(this, args);
};
const originalOpen = XMLHttpRequest.prototype.open;
XMLHttpRequest.prototype.open = function (method, url, ...rest) {
  try {
    if (/\\/api(?:\\/|$)|\\/health|\\/convert|\\/extractor/.test(String(url))) window.__backendRequests.push(String(url));
  } catch {}
  return originalOpen.call(this, method, url, ...rest);
};
// Force the normal download fallback in headless Chrome. The IndexedDB
// catalog write is still the local save receipt.
window.showSaveFilePicker = undefined;
`,
});

await send("Page.navigate", { url: STATIC_URL });
await waitFor("document.readyState === 'complete'", 60_000, "page load");
await new Promise((resolve) => setTimeout(resolve, 4_000));

// Dark theme through the existing UI control.
if (!(await evaluate("document.documentElement.classList.contains('dark')"))) {
  const themed = await evaluate(`(() => {
    const target = [...document.querySelectorAll('button')].find(
      (button) => button.innerText.replace(/\\s+/g, ' ').trim() === '深色模式'
    );
    if (!target) return false;
    target.click();
    return true;
  })()`);
  if (!themed) throw new Error("Dark theme control not found");
  await waitFor(
    "document.documentElement.classList.contains('dark')",
    15_000,
    "dark theme",
  );
}

// Create a fresh converter project with a unique marker through the normal
// project center, then import the geometry fixture into it.
await evaluate(
  `document.querySelector('[data-testid="project-bar"] button')?.click()`,
);
await waitFor("!!document.querySelector('dialog[open]')", 30_000, "project center");
await clickText("dialog[open]", "新建工程");
await waitFor("!!document.querySelector('dialog[open] form')", 30_000, "new project form");
const createdNamed = await evaluate(`(() => {
  const input = document.querySelector('dialog[open] form input');
  if (!input) return false;
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
  setter.call(input, ${JSON.stringify(MARKER)});
  input.dispatchEvent(new Event('input', { bubbles: true }));
  input.dispatchEvent(new Event('change', { bubbles: true }));
  return true;
})()`);
if (!createdNamed) throw new Error("New project name input not found");
await clickText("dialog[open]", "创建");
await new Promise((resolve) => setTimeout(resolve, 800));
await evaluate(`(() => {
  const target = [...document.querySelectorAll('dialog[open] button')].find(
    (button) => button.innerText.replace(/\\s+/g, ' ').trim() === '放弃修改'
  );
  target?.click();
  return Boolean(target);
})()`);
await waitFor(
  `!document.querySelector('dialog[open]') && document.querySelector('[data-testid="project-bar"]')?.innerText.includes(${JSON.stringify(MARKER)})`,
  30_000,
  "new project created",
);

// Import the geometry fixture through the normal image/project uploader.
await setFileInput(PROJECT_FIXTURE);
await waitFor(
  `document.body.innerText.includes('已导入 .lum 项目')`,
  300_000,
  "fixture import",
);
await new Promise((resolve) => setTimeout(resolve, 1_500));
const importedState = await evaluate(`(() => ({
  materials: document.body.innerText.includes('已选耗材: 4'),
  image: [...document.querySelectorAll('img')].some((img) => img.src.startsWith('blob:')),
}))()`);
if (!importedState.materials || !importedState.image) {
  throw new Error(`Fixture import did not populate converter state: ${JSON.stringify(importedState)}`);
}
console.log("imported", JSON.stringify(importedState));

// Save the named project through the shared toolbar.
await clickText('[data-testid="project-bar"]', "保存");
await waitFor(
  `document.querySelector('[data-testid="project-bar"]')?.innerText.includes(${JSON.stringify(MARKER)}) && !document.querySelector('[data-testid="project-bar"]')?.innerText.includes('有未保存的修改')`,
  300_000,
  "project save",
);
await waitFor(
  `(() => {
    const bar = document.querySelector('[data-testid="project-bar"]');
    return bar && (bar.innerText.includes('已保存') || bar.innerText.includes('Saved'));
  })()`,
  60_000,
  "saved status",
);
const catalog = await evaluate(`new Promise((resolve, reject) => {
  const request = indexedDB.open('lumina-project-files-v1', 1);
  request.onerror = () => reject(request.error);
  request.onsuccess = () => {
    const db = request.result;
    const tx = db.transaction('files', 'readonly');
    const all = tx.objectStore('files').getAll();
    all.onerror = () => reject(all.error);
    all.onsuccess = () => resolve(all.result.map((entry) => ({
      name: entry.name,
      bytes: entry.bytes?.byteLength ?? 0,
      projectId: entry.projectId,
    })));
  };
})`);
console.log("catalog after save", JSON.stringify(catalog));

// Reload and reopen from the local project center, not from a file import.
await send("Page.reload", { ignoreCache: false });
await waitFor("document.readyState === 'complete'", 60_000, "reload");
await new Promise((resolve) => setTimeout(resolve, 4_000));
await evaluate(
  `document.querySelector('[data-testid="project-bar"] button')?.click()`,
);
await waitFor("!!document.querySelector('dialog[open]')", 30_000, "reopened project center");
await waitFor(
  `document.querySelector('dialog[open]')?.innerText.includes(${JSON.stringify(MARKER)})`,
  60_000,
  "saved project in local catalog",
);
const entryFound = await evaluate(`(() => {
  const dialog = document.querySelector('dialog[open]');
  const article = [...dialog.querySelectorAll('article')].find(
    (item) => item.innerText.includes(${JSON.stringify(MARKER)})
  );
  if (!article) return false;
  article.querySelector('button')?.click();
  return true;
})()`);
if (!entryFound) {
  throw new Error(`Saved project ${MARKER} not found in the local project center`);
}
await new Promise((resolve) => setTimeout(resolve, 800));
const openedSupported = await evaluate(`(() => {
  const button = [...document.querySelectorAll('dialog[open] button')].find(
    (item) => item.innerText.replace(/\\s+/g, ' ').trim() === '打开支持的部分'
  );
  button?.click();
  return Boolean(button);
})()`);
if (openedSupported) await new Promise((resolve) => setTimeout(resolve, 1_000));
// A reload may restore a recovery draft first. Accept discarding that draft
// so the click opens the saved project instead of leaving the dialog pending.
const discarded = await evaluate(`(() => {
  if (!document.body.innerText.includes('保存当前修改？')) return false;
  const target = [...document.querySelectorAll('dialog[open] button')].find(
    (button) => button.innerText.replace(/\\s+/g, ' ').trim() === '放弃'
  );
  target?.click();
  return Boolean(target);
})()`);
if (discarded) await new Promise((resolve) => setTimeout(resolve, 1_000));
await waitFor(
  `document.querySelector('[data-testid="project-bar"]')?.innerText.includes(${JSON.stringify(MARKER)})`,
  300_000,
  "project reopen",
);
await waitFor(
  "document.body.innerText.includes('已选耗材: 4')",
  300_000,
  "project converter state",
);
await new Promise((resolve) => setTimeout(resolve, 1_000));

const restored = await evaluate(`(() => {
  const checked = (text) => {
    const label = [...document.querySelectorAll('label')].find(
      (item) => item.textContent.includes(text)
    );
    const row = label?.closest('div');
    const input = row?.querySelector('input[type="checkbox"]');
    return Boolean(input?.checked);
  };
  return {
    name: document.querySelector('[data-testid="project-bar"]')?.innerText ?? '',
    outline: checked('启用外轮廓'),
    loop: checked('添加挂件环'),
    relief: checked('启用浮雕'),
    heightmapAsset: document.body.textContent.includes('heightmap.png'),
    body: document.body.textContent,
  };
})()`);
if (!restored.outline || !restored.loop || !restored.relief) {
  throw new Error(`Geometry settings not restored: ${JSON.stringify(restored)}`);
}
if (!restored.heightmapAsset) {
  throw new Error("Heightmap filename is not visible after project reopen");
}

// Use the shared ActionBar preview and wait for its bridge layer strip.
const previousLayerImages = await evaluate(
  `document.querySelectorAll('[data-testid="action-layer-strip"] img').length`,
);
await evaluate(`(() => {
  const preview = [...document.querySelectorAll('[data-tutorial="preview-button"] button')].find(
    (button) => button.innerText.replace(/\\s+/g, ' ').trim() === '预览'
  );
  preview?.click();
})()`);
await waitFor(
  `document.querySelectorAll('[data-testid="action-layer-strip"] img').length > ${previousLayerImages} || document.querySelectorAll('[data-testid="action-layer-strip"] img').length > 0`,
  600_000,
  "new bridge preview layer strip",
);
const preview = await evaluate(`(() => ({
  scene: Boolean(document.querySelector('[data-testid="scene3d-container"]')),
  canvas: Boolean(document.querySelector('[data-testid="scene3d-container"] canvas')),
  layers: document.querySelectorAll('[data-testid="action-layer-strip"] img').length,
  alerts: [...document.querySelectorAll('[role="alert"]')].map((item) => item.innerText),
}))()`);
if (!preview.scene || !preview.canvas) throw new Error("Shared Scene3D center did not mount");
if (preview.alerts.length > 0) throw new Error(`Preview reported an error: ${preview.alerts.join(' | ')}`);

await waitFor(
  `(() => {
    const button = [...document.querySelectorAll('[data-tutorial="print-output"] button')].find(
      (item) => /生成并下载|下载 3MF/.test(item.innerText)
    );
    return Boolean(button && !button.disabled);
  })()`,
  120_000,
  "generate enabled",
);
const existingDownloads = new Set(await fs.readdir(downloads).catch(() => []));
await evaluate(`(() => {
  const button = [...document.querySelectorAll('[data-tutorial="print-output"] button')].find(
    (item) => /生成并下载|下载 3MF/.test(item.innerText)
  );
  button?.click();
})()`);
let generated = null;
for (let attempt = 0; attempt < 1_800; attempt += 1) {
  const files = (await fs.readdir(downloads).catch(() => [])).filter(
    (name) => !existingDownloads.has(name),
  );
  if (files.length > 0) {
    const file = path.join(downloads, files[0]);
    const bytes = await fs.readFile(file);
    if (bytes.byteLength > 4 && bytes.subarray(0, 2).toString() === "PK") {
      const target = path.join(OUT_DIR, "generated.3mf");
      await fs.rename(file, target);
      generated = { file: target, bytes: (await fs.stat(target)).size };
      break;
    }
  }
  if (attempt === 60) {
    const resultLink = await evaluate(`(() => {
      const link = [...document.querySelectorAll('a[download]')].find(
        (item) => /下载|Download/.test(item.innerText)
      );
      if (!link) return null;
      const href = link.getAttribute('href') ?? '';
      if (!href || href === '#') return null;
      link.click();
      return href;
    })()`);
    if (resultLink) console.log("clicked retained download", resultLink);
  }
  await new Promise((resolve) => setTimeout(resolve, 500));
}
if (!generated) {
  const state = await evaluate(`JSON.stringify({
    alerts: [...document.querySelectorAll('[role="alert"]')].map((item) => item.innerText),
    body: document.body.innerText.slice(-2000),
    links: [...document.querySelectorAll('a[download]')].map((item) => ({ text: item.innerText, href: item.getAttribute('href') })),
  })`);
  throw new Error(`No new 3MF download after Generate: ${state}`);
}
generated.entries = await downloaded3mfEntries(generated.file);
console.log("generated", JSON.stringify(generated));

const pageBackend = await evaluate("window.__backendRequests ?? []");
const networkBackend = requests.filter((url) =>
  /\/api(?:\/|$)|\/health|\/convert|\/extractor/.test(url),
);
if (pageBackend.length > 0 || networkBackend.length > 0) {
  throw new Error(
    `Backend network requests observed: page=${JSON.stringify(pageBackend)} network=${JSON.stringify(networkBackend)}`,
  );
}

const report = {
  ok: true,
  marker: MARKER,
  staticUrl: STATIC_URL,
  dark: await evaluate("document.documentElement.classList.contains('dark')"),
  restored: {
    nameIncludesMarker: restored.name.includes(MARKER),
    outline: restored.outline,
    loop: restored.loop,
    relief: restored.relief,
    heightmapAsset: restored.heightmapAsset,
  },
  preview: {
    scene: preview.scene,
    canvas: preview.canvas,
    layers: preview.layers,
    alerts: preview.alerts,
  },
  generated,
  pageBackend,
  networkBackend,
  requests,
  consoleMessages: consoleMessages.slice(-80),
};
await fs.writeFile(path.join(OUT_DIR, "report.json"), JSON.stringify(report, null, 2));
await send("Page.captureScreenshot", { format: "png" }).then(({ data }) =>
  fs.writeFile(path.join(OUT_DIR, "result.png"), Buffer.from(data, "base64")),
);
const summary = {
  ok: true,
  marker: MARKER,
  staticUrl: STATIC_URL,
  dark: report.dark,
  restored: report.restored,
  preview: report.preview,
  generated: report.generated,
  pageBackend: report.pageBackend,
  networkBackend: report.networkBackend,
};
console.log(JSON.stringify(summary, null, 2));
ws.close();
