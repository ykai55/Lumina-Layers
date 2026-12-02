import { strFromU8, unzipSync } from "fflate";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { ConverterState } from "../../stores/converter/types";
import { buildSelectedMaterialArchive } from "../localMaterials";

const listGradientCardMaterials = vi.hoisted(() => vi.fn());
vi.mock("../../api/extractor", () => ({ listGradientCardMaterials }));

function materialResponse(bytes: number[]) {
  return new Response(new Uint8Array(bytes), { status: 200 });
}

describe("local material archive", () => {
  beforeEach(() => {
    listGradientCardMaterials.mockReset();
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string) =>
        materialResponse(url.includes("stage-a") ? [9] : [8]),
      ),
    );
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("writes an export manifest without an empty bundle manifest", async () => {
    listGradientCardMaterials.mockResolvedValue({
      materials: [
        {
          directory_name: "Brand/white",
          material_type: "PLA",
          material_file_url: "blob:material",
          stage_a_params_url: "blob:stage-a",
        },
      ],
    });

    const archive = await buildSelectedMaterialArchive({
      selectedMaterialDirNames: ["Brand/white"],
    } as ConverterState);

    const entries = unzipSync(archive.bytes);
    expect(entries["lumina_material_bundle.json"]).toBeUndefined();
    const manifest = JSON.parse(strFromU8(entries["lumina_material_export.json"]));
    expect(manifest.kind).toBe("lumina_material_export");
    expect(manifest.directory_names).toEqual(["Brand/white"]);
    expect(Array.from(entries["materials/Brand/white/material.json"])).toEqual([8]);
    expect(Array.from(entries["materials/Brand/white/stage_A_parameters.json"])).toEqual([9]);
    expect(archive.materialTypes).toEqual(["PLA"]);
  });
});
