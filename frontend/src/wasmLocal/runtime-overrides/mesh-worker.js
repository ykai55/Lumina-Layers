/*
 * Mesh + 3MF worker for the local browser path.
 *
 * Upstream kernel baseline: integration-app/mesh-worker.js in
 * lumina-wasm-kernel, pinned by scripts/wasm-local.lock.json. This tracked
 * whole-file override carries:
 *   - the shared Pyodide mesh bridge: the browser sends palette labels and
 *     recipes, and core.layer_stack_meshing builds every material surface with
 *     the backend's core.layered_meshing implementation
 *   - requestKey/projectRole Production routing so two plate projects can ask
 *     FatCat for separate metadata
 *   - separate backing: model/backing role split, combined vs ZIP output,
 *     role-aware layer ranges and per-plate filenames
 *   - Production facts with compact part ids (viewer order + 1), assembly id
 *     equal to the used object count + 1, and the full selected palette
 *   - the local page contract: role-tagged viewerMeshes, package/projects
 *     stats, per-role progress copy and real mesh/write timings
 *
 * A recipe member of -1 is Air. The shared Python mesher keeps that cell empty
 * in that layer while its neighbours keep their geometry.
 *
 * This is a classic worker so Pyodide can use importScripts for its runtime.
 * The writer modules are ES modules and are loaded with dynamic import().
 */
"use strict";

const ASSET_BASE = new URL("./", self.location.href).href;

function assetUrl(path) {
  if (/^[a-z][a-z0-9+.-]*:/i.test(path)) return path;
  return new URL(String(path).replace(/^\/+/, ""), ASSET_BASE).href;
}

const PYODIDE_INDEX = assetUrl("offline-runtime/vendor/pyodide/v0.28.0/");
const TRIMESH_WHEEL = assetUrl(
  "offline-runtime/vendor/python-packages/trimesh-5.2.2-py3-none-any.whl",
);
const SHARED_PYTHON_MODULES = [
  "python/core/layered_meshing.py",
  "python/core/layered_z.py",
  "python/core/mesh_export_parts.py",
  "python/core/layer_stack_meshing.py",
  "python/local_mesh.py",
];

let runtime = null;
let runtimePromise = null;
let pyodidePromise = null;
let n3mfPromise = null;
const productionPending = new Map();

function now() {
  return performance.now();
}

function progress(text) {
  self.postMessage({ type: "mesh-progress", text });
}

async function fetchBytes(url) {
  const response = await fetch(url);
  if (!response.ok) throw new Error(`${url}: HTTP ${response.status}`);
  return new Uint8Array(await response.arrayBuffer());
}

async function fetchText(url) {
  const response = await fetch(url);
  if (!response.ok) throw new Error(`${url}: HTTP ${response.status}`);
  return response.text();
}

/**
 * Load the writer modules once. Dynamic import keeps the worker classic while
 * the shared runtime modules stay ordinary ES modules on disk.
 */
async function ensureRuntime() {
  if (!runtimePromise) {
    runtimePromise = (async () => {
      const [threemf, n3mfClient, fflate] = await Promise.all([
        import(assetUrl("threemf.mjs")),
        import(assetUrl("vendor/neroued/n3mf-client.mjs")),
        import(assetUrl("vendor/fflate.js")),
      ]);
      runtime = {
        write3mf: threemf.write3mf,
        loadN3mf: n3mfClient.loadN3mf,
        unzipSync: fflate.unzipSync,
        zipSync: fflate.zipSync,
      };
      return runtime;
    })();
  }
  return runtimePromise;
}

/**
 * Load Pyodide, NumPy, SciPy and the vendored pure-Python trimesh wheel, then
 * place the shared core modules on sys.path. No package is fetched from the
 * network: the Pyodide index and the wheel live under the offline runtime.
 */
