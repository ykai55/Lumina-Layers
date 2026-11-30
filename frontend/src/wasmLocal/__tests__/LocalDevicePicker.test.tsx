import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it } from "vitest";

import { translations } from "../../i18n/translations";
import {
  DEFAULT_STATE,
  useConverterStore,
} from "../../stores/converter";
import {
  DEFAULT_SETTINGS,
  useSettingsStore,
} from "../../stores/settingsStore";
import LocalDevicePicker from "../LocalDevicePicker";
import { inspectLocalWasm } from "../prepareLocalExport";

const zh = (key: keyof typeof translations): string => translations[key].zh;

function combobox(key: keyof typeof translations): HTMLElement {
  return screen.getByRole("combobox", { name: zh(key) });
}

async function choose(
  key: keyof typeof translations,
  optionName: string,
): Promise<void> {
  fireEvent.click(combobox(key));
  fireEvent.click(await screen.findByRole("option", { name: optionName }));
}

function currentPlan() {
  return inspectLocalWasm(
    useConverterStore.getState(),
    useSettingsStore.getState(),
  );
}

describe("LocalDevicePicker", () => {
  beforeEach(() => {
    useSettingsStore.setState({
      ...DEFAULT_SETTINGS,
      language: "zh",
      theme: "light",
    });
    useConverterStore.setState({ ...DEFAULT_STATE });
  });

  it("normalises a persisted empty plate to the default BambuStudio device", async () => {
    render(<LocalDevicePicker />);

    await waitFor(() => {
      const settings = useSettingsStore.getState();
      expect(settings.printerModel).toBe("bambu-h2d");
      expect(settings.nozzleSize).toBe("0.4");
      expect(settings.buildPlateId).toBe("textured-pei-plate");
      expect(settings.deviceProfileId).toBe(
        "BambuStudio:bbl:bambu-lab-h2d:0.4",
      );
    });
    expect(screen.getByTestId("local-device-picker")).toBeInTheDocument();
  });

  it("canonicalises a valid legacy printer id without dropping the device profile", async () => {
    useSettingsStore.setState({
      ...DEFAULT_SETTINGS,
      printerModel: "bambu-lab-h2d",
      nozzleSize: "0.4",
      buildPlateId: "textured-pei-plate",
      deviceProfileId: "BambuStudio:bbl:bambu-lab-h2d:0.4",
    });
    render(<LocalDevicePicker />);

    await waitFor(() =>
      expect(useSettingsStore.getState().printerModel).toBe("bambu-h2d"),
    );
    expect(useSettingsStore.getState().deviceProfileId).toBe(
      "BambuStudio:bbl:bambu-lab-h2d:0.4",
    );
    expect(currentPlan().machineUid).toBe("bambu-lab:h2d");
  });

  it("switches the local target to OrcaSlicer device ids", async () => {
    render(<LocalDevicePicker />);
    await waitFor(() =>
      expect(useSettingsStore.getState().deviceProfileId).toBe(
        "BambuStudio:bbl:bambu-lab-h2d:0.4",
      ),
    );

    await choose("local_device_slicer", "OrcaSlicer");
    await waitFor(() =>
      expect(useSettingsStore.getState().slicerSoftware).toBe("OrcaSlicer"),
    );
    expect(useSettingsStore.getState().deviceProfileId).toBe(
      "OrcaSlicer:bbl:bambu-lab-h2d:0.4",
    );
    expect(currentPlan().slicerId).toBe("OrcaSlicer");
    expect(currentPlan().deviceProfileId).toBe(
      "OrcaSlicer:bbl:bambu-lab-h2d:0.4",
    );
  });

  it("updates the settings and local plan when printer, nozzle and plate change", async () => {
    render(<LocalDevicePicker />);
    await waitFor(() =>
      expect(useSettingsStore.getState().buildPlateId).toBe(
        "textured-pei-plate",
      ),
    );

    await choose("local_device_printer", "Bambu Lab A1 mini");
    await waitFor(() =>
      expect(useSettingsStore.getState().printerModel).toBe(
        "bambu-a1-mini",
      ),
    );
    expect(useSettingsStore.getState().deviceProfileId).toBe(
      "BambuStudio:bbl:bambu-lab-a1-mini:0.4",
    );
    expect(currentPlan().machineUid).toBe("bambu-lab:a1-mini");
    expect(screen.getByTestId("local-device-a1-mini-note")).toBeInTheDocument();

    await choose("local_device_nozzle", "0.2 mm");
    await waitFor(() =>
      expect(useSettingsStore.getState().nozzleSize).toBe("0.2"),
    );
    expect(useSettingsStore.getState().deviceProfileId).toBe(
      "BambuStudio:bbl:bambu-lab-a1-mini:0.2",
    );
    expect(currentPlan().nozzleUid).toBe("nozzle:0.2mm");

    await choose(
      "local_device_build_plate",
      "光面PEI打印板 / 高温打印板",
    );
    await waitFor(() =>
      expect(useSettingsStore.getState().buildPlateId).toBe(
        "smooth-pei-plate",
      ),
    );
    expect(
      useSettingsStore.getState().buildPlateSelections[
        "BambuStudio:bbl:bambu-lab-a1-mini"
      ],
    ).toBe("smooth-pei-plate");
    expect(currentPlan().buildPlateUid).toBe("plate:smooth-pei");
  });

  it("replaces a plate that the new printer does not support", async () => {
    render(<LocalDevicePicker />);
    await waitFor(() =>
      expect(useSettingsStore.getState().buildPlateId).toBe(
        "textured-pei-plate",
      ),
    );

    await choose("local_device_printer", "Bambu Lab A1 mini");
    await waitFor(() =>
      expect(useSettingsStore.getState().printerModel).toBe(
        "bambu-a1-mini",
      ),
    );
    await choose(
      "local_device_build_plate",
      "光面PEI打印板 / 高温打印板",
    );
    await waitFor(() =>
      expect(useSettingsStore.getState().buildPlateId).toBe(
        "smooth-pei-plate",
      ),
    );

    // H2C does not support the smooth PEI plate.
    await choose("local_device_printer", "Bambu Lab H2C");
    await waitFor(() =>
      expect(useSettingsStore.getState().printerModel).toBe("bambu-h2c"),
    );
    expect(useSettingsStore.getState().buildPlateId).toBe(
      "textured-pei-plate",
    );
    expect(useSettingsStore.getState().deviceProfileId).toBe(
      "BambuStudio:bbl:bambu-lab-h2c:0.4",
    );
    expect(currentPlan().machineUid).toBe("bambu-lab:h2c");
    expect(currentPlan().buildPlateUid).toBe("plate:textured-pei");
  });
});
