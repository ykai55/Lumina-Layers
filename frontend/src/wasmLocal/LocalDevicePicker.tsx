import { useEffect } from "react";
import { useShallow } from "zustand/react/shallow";
import Dropdown from "../components/ui/Dropdown";
import { useI18n } from "../i18n/context";
import {
  useSettingsStore,
  type NozzleSize,
} from "../stores/settingsStore";
import { applyLocalDevice } from "./localDeviceSettings";
import {
  LOCAL_SLICERS,
  localBuildPlateOptions,
  localMachineOptions,
  localNozzleOptions,
  localSlicerId,
  resolveLocalDevice,
  type LocalSlicerId,
} from "./localDevices";

/**
 * Compact device panel for the local-only action bar. It reads the bundled
 * BambuStudio table and the OrcaSlicer registry subset, and never calls
 * `/api/system`.
 */
export default function LocalDevicePicker() {
  const { t, lang } = useI18n();
  const device = useSettingsStore(
    useShallow((state) => ({
      printerModel: state.printerModel,
      slicerSoftware: state.slicerSoftware,
      nozzleSize: state.nozzleSize,
      buildPlateId: state.buildPlateId,
      deviceProfileId: state.deviceProfileId,
      buildPlateSelections: state.buildPlateSelections,
    })),
  );
  const resolved = resolveLocalDevice(
    device.slicerSoftware,
    device.printerModel,
    device.nozzleSize,
    device.buildPlateId,
    device.buildPlateSelections,
  );

  // Normalise persisted hybrid settings to a supported local combination.
  // The effect is a no-op once the stored selection already resolves cleanly.
  useEffect(() => {
    const next = resolveLocalDevice(
      device.slicerSoftware,
      device.printerModel,
      device.nozzleSize,
      device.buildPlateId,
      device.buildPlateSelections,
    );
    if (next) applyLocalDevice(next);
  }, [device]);

  const applyChange = (changes: {
    slicerSoftware?: LocalSlicerId;
    printerModel?: string;
    nozzleSize?: NozzleSize;
    buildPlateId?: string;
  }) => {
    const current = useSettingsStore.getState();
    const next = resolveLocalDevice(
      changes.slicerSoftware ?? current.slicerSoftware,
      changes.printerModel ?? current.printerModel,
      changes.nozzleSize ?? current.nozzleSize,
      changes.buildPlateId ?? current.buildPlateId,
      current.buildPlateSelections,
    );
    if (next) applyLocalDevice(next);
  };

  const machine = resolved?.machine ?? null;
  const slicerId =
    resolved?.slicerId ?? localSlicerId(device.slicerSoftware) ?? "BambuStudio";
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

      <div data-testid="local-device-slicer">
        <Dropdown
          label={t("local_device_slicer")}
          value={slicerId}
          options={LOCAL_SLICERS.map((slicer) => ({
            label: slicer.label,
            value: slicer.id,
          }))}
          onChange={(value) =>
            applyChange({ slicerSoftware: value as LocalSlicerId })
          }
        />
      </div>
      <div data-testid="local-device-printer">
        <Dropdown
          label={t("local_device_printer")}
          value={selectedPrinter}
          options={localMachineOptions(slicerId)}
          onChange={(value) => applyChange({ printerModel: value })}
        />
      </div>
      <div data-testid="local-device-nozzle">
        <Dropdown
          label={t("local_device_nozzle")}
          value={selectedNozzle}
          options={localNozzleOptions(machine)}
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
          options={localBuildPlateOptions(slicerId, machine, lang)}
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
