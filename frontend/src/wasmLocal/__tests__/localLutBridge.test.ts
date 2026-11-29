import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { describe, expect, it, afterEach } from "vitest";

import {
  loadLocalLutMetadata,
  loadLocalLutRuntime,
  setLocalLutBridgeRunnerForTests,
} from "../localLutBridge";
import { LocalLutError, type LocalLutRuntime } from "../localLutTypes";
import { runLutBridgeInPython } from "./localLutPython";
import { REPO_ROOT, runPythonBridgeTest } from "./pythonBridge";

const FIXTURES = {
  "4c-cmyw": {
    path: "tests/fixtures/frozen_assets/luts/4c/Aliz&PLA&4色CMYW&20260223.npy",
    mode: "4-Color (CMYW)",
    rows: 1024,
    layers: 5,
    slots: ["White", "Cyan", "Magenta", "Yellow"],
    rgb: "7ad4a4fc1088a4930cca47383621be94b9a2d63790a48b4605cd66c8b8607ee9",
    stacks: "865a4708302d96c8814a2572c7266ec863018bf2147fa7dabb6f3cfd0e836906",
  },
  "4c-rybw": {
    path: "tests/fixtures/frozen_assets/luts/4c/Aliz&PLA&4色RYBW&20260211.npy",
    mode: "4-Color (RYBW)",
    rows: 1024,
    layers: 5,
    slots: ["White", "Red", "Yellow", "Blue"],
    rgb: "d5a4e7d225ec5f6b5fddf64ee50b358303268a3b27113cb8ca4acec34ea94273",
    stacks: "865a4708302d96c8814a2572c7266ec863018bf2147fa7dabb6f3cfd0e836906",
  },
  "5c-extended": {
    path: "tests/fixtures/lut_regression/Aliz/PETG/5色/Aliz&PETG&5color&红-黄-蓝-白-黑-20260304.npy",
    mode: "5-Color Extended",
    rows: 2468,
    layers: 6,
    slots: ["White", "Red", "Yellow", "Blue", "Black"],
    rgb: "8847ba31d7ac646a3532caef1741445705334740ab3562065103f78ccc09a1fc",
    stacks: "17719a8da0b5d4b9b2e784b402ccec7a458f31844e28c9a2ba7ffc96e56e351f",
  },
  "6c-cmyw": {
    path: "tests/fixtures/frozen_assets/luts/6c/Aliz&PLA&CMYW&品红-青-黄-绿-白-黑&20260223.npy",
    mode: "6-Color (CMYWGK 1296)",
    rows: 1296,
    layers: 5,
    slots: ["White", "Cyan", "Magenta", "Green", "Yellow", "Black"],
    rgb: "e79b5eb07c7461e5f99b98c33bf0c5c8b2690ca549b8f1d6701d6d18e8d31a88",
    stacks: "e0b829dd96c8afd101dd2959e33ae17440a20af8a6ec1e3dde3a21e6ea266c63",
  },
  "6c-rybw": {
    path: "tests/fixtures/frozen_assets/luts/6c/Aliz&PLA&RYBW&红-蓝-黄-绿-白-黑&20260211.npy",
    mode: "6-Color (RYBWGK 1296)",
    rows: 1296,
    layers: 5,
    slots: ["White", "Red", "Yellow", "Blue", "Green", "Black"],
    rgb: "d65bdebb5fbbeb516c6047f1d3d586cc54a2ac16862deee4c48ba6f3bd159ee8",
    stacks: "e0b829dd96c8afd101dd2959e33ae17440a20af8a6ec1e3dde3a21e6ea266c63",
  },
  "8c": {
    path: "tests/fixtures/frozen_assets/luts/8c/Aliz&PLA&8色红-黄-蓝-品红-青-白-绿-黑&20260213.npy",
    mode: "8-Color Max",
    rows: 2738,
    layers: 5,
    slots: [
      "Slot 1 (White)",
      "Slot 2 (Cyan)",
      "Slot 3 (Magenta)",
      "Slot 4 (Yellow)",
      "Slot 5 (Black)",
      "Slot 6 (Red)",
      "Slot 7 (Deep Blue)",
      "Slot 8 (Green)",
    ],
    rgb: "a23e79f411900ee99cf20136102997cae5a19d9545ef6509c605634700bf9d8e",
    stacks: "688a08fd9d162c26e51b4a56ac65ec7ed3b65b162a76e79e068e8e9dedaef7d2",
  },
} as const;

