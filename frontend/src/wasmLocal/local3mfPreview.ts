/*
 * Build a compact mesh description for the browser-local 3D preview directly
 * from the generated 3MF in memory. The Production package already contains
 * one object per material in `3D/Objects/object_1.model`, the part-to-extruder
 * mapping in `Metadata/model_settings.config`, and the filament colours in
 * `Metadata/project_settings.config`. No second mesh copy or backend GLB is
 * needed.
 *
 * The mesh XML in these locally generated packages is flat and machine
 * written, so the hot vertex/triangle loops use focused regular expressions
 * instead of building a DOM for every part. This keeps the 3D switch
 * responsive and the temporary memory bounded.
 */

import { unzipSync } from "fflate";

export interface LocalPreviewPart {
  name: string;
  color: string;
  /** Zero-based filament slot, or -1 when the part has no known slot. */
  materialIndex: number;
  positions: Float32Array;
  indices: Uint16Array | Uint32Array;
}

export interface LocalPreviewScene {
  parts: LocalPreviewPart[];
  bounds: { min: [number, number, number]; max: [number, number, number] };
  vertexCount: number;
  triangleCount: number;
  /** Number of distinct filament slots used by the parsed parts. */
  materialCount: number;
}

const DEFAULT_COLORS = [
  "#E5E7EB",
  "#F87171",
  "#FBBF24",
  "#34D399",
  "#60A5FA",
  "#A78BFA",
  "#F472B6",
  "#22D3EE",
] as const;

const MODEL_SETTINGS_PATH = "Metadata/model_settings.config";
const PROJECT_SETTINGS_PATH = "Metadata/project_settings.config";
const ROOT_MODEL_PATH = "3D/3dmodel.model";
const MAX_COMPONENT_DEPTH = 12;

const OBJECT_PATTERN = /<object\b([^>]*)>([\s\S]*?)<\/object>/g;
const COMPONENT_PATTERN = /<component\b([^>]*)\/?>/g;
const BUILD_ITEM_PATTERN = /<item\b([^>]*)\/?>/g;
const PART_PATTERN = /<part\b([^>]*)>([\s\S]*?)<\/part>/g;
const METADATA_PATTERN = /<metadata\b([^>]*)\/?>/g;
const MESH_PATTERN = /<mesh\b[^>]*>([\s\S]*?)<\/mesh>/;
const VERTEX_PATTERN = /<vertex\b[^>]*?\bx="([^"]*)"[^>]*?\by="([^"]*)"[^>]*?\bz="([^"]*)"/g;
const TRIANGLE_PATTERN = /<triangle\b[^>]*?\bv1="([^"]*)"[^>]*?\bv2="([^"]*)"[^>]*?\bv3="([^"]*)"/g;

interface RawObject {
  id: string;
  name: string | null;
  body: string;
}

interface RawModel {
  text: string;
  objects: Map<string, RawObject>;
}

interface MeshReference {
  path: string;
  objectId: string;
}

interface PartMetadata {
  name: string | null;
  extruder: number | null;
}

interface ParsedMesh {
  positions: Float32Array;
  indices: Uint16Array | Uint32Array;
}

function decodeUtf8(bytes: Uint8Array): string {
  return new TextDecoder("utf-8").decode(bytes);
}

function decodeXmlValue(value: string): string {
  return value
    .replace(/&quot;/g, "\"")
    .replace(/&apos;/g, "'")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&amp;/g, "&");
}

function normalizePath(path: string): string {
  return path.replace(/\\/g, "/").replace(/^\/+/, "");
}

function normalizeColor(value: string | undefined): string | null {
  if (!value) return null;
  const match = /^#?([0-9a-f]{6})(?:[0-9a-f]{2})?$/i.exec(value.trim());
  return match ? `#${match[1].toUpperCase()}` : null;
}

function readAttribute(attributes: string, name: string): string | null {
  const match = new RegExp(
    `(?:^|\\s)${name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\s*=\\s*"([^"]*)"`,
  ).exec(attributes);
  return match ? decodeXmlValue(match[1]) : null;
}

