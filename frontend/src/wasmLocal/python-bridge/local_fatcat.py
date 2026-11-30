"""Browser glue around the shared Lumina-to-FatCat adapter.

All target resolution, request construction and metadata composition is done
by ``utils.fatcat_metadata``. This module only supplies the pieces the local
page owns: the generation facts, the per-plate layer ranges, the thumbnail
PNGs and the wrapper-only model settings fields that the installed FatCat
wheel does not emit for a generated (non-template) project.
"""

from __future__ import annotations

import base64
import io
import json
import time
from dataclasses import dataclass
from typing import Any, Mapping

import numpy as np
from PIL import Image, ImageDraw, ImageFont
from xml.etree import ElementTree as ET

from core.custom_3mf_templates import require_template_slot_capacity
from core.machine_process_overlay import merge_lumina_process_settings
from core.template_material_mapping import prepare_template_for_export
from core.wipe_tower_placement import Rect, solve_wipe_tower_placement
from utils.fatcat_metadata import (
    build_builtin_project_settings_request,
    build_model_metadata_request,
    compose_builtin_project_settings,
    compose_model_metadata,
    compose_project_settings,
    metadata_resource_specs,
    native_source_for_target,
    patch_wipe_tower,
    process_setting_aliases,
    read_placement_warnings,
    read_project_layout,
    select_metadata_target,
    select_user_template_metadata_target,
    serialize_layer_config_ranges,
    validate_template_hardware,
)
from utils.slicer_3mf_support import (
    DEFAULT_EXPORT_SETTINGS,
    build_wipe_tower_patch_settings,
    build_wipe_tower_placement_metadata_payload,
    build_wipe_tower_placement_request,
)

_THUMBNAIL_ROLES = {
    "plate_main": "Metadata/plate_1.png",
    "plate_no_light": "Metadata/plate_no_light_1.png",
    "top_preview": "Metadata/top_1.png",
    "pick_preview": "Metadata/pick_1.png",
    "thumbnail_package": "Auxiliaries/.thumbnails/thumbnail_3mf.png",
    "thumbnail_middle": "Auxiliaries/.thumbnails/thumbnail_middle.png",
    "thumbnail_small": "Auxiliaries/.thumbnails/thumbnail_small.png",
}


@dataclass(frozen=True)
class _BoundsMesh:
    bounds: np.ndarray


@dataclass(frozen=True)
class _MeshEntry:
    mesh: _BoundsMesh
    object_name: str


def _json_text(value: Any) -> str:
    return json.dumps(value, ensure_ascii=False, separators=(",", ":"))


def _font(size: int) -> ImageFont.FreeTypeFont | ImageFont.ImageFont:
    for candidate in (
        "/usr/share/fonts/TTF/DejaVuSans.ttf",
        "/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf",
    ):
        try:
            return ImageFont.truetype(candidate, size)
        except OSError:
            continue
    return ImageFont.load_default()


def _draw_preview(
    facts: Mapping[str, Any],
    colors: list[str],
    *,
    dark: bool,
    grid: bool,
) -> bytes:
    size = 512
    background = (28, 28, 32) if dark else (244, 244, 246)
    image = Image.new("RGB", (size, size), background)
    draw = ImageDraw.Draw(image)
    min_x, min_y = facts["bbox_min"][0], facts["bbox_min"][1]
    max_x, max_y = facts["bbox_max"][0], facts["bbox_max"][1]
    margin = 46
    scale = min(
        (size - 2 * margin) / max(1e-9, max_x - min_x),
        (size - 2 * margin) / max(1e-9, max_y - min_y),
    )
    left = margin
    top = margin
    width = (max_x - min_x) * scale
    height = (max_y - min_y) * scale

    band = width / max(1, len(colors))
    for index, color in enumerate(colors):
        rgb = tuple(int(color[i : i + 2], 16) for i in (1, 3, 5))
        draw.rectangle(
            (left + index * band, top, left + (index + 1) * band, top + height),
            fill=rgb,
        )
    if grid:
        grid_color = (225, 225, 225) if not dark else (90, 90, 90)
        for index in range(1, 8):
            x = left + width * index / 8
            draw.line((x, top, x, top + height), fill=grid_color, width=1)
            y = top + height * index / 8
            draw.line((left, y, left + width, y), fill=grid_color, width=1)
    draw.rectangle((left, top, left + width, top + height), outline=(80, 80, 80), width=3)
    title = str(facts.get("title") or "LUMINA").upper()
    if len(title) > 34:
        title = title[:31] + "..."
    draw.text(
        (left, top + height + 14),
        title,
        fill=(30, 30, 30) if not dark else (235, 235, 235),
        font=_font(18),
    )
    draw.text(
        (left, top - 30),
        "TOP VIEW / MATERIAL MATRIX",
        fill=(30, 30, 30) if not dark else (235, 235, 235),
        font=_font(16),
    )
    buffer = io.BytesIO()
    image.save(buffer, format="PNG", optimize=True)
    return buffer.getvalue()


