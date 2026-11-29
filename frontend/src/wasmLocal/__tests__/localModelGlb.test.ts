import { describe, expect, it } from "vitest";

import type { LocalViewerMesh } from "../localExport";
import { buildLocalModelGlb, selectLocalPreviewMeshes } from "../localModelGlb";

function viewerMesh(
  overrides: Partial<LocalViewerMesh> = {},
): LocalViewerMesh {
  return {
    id: 0,
    name: "Basic 红色",
    color: "#FE3D36",
    role: "combined",
    positions: new Float32Array([
      0, 0, 0,
      4, 0, 0,
      0, 3, 0,
    ]),
    indices: new Uint32Array([0, 1, 2]),
    bbox: { min: [0, 0, 0], max: [4, 3, 0] },
    vertexCount: 3,
    triangleCount: 1,
    ...overrides,
  };
}

async function readGlbJson(blob: Blob): Promise<{
  nodes?: Array<{ name?: string }>;
  meshes?: unknown[];
}> {
  const buffer = await blob.arrayBuffer();
  const view = new DataView(buffer);
  expect(view.getUint32(0, true)).toBe(0x46546c67);
  const jsonLength = view.getUint32(12, true);
  expect(view.getUint32(16, true)).toBe(0x4e4f534a);
  return JSON.parse(
    new TextDecoder().decode(new Uint8Array(buffer, 20, jsonLength)),
  );
}

describe("localModelGlb", () => {
  it("prefers the colour plate and drops a separate backing plate", () => {
    const color = viewerMesh({ name: "colour", role: "model" });
    const backing = viewerMesh({
      name: "Backing",
      role: "backing",
      color: "#FFFFFF",
    });

    expect(selectLocalPreviewMeshes([color, backing])).toEqual([color]);
    expect(selectLocalPreviewMeshes([backing])).toEqual([backing]);
  });

  it("encodes worker meshes as a binary GLB for Scene3D", async () => {
    const blob = await buildLocalModelGlb([
      viewerMesh({ name: "colour_red" }),
      viewerMesh({
        name: "colour_blue",
        color: "#2349B1",
        role: "model",
      }),
    ]);

    expect(blob.type).toBe("model/gltf-binary");
    expect(blob.size).toBeGreaterThan(20);
    const json = await readGlbJson(blob);
    expect(json.meshes).toHaveLength(2);
    expect(json.nodes?.map((node) => node.name)).toEqual(
      expect.arrayContaining(["colour_red", "colour_blue"]),
    );
  });
});
