import { describe, expect, it } from "vitest";

import { runPythonBridgeTest } from "./pythonBridge";

interface MaterialMesh {
  id: number;
  vertexCount: number;
  triangleCount: number;
  vertexBytes: number;
  faceBytes: number;
  volume: number;
  expectedVolume: number;
  watertight: boolean;
  winding: boolean;
  bounds: number[][];
}

interface RoleMesh {
  role: string;
  zEdges: number[];
  expectedVolume: number;
  materials: MaterialMesh[];
}

const RESULT = runPythonBridgeTest(`
import json
import os
import tempfile

import numpy as np

from local_mesh import run_local_mesh

WIDTH = 17
HEIGHT = 11


def labels_for(transparent=False):
    labels = np.fromfunction(
        lambda y, x: (x + 2 * y) % 4,
        (HEIGHT, WIDTH),
        dtype=int,
    ).astype(np.int16)
    if transparent:
        labels[2:5, 3:7] = -1
    return labels


def recipes_for(color_layers, materials, air=False):
    recipes = np.asarray(
        [[(target + layer) % materials for layer in range(color_layers)] for target in range(4)],
        dtype=np.int32,
    )
    if air:
        recipes[1, 2] = -1
    return recipes


def run(name, labels, recipes, roles, color_layers, backing_layers, material_count):
    root = tempfile.mkdtemp(prefix=f"lumina-{name}-")
    labels.astype("<i2").tofile(os.path.join(root, "labels.i16"))
    request = {
        "width": WIDTH,
        "height": HEIGHT,
        "target_count": 4,
        "color_layers": color_layers,
        "backing_layers": backing_layers,
        "backing_material": 0,
        "material_count": material_count,
        "pixel_scale_mm": 0.1,
        "layer_height_mm": 0.08,
        "roles": roles,
        "palette_recipes": recipes.tolist(),
    }
    import json
    with open(os.path.join(root, "request.json"), "w", encoding="utf-8") as handle:
        json.dump(request, handle)
    payload = run_local_mesh(
        os.path.join(root, "request.json"),
        os.path.join(root, "labels.i16"),
        os.path.join(root, "out"),
    )
    output = []
    for role in payload["roles"]:
        materials = []
        for item in role["materials"]:
            vertices = np.fromfile(item["vertex_path"], dtype="<f4")
            faces = np.fromfile(item["face_path"], dtype="<u4")
            materials.append({
                "id": item["material_id"],
                "vertexCount": item["vertex_count"],
                "triangleCount": item["triangle_count"],
                "vertexBytes": int(vertices.nbytes),
                "faceBytes": int(faces.nbytes),
                "volume": item["volume_mm3"],
                "expectedVolume": item["expected_volume_mm3"],
                "watertight": item["watertight"],
                "winding": item["winding_consistent"],
                "bounds": [item["bounds_min"], item["bounds_max"]],
            })
        output.append({
            "role": role["role"],
            "zEdges": role["z_edges"],
            "expectedVolume": role["expected_volume_mm3"],
            "materials": materials,
        })
    return output


cases = {}
for material_count in (4, 6, 8):
    cases[f"materials-{material_count}"] = run(
        f"materials-{material_count}",
        labels_for(),
        recipes_for(5, material_count),
        ["combined"],
        5,
        15,
        material_count,
    )
cases["five-color"] = run(
    "five-color",
    labels_for(),
    recipes_for(6, 5, air=True),
    ["combined"],
    6,
    15,
    5,
)
cases["eleven-layer"] = run(
    "eleven-layer",
    labels_for(),
    recipes_for(11, 8),
    ["combined"],
    11,
    15,
    8,
)
cases["transparent"] = run(
    "transparent",
    labels_for(transparent=True),
    recipes_for(5, 4),
    ["combined"],
    5,
    15,
    4,
)
cases["separate-backing"] = run(
    "separate-backing",
    labels_for(),
    recipes_for(5, 4),
    ["model", "backing"],
    5,
    15,
    4,
)
print(json.dumps(cases))
`);