async function ensurePyodide() {
  if (!pyodidePromise) {
    pyodidePromise = (async () => {
      progress("loading Pyodide 0.28.0…");
      importScripts(`${PYODIDE_INDEX}pyodide.js`);
      const pyodide = await loadPyodide({ indexURL: PYODIDE_INDEX });
      progress("loading numpy + scipy…");
      await pyodide.loadPackage(["numpy", "scipy"]);
      progress("loading trimesh…");
      const wheel = await fetchBytes(TRIMESH_WHEEL);
      pyodide.FS.mkdirTree("/tmp/python-packages");
      pyodide.FS.writeFile("/tmp/python-packages/trimesh.whl", wheel);
      pyodide.runPython(`
import sys, zipfile
with zipfile.ZipFile("/tmp/python-packages/trimesh.whl") as archive:
    archive.extractall("/tmp/python-packages")
if "/tmp/python-packages" not in sys.path:
    sys.path.insert(0, "/tmp/python-packages")
`);
      progress("loading shared mesh modules…");
      const modules = await Promise.all(
        SHARED_PYTHON_MODULES.map(async (relative) => {
          const text = await fetchText(assetUrl(relative));
          return [`/tmp/${relative}`, text];
        }),
      );
      for (const [target, text] of modules) {
        pyodide.FS.mkdirTree(target.slice(0, target.lastIndexOf("/")));
        pyodide.FS.writeFile(target, text);
      }
      pyodide.runPython(
        'import sys\nif "/tmp/python" not in sys.path: sys.path.insert(0, "/tmp/python")',
      );
      return pyodide;
    })();
  }
  return pyodidePromise;
}