function parseInteger(value: string | null): number | null {
  if (value == null || value.trim() === "") return null;
  const parsed = Number(value);
  return Number.isInteger(parsed) ? parsed : null;
}

function readObjects(text: string): Map<string, RawObject> {
  const objects = new Map<string, RawObject>();
  for (const match of text.matchAll(OBJECT_PATTERN)) {
    const id = readAttribute(match[1], "id");
    if (!id) continue;
    objects.set(id, {
      id,
      name: readAttribute(match[1], "name"),
      body: match[2],
    });
  }
  return objects;
}

function readModel(bytes: Uint8Array): RawModel {
  const text = decodeUtf8(bytes);
  return { text, objects: readObjects(text) };
}

function readFilamentColors(files: Record<string, Uint8Array>): string[] {
  const bytes = files[PROJECT_SETTINGS_PATH];
  if (!bytes) return [];
  try {
    const settings = JSON.parse(decodeUtf8(bytes)) as { filament_colour?: unknown };
    if (!Array.isArray(settings.filament_colour)) return [];
    return settings.filament_colour
      .map((entry) => normalizeColor(typeof entry === "string" ? entry : undefined))
      .filter((entry): entry is string => entry != null);
  } catch {
    return [];
  }
}

/**
 * Read the part list from `model_settings.config`. Local Production files use
 * `source_object_id` to point at the matching object in `object_1.model` and a
 * one-based `extruder` for the filament slot.
 */
function readPartMetadata(files: Record<string, Uint8Array>): Map<string, PartMetadata> {
  const byObjectId = new Map<string, PartMetadata>();
  const bytes = files[MODEL_SETTINGS_PATH];
  if (!bytes) return byObjectId;
  const text = decodeUtf8(bytes);
  for (const match of text.matchAll(PART_PATTERN)) {
    const values = new Map<string, string>();
    for (const metadata of match[2].matchAll(METADATA_PATTERN)) {
      const key = readAttribute(metadata[1], "key");
      const value = readAttribute(metadata[1], "value");
      if (key != null && value != null) values.set(key, value);
    }
    const sourceObjectId = values.get("source_object_id") || readAttribute(match[1], "id");
    if (!sourceObjectId) continue;
    // Generated local files list each source object once. Keep the first
    // mapping so a duplicated metadata part cannot steal another colour.
    if (!byObjectId.has(sourceObjectId)) {
      byObjectId.set(sourceObjectId, {
        name: values.get("name")?.trim() || null,
        extruder: parseInteger(values.get("extruder") ?? null),
      });
    }
  }
  return byObjectId;
}

function collectMeshReferences(
  rootPath: string,
  rootModel: RawModel,
  readModelAt: (path: string) => RawModel | null,
): MeshReference[] {
  const references: MeshReference[] = [];
  const visited = new Set<string>();

  const visitObject = (path: string, model: RawModel, objectId: string, depth: number): void => {
    if (depth > MAX_COMPONENT_DEPTH) return;
    const key = `${path}#${objectId}`;
    if (visited.has(key)) return;
    visited.add(key);
    const object = model.objects.get(objectId);
    if (!object) return;
    if (MESH_PATTERN.test(object.body)) {
      references.push({ path, objectId });
      return;
    }
    for (const component of object.body.matchAll(COMPONENT_PATTERN)) {
      const targetId = readAttribute(component[1], "objectid");
      if (!targetId) continue;
      const targetPath = normalizePath(readAttribute(component[1], "p:path") || path);
      const targetModel = readModelAt(targetPath);
      if (targetModel) visitObject(targetPath, targetModel, targetId, depth + 1);
    }
  };

  for (const item of rootModel.text.matchAll(BUILD_ITEM_PATTERN)) {
    const objectId = readAttribute(item[1], "objectid");
    if (objectId) visitObject(rootPath, rootModel, objectId, 0);
  }

  if (references.length > 0) return references;

  // A core 3MF fallback may skip the assembly and list printable meshes in the
  // build directly. Accept those too so the preview still shows the model.
  for (const objectId of rootModel.objects.keys()) {
    visitObject(rootPath, rootModel, objectId, 0);
  }
  return references;
}

