/*
 * Static BambuStudio target devices for the local-only page.
 *
 * This is a compact copy of the BambuStudio entries in
 * `machine_registry/registry.json`: machine profile slugs, nozzle sizes,
 * supported build plates and bed dimensions. The registry remains the source
 * of truth; `bambuDevices.test.ts` compares every entry against it so the
 * bundled page never offers a device the registry does not describe.
 */

import type { NozzleSize } from "../stores/settingsStore";

export const BAMBU_STUDIO_ID = "BambuStudio";

export interface BambuBuildPlate {
  id: string;
  displayName: string;
  displayNameZh: string;
}

export interface BambuMachine {
  /** Lumina printer id used by persisted settings and the backend catalog. */
  id: string;
  /** Other accepted spellings for the same machine. */
  aliases: readonly string[];
  /** BambuStudio machine profile slug from `machine_registry/registry.json`. */
  profileSlug: string;
  displayName: string;
  bedWidthMm: number;
  bedDepthMm: number;
  bedHeightMm: number;
  nozzleSizes: readonly NozzleSize[];
  /** BambuStudio native plate ids, in picker order. */
  buildPlateIds: readonly string[];
  defaultBuildPlateId: string;
}

export const BAMBU_BUILD_PLATES: readonly BambuBuildPlate[] = [
  {
    id: "cool-plate",
    displayName: "Cool Plate",
    displayNameZh: "低温打印板",
  },
  {
    id: "engineering-plate",
    displayName: "Engineering Plate",
    displayNameZh: "工程材料打印板",
  },
  {
    id: "smooth-pei-plate",
    displayName: "Smooth PEI Plate / High Temp Plate",
    displayNameZh: "光面PEI打印板 / 高温打印板",
  },
  {
    id: "textured-pei-plate",
    displayName: "Textured PEI Plate",
    displayNameZh: "纹理PEI打印板",
  },
  {
    id: "supertack-plate",
    displayName: "Bambu Cool Plate SuperTack",
    displayNameZh: "增稳低温打印板",
  },
];

const BAMBU_NOZZLE_SIZES: readonly NozzleSize[] = ["0.2", "0.4", "0.6", "0.8"];

