import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { runInNewContext } from "node:vm";
import { act, renderHook, waitFor } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import { ColorMode, StructureMode } from "../../api/types";
import { useConverterStore } from "../../stores/converter";
import type { ConverterState } from "../../stores/converter/types";
import { useSettingsStore } from "../../stores/settingsStore";
import type { LocalWasmResult } from "../localExport";
import { inspectLocalWasm } from "../prepareLocalExport";
import { useLocalWasmUi } from "../uiStore";
import { localWasmPlanKey, useLocalWasmPlan } from "../useLocalWasmPlan";

interface DynamicRangeTarget {
  (labValues: ArrayLike<number>): [number, number] | null;
}

interface DynamicRangeTable {
  (
    srcLo: number,
    srcHi: number,
    tgtLo: number,
    tgtHi: number,
  ): Uint8Array | null;
}

const WORKER_SOURCE = readFileSync(
  resolve(process.cwd(), "src/wasmLocal/runtime-overrides/pipeline-worker.js"),
  "utf8",
);

function loadDynamicRange(): {
  target: DynamicRangeTarget;
  table: DynamicRangeTable;
} {
  const start = WORKER_SOURCE.indexOf("// --- local dynamic range ---");
  const end = WORKER_SOURCE.indexOf("// --- end local dynamic range ---", start);
  if (start < 0 || end < 0) {
    throw new Error("pipeline worker dynamic-range block is missing");
  }
  const sandbox: {
    localDynamicRangeTarget?: DynamicRangeTarget;
    localDynamicRangeTable?: DynamicRangeTable;
  } = {};
  runInNewContext(
    `${WORKER_SOURCE.slice(start, end)}
this.localDynamicRangeTarget = localDynamicRangeTarget;
this.localDynamicRangeTable = localDynamicRangeTable;`,
    sandbox,
  );
  if (!sandbox.localDynamicRangeTarget || !sandbox.localDynamicRangeTable) {
    throw new Error("pipeline worker dynamic-range functions are missing");
  }
  return {
    target: sandbox.localDynamicRangeTarget,
    table: sandbox.localDynamicRangeTable,
  };
}

const { target, table } = loadDynamicRange();

function sha256(bytes: Uint8Array): string {
  return createHash("sha256").update(bytes).digest("hex");
}

/*
 * Reference tables produced by the backend implementation, not by this port:
 *
 *   python - <<'PY'
 *   import numpy as np
 *   from core.pipeline.processing_ops.dynamic_range_compressor import _remap_l_channel
 *   levels = np.arange(256) / 2.55
 *   def table(src_lo, src_hi, tgt_lo, tgt_hi):
 *       out = _remap_l_channel(levels, src_lo_hard=src_lo, src_hi_hard=src_hi,
 *                              tgt_lo=tgt_lo, tgt_hi=tgt_hi)
 *       return np.clip(out * 2.55, 0.0, 255.0).astype(np.uint8)
 *   print(hashlib.sha256(table(...).tobytes()).hexdigest())
 *   PY
 *
 * Digests pin all 256 entries, including the float64 round-trip truncation
 * (`level / 2.55 * 2.55`) that the backend performs in its uint8 Lab step.
 */
const BACKEND_TABLES: Array<{
  label: string;
  params: [number, number, number, number];
  digest: string;
  first: number;
  last: number;
}> = [
  {
    label: "light compression with an identity middle",
    params: [10, 90, 20, 80],
    digest: "7a4de4883bdcfc47403ceb1f771bd7a0f812432bb31af6884fd55f76e9fc9570",
    first: 51,
    last: 204,
  },
  {
    label: "heavy compression where the exponentials meet",
    params: [18, 96, 62, 88],
    digest: "19797d74c61862596b932c73c627b90ae0d96fe01c02485b74c1a120ee01b453",
    first: 158,
    last: 224,
  },
  {
    label: "full-range source compressed to the middle",
    params: [0, 100, 30, 70],
    digest: "61f3be278470d499e24d1f8c70cae886a6d69f9d90ff93839b7a44f7c4382bb3",
    first: 76,
    last: 178,
  },
];

describe("localDynamicRangeTarget", () => {
  it("takes the L* extremes of the printable catalog rows", () => {
    const lab = Float64Array.from([
      12.5, 4.0, -8.0,
      91.25, -2.0, 6.0,
      47.0, 30.0, 30.0,
    ]);

    expect(target(lab)).toEqual([12.5, 91.25]);
  });

  it("ignores non-finite samples like the backend nanmin/nanmax", () => {
    const lab = Float64Array.from([
      Number.NaN, 0, 0,
      20, 0, 0,
      Number.POSITIVE_INFINITY, 0, 0,
      80, 0, 0,
    ]);

    expect(target(lab)).toEqual([20, 80]);
  });

  it("returns null when the catalog cannot define a range", () => {
    expect(target(new Float64Array())).toBeNull();
    expect(target(Float64Array.from([42, 1, 1]))).toBeNull();
    expect(target(Float64Array.from([42, 1, 1, 42, 2, 2]))).toBeNull();
    expect(target(Float64Array.from([Number.NaN, 0, 0]))).toBeNull();
  });
});

