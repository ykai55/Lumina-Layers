import { zipSync } from "fflate";
import { describe, expect, it } from "vitest";

import { parseLocalPreview3mf } from "../local3mfPreview";

const encoder = new TextEncoder();

const ROOT_MODEL = `<?xml version="1.0" encoding="UTF-8"?>
<model unit="millimeter" xmlns="http://schemas.microsoft.com/3dmanufacturing/core/2015/02" xmlns:p="http://schemas.microsoft.com/3dmanufacturing/production/2015/06">
  <resources>
    <object id="7" type="model" name="Lumina assembly">
      <components>
        <component p:path="/3D/Objects/object_1.model" objectid="1" />
        <component p:path="/3D/Objects/object_1.model" objectid="2" />
      </components>
    </object>
  </resources>
  <build>
    <item objectid="7" printable="1" />
  </build>
</model>`;

const PARTS_MODEL = `<?xml version="1.0" encoding="UTF-8"?>
<model unit="millimeter" xmlns="http://schemas.microsoft.com/3dmanufacturing/core/2015/02">
  <resources>
    <object id="1" type="model" name="Object one">
      <mesh>
        <vertices>
          <vertex x="0" y="0" z="0" />
          <vertex x="2" y="0" z="0" />
          <vertex x="0" y="1" z="0" />
        </vertices>
        <triangles>
          <triangle v1="0" v2="1" v3="2" />
        </triangles>
      </mesh>
    </object>
    <object id="2" type="model" name="Object two">
      <mesh>
        <vertices>
          <vertex x="0" y="0" z="0.4" />
          <vertex x="2" y="0" z="0.4" />
          <vertex x="0" y="1" z="0.4" />
        </vertices>
        <triangles>
          <triangle v1="0" v2="1" v3="2" />
        </triangles>
      </mesh>
    </object>
  </resources>
  <build />
</model>`;

const MODEL_SETTINGS = `<?xml version="1.0" encoding="UTF-8"?>
<config>
  <object id="7">
    <part id="1" subtype="normal_part">
      <metadata key="name" value="Red source" />
      <metadata key="source_object_id" value="1" />
      <metadata key="extruder" value="2" />
    </part>
    <part id="2" subtype="normal_part">
      <metadata key="name" value="White source" />
      <metadata key="source_object_id" value="2" />
      <metadata key="extruder" value="1" />
    </part>
  </object>
</config>`;

function productionFiles(): Record<string, Uint8Array> {
  return {
    "3D/3dmodel.model": encoder.encode(ROOT_MODEL),
    "3D/Objects/object_1.model": encoder.encode(PARTS_MODEL),
    "Metadata/model_settings.config": encoder.encode(MODEL_SETTINGS),
    "Metadata/project_settings.config": encoder.encode(JSON.stringify({
      filament_colour: ["#112233", "#AABBCC"],
    })),
    "Metadata/plate_1.png": new Uint8Array([137, 80, 78, 71]),
  };
}

function coreFiles(): Record<string, Uint8Array> {
  const coreModel = `<?xml version="1.0" encoding="UTF-8"?>
<model unit="millimeter" xmlns="http://schemas.microsoft.com/3dmanufacturing/core/2015/02">
  <resources>
    <object id="1" type="model" name="Core part">
      <mesh>
        <vertices>
          <vertex x="0" y="0" z="0" />
          <vertex x="2" y="0" z="0" />
          <vertex x="0" y="1" z="0" />
        </vertices>
        <triangles>
          <triangle v1="0" v2="1" v3="2" />
        </triangles>
      </mesh>
    </object>
  </resources>
  <build>
    <item objectid="1" printable="1" />
  </build>
</model>`;
  return {
    "3D/3dmodel.model": encoder.encode(coreModel),
    "Metadata/project_settings.config": encoder.encode(JSON.stringify({
      filament_colour: ["#445566"],
    })),
  };
}

