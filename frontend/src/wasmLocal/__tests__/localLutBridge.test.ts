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
import { REPO_ROOT } from "./pythonBridge";

const FIXTURES = {
  "4c-cmyw": {
    path: "tests/fixtures/frozen_assets/luts/4c/Aliz&PLA&4色CMYW&20260223.npy",
    mode: "4-Color (CMYW)",
    rows: 1024,
    slots: ["White", "Cyan", "Magenta", "Yellow"],
    rgb: "7ad4a4fc1088a4930cca47383621be94b9a2d63790a48b4605cd66c8b8607ee9",
    stacks: "865a4708302d96c8814a2572c7266ec863018bf2147fa7dabb6f3cfd0e836906",
  },
  "4c-rybw": {
    path: "tests/fixtures/frozen_assets/luts/4c/Aliz&PLA&4色RYBW&20260211.npy",
    mode: "4-Color (RYBW)",
    rows: 1024,
    slots: ["White", "Red", "Yellow", "Blue"],
    rgb: "d5a4e7d225ec5f6b5fddf64ee50b358303268a3b27113cb8ca4acec34ea94273",
    stacks: "865a4708302d96c8814a2572c7266ec863018bf2147fa7dabb6f3cfd0e836906",
  },
  "6c-cmyw": {
    path: "tests/fixtures/frozen_assets/luts/6c/Aliz&PLA&CMYW&品红-青-黄-绿-白-黑&20260223.npy",
    mode: "6-Color (CMYWGK 1296)",
    rows: 1296,
    slots: ["White", "Cyan", "Magenta", "Green", "Yellow", "Black"],
    rgb: "e79b5eb07c7461e5f99b98c33bf0c5c8b2690ca549b8f1d6701d6d18e8d31a88",
    stacks: "e0b829dd96c8afd101dd2959e33ae17440a20af8a6ec1e3dde3a21e6ea266c63",
  },
  "6c-rybw": {
    path: "tests/fixtures/frozen_assets/luts/6c/Aliz&PLA&RYBW&红-蓝-黄-绿-白-黑&20260211.npy",
    mode: "6-Color (RYBWGK 1296)",
    rows: 1296,
    slots: ["White", "Red", "Yellow", "Blue", "Green", "Black"],
    rgb: "d65bdebb5fbbeb516c6047f1d3d586cc54a2ac16862deee4c48ba6f3bd159ee8",
    stacks: "e0b829dd96c8afd101dd2959e33ae17440a20af8a6ec1e3dde3a21e6ea266c63",
  },
  "8c": {
    path: "tests/fixtures/frozen_assets/luts/8c/Aliz&PLA&8色红-黄-蓝-品红-青-白-绿-黑&20260213.npy",
    mode: "8-Color Max",
    rows: 2738,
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
      expect(runtime.layerCount).toBe(5);
      expect(runtime.slotNames).toEqual(fixture.slots);
      expect(runtime.backingIndex).toBe(0);
      expect(runtime.rgb).toBeInstanceOf(Uint8Array);
      expect(runtime.stacks).toBeInstanceOf(Int32Array);
      expect(runtime.rgb.length).toBe(fixture.rows * 3);
      expect(runtime.stacks.length).toBe(fixture.rows * 5);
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

  it("keeps five-color extended LUTs out of the local generation path", async () => {
    usePythonRunner();
    const payload = new TextEncoder().encode(
      JSON.stringify({
        color_mode: "5-Color Extended",
        entries: [
          {
            rgb: [255, 255, 255],
            recipe: ["White", "White", "White", "White", "White"],
          },
        ],
      }),
    );
    const metadata = await loadLocalLutMetadata("extended.json", payload);
    expect(metadata.colorMode).toBe("5-Color Extended");
    await expect(
      loadLocalLutRuntime("extended.json", payload),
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
