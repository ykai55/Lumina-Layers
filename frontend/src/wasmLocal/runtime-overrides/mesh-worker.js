/*
 * Mesh + 3MF worker for the integration page.
 *
 * Upstream kernel baseline: integration-app/mesh-worker.js in
 * lumina-wasm-kernel, pinned by scripts/wasm-local.lock.json. This tracked
 * whole-file override carries:
 *   - requestKey/projectRole Production routing so two plate projects can ask
 *     FatCat for separate metadata
 *   - separate backing: model/backing role split, combined vs ZIP output,
 *     role-aware layer ranges and per-plate filenames
 *   - Production facts with compact part ids (viewer order + 1), assembly id
 *     equal to the used object count + 1, and the full selected palette
 *   - the local page contract: role-tagged viewerMeshes, package/projects
 *     stats, per-role progress copy and real build/validate timings
 *
 * Everything else is the kernel worker. Keep this list and the hunk table in
 * docs/local-web-reuse-audit.md A8 in sync when a change moves upstream.
 *
 * Module worker so it can import the dependency-free ES modules copied from
 * mesh-prototype.  The pipeline worker resolves the project catalog into 48
 * cap-5 recipes already in the page's material order (top-to-bottom), so this
 * worker only expands the target-resolution palette labels into the 5 color layers plus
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

/**
 * Build one print role. The colour role expands the labels into the colour
 * recipe stack; the backing role is a single material slab. Keeping the roles
 * independent is what lets a material appear in both projects without the
 * backing geometry merging into a colour object.
 */
function buildRoleModel(message, role) {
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
  const cellCount = width * height;
  const layers = [];
  if (role !== "backing") {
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
    for (let layer = 0; layer < colorLayers; layer++) {
      const layerLabels = new Int16Array(cellCount);
      for (let i = 0; i < cellCount; i++) {
        const label = labels[i];
        // -1 is air: keep it in every colour layer so the mesher emits no
        // surface across transparent cells.
        if (label < 0) {
          layerLabels[i] = -1;
          continue;
        }
        if (label >= targetCount) {
          throw new Error(`pixel ${i} label ${label} is outside the target palette`);
        }
        layerLabels[i] = palette[label][layer];
      }
      layers.push({ z0: layer, z1: layer + 1, labels: layerLabels });
    }
  }
  if (role !== "model") {
    const backing = new Int16Array(cellCount);
    for (let i = 0; i < cellCount; i++) {
      // Backing follows the solid footprint, like the backend's default
      // backing_mask = mask_solid. Air cells stay open through all layers.
      backing[i] = labels[i] >= 0 ? backingMaterial : -1;
    }
    const z0 = role === "combined" ? colorLayers : 0;
    layers.push({ z0, z1: z0 + backingLayers, labels: backing });
  }

  const materialsWithIds = materials.map((material, id) => ({ id, ...material }));
  return {
    width,
    height,
    layers,
    zEdges: [0, ...layers.map((layer) => layer.z1)],
    pixelScaleMm,
    layerHeightMm,
    materials: materialsWithIds,
  };
}

function shiftRoleMeshZ(part, dz) {
  if (!dz) return;
  const positions = part.mesh.positions;
  for (let index = 2; index < positions.length; index += 3) positions[index] += dz;
  part.mesh.bbox.min[2] += dz;
  part.mesh.bbox.max[2] += dz;
}

/**
 * Mesh one print role and validate every surface. Returns role-tagged parts so
 * a later step can merge them into one project or write two plates.
 */
function meshRole(message, role) {
  const buildStart = now();
  const model = buildRoleModel(message, role);
  const buildMs = now() - buildStart;
  const expected = expectedVolumes(model);
  const meshStart = now();
  const result = meshLayers(model);
  const meshMs = now() - meshStart;
  const parts = [];
  const validateStart = now();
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
    parts.push({
      role,
      name: role === "backing" ? "Backing" : mesh.material.name,
      mesh,
      validation: {
        ...validation,
        expectedVolume: expected.byMaterial.get(mesh.material.id) ?? 0,
        volumeError: validation.volume - (expected.byMaterial.get(mesh.material.id) ?? 0),
      },
    });
  }
  const validateMs = now() - validateStart;
  return {
    role,
    model,
    result,
    parts,
    expected,
    buildMs,
    meshMs,
    validateMs,
    totalVolume,
    totalVertices,
    totalTriangles,
    allWatertight,
    allWindingConsistent,
    boundaryEdges,
    nonManifoldEdges,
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
      const bambuNamespace = (productionParts.rootModel?.namespaces || [])
        .find((item) => item.prefix === "BambuStudio")?.uri;
      const neroued = await writeNeroued(
        project.viewerMeshes,
        project.materials,
        project.offsetX,
        project.offsetY,
        {
          production: true,
          customParts: productionParts.customParts,
          rootMetadata: {
            application: rootMetadataValues.Application || "BambuStudio-02.09.01.70",
            bambu3mfVersion: rootMetadataValues["BambuStudio:3mfVersion"] || "1",
            bambuNamespace,
          },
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
    archive = await write3mf({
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
    const colorRole = meshRole(message, "model");
    const backingRole = meshRole(message, "backing");
    // Same-project output keeps the backing above the colour stack in one
    // plate; separate projects each start at the build plate.
    if (!packageZip) {
      for (const part of backingRole.parts) shiftRoleMeshZ(part, colorHeightMm);
    }
    roles = [colorRole, backingRole];
  } else {
    roles = [meshRole(message, "combined")];
  }
  const buildMs = roles.reduce((sum, role) => sum + role.buildMs, 0);
  const meshMs = roles.reduce((sum, role) => sum + role.meshMs, 0);
  const validateMs = roles.reduce((sum, role) => sum + role.validateMs, 0);

  const bedWidth = 256;
  const bedDepth = 256;
  const materials = roles[0].model.materials;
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
    archive = zipSync(entries, { level: 6 });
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
    components: roles.reduce((sum, role) => sum + role.result.stats.componentCount, 0),
    splitEdges: roles.reduce((sum, role) => sum + role.result.stats.splitEdges, 0),
    unresolvedEdges: roles.reduce((sum, role) => sum + role.result.stats.unresolvedEdges, 0),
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
