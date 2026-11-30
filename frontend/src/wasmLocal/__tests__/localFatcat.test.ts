import { describe, expect, it } from "vitest";

import { runPythonBridgeTest } from "./pythonBridge";

const BRIDGE_RESULT = runPythonBridgeTest(`
import json
from local_fatcat import compose

materials = [
    {"name": "White", "colour": "#FFFFFF", "material_type": "PLA Basic"},
    {"name": "Red", "colour": "#FE3D36", "material_type": "PLA Basic"},
    {"name": "Blue", "colour": "#2349B1", "material_type": "PLA Basic"},
    {"name": "Black", "colour": "#413F3F", "material_type": "PLA Basic"},
]
objects = [
    {
        "part_id": index + 1,
        "material_index": index,
        "name": material["name"],
        "color": material["colour"],
        "bbox_min": [0, 0, 0],
        "bbox_max": [48, 60, 1.6],
        "center": [24, 30, 0.8],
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
    "bbox_min": [0, 0, 0],
    "bbox_max": [48, 60, 1.6],
    "total_vertices": 400,
    "total_triangles": 800,
    "objects": objects,
}
base = {
    "printer_id": "bambu-a1-mini",
    "nozzle_size": "0.4",
    "build_plate_id": "textured-pei-plate",
    "title": "art",
    "project_role": "combined",
    "process_settings": {
        "initial_layer_height": "0.08",
        "initial_layer_print_height": "0.08",
        "sparse_infill_density": "100%",
        "sparse_infill_pattern": "zig-zag",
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
    "plate_summary": {"bbox_all": [0, 0, 48, 60], "name": "art"},
    "facts": facts,
}
result = {}
for slicer, device in (
    ("BambuStudio", "BambuStudio:bbl:bambu-lab-a1-mini:0.4"),
    ("OrcaSlicer", "OrcaSlicer:bbl:bambu-lab-a1-mini:0.4"),
):
    payload = dict(base, slicer_id=slicer, device_profile_id=device)
    composed = json.loads(compose(json.dumps(payload)))
    project = composed["settings"]["project_settings"]
    plate = next(
        json.loads(part["content"])
        for part in composed["parts"]
        if part["path"] == "Metadata/plate_1.json"
    )
    result[slicer] = {
        "target": composed["target"],
        "project_keys": len(project),
        "printer_settings_id": project.get("printer_settings_id"),
        "print_settings_id": project.get("print_settings_id"),
        "filament_settings_id": project.get("filament_settings_id"),
        "layer_height": project.get("layer_height"),
        "enable_prime_tower": project.get("enable_prime_tower"),
        "sparse_infill_density": project.get("sparse_infill_density"),
        "parts": [part["path"] for part in composed["parts"]],
        "root_metadata": composed["root_model"].get("metadata"),
        "plate_summary": plate,
        "tower": composed["tower"],
    }
print(json.dumps(result))
`);

interface BridgeSlicerResult {
  target: {
    slicer_id: string;
    application_version: string;
    machine_uid: string;
    nozzle_uid: string;
    build_plate_uid: string;
  };
  project_keys: number;
  printer_settings_id: string;
  print_settings_id: string;
  filament_settings_id: string[];
  layer_height: string;
  enable_prime_tower: string;
  sparse_infill_density: string;
  parts: string[];
  root_metadata: Array<{ name: string; value: string }>;
  plate_summary: {
    bbox_all: number[];
    filament_colors: string[];
    nozzle_diameter: number;
    bed_type: string;
    bbox_objects: Array<{ layer_height: number }>;
  };
  tower: { available: boolean; tower: { width_mm: number } | null };
}

const result = BRIDGE_RESULT as Record<"BambuStudio" | "OrcaSlicer", BridgeSlicerResult>;

