import { useSettingsStore } from "../stores/settingsStore";
import type { ResolvedLocalBambuDevice } from "./bambuDevices";
import type { LocalSlicerId, ResolvedLocalDevice } from "./localDevices";

type ApplyableLocalDevice = Pick<
  ResolvedLocalDevice,
  | "slicerId"
  | "printerModel"
  | "nozzleSize"
  | "deviceProfileId"
  | "buildPlateId"
  | "machineProfileId"
>;

/**
 * Apply one resolved local device selection through the existing settings
 * actions. The slicer, device profile id and per-machine plate memory stay in
 * sync with the fields the local export reads.
 */
export function applyLocalDevice(next: ApplyableLocalDevice): void {
  const before = useSettingsStore.getState();
  if (before.slicerSoftware !== next.slicerId) {
    before.setSlicerSoftware(next.slicerId);
  }
  if (before.printerModel !== next.printerModel) {
    before.setPrinterModel(next.printerModel);
  }
  if (before.nozzleSize !== next.nozzleSize) {
    before.setNozzleSize(next.nozzleSize);
  }
  // The slicer/printer/nozzle setters clear a stale device profile; re-read
  // the store before deciding whether the resolved profile still needs writing.
  const current = useSettingsStore.getState();
  if (current.deviceProfileId !== next.deviceProfileId) {
    current.setDeviceProfileId(next.deviceProfileId);
  }
  if (
    current.buildPlateId !== next.buildPlateId ||
    current.buildPlateSelections[next.machineProfileId] !== next.buildPlateId
  ) {
    current.setBuildPlateForMachine(next.machineProfileId, next.buildPlateId);
  }
}

/** BambuStudio-only compatibility wrapper used by `.lum` import replay. */
export function applyLocalBambuDevice(next: ResolvedLocalBambuDevice): void {
  applyLocalDevice({
    slicerId: "BambuStudio" satisfies LocalSlicerId,
    printerModel: next.printerModel,
    nozzleSize: next.nozzleSize,
    deviceProfileId: next.deviceProfileId,
    buildPlateId: next.buildPlateId,
    machineProfileId: next.machineProfileId,
  });
}
