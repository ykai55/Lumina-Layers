import { readFileSync } from "node:fs";
import { basename } from "node:path";
import { fileURLToPath } from "node:url";
import { zipSync } from "fflate";
import { describe, expect, it } from "vitest";

import {
  LocalLutError,
  parseLocalLutBytes,
  type LocalLutErrorCode,
} from "../localLutParser";

function fixture(relative: string): { name: string; bytes: Uint8Array } {
  const path = fileURLToPath(new URL(relative, import.meta.url));
  return { name: basename(path), bytes: new Uint8Array(readFileSync(path)) };
}

function errorCode(run: () => unknown): LocalLutErrorCode | "not-local-lut" | "no-error" {
  try {
    run();
    return "no-error";
  } catch (error) {
    return error instanceof LocalLutError ? error.code : "not-local-lut";
  }
}

function replaceNpyHeader(bytes: Uint8Array, from: string, to: string): Uint8Array {
  expect(from.length).toBe(to.length);
  const headerLength = new DataView(
    bytes.buffer,
    bytes.byteOffset,
    bytes.byteLength,
  ).getUint16(8, true);
  const start = 10;
  const end = start + headerLength;
  const header = new TextDecoder("latin1").decode(bytes.subarray(start, end));
  expect(header).toContain(from);
  const replaced = header.replace(from, to);
  const copy = bytes.slice();
  copy.set(new TextEncoder().encode(replaced), start);
  return copy;
}

