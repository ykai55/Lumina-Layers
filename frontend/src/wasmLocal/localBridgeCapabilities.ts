/*
 * Capability block for converter features that the direct browser-local
 * pipeline cannot reproduce but the existing backend routes can run through
 * the generic ASGI bridge.
 *
 * This module contains no feature implementation. It only maps selected
 * converter state to the shared route path, so the action bar and preview
 * panel do not grow a branch per feature.
 */

import type { ConverterState } from "../stores/converter/types";
import { isSvgImageFile } from "../utils/imageRotation";

export type LocalBridgeCapabilityState = Pick<
  ConverterState,
  | "imageFile"
  | "puzzleEnabled"
  | "largeFormatEnabled"
  | "modelSurfaceEnabled"
  | "enable_outline"
  | "enable_coating"
  | "enable_cloisonne"
  | "enable_relief"
  | "add_loop"
  | "enable_fridge_magnet"
  | "fridge_magnets"
>;

export interface LocalBridgeFeature {
  id: string;
  enabled: (state: LocalBridgeCapabilityState) => boolean;
}

/**
 * Selected features whose real backend route runs through the bridge. Order is
 * deterministic so plan keys and tests stay stable.
 */
export const LOCAL_BRIDGE_FEATURES: readonly LocalBridgeFeature[] = [
  {
    id: "vector",
    enabled: (state) => isSvgImageFile(state.imageFile),
  },
  {
    id: "outline",
    enabled: (state) => state.enable_outline,
  },
  {
    id: "coating",
    enabled: (state) => state.enable_coating,
  },
  {
    id: "cloisonne",
    enabled: (state) => state.enable_cloisonne,
  },
  {
    id: "relief",
    enabled: (state) => state.enable_relief,
  },
  {
    id: "keychain-loop",
    enabled: (state) => state.add_loop,
  },
  {
    id: "fridge-magnets",
    enabled: (state) =>
      state.enable_fridge_magnet || state.fridge_magnets.length > 0,
  },
  {
    id: "puzzle",
    enabled: (state) => state.puzzleEnabled,
  },
  {
    id: "large-format",
    enabled: (state) => state.largeFormatEnabled,
  },
  {
    id: "model-surface",
    enabled: (state) => state.modelSurfaceEnabled,
  },
];

export interface LocalBridgeCapabilities {
  /** True when the selected state must use the bridge preview/generate path. */
  requiresBridge: boolean;
  /** Stable ids of every selected bridge-backed feature. */
  features: string[];
}

export function resolveLocalBridgeCapabilities(
  state: LocalBridgeCapabilityState,
): LocalBridgeCapabilities {
  const features = LOCAL_BRIDGE_FEATURES.filter((feature) =>
    feature.enabled(state),
  ).map((feature) => feature.id);
  return {
    requiresBridge: features.length > 0,
    features,
  };
}