export const BAMBU_MACHINES: readonly BambuMachine[] = [
  {
    id: "bambu-a1-mini",
    aliases: [],
    profileSlug: "bambu-lab-a1-mini",
    displayName: "Bambu Lab A1 mini",
    bedWidthMm: 180,
    bedDepthMm: 180,
    bedHeightMm: 180,
    nozzleSizes: BAMBU_NOZZLE_SIZES,
    buildPlateIds: [
      "smooth-pei-plate",
      "textured-pei-plate",
      "supertack-plate",
    ],
    defaultBuildPlateId: "textured-pei-plate",
  },
  {
    id: "bambu-a1",
    aliases: [],
    profileSlug: "bambu-lab-a1",
    displayName: "Bambu Lab A1",
    bedWidthMm: 256,
    bedDepthMm: 256,
    bedHeightMm: 256,
    nozzleSizes: BAMBU_NOZZLE_SIZES,
    buildPlateIds: [
      "cool-plate",
      "engineering-plate",
      "smooth-pei-plate",
      "textured-pei-plate",
      "supertack-plate",
    ],
    defaultBuildPlateId: "textured-pei-plate",
  },
  {
    id: "bambu-lab-a2l",
    aliases: ["bambu-a2l"],
    profileSlug: "bambu-lab-a2l",
    displayName: "Bambu Lab A2L",
    bedWidthMm: 330,
    bedDepthMm: 320,
    bedHeightMm: 325,
    nozzleSizes: BAMBU_NOZZLE_SIZES,
    buildPlateIds: [
      "engineering-plate",
      "smooth-pei-plate",
      "textured-pei-plate",
      "supertack-plate",
    ],
    defaultBuildPlateId: "textured-pei-plate",
  },
  {
    id: "bambu-p1p",
    aliases: [],
    profileSlug: "bambu-lab-p1p",
    displayName: "Bambu Lab P1P",
    bedWidthMm: 256,
    bedDepthMm: 256,
    bedHeightMm: 250,
    nozzleSizes: BAMBU_NOZZLE_SIZES,
    buildPlateIds: [
      "cool-plate",
      "engineering-plate",
      "smooth-pei-plate",
      "textured-pei-plate",
      "supertack-plate",
    ],
    defaultBuildPlateId: "textured-pei-plate",
  },
  {
    id: "bambu-p1s",
    aliases: [],
    profileSlug: "bambu-lab-p1s",
    displayName: "Bambu Lab P1S",
    bedWidthMm: 256,
    bedDepthMm: 256,
    bedHeightMm: 250,
    nozzleSizes: BAMBU_NOZZLE_SIZES,
    buildPlateIds: [
      "cool-plate",
      "engineering-plate",
      "smooth-pei-plate",
      "textured-pei-plate",
      "supertack-plate",
    ],
    defaultBuildPlateId: "textured-pei-plate",
  },
  {
    id: "bambu-p2s",
    aliases: [],
    profileSlug: "bambu-lab-p2s",
    displayName: "Bambu Lab P2S",
    bedWidthMm: 256,
    bedDepthMm: 256,
    bedHeightMm: 256,
    nozzleSizes: BAMBU_NOZZLE_SIZES,
    buildPlateIds: [
      "engineering-plate",
      "smooth-pei-plate",
      "textured-pei-plate",
      "supertack-plate",
    ],
    defaultBuildPlateId: "textured-pei-plate",
  },
  {
    id: "bambu-lab-x1",
    aliases: ["bambu-x1"],
    profileSlug: "bambu-lab-x1",
    displayName: "Bambu Lab X1",
    bedWidthMm: 256,
    bedDepthMm: 256,
    bedHeightMm: 250,
    nozzleSizes: BAMBU_NOZZLE_SIZES,
    buildPlateIds: [
      "cool-plate",
      "engineering-plate",
      "smooth-pei-plate",
      "textured-pei-plate",
      "supertack-plate",
    ],
    defaultBuildPlateId: "textured-pei-plate",
  },
  {
    id: "bambu-x1c",
    aliases: [
      "bambu-x1-carbon",
      "bambu-lab-x1c",
      "bambu-lab-x1-carbon",
    ],
    profileSlug: "bambu-lab-x1-carbon",
    displayName: "Bambu Lab X1 Carbon",
    bedWidthMm: 256,
    bedDepthMm: 256,
    bedHeightMm: 250,
    nozzleSizes: BAMBU_NOZZLE_SIZES,
    buildPlateIds: [
      "cool-plate",
      "engineering-plate",
      "smooth-pei-plate",
      "textured-pei-plate",
      "supertack-plate",
    ],
    defaultBuildPlateId: "textured-pei-plate",
  },
  {
    id: "bambu-x1e",
    aliases: [],
    profileSlug: "bambu-lab-x1e",
    displayName: "Bambu Lab X1E",
    bedWidthMm: 256,
    bedDepthMm: 256,
    bedHeightMm: 250,
    nozzleSizes: BAMBU_NOZZLE_SIZES,
    buildPlateIds: [
      "cool-plate",
      "engineering-plate",
      "smooth-pei-plate",
      "textured-pei-plate",
      "supertack-plate",
    ],
    defaultBuildPlateId: "textured-pei-plate",
  },
  {
    id: "bambu-lab-x2d",
    aliases: ["bambu-x2d"],
    profileSlug: "bambu-lab-x2d",
    displayName: "Bambu Lab X2D",
    bedWidthMm: 256,
    bedDepthMm: 256,
    bedHeightMm: 261,
    nozzleSizes: BAMBU_NOZZLE_SIZES,
    buildPlateIds: [
      "engineering-plate",
      "smooth-pei-plate",
      "textured-pei-plate",
      "supertack-plate",
    ],
    defaultBuildPlateId: "textured-pei-plate",
  },
  {
    id: "bambu-h2d",
    aliases: [],
    profileSlug: "bambu-lab-h2d",
    displayName: "Bambu Lab H2D",
    bedWidthMm: 350,
    bedDepthMm: 320,
    bedHeightMm: 325,
    nozzleSizes: BAMBU_NOZZLE_SIZES,
    buildPlateIds: [
      "engineering-plate",
      "smooth-pei-plate",
      "textured-pei-plate",
      "supertack-plate",
    ],
    defaultBuildPlateId: "textured-pei-plate",
  },
  {
    id: "bambu-h2d-pro",
    aliases: [],
    profileSlug: "bambu-lab-h2d-pro",
    displayName: "Bambu Lab H2D Pro",
    bedWidthMm: 350,
    bedDepthMm: 320,
    bedHeightMm: 325,
    nozzleSizes: BAMBU_NOZZLE_SIZES,
    buildPlateIds: [
      "engineering-plate",
      "smooth-pei-plate",
      "textured-pei-plate",
      "supertack-plate",
    ],
    defaultBuildPlateId: "textured-pei-plate",
  },
  {
    id: "bambu-h2s",
    aliases: [],
    profileSlug: "bambu-lab-h2s",
    displayName: "Bambu Lab H2S",
    bedWidthMm: 340,
    bedDepthMm: 320,
    bedHeightMm: 340,
    nozzleSizes: BAMBU_NOZZLE_SIZES,
    buildPlateIds: [
      "engineering-plate",
      "smooth-pei-plate",
      "textured-pei-plate",
      "supertack-plate",
    ],
    defaultBuildPlateId: "textured-pei-plate",
  },
  {
    id: "bambu-h2c",
    aliases: [],
    profileSlug: "bambu-lab-h2c",
    displayName: "Bambu Lab H2C",
    bedWidthMm: 330,
    bedDepthMm: 320,
    bedHeightMm: 325,
    nozzleSizes: BAMBU_NOZZLE_SIZES,
    buildPlateIds: [
      "engineering-plate",
      "textured-pei-plate",
      "supertack-plate",
    ],
    defaultBuildPlateId: "textured-pei-plate",
  },
  {
    id: "bambu-h3c",
    aliases: [],
    profileSlug: "bambu-lab-h3c",
    displayName: "Bambu Lab H3C",
    bedWidthMm: 330,
    bedDepthMm: 320,
    bedHeightMm: 325,
    nozzleSizes: BAMBU_NOZZLE_SIZES,
    buildPlateIds: [
      "engineering-plate",
      "textured-pei-plate",
      "supertack-plate",
    ],
    defaultBuildPlateId: "textured-pei-plate",
  },
];