function sha256Bytes(bytes: Uint8Array): string {
  return createHash("sha256").update(bytes).digest("hex");
}

function sha256Stacks(stacks: Int32Array): string {
  return sha256Bytes(
    new Uint8Array(stacks.buffer, stacks.byteOffset, stacks.byteLength),
  );
}

function usePythonRunner(): void {
  setLocalLutBridgeRunnerForTests((fileName, bytes, requireRuntime) =>
    runLutBridgeInPython(fileName, new Uint8Array(bytes), requireRuntime),
  );
}

afterEach(() => setLocalLutBridgeRunnerForTests(null));

describe("local LUT bridge", () => {
  it.each(Object.entries(FIXTURES))(
    "returns the exact backend RGB and recipe bytes for %s",
    async (_label, fixture) => {
      usePythonRunner();
      const bytes = new Uint8Array(readFileSync(`${REPO_ROOT}/${fixture.path}`));
      const runtime: LocalLutRuntime = await loadLocalLutRuntime(
        fixture.path.split("/").pop()!,
        bytes,
        { expectedColorMode: fixture.mode },
      );

      expect(runtime.colorMode).toBe(fixture.mode);
      expect(runtime.rowCount).toBe(fixture.rows);
      expect(runtime.layerCount).toBe(fixture.layers);
      expect(runtime.channelCount).toBe(fixture.slots.length);
      expect(runtime.slotNames).toEqual(fixture.slots);
      expect(runtime.baseChannelIndex).toBe(0);
      expect(runtime.backingIndex).toBe(0);
      expect(runtime.rgb).toBeInstanceOf(Uint8Array);
      expect(runtime.stacks).toBeInstanceOf(Int32Array);
      expect(runtime.rgb.length).toBe(fixture.rows * 3);
      expect(runtime.stacks.length).toBe(fixture.rows * fixture.layers);
      expect(sha256Bytes(runtime.rgb)).toBe(fixture.rgb);
      expect(sha256Stacks(runtime.stacks)).toBe(fixture.stacks);
    },
  );

  it("reads library metadata without requiring printable recipes", async () => {
    usePythonRunner();
    const bytes = new Uint8Array(
      readFileSync(`${REPO_ROOT}/tests/fixtures/frozen_assets/luts/4c/Aliz&PLA&4色CMYW&20260223.npy`),
    );
    const metadata = await loadLocalLutMetadata(
      "Aliz&PLA&4色CMYW&20260223.npy",
      bytes,
    );

    expect(metadata.colorMode).toBe("4-Color (CMYW)");
    expect(metadata.channelCount).toBe(4);
    expect(metadata.colorCount).toBe(1024);
    expect(metadata.palette).toEqual([]);
    expect(metadata.swatches[0]).toBe("#ffffff");
  });

  it("rejects five-color recipes that do not use six layers", async () => {
    usePythonRunner();
    const payload = new TextEncoder().encode(
      JSON.stringify({
        color_mode: "5-Color Extended",
        max_color_layers: 5,
        palette: {
          White: { material: "PLA Basic", hex_color: "#FFFFFF" },
          Red: { material: "PLA Basic", hex_color: "#DC143C" },
          Yellow: { material: "PLA Basic", hex_color: "#FFE600" },
          Blue: { material: "PLA Basic", hex_color: "#0064F0" },
          Black: { material: "PLA Basic", hex_color: "#141414" },
        },
        entries: [
          {
            rgb: [255, 255, 255],
            recipe: ["White", "White", "White", "White", "White"],
          },
        ],
      }),
    );
    await expect(
      loadLocalLutRuntime("extended-five-layer.json", payload),
    ).rejects.toMatchObject({ code: "lut-layer-count" });
  });

  it("keeps unsupported color modes out of the local generation path", async () => {
    usePythonRunner();
    const payload = new TextEncoder().encode(
      JSON.stringify({
        color_mode: "BW (Black & White)",
        entries: [
          {
            rgb: [255, 255, 255],
            recipe: ["White", "White", "White", "White", "White"],
          },
        ],
      }),
    );
    const metadata = await loadLocalLutMetadata("bw.json", payload);
    expect(metadata.colorMode).toBe("BW (Black & White)");
    await expect(
      loadLocalLutRuntime("bw.json", payload),
    ).rejects.toMatchObject({ code: "lut-mode-unsupported" });
  });

  it("reports unsupported formats with a typed code", async () => {
    usePythonRunner();
    const input = new Uint8Array([1, 2, 3]);
    await expect(loadLocalLutMetadata("broken.txt", input)).rejects.toBeInstanceOf(
      LocalLutError,
    );
    await expect(loadLocalLutMetadata("broken.txt", input)).rejects.toMatchObject({
      code: "unsupported-format",
    });
  });
});

