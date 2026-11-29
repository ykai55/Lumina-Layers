import { useEffect } from "react";
import { useShallow } from "zustand/react/shallow";
import Dropdown from "../components/ui/Dropdown";
import { useI18n } from "../i18n/context";
import {
  useSettingsStore,
  type NozzleSize,
} from "../stores/settingsStore";
import {
  bambuBuildPlateOptions,
  bambuMachineOptions,
  bambuNozzleOptions,
  resolveLocalBambuDevice,
  type ResolvedLocalBambuDevice,
} from "./bambuDevices";

/**
 * Apply one resolved selection through the existing settings actions. The
 * device profile id and the per-machine plate memory stay in sync with the
 * printer, nozzle and plate fields that the local export reads.
 */
function applyResolvedDevice(next: ResolvedLocalBambuDevice): void {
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

/**
 * Compact BambuStudio device panel for the local-only action bar. It reads a
 * bundled static subset of the machine registry and never calls `/api/system`.
 */
export default function LocalDevicePicker() {
  const { t, lang } = useI18n();
  const device = useSettingsStore(
    useShallow((state) => ({
      printerModel: state.printerModel,
      nozzleSize: state.nozzleSize,
      buildPlateId: state.buildPlateId,
      deviceProfileId: state.deviceProfileId,
      buildPlateSelections: state.buildPlateSelections,
    })),
  );
  const resolved = resolveLocalBambuDevice(
    device.printerModel,
    device.nozzleSize,
    device.buildPlateId,
    device.buildPlateSelections,
  );

  // Normalise persisted hybrid settings to a valid BambuStudio combination.
  // The effect is a no-op once the stored selection already resolves cleanly.
  useEffect(() => {
    const next = resolveLocalBambuDevice(
      device.printerModel,
      device.nozzleSize,
      device.buildPlateId,
      device.buildPlateSelections,
    );
    if (next) applyResolvedDevice(next);
  }, [device]);

  const applyChange = (changes: {
    printerModel?: string;
    nozzleSize?: NozzleSize;
    buildPlateId?: string;
  }) => {
    const current = useSettingsStore.getState();
    const next = resolveLocalBambuDevice(
      changes.printerModel ?? current.printerModel,
      changes.nozzleSize ?? current.nozzleSize,
      changes.buildPlateId ?? current.buildPlateId,
      current.buildPlateSelections,
    );
    if (next) applyResolvedDevice(next);
  };

  const machine = resolved?.machine ?? null;
  const selectedPrinter = resolved?.printerModel ?? device.printerModel;
  const selectedNozzle = resolved?.nozzleSize ?? device.nozzleSize;
  const selectedPlate = resolved?.buildPlateId ?? device.buildPlateId;

  return (
    <section
      data-testid="local-device-picker"
      aria-label={t("local_device_title")}
      className="flex flex-col gap-3 rounded-[10px] bg-[var(--surface-well)] p-3"
    >
      <div className="flex items-center justify-between gap-2">
        <h4 className="text-xs font-semibold text-slate-800 dark:text-slate-100">
          {t("local_device_title")}
        </h4>
        <span className="rounded-full bg-[var(--surface-panel-strong)] px-2 py-0.5 text-[10px] font-medium text-slate-500 dark:text-slate-400">
          {t("local_device_slicer")}
        </span>
      </div>

      <div data-testid="local-device-printer">
        <Dropdown
          label={t("local_device_printer")}
          value={selectedPrinter}
          options={bambuMachineOptions()}
          onChange={(value) => applyChange({ printerModel: value })}
        />
      </div>
      <div data-testid="local-device-nozzle">
        <Dropdown
          label={t("local_device_nozzle")}
          value={selectedNozzle}
          options={bambuNozzleOptions(machine)}
          onChange={(value) =>
            applyChange({ nozzleSize: value as NozzleSize })
          }
          disabled={!machine}
        />
      </div>
      <div data-testid="local-device-plate">
        <Dropdown
          label={t("local_device_build_plate")}
          value={selectedPlate}
          options={bambuBuildPlateOptions(machine, lang)}
          onChange={(value) => applyChange({ buildPlateId: value })}
          disabled={!machine}
        />
      </div>

      {machine && (
        <p className="text-[11px] leading-4 text-slate-500 dark:text-slate-400">
          {t("local_device_bed").replace(
            "{size}",
            `${machine.bedWidthMm} × ${machine.bedDepthMm} × ${machine.bedHeightMm}`,
          )}
        </p>
      )}
      <p className="text-[11px] leading-4 text-slate-500 dark:text-slate-400">
        {t("local_device_note")}
      </p>
      {machine?.id === "bambu-a1-mini" && (
        <p
          data-testid="local-device-a1-mini-note"
          className="text-[11px] leading-4 text-amber-700 dark:text-amber-300"
        >
          {t("local_device_a1_mini_ams")}
        </p>
      )}
    </section>
  );
}