def _build_resources(facts: Mapping[str, Any], colors: list[str]) -> dict[str, bytes]:
    resources = {
        "plate_main": _draw_preview(facts, colors, dark=False, grid=False),
        "plate_no_light": _draw_preview(facts, colors, dark=True, grid=False),
        "top_preview": _draw_preview(facts, colors, dark=False, grid=True),
        "pick_preview": _draw_preview(facts, colors, dark=True, grid=True),
    }
    with Image.open(io.BytesIO(resources["plate_main"])) as plate:
        for role, size in (
            ("thumbnail_package", 256),
            ("thumbnail_middle", 128),
            ("thumbnail_small", 64),
            ("plate_small", 128),
        ):
            buffer = io.BytesIO()
            plate.resize((size, size), Image.Resampling.LANCZOS).save(
                buffer, format="PNG", optimize=True
            )
            resources[role] = buffer.getvalue()
    return resources


def _enrich_model_settings(
    xml: str,
    model_request: Mapping[str, Any],
    total_face_count: int,
) -> str:
    """Add native-app fields FatCat 0.1.8 omits for generated projects."""
    root = ET.fromstring(xml)
    obj = root.find("object")
    if obj is None:
        raise RuntimeError("model_settings has no object")
    obj.insert(0, ET.Element("metadata", {"face_count": str(total_face_count)}))
    for part in obj.findall("part"):
        part_id = int(part.attrib["id"])
        face_count = model_request.get("part_face_counts", {}).get(str(part_id))
        if face_count is None:
            raise RuntimeError(f"missing face count for part {part_id}")
        stat = part.find("mesh_stat")
        if stat is None:
            stat = ET.SubElement(part, "mesh_stat")
        stat.set("face_count", str(face_count))

    assemble = ET.SubElement(root, "assemble")
    assembly_id = str(model_request["assembly_id"])
    ET.SubElement(
        assemble,
        "assemble_item",
        {
            "object_id": assembly_id,
            "instance_id": "0",
            "transform": "1 0 0 0 1 0 0 0 1 0 0 0",
            "offset": "0 0 0",
        },
    )
    for volume_id in range(len(model_request["parts"])):
        ET.SubElement(
            assemble,
            "assemble_item",
            {
                "object_id": assembly_id,
                "volume_id": str(volume_id),
                "transform": "1 0 0 0 1 0 0 0 1 0 0 0",
            },
        )
    return ET.tostring(root, encoding="unicode")


def _plate_summary(
    project: Mapping[str, Any],
    model_request: Mapping[str, Any],
    defaults: Mapping[str, Any],
    colors: list[str],
    nozzle_diameter: float,
) -> dict[str, Any]:
    summary = model_request["component_inputs"]["plate_summary"]
    bbox = [float(value) for value in summary["bbox_all"]]
    layer_height = float(project["layer_height"])
    return {
        "bbox_all": bbox,
        "bbox_objects": [{
            "area": max(0.0, bbox[2] - bbox[0]) * max(0.0, bbox[3] - bbox[1]),
            "bbox": bbox,
            "id": 1,
            "layer_height": layer_height,
            "name": summary["name"],
        }],
        "bed_type": defaults["plate_value"],
        "filament_colors": colors,
        "filament_ids": list(range(len(colors))),
        "first_extruder": 0,
        "first_layer_time": 0.0,
        "is_seq_print": False,
        "nozzle_diameter": nozzle_diameter,
        "version": 2,
    }


