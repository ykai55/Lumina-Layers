import { describe, expect, it } from "vitest";

import {
  LOCAL_BRIDGE_FEATURES,
  resolveLocalBridgeCapabilities,
  type LocalBridgeCapabilityState,
} from "../localBridgeCapabilities";

function state(
  overrides: Partial<LocalBridgeCapabilityState> = {},
): LocalBridgeCapabilityState {
  return {
    imageFile: new File(["raster"], "art.png", { type: "image/png" }),
    puzzleEnabled: false,
    largeFormatEnabled: false,
    modelSurfaceEnabled: false,
    enable_outline: false,
    enable_coating: false,
    enable_cloisonne: false,
    enable_relief: false,
    add_loop: false,
    enable_fridge_magnet: false,
    fridge_magnets: [],
    ...overrides,
  };
}

describe("local bridge capabilities", () => {
  it("keeps a plain raster project on the direct local pipeline", () => {
    expect(resolveLocalBridgeCapabilities(state())).toEqual({
      requiresBridge: false,
      features: [],
    });
  });

  it("detects each selected geometry feature through the same data table", () => {
    const fields: Array<
      [string, Partial<LocalBridgeCapabilityState>]
    > = [
      ["vector", { imageFile: new File(["svg"], "art.svg", { type: "image/svg+xml" }) }],
      ["outline", { enable_outline: true }],
      ["coating", { enable_coating: true }],
      ["cloisonne", { enable_cloisonne: true }],
      ["relief", { enable_relief: true }],
      ["keychain-loop", { add_loop: true }],
      ["fridge-magnets", { enable_fridge_magnet: true }],
      ["fridge-magnets", { fridge_magnets: [{} as never] }],
      ["puzzle", { puzzleEnabled: true }],
      ["large-format", { largeFormatEnabled: true }],
      ["model-surface", { modelSurfaceEnabled: true }],
    ];

    for (const [feature, override] of fields) {
      const capabilities = resolveLocalBridgeCapabilities(state(override));
      expect(capabilities.requiresBridge).toBe(true);
      expect(capabilities.features).toEqual([feature]);
    }
  });

  it("reports every selected feature in a stable order", () => {
    const capabilities = resolveLocalBridgeCapabilities(
      state({
        modelSurfaceEnabled: true,
        largeFormatEnabled: true,
        enable_outline: true,
        add_loop: true,
        puzzleEnabled: true,
      }),
    );

    expect(capabilities.requiresBridge).toBe(true);
    expect(capabilities.features).toEqual([
      "outline",
      "keychain-loop",
      "puzzle",
      "large-format",
      "model-surface",
    ]);
  });

  it("has one entry per route-backed feature id", () => {
    expect(LOCAL_BRIDGE_FEATURES.map((feature) => feature.id)).toEqual([
      "vector",
      "outline",
      "coating",
      "cloisonne",
      "relief",
      "keychain-loop",
      "fridge-magnets",
      "puzzle",
      "large-format",
      "model-surface",
    ]);
  });
});
