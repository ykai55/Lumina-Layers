/*
 * Mesh + 3MF worker for the integration page.
 *
 * Module worker so it can import the dependency-free ES modules copied from
 * mesh-prototype.  The pipeline worker resolves the project catalog into 48
 * cap-5 recipes already in the page's material order (top-to-bottom), so this
 * worker only expands the 120x150 palette labels into the 5 color layers plus
 * the backing layer and writes the 3MF.
 */
import { meshLayers, validateMesh } from "./mesher.mjs";
import { write3mf } from "./threemf.mjs";
import { loadN3mf } from "./vendor/neroued/n3mf-client.mjs";
import { unzipSync, zipSync } from "./vendor/fflate.js";

let n3mfPromise = null;
const productionPending = new Map();

function patchProductionRoot(archive, rootModel) {
  const files = unzipSync(archive);
  const rootName = "3D/3dmodel.model";
  const decoder = new TextDecoder();
  const encoder = new TextEncoder();
  let xml = decoder.decode(files[rootName]);
  const metadata = (rootModel?.metadata || []);
  const application = metadata.find((item) => item.name === "Application")?.value || "BambuStudio-02.09.01.70";
  const version = metadata.find((item) => item.name === "BambuStudio:3mfVersion")?.value || "1";

  const applicationTag = `<metadata name="Application">${application}</metadata>`;
  const versionTag = `<metadata name="BambuStudio:3mfVersion">${version}</metadata>`;
  const oldApplication = /<metadata name="Application">[^<]*<\/metadata>/;
  if (oldApplication.test(xml)) {
    xml = xml.replace(oldApplication, `${applicationTag}\n  ${versionTag}`);
  } else {
    const modelMatch = /<model\b[^>]*>/.exec(xml);
    if (!modelMatch) throw new Error("Production root has no <model> element");
    xml = xml.slice(0, modelMatch.index + modelMatch[0].length)
      + `\n  ${applicationTag}\n  ${versionTag}`
      + xml.slice(modelMatch.index + modelMatch[0].length);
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
    application,
    version,
    namespaces: (rootModel?.namespaces || []).length,
  };
}

function requestProductionParts(runId, facts) {
  return new Promise((resolve) => {
    const timer = setTimeout(() => {
      productionPending.delete(runId);
      resolve(null);
    }, 60000);
    productionPending.set(runId, (value) => {
      clearTimeout(timer);
      productionPending.delete(runId);
      resolve(value);
    });
    self.postMessage({ type: "production-request", runId, facts });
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
  if (!n3mfPromise) n3mfPromise = loadN3mf();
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
    rootMetadata: options.rootMetadata || null,
  });
  return {
    bytes: result.bytes,
    stats: result.stats,
    timings: result.timings,
    customParts: result.customParts || 0,
    customPartBytes: result.customPartBytes || 0,
    version: writer.version,
    loadMs: writer.loadMs,
  };
}

function now() {
  return performance.now();
}

function progress(text) {
  self.postMessage({ type: "mesh-progress", text });
}

function buildModel(message) {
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
    pixelScaleMm,
    layerHeightMm,
  } = message;
  if (labels.length !== width * height) throw new Error("mesh label length mismatch");
  if (!paletteRecipes || paletteRecipes.length !== targetCount * colorLayers) {
    throw new Error("paletteRecipes length mismatch");
  }
  if (!(backingMaterial >= 0 && backingMaterial < materials.length)) {
    throw new Error(`backing material ${backingMaterial} is outside the palette`);
  }

  const palette = [];
  for (let target = 0; target < targetCount; target++) {
    const recipe = [];
    for (let layer = 0; layer < colorLayers; layer++) {
      const material = paletteRecipes[target * colorLayers + layer];
      if (!(material >= 0 && material < materials.length)) {
        throw new Error(`target ${target} layer ${layer} material ${material} is outside the palette`);
      }
      recipe.push(material);
    }
    palette.push(recipe);
  }

  const cellCount = width * height;
  const layers = [];
  for (let layer = 0; layer < colorLayers; layer++) {
    const layerLabels = new Int16Array(cellCount);
    for (let i = 0; i < cellCount; i++) layerLabels[i] = palette[labels[i]][layer];
    layers.push({ z0: layer, z1: layer + 1, labels: layerLabels });
  }
  const backing = new Int16Array(cellCount).fill(backingMaterial);
  layers.push({ z0: colorLayers, z1: colorLayers + backingLayers, labels: backing });

  const materialsWithIds = materials.map((material, id) => ({ id, ...material }));
  return {
    width,
    height,
    layers,
    zEdges: [0, ...layers.map((layer) => layer.z1)],
    pixelScaleMm,
    layerHeightMm,
    materials: materialsWithIds,
    palette,
  };
}

