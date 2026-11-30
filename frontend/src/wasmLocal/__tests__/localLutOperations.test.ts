import { describe, expect, it } from "vitest";

import { runPythonBridgeTest } from "./pythonBridge";

const FIXTURES = {
  five: "tests/fixtures/lut_regression/Aliz/PETG/5色/Aliz&PETG&5color&红-黄-蓝-白-黑-20260304.npy",
  sixCmyw:
    "tests/fixtures/frozen_assets/luts/6c/Aliz&PLA&CMYW&品红-青-黄-绿-白-黑&20260223.npy",
  sixRybw:
    "tests/fixtures/frozen_assets/luts/6c/Aliz&PLA&RYBW&红-蓝-黄-绿-白-黑&20260211.npy",
  eight:
    "tests/fixtures/frozen_assets/luts/8c/Aliz&PLA&8色红-黄-蓝-品红-青-白-绿-黑&20260213.npy",
  four: "tests/fixtures/frozen_assets/luts/4c/Aliz&PLA&4色CMYW&20260223.npy",
} as const;

describe("local LUT management parity", () => {
  it("merges 5/6/8-color fixtures exactly like the backend merger", () => {
    const parity = runPythonBridgeTest(`
import json
import tempfile
from pathlib import Path

import numpy as np

from core.lut_merger import LUTMerger
from local_lut_bridge import _merge_metadata_for_path, local_lut_merge

FIXTURES = ${JSON.stringify({
      five: FIXTURES.five,
      sixCmyw: FIXTURES.sixCmyw,
      sixRybw: FIXTURES.sixRybw,
      eight: FIXTURES.eight,
    })}

CASES = [
    ("six", ["sixCmyw", "sixRybw"], 0.0),
    ("eight", ["eight", "eight"], 0.0),
]

def backend_merge(paths, threshold):
    modes = [LUTMerger.detect_color_mode(path)[0] for path in paths]
    entries = [
        (*LUTMerger.load_lut_with_stacks(path, mode), mode)
        for path, mode in zip(paths, modes)
    ]
    metadata_list = [_merge_metadata_for_path(path) for path in paths]
    rgb, stacks, stats = LUTMerger.merge_luts(
        entries,
        dedup_threshold=threshold,
        metadata_list=metadata_list,
        source_names=[Path(path).stem for path in paths],
    )
    expected_stacks = LUTMerger.reindex_canonical_stacks_for_palette(
        stacks,
        stats["merged_metadata"].palette,
    )
    return modes, rgb, expected_stacks, stats

results = {}
with tempfile.TemporaryDirectory() as workdir:
    for label, names, threshold in CASES:
        paths = [FIXTURES[name] for name in names]
        modes, direct_rgb, direct_stacks, direct_stats = backend_merge(paths, threshold)
        merged = local_lut_merge(
            paths,
            0,
            list(range(1, len(paths))),
            threshold,
            workdir,
            [Path(path).stem for path in paths],
        )
        assert merged["ok"], merged
        saved = np.load(Path(workdir) / merged["response"]["filename"])
        response_stats = merged["response"]["stats"]
        results[label] = {
            "modes": modes,
            "file_format": merged["file_format"],
            "filename_prefix": merged["response"]["filename"].split("_20")[0],
            "same_rgb": bool(np.array_equal(saved["rgb"], direct_rgb)),
            "same_stacks": bool(np.array_equal(saved["stacks"], direct_stacks)),
            "same_total_before": response_stats["total_before"] == int(direct_stats["total_before"]),
            "same_total_after": response_stats["total_after"] == int(direct_stats["total_after"]),
            "same_exact_dupes": response_stats["exact_dupes"] == int(direct_stats["exact_dupes"]),
            "same_similar_removed": response_stats["similar_removed"] == int(direct_stats["similar_removed"]),
            "stats": response_stats,
        }
print(json.dumps(results))
`);

    expect(parity).toMatchObject({
      six: {
        modes: ["6-Color", "6-Color"],
        file_format: "npz",
        filename_prefix: "Merged_6-Color+6-Color",
        same_rgb: true,
        same_stacks: true,
        same_total_before: true,
        same_total_after: true,
        same_exact_dupes: true,
        same_similar_removed: true,
      },
      eight: {
        modes: ["8-Color", "8-Color"],
        file_format: "npz",
        filename_prefix: "Merged_8-Color+8-Color",
        same_rgb: true,
        same_stacks: true,
        same_total_before: true,
        same_total_after: true,
        same_exact_dupes: true,
        same_similar_removed: true,
        stats: {
          total_before: 5476,
          total_after: 2720,
          exact_dupes: 2756,
          similar_removed: 0,
        },
      },
    });
  });

  it("compares 5/6/8-color fixtures exactly like the backend comparison", () => {
    const parity = runPythonBridgeTest(`
import json

import numpy as np

from core.lut_merger import LUTMerger
from local_lut_bridge import local_lut_compare

FIXTURES = ${JSON.stringify({
      five: FIXTURES.five,
      sixCmyw: FIXTURES.sixCmyw,
      sixRybw: FIXTURES.sixRybw,
      eight: FIXTURES.eight,
    })}

CASES = [
    ("five", "five", "five"),
    ("six", "sixCmyw", "sixRybw"),
    ("eight", "eight", "eight"),
]

def backend_compare(path_a, path_b):
    mode_a, _ = LUTMerger.detect_color_mode(path_a)
    mode_b, _ = LUTMerger.detect_color_mode(path_b)
    rgb_a, stacks_a = LUTMerger.load_lut_with_stacks(path_a, mode_a)
    rgb_b, stacks_b = LUTMerger.load_lut_with_stacks(path_b, mode_b)
    result = LUTMerger.compare_luts_by_recipe(rgb_a, stacks_a, rgb_b, stacks_b, top_n=10)
    return mode_a, mode_b, result

results = {}
for label, name_a, name_b in CASES:
    path_a = FIXTURES[name_a]
    path_b = FIXTURES[name_b]
    mode_a, mode_b, direct = backend_compare(path_a, path_b)
    compared = local_lut_compare(path_a, path_b, 10, "A", "B")
    assert compared["ok"], compared
    response = compared["response"]
    results[label] = {
        "modes": [mode_a, mode_b],
        "same_stats": response["stats"] == direct["stats"],
        "same_worst_diffs": response["worst_diffs"] == direct["worst_diffs"],
        "stats": response["stats"],
        "warning_count": len(response["warnings"]),
    }
print(json.dumps(results))
`);

    expect(parity).toMatchObject({
      five: {
        modes: ["5-Color Extended", "5-Color Extended"],
        same_stats: true,
        same_worst_diffs: true,
      },
      six: {
        modes: ["6-Color", "6-Color"],
        same_stats: true,
        same_worst_diffs: true,
      },
      eight: {
        modes: ["8-Color", "8-Color"],
        same_stats: true,
        same_worst_diffs: true,
        stats: {
          matched_recipe_count: 2738,
          identical_rgb_count: 2738,
          max_delta_e00: 0,
        },
        warning_count: 0,
      },
    });
  });

  it("reports the backend info and details shapes for local files", () => {
    const shapes = runPythonBridgeTest(`
import json
from pathlib import Path

from local_lut_bridge import local_lut_details, local_lut_info

FIXTURES = ${JSON.stringify({
      five: FIXTURES.five,
      six: FIXTURES.sixCmyw,
      eight: FIXTURES.eight,
      four: FIXTURES.four,
    })}

expected = {
    "four": ("4-Color (CMYW)", 1024),
    "five": ("5-Color Extended", 2468),
    "six": ("6-Color (CMYWGK 1296)", 1296),
    "eight": ("8-Color Max", 2738),
}
results = {}
for key, path in FIXTURES.items():
    info = local_lut_info(path)
    details = local_lut_details(path, f"{key}.npy")
    assert info["ok"], info
    assert details["ok"], details
    payload = info["info"]
    detail = details["detail"]
    results[key] = {
        "expected_mode": expected[key][0],
        "expected_count": expected[key][1],
        "info_mode": payload["color_mode"],
        "info_count": payload["color_count"],
        "info_keys": sorted(payload.keys()),
        "detail_mode": detail["color_mode"],
        "detail_count": detail["color_count"],
        "detail_path": detail["path"],
        "lab_points": len(detail["lab_points"]),
        "lab_points_3d": len(detail["lab_points_3d"]),
        "rgb_points": len(detail["rgb_points"]),
        "hull_points": len(detail["lab_hull"]),
        "capabilities": detail["capabilities"],
        "palette_size": len(detail["palette"]),
    }
print(json.dumps(results))
`);

    const infoKeys = [
      "base_channel_idx",
      "base_layers",
      "capabilities",
      "color_count",
      "color_mode",
      "layer_height_mm",
      "layer_order",
      "line_width_mm",
      "max_color_layers",
      "name",
      "palette",
      "schema_version",
      "source_kind",
      "supported_modes",
      "supports_custom_recipe",
      "supports_dynamic_layer_count",
      "supports_dynamic_layer_height",
      "supports_predictive_match",
    ];
    for (const key of ["four", "five", "six", "eight"]) {
      const result = (shapes as Record<string, Record<string, unknown>>)[key];
      expect(result.info_mode).toBe(result.expected_mode);
      expect(result.detail_mode).toBe(result.expected_mode);
      expect(result.info_count).toBe(result.expected_count);
      expect(result.detail_count).toBe(result.expected_count);
      expect(result.info_keys).toEqual(infoKeys);
      expect(result.detail_path).toBe(`${key}.npy`);
      expect(result.lab_points).toBe(result.expected_count);
      expect(result.lab_points_3d).toBe(result.expected_count);
      expect(result.rgb_points).toBe(result.expected_count);
      expect(result.hull_points).toBeGreaterThanOrEqual(3);
      expect(result.capabilities).toContain("legacy_lookup");
    }
  });

  it("writes a merged NPZ the local runtime can generate with", () => {
    const merged = runPythonBridgeTest(`
import json
import tempfile
from pathlib import Path

import numpy as np

from local_lut_bridge import load_local_lut, local_lut_info, local_lut_merge

PATH_6 = ${JSON.stringify(FIXTURES.sixCmyw)}
PATH_4 = ${JSON.stringify(FIXTURES.four)}

with tempfile.TemporaryDirectory() as workdir:
    result = local_lut_merge(
        [PATH_6, PATH_4],
        0,
        [1],
        0.0,
        workdir,
        ["six", "four"],
    )
    assert result["ok"], result
    output = Path(workdir) / result["response"]["filename"]
    info = local_lut_info(str(output))
    runtime = load_local_lut(str(output), require_runtime=True)
    assert runtime["ok"], runtime
    saved = np.load(output, allow_pickle=False)
    print(json.dumps({
        "keys": sorted(saved.files),
        "color_mode": runtime["color_mode"],
        "row_count": runtime["row_count"],
        "layer_count": runtime["layer_count"],
        "slot_names": runtime["slot_names"],
        "max_stack": int(np.asarray(runtime["_stacks"]).max()),
        "info_mode": info["info"]["color_mode"],
        "info_palette": [entry["color"] for entry in info["info"]["palette"]],
    }))
`);

    expect(merged).toEqual({
      keys: ["metadata_json", "rgb", "stacks"],
      color_mode: "6-Color (CMYWGK 1296)",
      row_count: 2317,
      layer_count: 5,
      slot_names: ["White", "Cyan", "Magenta", "Yellow", "Black", "Green"],
      max_stack: 5,
      info_mode: "6-Color (CMYWGK 1296)",
      info_palette: ["White", "Cyan", "Magenta", "Yellow", "Black", "Green"],
    });
  });

  it("uses the requested dedup threshold", () => {
    const thresholds = runPythonBridgeTest(`
import json
import tempfile
from pathlib import Path

import numpy as np

from core.lut_merger import LUTMerger
from local_lut_bridge import local_lut_merge

FIXTURES = ${JSON.stringify([FIXTURES.sixCmyw, FIXTURES.sixRybw])}

rgb = np.asarray([[100, 100, 100], [102, 100, 100], [200, 0, 0]], dtype=np.uint8)
stacks = np.tile(np.arange(5, dtype=np.int32), (3, 1))
direct = {}
for threshold in (0.0, 2.0, 100.0):
    _rgb, _stacks, stats = LUTMerger.merge_luts(
        [(rgb, stacks, "6-Color")],
        dedup_threshold=threshold,
    )
    direct[str(threshold)] = {
        "total_after": int(stats["total_after"]),
        "similar_removed": int(stats["similar_removed"]),
    }

calls = []
original = LUTMerger.merge_luts

def recording_merge(lut_entries, dedup_threshold=0.0, metadata_list=None, output_path=None, source_names=None):
    calls.append(float(dedup_threshold))
    merged_rgb = np.vstack([entry[0] for entry in lut_entries]).astype(np.uint8)
    merged_stacks = np.vstack([entry[1] for entry in lut_entries]).astype(np.int32)
    return merged_rgb, merged_stacks, {
        "total_before": int(merged_rgb.shape[0]),
        "total_after": int(merged_rgb.shape[0]),
        "exact_dupes": 0,
        "similar_removed": 0,
        "warnings": [],
        "merged_metadata": None,
        "entry_sources": [],
    }

LUTMerger.merge_luts = staticmethod(recording_merge)
try:
    with tempfile.TemporaryDirectory() as workdir:
        for threshold in (0.0, 1.5, 4.0):
            merged = local_lut_merge(
                FIXTURES,
                0,
                [1],
                threshold,
                workdir,
                [Path(path).stem for path in FIXTURES],
            )
            assert merged["ok"], merged
finally:
    LUTMerger.merge_luts = staticmethod(original)

print(json.dumps({"direct": direct, "forwarded": calls}))
`);

    expect(thresholds).toEqual({
      direct: {
        "0.0": { total_after: 3, similar_removed: 0 },
        "2.0": { total_after: 2, similar_removed: 1 },
        "100.0": { total_after: 1, similar_removed: 2 },
      },
      forwarded: [0, 1.5, 4],
    });
  });
});