def _target_from_payload(payload: Mapping[str, Any]):
    return select_metadata_target(
        slicer=str(payload["slicer_id"]),
        printer_id=str(payload["printer_id"]),
        nozzle_size=payload["nozzle_size"],
        device_profile_id=str(payload["device_profile_id"]),
        build_plate_id=str(payload.get("build_plate_id") or ""),
    )


def _source_profile(payload: Mapping[str, Any], slicer_id: str) -> dict[str, Any]:
    """Describe the selected registry device to FatCat's template policy."""
    profile = None
    device_profile_id = str(payload.get("device_profile_id") or "")
    if device_profile_id:
        from core.machine_registry import load_machine_registry, resolve_machine_registry_root

        registry = load_machine_registry(resolve_machine_registry_root() / "registry.json")
        profile = registry.devices_by_id.get(device_profile_id)
    return {
        "registry": profile is not None,
        "brand": str(getattr(profile, "brand", "")),
        "display_name": str(getattr(profile, "display_name", "")),
        "slicer_id": slicer_id,
    }


def _compose_template_project(
    payload: Mapping[str, Any],
    target,
    materials: list[Mapping[str, Any]],
    enable_prime_tower: str,
):
    """Compose a user template through the backend template policy."""
    template = dict(payload.get("custom_3mf_template") or {})
    source_slicer = str(template.pop("_lumina_template_slicer", "") or "")
    if not source_slicer:
        raise ValueError("The selected 3MF template has no slicer identity")
    source = native_source_for_target(target)
    expected = dict(source.get("hardware_settings") or {})
    if not expected:
        raise ValueError("Fat Cat source has no hardware facts for template validation")
    validate_template_hardware(template, expected, source_slicer, target.slicer_id)

    metadata_target = select_user_template_metadata_target(
        slicer=target.slicer_id,
        build_plate_id=str(payload.get("build_plate_id") or ""),
    )
    template = prepare_template_for_export(template, target=metadata_target)
    source_slot_count = require_template_slot_capacity(
        template, len(materials), target=metadata_target,
    )
    aliases = process_setting_aliases(metadata_target.slicer_id)
    geometry_fields = {
        aliases.get(key, key) for key in (
            "layer_height", "initial_layer_print_height", "initial_layer_height",
            "line_width", "initial_layer_line_width", "wall_loops",
            "top_shell_layers", "bottom_shell_layers", "sparse_infill_density",
        )
    }
    merged_process = merge_lumina_process_settings(
        DEFAULT_EXPORT_SETTINGS,
        dict(payload["process_settings"]),
        aliases=aliases,
    )
    process = {
        str(key): value for key, value in merged_process.items()
        if aliases.get(str(key), str(key)) in geometry_fields
    }
    # Material-archive exports follow the backend's compact slot policy; LUT
    # exports keep FatCat's automatic native-capacity policy.
    slot_mode = "compact" if payload.get("source") == "material" else "auto"
    request: dict[str, Any] = {
        "hardware_mode": "auto",
        "slicer_id": metadata_target.slicer_id,
        "application_version": metadata_target.application_version,
        "material_mode": "preserve_template",
        "source_materials": [
            {
                "name": str(material["name"]),
                "colour": str(material["colour"]),
                "material_type": material.get("material_type"),
            }
            for material in materials
        ],
        "source_slot_colours": {
            str(index): str(material["colour"])
            for index, material in enumerate(materials)
        },
        "process_settings": process,
        "preserve_source_material_settings": True,
        "filament_slot_mode": slot_mode,
        "filament_source_slots": [
            index if index < source_slot_count else None
            for index in range(len(materials))
        ],
        "source_profile": _source_profile(payload, target.slicer_id),
        # The local mesh worker does not build tower geometry, so the template
        # keeps its tuning but the local product policy still disables it.
        "enable_prime_tower": enable_prime_tower,
    }
    if metadata_target.build_plate_uid:
        request["build_plate_uid"] = metadata_target.build_plate_uid
    base_project = {
        key: value for key, value in template.items()
        if not key.startswith("_lumina_template_")
    }
    composed = compose_project_settings(base_project, request)
    project = json.loads(composed["project_settings_json"])
    return project, composed["metadata_defaults"], metadata_target, composed


