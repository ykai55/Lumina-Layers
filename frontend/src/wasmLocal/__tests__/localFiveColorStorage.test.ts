import "fake-indexeddb/auto";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { setLocalLutBridgeRunnerForTests } from "../localLutBridge";
import {
  fetchLocalBaseColors,
  generateLocalRecipeSwatch,
  listLocalFiveColorLuts,
  matchLocalFiveColorByHex,
  queryLocalFiveColor,
  resetLocalFiveColorCacheForTests,
  setLocalFiveColorRunnerForTests,
} from "../localFiveColor";
import { clearLocalLutLibrary, importLocalLutBytes } from "../localLutStorage";

function fixture(relative: string): { name: string; bytes: Uint8Array } {
  const path = fileURLToPath(new URL(relative, import.meta.url));
  return {
    name: path.split("/").pop() ?? "fixture.npy",
    bytes: new Uint8Array(readFileSync(path)),
  };
}

describe("local five-color storage bridge", () => {
  beforeEach(async () => {
    await clearLocalLutLibrary();
    resetLocalFiveColorCacheForTests();
    setLocalLutBridgeRunnerForTests((fileName) =>
      Promise.resolve({
        ok: true,
        name: fileName.replace(/\.[^.]+$/, ""),
        format: "npy",
        color_mode: "8-Color Max",
        channel_count: 8,
        color_count: 2738,
        row_count: 2738,
        layer_count: 5,
        palette: [],
        swatches: ["#ffffff"],
        base_channel_index: 0,
        slot_names: ["White", "Cyan", "Magenta", "Yellow", "Black", "Red", "Blue", "Green"],
        slot_colors: ["#ffffff", "#0097da", "#df60a3", "#f3ef2f", "#363636", "#e0554f", "#3c59d1", "#6eca62"],
        backing_index: 0,
        dropped_rows: 0,
        channel_remap: [],
        layer_order: "Top2Bottom",
      }),
    );
  });

  afterEach(async () => {
    setLocalLutBridgeRunnerForTests(null);
    setLocalFiveColorRunnerForTests(null);
    resetLocalFiveColorCacheForTests();
    await clearLocalLutLibrary();
  });

  it("resolves the selected LUT bytes from IndexedDB and caches the worker handle", async () => {
    const input = fixture(
      "../../../../tests/fixtures/frozen_assets/luts/8c/Aliz&PLA&8色红-黄-蓝-品红-青-白-绿-黑&20260213.npy",
    );
    const entry = await importLocalLutBytes(input.name, input.bytes);
    const options = await listLocalFiveColorLuts();
    expect(options).toEqual([
      { id: entry.id, name: entry.name, colorMode: "8-Color Max" },
    ]);

    const calls: Array<{ op: string; bytes: number; handle: unknown }> = [];
    setLocalFiveColorRunnerForTests(async (op, file, requestOptions) => {
      calls.push({
        op,
        bytes: file.bytes.byteLength,
        handle: requestOptions.handle,
      });
      if (op === "five-base") {
        return {
          result: {
            ok: true,
            handle: "worker-handle",
            base: {
              lut_name: entry.name,
              color_count: 8,
              colors: [],
              combinations: [[0, 0, 0, 1, 3]],
            },
          },
          fileBytes: null,
        };
      }
      if (op === "five-query" || op === "five-match") {
        return {
          result: {
            ok: true,
            handle: "worker-handle",
            response: {
              found: true,
              selected_indices: [0, 0, 0, 1, 3],
              result_rgb: [167, 225, 137],
              result_hex: "#A7E189",
              row_index: 3,
              message: "ok",
              source: "",
            },
          },
          fileBytes: null,
        };
      }
      return {
        result: {
          ok: true,
          handle: "worker-handle",
          response: {
            message: "Generated 1 recipe swatch(es)",
            preview_data_url: "data:image/png;base64,cHNldWRv",
            recipe_count: 1,
          },
        },
        fileBytes: new Uint8Array([80, 75, 3, 4]),
      };
    });

    const base = await fetchLocalBaseColors(entry.name);
    expect(base.lut_name).toBe(entry.name);
    await queryLocalFiveColor({ lut_name: entry.name, selected_indices: [0, 0, 0, 1, 3] });
    await matchLocalFiveColorByHex({ lut_name: entry.name, target_hex: "#F54468" });
    const swatch = await generateLocalRecipeSwatch({
      lut_name: entry.name,
      recipes: [
        {
          selected_indices: [0, 0, 0, 1, 3],
          result_hex: "#A7E189",
          base_color_names: [],
          base_color_hexes: [],
        },
      ],
      block_size_mm: 15,
      gap_mm: 2,
      cols: 0,
      structure_mode: "Single-sided",
    });

    expect(calls.map((call) => call.op)).toEqual([
      "five-base",
      "five-query",
      "five-match",
      "five-swatch",
    ]);
    expect(calls.every((call) => call.bytes === input.bytes.byteLength)).toBe(true);
    expect(calls[1]?.handle).toBe("worker-handle");
    expect(swatch.bytes).toEqual(new Uint8Array([80, 75, 3, 4]));
    expect(swatch.previewUrl).toBe("data:image/png;base64,cHNldWRv");
  });
});
