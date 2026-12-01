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
});
