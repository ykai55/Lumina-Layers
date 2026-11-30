"""Pyodide bridge for the shared palette layer-stack mesher.

The worker writes one request JSON and an int16 label grid into MEMFS.  This
module calls :func:`core.layer_stack_meshing.build_palette_role_meshes` and
writes each material's vertices/faces as raw little-endian arrays next to the
request.  The returned JSON contains only metadata; the worker reads the arrays
back into JS typed arrays for the neroued 3MF writer.
"""

from __future__ import annotations

import json
import os

import numpy as np

from core.layer_stack_meshing import build_palette_role_meshes


def _write_array(path: str, values: np.ndarray) -> None:
    values.tofile(path)


def run_local_mesh(
    request_path: str,
    labels_path: str,
    output_dir: str,
) -> dict[str, object]:
    """Run the shared mesher for one browser mesh request and return metadata."""

    with open(request_path, "r", encoding="utf-8") as handle:
        request = json.load(handle)
    width = int(request["width"])
    height = int(request["height"])
    labels = np.fromfile(labels_path, dtype="<i2")
    if labels.size != width * height:
        raise ValueError(
            f"label grid has {labels.size} cells, expected {width * height}"
        )
    labels = labels.reshape((height, width))
    roles = [str(role) for role in request["roles"]]
    os.makedirs(output_dir, exist_ok=True)
    results = build_palette_role_meshes(
        labels,
        np.asarray(request["palette_recipes"], dtype=np.int32).reshape(
            int(request["target_count"]), int(request["color_layers"])
        ),
        roles=roles,
        color_layers=int(request["color_layers"]),
        backing_layers=int(request["backing_layers"]),
        backing_material=int(request["backing_material"]),
        material_count=int(request["material_count"]),
        pixel_scale_mm=float(request["pixel_scale_mm"]),
        layer_height_mm=float(request["layer_height_mm"]),
    )
    payload: dict[str, object] = {"roles": []}
    for role_result in results:
        role_payload: dict[str, object] = {
            "role": role_result.role,
            "z_edges": list(role_result.z_edges),
            "expected_volume_mm3": role_result.expected_volume_mm3,
            "materials": [],
        }
        for item in role_result.meshes:
            mesh = item.mesh
            prefix = os.path.join(
                output_dir,
                f"{role_result.role}-{item.material_id}",
            )
            vertex_path = f"{prefix}.vertices.f32"
            face_path = f"{prefix}.faces.u32"
            _write_array(vertex_path, np.asarray(mesh.vertices, dtype=np.float32))
            _write_array(face_path, np.asarray(mesh.faces, dtype=np.uint32))
            stats = mesh.metadata.get("layered_mesh_stats", {})
            bounds = np.asarray(mesh.bounds, dtype=np.float64)
            role_payload["materials"].append(
                {
                    "material_id": item.material_id,
                    "vertex_count": int(len(mesh.vertices)),
                    "triangle_count": int(len(mesh.faces)),
                    "vertex_path": vertex_path,
                    "face_path": face_path,
                    "bounds_min": bounds[0].tolist(),
                    "bounds_max": bounds[1].tolist(),
                    "volume_mm3": float(mesh.volume),
                    "expected_volume_mm3": item.expected_volume_mm3,
                    "watertight": bool(mesh.is_watertight),
                    "winding_consistent": bool(mesh.is_winding_consistent),
                    "component_count": int(stats.get("component_count", 0)),
                    "merged_patch_count": int(stats.get("merged_patch_count", 0)),
                    "source_contact_normalized_edge_count": int(
                        stats.get("source_contact_normalized_edge_count", 0)
                    ),
                }
            )
        payload["roles"].append(role_payload)
    return payload


__all__ = ["run_local_mesh"]
