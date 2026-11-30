import path from "node:path";

import { describe, expect, it } from "vitest";

import { runPythonBridgeTest } from "./pythonBridge";

const FIXTURE = path.resolve(
  process.cwd(),
  "../tests/fixtures/fatcat/bambu-a1mini-02-smooth-native-sliced.3mf",
);
const TWO_SLOT_FIXTURE = path.resolve(
  process.cwd(),
  "../tests/fixtures/fatcat/bambu-p1s-02-user-tuned-native-template.3mf",
);

const RESULT = runPythonBridgeTest(`
import json
import tempfile
from pathlib import Path
import xml.etree.ElementTree as ET
import zipfile

import trimesh
import core.custom_3mf_templates as templates
import utils.bambu_3mf_writer as writer_module
from local_fatcat import compose

fixture = Path(${JSON.stringify(FIXTURE)})
two_slot_fixture = Path(${JSON.stringify(TWO_SLOT_FIXTURE)})
workspace = Path(tempfile.mkdtemp())
templates._root = lambda: workspace / "templates"

record = templates.import_template(
    fixture.read_bytes(), "A1 mini tuned", slicer_hint="BambuStudio",
)
materials = [
    {"name": name, "colour": colour, "material_type": "PLA Basic"}
    for name, colour in (
        ("White", "#FFFFFF"), ("Red", "#FE3D36"),
        ("Blue", "#2349B1"), ("Black", "#413F3F"),
    )
]

backend_path = workspace / "backend-template.3mf"
writer = writer_module.BambuStudio3MFWriter(
    str(backend_path),
    printer_id="bambu-a1-mini",
    slicer="BambuStudio",
    nozzle_size="0.2",
    device_profile_id="BambuStudio:bbl:bambu-lab-a1-mini:0.2",
    build_plate_id="textured-pei-plate",
    custom_3mf_template_id=record["id"],
    preserve_template_filament_slots=False,
    settings={
        "layer_height": "0.08",
        "initial_layer_print_height": "0.08",
        "initial_layer_height": "0.08",
        "sparse_infill_density": "100%",
    },
    enable_base_layer_height_modifier=False,
)
for index, material in enumerate(materials):
    mesh = trimesh.creation.box(extents=(6, 5, 1.2))
    mesh.apply_translation((10 + index * 7, 10, 0))
    writer.add_mesh(
        mesh,
        material["name"],
        tuple(int(material["colour"][offset:offset + 2], 16) for offset in (1, 3, 5)),
    )
writer.export()

objects = [
    {
        "part_id": index + 1,
        "material_index": index,
        "name": material["name"],
        "color": material["colour"],
        "bbox_min": [10 + index * 7, 10, 0],
        "bbox_max": [16 + index * 7, 15, 1.2],
        "center": [13 + index * 7, 12.5, 0.6],
        "vertex_count": 100,
        "triangle_count": 200,
        "volume": 100,
    }
    for index, material in enumerate(materials)
]
facts = {
    "assembly_id": 5,
    "source_file": "art-combined.3mf",
    "title": "art",
    "bbox_min": [10, 10, 0],
    "bbox_max": [37, 15, 1.2],
    "total_vertices": 400,
    "total_triangles": 800,
    "objects": objects,
}
payload = {
    "printer_id": "bambu-a1-mini",
    "nozzle_size": "0.2",
    "build_plate_id": "textured-pei-plate",
    "title": "art",
    "project_role": "combined",
    "process_settings": {
        "initial_layer_height": "0.08",
        "initial_layer_print_height": "0.08",
        "sparse_infill_density": "100%",
    },
    "layer_height_mm": 0.08,
    "source_materials": materials,
    "layer_ranges": {
        "model_index": 1,
        "ranges": [{
            "min_z": 0.4,
            "max_z": 1.6,
            "use_default_extruder": True,
            "layer_height_mm": 0.2,
        }],
    },
    "plate_summary": {"bbox_all": [10, 10, 37, 15], "name": "art"},
    "facts": facts,
    "slicer_id": "BambuStudio",
    "device_profile_id": "BambuStudio:bbl:bambu-lab-a1-mini:0.2",
    "custom_3mf_template": {
        **templates.load_template(record["id"]),
        "_lumina_template_slicer": "BambuStudio",
    },
    "source": "material",
}
local = json.loads(compose(json.dumps(payload)))
local_model = next(
    part["content"] for part in local["parts"]
    if part["path"] == "Metadata/model_settings.config"
)

def model_summary(xml_text):
    root = ET.fromstring(xml_text)
    parts = []
    for object_node in root.findall("object"):
        for part in object_node.findall("part"):
            metadata = {
                item.get("key"): item.get("value")
                for item in part.findall("metadata")
                if item.get("key")
            }
            parts.append((metadata.get("name"), metadata.get("extruder")))
    plate = root.find("plate")
    bed_type = None
    plater_name = None
    if plate is not None:
        for item in plate.findall("metadata"):
            if item.get("key") == "bed_type":
                bed_type = item.get("value")
            elif item.get("key") == "plater_name":
                plater_name = item.get("value")
    return {"parts": parts, "bed_type": bed_type, "plater_name": plater_name}

with zipfile.ZipFile(backend_path) as package:
    backend_project = json.loads(package.read("Metadata/project_settings.config"))
    backend_model = package.read("Metadata/model_settings.config").decode("utf-8")

comparison_keys = (
    "printer_settings_id", "print_settings_id", "filament_settings_id",
    "filament_colour", "layer_height", "initial_layer_print_height",
    "sparse_infill_density", "curr_bed_type", "nozzle_temperature",
    "nozzle_temperature_initial_layer", "filament_flow_ratio",
    "filament_retraction_length", "filament_self_index",
    "outer_wall_speed", "different_settings_to_system",
)

orca_record = templates.import_template(
    fixture.read_bytes(), "Orca tuned", slicer_hint="OrcaSlicer",
)
orca_payload = {
    **payload,
    "slicer_id": "OrcaSlicer",
    "device_profile_id": "OrcaSlicer:bbl:bambu-lab-a1-mini:0.2",
    "custom_3mf_template": {
        **templates.load_template(orca_record["id"]),
        "_lumina_template_slicer": "OrcaSlicer",
    },
}
orca = json.loads(compose(json.dumps(orca_payload)))
orca_project = orca["settings"]["project_settings"]

capacity_record = templates.import_template(
    two_slot_fixture.read_bytes(), "Two slots", slicer_hint="BambuStudio",
)
capacity_payload = {
    **payload,
    "printer_id": "bambu-p1s",
    "device_profile_id": "BambuStudio:bbl:bambu-lab-p1s:0.2",
    "custom_3mf_template": {
        **templates.load_template(capacity_record["id"]),
        "_lumina_template_slicer": "BambuStudio",
    },
}
try:
    compose(json.dumps(capacity_payload))
except Exception as error:
    capacity_error = str(error)
else:
    capacity_error = None

print(json.dumps({
    "local_project": {
        key: local["settings"]["project_settings"].get(key)
        for key in comparison_keys
    },
    "backend_project": {key: backend_project.get(key) for key in comparison_keys},
    "local_keys": sorted(local["settings"]["project_settings"]),
    "backend_keys": sorted(backend_project),
    "local_model": model_summary(local_model),
    "backend_model": model_summary(backend_model),
    "tower": local["tower"],
    "orca": {
        "target": orca["target"],
        "filament_count": len(orca_project["filament_settings_id"]),
        "printer_settings_id": orca_project["printer_settings_id"],
        "nozzle_temperature": orca_project["nozzle_temperature"][:4],
        "root_metadata": orca["root_model"].get("metadata"),
    },
    "capacity_error": capacity_error,
}))
`);