const EIGHT_COLOR_LUT =
  "tests/fixtures/frozen_assets/luts/8c/Aliz&PLA&8色红-黄-蓝-品红-青-白-绿-黑&20260213.npy";

/**
 * Bridge output for the 8-color LUT and the 200 centres defined below,
 * recorded from the shared `match_db_colors` when matching moved into Pyodide.
 * The test recomputes both sides; this array fails only when the shared
 * matcher's behavior changes, which needs a deliberate review.
 */
const EIGHT_COLOR_200_INDICES = [
  4, 4, 4, 2591, 206, 1081, 1081, 1081, 985, 261, 261, 1481, 1481, 561, 561,
  561, 561, 0, 0, 0, 411, 543, 2626, 1342, 363, 1560, 605, 184, 1971, 1921,
  1393, 596, 38, 1299, 506, 1939, 1192, 1279, 1808, 1875, 1603, 570, 1990,
  270, 2405, 1297, 622, 1675, 411, 335, 2450, 2540, 411, 1561, 1279, 89,
  1517, 2595, 154, 2594, 1998, 48, 469, 1557, 109, 328, 732, 288, 0, 1603,
  2736, 346, 2413, 300, 506, 51, 275, 2214, 2708, 645, 1581, 2295, 2450,
  1214, 2214, 306, 2221, 1336, 1603, 279, 33, 1947, 382, 1559, 2708, 1630,
  276, 2708, 1276, 328, 1603, 327, 501, 543, 1721, 1297, 2206, 342, 590,
  609, 469, 328, 1809, 2583, 1354, 1622, 416, 1875, 1267, 1278, 1397, 2323,
  889, 40, 336, 2464, 335, 2175, 666, 1603, 1058, 1231, 104, 2149, 1279,
  2255, 145, 699, 2196, 966, 2736, 353, 799, 565, 1406, 50, 71, 1204, 168,
  275, 2488, 2267, 1598, 2260, 2334, 1143, 40, 1664, 1150, 1831, 2326, 1603,
  1419, 276, 276, 2245, 446, 104, 51, 373, 275, 499, 2679, 2737, 565, 2049,
  1357, 2688, 2636, 328, 1214, 288, 699, 1603, 371, 547, 141, 1990, 573,
  276, 488, 1364, 1138, 1719, 968, 605, 656, 276, 2466, 1664,
];

const FIVE_COLOR_LUT =
  "tests/fixtures/lut_regression/Aliz/PETG/5色/Aliz&PETG&5color&红-黄-蓝-白-黑-20260304.npy";