function parseObjectMesh(object: RawObject): ParsedMesh | null {
  const mesh = MESH_PATTERN.exec(object.body);
  if (!mesh) return null;

  const vertexMatches = Array.from(mesh[1].matchAll(VERTEX_PATTERN));
  const triangleMatches = Array.from(mesh[1].matchAll(TRIANGLE_PATTERN));
  if (vertexMatches.length === 0 || triangleMatches.length === 0) return null;

  const positions = new Float32Array(vertexMatches.length * 3);
  for (let index = 0; index < vertexMatches.length; index += 1) {
    const match = vertexMatches[index];
    const offset = index * 3;
    positions[offset] = Number(match[1]);
    positions[offset + 1] = Number(match[2]);
    positions[offset + 2] = Number(match[3]);
    if (
      !Number.isFinite(positions[offset]) ||
      !Number.isFinite(positions[offset + 1]) ||
      !Number.isFinite(positions[offset + 2])
    ) {
      throw new Error(`Invalid vertex in object ${object.id}`);
    }
  }

  const IndexArray = vertexMatches.length <= 65536 ? Uint16Array : Uint32Array;
  const indices = new IndexArray(triangleMatches.length * 3);
  for (let index = 0; index < triangleMatches.length; index += 1) {
    const match = triangleMatches[index];
    const offset = index * 3;
    for (let corner = 0; corner < 3; corner += 1) {
      const value = Number(match[corner + 1]);
      if (!Number.isInteger(value) || value < 0 || value >= vertexMatches.length) {
        throw new Error(`Invalid triangle index in object ${object.id}`);
      }
      indices[offset + corner] = value;
    }
  }

  return { positions, indices };
}

function materialColor(
  colors: string[],
  extruder: number | null,
  fallbackIndex: number,
): { color: string; materialIndex: number } {
  const materialIndex = extruder != null && extruder >= 1 ? extruder - 1 : -1;
  const color = materialIndex >= 0 ? colors[materialIndex] : undefined;
  return {
    color:
      color ??
      colors[fallbackIndex % Math.max(1, colors.length)] ??
      DEFAULT_COLORS[fallbackIndex % DEFAULT_COLORS.length],
    materialIndex,
  };
}

function isZipArchive(bytes: Uint8Array): boolean {
  return bytes.length >= 4 && bytes[0] === 0x50 && bytes[1] === 0x4b;
}

/**
 * A separate-backing result is a ZIP of plate projects. The colour/model
 * project is the printable preview; the backing plate can remain a listed file
 * without a 3D view.
 */
function extractModelProject3mf(bytes: Uint8Array): Uint8Array | null {
  const entries = unzipSync(bytes, {
    filter: (file) => /(^|\/)plate_1_model\.3mf$/i.test(file.name) ||
      /\.3mf$/i.test(file.name),
  });
  const preferred = Object.entries(entries).find(([path]) =>
    /plate_1_model\.3mf$/i.test(path));
  if (preferred) return preferred[1];
  const first = Object.entries(entries).find(([path]) => /\.3mf$/i.test(path));
  return first ? first[1] : null;
}

/**
 * Parse a generated local 3MF into per-part typed arrays for Three.js. The
 * archive is filtered before extraction so plate thumbnails and other large
 * package entries are never inflated.
 */
