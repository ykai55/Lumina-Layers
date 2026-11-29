import { afterEach, describe, expect, it, vi } from "vitest";

import type {
  LocalBatchArchive,
  LocalBatchManifest,
  LocalBatchManifestFile,
} from "../localBatch";
import { presentLocalBatchResult } from "../localBatchResult";

function manifestFile(
  overrides: Partial<LocalBatchManifestFile>,
): LocalBatchManifestFile {
  return {
    source: "image.png",
    title: "image-local",
    status: "success",
    output: "image-local-production.3mf",
    package: "3mf",
    production: true,
    bytes: 2,
    sha256: "a".repeat(64),
    material_count: 4,
    color_layers: 5,
    separate_backing: false,
    backing_output: "same_project",
    projects: [],
    duration_ms: 10,
    error: null,
    issues: [],
    warnings: [],
    ...overrides,
  };
}

function archive(): LocalBatchArchive {
  const manifest: LocalBatchManifest = {
    schema: "lumina-local-batch-v1",
    created_at: "2026-11-30T01:02:03.000Z",
    cancelled: true,
    summary: {
      total: 3,
      succeeded: 1,
      failed: 0,
      skipped: 1,
      cancelled: 1,
    },
    settings: {
      pixel_scale_mm: 0.4,
      material_count: 4,
      material_directories: ["brand/dark", "brand/yellow", "brand/red", "brand/white"],
      color_layers: 5,
      layer_height_mm: 0.08,
      quantize_colors: 48,
      enable_cleanup: true,
      auto_dynamic_range: false,
      use_lut_constrained: false,
      hue_enable: false,
      hue_weight: 0,
      chroma_gate: 0,
      backing_infill_density_percent: 100,
      separate_backing: false,
      backing_output: "same_project",
      backing_index: 3,
      printer_model: "bambu-lab-x2d",
      nozzle_size_mm: 0.4,
      build_plate_id: "textured-pei-plate",
    },
    files: [
      manifestFile({
        source: "art.png",
        output: "art-local-production.3mf",
      }),
      manifestFile({
        source: "vector.svg",
        title: "vector-local",
        status: "skipped",
        output: null,
        package: null,
        production: false,
        bytes: null,
        sha256: null,
        issues: [{ key: "local_wasm_issue_svg" }],
        duration_ms: null,
      }),
      manifestFile({
        source: "second.png",
        title: "second-local",
        status: "cancelled",
        output: null,
        package: null,
        production: false,
        bytes: null,
        sha256: null,
        error: "local_wasm_cancelled",
        duration_ms: null,
      }),
    ],
  };
  return {
    bytes: new Uint8Array([1, 2, 3]),
    filename: "lumina-local-batch-20261130-010203.zip",
    manifest,
    entryNames: ["art-local-production.3mf", "manifest.json"],
    entries: {
      "art-local-production.3mf": new Uint8Array([9, 9, 9]),
      "manifest.json": new Uint8Array([123, 125]),
    },
  };
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe("presentLocalBatchResult", () => {
  it("maps local outcomes and downloads into the shared batch response", () => {
    let nextUrl = 0;
    const createObjectURL = vi
      .spyOn(URL, "createObjectURL")
      .mockImplementation(() => `blob:local-batch-${++nextUrl}`);
    const revokeObjectURL = vi
      .spyOn(URL, "revokeObjectURL")
      .mockImplementation(() => {});

    const presentation = presentLocalBatchResult(archive(), {
      translate: (key) =>
        key === "local_wasm_issue_svg" ? "SVG is not supported" : key,
    });

    expect(createObjectURL).toHaveBeenCalledTimes(2);
    expect(presentation.archiveFilename).toBe(
      "lumina-local-batch-20261130-010203.zip",
    );
    expect(presentation.response).toMatchObject({
      status: "partial",
      message: "lumina-local-batch-20261130-010203.zip",
      download_url: "blob:local-batch-1",
      preview_3d_url: null,
      warnings: [],
    });
    expect(presentation.response.results).toEqual([
      {
        filename: "art-local-production.3mf",
        status: "success",
        error: undefined,
        download_url: "blob:local-batch-2",
      },
      {
        filename: "vector.svg",
        status: "skipped",
        error: "SVG is not supported",
        download_url: null,
      },
      {
        filename: "second.png",
        status: "cancelled",
        error: "local_wasm_cancelled",
        download_url: null,
      },
    ]);
    expect(presentation.response.results[2].error).toBe("local_wasm_cancelled");
    presentation.revoke();
    expect(URL.revokeObjectURL).toHaveBeenCalledTimes(2);
    expect(revokeObjectURL).toHaveBeenCalledWith("blob:local-batch-1");
  });

  it("revokes each object URL once and keeps failed archives without a ZIP link", () => {
    vi.spyOn(URL, "createObjectURL").mockImplementation(() => "blob:local");
    const revokeObjectURL = vi
      .spyOn(URL, "revokeObjectURL")
      .mockImplementation(() => {});
    const failedArchive = archive();
    failedArchive.manifest.summary = {
      total: 1,
      succeeded: 0,
      failed: 1,
      skipped: 0,
      cancelled: 0,
    };
    failedArchive.manifest.files = [
      manifestFile({
        source: "broken.png",
        status: "failed",
        output: null,
        package: null,
        error: "image decode failed",
      }),
    ];

    const presentation = presentLocalBatchResult(failedArchive);
    expect(presentation.response.status).toBe("failed");
    expect(presentation.response.download_url).toBeNull();
    expect(presentation.response.results[0]).toMatchObject({
      filename: "broken.png",
      status: "failed",
      error: "image decode failed",
    });
    expect(URL.createObjectURL).not.toHaveBeenCalled();

    presentation.revoke();
    presentation.revoke();
    expect(revokeObjectURL).not.toHaveBeenCalled();
  });
});