const BAMBU_MACHINE_INDEX = new Map<string, BambuMachine>();
for (const machine of BAMBU_MACHINES) {
  for (const name of [machine.id, machine.profileSlug, ...machine.aliases]) {
    BAMBU_MACHINE_INDEX.set(name, machine);
  }
}

const BUILD_PLATE_BY_ID = new Map(
  BAMBU_BUILD_PLATES.map((plate) => [plate.id, plate]),
);

/** BambuStudio's metadata identity for each Lumina plate id. */
const BUILD_PLATE_UIDS: Readonly<Record<string, string>> = {
  "cool-plate": "plate:cool",
  "engineering-plate": "plate:engineering",
  "smooth-pei-plate": "plate:smooth-pei",
  "textured-pei-plate": "plate:textured-pei",
  "supertack-plate": "plate:supertack",
};

export function bambuMachineProfileId(machine: BambuMachine): string {
  return `${BAMBU_STUDIO_ID}:bbl:${machine.profileSlug}`;
}

export function bambuDeviceProfileId(
  machine: BambuMachine,
  nozzleSize: string,
): string {
  return `${bambuMachineProfileId(machine)}:${nozzleSize}`;
}

export function bambuMachineUid(machine: BambuMachine): string {
  return machine.profileSlug.replace(/^bambu-lab-/, "bambu-lab:");
}

export function bambuNozzleUid(nozzleSize: string): string {
  return `nozzle:${nozzleSize}mm`;
}

export function bambuBuildPlateUid(buildPlateId: string): string {
  return BUILD_PLATE_UIDS[buildPlateId] ?? "";
}

