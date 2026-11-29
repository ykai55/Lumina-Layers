import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";

import { describe, expect, it } from "vitest";

import { buildRoleModel, type MeshRoleMessage } from "../runtime-overrides/mesh-roles.mjs";

const MATERIALS = [
  { name: "White", color: "#ffffff" },
  { name: "Red", color: "#dc143c" },
  { name: "Yellow", color: "#ffe600" },
  { name: "Blue", color: "#0064f0" },
  { name: "Black", color: "#141414" },
];

function message(overrides: Partial<MeshRoleMessage> = {}): MeshRoleMessage {
  return {
    width: 2,
    height: 1,
    labels: new Int16Array([0, 1]),
    paletteRecipes: new Int32Array([
      0, 1, -1, 2, 3, 4,
      1, 2, 3, 4, 0, 1,
    ]),
    targetCount: 2,
    materials: MATERIALS,
    colorLayers: 6,
    backingLayers: 2,
    backingMaterial: 0,
    pixelScaleMm: 0.1,
    layerHeightMm: 0.08,
    ...overrides,
  };
}

describe("local mesh roles", () => {
  it("keeps -1 recipe members as air while surrounding layers keep their materials", () => {
    const model = buildRoleModel(message(), "combined");

    expect(model.layers).toHaveLength(7);
    expect(model.zEdges).toEqual([0, 1, 2, 3, 4, 5, 6, 8]);
    expect(Array.from(model.layers[0].labels)).toEqual([0, 1]);
    expect(Array.from(model.layers[1].labels)).toEqual([1, 2]);
    expect(Array.from(model.layers[2].labels)).toEqual([-1, 3]);
    expect(Array.from(model.layers[3].labels)).toEqual([2, 4]);
    expect(Array.from(model.layers[4].labels)).toEqual([3, 0]);
    expect(Array.from(model.layers[5].labels)).toEqual([4, 1]);
    expect(Array.from(model.layers[6].labels)).toEqual([0, 0]);
    expect(model.layers[6].z0).toBe(6);
    expect(model.layers[6].z1).toBe(8);
  });

  it("keeps air labels empty in every colour layer", () => {
    const model = buildRoleModel(
      message({ labels: new Int16Array([-1, 1]) }),
      "combined",
    );
    for (let layer = 0; layer < 6; layer += 1) {
      expect(model.layers[layer].labels[0]).toBe(-1);
    }
    expect(Array.from(model.layers[6].labels)).toEqual([-1, 0]);
  });

  it("rejects recipe members outside the palette and the Air sentinel", () => {
    const outOfRange = message();
    outOfRange.paletteRecipes = new Int32Array([
      0, 1, -1, 2, 3, 5,
      1, 2, 3, 4, 0, 1,
    ]);
    expect(() => buildRoleModel(outOfRange, "combined")).toThrow(
      /material 5 is outside the palette/,
    );

    const behindAir = message();
    behindAir.paletteRecipes = new Int32Array([
      0, 1, -2, 2, 3, 4,
      1, 2, 3, 4, 0, 1,
    ]);
    expect(() => buildRoleModel(behindAir, "combined")).toThrow(
      /material -2 is outside the palette/,
    );
  });
});

const MESHER_PATH = resolve(process.cwd(), "public/wasm-local/mesher.mjs");
const mesherAvailable = existsSync(MESHER_PATH);

interface Validation {
  watertight: boolean;
  windingConsistent?: boolean;
  volume: number;
  vertexCount: number;
  triangleCount: number;
}

interface MesherModule {
  meshLayers(model: ReturnType<typeof buildRoleModel>): {
    meshes: Array<{ material: { id: number }; positions: Float32Array; indices: Uint32Array }>;
    stats: { componentCount: number; perMaterial: Array<{ id: number; componentCount: number }> };
  };
  validateMesh(mesh: unknown): Validation;
}

describe.runIf(mesherAvailable)("local mesh with an air member", () => {
  it("meshes both sides of the air layer watertight and excludes its volume", async () => {
    const { meshLayers, validateMesh } = (await import(
      /* @vite-ignore */ pathToFileURL(MESHER_PATH).href
    )) as MesherModule;
    const model = buildRoleModel(message(), "combined");
    const result = meshLayers(model);

    expect(result.meshes).toHaveLength(5);
    for (const mesh of result.meshes) {
      const validation = validateMesh(mesh);
      expect(validation.watertight).toBe(true);
      expect(validation.windingConsistent).not.toBe(false);
    }
    const white = result.stats.perMaterial.find((entry) => entry.id === 0);
    // White appears at target 0 layers 0 and 5, target 1 layer 4, and in the
    // backing. The layer-0 cell is separated from the layer-5 cell by the air
    // gap path, while layer 5 joins the contiguous backing slab above it.
    expect(white?.componentCount).toBe(3);

    const cellArea = 0.1 * 0.1;
    let expectedVolume = 0;
    for (const layer of model.layers) {
      for (const label of layer.labels) {
        if (label >= 0) {
          expectedVolume += (layer.z1 - layer.z0) * cellArea * 0.08;
        }
      }
    }
    const volume = result.meshes.reduce(
      (sum, mesh) => sum + validateMesh(mesh).volume,
      0,
    );
    expect(volume).toBeCloseTo(expectedVolume, 9);
    expect(expectedVolume).toBeCloseTo(15 * cellArea * 0.08, 12);
  });
});