function escapeXml(value) {
  return String(value)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

function patchProductionRoot(archive, rootModel) {
  const { unzipSync, zipSync } = runtime;
  const files = unzipSync(archive);
  const rootName = "3D/3dmodel.model";
  const decoder = new TextDecoder();
  const encoder = new TextEncoder();
  let xml = decoder.decode(files[rootName]);
  const metadata = rootModel?.metadata || [];

  for (const item of metadata) {
    if (!item?.name) continue;
    const name = escapeXml(item.name);
    const tag = `<metadata name="${name}">${escapeXml(item.value)}</metadata>`;
    const existing = new RegExp(`<metadata name="${name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}">[^<]*</metadata>`);
    if (existing.test(xml)) {
      xml = xml.replace(existing, tag);
    } else {
      const modelMatch = /<model\b[^>]*>/.exec(xml);
      if (!modelMatch) throw new Error("Production root has no <model> element");
      xml = xml.slice(0, modelMatch.index + modelMatch[0].length)
        + `\n  ${tag}`
        + xml.slice(modelMatch.index + modelMatch[0].length);
    }
  }
  const modelMatch = /<model\b[^>]*>/.exec(xml);
  if (!modelMatch) throw new Error("Production root has no <model> element");
  let modelTag = modelMatch[0];
  for (const namespace of rootModel?.namespaces || []) {
    const attr = `xmlns:${namespace.prefix}="${namespace.uri}"`;
    if (!modelTag.includes(attr)) modelTag = modelTag.slice(0, -1) + ` ${attr}>`;
  }
  if (!modelTag.includes("requiredextensions=")) {
    modelTag = modelTag.slice(0, -1) + ' requiredextensions="p">';
  }
  xml = xml.slice(0, modelMatch.index) + modelTag + xml.slice(modelMatch.index + modelMatch[0].length);
  files[rootName] = encoder.encode(xml);
  return {
    bytes: zipSync(files, { level: 6 }),
    metadata: metadata.length,
    namespaces: (rootModel?.namespaces || []).length,
  };
}

function requestProductionParts(runId, requestKey, projectRole, facts) {
  return new Promise((resolve) => {
    const timer = setTimeout(() => {
      productionPending.delete(requestKey);
      resolve(null);
    }, 60000);
    productionPending.set(requestKey, (value) => {
      clearTimeout(timer);
      productionPending.delete(requestKey);
      resolve(value);
    });
    self.postMessage({
      type: "production-request",
      runId,
      requestKey,
      projectRole,
      facts,
    });
  });
}

function parseColor(hex) {
  const match = /^#?([0-9a-fA-F]{6})$/.exec(String(hex || "#FFFFFF"));
  const value = match ? match[1] : "FFFFFF";
  return {
    r: parseInt(value.slice(0, 2), 16),
    g: parseInt(value.slice(2, 4), 16),
    b: parseInt(value.slice(4, 6), 16),
    a: 255,
  };
}

async function ensureN3mf() {
  if (!n3mfPromise) {
    await ensureRuntime();
    n3mfPromise = runtime.loadN3mf();
  }
  return n3mfPromise;
}

async function writeNeroued(viewerMeshes, materials, offsetX, offsetY, options = {}) {
  const writer = await ensureN3mf();
  const objects = viewerMeshes.map((mesh) => {
    const positions = new Float32Array(mesh.positions.length);
    for (let i = 0; i < mesh.positions.length; i += 3) {
      positions[i] = mesh.positions[i] + offsetX;
      positions[i + 1] = mesh.positions[i + 1] + offsetY;
      positions[i + 2] = mesh.positions[i + 2];
    }
    return {
      name: mesh.name,
      vertexCount: mesh.vertexCount,
      triangleCount: mesh.triangleCount,
      vertices: positions,
      indices: mesh.indices,
      materialIndex: mesh.id,
    };
  });
  const rootMetadataValues = Object.fromEntries(
    (options.rootModel?.metadata || []).map((item) => [item.name, item.value]),
  );
  const result = await writer.write3mf({
    materials: materials.map((material) => ({
      name: material.name,
      ...parseColor(material.color),
    })),
    objects,
    assembly: true,
    production: Boolean(options.production),
    compactXml: true,
    vertexPrecision: 6,
    deflateLevel: 4,
    customParts: options.customParts || [],
    rootMetadata: options.rootModel
      ? {
          application: rootMetadataValues.Application,
          bambu3mfVersion: rootMetadataValues["BambuStudio:3mfVersion"],
          bambuNamespace: (options.rootModel.namespaces || [])
            .find((item) => item.prefix === "BambuStudio")?.uri,
        }
      : null,
  });
  const bytes = options.rootModel
    ? patchProductionRoot(result.bytes, options.rootModel).bytes
    : result.bytes;
  return {
    bytes,
    stats: result.stats,
    timings: result.timings,
    customParts: result.customParts || 0,
    customPartBytes: result.customPartBytes || 0,
    version: writer.version,
    loadMs: writer.loadMs,
  };
}

function validateMeshMessage(message) {
  const {
    width,
    height,
    labels,
    paletteRecipes,
    targetCount,
    materials,
    colorLayers,
    backingLayers,
    backingMaterial,
  } = message;
  if (labels.length !== width * height) throw new Error("mesh label length mismatch");
  if (!(labels instanceof Int16Array)) {
    throw new Error("mesh labels must be an Int16Array with -1 for air");
  }
  if (!(colorLayers >= 1) || !(backingLayers >= 1)) {
    throw new Error("color and backing layer counts must be positive");
  }
  if (!paletteRecipes || paletteRecipes.length !== targetCount * colorLayers) {
    throw new Error("paletteRecipes length mismatch");
  }
  if (!(backingMaterial >= 0 && backingMaterial < materials.length)) {
    throw new Error(`backing material ${backingMaterial} is outside the palette`);
  }
}

function shiftRoleMeshZ(part, dz) {
  if (!dz) return;
  const positions = part.mesh.positions;
  for (let index = 2; index < positions.length; index += 3) positions[index] += dz;
  part.mesh.bbox.min[2] += dz;
  part.mesh.bbox.max[2] += dz;
}

function readFloat32Array(pyodide, path) {
  const bytes = pyodide.FS.readFile(path).slice();
  if (bytes.byteLength % 4 !== 0) {
    throw new Error(`mesh vertex file is not float32 aligned: ${path}`);
  }
  return new Float32Array(bytes.buffer.slice(0, bytes.byteLength));
}

function readUint32Array(pyodide, path) {
  const bytes = pyodide.FS.readFile(path).slice();
  if (bytes.byteLength % 4 !== 0) {
    throw new Error(`mesh face file is not uint32 aligned: ${path}`);
  }
  return new Uint32Array(bytes.buffer.slice(0, bytes.byteLength));
}

/**
 * Run the shared Python mesher for one print role. The worker writes the label
 * grid and request to MEMFS, then reads back one vertices/faces pair per
 * material. Python owns Air, backing and role semantics; JS only moves arrays.
 */
async function runSharedMesher(message, role) {
  const pyodide = await ensurePyodide();
  const token = `${message.runId}-${role}-${Date.now()}-${Math.random()
    .toString(16)
    .slice(2)}`.replace(/[^A-Za-z0-9_.-]/g, "_");
  const directory = `/tmp/lumina-mesh/${token}`;
  const outputDirectory = `${directory}/out`;
  pyodide.FS.mkdirTree(outputDirectory);
  const labelsPath = `${directory}/labels.i16`;
  const requestPath = `${directory}/request.json`;
  pyodide.FS.writeFile(
    labelsPath,
    new Uint8Array(
      message.labels.buffer,
      message.labels.byteOffset,
      message.labels.byteLength,
    ),
  );
  const request = {
    width: message.width,
    height: message.height,
    target_count: message.targetCount,
    color_layers: message.colorLayers,
    backing_layers: message.backingLayers,
    backing_material: message.backingMaterial,
    material_count: message.materials.length,
    pixel_scale_mm: message.pixelScaleMm,
    layer_height_mm: message.layerHeightMm,
    roles: [role],
    palette_recipes: Array.from(message.paletteRecipes),
  };
  pyodide.FS.writeFile(requestPath, JSON.stringify(request));
  const started = now();
  let raw;
  try {
    pyodide.globals.set("MESH_REQUEST_PATH", requestPath);
    pyodide.globals.set("MESH_LABELS_PATH", labelsPath);
    pyodide.globals.set("MESH_OUTPUT_DIR", outputDirectory);
    raw = pyodide.runPython(`
import json
from local_mesh import run_local_mesh
json.dumps(run_local_mesh(MESH_REQUEST_PATH, MESH_LABELS_PATH, MESH_OUTPUT_DIR))
`);
  } finally {
    pyodide.globals.delete("MESH_REQUEST_PATH");
    pyodide.globals.delete("MESH_LABELS_PATH");
    pyodide.globals.delete("MESH_OUTPUT_DIR");
  }
  const elapsedMs = now() - started;
  const payload = JSON.parse(raw);
  const result = payload.roles[0];
  const materialResults = result.materials.map((item) => {
    const positions = readFloat32Array(pyodide, item.vertex_path);
    const indices = readUint32Array(pyodide, item.face_path);
    if (positions.length !== item.vertex_count * 3) {
      throw new Error(`shared mesher returned ${positions.length / 3} vertices, expected ${item.vertex_count}`);
    }
    if (indices.length !== item.triangle_count * 3) {
      throw new Error(`shared mesher returned ${indices.length / 3} triangles, expected ${item.triangle_count}`);
    }
    return { ...item, positions, indices };
  });
  for (const file of pyodide.FS.readdir(outputDirectory)) {
    if (file === "." || file === "..") continue;
    pyodide.FS.unlink(`${outputDirectory}/${file}`);
  }
  pyodide.FS.rmdir(outputDirectory);
  pyodide.FS.unlink(requestPath);
  pyodide.FS.unlink(labelsPath);
  pyodide.FS.rmdir(directory);
  return { ...result, materials: materialResults, elapsedMs };
}

/**
 * Mesh one print role and validate every surface. Returns role-tagged parts so
 * a later step can merge them into one project or write two plates.
 */
async function meshRole(message, role) {
  const started = now();
  const result = await runSharedMesher(message, role);
  const meshMs = now() - started;
  const materials = message.materials.map((material, id) => ({ id, ...material }));
  const expectedByMaterial = new Map();
  const parts = [];
  let totalVolume = 0;
  let totalVertices = 0;
  let totalTriangles = 0;
  let allWatertight = true;
  let allWindingConsistent = true;
  let boundaryEdges = 0;
  let nonManifoldEdges = 0;
  let components = 0;
  let splitEdges = 0;
  for (const item of result.materials) {
    const material = materials[item.material_id];
    if (!material) {
      throw new Error(`shared mesher returned material ${item.material_id} outside the palette`);
    }
    const expectedVolume = Number(item.expected_volume_mm3);
    const volume = Number(item.volume_mm3);
    expectedByMaterial.set(item.material_id, expectedVolume);
    totalVolume += volume;
    totalVertices += item.vertex_count;
    totalTriangles += item.triangle_count;
    allWatertight = allWatertight && item.watertight === true;
    allWindingConsistent = allWindingConsistent && item.winding_consistent !== false;
    if (!item.watertight) boundaryEdges += 1;
    if (!item.winding_consistent) nonManifoldEdges += 1;
    components += Number(item.component_count) || 0;
    splitEdges += Number(item.source_contact_normalized_edge_count) || 0;
    const part = {
      role,
      name: role === "backing" ? "Backing" : material.name,
      mesh: {
        material,
        positions: item.positions,
        indices: item.indices,
        vertexCount: item.vertex_count,
        triangleCount: item.triangle_count,
        bbox: {
          min: item.bounds_min,
          max: item.bounds_max,
        },
      },
      validation: {
        watertight: item.watertight,
        windingConsistent: item.winding_consistent,
        volume,
        vertexCount: item.vertex_count,
        triangleCount: item.triangle_count,
        expectedVolume,
        volumeError: volume - expectedVolume,
        boundaryEdges: item.watertight ? 0 : 1,
        nonManifoldEdges: item.winding_consistent ? 0 : 1,
        edgeCount: 0,
        degenerateTriangles: 0,
      },
    };
    parts.push(part);
  }
  return {
    role,
    parts,
    expected: { total: Number(result.expected_volume_mm3), byMaterial: expectedByMaterial },
    zEdges: result.z_edges,
    buildMs: 0,
    meshMs,
    validateMs: 0,
    totalVolume,
    totalVertices,
    totalTriangles,
    allWatertight,
    allWindingConsistent,
    boundaryEdges,
    nonManifoldEdges,
    components,
    splitEdges,
    unresolvedEdges: 0,
  };
}

/**
 * Lay one project out on the bed and build the viewer/production mesh list.
 * Positions stay in model space; the writer applies the returned offset.
 */
function packProject(role, parts, materials, bedWidth, bedDepth) {
  const meshes = parts.map((part) => part.mesh);
  const bbox = aggregateBbox(meshes);
  const offsetX = (bedWidth - (bbox.max[0] - bbox.min[0])) / 2 - bbox.min[0];
  const offsetY = (bedDepth - (bbox.max[1] - bbox.min[1])) / 2 - bbox.min[1];
  const archiveBbox = {
    min: [bbox.min[0] + offsetX, bbox.min[1] + offsetY, bbox.min[2]],
    max: [bbox.max[0] + offsetX, bbox.max[1] + offsetY, bbox.max[2]],
  };
  const viewerMeshes = parts.map((part) => ({
    id: part.mesh.material.id,
    name: part.name,
    color: part.mesh.material.color,
    role: part.role,
    positions: new Float32Array(part.mesh.positions),
    indices: new Uint32Array(part.mesh.indices),
    bbox: part.mesh.bbox,
    vertexCount: part.mesh.vertexCount,
    triangleCount: part.mesh.triangleCount,
  }));
  // neroued writes external objects in viewerMeshes order as 1..N and derives
  // the assembly id as N+1. FatCat part ids must use that compact position, not
  // material.id + 1, so an unused material does not shift every later part.
  const productionObjects = viewerMeshes.map((mesh, index) => {
    const min = [mesh.bbox.min[0] + offsetX, mesh.bbox.min[1] + offsetY, mesh.bbox.min[2]];
    const max = [mesh.bbox.max[0] + offsetX, mesh.bbox.max[1] + offsetY, mesh.bbox.max[2]];
    return {
      part_id: index + 1,
      material_index: mesh.id,
      name: mesh.name,
      color: mesh.color,
      bbox_min: min,
      bbox_max: max,
      center: [(min[0] + max[0]) / 2, (min[1] + max[1]) / 2, (min[2] + max[2]) / 2],
      vertex_count: mesh.vertexCount,
      triangle_count: mesh.triangleCount,
      volume: parts[index].validation.volume,
    };
  });
  return {
    role,
    parts,
    materials,
    viewerMeshes,
    productionObjects,
    offsetX,
    offsetY,
    bbox,
    archiveBbox,
    totalVertices: parts.reduce((sum, part) => sum + part.validation.vertexCount, 0),
    totalTriangles: parts.reduce((sum, part) => sum + part.validation.triangleCount, 0),
    totalVolume: parts.reduce((sum, part) => sum + part.validation.volume, 0),
    allWatertight: parts.every((part) => part.validation.watertight),
  };
}

function aggregateBbox(meshes) {
  const min = [Infinity, Infinity, Infinity];
  const max = [-Infinity, -Infinity, -Infinity];
  for (const mesh of meshes) {
    for (let axis = 0; axis < 3; axis++) {
      min[axis] = Math.min(min[axis], mesh.bbox.min[axis]);
      max[axis] = Math.max(max[axis], mesh.bbox.max[axis]);
    }
  }
  return { min, max };
}

/**
 * Compose and write one plate project. The model and backing roles share the
 * same code path; only their facts (part list, material index, Z range) differ.
 */
async function writeProjectArchive(message, project, bedWidth, bedDepth) {
  let productionParts = null;
  let fatcatError = null;
  if (message.production && message.writerMode !== "custom") {
    progress(`FatCat: requesting ${project.role} plate Production metadata…`);
    const colorLayers = Number(message.colorLayers) || 5;
    const backingLayers = Number(message.backingLayers) || 15;
    const layerHeightMm = Number(message.layerHeightMm) || 0.08;
    const facts = {
      assembly_id: project.viewerMeshes.length + 1,
      source_file: `${message.title}-${project.role}.3mf`,
      title: message.title,
      mesh_shape: { width: message.width, height: message.height },
      // The full selected palette, including materials with no triangles.
      materials: project.materials.map(({ id, name, color }) => ({ id, name, color })),
      objects: project.productionObjects,
      total_vertices: project.totalVertices,
      total_triangles: project.totalTriangles,
      total_volume: project.totalVolume,
      bbox_min: [project.archiveBbox.min[0], project.archiveBbox.min[1], project.archiveBbox.min[2]],
      bbox_max: [project.archiveBbox.max[0], project.archiveBbox.max[1], project.archiveBbox.max[2]],
      // The combined project keeps the existing colour-to-backing range. Each
      // standalone project lets the page build its own role-specific range.
      layer_ranges: project.role === "combined"
        ? {
            model_index: 1,
            ranges: [{
              min_z: colorLayers * layerHeightMm,
              max_z: (colorLayers + backingLayers) * layerHeightMm,
              use_default_extruder: true,
              layer_height_mm: 0.2,
            }],
          }
        : { model_index: 1, ranges: [] },
    };
    productionParts = await requestProductionParts(
      message.runId,
      `${message.runId}:${project.role}`,
      project.role,
      facts,
    );
    if (!productionParts) {
      fatcatError = `FatCat ${project.role} plate metadata timed out or was skipped`;
    }
  }

  let archive = null;
  let writerName = "custom";
  let writerMeta = null;
  let writerError = fatcatError;
  let writeMs = 0;
  let production = false;
  if (productionParts) {
    progress(`mesh: writing ${project.role} Production 3MF with custom Metadata parts…`);
    const writerStarted = now();
    try {
      const rootMetadataValues = Object.fromEntries(
        (productionParts.rootModel?.metadata || []).map((item) => [item.name, item.value]),
      );
      const neroued = await writeNeroued(
        project.viewerMeshes,
        project.materials,
        project.offsetX,
        project.offsetY,
        {
          production: true,
          customParts: productionParts.customParts,
          rootModel: productionParts.rootModel,
        },
      );
      archive = neroued.bytes;
      writerName = "neroued-production";
      production = true;
      writerMeta = {
        version: neroued.version,
        load_ms: neroued.loadMs,
        input_copy_ms: neroued.timings.inputCopyMs,
        call_ms: neroued.timings.callMs,
        output_copy_ms: neroued.timings.outputCopyMs,
        total_ms: neroued.timings.totalMs,
        wasm_heap_bytes: neroued.stats.heapBytes,
        document_ms: neroued.stats.documentMs,
        objects: neroued.stats.objects,
        triangles: neroued.stats.triangles,
        custom_parts: neroued.customParts,
        custom_part_bytes: neroued.customPartBytes,
        root_application: rootMetadataValues.Application || null,
        root_namespaces: productionParts.rootModel?.namespaces?.length || 0,
        root_metadata_writer: true,
        fatcat: productionParts.fatcat,
      };
      writeMs = now() - writerStarted;
    } catch (error) {
      writerError = `production writer failed: ${String(error && error.message ? error.message : error)}`;
      progress(`${writerError}; falling back to core 3MF`);
      production = false;
    }
  }
  if (!archive && message.writerMode !== "custom") {
    progress(`mesh: writing ${project.role} core 3MF with neroued-wasm (fallback)…`);
    const writerStarted = now();
    try {
      const neroued = await writeNeroued(
        project.viewerMeshes,
        project.materials,
        project.offsetX,
        project.offsetY,
      );
      archive = neroued.bytes;
      writerName = "neroued";
      writerMeta = {
        version: neroued.version,
        load_ms: neroued.loadMs,
        input_copy_ms: neroued.timings.inputCopyMs,
        call_ms: neroued.timings.callMs,
        output_copy_ms: neroued.timings.outputCopyMs,
        total_ms: neroued.timings.totalMs,
        wasm_heap_bytes: neroued.stats.heapBytes,
        document_ms: neroued.stats.documentMs,
        objects: neroued.stats.objects,
        triangles: neroued.stats.triangles,
      };
      writeMs = now() - writerStarted;
    } catch (error) {
      writerError = String(error && error.message ? error.message : error);
      progress(`neroued writer failed, falling back to custom JS writer: ${writerError}`);
    }
  }
  if (!archive) {
    progress(`mesh: writing ${project.role} core 3MF with custom JS fallback (ZIP + deflate)…`);
    const writeStart = now();
    archive = await runtime.write3mf({
      meshes: project.parts.map((part) => part.mesh),
      materials: project.materials,
      title: `${message.title}-${project.role}`,
      centerOnBed: true,
      bedWidth,
      bedDepth,
    });
    writerName = "custom";
    writeMs = now() - writeStart;
  }

  return {
    role: project.role,
    archive,
    production,
    writer: writerName,
    writerError,
    writerMeta,
    writeMs,
    productionParts,
  };
}

async function handle(message) {
  const started = now();
  validateMeshMessage(message);
  await ensureRuntime();

  // Without separate backing the colour and backing layers stay one model and
  // merge by material exactly as before. Separate backing splits the print
  // roles first, so a material used in both roles yields a colour object and a
  // distinct backing object.
  const splitRoles = message.separateBacking === true;
  const packageZip = splitRoles && message.backingOutput === "separate_project";
  progress(
    splitRoles
      ? "mesh: labelling colour and backing roles + extracting surfaces…"
      : "mesh: labelling components + extracting surfaces…",
  );
  let roles;
  if (splitRoles) {
    const colorHeightMm =
      (Number(message.colorLayers) || 5) * (Number(message.layerHeightMm) || 0.08);
    const colorRole = await meshRole(message, "model");
    const backingRole = await meshRole(message, "backing");
    // Same-project output keeps the backing above the colour stack in one
    // plate; separate projects each start at the build plate.
    if (!packageZip) {
      for (const part of backingRole.parts) shiftRoleMeshZ(part, colorHeightMm);
    }
    roles = [colorRole, backingRole];
  } else {
    roles = [await meshRole(message, "combined")];
  }
  const buildMs = roles.reduce((sum, role) => sum + role.buildMs, 0);
  const meshMs = roles.reduce((sum, role) => sum + role.meshMs, 0);
  const validateMs = roles.reduce((sum, role) => sum + role.validateMs, 0);

  const bedWidth = 256;
  const bedDepth = 256;
  const materials = message.materials.map((material, id) => ({ id, ...material }));
  const allParts = roles.flatMap((role) => role.parts);
  let projects;
  if (packageZip) {
    projects = [
      {
        ...packProject("model", roles[0].parts, materials, bedWidth, bedDepth),
        role: "model",
        plateName: "plate_1_model.3mf",
      },
      {
        ...packProject("backing", roles[1].parts, materials, bedWidth, bedDepth),
        role: "backing",
        plateName: "plate_2_backing.3mf",
      },
    ];
  } else {
    projects = [{
      ...packProject("combined", allParts, materials, bedWidth, bedDepth),
      role: "combined",
      plateName: null,
    }];
  }

  const written = [];
  for (const project of projects) {
    written.push({
      project,
      ...(await writeProjectArchive(message, project, bedWidth, bedDepth)),
    });
  }

  let archive;
  let packageKind = "3mf";
  if (packageZip) {
    progress("mesh: packaging model + backing projects into one ZIP…");
    const entries = {};
    for (const item of written) entries[item.project.plateName] = item.archive;
    archive = runtime.zipSync(entries, { level: 6 });
    packageKind = "zip";
  } else {
    archive = written[0].archive;
  }

  const totalVolume = roles.reduce((sum, role) => sum + role.totalVolume, 0);
  const expectedVolume = roles.reduce((sum, role) => sum + role.expected.total, 0);
  const allWatertight = roles.every((role) => role.allWatertight);
  const writerError = written.find((item) => item.writerError)?.writerError ?? null;
  const projectSummaries = written.map((item) => ({
    role: item.project.role,
    filename: item.project.plateName || "",
    bytes: item.archive.length,
    production: item.production,
    writer: item.writer,
    writerError: item.writerError,
    vertices: item.project.totalVertices,
    triangles: item.project.totalTriangles,
    volume: item.project.totalVolume,
    allWatertight: item.project.allWatertight,
  }));

  const stats = {
    title: message.title,
    writer: packageKind === "zip" ? "neroued-production-zip" : written[0].writer,
    production: written.every((item) => item.production),
    writer_error: writerError,
    writer_meta: written[0].writerMeta,
    root_patch_ms: 0,
    width: message.width,
    height: message.height,
    pixelScaleMm: Number(message.pixelScaleMm) || 0.4,
    layerHeightMm: Number(message.layerHeightMm) || 0.08,
    zEdges: [0, message.colorLayers, message.colorLayers + message.backingLayers],
    colorLayers: message.colorLayers,
    backingLayers: message.backingLayers,
    backingMaterial: message.backingMaterial,
    layers: Number(message.colorLayers) + Number(message.backingLayers),
    components: roles.reduce((sum, role) => sum + role.components, 0),
    splitEdges: roles.reduce((sum, role) => sum + role.splitEdges, 0),
    unresolvedEdges: roles.reduce((sum, role) => sum + role.unresolvedEdges, 0),
    totalVertices: roles.reduce((sum, role) => sum + role.totalVertices, 0),
    totalTriangles: roles.reduce((sum, role) => sum + role.totalTriangles, 0),
    allWatertight,
    allWindingConsistent: roles.every((role) => role.allWindingConsistent),
    boundaryEdges: roles.reduce((sum, role) => sum + role.boundaryEdges, 0),
    nonManifoldEdges: roles.reduce((sum, role) => sum + role.nonManifoldEdges, 0),
    bbox: projects[0].bbox,
    archiveBbox: projects[0].archiveBbox,
    bedWidth,
    bedDepth,
    expectedVolume,
    totalVolume,
    volumeError: totalVolume - expectedVolume,
    archiveBytes: archive.length,
    perMaterial: allParts.map((part) => ({
      id: part.mesh.material.id,
      name: part.name,
      color: part.mesh.material.color,
      role: part.role,
      ...part.validation,
    })),
    package: packageKind,
    projects: projectSummaries,
  };

  const viewerMeshes = written.flatMap((item) => item.project.viewerMeshes);
  const transfer = [
    archive.buffer,
    ...viewerMeshes.map((mesh) => mesh.positions.buffer),
    ...viewerMeshes.map((mesh) => mesh.indices.buffer),
  ];

  self.postMessage({
    type: "mesh-result",
    runId: message.runId,
    stats,
    archive,
    meshes: viewerMeshes,
    stage: {
      build_ms: buildMs,
      mesh_ms: meshMs,
      validate_ms: validateMs,
      write3mf_ms: written.reduce((sum, item) => sum + item.writeMs, 0),
      worker_total_ms: now() - started,
    },
  }, transfer);
}

let chain = Promise.resolve();
self.onmessage = (event) => {
  const message = event.data;
  if (!message) return;
  if (message.type === "production-parts" || message.type === "production-skip") {
    const resolve = productionPending.get(message.requestKey);
    if (resolve) {
      resolve(message.type === "production-parts" ? {
        customParts: message.customParts,
        rootModel: message.rootModel,
        fatcat: message.fatcat,
      } : null);
    }
    return;
  }
  if (message.type !== "mesh") return;
  chain = chain
    .then(() => handle(message))
    .catch((error) => {
      self.postMessage({
        type: "mesh-error",
        runId: message.runId,
        error: String(error && error.message ? error.message : error),
        source: message.source || null,
        stack: error && error.stack ? String(error.stack) : null,
      });
    });
};
