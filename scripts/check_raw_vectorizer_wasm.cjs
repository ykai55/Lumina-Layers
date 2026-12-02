"use strict";

/*
 * Smoke-test the vendored rawpy and neroued_vectorizer Pyodide wheels.
 *
 *   RAWPY_WASM_WHEEL=/path/rawpy-...whl \
 *   NEROUED_VECTORIZER_WASM_WHEEL=/path/neroued_vectorizer-...whl \
 *   node scripts/check_raw_vectorizer_wasm.cjs
 *
 * The defaults point at the generated frontend/public/wasm-local runtime.
 */

const assert = require("node:assert/strict");
const { createRequire } = require("node:module");
const { readFileSync } = require("node:fs");
const path = require("node:path");

const ROOT = path.resolve(__dirname, "..");
const PUBLIC = process.env.LUMINA_WASM_LOCAL || path.join(ROOT, "frontend/public/wasm-local");
const PYODIDE_DIR = process.env.PYODIDE_DIR || path.join(PUBLIC, "offline-runtime/vendor/pyodide/v0.28.0");
const PACKAGES = process.env.PYODIDE_PACKAGES || path.join(PUBLIC, "offline-runtime/vendor/python-packages");
const RAWPY_WHEEL =
  process.env.RAWPY_WASM_WHEEL ||
  path.join(PACKAGES, "rawpy-0.28.0-cp313-cp313-pyodide_2025_0_wasm32.whl");
const VECTORIZER_WHEEL =
  process.env.NEROUED_VECTORIZER_WASM_WHEEL ||
  path.join(PACKAGES, "neroued_vectorizer-0.2.0-cp313-cp313-pyodide_2025_0_wasm32.whl");
const RAW_FIXTURE = path.join(ROOT, "tests/fixtures/raw/RAW_KODAK_DC50.raw");
const VECTOR_FIXTURE = path.join(ROOT, "tests/fixtures/raw/vectorizer-input.png");

const RAW_RGB_SHA256 = "3e0ef5722e74281ef3d36033434cb2d357ecff456a4653a122b289b7d2b95133";
const STRICT_RGB16_SHA256 = "4c945959e490cf21777319d7551284336d793241b1e30c013b5f9d978a80fbb1";
const VECTOR_SVG_SHA256 = "eb962b00164df535df547001f3645800653d2c5305bba622cf39a04db85bcaed";

const pyodideEntry = path.join(PYODIDE_DIR, "pyodide.js");
globalThis.require = createRequire(pyodideEntry);
globalThis.__dirname = PYODIDE_DIR;
globalThis.module = { exports: {} };
require(pyodideEntry);
const loadPyodide = globalThis.loadPyodide;

(async () => {
  const pyodide = await loadPyodide({ indexURL: PYODIDE_DIR });
  await pyodide.loadPackage(["numpy", "opencv-python"]);
  await pyodide.loadPackage([RAWPY_WHEEL]);
  await pyodide.loadPackage([VECTORIZER_WHEEL]);
  pyodide.FS.writeFile("/tmp/raw.raw", new Uint8Array(readFileSync(RAW_FIXTURE)));
  pyodide.FS.writeFile("/tmp/vector.png", new Uint8Array(readFileSync(VECTOR_FIXTURE)));

  const result = JSON.parse(
    String(
      await pyodide.runPythonAsync(`
import hashlib, io, json, rawpy
with open("/tmp/raw.raw", "rb") as f:
    raw = f.read()
with rawpy.imread(io.BytesIO(raw)) as image:
    rgb8 = image.postprocess(
        use_camera_wb=True, use_auto_wb=False, no_auto_bright=True,
        output_bps=8, output_color=rawpy.ColorSpace.sRGB,
        demosaic_algorithm=rawpy.DemosaicAlgorithm.AHD,
    )
strict_params = {
    "use_camera_wb": False, "use_auto_wb": False, "user_wb": [1.0, 1.0, 1.0, 1.0],
    "no_auto_bright": True, "bright": 1.0, "gamma": (1.0, 1.0), "output_bps": 16,
    "output_color": rawpy.ColorSpace.raw,
    "demosaic_algorithm": rawpy.DemosaicAlgorithm.AHD, "no_auto_scale": True,
}
with rawpy.imread(io.BytesIO(raw)) as image:
    rgb16 = image.postprocess(**strict_params)
import neroued_vectorizer as nv
config = nv.VectorizerConfig()
for key, value in {
    "num_colors": 0, "smoothness": 0.5, "detail_level": -1.0,
    "svg_enable_stroke": True, "svg_stroke_width": 0.5,
    "thin_line_max_radius": 2.5, "enable_coverage_fix": True,
    "min_coverage_ratio": 0.998, "smoothing_spatial": 15.0,
    "smoothing_color": 25.0, "max_working_pixels": 3000000,
    "slic_region_size": 20, "edge_sensitivity": 0.8, "refine_passes": 6,
    "enable_antialias_detect": False, "aa_tolerance": 10.0,
    "curve_fit_error": 0.8, "contour_simplify": 0.45,
    "merge_segment_tolerance": 0.05, "min_region_area": 50,
    "max_merge_color_dist": 200.0, "min_contour_area": 10.0, "min_hole_area": 4.0,
}.items():
    setattr(config, key, value)
vector = nv.vectorize("/tmp/vector.png", config)
json.dumps({
    "raw_version": rawpy.__version__,
    "libraw_version": list(rawpy.libraw_version),
    "raw_rgb_sha256": hashlib.sha256(rgb8.tobytes()).hexdigest(),
    "strict_rgb16_sha256": hashlib.sha256(rgb16.tobytes()).hexdigest(),
    "vectorizer_version": nv.__version__,
    "vector_svg_sha256": hashlib.sha256(vector.svg_content.encode()).hexdigest(),
    "vector_shapes": vector.num_shapes,
    "vector_colors": vector.resolved_num_colors,
})
`),
    ),
  );

  assert.equal(result.raw_version, "0.28.0");
  assert.deepEqual(result.libraw_version, [0, 22, 2]);
  assert.equal(result.raw_rgb_sha256, RAW_RGB_SHA256);
  assert.equal(result.strict_rgb16_sha256, STRICT_RGB16_SHA256);
  assert.equal(result.vectorizer_version, "0.2.0");
  assert.equal(result.vector_svg_sha256, VECTOR_SVG_SHA256);
  assert.equal(result.vector_shapes, 17);
  assert.equal(result.vector_colors, 4);
  console.log(JSON.stringify(result, null, 2));
})().catch((error) => {
  console.error(error?.stack || String(error));
  process.exitCode = 1;
});
