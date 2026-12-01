import { beforeEach, describe, expect, it, vi } from "vitest";
import { AxiosError, AxiosHeaders, type InternalAxiosRequestConfig } from "axios";

import { createLocalBackendAdapter } from "../localBackendAdapter";
import { localBackendClient, type LocalBackendResponse } from "../localBackendClient";

function response(overrides: Partial<LocalBackendResponse> = {}): LocalBackendResponse {
  return {
    status: 200,
    headers: [["content-type", "application/json"]],
    body: new TextEncoder().encode(JSON.stringify({ status: "ok" })).buffer,
    bodyLength: 13,
    durationMs: 1,
    runtimeMs: 1,
    error: null,
    traceback: null,
    ...overrides,
  };
}

function config(overrides: Record<string, unknown> = {}): InternalAxiosRequestConfig {
  return {
    url: "/convert/puzzle-layout-preview",
    baseURL: "/api",
    method: "post",
    headers: new AxiosHeaders({ "content-type": "application/json" }),
    data: JSON.stringify({ session_id: "s1" }),
    responseType: "json",
    ...overrides,
  } as unknown as InternalAxiosRequestConfig;
}

describe("local backend adapter", () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    localBackendClient.clearFileUrls();
  });

  it("keeps the existing URL, method and JSON response shape", async () => {
    const request = vi.spyOn(localBackendClient, "request").mockResolvedValue(
      response({ body: new TextEncoder().encode(JSON.stringify({ overlay_url: "/x" })).buffer }),
    );
    const result = await createLocalBackendAdapter()(config());
    expect(request).toHaveBeenCalledWith(
      expect.objectContaining({
        method: "POST",
        path: "/api/convert/puzzle-layout-preview",
        query: "",
      }),
    );
    expect(result.status).toBe(200);
    expect(result.data).toEqual({ overlay_url: "/x" });
  });

  it("turns FormData into generic fields and file entries", async () => {
    const request = vi.spyOn(localBackendClient, "request").mockResolvedValue(response());
    const form = new FormData();
    form.append("session_id", "s1");
    form.append("image", new File([new Uint8Array([1, 2, 3])], "a.png", { type: "image/png" }));
    await createLocalBackendAdapter()(
      config({ data: form, headers: new AxiosHeaders({ accept: "application/json" }) }),
    );
    const sent = request.mock.calls[0][0];
    expect(sent.fields).toEqual([["session_id", "s1"]]);
    expect(sent.files).toHaveLength(1);
    expect(sent.files?.[0]).toMatchObject({
      field: "image",
      filename: "a.png",
      contentType: "image/png",
    });
    expect(Array.from(new Uint8Array(sent.files![0].data))).toEqual([1, 2, 3]);
  });

  it("rejects non-2xx responses with an AxiosError response", async () => {
    vi.spyOn(localBackendClient, "request").mockResolvedValue(
      response({
        status: 409,
        body: new TextEncoder().encode(JSON.stringify({ detail: "Preview data is unavailable" })).buffer,
      }),
    );
    await expect(createLocalBackendAdapter()(config())).rejects.toMatchObject({
      response: { status: 409, data: { detail: "Preview data is unavailable" } },
    });
    await expect(createLocalBackendAdapter()(config())).rejects.toBeInstanceOf(AxiosError);
  });

  it("resolves backend file URLs to blob URLs without per-feature mapping", async () => {
    const request = vi
      .spyOn(localBackendClient, "request")
      .mockImplementation(async (sent) => {
        if (sent.path === "/api/files/overlay-1") {
          return response({
            headers: [["content-type", "image/png"]],
            body: new Uint8Array([137, 80, 78, 71]).buffer,
            bodyLength: 4,
          });
        }
        return response({
          body: new TextEncoder().encode(
            JSON.stringify({ overlay_url: "/api/files/overlay-1" }),
          ).buffer,
        });
      });
    vi.spyOn(URL, "createObjectURL").mockReturnValue("blob:local-overlay");
    const result = await createLocalBackendAdapter()(config());
    expect(result.data).toEqual({ overlay_url: "blob:local-overlay" });
    expect(request).toHaveBeenCalledWith(
      expect.objectContaining({ method: "GET", path: "/api/files/overlay-1" }),
    );
  });

  it("returns binary editor-project downloads as blobs with their content type", async () => {
    const gzip = new Uint8Array([0x1f, 0x8b, 0x08, 0x00]);
    const request = vi.spyOn(localBackendClient, "request").mockResolvedValue(
      response({
        headers: [["content-type", "application/gzip"]],
        body: gzip.buffer,
        bodyLength: gzip.byteLength,
      }),
    );
    const result = await createLocalBackendAdapter()(
      config({
        url: "/convert/editor-project/session-1",
        method: "get",
        data: undefined,
        responseType: "blob",
        params: { editor_content_revision: 3, selection_revision: 2 },
        headers: new AxiosHeaders(),
      }),
    );
    expect(request).toHaveBeenCalledWith(
      expect.objectContaining({
        method: "GET",
        path: "/api/convert/editor-project/session-1",
        query: "editor_content_revision=3&selection_revision=2",
      }),
    );
    expect(result.data).toBeInstanceOf(Blob);
    expect((result.data as Blob).type).toBe("application/gzip");
    expect(new Uint8Array(await (result.data as Blob).arrayBuffer())).toEqual(gzip);
  });

  it("keeps material workbench form fields and JSON response shapes", async () => {
    const request = vi
      .spyOn(localBackendClient, "request")
      .mockImplementation(async (sent) => {
        if (sent.path === "/api/extractor/material-gamut/coverage") {
          return response({
            body: new TextEncoder().encode(
              JSON.stringify({
                status: "ok",
                coverage: { percent: 6.16, reached_cell_count: 517, reference_cell_count: 8392 },
                source: { kind: "quick_sample", was_cached: false },
              }),
            ).buffer,
          });
        }
        return response({
          body: new TextEncoder().encode(
            JSON.stringify({ status: "ok", cached: false, entry: null }),
          ).buffer,
        });
      });
    const gamutForm = new FormData();
    gamutForm.append("material_directory_names", JSON.stringify(["white", "red"]));
    gamutForm.append("layer_mode", "fixed");
    gamutForm.append("layer_count", "5");
    gamutForm.append("layer_height_mm", "0.08");
    gamutForm.append("substrate", "white");
    gamutForm.append("max_points", "8000");
    const gamut = await createLocalBackendAdapter()(
      config({
        url: "/extractor/material-gamut/coverage",
        data: gamutForm,
        headers: new AxiosHeaders(),
      }),
    );
    expect(request.mock.calls[0][0]).toMatchObject({
      method: "POST",
      path: "/api/extractor/material-gamut/coverage",
      fields: [
        ["material_directory_names", JSON.stringify(["white", "red"])],
        ["layer_mode", "fixed"],
        ["layer_count", "5"],
        ["layer_height_mm", "0.08"],
        ["substrate", "white"],
        ["max_points", "8000"],
      ],
    });
    expect(gamut.data).toMatchObject({
      status: "ok",
      coverage: { percent: 6.16 },
      source: { kind: "quick_sample", was_cached: false },
    });

    const cacheForm = new FormData();
    cacheForm.append("material_directory_names", JSON.stringify(["white", "red"]));
    cacheForm.append("layer_count", "5");
    cacheForm.append("layer_height_mm", "0.08");
    cacheForm.append("substrate", "white");
    const cache = await createLocalBackendAdapter()(
      config({
        url: "/extractor/material-solver-cache/status",
        data: cacheForm,
        headers: new AxiosHeaders(),
      }),
    );
    expect(request.mock.calls[1][0]).toMatchObject({
      method: "POST",
      path: "/api/extractor/material-solver-cache/status",
      fields: [
        ["material_directory_names", JSON.stringify(["white", "red"])],
        ["layer_count", "5"],
        ["layer_height_mm", "0.08"],
        ["substrate", "white"],
      ],
    });
    expect(cache.data).toEqual({ status: "ok", cached: false, entry: null });
  });

  it("sends an extractor image upload and resolves its preview download", async () => {
    const request = vi
      .spyOn(localBackendClient, "request")
      .mockImplementation(async (sent) => {
        if (sent.path === "/api/files/rotated-1") {
          return response({
            headers: [["content-type", "image/png"]],
            body: new Uint8Array([137, 80, 78, 71]).buffer,
            bodyLength: 4,
          });
        }
        return response({
          body: new TextEncoder().encode(
            JSON.stringify({ preview_url: "/api/files/rotated-1", width: 120, height: 160 }),
          ).buffer,
        });
      });
    vi.spyOn(URL, "createObjectURL").mockReturnValue("blob:local-rotated");
    const form = new FormData();
    form.append("image", new File([new Uint8Array([1, 2, 3])], "board.png", { type: "image/png" }));
    const result = await createLocalBackendAdapter()(
      config({
        url: "/extractor/rotate",
        data: form,
        headers: new AxiosHeaders(),
        params: { direction: "cw" },
      }),
    );
    expect(request).toHaveBeenCalledWith(
      expect.objectContaining({
        method: "POST",
        path: "/api/extractor/rotate",
        query: "direction=cw",
      }),
    );
    const sent = request.mock.calls[0][0];
    expect(sent.fields).toEqual([]);
    expect(sent.files?.[0]).toMatchObject({
      field: "image",
      filename: "board.png",
      contentType: "image/png",
    });
    expect(result.data).toEqual({
      preview_url: "blob:local-rotated",
      width: 120,
      height: 160,
    });
    expect(request).toHaveBeenCalledWith(
      expect.objectContaining({ method: "GET", path: "/api/files/rotated-1" }),
    );
  });

  it("runs the ColorChecker reference, upload, detect and calibrate calls with blob previews", async () => {
    const requestedPaths: string[] = [];
    const request = vi
      .spyOn(localBackendClient, "request")
      .mockImplementation(async (sent) => {
        requestedPaths.push(`${sent.method} ${sent.path}`);
        if (sent.path.startsWith("/api/files/")) {
          const isPng = sent.path.includes("warp");
          return response({
            headers: [["content-type", isPng ? "image/png" : "image/jpeg"]],
            body: new Uint8Array(isPng ? [137, 80, 78, 71] : [255, 216, 255, 224]).buffer,
            bodyLength: 4,
          });
        }
        if (sent.path === "/api/extractor/colorchecker-references") {
          return response({
            body: new TextEncoder().encode(
              JSON.stringify({
                defaultReferenceId: "dafan",
                references: [{ id: "dafan", name: "Dafan", patchCount: 24 }],
              }),
            ).buffer,
          });
        }
        if (sent.path === "/api/system/preview-resources") {
          return response({
            body: new TextEncoder().encode(
              JSON.stringify({
                resource_id: "source-1",
                preview_id: "source-preview-1",
                preview_url: "/api/files/source-preview",
                full_width: 840,
                full_height: 504,
                preview_width: 840,
                preview_height: 504,
                source_type: "standard",
              }),
            ).buffer,
          });
        }
        if (sent.path === "/api/extractor/colorchecker-detect-chart") {
          return response({
            body: new TextEncoder().encode(
              JSON.stringify({
                detected: true,
                corners: [
                  { x: 40, y: 40 },
                  { x: 800, y: 40 },
                  { x: 800, y: 464 },
                  { x: 40, y: 464 },
                ],
                patchOrientation: "normal",
                confidence: 0.95,
                score: 0.01,
                mode: "auto",
                reason: "",
                candidateCount: 1,
              }),
            ).buffer,
          });
        }
        if (sent.path === "/api/extractor/colorchecker-warp-preview") {
          return response({
            body: new TextEncoder().encode(
              JSON.stringify({
                preview_url: "/api/files/warp-preview",
                preview_width: 720,
                preview_height: 480,
                auto_patch_points: [{ x: 1, y: 2 }],
              }),
            ).buffer,
          });
        }
        return response({
          body: new TextEncoder().encode(
            JSON.stringify({
              calibrated_preview_url: "/api/files/calibrated-preview",
              calibrated_preview_file_id: "calibrated-preview",
              calibrated_full_file_id: "full-1",
              overlay_url: "/api/files/overlay-preview",
              overlay_preview_file_id: "overlay-preview",
              full_width: 840,
              full_height: 504,
              preview_width: 840,
              preview_height: 504,
              patch_points: [{ x: 1, y: 2 }],
              display_summary: {
                deltaE00: { mean: 0.33, median: 0.13, p95: 1.66, max: 2.86 },
              },
            }),
          ).buffer,
        });
      });
    vi.spyOn(URL, "createObjectURL")
      .mockReturnValueOnce("blob:local-source-preview")
      .mockReturnValueOnce("blob:local-warp-preview")
      .mockReturnValueOnce("blob:local-calibrated-preview")
      .mockReturnValueOnce("blob:local-overlay-preview");

    const references = await createLocalBackendAdapter()(
      config({
        url: "/extractor/colorchecker-references",
        method: "get",
        data: undefined,
        headers: new AxiosHeaders(),
      }),
    );
    expect(references.data).toMatchObject({
      defaultReferenceId: "dafan",
      references: [{ id: "dafan" }],
    });

    const uploadForm = new FormData();
    uploadForm.append("file", new File([new Uint8Array([137, 80, 78, 71])], "chart.png", {
      type: "image/png",
    }));
    uploadForm.append("context", "colorchecker");
    const source = await createLocalBackendAdapter()(
      config({
        url: "/system/preview-resources",
        data: uploadForm,
        headers: new AxiosHeaders(),
      }),
    );
    expect(source.data).toMatchObject({
      resource_id: "source-1",
      preview_url: "blob:local-source-preview",
    });
    const uploadSent = request.mock.calls[1][0];
    expect(uploadSent).toMatchObject({
      path: "/api/system/preview-resources",
      fields: [["context", "colorchecker"]],
    });
    expect(uploadSent.files?.[0]).toMatchObject({
      field: "file",
      filename: "chart.png",
      contentType: "image/png",
    });

    const detectForm = new FormData();
    detectForm.append("colorchecker_source_file_id", "source-1");
    detectForm.append("patch_layout", "4x6");
    detectForm.append("reference_id", "dafan");
    const detect = await createLocalBackendAdapter()(
      config({
        url: "/extractor/colorchecker-detect-chart",
        data: detectForm,
        headers: new AxiosHeaders(),
      }),
    );
    expect(detect.data).toMatchObject({ detected: true, candidateCount: 1 });
    const detectSent = request.mock.calls
      .map(([sent]) => sent)
      .find((sent) => sent.path === "/api/extractor/colorchecker-detect-chart");
    expect(detectSent?.fields).toEqual([
      ["colorchecker_source_file_id", "source-1"],
      ["patch_layout", "4x6"],
      ["reference_id", "dafan"],
    ]);

    const warpForm = new FormData();
    warpForm.append("colorchecker_source_file_id", "source-1");
    warpForm.append("corner_points", JSON.stringify([[40, 40], [800, 40], [800, 464], [40, 464]]));
    warpForm.append("corner_points_width", "840");
    warpForm.append("corner_points_height", "504");
    warpForm.append("patch_layout", "4x6");
    warpForm.append("patch_orientation", "normal");
    const warp = await createLocalBackendAdapter()(
      config({
        url: "/extractor/colorchecker-warp-preview",
        data: warpForm,
        headers: new AxiosHeaders(),
      }),
    );
    expect(warp.data).toMatchObject({
      preview_url: "blob:local-warp-preview",
      preview_width: 720,
      preview_height: 480,
    });

    const calibrateForm = new FormData();
    calibrateForm.append("colorchecker_source_file_id", "source-1");
    calibrateForm.append("corner_points", JSON.stringify([[40, 40], [800, 40], [800, 464], [40, 464]]));
    calibrateForm.append("corner_points_width", "840");
    calibrateForm.append("corner_points_height", "504");
    calibrateForm.append("patch_points", JSON.stringify([{ x: 1, y: 2 }]));
    calibrateForm.append("reference_id", "dafan");
    const calibrate = await createLocalBackendAdapter()(
      config({
        url: "/extractor/colorchecker-calibrate",
        data: calibrateForm,
        headers: new AxiosHeaders(),
      }),
    );
    expect(calibrate.data).toMatchObject({
      calibrated_preview_url: "blob:local-calibrated-preview",
      overlay_url: "blob:local-overlay-preview",
      calibrated_full_file_id: "full-1",
      display_summary: {
        deltaE00: { mean: 0.33, median: 0.13, p95: 1.66, max: 2.86 },
      },
    });
    expect(requestedPaths).toEqual(expect.arrayContaining([
      "GET /api/extractor/colorchecker-references",
      "POST /api/system/preview-resources",
      "GET /api/files/source-preview",
      "POST /api/extractor/colorchecker-detect-chart",
      "POST /api/extractor/colorchecker-warp-preview",
      "GET /api/files/warp-preview",
      "POST /api/extractor/colorchecker-calibrate",
      "GET /api/files/calibrated-preview",
      "GET /api/files/overlay-preview",
    ]));
  });

  it("runs gradient-card Stage A, material save and reports the native kit error", async () => {
    const requestedPaths: string[] = [];
    const request = vi
      .spyOn(localBackendClient, "request")
      .mockImplementation(async (sent) => {
        requestedPaths.push(`${sent.method} ${sent.path}`);
        if (sent.path === "/api/files/stage-a-params") {
          return response({
            body: new TextEncoder().encode(
              JSON.stringify({ parameters: { channels: [{ color_name: "PLA Basic" }] } }),
            ).buffer,
          });
        }
        if (sent.path.startsWith("/api/files/") && sent.path.includes("warp")) {
          return response({
            headers: [["content-type", "image/png"]],
            body: new Uint8Array([137, 80, 78, 71]).buffer,
            bodyLength: 4,
          });
        }
        if (sent.path === "/api/extractor/extract-gradient-card-stage-a") {
          return response({
            body: new TextEncoder().encode(
              JSON.stringify({
                session_id: "gradient-session",
                status: "ok",
                message: "Gradient card Stage A material extracted successfully",
                stage_a_params_url: "/api/files/stage-a-params",
                white_warp_preview_url: "/api/files/white-warp",
                black_warp_preview_url: "/api/files/black-warp",
                fit_summary: {
                  overall_validation: { mean_delta_e: 0.03 },
                },
                material_summary: {
                  sample_count: 12,
                  estimated_rgb: [129, 117, 108],
                },
                warnings: [],
              }),
            ).buffer,
          });
        }
        if (sent.path === "/api/extractor/save-gradient-card-material") {
          return response({
            body: new TextEncoder().encode(
              JSON.stringify({
                status: "ok",
                message: "Gradient card material saved successfully",
                material_file_url: "/api/files/material-archive",
                stage_a_params_url: "/api/files/stage-a-params",
                material_summary: {
                  directory_name: "Bridge Lab/Synthetic PLA",
                  verification_count: 1,
                },
                contribution: null,
              }),
            ).buffer,
          });
        }
        if (sent.path === "/api/calibration/generate-single-stage-kit") {
          return response({
            status: 500,
            body: new TextEncoder().encode(
              JSON.stringify({
                detail: "ModuleNotFoundError: No module named 'neroued_3mf'",
              }),
            ).buffer,
          });
        }
        return response({
          body: new TextEncoder().encode(JSON.stringify({ material_name: "Synthetic PLA" })).buffer,
        });
      });
    vi.spyOn(URL, "createObjectURL")
      .mockReturnValueOnce("blob:local-stage-a")
      .mockReturnValueOnce("blob:local-white-warp")
      .mockReturnValueOnce("blob:local-black-warp")
      .mockReturnValueOnce("blob:local-material-archive");

    const stageForm = new FormData();
    stageForm.append(
      "dataset_zip",
      new File([new Uint8Array([80, 75, 3, 4])], "kit.zip", { type: "application/zip" }),
    );
    stageForm.append(
      "white_image",
      new File([new Uint8Array([137, 80, 78, 71])], "white.png", { type: "image/png" }),
    );
    stageForm.append(
      "black_image",
      new File([new Uint8Array([137, 80, 78, 71])], "black.png", { type: "image/png" }),
    );
    stageForm.append(
      "white_corner_points",
      JSON.stringify([[0, 0], [599, 0], [599, 399], [0, 399]]),
    );
    stageForm.append(
      "black_corner_points",
      JSON.stringify([[0, 0], [599, 0], [599, 399], [0, 399]]),
    );
    stageForm.append("image_source", "raw");
    const extracted = await createLocalBackendAdapter()(
      config({
        url: "/extractor/extract-gradient-card-stage-a",
        data: stageForm,
        headers: new AxiosHeaders(),
      }),
    );
    const stageSent = request.mock.calls[0][0];
    expect(stageSent).toMatchObject({
      method: "POST",
      path: "/api/extractor/extract-gradient-card-stage-a",
      fields: [
        ["white_corner_points", "[[0,0],[599,0],[599,399],[0,399]]"],
        ["black_corner_points", "[[0,0],[599,0],[599,399],[0,399]]"],
        ["image_source", "raw"],
      ],
    });
    expect(stageSent.files?.map((file) => file.field)).toEqual([
      "dataset_zip",
      "white_image",
      "black_image",
    ]);
    expect(stageSent.files?.[0]).toMatchObject({
      filename: "kit.zip",
      contentType: "application/zip",
    });
    expect(extracted.data).toMatchObject({
      session_id: "gradient-session",
      stage_a_params_url: "blob:local-stage-a",
      white_warp_preview_url: "blob:local-white-warp",
      black_warp_preview_url: "blob:local-black-warp",
      material_summary: { sample_count: 12, estimated_rgb: [129, 117, 108] },
    });

    const saveForm = new FormData();
    saveForm.append("session_id", "gradient-session");
    saveForm.append("material_name", "Synthetic PLA");
    saveForm.append("brand", "Bridge Lab");
    const saved = await createLocalBackendAdapter()(
      config({
        url: "/extractor/save-gradient-card-material",
        data: saveForm,
        headers: new AxiosHeaders(),
      }),
    );
    const saveSent = request.mock.calls
      .map(([sent]) => sent)
      .find((sent) => sent.path === "/api/extractor/save-gradient-card-material");
    expect(saveSent?.fields).toEqual([
      ["session_id", "gradient-session"],
      ["material_name", "Synthetic PLA"],
      ["brand", "Bridge Lab"],
    ]);
    expect(saved.data).toMatchObject({
      material_file_url: "blob:local-material-archive",
      material_summary: { directory_name: "Bridge Lab/Synthetic PLA" },
      contribution: null,
    });

    await expect(
      createLocalBackendAdapter()(
        config({
          url: "/calibration/generate-single-stage-kit",
          data: JSON.stringify({
            palette: [{ material: "PLA Basic" }],
            material_default: "PLA Basic",
            layer_height_mm: 0.08,
          }),
        }),
      ),
    ).rejects.toMatchObject({
      response: {
        status: 500,
        data: { detail: "ModuleNotFoundError: No module named 'neroued_3mf'" },
      },
    });
    expect(requestedPaths).toEqual(expect.arrayContaining([
      "POST /api/extractor/extract-gradient-card-stage-a",
      "GET /api/files/stage-a-params",
      "GET /api/files/white-warp",
      "GET /api/files/black-warp",
      "POST /api/extractor/save-gradient-card-material",
      "GET /api/files/material-archive",
      "POST /api/calibration/generate-single-stage-kit",
    ]));
  });

  it("passes writer route downloads through the same blob rewrite", async () => {
    const request = vi.spyOn(localBackendClient, "request").mockImplementation(async (sent) => {
      if (sent.path.startsWith("/api/files/")) {
        return response({
          headers: [["content-type", "model/3mf"]],
          body: new Uint8Array([0x50, 0x4b, 0x03, 0x04]).buffer,
          bodyLength: 4,
        });
      }
      const files: Record<string, string> = {
        "/api/calibration/generate": "/api/files/calibration-board",
        "/api/calibration/generate-single-stage-kit": "/api/files/single-stage-kit",
        "/api/extractor/generate-material-swatch": "/api/files/material-swatch",
        "/api/convert/generate-puzzle": "/api/files/puzzle-3mf",
      };
      return response({
        body: new TextEncoder().encode(
          JSON.stringify({
            status: "ok",
            message: "Generated",
            download_url: files[sent.path],
          }),
        ).buffer,
      });
    });
    vi.spyOn(URL, "createObjectURL")
      .mockReturnValueOnce("blob:calibration-board")
      .mockReturnValueOnce("blob:single-stage-kit")
      .mockReturnValueOnce("blob:material-swatch")
      .mockReturnValueOnce("blob:puzzle-3mf");

    const expectations = [
      ["/calibration/generate", "blob:calibration-board"],
      ["/calibration/generate-single-stage-kit", "blob:single-stage-kit"],
      ["/extractor/generate-material-swatch", "blob:material-swatch"],
      ["/convert/generate-puzzle", "blob:puzzle-3mf"],
    ] as const;
    for (const [url, expectedDownload] of expectations) {
      const result = await createLocalBackendAdapter()(
        config({ url, data: JSON.stringify({ request: true }) }),
      );
      expect(result.data).toMatchObject({
        status: "ok",
        download_url: expectedDownload,
      });
    }

    expect(request.mock.calls.map(([sent]) => `${sent.method} ${sent.path}`)).toEqual([
      "POST /api/calibration/generate",
      "GET /api/files/calibration-board",
      "POST /api/calibration/generate-single-stage-kit",
      "GET /api/files/single-stage-kit",
      "POST /api/extractor/generate-material-swatch",
      "GET /api/files/material-swatch",
      "POST /api/convert/generate-puzzle",
      "GET /api/files/puzzle-3mf",
    ]);
  });

  it("sends project archives and reads workflow checkpoints through the same adapter", async () => {
    const checkpoint = new Uint8Array([0x50, 0x4b, 0x03, 0x04]);
    const request = vi
      .spyOn(localBackendClient, "request")
      .mockImplementation(async (sent) => {
        if (sent.path.startsWith("/api/projects/workflows/")) {
          return response({
            headers: [["content-type", "application/zip"]],
            body: checkpoint.buffer,
            bodyLength: checkpoint.byteLength,
          });
        }
        return response({
          body: new TextEncoder().encode(
            JSON.stringify({
              file_id: "revision-file",
              project_id: "project-1",
              revision_id: "revision-1",
            }),
          ).buffer,
        });
      });

    const revisionForm = new FormData();
    revisionForm.append(
      "project",
      new File([new Uint8Array([1, 2, 3])], "revision.lum", {
        type: "application/zip",
      }),
    );
    const revision = await createLocalBackendAdapter()(
      config({
        url: "/projects/revisions",
        data: revisionForm,
        headers: new AxiosHeaders(),
      }),
    );
    expect(revision.data).toEqual({
      file_id: "revision-file",
      project_id: "project-1",
      revision_id: "revision-1",
    });
    expect(request.mock.calls[0][0]).toMatchObject({
      method: "POST",
      path: "/api/projects/revisions",
      files: [
        {
          field: "project",
          filename: "revision.lum",
          contentType: "application/zip",
        },
      ],
    });

    const checkpointResponse = await createLocalBackendAdapter()(
      config({
        url: "/projects/workflows/single-stage/session-1",
        method: "get",
        data: undefined,
        responseType: "blob",
        headers: new AxiosHeaders(),
      }),
    );
    expect(request.mock.calls[1][0]).toMatchObject({
      method: "GET",
      path: "/api/projects/workflows/single-stage/session-1",
    });
    expect(checkpointResponse.data).toBeInstanceOf(Blob);
    expect((checkpointResponse.data as Blob).type).toBe("application/zip");
    expect(
      new Uint8Array(await (checkpointResponse.data as Blob).arrayBuffer()),
    ).toEqual(checkpoint);
  });
});