export function resolveBambuMachine(
  printerModel: string,
): BambuMachine | null {
  const normalized = printerModel
    .trim()
    .toLowerCase()
    .replace(/_/g, "-")
    .replace(/^bambu-lab:/, "bambu-lab-");
  return BAMBU_MACHINE_INDEX.get(normalized) ?? null;
}

export function bambuMachineLabel(printerModel: string): string {
  return resolveBambuMachine(printerModel)?.displayName ?? printerModel;
}

export function bambuBuildPlateLabel(
  buildPlateId: string,
  language: "zh" | "en",
): string {
  const plate = BUILD_PLATE_BY_ID.get(buildPlateId);
  if (!plate) return buildPlateId;
  return language === "zh" ? plate.displayNameZh : plate.displayName;
}

export function bambuMachineOptions(): Array<{ label: string; value: string }> {
  return BAMBU_MACHINES.map((machine) => ({
    label: machine.displayName,
    value: machine.id,
  }));
}

export function bambuNozzleOptions(
  machine: BambuMachine | null | undefined,
): Array<{ label: string; value: string }> {
  return (machine?.nozzleSizes ?? BAMBU_NOZZLE_SIZES).map((size) => ({
    label: `${size} mm`,
    value: size,
  }));
}

export function bambuBuildPlateOptions(
  machine: BambuMachine | null | undefined,
  language: "zh" | "en",
): Array<{ label: string; value: string }> {
  return (machine?.buildPlateIds ?? []).map((id) => ({
    label: bambuBuildPlateLabel(id, language),
    value: id,
  }));
}

export interface ResolvedLocalBambuDevice {
  machine: BambuMachine;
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

function isSupportedNozzle(
  machine: BambuMachine,
  value: string,
): value is NozzleSize {
  return machine.nozzleSizes.some((size) => size === value);
}

function resolveBuildPlate(
  machine: BambuMachine,
  requestedPlateId: string,
  buildPlateSelections: Readonly<Record<string, string>>,
): { plateId: string; fellBack: boolean } {
  const requested = requestedPlateId.trim();
  if (requested && machine.buildPlateIds.includes(requested)) {
    return { plateId: requested, fellBack: false };
  }
  const remembered = (
    buildPlateSelections[bambuMachineProfileId(machine)] ?? ""
  ).trim();
  if (remembered && machine.buildPlateIds.includes(remembered)) {
    return { plateId: remembered, fellBack: Boolean(requested) };
  }
  const fallback = machine.buildPlateIds.includes(machine.defaultBuildPlateId)
    ? machine.defaultBuildPlateId
    : (machine.buildPlateIds[0] ?? "");
  return { plateId: fallback, fellBack: Boolean(requested || remembered) };
}

/**
 * Resolve one consistent BambuStudio device selection. Unknown printers return
 * null; a supported printer always yields a supported nozzle and plate.
 */
export function resolveLocalBambuDevice(
  printerModel: string,
  nozzleSize: string,
  buildPlateId: string,
  buildPlateSelections: Readonly<Record<string, string>> = {},
): ResolvedLocalBambuDevice | null {
  const machine = resolveBambuMachine(printerModel);
  if (!machine) return null;
  const requestedNozzle = nozzleSize.trim();
  const nozzleFellBack = !isSupportedNozzle(machine, requestedNozzle);
  const resolvedNozzle = nozzleFellBack
    ? (machine.nozzleSizes.includes("0.4")
        ? "0.4"
        : machine.nozzleSizes[0])
    : requestedNozzle;
  if (!resolvedNozzle) return null;
  const plate = resolveBuildPlate(
    machine,
    buildPlateId,
    buildPlateSelections,
  );
  return {
    machine,
    printerModel: machine.id,
    machineProfileId: bambuMachineProfileId(machine),
    deviceProfileId: bambuDeviceProfileId(machine, resolvedNozzle),
    nozzleSize: resolvedNozzle,
    buildPlateId: plate.plateId,
    machineUid: bambuMachineUid(machine),
    nozzleUid: bambuNozzleUid(resolvedNozzle),
    buildPlateUid: bambuBuildPlateUid(plate.plateId),
    nozzleFellBack,
    buildPlateFellBack: plate.fellBack,
  };
}