function expectedVolumes(model) {
  const { layers, pixelScaleMm, layerHeightMm } = model;
  const cellArea = pixelScaleMm * pixelScaleMm;
  const byMaterial = new Map();
  let total = 0;
  for (const layer of layers) {
    const depth = layer.z1 - layer.z0;
    for (const label of layer.labels) {
      if (label < 0) continue;
      const volume = depth * cellArea * layerHeightMm;
      total += volume;
      byMaterial.set(label, (byMaterial.get(label) ?? 0) + volume);
    }
  }
  return { total, byMaterial };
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

async function handle(message) {
  const started = now();
  const buildStart = now();
  const model = buildModel(message);
  const expected = expectedVolumes(model);
  const buildMs = now() - buildStart;

  progress("mesh: labelling components + extracting surfaces…");
  const meshStart = now();
  const result = meshLayers(model);
  const meshMs = now() - meshStart;

  progress("mesh: validating watertightness + winding…");
  const validateStart = now();
  const validations = [];
  let totalVolume = 0;
  let totalVertices = 0;
  let totalTriangles = 0;
  let allWatertight = true;
  let allWindingConsistent = true;
  let boundaryEdges = 0;
  let nonManifoldEdges = 0;
  for (const mesh of result.meshes) {
    const validation = validateMesh(mesh);
    totalVolume += validation.volume;
    totalVertices += validation.vertexCount;
    totalTriangles += validation.triangleCount;
    allWatertight = allWatertight && validation.watertight;
    allWindingConsistent = allWindingConsistent && validation.windingConsistent !== false;
    boundaryEdges += validation.boundaryEdges;
    nonManifoldEdges += validation.nonManifoldEdges;
    validations.push({
      id: mesh.material.id,
      name: mesh.material.name,
      color: mesh.material.color,
      ...validation,
      expectedVolume: expected.byMaterial.get(mesh.material.id) ?? 0,
      volumeError: validation.volume - (expected.byMaterial.get(mesh.material.id) ?? 0),
    });
  }
  const validateMs = now() - validateStart;

  const bbox = aggregateBbox(result.meshes);
  const bedWidth = 256;
  const bedDepth = 256;
  const offsetX = (bedWidth - (bbox.max[0] - bbox.min[0])) / 2 - bbox.min[0];
  const offsetY = (bedDepth - (bbox.max[1] - bbox.min[1])) / 2 - bbox.min[1];
  const archiveBbox = {
    min: [bbox.min[0] + offsetX, bbox.min[1] + offsetY, bbox.min[2]],
    max: [bbox.max[0] + offsetX, bbox.max[1] + offsetY, bbox.max[2]],
  };

  const viewerMeshes = result.meshes.map((mesh) => ({
    id: mesh.material.id,
    name: mesh.material.name,
    color: mesh.material.color,
    positions: new Float32Array(mesh.positions),
    indices: new Uint32Array(mesh.indices),
    bbox: mesh.bbox,
    vertexCount: mesh.vertexCount,
    triangleCount: mesh.triangleCount,
  }));

  const validationById = new Map(validations.map((item) => [item.id, item]));
  // neroued writes external objects in viewerMeshes order as 1..N and derives
  // the assembly id as N+1. FatCat part ids must use that compact position, not
  // material.id + 1, so an unused material does not shift every later part.
  const productionObjects = viewerMeshes.map((mesh, index) => {
    const validation = validationById.get(mesh.id);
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
      volume: validation?.volume ?? 0,
    };
  });
  let productionParts = null;
  let fatcatError = null;
  if (message.production && message.writerMode !== "custom") {
    progress("FatCat: requesting Bambu Production metadata…");
    const colorLayers = Number(message.colorLayers) || 5;
    const backingLayers = Number(message.backingLayers) || 15;
    const layerHeightMm = Number(message.layerHeightMm) || 0.08;
    const facts = {
      assembly_id: viewerMeshes.length + 1,
      source_file: `${message.title}-production.3mf`,
      title: message.title,
      mesh_shape: { width: message.width, height: message.height },
      // The full selected palette, including materials with no triangles.
      materials: model.materials.map(({ id, name, color }) => ({ id, name, color })),
      objects: productionObjects,
      total_vertices: totalVertices,
      total_triangles: totalTriangles,
      total_volume: totalVolume,
      bbox_min: [archiveBbox.min[0], archiveBbox.min[1], archiveBbox.min[2]],
      bbox_max: [archiveBbox.max[0], archiveBbox.max[1], archiveBbox.max[2]],
      layer_ranges: {
        model_index: 1,
        ranges: [{
          min_z: colorLayers * layerHeightMm,
          max_z: (colorLayers + backingLayers) * layerHeightMm,
          use_default_extruder: true,
          layer_height_mm: 0.2,
        }],
      },
    };
    productionParts = await requestProductionParts(message.runId, facts);
    if (!productionParts) fatcatError = "FatCat production metadata timed out or was skipped";
  }

  let archive = null;
  let writerName = "custom";
  let writerMeta = null;
  let writerError = fatcatError;
  let writeMs = 0;
  let production = false;
  let rootPatchMs = 0;
  if (productionParts) {
    progress("mesh: writing Production 3MF with custom Metadata parts…");
    const writerStarted = now();
    try {
      const rootMetadataValues = Object.fromEntries(
        (productionParts.rootModel?.metadata || []).map((item) => [item.name, item.value]),
      );
      const bambuNamespace = (productionParts.rootModel?.namespaces || [])
        .find((item) => item.prefix === "BambuStudio")?.uri;
      const neroued = await writeNeroued(viewerMeshes, model.materials, offsetX, offsetY, {
        production: true,
        customParts: productionParts.customParts,
        rootMetadata: {
          application: rootMetadataValues.Application || "BambuStudio-02.09.01.70",
          bambu3mfVersion: rootMetadataValues["BambuStudio:3mfVersion"] || "1",
          bambuNamespace,
        },
      });
      archive = neroued.bytes;
      rootPatchMs = 0;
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
        root_application: rootMetadataValues.Application || "BambuStudio-02.09.01.70",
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
    progress("mesh: writing core 3MF with neroued-wasm (fallback)…");
    const writerStarted = now();
    try {
      const neroued = await writeNeroued(viewerMeshes, model.materials, offsetX, offsetY);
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
    progress("mesh: writing core 3MF with custom JS fallback (ZIP + deflate)…");
    const writeStart = now();
    archive = await write3mf({
      meshes: result.meshes,
      materials: model.materials,
      title: message.title,
      centerOnBed: true,
      bedWidth,
      bedDepth,
    });
    writerName = "custom";
    writeMs = now() - writeStart;
  }

  const stats = {
    title: message.title,
    writer: writerName,
    production,
    writer_error: writerError,
    writer_meta: writerMeta,
    root_patch_ms: rootPatchMs,
    width: model.width,
    height: model.height,
    pixelScaleMm: model.pixelScaleMm,
    layerHeightMm: model.layerHeightMm,
    zEdges: model.zEdges,
    colorLayers: message.colorLayers,
    backingLayers: message.backingLayers,
    backingMaterial: message.backingMaterial,
    layers: model.layers.length,
    components: result.stats.componentCount,
    splitEdges: result.stats.splitEdges,
    unresolvedEdges: result.stats.unresolvedEdges,
    totalVertices,
    totalTriangles,
    allWatertight,
    allWindingConsistent,
    boundaryEdges,
    nonManifoldEdges,
    bbox,
    archiveBbox,
    bedWidth,
    bedDepth,
    expectedVolume: expected.total,
    totalVolume,
    volumeError: totalVolume - expected.total,
    archiveBytes: archive.length,
    perMaterial: validations,
  };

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
      write3mf_ms: writeMs,
      worker_total_ms: now() - started,
    },
  }, transfer);
}

let chain = Promise.resolve();
self.onmessage = (event) => {
  const message = event.data;
  if (!message) return;
  if (message.type === "production-parts" || message.type === "production-skip") {
    const resolve = productionPending.get(message.runId);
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
