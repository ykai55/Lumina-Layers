import "fake-indexeddb/auto";
import { readFileSync } from "node:fs";
import { basename } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import {
  clearLocalLutLibrary,
  deleteLocalLut,
  getLocalLutFile,
  importLocalLutFile,
  listLocalLuts,
} from "../localLutStorage";
import { LocalLutError, MAX_LOCAL_LUT_BYTES } from "../localLutTypes";
import { setLocalLutBridgeRunnerForTests } from "../localLutBridge";
import { runLutBridgeInPython } from "./localLutPython";

function fixture(relative: string): { name: string; bytes: Uint8Array } {
  const path = fileURLToPath(new URL(relative, import.meta.url));
  return { name: basename(path), bytes: new Uint8Array(readFileSync(path)) };
}

function fileFrom(input: { name: string; bytes: Uint8Array }): File {
  return new File([input.bytes], input.name);
}

async function errorFrom(run: () => Promise<unknown>): Promise<LocalLutError> {
  try {
    await run();
  } catch (error) {
    if (error instanceof LocalLutError) return error;
    throw error;
  }
  throw new Error("Expected a LocalLutError");
}

describe("local LUT storage", () => {
  beforeEach(async () => {
    setLocalLutBridgeRunnerForTests((fileName, bytes, requireRuntime) =>
      runLutBridgeInPython(fileName, new Uint8Array(bytes), requireRuntime),
    );
    await clearLocalLutLibrary();
  });

  afterEach(async () => {
    setLocalLutBridgeRunnerForTests(null);
    await clearLocalLutLibrary();
  });

  it("imports, lists and preserves the original JSON bytes", async () => {
    const input = fixture(
      "../../../../tests/fixtures/lut_regression/Custom/lumina_lut.json",
    );
    const entry = await importLocalLutFile(fileFrom(input));

    const listed = await listLocalLuts();
    expect(listed).toHaveLength(1);
    expect(listed[0]).toMatchObject({
      id: entry.id,
      name: "lumina_lut",
      fileName: input.name,
      format: "json",
      colorMode: "4-Color (RYBW)",
      channelCount: 4,
      colorCount: 1024,
      byteLength: input.bytes.byteLength,
    });
    expect(listed[0]?.palette).toHaveLength(4);
    expect(listed[0]?.swatches).toContain("#dc143c");

    const stored = await getLocalLutFile(entry.id);
    expect(stored).not.toBeNull();
    expect(stored?.bytes.byteLength).toBe(input.bytes.byteLength);
    expect(new Uint8Array(stored!.bytes)).toEqual(input.bytes);
  });

  it("imports NPY and keeps both formats independent", async () => {
    const json = fixture(
      "../../../../tests/fixtures/lut_regression/Custom/lumina_lut.json",
    );
    const npy = fixture(
      "../../../../tests/fixtures/frozen_assets/luts/4c/Aliz&PLA&4色CMYW&20260223.npy",
    );

    const jsonEntry = await importLocalLutFile(fileFrom(json));
    // Keep the import timestamps distinct so the newest-first order is stable.
    await new Promise((resolve) => setTimeout(resolve, 2));
    const npyEntry = await importLocalLutFile(fileFrom(npy));

    const listed = await listLocalLuts();
    expect(listed.map((item) => item.id)).toEqual([npyEntry.id, jsonEntry.id]);
    expect(listed.find((item) => item.id === npyEntry.id)).toMatchObject({
      format: "npy",
      colorMode: "4-Color (CMYW)",
      channelCount: 4,
      colorCount: 1024,
      palette: [],
    });
    const storedNpy = await getLocalLutFile(npyEntry.id);
    expect(new Uint8Array(storedNpy!.bytes)).toEqual(npy.bytes);
  });

  it("imports NPZ", async () => {
    const input = fixture("./fixtures/tiny_4c.npz");
    const entry = await importLocalLutFile(fileFrom(input));

    expect(entry).toMatchObject({
      format: "npz",
      colorMode: "4-Color (RYBW)",
      channelCount: 4,
      colorCount: 4,
    });
    expect(entry.palette).toHaveLength(4);
    expect(await getLocalLutFile(entry.id)).not.toBeNull();
  });

  it("deletes metadata and file bytes together", async () => {
    const input = fixture("./fixtures/tiny_4c.npz");
    const entry = await importLocalLutFile(fileFrom(input));

    await deleteLocalLut(entry.id);

    expect(await listLocalLuts()).toEqual([]);
    expect(await getLocalLutFile(entry.id)).toBeNull();
  });

  it("does not write a corrupt file", async () => {
    const bad = new File(
      [new TextEncoder().encode("{not json")],
      "broken.json",
    );
    const error = await errorFrom(() => importLocalLutFile(bad));

    expect(error.code).toBe("invalid-json");
    expect(await listLocalLuts()).toEqual([]);
  });

  it("reports unsupported formats", async () => {
    const unsupported = new File([new Uint8Array([1, 2, 3])], "broken.txt");
    const error = await errorFrom(() => importLocalLutFile(unsupported));

    expect(error.code).toBe("unsupported-format");
    expect(await listLocalLuts()).toEqual([]);
  });

  it("rejects files above the local size cap before reading them", async () => {
    const oversized = new File([new Uint8Array([1])], "huge.npy");
    Object.defineProperty(oversized, "size", {
      configurable: true,
      value: MAX_LOCAL_LUT_BYTES + 1,
    });
    const error = await errorFrom(() => importLocalLutFile(oversized));

    expect(error.code).toBe("file-too-large");
    expect(await listLocalLuts()).toEqual([]);
  });

  it("reports IndexedDB as unavailable when the global is missing", async () => {
    const input = fixture("./fixtures/tiny_4c.npz");
    const descriptor = Object.getOwnPropertyDescriptor(globalThis, "indexedDB");
    Object.defineProperty(globalThis, "indexedDB", {
      configurable: true,
      writable: true,
      value: undefined,
    });
    try {
      const error = await errorFrom(() => importLocalLutFile(fileFrom(input)));
      expect(error.code).toBe("storage-unavailable");
    } finally {
      if (descriptor) {
        Object.defineProperty(globalThis, "indexedDB", descriptor);
      } else {
        Reflect.deleteProperty(globalThis, "indexedDB");
      }
    }
  });

  it("persists entries across fresh database connections", async () => {
    const input = fixture("./fixtures/tiny_4c.npz");
    const entry = await importLocalLutFile(fileFrom(input));

    // Every storage helper opens and closes its own IndexedDB connection, so a
    // second read is the same path a page reload takes.
    expect(await listLocalLuts()).toEqual([entry]);
    expect((await getLocalLutFile(entry.id))?.entry).toEqual(entry);
  });
});