export function parseLocalPreview3mf(bytes: Uint8Array): LocalPreviewScene {
  if (isZipArchive(bytes)) {
    const modelBytes = extractModelProject3mf(bytes);
    if (modelBytes) return parseLocalPreview3mf(modelBytes);
  }
  const files = unzipSync(bytes, {
    filter: (file) => {
      const name = file.name.toLowerCase();
      return name.endsWith(".model") ||
        name === MODEL_SETTINGS_PATH.toLowerCase() ||
        name === PROJECT_SETTINGS_PATH.toLowerCase();
    },
  });
  const byNormalizedPath = new Map<string, Uint8Array>();
  for (const [path, data] of Object.entries(files)) {
    byNormalizedPath.set(normalizePath(path).toLowerCase(), data);
  }
  const readBytes = (path: string): Uint8Array | null =>
    byNormalizedPath.get(normalizePath(path).toLowerCase()) ?? null;
  const modelCache = new Map<string, RawModel>();
  const readModelAt = (path: string): RawModel | null => {
    const normalized = normalizePath(path);
    const cached = modelCache.get(normalized.toLowerCase());
    if (cached) return cached;
    const data = readBytes(normalized);
    if (!data) return null;
    const model = readModel(data);
    modelCache.set(normalized.toLowerCase(), model);
    return model;
  };

  const rootBytes = readBytes(ROOT_MODEL_PATH);
  if (!rootBytes) throw new Error("3MF has no 3D/3dmodel.model");
  const rootModel = readModelAt(ROOT_MODEL_PATH);
  if (!rootModel) throw new Error("3MF has no 3D/3dmodel.model");

  let references = collectMeshReferences(ROOT_MODEL_PATH, rootModel, readModelAt);
  if (references.length === 0) {
    // Last resort: accept any model file in the package. This keeps a
    // non-standard but readable core package previewable.
    for (const path of Object.keys(files).sort()) {
      if (!path.toLowerCase().endsWith(".model")) continue;
      const normalized = normalizePath(path);
      if (normalized === ROOT_MODEL_PATH) continue;
      const model = readModelAt(normalized);
      if (!model) continue;
      references = collectMeshReferences(normalized, model, readModelAt);
      if (references.length > 0) break;
    }
  }
  if (references.length === 0) throw new Error("3MF has no printable mesh objects");

  const metadata = readPartMetadata(files);
  const colors = readFilamentColors(files);
  const parts: LocalPreviewPart[] = [];
  const min: [number, number, number] = [Infinity, Infinity, Infinity];
  const max: [number, number, number] = [-Infinity, -Infinity, -Infinity];
  let vertexCount = 0;
  let triangleCount = 0;
  const usedMaterials = new Set<number>();

  for (const reference of references) {
    const model = readModelAt(reference.path);
    if (!model) continue;
    const object = model.objects.get(reference.objectId);
    if (!object) continue;
    const part = metadata.get(reference.objectId);
    const parsed = parseObjectMesh(object);
    if (!parsed) continue;
    const assigned = materialColor(colors, part?.extruder ?? null, parts.length);
    if (assigned.materialIndex >= 0) usedMaterials.add(assigned.materialIndex);

    for (let offset = 0; offset < parsed.positions.length; offset += 3) {
      const x = parsed.positions[offset];
      const y = parsed.positions[offset + 1];
      const z = parsed.positions[offset + 2];
      if (x < min[0]) min[0] = x;
      if (y < min[1]) min[1] = y;
      if (z < min[2]) min[2] = z;
      if (x > max[0]) max[0] = x;
      if (y > max[1]) max[1] = y;
      if (z > max[2]) max[2] = z;
    }
    vertexCount += parsed.positions.length / 3;
    triangleCount += parsed.indices.length / 3;
    parts.push({
      name: part?.name || object.name?.trim() || `Part ${parts.length + 1}`,
      color: assigned.color,
      materialIndex: assigned.materialIndex,
      positions: parsed.positions,
      indices: parsed.indices,
    });
  }

  if (parts.length === 0) throw new Error("3MF has no printable mesh objects");
  if (!Number.isFinite(min[0]) || !Number.isFinite(max[0])) {
    throw new Error("3MF mesh bounds are empty");
  }

  return {
    parts,
    bounds: { min, max },
    vertexCount,
    triangleCount,
    materialCount: usedMaterials.size,
  };
}
