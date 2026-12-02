import { beforeEach, describe, expect, it, vi } from "vitest";import { converterSourceKey } from "../../stores/converter/project";
import type { ConverterState } from "../../stores/converter/types";
import { resolveLocalBridgePreviewResources } from "../localBridgeResources";

const getLocalLutFile = vi.hoisted(() => vi.fn());
const buildSelectedMaterialArchive = vi.hoisted(() => vi.fn());
vi.mock("../localLutStorage", () => ({ getLocalLutFile }));
vi.mock("../localMaterials", () => ({ buildSelectedMaterialArchive }));

beforeEach(() => {
  getLocalLutFile.mockReset();
  buildSelectedMaterialArchive.mockReset();
});

function state(overrides: Partial<ConverterState> = {}): ConverterState {
  return {
    source_version: "legacy",
    localLutId: "",
    lut_name: "Local four color",
    lut_names: ["Local four color"],
    projectSourceKey: null,
    projectLutFile: null,
    projectMaterialArchiveFile: null,
    selectedMaterialDirNames: [],
    ...overrides,
  } as ConverterState;
}

describe("local bridge preview resources", () => {
  it("reads the original IndexedDB bytes for a selected local LUT", async () => {
    getLocalLutFile.mockResolvedValue({
      entry: { id: "lut-1", fileName: "local-four.npz" },
      bytes: new Uint8Array([1, 2, 3, 4]).buffer,
    });
    const current = state({ localLutId: "lut-1" });

    const resources = await resolveLocalBridgePreviewResources(current);

    expect(getLocalLutFile).toHaveBeenCalledWith("lut-1");
    expect(resources.lut).toBeInstanceOf(File);
    expect(resources.lut?.name).toBe("local-four.npz");
    expect(Array.from(new Uint8Array(await resources.lut!.arrayBuffer()))).toEqual([
      1, 2, 3, 4,
    ]);
    expect(resources.materials).toBeNull();
  });

  it("keeps a project LUT and material archive bound to the same source", async () => {
    const current = state({
      projectLutFile: new File([new Uint8Array([9])], "project.npy"),
      projectMaterialArchiveFile: new File([new Uint8Array([8])], "materials.zip"),
    });
    current.projectSourceKey = converterSourceKey(current);

    const resources = await resolveLocalBridgePreviewResources(current);

    expect(resources.lut).toBe(current.projectLutFile);
    expect(resources.materials).toBe(current.projectMaterialArchiveFile);
    expect(getLocalLutFile).not.toHaveBeenCalled();
  });

  it("builds the selected material archive for the material source", async () => {
    buildSelectedMaterialArchive.mockResolvedValue({
      bytes: new Uint8Array([7, 8, 9]),
      filename: "lumina_materials_4.zip",
      materialTypes: ["PLA", "PLA", "PLA", "PLA"],
    });
    const current = state({
      source_version: "material",
      selectedMaterialDirNames: ["white", "red", "yellow", "blue"],
    });

    const resources = await resolveLocalBridgePreviewResources(current);

    expect(buildSelectedMaterialArchive).toHaveBeenCalledWith(current);
    expect(resources.lut).toBeNull();
    expect(resources.materials).toBeInstanceOf(File);
    expect(resources.materials?.name).toBe("lumina_materials_4.zip");
    expect(Array.from(new Uint8Array(await resources.materials!.arrayBuffer()))).toEqual([
      7, 8, 9,
    ]);
    expect(getLocalLutFile).not.toHaveBeenCalled();
  });

  it("leaves the raw local LUT out of preview staging", async () => {
    const resources = await resolveLocalBridgePreviewResources(
      state({ localLutId: "lut-1" }),
      { includeLocalLut: false },
    );

    expect(resources).toEqual({ lut: null, materials: null });
    expect(getLocalLutFile).not.toHaveBeenCalled();
  });

  it("keeps a bound material archive without rebuilding it", async () => {
    const archive = new File([new Uint8Array([8])], "bound-materials.zip");
    const current = state({
      source_version: "material",
      selectedMaterialDirNames: ["white", "red", "yellow", "blue"],
      projectMaterialArchiveFile: archive,
    });
    current.projectSourceKey = converterSourceKey(current);

    const resources = await resolveLocalBridgePreviewResources(current);

    expect(resources.materials).toBe(archive);
    expect(buildSelectedMaterialArchive).not.toHaveBeenCalled();
  });
});
