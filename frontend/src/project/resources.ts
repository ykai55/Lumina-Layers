import apiClient, { downloadResourceBlob } from "../api/client";
import { exportGradientCardMaterials } from "../api/extractor";
import { boundProjectResources } from "../stores/converter/project";
import { buildConversionSourceParams } from "../stores/converter/sources";
import type { ConverterState } from "../stores/converter/types";
import { LOCAL_ONLY } from "../wasmLocal/localMode";

async function localProjectTemplate(templateId: string): Promise<File | null> {
  const { buildLocal3mfTemplateAsset, getLocal3mfTemplate } = await import(
    "../wasmLocal/localTemplateStorage"
  );
  const entry = await getLocal3mfTemplate(templateId);
  if (!entry) return null;
  return new File(
    [JSON.stringify(buildLocal3mfTemplateAsset(entry))],
    "3mf-template.json",
    { type: "application/json" },
  );
}

async function localConverterLut(state: ConverterState): Promise<File | null> {
  const { resolveLocalBridgePreviewResources } = await import(
    "../wasmLocal/localBridgeResources"
  );
  return (await resolveLocalBridgePreviewResources(state)).lut;
}

/** Resolve one workflow LUT to the file stored in the project checkpoint. */
export async function resolveProjectLutSource(
  name: string,
  preferred?: File | null,
  headers?: Record<string, string>,
): Promise<File | null> {
  if (preferred) return preferred;
  if (LOCAL_ONLY) {
    const { readLocalProjectLut } = await import(
      "../wasmLocal/localBridgeResources"
    );
    const local = await readLocalProjectLut(name);
    if (local) return local;
  }
  const response = await apiClient.post<Blob>(
    "/lut/project-source",
    { source_kind: "legacy_single", lut_name: name },
    { headers, responseType: "blob" },
  );
  return new File([response.data], "source.lut.zip", {
    type: "application/zip",
  });
}

async function localMaterialArchive(state: ConverterState): Promise<File | null> {
  if (!state.selectedMaterialDirNames.length) return null;
  const { buildSelectedMaterialArchive } = await import(
    "../wasmLocal/localMaterials"
  );
  const archive = await buildSelectedMaterialArchive(state);
  return new File([archive.bytes], archive.filename, { type: "application/zip" });
}

export async function captureProjectTemplate(templateId: string | null): Promise<File | null> {
  if (!templateId) return null;
  if (LOCAL_ONLY) {
    const local = await localProjectTemplate(templateId);
    if (local) return local;
  }
  const response = await apiClient.get(`/projects/templates/${encodeURIComponent(templateId)}`);
  return new File([JSON.stringify(response.data)], "3mf-template.json", { type: "application/json" });
}

export async function restoreProjectTemplate(template: File) {
  const form = new FormData();
  form.append("template", template);
  const response = await apiClient.post<{ template_id: string; session_id: string }>("/projects/templates", form);
  if (!LOCAL_ONLY) return response.data;
  // The local template library is the settings owner in browser mode. Keep the
  // route's session for cleanup, but bind the project to a local template id so
  // a later save can read the same settings again after a reload.
  try {
    const { importLocal3mfTemplateSettings, parseLocal3mfTemplateAsset } = await import(
      "../wasmLocal/localTemplateStorage"
    );
    const envelope = parseLocal3mfTemplateAsset(JSON.parse(await template.text()));
    const entry = await importLocal3mfTemplateSettings(
      envelope.settings,
      envelope.metadata,
      template.name.replace(/\.[^.]+$/, "") || "Project template",
      template.name,
    );
    return { template_id: entry.id, session_id: response.data.session_id };
  } catch {
    return response.data;
  }
}

export async function captureConverterResources(state: ConverterState): Promise<{ lut: File | null; materials: File | null }> {
  const bound = boundProjectResources(state);
  if (state.source_version === "material") {
    if (bound.materials) return bound;
    if (!state.selectedMaterialDirNames.length) return { lut: null, materials: null };
    if (LOCAL_ONLY) {
      return { lut: null, materials: await localMaterialArchive(state) };
    }
    const exported = await exportGradientCardMaterials(state.selectedMaterialDirNames);
    const blob = await downloadResourceBlob(exported.download_url);
    return { lut: null, materials: new File([blob], "materials.zip", { type: "application/zip" }) };
  }
  if (bound.lut) return bound;
  if (LOCAL_ONLY) {
    const local = await localConverterLut(state);
    if (local) return { lut: local, materials: null };
  }
  const source = buildConversionSourceParams(state);
  if (!source || (source.source_kind === "legacy_single" && !source.lut_name)) return { lut: null, materials: null };
  const result = await apiClient.post<Blob>("/lut/project-source", source, { responseType: "blob", timeout: 60_000 });
  const filename = String(result.headers["x-project-filename"] ?? "source.npz");
  return { lut: new File([result.data], filename, { type: "application/octet-stream" }), materials: null };
}
