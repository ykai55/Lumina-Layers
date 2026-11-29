import { describe, expect, it } from "vitest";

import { runPythonBridgeTest } from "./pythonBridge";

const WIDTH = 13;
const HEIGHT = 11;
const LAYERS = 5;
const TARGETS = 4;

function fixtureLabels(): Uint8Array {
  const labels = new Uint8Array(HEIGHT * WIDTH);
  const set = (y: number, x: number, value: number) => {
    labels[y * WIDTH + x] = value;
  };
  // Connected 3x3 target-1 region.
  for (let y = 1; y <= 3; y += 1) {
    for (let x = 1; x <= 3; x += 1) set(y, x, 1);
  }
  // Connected 2x2 target-2 region at the bottom-right corner.
  for (const [y, x] of [
    [9, 11],
    [9, 12],
    [10, 11],
    [10, 12],
  ]) {
    set(y, x, 2);
  }
  // Interior 1-pixel isolate whose 8-neighbour ring has one recipe shared by
  // targets 2 and 3. The NW neighbour carries target 3; copying target
  // identity must keep 3 rather than collapsing both targets to 2.
  for (let y = 4; y <= 6; y += 1) {
    for (let x = 5; x <= 7; x += 1) set(y, x, 2);
  }
  set(5, 6, 1);
  set(4, 5, 3);
  // Border and tile-edge isolates at the default 256 edge and the test edge.
  set(0, 4, 3);
  set(10, 0, 2);
  set(4, 4, 3);
  set(8, 8, 2);
  return labels;
}

const RECIPES = [
  [0, 1, 0, 1, 0],
  [1, 0, 1, 0, 1],
  [2, 2, 3, 3, 2],
  // Same recipe as target 2: target identity must come from the side channel.
  [2, 2, 3, 3, 2],
];

interface CleanupFixtureResult {
  bridge: number[];
  expected: number[];
  bridge_count: number;
  expected_count: number;
  changed_center: number;
  fallback_bridge: number[];
  fallback_expected: number[];
  fallback_bridge_count: number;
  fallback_expected_count: number;
}

const fixture = {
  labels: Array.from(fixtureLabels()),
  recipes: RECIPES,
  width: WIDTH,
  height: HEIGHT,
  layers: LAYERS,
  targets: TARGETS,
};

const result = runPythonBridgeTest(`
import json
import numpy as np
import core.isolated_pixel_cleanup as cleanup_module
from core.isolated_pixel_cleanup import cleanup_isolated_pixels_with_target_map
from local_algorithms import cleanup_label_grid

cleanup_module._CLEANUP_TILE_EDGE = 4
fixture = json.loads(${JSON.stringify(JSON.stringify(fixture))})
width = int(fixture["width"])
height = int(fixture["height"])
layers = int(fixture["layers"])
labels = np.asarray(fixture["labels"], dtype=np.uint8).reshape(height, width)
recipes = np.asarray(fixture["recipes"], dtype=np.int32).reshape(-1, layers)
target_map = np.repeat(labels[..., None], 3, axis=2)

bridge_labels, bridge_count = cleanup_label_grid(
    labels, width, height, recipes, layers, int(fixture["targets"])
)
expected_rgb, expected_matrix, expected_target = cleanup_isolated_pixels_with_target_map(
    recipes[labels], target_map, target_map
)
expected_labels = expected_target[..., 0]
expected_count = int(np.count_nonzero(expected_labels != labels))

fallback_labels, fallback_count = cleanup_label_grid(
    labels, width, height, None, layers, int(fixture["targets"])
)
_, _, fallback_target = cleanup_isolated_pixels_with_target_map(
    labels[..., None], target_map, target_map
)
fallback_expected = fallback_target[..., 0]
fallback_expected_count = int(np.count_nonzero(fallback_expected != labels))

print(json.dumps({
    "bridge": bridge_labels.ravel().tolist(),
    "expected": expected_labels.ravel().tolist(),
    "bridge_count": int(bridge_count),
    "expected_count": expected_count,
    "changed_center": int(bridge_labels[5, 6]),
    "fallback_bridge": fallback_labels.ravel().tolist(),
    "fallback_expected": fallback_expected.ravel().tolist(),
    "fallback_bridge_count": int(fallback_count),
    "fallback_expected_count": fallback_expected_count,
}))
`) as CleanupFixtureResult;

describe("local isolated cleanup bridge", () => {
  it("matches core.isolated_pixel_cleanup on an 11x13, 5-layer, 4-recipe fixture", () => {
    expect(result.bridge).toEqual(result.expected);
    expect(result.bridge_count).toBe(result.expected_count);
    expect(result.bridge_count).toBeGreaterThan(0);
  });

  it("keeps target identity when two targets share one recipe", () => {
    // The NW neighbour is target 3; target 2 shares its recipe, so a
    // stack-only copy would lose which target contributed the mode.
    expect(result.changed_center).toBe(3);
    expect(result.bridge[5 * WIDTH + 6]).toBe(3);
  });

  it("keeps the label-only fallback when recipes are unavailable", () => {
    expect(result.fallback_bridge).toEqual(result.fallback_expected);
    expect(result.fallback_bridge_count).toBe(result.fallback_expected_count);
  });

  it("applies air after cleanup without letting air become a colour", () => {
    const air = runPythonBridgeTest(`
import json
import numpy as np
from local_algorithms import cleanup_label_grid

width = 7
height = 7
labels = np.full((height, width), 2, dtype=np.uint8)
# Isolated colour pixel whose eight neighbours are transparent background.
labels[3, 3] = 1
# Transparent pixel inside the solid region.
labels[1, 1] = 2
air_mask = np.zeros((height, width), dtype=bool)
air_mask[2:5, 2:5] = True
air_mask[3, 3] = False
air_mask[1, 1] = True
recipes = np.asarray([[0, 1], [1, 0], [2, 2]], dtype=np.int32).reshape(-1)

cleaned, replaced = cleanup_label_grid(
    labels.reshape(-1),
    width,
    height,
    recipes,
    2,
    3,
    air_mask=air_mask.reshape(-1),
)
grid = cleaned.reshape(height, width)
print(json.dumps({
    "airCells": int(np.count_nonzero(grid[air_mask] != -1)),
    "isolatedColour": int(grid[3, 3]),
    "innerAir": int(grid[1, 1]),
    "replaced": int(replaced),
}))
`) as { airCells: number; isolatedColour: number; innerAir: number; replaced: number };

    expect(air.airCells).toBe(0);
    expect(air.isolatedColour).toBe(2);
    expect(air.innerAir).toBe(-1);
    expect(air.replaced).toBe(1);
  });
});
