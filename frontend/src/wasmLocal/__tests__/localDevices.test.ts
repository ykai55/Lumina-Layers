import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

import {
  ORCA_BUILD_PLATES,
  ORCA_MACHINES,
  localMachineOptions,
  resolveLocalDevice,
  resolveLocalMachine,
} from "../localDevices";
import { resolveLocalBambuDevice } from "../bambuDevices";

interface RegistryNozzle {
  device_profile_id: string;
  nozzle_size: string;
  source_profile_name: string;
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

function loadRegistry(): Registry {
  return JSON.parse(
    readFileSync(resolve(process.cwd(), "..", "machine_registry", "registry.json"), "utf8"),
  ) as Registry;
}

describe("OrcaSlicer local device table", () => {
  const registry = loadRegistry();
  const orcaSlicers = registry.slicers.filter(
    (slicer) => slicer.slicer_id === "OrcaSlicer",
  );

  it("matches every machine, nozzle and plate against machine_registry", () => {
    for (const machine of ORCA_MACHINES) {
      const source = orcaSlicers
        .flatMap((slicer) => slicer.machines)
        .find((item) => item.machine_profile_id === machine.machineProfileId);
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
      expect(source.default_build_plate_id).toBe(machine.defaultBuildPlateId);
      for (const nozzle of machine.nozzleSizes) {
        expect(
          source.nozzles.some(
            (item) =>
              item.device_profile_id ===
                `${machine.machineProfileId}:${nozzle}` && item.supported,
          ),
        ).toBe(true);
      }
    }
  });

  it("matches the registry Orca build-plate names and ids", () => {
    const source = orcaSlicers.find((slicer) => slicer.build_plates.length === 6);
    expect(source).toBeDefined();
    expect(ORCA_BUILD_PLATES).toEqual(
      (source?.build_plates ?? []).map((plate) => ({
        id: plate.id,
        displayName: plate.display_name,
        displayNameZh: plate.display_name_zh,
      })),
    );
  });

  it("resolves OrcaSlicer device ids from the selected registry target", () => {
    const device = resolveLocalDevice(
      "OrcaSlicer",
      "bambu-a1-mini",
      "0.4",
      "textured-pei-plate",
    );
    expect(device).not.toBeNull();
    expect(device?.slicerId).toBe("OrcaSlicer");
    expect(device?.printerModel).toBe("bambu-a1-mini");
    expect(device?.machineProfileId).toBe(
      "OrcaSlicer:bbl:bambu-lab-a1-mini",
    );
    expect(device?.deviceProfileId).toBe(
      "OrcaSlicer:bbl:bambu-lab-a1-mini:0.4",
    );
    expect(device?.machineUid).toBe("bambu-lab:a1-mini");
    expect(device?.nozzleUid).toBe("nozzle:0.4mm");
    expect(device?.buildPlateUid).toBe("plate:textured-pei");
  });

  it("uses Orca-specific plate ids and names", () => {
    const device = resolveLocalDevice(
      "OrcaSlicer",
      "bambu-a1-mini",
      "0.4",
      "smooth-cool-plate",
    );
    expect(device?.buildPlateId).toBe("textured-pei-plate");
    expect(device?.buildPlateUid).toBe("plate:textured-pei");
    expect(
      localMachineOptions("OrcaSlicer").some(
        (option) => option.value === "bambu-a1-mini",
      ),
    ).toBe(true);
  });

  it("keeps the BambuStudio resolver unchanged", () => {
    const generic = resolveLocalDevice(
      "BambuStudio",
      "bambu-a1-mini",
      "0.4",
      "textured-pei-plate",
    );
    const legacy = resolveLocalBambuDevice(
      "bambu-a1-mini",
      "0.4",
      "textured-pei-plate",
    );
    expect(generic?.deviceProfileId).toBe(legacy?.deviceProfileId);
    expect(generic?.machineUid).toBe(legacy?.machineUid);
    expect(generic?.buildPlateUid).toBe(legacy?.buildPlateUid);
  });

  it("returns null for unsupported slicers and unknown printers", () => {
    expect(resolveLocalMachine("OrcaSlicer", "bambu-a2l")).toBeNull();
    expect(resolveLocalDevice("Cura", "bambu-a1-mini", "0.4", "")).toBeNull();
  });
});
