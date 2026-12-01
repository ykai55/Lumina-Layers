#!/usr/bin/env node
/*
 * Load the built lumina_svg_core Pyodide wheel in the real Pyodide runtime and
 * run its public API on a small SVG.
 *
 * Usage:
 *   LUMINA_SVG_WASM_WHEEL=/path/to/lumina_svg_core-0.3.0-*.whl \
 *     node scripts/check_lumina_svg_wasm.cjs
 *
 * LUMINA_PYODIDE_DIR overrides the vendored Pyodide 0.28.0 directory.
 * The loader is CommonJS because Pyodide 0.28's Node loader needs a real
 * require/__dirname while it evaluates pyodide.asm.js.
 */
"use strict";

const { createRequire } = require("node:module");
const path = require("node:path");

const ROOT = path.resolve(__dirname, "..");
const PYODIDE_DIR = path.resolve(
  process.env.LUMINA_PYODIDE_DIR ||
    path.join(ROOT, "frontend/public/wasm-local/offline-runtime/vendor/pyodide/v0.28.0"),
);
const WHEEL = process.env.LUMINA_SVG_WASM_WHEEL;
if (!WHEEL) {
  console.error(
    "LUMINA_SVG_WASM_WHEEL is required\n" +
      "  LUMINA_SVG_WASM_WHEEL=/path/to/lumina_svg_core-0.3.0-*.whl node scripts/check_lumina_svg_wasm.cjs",
  );
  process.exit(2);
}

const pyodideEntry = path.join(PYODIDE_DIR, "pyodide.js");
globalThis.require = createRequire(pyodideEntry);
globalThis.__dirname = PYODIDE_DIR;
globalThis.module = { exports: {} };
require(pyodideEntry);
const loadPyodide = globalThis.loadPyodide;

const PYTHON = String.raw`
import json
import numpy as np
import lumina_svg_core as core

svg = '''<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 80">
  <rect x="5" y="5" width="60" height="50" fill="#cc2222"/>
  <rect x="35" y="25" width="60" height="50" fill="#22aa44" opacity="0.6"/>
  <circle cx="50" cy="40" r="10" fill="#2244cc"/>
</svg>'''
result = core.analyze_svg_svg(svg, 50.0, 0.02, True)
projected = core.project_regions_to_grid(
    [[np.array([[0.0, 0.0], [10.0, 0.0], [10.0, 10.0], [0.0, 10.0]], dtype=np.float64)]],
    10.0,
)
canonical = core.canonicalize_grid_regions(
    [[np.array([[0, 0], [10, 0], [10, 10], [0, 10]], dtype=np.int64)]]
)
from lumina_svg_core import _lumina_svg_compensation as compensation
holes, coverage = compensation.find_holes_mm(
    [np.array([[0.0, 0.0], [20.0, 0.0], [20.0, 20.0], [0.0, 20.0]], dtype=np.float64),
     np.array([[8.0, 8.0], [8.0, 12.0], [12.0, 12.0], [12.0, 8.0]], dtype=np.float64)],
    1.0,
    1.0,
)
payload = {
    "version": core.__version__,
    "module": core._lumina_svg_core.__file__,
    "result_schema": core.RESULT_SCHEMA_VERSION,
    "status": result.status,
    "schema_version": result.schema_version,
    "bbox": list(result.bbox),
    "input_paint_count": result.input_paint_count,
    "raw_geometry_count": result.raw.geometry_count,
    "visible_geometry_count": result.visible.geometry_count,
    "coordinates_dtype": str(result.raw.coordinates.dtype),
    "coordinates_readonly": bool(not result.raw.coordinates.flags.writeable),
    "projected_regions": len(projected),
    "canonical_regions": len(canonical),
    "compensation_coverage": len(coverage),
}
assert payload["status"] == "supported", payload
assert payload["schema_version"] == 4, payload
assert payload["input_paint_count"] >= 3, payload
assert payload["raw_geometry_count"] >= 3, payload
assert payload["visible_geometry_count"] >= 3, payload
assert payload["projected_regions"] == 1, payload
assert payload["canonical_regions"] == 1, payload
assert payload["compensation_coverage"] >= 1, payload
print(json.dumps(payload, sort_keys=True))
`;

(async () => {
  const pyodide = await loadPyodide({ indexURL: PYODIDE_DIR });
  await pyodide.loadPackage(["numpy"]);
  await pyodide.loadPackage([path.resolve(WHEEL)]);
  const output = await pyodide.runPythonAsync(PYTHON);
  console.log(String(output));
})().catch((error) => {
  console.error(error?.stack || String(error));
  process.exit(1);
});
