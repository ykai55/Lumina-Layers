import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { runPythonBridgeTest } from "./pythonBridge";

export interface PythonTemplateImport {
  metadata: Record<string, unknown>;
  settings: Record<string, unknown>;
}

/**
 * Run the real Pyodide template bridge in CPython. Only the worker transport
 * is replaced; archive parsing and FatCat metadata extraction stay shared.
 */
export function runTemplateImportInPython(
  fileName: string,
  bytes: Uint8Array,
  name: string,
  slicerHint: string | null,
): Promise<PythonTemplateImport> {
  const directory = mkdtempSync(path.join(tmpdir(), "lumina-template-bridge-"));
  const filePath = path.join(directory, path.basename(fileName));
  writeFileSync(filePath, bytes);
  try {
    const raw = runPythonBridgeTest(`
import json
from local_template import import_template

print(import_template(
    ${JSON.stringify(filePath)},
    ${JSON.stringify(name)},
    ${slicerHint ? JSON.stringify(slicerHint) : "None"},
))
`);
    return Promise.resolve(raw as PythonTemplateImport);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}
