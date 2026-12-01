#!/usr/bin/env node
/*
 * Copy the locally installed material archives into the Vite public tree so a
 * browser-only build can load them without the Python backend.
 *
 * Only material.json and stage_A_parameters.json are needed by the local
 * catalog builder and the material picker. The generated catalog uses the same
 * shape as /extractor/gradient-card-materials, with static file URLs.
 *
 * Some archives were written by Python's json module and contain bare
 * Infinity/NaN tokens. They are copied byte-for-byte; only the metadata parse
 * substitutes null for those tokens.
 */
import { cp, mkdir, readdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { zipSync } from "fflate";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const FRONTEND = path.resolve(HERE, "..");
const SOURCE = path.resolve(
  process.env.LUMINA_OFFLINE_MATERIALS_SOURCE ||
    path.join(FRONTEND, "..", "materials"),
);
const DEST = path.join(FRONTEND, "public", "offline-materials");
const DATA_ARCHIVE = path.join(FRONTEND, "public", "wasm-local", "python-data.zip");
const DATA_ARCHIVE_MTIME = new Date(1980, 0, 1, 0, 0, 0);

function encodedPath(relative) {
  return relative
    .split("/")
    .map((segment) => encodeURIComponent(segment))
    .join("/");
}

async function findMaterialDirs(root) {
  const out = [];
  async function walk(dir) {
    for (const entry of await readdir(dir, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue;
      const full = path.join(dir, entry.name);
      try {
        await stat(path.join(full, "material.json"));
        await stat(path.join(full, "stage_A_parameters.json"));
        out.push(full);
        continue;
      } catch {
        await walk(full);
      }
    }
  }
  await walk(root);
  return out;
}

/**
 * Replace Python-only non-finite number tokens with null outside JSON strings.
 * The token replacement keeps the rest of the document byte-identical, so the
 * parsed object is only used for picker metadata.
 */
function parseArchive(text) {
  let out = "";
  let inString = false;
  let escaped = false;
  for (let i = 0; i < text.length; i += 1) {
    const char = text[i];
    if (inString) {
      out += char;
      if (escaped) escaped = false;
      else if (char === "\\") escaped = true;
      else if (char === '"') inString = false;
      continue;
    }
    if (char === '"') {
      inString = true;
      out += char;
      continue;
    }
    if (char === "-" && text.startsWith("-Infinity", i)) {
      out += "null";
      i += 8;
      continue;
    }
    if (char === "I" && text.startsWith("Infinity", i)) {
      out += "null";
      i += 7;
      continue;
    }
    if (char === "N" && text.startsWith("NaN", i)) {
      out += "null";
      i += 2;
      continue;
    }
    out += char;
  }
  return JSON.parse(out);
}

function textOrNull(value) {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return trimmed || null;
}

function finiteNumberOrNull(value) {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

function estimatedRgb(materialSummary) {
  const values = Array.isArray(materialSummary.estimated_rgb)
    ? materialSummary.estimated_rgb.slice(0, 3)
    : [];
  if (
    values.length !== 3 ||
    !values.every((value) => typeof value === "number" && Number.isFinite(value))
  ) {
    return [255, 255, 255];
  }
  return values.map((value) => Math.max(0, Math.min(255, Math.round(value))));
}

function resolveMaterialType(archive, materialName, relative) {
  const explicit = textOrNull(archive.material_type);
  if (explicit) return { material_type: explicit.toUpperCase(), material_type_source: "archive" };

  const haystack = `${materialName} ${relative}`;
  for (const candidate of ["PETG", "PLA"]) {
    if (new RegExp(`(?<![A-Za-z0-9])${candidate}(?![A-Za-z0-9])`, "i").test(haystack)) {
      return { material_type: candidate, material_type_source: "legacy_name" };
    }
  }
  return { material_type: null, material_type_source: null };
}

function materialEntry(directory, archive) {
  const relative = path.relative(SOURCE, directory).split(path.sep).join("/");
  const summary =
    archive.material_summary && typeof archive.material_summary === "object"
      ? archive.material_summary
      : {};
  const fitSummary =
    archive.fit_summary && typeof archive.fit_summary === "object"
      ? archive.fit_summary
      : {};
  const overallValidation =
    fitSummary.overall_validation && typeof fitSummary.overall_validation === "object"
      ? fitSummary.overall_validation
      : {};
  let brand = null;
  if ("brand" in archive) brand = textOrNull(archive.brand);
  else if (relative.includes("/")) brand = relative.split("/")[0] || null;

  const materialName =
    typeof archive.material_name === "string" && archive.material_name.trim()
      ? archive.material_name
      : path.basename(directory);
  const materialType = resolveMaterialType(archive, materialName, relative);
  const verificationRuns = Array.isArray(archive.verification_runs)
    ? archive.verification_runs
    : [];
  const verificationCount =
    (Number.isInteger(archive.verification_count) && archive.verification_count) ||
    verificationRuns.length ||
    1;
  const encoded = encodedPath(relative);
  return {
    material_name: materialName,
    display: null,
    directory_name: relative,
    brand,
    ...materialType,
    material_product_id: textOrNull(archive.material_product_id),
    material_profile_id: textOrNull(archive.material_profile_id),
    contributor_name: textOrNull(archive.contributor_name),
    created_at: textOrNull(archive.created_at),
    updated_at: textOrNull(archive.updated_at) ?? textOrNull(archive.created_at),
    material_file_url: `/offline-materials/${encoded}/material.json`,
    stage_a_params_url: `/offline-materials/${encoded}/stage_A_parameters.json`,
    estimated_rgb: estimatedRgb(summary),
    layer_height_mm: finiteNumberOrNull(summary.layer_height_mm),
    mean_delta_e: finiteNumberOrNull(overallValidation.mean_delta_e),
    verification_count: verificationCount,
    usage_total: 0,
    sync_material_id: null,
    sync_revision_id: null,
    sync_channel: null,
    sync_official: false,
  };
}

async function main() {
  const dirs = await findMaterialDirs(SOURCE);
  if (!dirs.length) {
    throw new Error(`No material archives found below ${SOURCE}`);
  }
  await rm(DEST, { recursive: true, force: true });
  await mkdir(DEST, { recursive: true });
  const materials = [];
  const dataEntries = {};
  let bytes = 0;
  for (const directory of dirs) {
    const relative = path.relative(SOURCE, directory).split(path.sep).join("/");
    const archive = parseArchive(
      await readFile(path.join(directory, "material.json"), "utf8"),
    );
    for (const name of ["material.json", "stage_A_parameters.json"]) {
      const from = path.join(directory, name);
      const to = path.join(DEST, relative, name);
      await mkdir(path.dirname(to), { recursive: true });
      await cp(from, to);
      dataEntries[`materials/${relative}/${name}`] = [
        new Uint8Array(await readFile(from)),
        { mtime: DATA_ARCHIVE_MTIME },
      ];
      bytes += (await stat(from)).size;
    }
    materials.push(materialEntry(directory, archive));
  }
  materials.sort((left, right) => left.directory_name.localeCompare(right.directory_name));
  await writeFile(
    path.join(DEST, "catalog.json"),
    `${JSON.stringify(
      {
        status: "ok",
        message: `Offline material catalog: ${materials.length} archives`,
        materials,
      },
      null,
      2,
    )}\n`,
  );
  const dataArchive = zipSync(dataEntries, { level: 6 });
  await mkdir(path.dirname(DATA_ARCHIVE), { recursive: true });
  await writeFile(DATA_ARCHIVE, dataArchive);
  console.log(
    `offline-materials: ${materials.length} archives, ${(bytes / 1048576).toFixed(1)} MiB -> ${DEST}`,
  );
  console.log(
    `backend data archive: ${(dataArchive.byteLength / 1048576).toFixed(1)} MiB -> ${DATA_ARCHIVE}`,
  );
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
});
