#!/usr/bin/env node
/*
 * Load the real vector/SVG Pyodide wheels and run their backend APIs.
 *
 * Usage:
 *   node scripts/check_vector_wasm.cjs
 *
 * LUMINA_VECTOR_WASM_RUNTIME overrides the generated wasm-local directory.
 * The script uses the same loadPackage path as localBackendWorker.ts and
 * checks the exact APIs used by core/vector_layer_geometry.py,
 * core/pipeline/{vector_glb_preview,s11_glb_preview}.py,
 * core/pipeline/processing_ops/svg_rasterizer.py and the Shapely 2.2
 * coordinate-domain functions.
 */
"use strict";

const { createRequire } = require("node:module");
const path = require("node:path");

const ROOT = path.resolve(__dirname, "..");
const RUNTIME = path.resolve(
  process.env.LUMINA_VECTOR_WASM_RUNTIME ||
    path.join(ROOT, "frontend/public/wasm-local"),
);
const PYODIDE_DIR = path.join(
  RUNTIME,
  "offline-runtime/vendor/pyodide/v0.28.0",
);
const PACKAGES = path.join(RUNTIME, "offline-runtime/vendor/python-packages");
const WHEELS = [
  "mapbox_earcut-2.1.0-cp313-cp313-pyodide_2025_0_wasm32.whl",
  "manifold3d-3.5.5-cp313-cp313-pyodide_2025_0_wasm32.whl",
  "resvg_py-0.5.0-cp313-cp313-pyodide_2025_0_wasm32.whl",
];

const pyodideEntry = path.join(PYODIDE_DIR, "pyodide.js");
globalThis.require = createRequire(pyodideEntry);
globalThis.__dirname = PYODIDE_DIR;
globalThis.module = { exports: {} };
require(pyodideEntry);
const loadPyodide = globalThis.loadPyodide;

const PYTHON = String.raw`
import json
import numpy as np
import mapbox_earcut
import manifold3d as m3d
import resvg_py
import shapely
from shapely.geometry import Polygon

vertices = np.array(
    [[0., 0.], [1., 0.], [1., 1.], [0., 1.]], dtype=np.float64
)
earcut_indices = mapbox_earcut.triangulate_float64(
    vertices, np.array([4], dtype=np.uint32)
)
contours = [
    [[0., 0.], [10., 0.], [10., 10.], [0., 10.]],
    [[2., 2.], [2., 8.], [8., 8.], [8., 2.]],
]
solid = m3d.CrossSection(contours, m3d.FillRule.EvenOdd).extrude(3.0)
mesh = solid.to_mesh()
png = resvg_py.svg_to_bytes(
    svg_string=(
        '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10">'
        '<rect width="10" height="10" fill="#cc2222"/></svg>'
    ),
    width=40,
    dpi=96,
)
png_width = int.from_bytes(png[16:20], "big")
png_height = int.from_bytes(png[20:24], "big")
polygon = Polygon(
    [(0, 0), (0, 10), (10, 10), (10, 0)],
    [[(2, 2), (2, 4), (4, 4), (4, 2)]],
)
oriented = shapely.orient_polygons(polygon)
triangles = shapely.constrained_delaunay_triangles(polygon)
payload = {
    "shapely_version": shapely.__version__,
    "geos_version": shapely.geos_version_string,
    "earcut_version": mapbox_earcut.__version__,
    "earcut_indices": earcut_indices.tolist(),
    "manifold_volume": float(solid.volume()),
    "manifold_vertices": int(np.asarray(mesh.vert_properties).shape[0]),
    "manifold_triangles": int(np.asarray(mesh.tri_verts).shape[0]),
    "resvg_png_bytes": len(png),
    "resvg_png_width": png_width,
    "resvg_png_height": png_height,
    "oriented_ccw": list(oriented.exterior.coords)[:3],
    "constrained_triangle_count": len(shapely.get_parts(triangles)),
    "constrained_area": float(shapely.area(triangles)),
}
assert payload["shapely_version"] == "2.2.0", payload
assert payload["earcut_version"] == "2.1.0", payload
assert payload["earcut_indices"] == [2, 3, 0, 2, 0, 1], payload
assert payload["manifold_volume"] == 192.0, payload
assert payload["manifold_triangles"] > 0, payload
assert png[:8] == b"\x89PNG\r\n\x1a\n", payload
assert (png_width, png_height) == (40, 40), payload
assert payload["constrained_triangle_count"] > 0, payload
assert payload["constrained_area"] == 96.0, payload
print(json.dumps(payload, sort_keys=True))
`;

(async () => {
  const pyodide = await loadPyodide({ indexURL: PYODIDE_DIR });
  await pyodide.loadPackage(["numpy", "geos", "shapely"]);
  for (const wheel of WHEELS) {
    await pyodide.loadPackage([path.join(PACKAGES, wheel)]);
  }
  await pyodide.runPythonAsync(PYTHON);
})().catch((error) => {
  console.error(error?.stack || String(error));
  process.exit(1);
});
