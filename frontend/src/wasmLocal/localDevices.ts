/*
 * Target devices for the local-only page.
 *
 * BambuStudio entries come from the bundled compact table; OrcaSlicer entries
 * mirror the OrcaSlicer machine records in `machine_registry/registry.json`
 * for the Bambu Lab hardware shared with BambuStudio. The registry remains the
 * source of truth: `localDevices.test.ts` compares every entry, nozzle and
 * build plate against it.
 */

import {
  BAMBU_BUILD_PLATES,
  BAMBU_MACHINES,
  bambuBuildPlateUid,
  bambuMachineProfileId,
  bambuNozzleUid,
  resolveBambuMachine,
  type BambuMachine,
} from "./bambuDevices";
import type { NozzleSize } from "../stores/settingsStore";

export type LocalSlicerId = "BambuStudio" | "OrcaSlicer";

export const LOCAL_SLICERS: readonly {
  id: LocalSlicerId;
  label: string;
}[] = [
  { id: "BambuStudio", label: "Bambu Studio" },
  { id: "OrcaSlicer", label: "OrcaSlicer" },
];

export interface LocalBuildPlate {
  id: string;
  displayName: string;
  displayNameZh: string;
}

export interface LocalMachine {
  slicerId: LocalSlicerId;
  /** Lumina printer id used by persisted settings and the backend catalog. */
  id: string;
  aliases: readonly string[];
  profileSlug: string;
  machineProfileId: string;
  displayName: string;
  bedWidthMm: number;
  bedDepthMm: number;
  bedHeightMm: number;
  nozzleSizes: readonly NozzleSize[];
  buildPlateIds: readonly string[];
  defaultBuildPlateId: string;
}

export const ORCA_BUILD_PLATES: readonly LocalBuildPlate[] = [
  {
    id: "smooth-cool-plate",
    displayName: "Smooth Cool Plate",
    displayNameZh: "光滑的低温打印床",
  },
  {
    id: "engineering-plate",
    displayName: "Engineering Plate",
    displayNameZh: "工程材料热床",
  },
  {
    id: "smooth-high-temp-plate",
    displayName: "Smooth High Temp Plate",
    displayNameZh: "光滑高温打印热床",
  },
  {
    id: "textured-pei-plate",
    displayName: "Textured PEI Plate",
    displayNameZh: "纹理PEI热床",
  },
  {
    id: "textured-cool-plate",
    displayName: "Textured Cool Plate",
    displayNameZh: "纹理的低温打印床",
  },
  {
    id: "supertack-plate",
    displayName: "Cool Plate (SuperTack)",
    displayNameZh: "低温打印板（超强粘附）",
  },
];

interface OrcaBambuMachine {
  id: string;
  aliases: readonly string[];
  profileSlug: string;
  buildPlateIds: readonly string[];
}

// OrcaSlicer 2.4.2 profiles that FatCat bundles for the Bambu Lab machines in
// the local page. The plate lists are copied from the OrcaSlicer registry
// records; `localDevices.test.ts` checks them against `registry.json`.
const ORCA_BAMBU_MACHINES: readonly OrcaBambuMachine[] = [
  {
    id: "bambu-a1",
    aliases: [],
    profileSlug: "bambu-lab-a1",
    buildPlateIds: [
      "smooth-cool-plate",
      "engineering-plate",
      "smooth-high-temp-plate",
      "textured-pei-plate",
      "textured-cool-plate",
      "supertack-plate",
    ],
  },
  {
    id: "bambu-a1-mini",
    aliases: [],
    profileSlug: "bambu-lab-a1-mini",
    buildPlateIds: [
      "smooth-high-temp-plate",
      "textured-pei-plate",
      "textured-cool-plate",
      "supertack-plate",
    ],
  },
  {
    id: "bambu-h2d",
    aliases: [],
    profileSlug: "bambu-lab-h2d",
    buildPlateIds: [
      "engineering-plate",
      "smooth-high-temp-plate",
      "textured-pei-plate",
      "supertack-plate",
    ],
  },
  {
    id: "bambu-h2d-pro",
    aliases: [],
    profileSlug: "bambu-lab-h2d-pro",
    buildPlateIds: [
      "engineering-plate",
      "smooth-high-temp-plate",
      "textured-pei-plate",
      "supertack-plate",
    ],
  },
  {
    id: "bambu-h2s",
    aliases: [],
    profileSlug: "bambu-lab-h2s",
    buildPlateIds: [
      "engineering-plate",
      "smooth-high-temp-plate",
      "textured-pei-plate",
      "supertack-plate",
    ],
  },
  {
    id: "bambu-p1p",
    aliases: [],
    profileSlug: "bambu-lab-p1p",
    buildPlateIds: [
      "smooth-cool-plate",
      "engineering-plate",
      "smooth-high-temp-plate",
      "textured-pei-plate",
      "textured-cool-plate",
      "supertack-plate",
    ],
  },
  {
    id: "bambu-p1s",
    aliases: [],
    profileSlug: "bambu-lab-p1s",
    buildPlateIds: [
      "smooth-cool-plate",
      "engineering-plate",
      "smooth-high-temp-plate",
      "textured-pei-plate",
      "textured-cool-plate",
      "supertack-plate",
    ],
  },
  {
    id: "bambu-p2s",
    aliases: [],
    profileSlug: "bambu-lab-p2s",
    buildPlateIds: [
      "engineering-plate",
      "smooth-high-temp-plate",
      "textured-pei-plate",
      "supertack-plate",
    ],
  },
  {
    id: "bambu-lab-x1",
    aliases: ["bambu-x1"],
    profileSlug: "bambu-lab-x1",
    buildPlateIds: [
      "smooth-cool-plate",
      "engineering-plate",
      "smooth-high-temp-plate",
      "textured-pei-plate",
      "textured-cool-plate",
      "supertack-plate",
    ],
  },
  {
    id: "bambu-x1c",
    aliases: ["bambu-x1-carbon", "bambu-lab-x1c", "bambu-lab-x1-carbon"],
    profileSlug: "bambu-lab-x1-carbon",
    buildPlateIds: [
      "smooth-cool-plate",
      "engineering-plate",
      "smooth-high-temp-plate",
      "textured-pei-plate",
      "textured-cool-plate",
      "supertack-plate",
    ],
  },
  {
    id: "bambu-x1e",
    aliases: [],
    profileSlug: "bambu-lab-x1e",
    buildPlateIds: [
      "smooth-cool-plate",
      "engineering-plate",
      "smooth-high-temp-plate",
      "textured-pei-plate",
      "textured-cool-plate",
      "supertack-plate",
    ],
  },
  {
    id: "bambu-lab-x2d",
    aliases: ["bambu-x2d"],
    profileSlug: "bambu-lab-x2d",
    buildPlateIds: [
      "engineering-plate",
      "smooth-high-temp-plate",
      "textured-pei-plate",
      "textured-cool-plate",
      "supertack-plate",
    ],
  },
];