describe("localDynamicRangeTable", () => {
  it.each(BACKEND_TABLES)(
    "matches the backend uint8 L table for $label",
    ({ params, digest, first, last }) => {
      const result = table(...params);

      expect(result).not.toBeNull();
      expect(result).toHaveLength(256);
      expect(sha256(result!)).toBe(digest);
      expect(result![0]).toBe(first);
      expect(result![255]).toBe(last);
    },
  );

  it("keeps the target endpoints and never moves backwards", () => {
    const result = table(10, 90, 20, 80)!;

    expect(result[0]).toBe(Math.trunc(20 * 2.55));
    expect(result[255]).toBe(Math.trunc(80 * 2.55));
    for (let level = 1; level < result.length; level += 1) {
      expect(result[level]).toBeGreaterThanOrEqual(result[level - 1]);
    }
  });

  it("maps the middle to itself under light compression", () => {
    const result = table(10, 90, 20, 80)!;

    // The identity band spans L* 30..70, i.e. uint8 L 77..178.
    for (let level = 80; level <= 170; level += 10) {
      expect(Math.abs(result[level] - level)).toBeLessThanOrEqual(1);
    }
  });

  it("skips a near-constant source like the backend", () => {
    expect(table(40, 40.5, 20, 80)).toBeNull();
    expect(table(40, 40, 20, 80)).toBeNull();
  });

  it("skips a target that is not meaningfully narrower", () => {
    // Source span 80; target span 79 is within the backend's 1.0 delta.
    expect(table(10, 90, 15, 94)).toBeNull();
    expect(table(10, 90, 0, 100)).toBeNull();
  });

  it("rejects an inverted or non-finite target", () => {
    expect(table(10, 90, 80, 20)).toBeNull();
    expect(table(10, 90, 20, 20)).toBeNull();
    expect(table(10, 90, Number.NaN, 80)).toBeNull();
    expect(table(10, 90, 20, Number.POSITIVE_INFINITY)).toBeNull();
  });
});

function converterState(): ConverterState {
  const state = {
    source_version: "material",
    imageFile: new File([new Uint8Array([137, 80, 78, 71])], "art.png", {
      type: "image/png",
    }),
    imagePreviewUrl: null,
    aspectRatio: 0.8,
    target_width_mm: 48,
    target_height_mm: 60,
    spacer_thick: 1.2,
    base_spacer_thick: 1.2,
    structure_mode: StructureMode.SINGLE_SIDED,
    color_mode: ColorMode.FOUR_COLOR_RYBW,
    materialLayerCount: 5,
    materialDynamicLayerCountEnabled: false,
    materialLayerHeightMm: 0.08,
    quantize_colors: 48,
    enable_cleanup: true,
    auto_dynamic_range: false,
    backing_infill_density_percent: 100,
    selectedMaterialDirNames: [
      "brand/white",
      "brand/red",
      "brand/yellow",
      "brand/blue",
    ],
    materialBackingMaterialDirName: "brand/white",
    projectSettings: null,
    projectMaterialArchiveFile: new File(
      [new Uint8Array([1, 2, 3])],
      "materials.zip",
      { type: "application/zip" },
    ),
    projectLutFile: null,
    projectSourceKey: null,
    projectResourceSessionIds: [],
    separate_backing: false,
    backingOutput: "same_project",
    modelSurfaceEnabled: false,
    enable_relief: false,
    model_enable: false,
    enable_outline: false,
    enable_cloisonne: false,
    enable_coating: false,
    add_loop: false,
    enable_fridge_magnet: false,
    fridge_magnets: [],
    puzzleEnabled: false,
    largeFormatEnabled: false,
    batchMode: false,
    replacement_regions: [],
    recipe_overrides: [],
    free_color_set: new Set<string>(),
    colorRemapMap: {},
  };
  return state as unknown as ConverterState;
}

describe("auto dynamic range plan wiring", () => {
  it("carries the toggle into the local plan and its key", () => {
    const off = converterState();
    const on = { ...converterState(), auto_dynamic_range: true };

    const offPlan = inspectLocalWasm(off, useSettingsStore.getState());
    const onPlan = inspectLocalWasm(on, useSettingsStore.getState());

    expect(offPlan.autoDynamicRange).toBe(false);
    expect(onPlan.autoDynamicRange).toBe(true);
    expect(localWasmPlanKey(off, offPlan)).not.toBe(
      localWasmPlanKey(on, onPlan),
    );
  });

  it("drops a retained result when only the toggle changes", async () => {
    useConverterStore.setState(converterState());
    useSettingsStore.setState({
      printerModel: "bambu-lab-x2d",
      slicerSoftware: "BambuStudio",
      nozzleSize: "0.4",
      buildPlateId: "textured-pei-plate",
    });
    const planKey = localWasmPlanKey(
      useConverterStore.getState(),
      inspectLocalWasm(useConverterStore.getState(), useSettingsStore.getState()),
    );
    useLocalWasmUi.setState({
      highFidelity: false,
      preview: null,
      lastResult: { planKey, result: {} as LocalWasmResult },
    });

    const { result } = renderHook(() => useLocalWasmPlan());
    expect(result.current.result).not.toBeNull();

    act(() => {
      useConverterStore.getState().setAutoDynamicRange(true);
    });

    await waitFor(() => {
      expect(result.current.result).toBeNull();
    });
    expect(useLocalWasmUi.getState().lastResult).toBeNull();
  });
});
