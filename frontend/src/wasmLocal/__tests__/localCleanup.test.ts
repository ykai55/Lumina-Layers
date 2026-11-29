import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { runInNewContext } from "node:vm";
import { describe, expect, it } from "vitest";

interface CleanupResult {
  labels: Uint8Array;
  isolated: number;
  replaced: number;
}

type CleanupLabels = (
  labels: Uint8Array,
  width: number,
  height: number,
  stackIds?: Uint8Array,
) => CleanupResult;

type StackIdsForRecipes = (
  recipes: ArrayLike<number>,
  targetCount: number,
  colorLayers: number,
) => Uint8Array | null;

const WORKER_SOURCE = readFileSync(
  resolve(process.cwd(), "src/wasmLocal/runtime-overrides/pipeline-worker.js"),
  "utf8",
);

function loadCleanup(): { cleanup: CleanupLabels; stackIds: StackIdsForRecipes } {
  const start = WORKER_SOURCE.indexOf("// --- isolated label cleanup ---");
  const end = WORKER_SOURCE.indexOf("// --- end isolated label cleanup ---", start);
  if (start < 0 || end < 0) {
    throw new Error("pipeline worker cleanup block is missing");
  }
  const sandbox: {
    cleanupIsolatedLabels?: CleanupLabels;
    stackIdsForRecipes?: StackIdsForRecipes;
  } = {};
  runInNewContext(
    `${WORKER_SOURCE.slice(start, end)}
this.cleanupIsolatedLabels = cleanupIsolatedLabels;
this.stackIdsForRecipes = stackIdsForRecipes;`,
    sandbox,
  );
  if (!sandbox.cleanupIsolatedLabels || !sandbox.stackIdsForRecipes) {
    throw new Error("pipeline worker cleanup functions are missing");
  }
  return {
    cleanup: sandbox.cleanupIsolatedLabels,
    stackIds: sandbox.stackIdsForRecipes,
  };
}

const { cleanup, stackIds } = loadCleanup();

describe("cleanupIsolatedLabels", () => {
  it("replaces a strict isolated pixel with the neighbour mode without mutating the input", () => {
    const labels = new Uint8Array([
      0, 0, 0, 0, 0,
      0, 0, 0, 0, 0,
      0, 0, 1, 0, 0,
      0, 0, 0, 0, 0,
      0, 0, 0, 0, 0,
    ]);
    const original = labels.slice();

    const result = cleanup(labels, 5, 5);

    expect(result.isolated).toBe(1);
    expect(result.replaced).toBe(1);
    expect(Array.from(result.labels)).toEqual(new Array(25).fill(0));
    expect(labels).toEqual(original);
  });

  it("cleans a synthetic noisy grid but leaves connected regions alone", () => {
    const labels = new Uint8Array(7 * 7).fill(0);
    labels[1 * 7 + 1] = 3;
    labels[3 * 7 + 3] = 4;
    labels[5 * 7 + 1] = 5;
    for (const [y, x] of [[5, 5], [5, 6], [6, 5], [6, 6]]) {
      labels[y * 7 + x] = 6;
    }

    const result = cleanup(labels, 7, 7);

    expect(result.isolated).toBe(3);
    expect(result.replaced).toBe(3);
    expect(result.labels[1 * 7 + 1]).toBe(0);
    expect(result.labels[3 * 7 + 3]).toBe(0);
    expect(result.labels[5 * 7 + 1]).toBe(0);
    for (const [y, x] of [[5, 5], [5, 6], [6, 5], [6, 6]]) {
      expect(result.labels[y * 7 + x]).toBe(6);
    }
  });

  it("breaks equal neighbour modes by the first direction, matching the backend", () => {
    const labels = Uint8Array.from([
      0, 0, 0, 0, 0,
      0, 1, 1, 2, 3,
      2, 2, 9, 3, 2,
      3, 3, 4, 4, 0,
      3, 0, 0, 0, 0,
    ]);

    const result = cleanup(labels, 5, 5);

    expect(result.labels[2 * 5 + 2]).toBe(1);
    expect(result.isolated).toBe(1);
  });

  it("compares resolved recipe stacks instead of raw target labels", () => {
    const labels = new Uint8Array(3 * 3);
    labels[4] = 1;

    const sameStack = cleanup(labels, 3, 3, Uint8Array.from([7, 7]));
    expect(sameStack.isolated).toBe(0);
    expect(sameStack.labels).toEqual(labels);

    const differentStacks = cleanup(labels, 3, 3, Uint8Array.from([7, 8]));
    expect(differentStacks.isolated).toBe(1);
    expect(differentStacks.labels[4]).toBe(0);
  });

  it("maps identical recipes to the same stack id", () => {
    const identical = stackIds([1, 2, 3, 4, 1, 2, 3, 4], 2, 4);
    expect(Array.from(identical!)).toEqual([0, 0]);

    const distinct = stackIds([1, 2, 3, 4, 1, 2, 3, 5], 2, 4);
    expect(Array.from(distinct!)).toEqual([0, 1]);
  });

  it("rejects a label grid whose shape does not match its buffer", () => {
    expect(() => cleanup(new Uint8Array(8), 3, 3)).toThrow(
      /label grid size mismatch/,
    );
  });
});