const BAMBU_MACHINE_BY_SLUG = new Map(
  BAMBU_MACHINES.map((machine) => [machine.profileSlug, machine]),
);

function orcaMachine(
  entry: OrcaBambuMachine,
  source: BambuMachine,
): LocalMachine {
  return {
    slicerId: "OrcaSlicer",
    id: entry.id,
    aliases: entry.aliases,
    profileSlug: entry.profileSlug,
    machineProfileId: `OrcaSlicer:bbl:${entry.profileSlug}`,
    displayName: source.displayName,
    bedWidthMm: source.bedWidthMm,
    bedDepthMm: source.bedDepthMm,
    bedHeightMm: source.bedHeightMm,
    nozzleSizes: source.nozzleSizes,
    buildPlateIds: entry.buildPlateIds,
    defaultBuildPlateId: "textured-pei-plate",
  };
}

export const ORCA_MACHINES: readonly LocalMachine[] = ORCA_BAMBU_MACHINES.flatMap(
  (entry) => {
    const source = BAMBU_MACHINE_BY_SLUG.get(entry.profileSlug);
    return source ? [orcaMachine(entry, source)] : [];
  },
);

const BAMBU_LOCAL_MACHINES: readonly LocalMachine[] = BAMBU_MACHINES.map(
  (machine) => ({
    slicerId: "BambuStudio",
    id: machine.id,
    aliases: machine.aliases,
    profileSlug: machine.profileSlug,
    machineProfileId: bambuMachineProfileId(machine),
    displayName: machine.displayName,
    bedWidthMm: machine.bedWidthMm,
    bedDepthMm: machine.bedDepthMm,
    bedHeightMm: machine.bedHeightMm,
    nozzleSizes: machine.nozzleSizes,
    buildPlateIds: machine.buildPlateIds,
    defaultBuildPlateId: machine.defaultBuildPlateId,
  }),
);

const LOCAL_MACHINES: Readonly<Record<LocalSlicerId, readonly LocalMachine[]>> = {
  BambuStudio: BAMBU_LOCAL_MACHINES,
  OrcaSlicer: ORCA_MACHINES,
};

const LOCAL_PLATES: Readonly<Record<LocalSlicerId, readonly LocalBuildPlate[]>> = {
  BambuStudio: BAMBU_BUILD_PLATES,
  OrcaSlicer: ORCA_BUILD_PLATES,
};

export function localSlicerId(value: string): LocalSlicerId | null {
  const normalized = value.trim().toLowerCase().replace(/[\s_-]+/g, "");
  if (normalized === "bambustudio" || normalized === "bambu") return "BambuStudio";
  if (normalized === "orcaslicer" || normalized === "orca") return "OrcaSlicer";
  return null;
}