describe("local LUT matcher", () => {
  it("matches the shared DB matcher for the five-color LUT and 200 centres", () => {
    const parity = runPythonBridgeTest(`
import json
import numpy as np
from scipy.spatial import KDTree

from local_lut_bridge import load_local_lut, match_centers
from core.pipeline.processing_ops.lut_color_matcher import _rgb_to_lab, match_db_colors

loaded = load_local_lut(${JSON.stringify(FIVE_COLOR_LUT)}, require_runtime=True)
rgb = loaded["_rgb"]
lut_lab = _rgb_to_lab(rgb)
tree = KDTree(lut_lab)

neutral = np.repeat(np.arange(0, 256, 13, dtype=np.uint8)[:20, None], 3, axis=1)
random = np.random.default_rng(20261127).integers(0, 256, size=(180, 3), dtype=np.uint8)
centers = np.vstack([neutral, random])

bridge = match_centers(loaded["handle"], centers)
backend, _ = match_db_colors(centers, lut_lab, tree, lut_rgb=rgb)
known = np.array([[200, 248, 20]], dtype=np.uint8)
known_bridge = match_centers(loaded["handle"], known)
known_backend, _ = match_db_colors(known, lut_lab, tree, lut_rgb=rgb)

print(json.dumps({
    "bridge": bridge.tolist(),
    "backend": backend.tolist(),
    "mismatch": int(np.count_nonzero(bridge != backend)),
    "knownBridge": int(known_bridge[0]),
    "knownBackend": int(known_backend[0]),
    "knownRgb": rgb[int(known_bridge[0])].tolist(),
}))
`) as {
      bridge: number[];
      backend: number[];
      mismatch: number;
      knownBridge: number;
      knownBackend: number;
      knownRgb: number[];
    };

    expect(parity.mismatch).toBe(0);
    expect(parity.bridge).toEqual(parity.backend);
    expect(parity.knownBridge).toBe(643);
    expect(parity.knownBackend).toBe(643);
    expect(parity.knownRgb).toEqual([205, 236, 90]);
  });

  it("matches the shared DB matcher for the 8-color LUT and 200 centres", () => {
    const parity = runPythonBridgeTest(`
import json
import numpy as np
from scipy.spatial import KDTree

from local_lut_bridge import load_local_lut, match_centers
from core.pipeline.processing_ops.lut_color_matcher import _rgb_to_lab, match_db_colors

loaded = load_local_lut(${JSON.stringify(EIGHT_COLOR_LUT)}, require_runtime=True)
rgb = loaded["_rgb"]
lut_lab = _rgb_to_lab(rgb)
tree = KDTree(lut_lab)

# 20 neutral greys plus 180 seeded random RGB centres.
neutral = np.repeat(np.arange(0, 256, 13, dtype=np.uint8)[:20, None], 3, axis=1)
random = np.random.default_rng(20261127).integers(0, 256, size=(180, 3), dtype=np.uint8)
centers = np.vstack([neutral, random])

bridge = match_centers(loaded["handle"], centers)
backend, _ = match_db_colors(centers, lut_lab, tree, lut_rgb=rgb)
known = np.array([[200, 248, 20]], dtype=np.uint8)
known_bridge = match_centers(loaded["handle"], known)
known_backend, _ = match_db_colors(known, lut_lab, tree, lut_rgb=rgb)

print(json.dumps({
    "bridge": bridge.tolist(),
    "backend": backend.tolist(),
    "mismatch": int(np.count_nonzero(bridge != backend)),
    "knownBridge": int(known_bridge[0]),
    "knownBackend": int(known_backend[0]),
    "knownRgb": rgb[int(known_bridge[0])].tolist(),
}))
`) as {
      bridge: number[];
      backend: number[];
      mismatch: number;
      knownBridge: number;
      knownBackend: number;
      knownRgb: number[];
    };

    expect(parity.mismatch).toBe(0);
    expect(parity.bridge).toEqual(parity.backend);
    expect(parity.backend).toEqual(EIGHT_COLOR_200_INDICES);
    expect(parity.knownBridge).toBe(2244);
    expect(parity.knownBackend).toBe(2244);
    expect(parity.knownRgb).toEqual([233, 234, 60]);
  });

  it("keys the LUT cache by bytes and filename and evicts the oldest runtime", () => {
    const cache = runPythonBridgeTest(`
import json

from local_lut_bridge import (
    _LUT_RUNTIME_CACHE,
    _LUT_RUNTIME_CACHE_LIMIT,
    _lut_cache_key,
    _remember_lut_runtime,
)

base = b"same-bytes"
byte_keys_differ = _lut_cache_key("lut.npy", base) != _lut_cache_key("lut.npy", base + b"x")
name_keys_differ = _lut_cache_key("a.npy", base) != _lut_cache_key("b.npy", base)

_LUT_RUNTIME_CACHE.clear()
for index in range(_LUT_RUNTIME_CACHE_LIMIT + 2):
    _remember_lut_runtime(f"handle-{index}", object())

retained = list(_LUT_RUNTIME_CACHE)
evicted = [
    f"handle-{index}"
    for index in range(_LUT_RUNTIME_CACHE_LIMIT + 2)
    if f"handle-{index}" not in retained
]
print(json.dumps({
    "byteKeysDiffer": byte_keys_differ,
    "nameKeysDiffer": name_keys_differ,
    "limit": _LUT_RUNTIME_CACHE_LIMIT,
    "evicted": evicted,
    "retained": retained,
}))
`) as {
      byteKeysDiffer: boolean;
      nameKeysDiffer: boolean;
      limit: number;
      evicted: string[];
      retained: string[];
    };

    expect(cache.byteKeysDiffer).toBe(true);
    expect(cache.nameKeysDiffer).toBe(true);
    expect(cache.limit).toBe(4);
    expect(cache.evicted).toEqual(["handle-0", "handle-1"]);
    expect(cache.retained).toEqual(["handle-2", "handle-3", "handle-4", "handle-5"]);
  });
});
