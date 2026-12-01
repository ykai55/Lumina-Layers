import { zipSync } from "fflate";
import { listGradientCardMaterials } from "../api/extractor";
import type { ConverterState } from "../stores/converter/types";

export interface LocalMaterialArchive {
  bytes: Uint8Array;
  filename: string;
  materialTypes: string[];
}

/**
 * Build the material ZIP used by both the local 3MF and `.lum` exporters.
 * It reads the same saved-material JSON files the material picker exposes,
 * keeping both browser-local paths independent of the backend library export.
 */
export async function buildSelectedMaterialArchive(
  state: ConverterState,
): Promise<LocalMaterialArchive> {
  const response = await listGradientCardMaterials({ includeFileUrls: true });
  const byDirectory = new Map(
    (response.materials ?? []).map((item) => [item.directory_name, item]),
  );
  const directories = [...state.selectedMaterialDirNames];
  const materialTypes: string[] = new Array(directories.length).fill("");
  const entries: Record<string, Uint8Array> = {};
  await Promise.all(
    directories.map(async (directory, index) => {
      const item = byDirectory.get(directory);
      if (!item?.material_file_url || !item.stage_a_params_url) {
        throw new Error("local_wasm_issue_material_missing");
      }
      materialTypes[index] = item.material_type || "";
      const [materialResponse, stageResponse] = await Promise.all([
        fetch(item.material_file_url),
        fetch(item.stage_a_params_url),
      ]);
      if (!materialResponse.ok || !stageResponse.ok) {
        throw new Error("local_wasm_issue_material_fetch_failed");
      }
      entries[`materials/${directory}/material.json`] = new Uint8Array(
        await materialResponse.arrayBuffer(),
      );
      entries[`materials/${directory}/stage_A_parameters.json`] = new Uint8Array(
        await stageResponse.arrayBuffer(),
      );
    }),
  );
  const exportedAt = new Date().toISOString();
  const encoder = new TextEncoder();
  entries["lumina_material_export.json"] = encoder.encode(
    JSON.stringify(
      {
        schema_version: "1.0",
        kind: "lumina_material_export",
        exported_at: exportedAt,
        directory_names: directories,
        material_count: directories.length,
      },
      null,
      2,
    ),
  );
  entries["lumina_material_bundle.json"] = encoder.encode(
    JSON.stringify(
      {
        schema_version: "1.0",
        kind: "lumina_material_bundle",
        exported_at: exportedAt,
        material_count: directories.length,
        packages: [],
      },
      null,
      2,
    ),
  );
  return {
    bytes: zipSync(entries, { level: 6 }),
    filename: `lumina_materials_${directories.length}.zip`,
    materialTypes,
  };
}
