import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { I18nProvider } from "../i18n/context";
import { translations } from "../i18n/translations";
import { DEFAULT_SETTINGS, useSettingsStore } from "../stores/settingsStore";
import * as systemApi from "../api/system";
import * as localTemplates from "../wasmLocal/localTemplateStorage";
import Custom3mfTemplateSettings from "../components/settings/Custom3mfTemplateSettings";

vi.unmock("../i18n/context");
vi.mock("../wasmLocal/localMode", () => ({ LOCAL_ONLY: true }));
vi.mock("../api/system", async (importOriginal) => ({
  ...await importOriginal<typeof import("../api/system")>(),
  getCustom3mfTemplates: vi.fn(),
  saveSettings: vi.fn(),
}));
vi.mock("../wasmLocal/localTemplateStorage", async (importOriginal) => ({
  ...await importOriginal<typeof import("../wasmLocal/localTemplateStorage")>(),
  listLocal3mfTemplates: vi.fn(),
  importLocal3mfTemplateFile: vi.fn(),
  deleteLocal3mfTemplate: vi.fn(),
}));

const template: localTemplates.Local3mfTemplateEntry = {
  id: "local-template-1",
  name: "Local project template",
  printer_model: "Bambu Lab A1 mini",
  slicer: "BambuStudio",
  nozzle_diameter: ["0.2"],
  filament_count: 8,
  source_slicer: "BambuStudio",
  source_version: "02.08.02.61",
  fileName: "template.3mf",
  importedAt: "2026-11-30T00:00:00.000Z",
  settings: { printer_settings_id: "Bambu Lab A1 mini 0.2 nozzle" },
};

function renderSettings() {
  return render(
    <I18nProvider>
      <Custom3mfTemplateSettings />
    </I18nProvider>,
  );
}

describe("browser-local 3MF template settings", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    useSettingsStore.setState({ ...DEFAULT_SETTINGS, language: "zh" });
    vi.mocked(localTemplates.listLocal3mfTemplates).mockResolvedValue([template]);
    vi.mocked(systemApi.getCustom3mfTemplates).mockResolvedValue([]);
  });

  it("lists and selects the browser-local template without an API call", async () => {
    renderSettings();
    const picker = screen.getByRole("combobox");
    await waitFor(() => expect(picker).toBeEnabled());

    fireEvent.click(picker);
    fireEvent.click(screen.getByRole("option", { name: template.name }));

    expect(useSettingsStore.getState().custom3mfTemplateId).toBe(template.id);
    expect(await screen.findByRole("status")).toHaveTextContent(
      translations["settings.template_active_scope_hint"].zh,
    );
    expect(screen.getByText(/Bambu Lab A1 mini · BambuStudio · 0.2 mm/)).toBeInTheDocument();
    expect(systemApi.getCustom3mfTemplates).not.toHaveBeenCalled();
    expect(systemApi.saveSettings).not.toHaveBeenCalled();
  });

  it("imports through the local library and selects the new template", async () => {
    renderSettings();
    const picker = screen.getByRole("combobox");
    await waitFor(() => expect(picker).toBeEnabled());
    const fileInput = screen.getByLabelText(translations["settings.template_file"].zh);
    const imported = {
      ...template,
      id: "local-template-2",
      name: "Imported locally",
    };
    vi.mocked(localTemplates.importLocal3mfTemplateFile).mockResolvedValue(imported);

    fireEvent.change(fileInput, {
      target: { files: [new File([new Uint8Array([1])], "imported.3mf")] },
    });
    fireEvent.click(
      screen.getByRole("button", { name: translations["settings.template_import"].zh }),
    );

    await waitFor(() =>
      expect(localTemplates.importLocal3mfTemplateFile).toHaveBeenCalledWith(
        expect.any(File),
        "",
        "BambuStudio",
      ),
    );
    expect(useSettingsStore.getState().custom3mfTemplateId).toBe(imported.id);
    expect(screen.getByText(imported.name)).toBeInTheDocument();
    expect(systemApi.saveSettings).not.toHaveBeenCalled();
  });

  it("deletes from the local library and clears the selection", async () => {
    useSettingsStore.setState({ custom3mfTemplateId: template.id });
    vi.mocked(localTemplates.deleteLocal3mfTemplate).mockResolvedValue(undefined);
    renderSettings();
    await waitFor(() =>
      expect(screen.getByRole("button", { name: translations["settings.template_delete"].zh })).toBeInTheDocument(),
    );

    fireEvent.click(
      screen.getByRole("button", { name: translations["settings.template_delete"].zh }),
    );

    await waitFor(() =>
      expect(localTemplates.deleteLocal3mfTemplate).toHaveBeenCalledWith(template.id),
    );
    expect(useSettingsStore.getState().custom3mfTemplateId).toBeNull();
    expect(screen.queryByText(template.name)).not.toBeInTheDocument();
  });
});
