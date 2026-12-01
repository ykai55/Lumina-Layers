import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../../api/converter", () => ({ uploadLut: vi.fn() }));
vi.mock("../localLutCatalog", () => ({ listLocalLutCatalog: vi.fn() }));
vi.mock("../localLutStorage", () => ({ getLocalLutFile: vi.fn() }));

import { uploadLut } from "../../api/converter";
import { listLocalLutCatalog } from "../localLutCatalog";
import { getLocalLutFile } from "../localLutStorage";
import {
  ensureLocalLutInBridge,
  resetLocalBridgeLutCacheForTests,
} from "../localBridgeLut";

const mockUploadLut = vi.mocked(uploadLut);
const mockListLocalLutCatalog = vi.mocked(listLocalLutCatalog);
const mockGetLocalLutFile = vi.mocked(getLocalLutFile);

describe("local bridge LUT staging", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    resetLocalBridgeLutCacheForTests();
    mockListLocalLutCatalog.mockResolvedValue([
      {
        entry: {
          id: "lut-1234567890",
          name: "Local four",
          fileName: "local-four.npz",
          format: "npz",
          byteLength: 4,
          importedAt: "2026-12-01T00:00:00.000Z",
          colorMode: "4-Color (RYBW)",
          channelCount: 4,
          colorCount: 4,
          palette: [],
          swatches: [],
        },
        displayName: "Local four",
      },
    ]);
    mockGetLocalLutFile.mockResolvedValue({
      entry: {
        id: "lut-1234567890",
        name: "Local four",
        fileName: "local-four.npz",
        format: "npz",
        byteLength: 4,
        importedAt: "2026-12-01T00:00:00.000Z",
        colorMode: "4-Color (RYBW)",
        channelCount: 4,
        colorCount: 4,
        palette: [],
        swatches: [],
      },
      bytes: new Uint8Array([1, 2, 3, 4]).buffer,
    });
    mockUploadLut.mockResolvedValue({
      status: "ok",
      message: "saved",
      name: "Custom - local-four-lut-1234",
    });
  });

  it("uploads the original bytes once and reuses the backend name", async () => {
    const first = await ensureLocalLutInBridge("Local four");
    const second = await ensureLocalLutInBridge("Local four");

    expect(first).toBe("Custom - local-four-lut-1234");
    expect(second).toBe(first);
    expect(mockGetLocalLutFile).toHaveBeenCalledWith("lut-1234567890");
    expect(mockUploadLut).toHaveBeenCalledOnce();
    const file = mockUploadLut.mock.calls[0][0];
    expect(file.name).toBe("local-four-lut-1234.npz");
  });

  it("rejects a display name that is no longer in the local library", async () => {
    await expect(ensureLocalLutInBridge("gone")).rejects.toMatchObject({
      code: "lut-not-found",
    });
    expect(mockUploadLut).not.toHaveBeenCalled();
  });
});
