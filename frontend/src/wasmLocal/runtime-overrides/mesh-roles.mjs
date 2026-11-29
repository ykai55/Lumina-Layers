/*
 * Pure print-role labelling for the browser-local mesh worker.
 *
 * The mesh worker receives target-resolution palette labels and one Top2Bottom
 * recipe per palette entry. This module expands them into the per-layer label
 * grids the mesher consumes, and splits the backing role when requested.
 * Keeping it free of worker globals makes the -1 (Air) contract testable; the
 * mesher itself is still the shared kernel implementation.
 */

/**
 * Build one print role. The colour role expands the labels into the colour
 * recipe stack; the backing role is a single material slab. Keeping the roles
 * independent is what lets a material appear in both projects without the
 * backing geometry merging into a colour object.
 */
export function buildRoleModel(message, role) {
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
        // -1 is Air, a real recipe member: that cell has no material in this
        // layer, while the layers above and below still mesh independently.
        if (material === -1) {
          recipe.push(-1);
          continue;
        }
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