function materialSummary(role: RoleMesh) {
  return role.materials.map((item) => ({
    id: item.id,
    vertexCount: item.vertexCount,
    triangleCount: item.triangleCount,
    volume: item.volume,
    expectedVolume: item.expectedVolume,
    watertight: item.watertight,
    winding: item.winding,
  }));
}

describe("shared palette mesher bridge", () => {
  it.each([4, 6, 8])("round-trips %i materials through local_mesh", (materialCount) => {
    const roles = (RESULT as Record<string, RoleMesh[]>)[`materials-${materialCount}`];
    expect(roles).toHaveLength(1);
    const role = roles[0];
    expect(role.role).toBe("combined");
    expect(role.zEdges).toEqual([0, 1, 2, 3, 4, 5, 20]);
    expect(role.expectedVolume).toBeCloseTo(2.992, 9);
    expect(role.materials.map((item) => item.id)).toEqual(
      Array.from({ length: materialCount }, (_, index) => index),
    );
    for (const item of role.materials) {
      expect(item.vertexBytes).toBe(item.vertexCount * 3 * 4);
      expect(item.faceBytes).toBe(item.triangleCount * 3 * 4);
      expect(item.vertexCount).toBeGreaterThan(0);
      expect(item.triangleCount).toBeGreaterThan(0);
      expect(item.watertight).toBe(true);
      expect(item.winding).toBe(true);
      expect(item.volume).toBeCloseTo(item.expectedVolume, 5);
    }
  });

  it("keeps Air recipe layers and a six-layer 5-color stack watertight", () => {
    const role = (RESULT as Record<string, RoleMesh[]>)["five-color"][0];
    expect(role.zEdges).toEqual([0, 1, 2, 3, 4, 5, 6, 21]);
    expect(role.expectedVolume).toBeCloseTo(3.1064, 9);
    expect(materialSummary(role)).toHaveLength(5);
    for (const item of role.materials) {
      expect(item.watertight).toBe(true);
      expect(item.volume).toBeCloseTo(item.expectedVolume, 5);
    }
  });

  it("maps an 11-layer DP schedule without dense layer expansion", () => {
    const role = (RESULT as Record<string, RoleMesh[]>)["eleven-layer"][0];
    expect(role.zEdges).toEqual([0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 26]);
    expect(role.expectedVolume).toBeCloseTo(3.8896, 9);
    expect(role.materials).toHaveLength(8);
    expect(Math.max(...role.materials.map((item) => item.bounds[1][2]))).toBeCloseTo(
      26 * 0.08,
      5,
    );
  });

  it("keeps transparent cells open through the backing footprint", () => {
    const role = (RESULT as Record<string, RoleMesh[]>)["transparent"][0];
    expect(role.expectedVolume).toBeCloseTo(2.8, 9);
    expect(role.materials).toHaveLength(4);
    for (const item of role.materials) {
      expect(item.watertight).toBe(true);
      expect(item.volume).toBeCloseTo(item.expectedVolume, 5);
    }
  });

  it("keeps model and backing roles as independent meshes", () => {
    const roles = (RESULT as Record<string, RoleMesh[]>)["separate-backing"];
    expect(roles.map((role) => role.role)).toEqual(["model", "backing"]);
    expect(roles[0].zEdges).toEqual([0, 1, 2, 3, 4, 5]);
    expect(roles[0].expectedVolume).toBeCloseTo(0.748, 9);
    expect(roles[1].zEdges).toEqual([0, 15]);
    expect(roles[1].expectedVolume).toBeCloseTo(2.244, 9);
    expect(roles[1].materials).toHaveLength(1);
    expect(roles[1].materials[0].id).toBe(0);
    expect(roles[1].materials[0].bounds[0][2]).toBeCloseTo(0, 6);
    expect(roles[1].materials[0].bounds[1][2]).toBeCloseTo(1.2, 5);
  });
});
