#!/usr/bin/env node
/*
 * Copy the browser-local 3MF runtime into the Vite public directory.
 *
 * The runtime is developed in ~/src/lumina-wasm-kernel and is not committed
 * here: Pyodide, OpenCV, FatCat and neroued add ~40 MB.  The generated
 * public/wasm-local tree is gitignored; run this script before a build that
 * should ship the local export path.
 *
 *   node scripts/sync-wasm-local.mjs
 *   LUMINA_WASM_LOCAL_SOURCE=/path/to/lumina-wasm-kernel node scripts/sync-wasm-local.mjs
 */
import { cp, mkdir, rm, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const FRONTEND = path.resolve(HERE, "..");
const REPO = path.resolve(FRONTEND, "..");
const DEST = path.join(FRONTEND, "public", "wasm-local");
const SOURCE = path.resolve(
  process.env.LUMINA_WASM_LOCAL_SOURCE ||
    path.join(FRONTEND, "..", "..", "lumina-wasm-kernel"),
);
const INTEGRATION = path.join(SOURCE, "integration-app");

const FILES = [
  ["integration-app/pipeline-worker.js", "pipeline-worker.js"],
  ["integration-app/mesh-worker.js", "mesh-worker.js"],
  ["integration-app/mesher.mjs", "mesher.mjs"],
  ["integration-app/threemf.mjs", "threemf.mjs"],
  ["integration-app/zip.mjs", "zip.mjs"],
  ["integration-app/catalog_builder.py", "catalog_builder.py"],
  ["integration-app/vendor/fflate.js", "vendor/fflate.js"],
  ["integration-app/offline-runtime/vendor/LICENSES.md", "offline-runtime/vendor/LICENSES.md"],
  ["rust-kernel/target/wasm32-unknown-unknown/release/lumina_search_kernel.wasm", "wasm/lumina_search_kernel.wasm"],
  ["data/target_lab.f64", "data/target_lab.f64"],
  ["data/target_srgb.u8", "data/target_srgb.u8"],
  ["results/expected_indices.i64", "results/expected_indices.i64"],
  ["results/expected_values.f64", "results/expected_values.f64"],
  ["results/expected_fixed.f64", "results/expected_fixed.f64"],
  ["integration-app/validation/saved-catalog.json", "validation/saved-catalog.json"],
];

const DIRECTORIES = [
  ["integration-app/vendor/neroued", "vendor/neroued"],
  ["integration-app/vendor/fatcat", "vendor/fatcat"],
  ["integration-app/offline-runtime/vendor/licenses", "offline-runtime/vendor/licenses"],
  ["integration-app/offline-runtime/vendor/pyodide/v0.28.0", "offline-runtime/vendor/pyodide/v0.28.0"],
];

// Tracked app-side patches for the kernel runtime. They are the source of
// truth for the local 6-color changes and overlay the kernel copies after the
// seed files are copied.
const OVERRIDES = [
  ["src/wasmLocal/runtime-overrides/mesh-worker.js", "mesh-worker.js"],
  ["src/wasmLocal/runtime-overrides/pipeline-worker.js", "pipeline-worker.js"],
];

// Shared Python modules imported by the worker come from the app checkout,
// never from the generated public tree.
const PYTHON_FILES = [
  [path.join(REPO, "api/structured_logging.py"), "python/api/structured_logging.py"],
  [path.join(REPO, "config.py"), "python/config.py"],
  [path.join(REPO, "core/isolated_pixel_cleanup.py"), "python/core/isolated_pixel_cleanup.py"],
  [path.join(REPO, "core/native_reference.py"), "python/core/native_reference.py"],
  [path.join(REPO, "core/predictive_lut.py"), "python/core/predictive_lut.py"],
  [path.join(REPO, "core/recipe_order.py"), "python/core/recipe_order.py"],
  [path.join(REPO, "core/pipeline/__init__.py"), "python/core/pipeline/__init__.py"],
  [path.join(REPO, "core/pipeline/processing_ops/__init__.py"), "python/core/pipeline/processing_ops/__init__.py"],
  [path.join(REPO, "core/pipeline/processing_ops/dynamic_range_compressor.py"), "python/core/pipeline/processing_ops/dynamic_range_compressor.py"],
  [path.join(REPO, "utils/lut_manager.py"), "python/utils/lut_manager.py"],
  [path.join(FRONTEND, "src/wasmLocal/python-bridge/local_algorithms.py"), "python/local_algorithms.py"],
  [path.join(FRONTEND, "src/wasmLocal/python-bridge/local_lut_bridge.py"), "python/local_lut_bridge.py"],
];

// LUT recipe assets stay in this repository; Pyodide reads them through
// config.get_asset_path() from the copied python/assets directory.
const PYTHON_ASSETS = [
  [path.join(REPO, "assets/smart_6color_stacks.npy"), "python/assets/smart_6color_stacks.npy"],
  [path.join(REPO, "assets/smart_8color_stacks.npy"), "python/assets/smart_8color_stacks.npy"],
];

async function fileSize(file) {
  try {
    return (await stat(file)).size;
  } catch {
    return 0;
  }
}

async function main() {
  const marker = path.join(INTEGRATION, "pipeline-worker.js");
  if (!(await fileSize(marker))) {
    throw new Error(
      `WASM local runtime not found at ${INTEGRATION}; set LUMINA_WASM_LOCAL_SOURCE`,
    );
  }
  await rm(DEST, { recursive: true, force: true });
  await mkdir(DEST, { recursive: true });

  let bytes = 0;
  let count = 0;
  for (const [source, target] of FILES) {
    const from = path.join(SOURCE, source);
    const to = path.join(DEST, target);
    const size = await fileSize(from);
    if (!size) throw new Error(`missing runtime file: ${from}`);
    await mkdir(path.dirname(to), { recursive: true });
    await cp(from, to);
    bytes += size;
    count += 1;
  }
  for (const [source, target] of DIRECTORIES) {
    const from = path.join(SOURCE, source);
    const to = path.join(DEST, target);
    await cp(from, to, { recursive: true });
  }
  for (const [source, target] of OVERRIDES) {
    const from = path.join(FRONTEND, source);
    const to = path.join(DEST, target);
    const size = await fileSize(from);
    if (!size) throw new Error(`missing runtime override: ${from}`);
    await cp(from, to);
    bytes += size;
    count += 1;
  }
  for (const [from, target] of PYTHON_FILES) {
    const to = path.join(DEST, target);
    const size = await fileSize(from);
    if (!size) throw new Error(`missing python bridge file: ${from}`);
    await mkdir(path.dirname(to), { recursive: true });
    await cp(from, to);
    bytes += size;
    count += 1;
  }
  for (const [from, target] of PYTHON_ASSETS) {
    const to = path.join(DEST, target);
    const size = await fileSize(from);
    if (!size) throw new Error(`missing python LUT asset: ${from}`);
    await mkdir(path.dirname(to), { recursive: true });
    await cp(from, to);
    bytes += size;
    count += 1;
  }

  // Count the copied tree exactly once so the log is useful when the runtime
  // grows (Pyodide and FatCat dominate).
  const { readdir } = await import("node:fs/promises");
  async function walk(dir, prefix = "") {
    let total = 0;
    let files = 0;
    const paths = [];
    for (const entry of await readdir(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      const relative = prefix ? `${prefix}/${entry.name}` : entry.name;
      if (entry.isDirectory()) {
        const child = await walk(full, relative);
        total += child.bytes;
        files += child.files;
        paths.push(...child.paths);
      } else {
        total += await fileSize(full);
        files += 1;
        paths.push(relative);
      }
    }
    return { bytes: total, files, paths };
  }
  const tree = await walk(DEST);
  await writeFile(
    path.join(DEST, "manifest.json"),
    `${JSON.stringify(
      {
        schema: "lumina-wasm-local-v1",
        source: path.basename(SOURCE),
        syncedAt: new Date().toISOString(),
        files: tree.files,
        // Relative to /wasm-local/. The service worker prefetches this list so
        // the local export can run offline after one online load.
        fileList: tree.paths.sort(),
        bytes: tree.bytes,
      },
      null,
      2,
    )}\n`,
  );
  const mib = (tree.bytes / 1048576).toFixed(1);
  console.log(`wasm-local: ${tree.files} files, ${mib} MiB -> ${DEST}`);
  console.log(`tracked files copied: ${count} (${(bytes / 1048576).toFixed(1)} MiB)`);
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
});
