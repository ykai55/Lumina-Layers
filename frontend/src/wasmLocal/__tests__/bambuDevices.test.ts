import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

import {
  BAMBU_BUILD_PLATES,
  BAMBU_MACHINES,
  bambuBuildPlateUid,
  bambuDeviceProfileId,
  bambuMachineProfileId,
  bambuMachineUid,
  resolveBambuMachine,
  resolveLocalBambuDevice,
} from "../bambuDevices";

interface RegistryNozzle {
  device_profile_id: string;
  nozzle_size: string;
  supported: boolean;
}

interface RegistryMachine {
  machine_profile_id: string;
  display_name: string;
  bed_width: number;
  bed_depth: number;
  bed_height: number;
  nozzles: RegistryNozzle[];
  supported_build_plate_ids: string[];
  default_build_plate_id: string;
}

interface RegistryPlate {
  id: string;
  display_name: string;
  display_name_zh: string;
}

interface Registry {
  slicers: Array<{
    slicer_id: string;
    machines: RegistryMachine[];
    build_plates: RegistryPlate[];
  }>;
}

function loadBambuStudioRegistry(): {
  machines: RegistryMachine[];
  plates: RegistryPlate[];
} {
  const path = resolve(
    process.cwd(),
    "..",
    "machine_registry",
    "registry.json",
  );
  const registry = JSON.parse(readFileSync(path, "utf8")) as Registry;
  const bambu = registry.slicers.find(
    (slicer) => slicer.slicer_id === "BambuStudio",
  );
  if (!bambu) throw new Error("BambuStudio entries are missing from the machine registry");
  return { machines: bambu.machines, plates: bambu.build_plates };
}

describe("static BambuStudio device registry", () => {
  const registry = loadBambuStudioRegistry();

  it("includes the required local printer set", () => {
    const ids = new Set(BAMBU_MACHINES.map((machine) => machine.id));
    for (const id of [
      "bambu-a1-mini",
      "bambu-a1",
      "bambu-p1p",
      "bambu-p1s",
      "bambu-x1c",
      "bambu-lab-x2d",
      "bambu-h2d",
      "bambu-h2d-pro",
    ]) {
      expect(ids.has(id), id).toBe(true);
    }
  });

  it("matches every machine, nozzle and plate against machine_registry", () => {
    for (const machine of BAMBU_MACHINES) {
      const source = registry.machines.find(
        (item) =>
          item.machine_profile_id === bambuMachineProfileId(machine),
      );
      expect(source, machine.id).toBeDefined();
      if (!source) continue;
      expect(source.display_name).toBe(machine.displayName);
      expect(source.bed_width).toBe(machine.bedWidthMm);
      expect(source.bed_depth).toBe(machine.bedDepthMm);
      expect(source.bed_height).toBe(machine.bedHeightMm);
      expect(
        source.nozzles
          .filter((nozzle) => nozzle.supported)
          .map((nozzle) => nozzle.nozzle_size),
      ).toEqual([...machine.nozzleSizes]);
      expect(source.supported_build_plate_ids).toEqual([
        ...machine.buildPlateIds,
      ]);
      expect(source.default_build_plate_id).toBe(
        machine.defaultBuildPlateId,
      );
      for (const nozzle of machine.nozzleSizes) {
        expect(
          source.nozzles.some(
            (item) =>
              item.device_profile_id ===
                bambuDeviceProfileId(machine, nozzle) && item.supported,
          ),
        ).toBe(true);
      }
    }
  });

  it("matches the registry build-plate names and ids", () => {
    expect(BAMBU_BUILD_PLATES).toEqual(
      registry.plates.map((plate) => ({
        id: plate.id,
        displayName: plate.display_name,
        displayNameZh: plate.display_name_zh,
      })),
    );
    for (const plate of BAMBU_BUILD_PLATES) {
      expect(bambuBuildPlateUid(plate.id)).not.toBe("");
    }
  });
});

describe("resolveLocalBambuDevice", () => {
  it("derives BambuStudio ids for X1 Carbon instead of guessing from the Lumina id", () => {
    const device = resolveLocalBambuDevice(
      "bambu-x1c",
      "0.4",
      "smooth-pei-plate",
    );
    expect(device).not.toBeNull();
    expect(device?.printerModel).toBe("bambu-x1c");
    expect(device?.machineProfileId).toBe(
      "BambuStudio:bbl:bambu-lab-x1-carbon",
    );
    expect(device?.deviceProfileId).toBe(
      "BambuStudio:bbl:bambu-lab-x1-carbon:0.4",
    );
    expect(device?.machineUid).toBe("bambu-lab:x1-carbon");
    expect(device?.nozzleUid).toBe("nozzle:0.4mm");
    expect(device?.buildPlateUid).toBe("plate:smooth-pei");
    expect(device?.buildPlateId).toBe("smooth-pei-plate");
    expect(device?.nozzleFellBack).toBe(false);
    expect(device?.buildPlateFellBack).toBe(false);
  });

  it("canonicalises aliases and keeps a supported nozzle and plate", () => {
    const device = resolveLocalBambuDevice(
      "bambu-lab-h2d",
      "0.6",
      "engineering-plate",
    );
    expect(device?.printerModel).toBe("bambu-h2d");
    expect(device?.deviceProfileId).toBe(
      "BambuStudio:bbl:bambu-lab-h2d:0.6",
    );
    expect(device?.machineUid).toBe("bambu-lab:h2d");
    expect(device?.nozzleUid).toBe("nozzle:0.6mm");
    expect(device?.buildPlateUid).toBe("plate:engineering");
    expect(resolveBambuMachine("bambu-lab-x1-carbon")?.id).toBe(
      "bambu-x1c",
    );
    expect(resolveBambuMachine("bambu-x1-carbon")?.id).toBe("bambu-x1c");
  });

  it("falls back to a supported nozzle and plate for A1 mini", () => {
    const device = resolveLocalBambuDevice(
      "bambu-a1-mini",
      "0.25",
      "cool-plate",
    );
    expect(device?.nozzleSize).toBe("0.4");
    expect(device?.nozzleFellBack).toBe(true);
    expect(device?.buildPlateId).toBe("textured-pei-plate");
    expect(device?.buildPlateFellBack).toBe(true);
    expect(device?.deviceProfileId).toBe(
      "BambuStudio:bbl:bambu-lab-a1-mini:0.4",
    );
    expect(device?.buildPlateUid).toBe("plate:textured-pei");
  });

  it("uses the remembered plate when the current plate is unsupported", () => {
    const device = resolveLocalBambuDevice(
      "bambu-a1-mini",
      "0.4",
      "cool-plate",
      {
        "BambuStudio:bbl:bambu-lab-a1-mini": "smooth-pei-plate",
      },
    );
    expect(device?.buildPlateId).toBe("smooth-pei-plate");
    expect(device?.buildPlateFellBack).toBe(true);
  });

  it("keeps a supported current plate over the remembered one", () => {
    const device = resolveLocalBambuDevice(
      "bambu-a1-mini",
      "0.4",
      "textured-pei-plate",
      {
        "BambuStudio:bbl:bambu-lab-a1-mini": "smooth-pei-plate",
      },
    );
    expect(device?.buildPlateId).toBe("textured-pei-plate");
    expect(device?.buildPlateFellBack).toBe(false);
  });

  it("rejects printers outside the bundled BambuStudio set", () => {
    expect(resolveLocalBambuDevice("prusa-xl", "0.4", "")).toBeNull();
    expect(bambuMachineUid(BAMBU_MACHINES[0])).toMatch(/^bambu-lab:/);
  });
});
