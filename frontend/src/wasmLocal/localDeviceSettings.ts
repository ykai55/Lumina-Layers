import { useSettingsStore } from "../stores/settingsStore";
import type { ResolvedLocalBambuDevice } from "./bambuDevices";

/**
 * Apply one resolved BambuStudio selection through the existing settings
 * actions. The device profile id and per-machine plate memory stay in sync
 * with the printer, nozzle and plate fields the local export reads.
 */
export function applyLocalBambuDevice(next: ResolvedLocalBambuDevice): void {
  const before = useSettingsStore.getState();
  if (before.printerModel !== next.printerModel) {
    before.setPrinterModel(next.printerModel);
  }
  if (before.nozzleSize !== next.nozzleSize) {
    before.setNozzleSize(next.nozzleSize);
  }
  // The printer/nozzle setters clear a now-stale device profile; re-read the
  // store before deciding whether the resolved profile still needs writing.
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
