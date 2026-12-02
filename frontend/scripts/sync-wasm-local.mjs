#!/usr/bin/env node
/*
 * Copy the browser-local 3MF runtime into the Vite public directory.
 *
 * The runtime is developed in ~/src/lumina-wasm-kernel and is not committed
 * here: Pyodide, OpenCV, FatCat and neroued add ~40 MB.  The generated
 * public/wasm-local tree is gitignored; run this script before a build that
 * should ship the local export path.
 *
 *   node scripts/sync-wasm-local.mjs              copy into public/wasm-local
 *   node scripts/sync-wasm-local.mjs --check      copy to a temp dir and verify
 *   node scripts/sync-wasm-local.mjs --update-lock  record a reviewed baseline
 *   LUMINA_WASM_LOCAL_SOURCE=/path/to/lumina-wasm-kernel node scripts/sync-wasm-local.mjs
 *   LUMINA_WASM_LOCAL_WHEELS=/path/to/local-backend-wheels.json node scripts/sync-wasm-local.mjs
 *
 * wasm-local.lock.json records the SHA-256 of every kernel runtime file and
 * tracked worker override. A kernel update fails before copying until the
 * override was reviewed and the lock was regenerated deliberately.
 */
import { cp, mkdir, mkdtemp, readFile, readdir, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { zipSync } from "fflate";

import {
  compareHashes,
  hashTree,
  readLock,
  sha256File,
  writeLock,
} from "./wasm-local-lock.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const FRONTEND = path.resolve(HERE, "..");
const REPO = path.resolve(FRONTEND, "..");
const DEST = path.join(FRONTEND, "public", "wasm-local");
const SOURCE = path.resolve(
  process.env.LUMINA_WASM_LOCAL_SOURCE ||
    path.join(FRONTEND, "..", "..", "lumina-wasm-kernel"),
);
const INTEGRATION = path.join(SOURCE, "integration-app");
const LOCK_FILE = process.env.LUMINA_WASM_LOCAL_LOCK
  ? path.resolve(process.env.LUMINA_WASM_LOCAL_LOCK)
  : path.join(HERE, "wasm-local.lock.json");
const WHEEL_MANIFEST_FILE = process.env.LUMINA_WASM_LOCAL_WHEELS
  ? path.resolve(process.env.LUMINA_WASM_LOCAL_WHEELS)
  : path.join(HERE, "local-backend-wheels.json");

const USAGE = `usage: node scripts/sync-wasm-local.mjs [--check | --update-lock]

  (no flag)     copy the locked runtime into public/wasm-local
  --check       copy into a temporary directory and verify lock hashes
  --update-lock record the current kernel/override/generated hashes after review`;

export const FILES = [
  ["integration-app/pipeline-worker.js", "pipeline-worker.js"],
  ["integration-app/mesh-worker.js", "mesh-worker.js"],
  ["integration-app/threemf.mjs", "threemf.mjs"],
  ["integration-app/zip.mjs", "zip.mjs"],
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

export const DIRECTORIES = [
  ["integration-app/vendor/neroued", "vendor/neroued"],
  ["integration-app/vendor/fatcat", "vendor/fatcat"],
  ["integration-app/offline-runtime/vendor/licenses", "offline-runtime/vendor/licenses"],
  ["integration-app/offline-runtime/vendor/pyodide/v0.28.0", "offline-runtime/vendor/pyodide/v0.28.0"],
  ["integration-app/offline-runtime/vendor/python-packages", "offline-runtime/vendor/python-packages"],
];

// Runtime scripts that are now replaced by the shared Python adapter. The
// kernel keeps them for its own e2e fixture; the local runtime does not copy
// them.
const RUNTIME_EXCLUDES = new Set([
  "vendor/fatcat/fatcat_compose.py",
  "vendor/fatcat/make_thumbnails.py",
  "vendor/fatcat/tower_adapter.py",
  "vendor/fatcat/wipe_tower_placement.py",
]);

// Tracked app-side patches for the kernel runtime. They are the source of
// truth for the local LUT and separate-backing changes and overlay the kernel
// copies after the seed files are copied.
const OVERRIDES = [
  ["src/wasmLocal/runtime-overrides/mesh-worker.js", "mesh-worker.js"],
  ["src/wasmLocal/runtime-overrides/pipeline-worker.js", "pipeline-worker.js"],
];

// Shared Python modules imported by the worker come from the app checkout,
// never from the generated public tree.
export const PYTHON_FILES = [
  [path.join(REPO, "api/structured_logging.py"), "python/api/structured_logging.py"],
  [path.join(REPO, "config.py"), "python/config.py"],
  [path.join(REPO, "core/color_modes.py"), "python/core/color_modes.py"],
  [path.join(REPO, "core/filament_display.py"), "python/core/filament_display.py"],
  [path.join(REPO, "core/isolated_pixel_cleanup.py"), "python/core/isolated_pixel_cleanup.py"],
  [path.join(REPO, "core/layered_meshing.py"), "python/core/layered_meshing.py"],
  [path.join(REPO, "core/layered_z.py"), "python/core/layered_z.py"],
  [path.join(REPO, "core/layer_stack_meshing.py"), "python/core/layer_stack_meshing.py"],
  [path.join(REPO, "core/mesh_export_parts.py"), "python/core/mesh_export_parts.py"],
  [path.join(REPO, "core/color_matching_hue_aware.py"), "python/core/color_matching_hue_aware.py"],
  [path.join(REPO, "core/custom_3mf_templates.py"), "python/core/custom_3mf_templates.py"],
  [path.join(REPO, "core/errors.py"), "python/core/errors.py"],
  [path.join(REPO, "core/five_color_combination.py"), "python/core/five_color_combination.py"],
  [path.join(REPO, "core/five_color_loader.py"), "python/core/five_color_loader.py"],
  [path.join(REPO, "core/lut_board_preview.py"), "python/core/lut_board_preview.py"],
  [path.join(REPO, "core/lut_card_layout.py"), "python/core/lut_card_layout.py"],
  [path.join(REPO, "core/lut_merger.py"), "python/core/lut_merger.py"],
  [path.join(REPO, "core/lut_details/__init__.py"), "python/core/lut_details/__init__.py"],
  [path.join(REPO, "core/lut_details/aliases.py"), "python/core/lut_details/aliases.py"],
  [path.join(REPO, "core/lut_details/catalog.py"), "python/core/lut_details/catalog.py"],
  [path.join(REPO, "core/lut_details/identity.py"), "python/core/lut_details/identity.py"],
  [path.join(REPO, "core/lut_details/parser.py"), "python/core/lut_details/parser.py"],
  [path.join(REPO, "core/lut_details/service.py"), "python/core/lut_details/service.py"],
  [path.join(REPO, "core/machine_process_overlay.py"), "python/core/machine_process_overlay.py"],
  [path.join(REPO, "core/machine_registry.py"), "python/core/machine_registry.py"],
  [path.join(REPO, "core/material_archive_params.py"), "python/core/material_archive_params.py"],
  [path.join(REPO, "core/material_candidate_sampling.py"), "python/core/material_candidate_sampling.py"],
  [path.join(REPO, "core/material_candidate_universe.py"), "python/core/material_candidate_universe.py"],
  [path.join(REPO, "core/material_color_solver.py"), "python/core/material_color_solver.py"],
  [path.join(REPO, "core/material_layer_dp.py"), "python/core/material_layer_dp.py"],
  [path.join(REPO, "core/material_lut_synthesis.py"), "python/core/material_lut_synthesis.py"],
  [path.join(REPO, "core/material_palette_order.py"), "python/core/material_palette_order.py"],
  [path.join(REPO, "core/native_reference.py"), "python/core/native_reference.py"],
  [path.join(REPO, "core/predictive_lut.py"), "python/core/predictive_lut.py"],
  [path.join(REPO, "core/recipe_order.py"), "python/core/recipe_order.py"],
  [path.join(REPO, "core/pipeline/__init__.py"), "python/core/pipeline/__init__.py"],
  [path.join(REPO, "core/pipeline/processing_ops/__init__.py"), "python/core/pipeline/processing_ops/__init__.py"],
  [path.join(REPO, "core/pipeline/processing_ops/bilateral_filter.py"), "python/core/pipeline/processing_ops/bilateral_filter.py"],
  [path.join(REPO, "core/pipeline/processing_ops/color_histogram.py"), "python/core/pipeline/processing_ops/color_histogram.py"],
  [path.join(REPO, "core/pipeline/processing_ops/dynamic_range_compressor.py"), "python/core/pipeline/processing_ops/dynamic_range_compressor.py"],
  [path.join(REPO, "core/pipeline/processing_ops/kmeans_quantizer.py"), "python/core/pipeline/processing_ops/kmeans_quantizer.py"],
  [path.join(REPO, "core/pipeline/processing_ops/lut_color_matcher.py"), "python/core/pipeline/processing_ops/lut_color_matcher.py"],
  [path.join(REPO, "core/pipeline/processing_ops/median_filter.py"), "python/core/pipeline/processing_ops/median_filter.py"],
  [path.join(REPO, "core/pipeline/processing_ops/raster_quantize.py"), "python/core/pipeline/processing_ops/raster_quantize.py"],
  [path.join(REPO, "core/pipeline/processing_ops/raster_scale.py"), "python/core/pipeline/processing_ops/raster_scale.py"],
  [path.join(REPO, "core/pipeline/preview_color_utils.py"), "python/core/pipeline/preview_color_utils.py"],
  [path.join(REPO, "core/recipe_swatch.py"), "python/core/recipe_swatch.py"],
  [path.join(REPO, "core/template_material_mapping.py"), "python/core/template_material_mapping.py"],
  [path.join(REPO, "core/wipe_tower_placement.py"), "python/core/wipe_tower_placement.py"],
  [path.join(REPO, "utils/fatcat_metadata.py"), "python/utils/fatcat_metadata.py"],
  [path.join(REPO, "utils/lut_manager.py"), "python/utils/lut_manager.py"],
  [path.join(REPO, "utils/slicer_3mf_support.py"), "python/utils/slicer_3mf_support.py"],
  [path.join(FRONTEND, "src/wasmLocal/python-bridge/local_algorithms.py"), "python/local_algorithms.py"],
  [path.join(FRONTEND, "src/wasmLocal/python-bridge/local_catalog.py"), "python/local_catalog.py"],
  [path.join(FRONTEND, "src/wasmLocal/python-bridge/local_fatcat.py"), "python/local_fatcat.py"],
  [path.join(FRONTEND, "src/wasmLocal/python-bridge/local_lut_bridge.py"), "python/local_lut_bridge.py"],
  [path.join(FRONTEND, "src/wasmLocal/python-bridge/local_mesh.py"), "python/local_mesh.py"],
  [path.join(FRONTEND, "src/wasmLocal/python-bridge/local_pipeline.py"), "python/local_pipeline.py"],
  [path.join(FRONTEND, "src/wasmLocal/python-bridge/local_template.py"), "python/local_template.py"],
];

// LUT recipe assets stay in this repository; Pyodide reads them through
// config.get_asset_path() from the copied python/assets directory.
export const PYTHON_ASSETS = [
  [path.join(REPO, "assets/lut_details_aliases.json"), "python/assets/lut_details_aliases.json"],
  [path.join(REPO, "machine_registry/registry.json"), "python/machine_registry/registry.json"],
  [path.join(REPO, "assets/smart_5color_stacks.npy"), "python/assets/smart_5color_stacks.npy"],
  [path.join(REPO, "assets/smart_6color_stacks.npy"), "python/assets/smart_6color_stacks.npy"],
  [path.join(REPO, "assets/smart_8color_stacks.npy"), "python/assets/smart_8color_stacks.npy"],
];

// The generic local backend imports the backend application tree from one
// deterministic archive. Static Python files are read from the app checkout;
// vendored third-party wheels stay in offline-runtime/vendor.
const PYTHON_APP_ARCHIVE = "python-app.zip";
const PYTHON_APP_PACKAGE_DIRS = ["api", "core", "utils"];
const PYTHON_APP_EXTRA_FILES = [
  "config.py",
  "machine_registry/registry.json",
  "assets/lut_details_aliases.json",
  "assets/legacy-lut-migration.json",
  "assets/smart_5color_stacks.npy",
  "assets/smart_6color_stacks.npy",
  "assets/smart_8color_stacks.npy",
];
const APP_ARCHIVE_MTIME = new Date(1980, 0, 1, 0, 0, 0);

async function walkAppFiles(directory, prefix) {
  const collected = [];
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    if (entry.name === "__pycache__" || entry.name.endsWith(".pyc")) continue;
    const full = path.join(directory, entry.name);
    const relative = `${prefix}/${entry.name}`;
    if (entry.isDirectory()) {
      collected.push(...(await walkAppFiles(full, relative)));
    } else if (entry.isFile()) {
      collected.push([relative, full]);
    }
  }
  return collected;
}

async function pythonAppFiles() {
  const files = [];
  for (const directory of PYTHON_APP_PACKAGE_DIRS) {
    files.push(...(await walkAppFiles(path.join(REPO, directory), directory)));
  }
  for (const relative of PYTHON_APP_EXTRA_FILES) {
    files.push([relative, path.join(REPO, relative)]);
  }
  return files.sort(([left], [right]) => left.localeCompare(right));
}

async function writePythonAppArchive(dest) {
  const entries = {};
  for (const [relative, source] of await pythonAppFiles()) {
    entries[relative] = [new Uint8Array(await readFile(source)), { mtime: APP_ARCHIVE_MTIME }];
  }
  const archive = zipSync(entries, { level: 6 });
  await writeFile(path.join(dest, PYTHON_APP_ARCHIVE), archive);
  return archive.byteLength;
}

async function fileSize(file) {
  try {
    return (await stat(file)).size;
  } catch {
    return 0;
  }
}

async function requireFile(file, label) {
  if (!(await fileSize(file))) throw new Error(`missing ${label}: ${file}`);
}

async function assertRuntimeSource() {
  await requireFile(
    path.join(INTEGRATION, "pipeline-worker.js"),
    "WASM local runtime (set LUMINA_WASM_LOCAL_SOURCE)",
  );
}

async function assertLocalBackendWheels() {
  const manifest = JSON.parse(await readFile(WHEEL_MANIFEST_FILE, "utf-8"));
  const wheelDirectory = path.join(
    SOURCE,
    "integration-app/offline-runtime/vendor/python-packages",
  );
  for (const wheel of manifest.wheels) {
    const file = path.join(wheelDirectory, wheel.file);
    let actual = "";
    try {
      actual = await sha256File(file);
    } catch {
      actual = "";
    }
    if (!actual) {
      throw new Error(
        `missing vendored local-backend wheel: ${file}\n` +
          "Copy the pinned wheel into the offline runtime before syncing.",
      );
    }
    if (actual !== wheel.sha256) {
      throw new Error(
        `vendored local-backend wheel hash mismatch: ${wheel.file}\n` +
          `  expected ${wheel.sha256}\n  actual   ${actual}`,
      );
    }
  }
}

async function copyRuntime(dest) {
  await rm(dest, { recursive: true, force: true });
  await mkdir(dest, { recursive: true });

  let bytes = 0;
  let count = 0;
  for (const [source, target] of FILES) {
    const from = path.join(SOURCE, source);
    const to = path.join(dest, target);
    const size = await fileSize(from);
    if (!size) throw new Error(`missing runtime file: ${from}`);
    await mkdir(path.dirname(to), { recursive: true });
    await cp(from, to);
    bytes += size;
    count += 1;
  }
  for (const [source, target] of DIRECTORIES) {
    const from = path.join(SOURCE, source);
    const to = path.join(dest, target);
    await cp(from, to, { recursive: true });
  }
  for (const relative of RUNTIME_EXCLUDES) {
    await rm(path.join(dest, relative), { force: true });
  }
  for (const [source, target] of OVERRIDES) {
    const from = path.join(FRONTEND, source);
    const to = path.join(dest, target);
    const size = await fileSize(from);
    if (!size) throw new Error(`missing runtime override: ${from}`);
    await cp(from, to);
    bytes += size;
    count += 1;
  }
  for (const [from, target] of PYTHON_FILES) {
    const to = path.join(dest, target);
    const size = await fileSize(from);
    if (!size) throw new Error(`missing python bridge file: ${from}`);
    await mkdir(path.dirname(to), { recursive: true });
    await cp(from, to);
    bytes += size;
    count += 1;
  }
  for (const [from, target] of PYTHON_ASSETS) {
    const to = path.join(dest, target);
    const size = await fileSize(from);
    if (!size) throw new Error(`missing python LUT asset: ${from}`);
    await mkdir(path.dirname(to), { recursive: true });
    await cp(from, to);
    bytes += size;
    count += 1;
  }
  bytes += await writePythonAppArchive(dest);
  count += 1;
  return { bytes, count };
}

async function writeManifest(dest) {
  // Count the copied tree exactly once so the log is useful when the runtime
  // grows (Pyodide and FatCat dominate).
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
  const tree = await walk(dest);
  await writeFile(
    path.join(dest, "manifest.json"),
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
  return tree;
}

async function currentKernelHashes() {
  const hashes = {};
  for (const [relative] of FILES) {
    const file = path.join(SOURCE, relative);
    await requireFile(file, "runtime file");
    hashes[relative] = await sha256File(file);
  }
  for (const [relative] of DIRECTORIES) {
    const directory = path.join(SOURCE, relative);
    let tree;
    try {
      tree = await hashTree(directory);
    } catch (error) {
      throw new Error(
        `missing runtime directory: ${directory} (${error instanceof Error ? error.message : error})`,
      );
    }
    for (const [child, hash] of Object.entries(tree)) {
      const key = `${relative}/${child}`;
      if (!RUNTIME_EXCLUDES.has(key)) hashes[key] = hash;
    }
  }
  return hashes;
}

async function currentOverrideHashes() {
  const hashes = {};
  for (const [relative] of OVERRIDES) {
    const file = path.join(FRONTEND, relative);
    await requireFile(file, "runtime override");
    hashes[relative] = await sha256File(file);
  }
  return hashes;
}

async function currentGeneratedHashes(dest) {
  const hashes = {};
  for (const [, target] of FILES) {
    hashes[target] = await sha256File(path.join(dest, target));
  }
  for (const [, target] of DIRECTORIES) {
    const tree = await hashTree(path.join(dest, target));
    for (const [child, hash] of Object.entries(tree)) {
      hashes[`${target}/${child}`] = hash;
    }
  }
  for (const [, target] of OVERRIDES) {
    hashes[target] = await sha256File(path.join(dest, target));
  }
  for (const [, target] of PYTHON_FILES) {
    hashes[target] = await sha256File(path.join(dest, target));
  }
  for (const [, target] of PYTHON_ASSETS) {
    hashes[target] = await sha256File(path.join(dest, target));
  }
  hashes[PYTHON_APP_ARCHIVE] = await sha256File(path.join(dest, PYTHON_APP_ARCHIVE));
  return hashes;
}

function throwMismatch(title, problems) {
  throw new Error(
    [
      title,
      ...problems.map((problem) => `  ${problem.replaceAll("\n", "\n  ")}`),
      "Review the worker override headers and docs/local-web-reuse-audit.md A8 before updating the baseline.",
      "Record a reviewed baseline with: node scripts/sync-wasm-local.mjs --update-lock",
    ].join("\n"),
  );
}

async function verifyBaseline(lock) {
  const problems = compareHashes(lock.kernel, await currentKernelHashes(), "kernel");
  if (problems.length) {
    throwMismatch(
      `wasm-local kernel baseline changed; refusing to use ${path.basename(LOCK_FILE)}:`,
      problems,
    );
  }
  // Overrides are this repository's source of truth, so editing them must not
  // block a build. Report the stale provenance and let the author decide when
  // to refresh it; the kernel hash above still guards unreviewed upstream drift.
  const overrideProblems = compareHashes(
    lock.overrides,
    await currentOverrideHashes(),
    "override",
  );
  if (overrideProblems.length) {
    console.warn(
      "wasm-local: worker overrides changed since the locked baseline; " +
        "review them and run --update-lock to refresh provenance.",
    );
  }
  return overrideProblems.length === 0;
}

async function verifyGenerated(lock, dest, overridesLocked = true) {
  const expected = { ...lock.generated };
  const actual = await currentGeneratedHashes(dest);
  if (!overridesLocked) {
    for (const [, target] of OVERRIDES) {
      delete expected[target];
      delete actual[target];
    }
  }
  const problems = compareHashes(expected, actual, "generated");
  if (problems.length) {
    throwMismatch(
      "wasm-local generated runtime does not match the lock:",
      problems,
    );
  }
}

async function updateLock() {
  await assertRuntimeSource();
  await assertLocalBackendWheels();
  const kernel = await currentKernelHashes();
  const overrides = await currentOverrideHashes();
  const temp = await mkdtemp(path.join(tmpdir(), "lumina-wasm-local-lock-"));
  try {
    await copyRuntime(temp);
    const generated = await currentGeneratedHashes(temp);
    await writeLock(LOCK_FILE, { kernel, overrides, generated });
    console.log(
      `wasm-local: wrote ${Object.keys(kernel).length} kernel, ` +
        `${Object.keys(overrides).length} override and ${Object.keys(generated).length} ` +
        `generated hashes -> ${LOCK_FILE}`,
    );
    console.log("Run sync-wasm-local.mjs without a flag to regenerate public/wasm-local.");
  } finally {
    await rm(temp, { recursive: true, force: true });
  }
}

async function checkRuntime(lock, overridesLocked = true) {
  const temp = await mkdtemp(path.join(tmpdir(), "lumina-wasm-local-check-"));
  try {
    await copyRuntime(temp);
    await writeManifest(temp);
    await verifyGenerated(lock, temp, overridesLocked);
  } finally {
    await rm(temp, { recursive: true, force: true });
  }
  console.log(
    `wasm-local check: ${Object.keys(lock.kernel).length} kernel, ` +
      `${Object.keys(lock.overrides).length} override and ` +
      `${Object.keys(lock.generated).length} generated hashes match ` +
      `(${path.basename(LOCK_FILE)})`,
  );
}

async function syncRuntime(lock, overridesLocked = true) {
  const { bytes, count } = await copyRuntime(DEST);
  await verifyGenerated(lock, DEST, overridesLocked);
  const tree = await writeManifest(DEST);
  const mib = (tree.bytes / 1048576).toFixed(1);
  console.log(`wasm-local: ${tree.files} files, ${mib} MiB -> ${DEST}`);
  console.log(`tracked files copied: ${count} (${(bytes / 1048576).toFixed(1)} MiB)`);
}

async function main() {
  const args = process.argv.slice(2);
  const known = new Set(["--check", "--update-lock", "--help", "-h"]);
  const unknown = args.filter((arg) => !known.has(arg));
  if (unknown.length) throw new Error(`unknown argument(s): ${unknown.join(", ")}\n${USAGE}`);
  if (args.includes("--help") || args.includes("-h")) {
    console.log(USAGE);
    return;
  }
  if (args.includes("--check") && args.includes("--update-lock")) {
    throw new Error(`--check and --update-lock cannot be combined\n${USAGE}`);
  }
  await assertRuntimeSource();
  await assertLocalBackendWheels();
  if (args.includes("--update-lock")) {
    await updateLock();
    return;
  }
  const lock = await readLock(LOCK_FILE);
  const overridesLocked = await verifyBaseline(lock);
  if (args.includes("--check")) {
    await checkRuntime(lock, overridesLocked);
    return;
  }
  await syncRuntime(lock, overridesLocked);
}

const isMain =
  process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  main().catch((error) => {
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = 1;
  });
}
