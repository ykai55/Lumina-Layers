/*
 * Canonical converter project payload reader.
 *
 * Project archives store the converter document as a workflow payload. Both
 * the project workspace (which restores backend sessions) and the browser-local
 * `.lum` reader validate that payload here, so schema, resource references and
 * stored settings cannot drift between the two paths.
 */

import type { NativeBrandGroup } from "../api/types";
import type { ConverterRecipe } from "../recipe/types";
import { PROJECT_SETTING_KEYS, type ProjectConverterSettings } from "../stores/converter/project";
import type { ConverterState } from "../stores/converter/types";
import { DEFAULT_SETTINGS } from "../stores/settingsStore";
import { legacyConverterPayload } from "./converterLegacyPayload";
import type { ProjectSnapshot, WorkflowDocument } from "./types";

export const CONVERTER_PROJECT_KIND = "converter";
export const CONVERTER_PROJECT_SCHEMA = 2;

export interface ConverterPayload {
  recipe: ConverterRecipe;
  settings: ProjectConverterSettings;
  files: { primary: string | null; original: string | null; heightmap: string | null; editor: string | null; lut: string | null; materials: string | null; model: string | null; template: string | null; batch: string[] };
  model: { enabled: boolean; faceIndex: number | null; rotation: ConverterState["modelSurfaceModelRotation"]; placement: ConverterState["modelSurfacePlacement"] };
  nativeBrand: NativeBrandGroup | null;
  editor: { hadPreview: boolean; batchMode: boolean; enableCrop: boolean; brushSizePx: number; colorRangeTolerance: number; preferredSizeAxis: "width" | "height"; selectionTool: ConverterState["selectionTool"] };
  workshopSource: ConverterState["workshopSource"];
}

export function isSupportedConverterDocument(document: WorkflowDocument): boolean {
  return document.kind === CONVERTER_PROJECT_KIND && [1, CONVERTER_PROJECT_SCHEMA].includes(document.schemaVersion);
}

export function converterDocumentOf(snapshot: ProjectSnapshot): WorkflowDocument {
  const document = Object.values(snapshot.documents).find(
    (item) => item.kind === CONVERTER_PROJECT_KIND,
  );
  if (!document) throw new Error("Converter document is missing");
  return document;
}

/** Validate and read the converter document from a parsed project snapshot. */
export function readConverterPayload(snapshot: ProjectSnapshot): ConverterPayload {
  return readConverterDocumentPayload(converterDocumentOf(snapshot));
}

/** Validate and read a converter workflow document. */
export function readConverterDocumentPayload(
  document: WorkflowDocument,
): ConverterPayload {
  if (!isSupportedConverterDocument(document)) {
    throw new Error("Unsupported converter project version");
  }
  const value = document.schemaVersion === 1
    ? legacyConverterPayload(document)
    : document.payload as unknown as ConverterPayload;
  if (!value.recipe || !value.files || !value.model || !value.editor || !value.settings || !Array.isArray(value.files.batch)) {
    throw new Error("Converter project is incomplete");
  }
  for (const ref of [...Object.values(value.files).filter((ref) => !Array.isArray(ref)), ...value.files.batch]) {
    if (ref !== null && (typeof ref !== "string" || !document.resourceRefs.includes(ref))) throw new Error("Invalid converter resource reference");
  }
  for (const key of PROJECT_SETTING_KEYS) {
    const actual = value.settings[key];
    const expected = DEFAULT_SETTINGS[key];
    if (key === "custom3mfTemplateId" && (actual === null || typeof actual === "string")) continue;
    if (typeof actual !== typeof expected || (typeof actual === "number" && !Number.isFinite(actual))) throw new Error(`Invalid project setting: ${key}`);
  }
  if (!["0.2", "0.25", "0.4"].includes(value.settings.nozzleSize)) throw new Error("Invalid project nozzle size");
  for (const number of [...Object.values(value.model.rotation), ...Object.values(value.model.placement).filter((v) => typeof v === "number")]) {
    if (typeof number !== "number" || !Number.isFinite(number)) throw new Error("Invalid model placement");
  }
  if (value.model.faceIndex !== null && (!Number.isSafeInteger(value.model.faceIndex) || value.model.faceIndex < 0)) throw new Error("Invalid model face");
  return value;
}
