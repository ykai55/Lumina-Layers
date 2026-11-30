import "fake-indexeddb/auto";
import { readFileSync } from "node:fs";
import { basename } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  LOCAL_3MF_TEMPLATE_SCHEMA,
  buildLocal3mfTemplateAsset,
  clearLocal3mfTemplateLibrary,
  deleteLocal3mfTemplate,
  getLocal3mfTemplate,
  importLocal3mfTemplateFile,
  importLocal3mfTemplateSettings,
  listLocal3mfTemplates,
  parseLocal3mfTemplateAsset,
  setLocalTemplateImportRunnerForTests,
} from "../localTemplateStorage";
import { runTemplateImportInPython } from "./localTemplatePython";

function fixture(relative: string): { name: string; bytes: Uint8Array } {
  const path = fileURLToPath(new URL(relative, import.meta.url));
  return { name: basename(path), bytes: new Uint8Array(readFileSync(path)) };
}

const EIGHT_SLOT = fixture(
  "../../../../tests/fixtures/fatcat/bambu-a1mini-02-smooth-native-sliced.3mf",
);
const TWO_SLOT = fixture(
  "../../../../tests/fixtures/fatcat/bambu-p1s-02-user-tuned-native-template.3mf",
);

describe("local 3MF template storage", () => {
  beforeEach(async () => {
    setLocalTemplateImportRunnerForTests((fileName, name, bytes, slicerHint) =>
      runTemplateImportInPython(fileName, bytes, name, slicerHint),
    );
    await clearLocal3mfTemplateLibrary();
  });

  afterEach(async () => {
    setLocalTemplateImportRunnerForTests(null);
    await clearLocal3mfTemplateLibrary();
  });

  it("parses a project 3MF through the shared Python parser and lists it", async () => {
    const fetchSpy = vi.spyOn(globalThis, "fetch");
    const entry = await importLocal3mfTemplateFile(
      new File([EIGHT_SLOT.bytes], EIGHT_SLOT.name),
      "A1 mini tuned",
      "BambuStudio",
    );

    expect(fetchSpy).not.toHaveBeenCalled();
    expect(entry).toMatchObject({
      name: "A1 mini tuned",
      printer_model: "Bambu Lab A1 mini",
      slicer: "BambuStudio",
      nozzle_diameter: ["0.2"],
      filament_count: 8,
      source_slicer: "BambuStudio",
      source_version: "02.08.02.61",
    });
    expect(entry.settings.nozzle_temperature).toBeDefined();
    expect(entry.settings.printer_settings_id).toBe("Bambu Lab A1 mini 0.2 nozzle");

    const listed = await listLocal3mfTemplates();
    expect(listed).toEqual([entry]);
    expect(await getLocal3mfTemplate(entry.id)).toEqual(entry);
  });

  it("keeps imported templates independent and deletes one by id", async () => {
    const first = await importLocal3mfTemplateFile(
      new File([TWO_SLOT.bytes], TWO_SLOT.name),
      "Two slots",
      "BambuStudio",
    );
    await new Promise((resolve) => setTimeout(resolve, 2));
    const second = await importLocal3mfTemplateFile(
      new File([EIGHT_SLOT.bytes], EIGHT_SLOT.name),
      "Eight slots",
      "BambuStudio",
    );

    expect((await listLocal3mfTemplates()).map((item) => item.id)).toEqual([
      second.id,
      first.id,
    ]);
    await deleteLocal3mfTemplate(first.id);
    expect(await listLocal3mfTemplates()).toEqual([second]);
    expect(await getLocal3mfTemplate(first.id)).toBeNull();
  });

  it("imports backend-style settings without a 3MF archive", async () => {
    const settings = {
      _lumina_template_slicer: "OrcaSlicer",
      printer_settings_id: "Bambu Lab A1 mini 0.4 nozzle",
      nozzle_diameter: ["0.4"],
      filament_settings_id: ["PLA", "PETG"],
      filament_colour: ["#FFFFFF", "#000000"],
      outer_wall_speed: "47",
    };
    const entry = await importLocal3mfTemplateSettings(
      settings,
      null,
      "Restored template",
      "3mf-template.json",
    );

    expect(entry).toMatchObject({
      name: "Restored template",
      slicer: "OrcaSlicer",
      printer_model: "Bambu Lab A1 mini 0.4 nozzle",
      nozzle_diameter: ["0.4"],
      filament_count: 2,
    });
    expect(entry.settings).toEqual(settings);
  });

  it("round-trips the self-describing .lum template asset", async () => {
    const entry = await importLocal3mfTemplateFile(
      new File([EIGHT_SLOT.bytes], EIGHT_SLOT.name),
      "Project template",
      "BambuStudio",
    );
    const asset = buildLocal3mfTemplateAsset(entry);
    expect(asset.schema).toBe(LOCAL_3MF_TEMPLATE_SCHEMA);
    expect(parseLocal3mfTemplateAsset(asset)).toEqual({
      metadata: asset.metadata,
      settings: entry.settings,
    });

    const restored = await importLocal3mfTemplateSettings(
      asset.settings,
      asset.metadata,
      "Ignored fallback",
    );
    expect(restored.id).toBe(entry.id);
    expect(restored.name).toBe(entry.name);
    expect(restored.settings).toEqual(entry.settings);
  });

  it("rejects settings without a slicer identity", async () => {
    await expect(
      importLocal3mfTemplateSettings({ printer_settings_id: "X" }, null, "Broken"),
    ).rejects.toThrow(
      "Import a project 3MF containing printer and material settings, not a geometry-only 3MF",
    );
    expect(await listLocal3mfTemplates()).toEqual([]);
  });
});
