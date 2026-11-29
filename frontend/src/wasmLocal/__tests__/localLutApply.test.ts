import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { basename } from "node:path";
import { fileURLToPath } from "node:url";
import { zipSync } from "fflate";
import { describe, expect, it } from "vitest";

import { LocalLutApplyError, buildLocalLutRuntime } from "../localLutApply";

function fixture(relative: string): { name: string; bytes: Uint8Array } {
  const path = fileURLToPath(new URL(relative, import.meta.url));
  return { name: basename(path), bytes: new Uint8Array(readFileSync(path)) };
}

function sha256(bytes: Uint8Array): string {
  return createHash("sha256").update(bytes).digest("hex");
}

function int32Bytes(values: number[]): Uint8Array {
  return new Uint8Array(Int32Array.from(values).buffer);
}

function npyBytes(
  shape: number[],
  descr: "<u1" | "<i4",
  values: number[],
): Uint8Array {
  const header = `{'descr': '${descr}', 'fortran_order': False, 'shape': (${shape.join(", ")}${
    shape.length === 1 ? "," : ""
  }), }`;
  const prefix = 10;
  const padding = (64 - ((prefix + header.length + 1) % 64)) % 64;
  const text = `${header}${" ".repeat(padding)}\n`;
  const bytes = new Uint8Array(prefix + text.length + values.length * (descr === "<u1" ? 1 : 4));
  bytes.set([0x93, 0x4e, 0x55, 0x4d, 0x50, 0x59, 1, 0], 0);
  new DataView(bytes.buffer).setUint16(8, text.length, true);
  bytes.set(new TextEncoder().encode(text), prefix);
  const view = new DataView(bytes.buffer);
  const offset = prefix + text.length;
  for (let index = 0; index < values.length; index += 1) {
    if (descr === "<u1") view.setUint8(offset + index, values[index]);
    else view.setInt32(offset + index * 4, values[index], true);
  }
  return bytes;
}

function errorCode(run: () => unknown): string | "no-error" {
  try {
    run();
    return "no-error";
  } catch (error) {
    return error instanceof LocalLutApplyError ? error.code : "not-local-lut-error";
  }
}