def compose(payload_json: str) -> str:
    """Compose one plate project with the shared FatCat adapter."""
    payload = json.loads(payload_json)
    target = _target_from_payload(payload)
    facts = payload["facts"]
    materials = list(payload["source_materials"])
    project_role = str(payload.get("project_role") or "combined")
    layer_height = float(payload["layer_height_mm"])
    enable_prime_tower = str(payload.get("enable_prime_tower") or "0")

    started = time.perf_counter()
    custom_template = payload.get("custom_3mf_template")
    if custom_template:
        project, defaults, metadata_target, composed_project = _compose_template_project(
            payload, target, materials, enable_prime_tower,
        )
    else:
        metadata_target = target
        request = build_builtin_project_settings_request(
            payload["process_settings"],
            materials,
            target=target,
            filament_slot_mode="preserve",
            source_slot_colours={
                str(index): str(material["colour"])
                for index, material in enumerate(materials)
            },
        )
        # Local policy: keep the target's native default print profile (the
        # local page's historical output) and the single-stack, no-generated-
        # tower geometry. The Lumina preset name belongs to backend exports.
        request.pop("project_preset_name", None)
        request["enable_prime_tower"] = enable_prime_tower
        request["layer_height"] = f"{layer_height:g}"
        composed = compose_builtin_project_settings(request)
        project = json.loads(composed["project_settings_json"])
        defaults = composed["metadata_defaults"]
        composed_project = composed
    composed_at = time.perf_counter()

    layout = read_project_layout(project, slicer_id=metadata_target.slicer_id)
    plate_input = payload["plate_summary"]
    bbox = plate_input["bbox_all"]
    placement_request = build_wipe_tower_placement_request(
        layout,
        model_bounds=Rect(float(bbox[0]), float(bbox[1]), float(bbox[2]), float(bbox[3])),
        model_height=float(facts.get("bbox_max", [0, 0, 1.6])[2]),
        material_count=(
            len(materials) if custom_template else len(project["filament_settings_id"])
        ),
        printer_id=str(payload["printer_id"]),
        slicer=metadata_target.slicer_id,
        nozzle_size=(
            str(payload["nozzle_size"]) if custom_template
            else str(project["nozzle_diameter"][0])
        ),
    )
    placement = (
        solve_wipe_tower_placement(placement_request)
        if placement_request is not None
        else None
    )
    tower_changes = build_wipe_tower_patch_settings(placement)
    if tower_changes:
        project = patch_wipe_tower(
            project, tower_changes, composed_project["wipe_tower_dialect"],
        )
    tower_ready = time.perf_counter()

    objects = list(facts["objects"])
    entries = [
        _MeshEntry(
            _BoundsMesh(
                np.asarray([object_["bbox_min"], object_["bbox_max"]], dtype=np.float64)
            ),
            str(object_["name"]),
        )
        for object_ in objects
    ]
    model_request = build_model_metadata_request(
        target=metadata_target,
        assembly_id=int(facts["assembly_id"]),
        object_ids=[int(object_["part_id"]) for object_ in objects],
        entries=entries,
        material_index_by_object=[int(object_["material_index"]) for object_ in objects],
        output_path=str(facts["source_file"]),
        bed_type=str(defaults["plate_value"]),
    )
    model_request["face_count"] = int(facts["total_triangles"])
    model_request["part_face_counts"] = {
        str(object_["part_id"]): int(object_["triangle_count"]) for object_ in objects
    }
    model_request["mesh_height_mm"] = float(facts["bbox_max"][2])
    model_request["active_material_count"] = (
        len(materials) if custom_template else len(project["filament_settings_id"])
    )
    model_request["identify_id"] = defaults["identify_id"]
    if not custom_template:
        model_request["plate"]["plater_name"] = str(payload.get("title") or "")
        model_request["plate"]["filament_map_mode"] = "Auto For Flush"
    model_request["plate"]["locked"] = False
    model_request["resource_roles"] = list(_THUMBNAIL_ROLES)
    model_request["component_inputs"] = {
        "plate_summary": {
            "bbox_all": [float(value) for value in bbox],
            "name": str(payload.get("title") or ""),
        },
        "layer_config_ranges": payload["layer_ranges"],
        "wipe_tower_placement": build_wipe_tower_placement_metadata_payload(
            placement,
            enabled=enable_prime_tower != "0",
            output_path=str(facts["source_file"]),
            printer_id=str(payload["printer_id"]),
            slicer=metadata_target.slicer_id,
        ),
    }

    description = compose_model_metadata(project, model_request)
    described = time.perf_counter()

    resources = _build_resources(facts, [str(material["colour"]) for material in materials])
    parts: list[dict[str, Any]] = []
    for part in description.get("parts", []):
        if part.get("path") == "Metadata/layer_config_ranges.xml":
            continue
        role = part.get("resource_role")
        if role:
            if role not in resources:
                raise RuntimeError(f"missing generated resource {role}")
            parts.append({
                "path": part["path"],
                "media_type": part.get("media_type") or "image/png",
                "content_base64": base64.b64encode(resources[role]).decode("ascii"),
            })
            continue
        if part.get("path") == "Metadata/model_settings.config":
            parts.append({
                "path": part["path"],
                "media_type": part.get("media_type") or "text/xml",
                "content": _enrich_model_settings(
                    str(part["content"]), model_request, int(facts["total_triangles"])
                ),
            })
            continue
        parts.append({
            "path": part["path"],
            "media_type": part.get("media_type") or "text/xml",
            "content": part.get("content", ""),
        })

    layer_xml = serialize_layer_config_ranges(
        payload["layer_ranges"], float(project["layer_height"])
    )
    parts.append({
        "path": "Metadata/layer_config_ranges.xml",
        "media_type": "text/xml",
        "content": layer_xml,
    })
    plate = _plate_summary(
        project,
        model_request,
        defaults,
        (
            [str(material["colour"]) for material in materials]
            if custom_template else list(project["filament_colour"])
        ),
        (
            float(payload["nozzle_size"]) if custom_template
            else float(project["nozzle_diameter"][0])
        ),
    )
    parts.append({
        "path": "Metadata/plate_1.json",
        "media_type": "application/json",
        "content": json.dumps(plate, indent=2, ensure_ascii=False) + "\n",
    })
    parts.append({
        "path": "Metadata/plate_1_small.png",
        "media_type": "image/png",
        "content_base64": base64.b64encode(resources["plate_small"]).decode("ascii"),
    })
    finished = time.perf_counter()

    result = {
        "target": {
            "slicer_id": metadata_target.slicer_id,
            "application_version": metadata_target.application_version,
            "machine_uid": metadata_target.machine_uid,
            "nozzle_uid": metadata_target.nozzle_uid,
            "build_plate_uid": metadata_target.build_plate_uid,
        },
        "project_role": project_role,
        "parts": parts,
        "root_model": description.get("root_model") or {},
        "tower": {
            "available": bool(placement and placement.placement_available),
            "requires_manual_adjustment": bool(
                placement and placement.requires_manual_adjustment
            ),
            "reason": None if placement is None else placement.reason,
            "tower": None if placement is None else {
                "x_mm": placement.tower_x,
                "y_mm": placement.tower_y,
                "width_mm": placement.tower_width,
                "depth_mm": placement.tower_depth,
                "rotation_deg": placement.tower_rotation,
            },
            "warnings": read_placement_warnings(
                _json_text(model_request["component_inputs"]["wipe_tower_placement"])
            ),
        },
        "settings": {"project_settings": project},
        "layer_ranges_xml": layer_xml,
        "timings_ms": {
            "compose_project_settings": round((composed_at - started) * 1000, 1),
            "tower_solver_and_patch": round((tower_ready - composed_at) * 1000, 1),
            "compose_model_metadata": round((described - tower_ready) * 1000, 1),
            "resources_and_parts": round((finished - described) * 1000, 1),
            "total": round((finished - started) * 1000, 1),
        },
    }
    return _json_text(result)