describe("parseLocalLutBytes", () => {
  it("reads the keyed JSON fixture and its palette", () => {
    const { name, bytes } = fixture(
      "../../../../tests/fixtures/lut_regression/Custom/lumina_lut.json",
    );
    const parsed = parseLocalLutBytes(name, bytes);

    expect(parsed.format).toBe("json");
    expect(parsed.name).toBe("lumina_lut");
    expect(parsed.colorMode).toBe("4-Color (RYBW)");
    expect(parsed.channelCount).toBe(4);
    expect(parsed.colorCount).toBe(1024);
    expect(parsed.palette.map((entry) => entry.color)).toEqual([
      "White",
      "Red",
      "Yellow",
      "Blue",
    ]);
    expect(parsed.palette[0]?.hexColor).toBe("#ffffff");
    expect(parsed.swatches).toContain("#dc143c");
  });

  it("reads all frozen NPY fixture sizes and modes", () => {
    const cmwy4Input = fixture(
      "../../../../tests/fixtures/frozen_assets/luts/4c/Aliz&PLA&4色CMYW&20260223.npy",
    );
    const cmwy4 = parseLocalLutBytes(cmwy4Input.name, cmwy4Input.bytes);
    expect(cmwy4).toMatchObject({
      format: "npy",
      colorMode: "4-Color (CMYW)",
      channelCount: 4,
      colorCount: 1024,
      palette: [],
    });
    expect(cmwy4.swatches[0]).toBe("#ffffff");
    expect(cmwy4.swatches).toHaveLength(12);

    const rybw6 = parseLocalLutBytes(
      fixture(
        "../../../../tests/fixtures/frozen_assets/luts/6c/Aliz&PLA&RYBW&红-蓝-黄-绿-白-黑&20260211.npy",
      ).name,
      fixture(
        "../../../../tests/fixtures/frozen_assets/luts/6c/Aliz&PLA&RYBW&红-蓝-黄-绿-白-黑&20260211.npy",
      ).bytes,
    );
    expect(rybw6.colorMode).toBe("6-Color (RYBWGK 1296)");
    expect(rybw6.channelCount).toBe(6);
    expect(rybw6.colorCount).toBe(1296);

    const eight = parseLocalLutBytes(
      fixture(
        "../../../../tests/fixtures/frozen_assets/luts/8c/Aliz&PLA&8色红-黄-蓝-品红-青-白-绿-黑&20260213.npy",
      ).name,
      fixture(
        "../../../../tests/fixtures/frozen_assets/luts/8c/Aliz&PLA&8色红-黄-蓝-品红-青-白-绿-黑&20260213.npy",
      ).bytes,
    );
    expect(eight.colorMode).toBe("8-Color Max");
    expect(eight.channelCount).toBe(8);
    expect(eight.colorCount).toBe(2738);
  });

  it("infers BW from a small NPY name when the size is ambiguous", () => {
    const input = fixture("../../../../tests/fixtures/frozen_assets/luts/2c/Bambulab&PLA&BW&白-黑.npy");
    const parsed = parseLocalLutBytes(input.name, input.bytes);

    expect(parsed.colorMode).toBe("BW (Black & White)");
    expect(parsed.channelCount).toBe(2);
    expect(parsed.colorCount).toBe(36);
  });

  it("reads NPZ rgb, metadata_json and palette", () => {
    const { name, bytes } = fixture("./fixtures/tiny_4c.npz");
    const parsed = parseLocalLutBytes(name, bytes);

    expect(parsed.format).toBe("npz");
    expect(parsed.colorMode).toBe("4-Color (RYBW)");
    expect(parsed.channelCount).toBe(4);
    expect(parsed.colorCount).toBe(4);
    expect(parsed.palette.map((entry) => entry.color)).toEqual([
      "White",
      "Red",
      "Yellow",
      "Blue",
    ]);
    expect(parsed.swatches).toEqual([
      "#ffffff",
      "#ff0000",
      "#ffff00",
      "#0000ff",
    ]);
  });

  it("canonicalizes a stored base color mode from the palette variant", () => {
    const payload = {
      color_mode: "4-Color",
      palette: {
        White: { material: "PLA Basic", hex_color: "#fff" },
        Cyan: { material: "PLA Basic", hex_color: "#00ffff" },
        Magenta: { material: "PLA Basic", hex_color: "#ff00ff" },
        Yellow: { material: "PLA Basic", hex_color: "#ffff00" },
      },
      entries: [{ rgb: [255, 255, 255] }],
    };
    const parsed = parseLocalLutBytes(
      "custom.json",
      new TextEncoder().encode(JSON.stringify(payload)),
    );

    expect(parsed.colorMode).toBe("4-Color (CMYW)");
    expect(parsed.palette[0]?.hexColor).toBe("#ffffff");
  });

  it("supports the legacy flat entry list", () => {
    const entries = Array.from({ length: 32 }, (_, index) => ({
      rgb: [index, index, index],
    }));
    const parsed = parseLocalLutBytes(
      "flat-bw.json",
      new TextEncoder().encode(JSON.stringify(entries)),
    );

    expect(parsed.colorMode).toBe("BW (Black & White)");
    expect(parsed.channelCount).toBe(2);
    expect(parsed.colorCount).toBe(32);
  });

  it.each([
    [
      "unsupported extension",
      () => parseLocalLutBytes("lut.txt", new Uint8Array([1, 2, 3])),
      "unsupported-format",
    ],
    [
      "msgpack",
      () => parseLocalLutBytes("lut.msgpack", new Uint8Array([1, 2, 3])),
      "msgpack-unsupported",
    ],
    [
      "empty JSON",
      () => parseLocalLutBytes("empty.json", new Uint8Array()),
      "invalid-json-entries",
    ],
    [
      "invalid JSON",
      () =>
        parseLocalLutBytes(
          "bad.json",
          new TextEncoder().encode("{not json"),
        ),
      "invalid-json",
    ],
    [
      "missing entries",
      () =>
        parseLocalLutBytes(
          "bad.json",
          new TextEncoder().encode(JSON.stringify({ palette: {} })),
        ),
      "invalid-json-entries",
    ],
    [
      "entries without usable colors",
      () =>
        parseLocalLutBytes(
          "bad.json",
          new TextEncoder().encode(JSON.stringify({ entries: [{}] })),
        ),
      "invalid-json-entries",
    ],
    [
      "corrupt NPY",
      () => parseLocalLutBytes("bad.npy", new Uint8Array([1, 2, 3, 4])),
      "invalid-npy",
    ],
    [
      "corrupt NPZ",
      () => parseLocalLutBytes("bad.npz", new Uint8Array([1, 2, 3, 4])),
      "invalid-npz",
    ],
    [
      "NPZ without rgb",
      () =>
        parseLocalLutBytes(
          "bad.npz",
          zipSync({ "other.txt": new Uint8Array([1]) }),
        ),
      "npz-missing-rgb",
    ],
  ])("fails closed for %s", (_label, run, expectedCode) => {
    expect(errorCode(run)).toBe(expectedCode);
  });

  it("rejects Fortran-order and unsupported-dtype NPY files", () => {
    const input = fixture(
      "../../../../tests/fixtures/frozen_assets/luts/4c/Aliz&PLA&4色CMYW&20260223.npy",
    );
    expect(
      errorCode(() =>
        parseLocalLutBytes(
          input.name,
          replaceNpyHeader(input.bytes, "False", "True "),
        ),
      ),
    ).toBe("npy-order");
    expect(
      errorCode(() =>
        parseLocalLutBytes(
          input.name,
          replaceNpyHeader(input.bytes, "'|u1'", "'|O1'"),
        ),
      ),
    ).toBe("npy-dtype");
  });

  it("rejects truncated NPY data", () => {
    const input = fixture(
      "../../../../tests/fixtures/frozen_assets/luts/4c/Aliz&PLA&4色RYBW&20260211.npy",
    );
    expect(
      errorCode(() =>
        parseLocalLutBytes(input.name, input.bytes.slice(0, input.bytes.length - 16)),
      ),
    ).toBe("invalid-npy");
  });
});
