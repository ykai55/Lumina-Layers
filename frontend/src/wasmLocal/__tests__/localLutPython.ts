import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { runPythonBridgeTest } from "./pythonBridge";

function decode(base64: unknown): Uint8Array | null {
  if (typeof base64 !== "string" || !base64) return null;
  return new Uint8Array(Buffer.from(base64, "base64"));
}

/**
 * Run the real Python LUT bridge for arbitrary bytes and return its raw
 * payload. The fixture runner only replaces the Pyodide worker transport; the
 * parsing and recipe reconstruction are the shared Python modules.
 */
export function runLutBridgeInPython(
  fileName: string,
  bytes: Uint8Array,
  requireRuntime: boolean,
): Promise<Record<string, unknown>> {
  const directory = mkdtempSync(path.join(tmpdir(), "lumina-lut-bridge-"));
  const filePath = path.join(directory, path.basename(fileName));
  writeFileSync(filePath, bytes);
  try {
    const raw = runPythonBridgeTest(`
import base64, json
from local_lut_bridge import load_local_lut

result = load_local_lut(
    ${JSON.stringify(filePath)},
    require_runtime=${requireRuntime ? "True" : "False"},
)
rgb = result.pop("_rgb", None)
stacks = result.pop("_stacks", None)
result["rgb"] = base64.b64encode(rgb.tobytes()).decode("ascii") if rgb is not None else None
result["stacks"] = base64.b64encode(stacks.astype("<i4").tobytes()).decode("ascii") if stacks is not None else None
print(json.dumps(result))
`);
    const record = raw as Record<string, unknown>;
    const rgb = decode(record.rgb);
    const stackBytes = decode(record.stacks);
    delete record.rgb;
    delete record.stacks;
    return Promise.resolve({
      ...record,
      rgb,
      stacks: stackBytes
        ? new Int32Array(
            stackBytes.buffer,
            stackBytes.byteOffset,
            stackBytes.byteLength / Int32Array.BYTES_PER_ELEMENT,
          )
        : null,
    });
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}