interface TemplateExportResult {
  local_project: Record<string, unknown>;
  backend_project: Record<string, unknown>;
  local_keys: string[];
  backend_keys: string[];
  local_model: {
    parts: Array<[string | null, string | null]>;
    bed_type: string | null;
    plater_name: string | null;
  };
  backend_model: TemplateExportResult["local_model"];
  tower: {
    available: boolean;
    tower: { x_mm: number; y_mm: number; width_mm: number; depth_mm: number } | null;
  };
  orca: {
    target: { slicer_id: string; application_version: string };
    filament_count: number;
    printer_settings_id: string;
    nozzle_temperature: string[];
    root_metadata: Array<{ name: string; value: string }>;
  };
  capacity_error: string | null;
}

const result = RESULT as TemplateExportResult;

describe("local custom 3MF template export", () => {
  it("keeps the backend template tuning in project metadata", () => {
    expect(result.local_keys).toEqual(result.backend_keys);
    expect(result.local_project).toEqual(result.backend_project);
    expect(result.local_project.printer_settings_id).toBe(
      "Bambu Lab A1 mini 0.2 nozzle",
    );
    expect(result.local_project.print_settings_id).toBe(
      "Bambu_Lumina(bambu-a1mini-02-smooth-s09-single-sided-real.3mf)",
    );
    expect(result.local_project.filament_settings_id).toHaveLength(4);
    expect(result.local_project.filament_colour).toEqual([
      "#FFFFFF", "#FE3D36", "#2349B1", "#413F3F",
    ]);
    expect(result.local_project.nozzle_temperature).toEqual([
      "220", "220", "220", "220",
    ]);
    expect(result.local_project.filament_flow_ratio).toEqual([
      "0.98", "0.98", "0.98", "0.98",
    ]);
    expect(result.local_project.curr_bed_type).toBe("Textured PEI Plate");
  });

  it("composes the same template model plate as the backend", () => {
    expect(result.local_model).toEqual(result.backend_model);
    expect(result.local_model.parts).toEqual([
      ["White", "1"], ["Red", "2"], ["Blue", "3"], ["Black", "4"],
    ]);
    expect(result.local_model.bed_type).toBe("Textured PEI Plate");
    expect(result.local_model.plater_name).toBe("");
  });

  it("imports the same project template for an OrcaSlicer target", () => {
    expect(result.orca.target).toMatchObject({
      slicer_id: "OrcaSlicer",
      application_version: "2.4.2",
    });
    expect(result.orca.filament_count).toBe(4);
    expect(result.orca.printer_settings_id).toBe("Bambu Lab A1 mini 0.2 nozzle");
    expect(result.orca.nozzle_temperature).toEqual(["220", "220", "220", "220"]);
    expect(result.orca.root_metadata).toEqual(
      expect.arrayContaining([
        { name: "Application", value: "BambuStudio-02.06.00.51" },
        { name: "OrcaSlicer", value: "2.4.2" },
      ]),
    );
  });

  it("rejects a template with fewer material slots than the palette", () => {
    expect(result.capacity_error).toContain(
      "This model needs 4 material slots, but the selected 3MF template has 2.",
    );
  });
});
