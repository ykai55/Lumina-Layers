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
import { runPythonBridgeTest } from "./pythonBridge";

/*
 * Goldens for the backend's uint8 L table, produced by
 * core.pipeline.processing_ops.dynamic_range_compressor._remap_l_channel:
 *
 *   levels = np.arange(256) / 2.55
 *   out = _remap_l_channel(levels, src_lo_hard=..., src_hi_hard=...,
 *                          tgt_lo=..., tgt_hi=...)
 *   table = np.clip(out * 2.55, 0.0, 255.0).astype(np.uint8)
 *
 * They pin all 256 entries, including the float64 round-trip truncation.
 */
const BACKEND_TABLES = [
  {
    label: "light compression with an identity middle",
    params: [10, 90, 20, 80],
    digest: "7a4de4883bdcfc47403ceb1f771bd7a0f812432bb31af6884fd55f76e9fc9570",
  },
  {
    label: "heavy compression where the exponentials meet",
    params: [18, 96, 62, 88],
    digest: "19797d74c61862596b932c73c627b90ae0d96fe01c02485b74c1a120ee01b453",
  },
  {
    label: "full-range source compressed to the middle",
    params: [0, 100, 30, 70],
    digest: "61f3be278470d499e24d1f8c70cae886a6d69f9d90ff93839b7a44f7c4382bb3",
  },
];

interface DynamicRangeFixture {
  tables: Array<{ label: string; digest: string; bytes: number[] }>;
  gradients: Array<{
    target: [number, number];
    bridge_hash: string;
    core_hash: string;
    applied: boolean;
    reason: string | null;
    src_l_range: [number, number] | null;
    tgt_l_range: [number, number];
    l_min: number;
    l_max: number;
  }>;
  catalog_target: [number, number] | null;
  lut: {
    true_target: [number, number] | null;
    true_l_max: number;
    legacy_target: [number, number] | null;
    legacy_l_max: number;
    legacy_applied: boolean;
    legacy_reason: string | null;
    fixed_applied: boolean;
    fixed_reason: string | null;
  };
}

const result = runPythonBridgeTest(`
import hashlib
import json
import os
import tempfile

import numpy as np

from core.pipeline.processing_ops.dynamic_range_compressor import (
    _remap_l_channel,
    apply_auto_dynamic_range,
    compute_target_l_range,
    rgb_to_true_lab,
)
from core.pipeline.processing_ops.lut_loader import load_lut
from local_algorithms import apply_dynamic_range, dynamic_range_target

def digest(arr):
    return hashlib.sha256(np.ascontiguousarray(arr).tobytes()).hexdigest()

def table(src_lo, src_hi, tgt_lo, tgt_hi):
    levels = np.arange(256) / 2.55
    out = _remap_l_channel(
        levels,
        src_lo_hard=src_lo,
        src_hi_hard=src_hi,
        tgt_lo=tgt_lo,
        tgt_hi=tgt_hi,
    )
    return np.clip(out * 2.55, 0.0, 255.0).astype(np.uint8)

TABLES = [
    ("light compression with an identity middle", 10, 90, 20, 80),
    ("heavy compression where the exponentials meet", 18, 96, 62, 88),
    ("full-range source compressed to the middle", 0, 100, 30, 70),
]
tables = [
    {"label": label, "digest": digest(table(lo, hi, tgt_lo, tgt_hi)), "bytes": table(lo, hi, tgt_lo, tgt_hi).tolist()}
    for label, lo, hi, tgt_lo, tgt_hi in TABLES
]

ramp = np.linspace(0, 255, 256, dtype=np.uint8)
gradient = np.tile(ramp, (16, 1)).reshape(16, 256, 1).repeat(3, axis=2)
gradients = []
for tgt_lo, tgt_hi in ((20.0, 80.0), (30.0, 70.0), (40.0, 80.0)):
    bridge_out, bridge_info = apply_dynamic_range(gradient, (tgt_lo, tgt_hi))
    core_out, _core_info = apply_auto_dynamic_range(gradient, tgt_lo, tgt_hi)
    l_star = rgb_to_true_lab(bridge_out)[:, 0]
    gradients.append({
        "target": [tgt_lo, tgt_hi],
        "bridge_hash": digest(bridge_out),
        "core_hash": digest(core_out),
        "applied": bool(bridge_info["applied"]),
        "reason": bridge_info["reason"],
        "src_l_range": bridge_info["src_l_range"],
        "tgt_l_range": bridge_info["tgt_l_range"],
        "l_min": float(l_star.min()),
        "l_max": float(l_star.max()),
    })

catalog_target = dynamic_range_target(catalog_lab=np.array([
    [12.5, 4.0, -8.0],
    [91.25, -2.0, 6.0],
    [47.0, 30.0, 30.0],
]))

with tempfile.TemporaryDirectory() as tmp:
    lut_path = os.path.join(tmp, "dynamic_range.npy")
    np.save(lut_path, np.array([[64, 64, 64], [200, 200, 200]], dtype=np.uint8))
    loaded = load_lut(lut_path, "Merged")
    true_target = dynamic_range_target(lut_rgb=loaded["lut_rgb"])
    loader_target = compute_target_l_range(loaded["lut_true_lab"])
    if true_target != loader_target:
        raise AssertionError(f"LUT target disagrees with load_lut: {true_target} != {loader_target}")
    legacy_target = compute_target_l_range(loaded["lut_lab"])
    _legacy_out, legacy_info = apply_dynamic_range(gradient, legacy_target)
    _fixed_out, fixed_info = apply_dynamic_range(gradient, true_target)
    lut = {
        "true_target": true_target,
        "true_l_max": float(loaded["lut_true_lab"][:, 0].max()),
        "legacy_target": legacy_target,
        "legacy_l_max": float(loaded["lut_lab"][:, 0].max()),
        "legacy_applied": bool(legacy_info["applied"]),
        "legacy_reason": legacy_info["reason"],
        "fixed_applied": bool(fixed_info["applied"]),
        "fixed_reason": fixed_info["reason"],
    }

print(json.dumps({
    "tables": tables,
    "gradients": gradients,
    "catalog_target": catalog_target,
    "lut": lut,
}))
`) as DynamicRangeFixture;