describe("buildLocalLutRuntime", () => {
  it("rebuilds the exact legacy CMYW NPY recipes", () => {
    const input = fixture(
      "../../../../tests/fixtures/frozen_assets/luts/4c/Aliz&PLA&4色CMYW&20260223.npy",
    );
    const runtime = buildLocalLutRuntime(input.name, input.bytes);

    expect(runtime.format).toBe("npy");
    expect(runtime.colorMode).toBe("4-Color (CMYW)");
    expect(runtime.rowCount).toBe(1024);
    expect(runtime.layerCount).toBe(5);
    expect(runtime.slotNames).toEqual(["White", "Cyan", "Magenta", "Yellow"]);
    expect(runtime.backingIndex).toBe(0);
    expect(runtime.droppedRows).toBe(0);
    expect(runtime.channelRemap).toEqual([0, 1, 2, 3]);
    expect(runtime.rgb.slice(0, 3)).toEqual([255, 255, 255]);
    expect(runtime.rgb.slice(-3)).toEqual([233, 215, 9]);
    expect(runtime.stacks.slice(0, 5)).toEqual([0, 0, 0, 0, 0]);
    expect(runtime.stacks.slice(-5)).toEqual([3, 3, 3, 3, 3]);
    expect(sha256(Uint8Array.from(runtime.rgb))).toBe(
      "7ad4a4fc1088a4930cca47383621be94b9a2d63790a48b4605cd66c8b8607ee9",
    );
    expect(sha256(int32Bytes(runtime.stacks))).toBe(
      "865a4708302d96c8814a2572c7266ec863018bf2147fa7dabb6f3cfd0e836906",
    );
  });

  it("rebuilds the exact legacy RYBW NPY recipes", () => {
    const input = fixture(
      "../../../../tests/fixtures/frozen_assets/luts/4c/Aliz&PLA&4色RYBW&20260211.npy",
    );
    const runtime = buildLocalLutRuntime(input.name, input.bytes);

    expect(runtime.colorMode).toBe("4-Color (RYBW)");
    expect(runtime.slotNames).toEqual(["White", "Red", "Yellow", "Blue"]);
    expect(runtime.rgb.slice(0, 3)).toEqual([255, 255, 255]);
    expect(runtime.rgb.slice(-3)).toEqual([0, 71, 208]);
    expect(sha256(Uint8Array.from(runtime.rgb))).toBe(
      "d5a4e7d225ec5f6b5fddf64ee50b358303268a3b27113cb8ca4acec34ea94273",
    );
    expect(sha256(int32Bytes(runtime.stacks))).toBe(
      "865a4708302d96c8814a2572c7266ec863018bf2147fa7dabb6f3cfd0e836906",
    );
  });

  it("uses keyed JSON recipes and palette order", () => {
    const input = fixture(
      "../../../../tests/fixtures/lut_regression/Custom/lumina_lut.json",
    );
    const runtime = buildLocalLutRuntime(input.name, input.bytes);

    expect(runtime.format).toBe("json");
    expect(runtime.colorMode).toBe("4-Color (RYBW)");
    expect(runtime.rowCount).toBe(1024);
    expect(runtime.layerCount).toBe(5);
    expect(runtime.slotNames).toEqual(["White", "Red", "Yellow", "Blue"]);
    expect(runtime.slotColors).toEqual([
      "#ffffff",
      "#dc143c",
      "#ffe600",
      "#0064f0",
    ]);
    expect(runtime.stacks.slice(0, 5)).toEqual([0, 0, 0, 0, 0]);
    expect(runtime.stacks.slice(5, 10)).toEqual([0, 0, 0, 0, 1]);
  });

  it("uses explicit NPZ recipes", () => {
    const input = fixture("./fixtures/tiny_4c.npz");
    const runtime = buildLocalLutRuntime(input.name, input.bytes);

    expect(runtime.format).toBe("npz");
    expect(runtime.rowCount).toBe(4);
    expect(runtime.layerCount).toBe(5);
    expect(runtime.rgb).toEqual([
      255, 255, 255,
      255, 0, 0,
      255, 255, 0,
      0, 0, 255,
    ]);
    expect(runtime.stacks).toEqual([
      0, 0, 0, 0, 0,
      0, 0, 0, 0, 1,
      0, 0, 0, 0, 2,
      0, 0, 0, 0, 3,
    ]);
  });

  it.each([
    ["six-color", "../../../../tests/fixtures/frozen_assets/luts/6c/Aliz&PLA&RYBW&红-蓝-黄-绿-白-黑&20260211.npy"],
    ["eight-color", "../../../../tests/fixtures/frozen_assets/luts/8c/Aliz&PLA&8色红-黄-蓝-品红-青-白-绿-黑&20260213.npy"],
  ])("fails closed for %s NPY LUTs", (_label, relative) => {
    const input = fixture(relative);
    expect(errorCode(() => buildLocalLutRuntime(input.name, input.bytes))).toBe(
      "lut-mode-unsupported",
    );
  });

  it("fails closed when JSON entries have no recipes", () => {
    const payload = {
      color_mode: "4-Color (RYBW)",
      palette: {
        White: { hex_color: "#ffffff" },
        Red: { hex_color: "#ff0000" },
        Yellow: { hex_color: "#ffff00" },
        Blue: { hex_color: "#0000ff" },
      },
      entries: [{ rgb: [255, 255, 255] }],
    };
    expect(
      errorCode(() =>
        buildLocalLutRuntime(
          "no-recipe.json",
          new TextEncoder().encode(JSON.stringify(payload)),
        ),
      ),
    ).toBe("lut-recipes-missing");
  });

  it("fails closed for Bottom2Top recipes and Air members", () => {
    const bottomUp = {
      color_mode: "4-Color (RYBW)",
      layer_order: "Bottom2Top",
      palette: {
        White: { hex_color: "#ffffff" },
        Red: { hex_color: "#ff0000" },
        Yellow: { hex_color: "#ffff00" },
        Blue: { hex_color: "#0000ff" },
      },
      entries: [
        { rgb: [255, 255, 255], recipe: ["White", "White", "White", "White", "White"] },
      ],
    };
    expect(
      errorCode(() =>
        buildLocalLutRuntime(
          "bottom-up.json",
          new TextEncoder().encode(JSON.stringify(bottomUp)),
        ),
      ),
    ).toBe("lut-layer-order");

    const air = {
      ...bottomUp,
      layer_order: "Top2Bottom",
      entries: [
        { rgb: [255, 255, 255], recipe: ["White", "White", "Air", "White", "White"] },
      ],
    };
    expect(
      errorCode(() =>
        buildLocalLutRuntime(
          "air.json",
          new TextEncoder().encode(JSON.stringify(air)),
        ),
      ),
    ).toBe("lut-recipe-member");
  });

  it("requires five-layer NPZ recipes", () => {
    const rgb = npyBytes([1, 1, 3], "<u1", [255, 255, 255]);
    const stacks = npyBytes([1, 6], "<i4", [0, 0, 0, 0, 0, 0]);
    const archive = zipSync({
      "rgb.npy": rgb,
      "stacks.npy": stacks,
    });
    expect(errorCode(() => buildLocalLutRuntime("test-4color.npz", archive))).toBe(
      "lut-layer-count",
    );
  });
});
