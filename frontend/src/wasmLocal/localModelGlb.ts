/*
 * Browser glue between the mesh worker and the shared Scene3D viewer.
 *
 * The worker already returns the validated `viewerMeshes` it wrote into the
 * 3MF. Re-encoding those arrays with Three's existing GLTFExporter lets Scene3D
 * keep its renderer, lighting, controls and GLB loading path instead of
 * parsing the archive again or mounting a second Three.js scene.
 */

import * as THREE from "three";
import { GLTFExporter } from "three/examples/jsm/exporters/GLTFExporter.js";
import type { LocalViewerMesh } from "./localExport";

/**
 * A separate-backing package also contains a backing plate. The colour/model
 * plate is the printable preview, matching the 2D layer maps. Fall back to the
 * full list only when a result has no colour geometry.
 */
export function selectLocalPreviewMeshes(
  meshes: LocalViewerMesh[],
): LocalViewerMesh[] {
  const colorMeshes = meshes.filter((mesh) => mesh.role !== "backing");
  return colorMeshes.length > 0 ? colorMeshes : meshes;
}

/**
 * Encode the worker's viewer meshes as a binary GLB. The local mesher prints
 * the colour face on the build plate and builds the backing above it, so
 * mirror Z and reverse the triangle winding to present the colour face to
 * Scene3D's camera, which looks down from +Z.
 */
export async function buildLocalModelGlb(
  meshes: LocalViewerMesh[],
): Promise<Blob> {
  const group = new THREE.Group();
  const geometries: THREE.BufferGeometry[] = [];
  const materials: THREE.Material[] = [];

  try {
    for (const item of selectLocalPreviewMeshes(meshes)) {
      const positions = Float32Array.from(item.positions);
      for (let offset = 2; offset < positions.length; offset += 3) {
        positions[offset] = -positions[offset];
      }
      const indices = Uint32Array.from(item.indices);
      for (let offset = 0; offset < indices.length; offset += 3) {
        const second = indices[offset + 1];
        indices[offset + 1] = indices[offset + 2];
        indices[offset + 2] = second;
      }

      const geometry = new THREE.BufferGeometry();
      geometry.setAttribute("position", new THREE.BufferAttribute(positions, 3));
      geometry.setIndex(new THREE.BufferAttribute(indices, 1));
      geometry.computeVertexNormals();
      geometry.computeBoundingSphere();

      const material = new THREE.MeshStandardMaterial({
        name: item.name,
        color: new THREE.Color(item.color),
        roughness: 0.8,
        metalness: 0,
      });
      const mesh = new THREE.Mesh(geometry, material);
      mesh.name = item.name;
      group.add(mesh);
      geometries.push(geometry);
      materials.push(material);
    }

    if (group.children.length === 0) {
      throw new Error("Local result has no viewer meshes");
    }

    const exported = await new GLTFExporter().parseAsync(group, {
      binary: true,
      onlyVisible: true,
    });
    if (!(exported instanceof ArrayBuffer)) {
      throw new Error("GLTFExporter did not return a binary GLB");
    }
    return new Blob([exported], { type: "model/gltf-binary" });
  } finally {
    for (const geometry of geometries) geometry.dispose();
    for (const material of materials) material.dispose();
    group.clear();
  }
}

/** Browser capability check; Scene3D owns the actual WebGL context. */
export function canUseLocalModelWebGL(): boolean {
  if (typeof WebGLRenderingContext === "undefined") return false;
  try {
    const probe = document.createElement("canvas");
    const context = probe.getContext("webgl2") ?? probe.getContext("webgl");
    if (!context) return false;
    context.getExtension("WEBGL_lose_context")?.loseContext();
    return true;
  } catch {
    return false;
  }
}