export function localMachineOptions(
  slicer: LocalSlicerId,
): Array<{ label: string; value: string }> {
  return LOCAL_MACHINES[slicer].map((machine) => ({
    label: machine.displayName,
    value: machine.id,
  }));
}

export function localNozzleOptions(
  machine: LocalMachine | null | undefined,
): Array<{ label: string; value: string }> {
  return (machine?.nozzleSizes ?? []).map((size) => ({
    label: `${size} mm`,
    value: size,
  }));
}

export function localBuildPlateLabel(
  slicer: LocalSlicerId,
  plateId: string,
  language: "zh" | "en",
): string {
  const plate = LOCAL_PLATES[slicer].find((item) => item.id === plateId);
  if (!plate) return plateId;
  return language === "zh" ? plate.displayNameZh : plate.displayName;
}

export function localBuildPlateOptions(
  slicer: LocalSlicerId,
  machine: LocalMachine | null | undefined,
  language: "zh" | "en",
): Array<{ label: string; value: string }> {
  return (machine?.buildPlateIds ?? []).map((id) => ({
    label: localBuildPlateLabel(slicer, id, language),
    value: id,
  }));
}

export function resolveLocalMachine(
  slicer: LocalSlicerId,
  printerModel: string,
): LocalMachine | null {
  if (slicer === "BambuStudio") {
    const machine = resolveBambuMachine(printerModel);
    if (!machine) return null;
    return BAMBU_LOCAL_MACHINES.find((item) => item.id === machine.id) ?? null;
  }
  const normalized = printerModel
    .trim()
    .toLowerCase()
    .replace(/_/g, "-")
    .replace(/^bambu-lab:/, "bambu-lab-");
  return (
    ORCA_MACHINES.find((machine) =>
      [machine.id, machine.profileSlug, ...machine.aliases].includes(normalized),
    ) ?? null
  );
}

function isSupportedNozzle(
  machine: LocalMachine,
  value: string,
): value is NozzleSize {
  return machine.nozzleSizes.some((size) => size === value);
}

function resolveBuildPlate(
  machine: LocalMachine,
  requestedPlateId: string,
  buildPlateSelections: Readonly<Record<string, string>>,
): { plateId: string; fellBack: boolean } {
  const requested = requestedPlateId.trim();
  if (requested && machine.buildPlateIds.includes(requested)) {
    return { plateId: requested, fellBack: false };
  }
  const remembered = (
    buildPlateSelections[machine.machineProfileId] ?? ""
  ).trim();
  if (remembered && machine.buildPlateIds.includes(remembered)) {
    return { plateId: remembered, fellBack: Boolean(requested) };
  }
  const fallback = machine.buildPlateIds.includes(machine.defaultBuildPlateId)
    ? machine.defaultBuildPlateId
    : (machine.buildPlateIds[0] ?? "");
  return { plateId: fallback, fellBack: Boolean(requested || remembered) };
}

export interface ResolvedLocalDevice {
  slicerId: LocalSlicerId;
  machine: LocalMachine;
  printerModel: string;
  machineProfileId: string;
  deviceProfileId: string;
  nozzleSize: NozzleSize;
  buildPlateId: string;
  machineUid: string;
  nozzleUid: string;
  buildPlateUid: string;
  nozzleFellBack: boolean;
  buildPlateFellBack: boolean;
}

/**
 * Resolve one consistent slicer/printer/nozzle/plate selection. Unknown
 * slicers or printers return null; a supported combination always yields a
 * supported nozzle and plate.
 */
export function resolveLocalDevice(
  slicer: string,
  printerModel: string,
  nozzleSize: string,
  buildPlateId: string,
  buildPlateSelections: Readonly<Record<string, string>> = {},
): ResolvedLocalDevice | null {
  const slicerId = localSlicerId(slicer);
  if (!slicerId) return null;
  const machine = resolveLocalMachine(slicerId, printerModel);
  if (!machine) return null;
  const requestedNozzle = nozzleSize.trim();
  const nozzleFellBack = !isSupportedNozzle(machine, requestedNozzle);
  const resolvedNozzle = nozzleFellBack
    ? (machine.nozzleSizes.includes("0.4") ? "0.4" : machine.nozzleSizes[0])
    : requestedNozzle;
  if (!resolvedNozzle) return null;
  const plate = resolveBuildPlate(machine, buildPlateId, buildPlateSelections);
  const machineUid = machine.profileSlug.replace(/^bambu-lab-/, "bambu-lab:");
  return {
    slicerId,
    machine,
    printerModel: machine.id,
    machineProfileId: machine.machineProfileId,
    deviceProfileId: `${machine.machineProfileId}:${resolvedNozzle}`,
    nozzleSize: resolvedNozzle,
    buildPlateId: plate.plateId,
    machineUid,
    nozzleUid: bambuNozzleUid(resolvedNozzle),
    buildPlateUid: bambuBuildPlateUid(plate.plateId),
    nozzleFellBack,
    buildPlateFellBack: plate.fellBack,
  };
}