describe("local FatCat bridge", () => {
  it("resolves the BambuStudio target through the shared adapter", () => {
    expect(result.BambuStudio.target).toEqual({
      slicer_id: "BambuStudio",
      application_version: "02.09.01.70",
      machine_uid: "bambu-lab:a1-mini",
      nozzle_uid: "nozzle:0.4mm",
      build_plate_uid: "plate:textured-pei",
    });
    expect(result.BambuStudio.printer_settings_id).toBe(
      "Bambu Lab A1 mini 0.4 nozzle",
    );
    expect(result.BambuStudio.print_settings_id).toBe("0.20mm Standard @BBL A1M");
    expect(result.BambuStudio.filament_settings_id).toHaveLength(4);
    expect(result.BambuStudio.layer_height).toBe("0.08");
    expect(result.BambuStudio.enable_prime_tower).toBe("1");
    expect(result.BambuStudio.sparse_infill_density).toBe("100%");
    expect(result.BambuStudio.parts).toEqual(
      expect.arrayContaining([
        "Metadata/model_settings.config",
        "Metadata/project_settings.config",
        "Metadata/slice_info.config",
        "Metadata/filament_sequence.json",
        "Metadata/cut_information.xml",
        "Metadata/layer_config_ranges.xml",
        "Metadata/plate_1.json",
        "Metadata/plate_1_small.png",
      ]),
    );
    expect(result.BambuStudio.root_metadata).toEqual(
      expect.arrayContaining([
        { name: "Application", value: "BambuStudio-02.09.01.70" },
        { name: "BambuStudio:3mfVersion", value: "1" },
      ]),
    );
    expect(result.BambuStudio.plate_summary.bbox_all).toEqual([0, 0, 48, 60]);
    expect(result.BambuStudio.plate_summary.filament_colors).toHaveLength(4);
    expect(result.BambuStudio.plate_summary.nozzle_diameter).toBe(0.4);
    expect(result.BambuStudio.plate_summary.bbox_objects[0].layer_height).toBe(0.08);
    expect(result.BambuStudio.plate_summary.bed_type).toBe("Textured PEI Plate");
  });

  it("composes the OrcaSlicer target from the same shared adapter", () => {
    expect(result.OrcaSlicer.target).toEqual({
      slicer_id: "OrcaSlicer",
      application_version: "2.4.2",
      machine_uid: "bambu-lab:a1-mini",
      nozzle_uid: "nozzle:0.4mm",
      build_plate_uid: "plate:textured-pei",
    });
    expect(result.OrcaSlicer.printer_settings_id).toBe(
      "Bambu Lab A1 mini 0.4 nozzle",
    );
    expect(result.OrcaSlicer.print_settings_id).toBe("0.20mm Standard @BBL A1M");
    expect(result.OrcaSlicer.filament_settings_id).toHaveLength(4);
    expect(result.OrcaSlicer.layer_height).toBe("0.08");
    expect(result.OrcaSlicer.enable_prime_tower).toBe("1");
    expect(result.OrcaSlicer.parts).toContain(
      "Metadata/project_settings.config",
    );
    expect(result.OrcaSlicer.parts).not.toContain(
      "Metadata/filament_sequence.json",
    );
    expect(result.OrcaSlicer.parts).not.toContain(
      "Metadata/cut_information.xml",
    );
    expect(result.OrcaSlicer.parts).toContain(
      "Metadata/layer_config_ranges.xml",
    );
    expect(result.OrcaSlicer.root_metadata).toEqual(
      expect.arrayContaining([
        { name: "Application", value: "BambuStudio-02.06.00.51" },
        { name: "OrcaSlicer", value: "2.4.2" },
        { name: "BambuStudio:3mfVersion", value: "1" },
      ]),
    );
    expect(result.OrcaSlicer.plate_summary.filament_colors).toHaveLength(4);
    expect(result.OrcaSlicer.plate_summary.nozzle_diameter).toBe(0.4);
    expect(result.OrcaSlicer.plate_summary.bed_type).toBe("Textured PEI Plate");
  });
});