describe("parseLocalPreview3mf", () => {
  it("resolves the assembly components and maps each part to its filament colour", () => {
    const scene = parseLocalPreview3mf(zipSync(productionFiles()));

    expect(scene.parts).toHaveLength(2);
    expect(scene.vertexCount).toBe(6);
    expect(scene.triangleCount).toBe(2);
    expect(scene.materialCount).toBe(2);
    expect(scene.bounds.min).toEqual([0, 0, 0]);
    expect(scene.bounds.max[0]).toBe(2);
    expect(scene.bounds.max[1]).toBe(1);
    expect(scene.bounds.max[2]).toBeCloseTo(0.4);

    expect(scene.parts[0]).toMatchObject({
      name: "Red source",
      color: "#AABBCC",
      materialIndex: 1,
    });
    expect(scene.parts[1]).toMatchObject({
      name: "White source",
      color: "#112233",
      materialIndex: 0,
    });
    expect(scene.parts[0].positions).toBeInstanceOf(Float32Array);
    expect(scene.parts[0].indices).toBeInstanceOf(Uint16Array);
    expect(Array.from(scene.parts[0].indices)).toEqual([0, 1, 2]);
  });

  it("falls back to filament order when model settings are absent", () => {
    const files = productionFiles();
    delete files["Metadata/model_settings.config"];

    const scene = parseLocalPreview3mf(zipSync(files));

    expect(scene.parts).toHaveLength(2);
    expect(scene.parts[0]).toMatchObject({
      name: "Object one",
      color: "#112233",
      materialIndex: -1,
    });
    expect(scene.parts[1]).toMatchObject({
      name: "Object two",
      color: "#AABBCC",
      materialIndex: -1,
    });
  });

  it("previews a core 3MF that places its mesh directly in the build", () => {
    const scene = parseLocalPreview3mf(zipSync(coreFiles()));

    expect(scene.parts).toHaveLength(1);
    expect(scene.parts[0]).toMatchObject({
      name: "Core part",
      color: "#445566",
      materialIndex: -1,
    });
    expect(scene.triangleCount).toBe(1);
  });

  it("uses default preview colours when the package has no filament colours", () => {
    const files = productionFiles();
    delete files["Metadata/model_settings.config"];
    delete files["Metadata/project_settings.config"];

    const scene = parseLocalPreview3mf(zipSync(files));

    expect(scene.parts[0].color).toBe("#E5E7EB");
    expect(scene.parts[1].color).toBe("#F87171");
  });

  it("previews the colour project inside a separate-backing ZIP", () => {
    const modelProject = zipSync(productionFiles());
    const backingProject = zipSync({
      "3D/3dmodel.model": encoder.encode(`<?xml version="1.0" encoding="UTF-8"?>
<model unit="millimeter" xmlns="http://schemas.microsoft.com/3dmanufacturing/core/2015/02">
  <resources>
    <object id="1" type="model" name="Backing">
      <mesh>
        <vertices>
          <vertex x="0" y="0" z="0" />
          <vertex x="2" y="0" z="0" />
          <vertex x="0" y="1" z="0" />
        </vertices>
        <triangles><triangle v1="0" v2="1" v3="2" /></triangles>
      </mesh>
    </object>
  </resources>
  <build><item objectid="1" printable="1" /></build>
</model>`),
    });
    const scene = parseLocalPreview3mf(zipSync({
      "plate_1_model.3mf": modelProject,
      "plate_2_backing.3mf": backingProject,
    }));

    expect(scene.parts).toHaveLength(2);
    expect(scene.parts[0].name).toBe("Red source");
    expect(scene.triangleCount).toBe(2);
  });

  it("rejects packages without a printable model", () => {
    expect(() => parseLocalPreview3mf(zipSync({
      "readme.txt": encoder.encode("not a 3mf"),
    }))).toThrow(/3dmodel/);
  });

  it("rejects a triangle that points past the vertex list", () => {
    const files = coreFiles();
    const broken = new TextDecoder().decode(files["3D/3dmodel.model"])
      .replace('v3="2"', 'v3="9"');
    files["3D/3dmodel.model"] = encoder.encode(broken);

    expect(() => parseLocalPreview3mf(zipSync(files))).toThrow(/triangle index/);
  });
});
