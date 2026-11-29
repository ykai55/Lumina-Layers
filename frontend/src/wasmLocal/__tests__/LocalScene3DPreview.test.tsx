import { render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { LocalViewerMesh, LocalWasmResult } from "../localExport";
import LocalScene3DPreview from "../LocalScene3DPreview";

const bridgeState = vi.hoisted(() => ({
  webgl: true,
  build: vi.fn(),
}));

vi.mock("../localModelGlb", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../localModelGlb")>();
  return {
    ...actual,
    canUseLocalModelWebGL: () => bridgeState.webgl,
    buildLocalModelGlb: bridgeState.build,
  };
});

vi.mock("../../components/Scene3D", () => ({
  default: ({ modelUrl, localOnly }: { modelUrl?: string; localOnly?: boolean }) => (
    <div
      data-testid="scene3d-container"
      data-model-url={modelUrl}
      data-local-only={String(localOnly)}
    />
  ),
}));

function viewerMesh(): LocalViewerMesh {
  return {
    id: 0,
    name: "Basic 红色",
    color: "#FE3D36",
    role: "combined",
    positions: new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]),
    indices: new Uint32Array([0, 1, 2]),
    bbox: { min: [0, 0, 0], max: [1, 1, 0] },
    vertexCount: 3,
    triangleCount: 1,
  };
}

function result(meshes: LocalViewerMesh[] = [viewerMesh()]): LocalWasmResult {
  return {
    bytes: new Uint8Array([1]),
    sha256: "",
    filename: "local.3mf",
    package: "3mf",
    mimeType: "model/3mf",
    projects: [],
    viewerMeshes: meshes,
    preview: null,
    layerPreviews: [],
    warnings: [],
    stats: {
      production: true,
      writer: "neroued",
      writerError: null,
      archiveBytes: 1,
      vertices: 3,
      triangles: 1,
      volume: 1,
      allWatertight: true,
      bbox: null,
      widthPx: 1,
      heightPx: 1,
      pixelScaleMm: 0.4,
      layers: 5,
      quantizeColors: 48,
      cleanup: null,
      catalogRows: 1,
      catalogCacheHit: false,
      fatcat: null,
    },
    timings: {
      totalMs: 1,
      pipelineMs: null,
      catalogMs: null,
      meshMs: null,
      writeMs: null,
      fatcatLoadMs: null,
      fatcatComposeMs: null,
    },
  };
}

const LABELS = {
  label: "Generated 3D model",
  loadingLabel: "Preparing",
  unavailableLabel: "WebGL unavailable",
  failedLabel: "Preview failed",
};

describe("LocalScene3DPreview", () => {
  beforeEach(() => {
    bridgeState.webgl = true;
    bridgeState.build.mockReset();
    bridgeState.build.mockResolvedValue(
      new Blob(["glb"], { type: "model/gltf-binary" }),
    );
    Object.defineProperty(URL, "createObjectURL", {
      configurable: true,
      value: vi.fn(() => "blob:local-glb"),
    });
    Object.defineProperty(URL, "revokeObjectURL", {
      configurable: true,
      value: vi.fn(),
    });
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("mounts the shared Scene3D with a local GLB URL", async () => {
    const localResult = result();
    render(<LocalScene3DPreview result={localResult} fallback={<div>2D fallback</div>} {...LABELS} />);

    await waitFor(() => {
      expect(screen.getByTestId("scene3d-container")).toHaveAttribute(
        "data-model-url",
        "blob:local-glb",
      );
    });
    expect(screen.getByTestId("scene3d-container")).toHaveAttribute(
      "data-local-only",
      "true",
    );
    expect(bridgeState.build).toHaveBeenCalledWith(localResult.viewerMeshes);
  });

  it("keeps the 2D fallback when WebGL is unavailable", () => {
    bridgeState.webgl = false;
    render(<LocalScene3DPreview result={result()} fallback={<div>2D fallback</div>} {...LABELS} />);

    expect(screen.getByTestId("local-preview-3d-status")).toHaveTextContent(
      LABELS.unavailableLabel,
    );
    expect(screen.getByText("2D fallback")).toBeInTheDocument();
    expect(screen.queryByTestId("scene3d-container")).not.toBeInTheDocument();
    expect(bridgeState.build).not.toHaveBeenCalled();
  });

  it("reports a result without worker meshes instead of re-parsing the 3MF", () => {
    render(<LocalScene3DPreview result={result([])} fallback={<div>2D fallback</div>} {...LABELS} />);

    expect(screen.getByTestId("local-preview-3d-status")).toHaveTextContent(
      LABELS.failedLabel,
    );
    expect(bridgeState.build).not.toHaveBeenCalled();
  });
});