describe("dynamic range bridge", () => {
  it.each(BACKEND_TABLES.map((item, index) => ({ ...item, index })))(
    "matches the backend uint8 L table for $label",
    ({ index, digest }) => {
      const fixture = result.tables[index];
      expect(fixture.bytes).toHaveLength(256);
      expect(fixture.digest).toBe(digest);
    },
  );

  it("runs the backend compressor on 16x256 gradients at three target ranges", () => {
    expect(result.gradients).toHaveLength(3);
    for (const gradient of result.gradients) {
      expect(gradient.applied).toBe(true);
      expect(gradient.reason).toBe("compressed");
      expect(gradient.bridge_hash).toBe(gradient.core_hash);
      expect(gradient.l_min).toBeGreaterThanOrEqual(gradient.target[0] - 1.5);
      expect(gradient.l_max).toBeLessThanOrEqual(gradient.target[1] + 1.5);
    }
  });

  it("takes the true-L* extremes from catalog Lab rows", () => {
    expect(result.catalog_target).toEqual([12.5, 91.25]);
  });

  it("uses load_lut's true-L* target so compression is not skipped", () => {
    expect(result.lut.true_l_max).toBeLessThanOrEqual(100);
    expect(result.lut.legacy_l_max).toBeGreaterThan(100);
    expect(result.lut.true_target![0]).toBeCloseTo(26.984, 2);
    expect(result.lut.true_target![1]).toBeCloseTo(80.505, 2);
    // The old 0-255 lut_lab target is wider than the source and skips.
    expect(result.lut.legacy_applied).toBe(false);
    expect(result.lut.legacy_reason).toBe("target_not_narrower");
    expect(result.lut.fixed_applied).toBe(true);
    expect(result.lut.fixed_reason).toBe("compressed");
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

    const { result: hookResult } = renderHook(() => useLocalWasmPlan());
    expect(hookResult.current.result).not.toBeNull();

    act(() => {
      useConverterStore.getState().setAutoDynamicRange(true);
    });

    await waitFor(() => {
      expect(hookResult.current.result).toBeNull();
    });
    expect(useLocalWasmUi.getState().lastResult).toBeNull();
  });
});
