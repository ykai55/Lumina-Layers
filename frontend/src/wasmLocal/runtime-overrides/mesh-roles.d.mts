export interface MeshRoleMaterial {
  name: string;
  color: string;
  id?: number;
}

export interface MeshRoleMessage {
  width: number;
  height: number;
  labels: Int16Array;
  paletteRecipes: ArrayLike<number>;
  targetCount: number;
  materials: MeshRoleMaterial[];
  colorLayers: number;
  backingLayers: number;
  backingMaterial: number;
  pixelScaleMm: number;
  layerHeightMm: number;
}

export interface MeshRoleLayer {
  z0: number;
  z1: number;
  labels: Int16Array;
}

export interface MeshRoleModel {
  width: number;
  height: number;
  layers: MeshRoleLayer[];
  zEdges: number[];
  pixelScaleMm: number;
  layerHeightMm: number;
  materials: Array<MeshRoleMaterial & { id: number }>;
}

export function buildRoleModel(
  message: MeshRoleMessage,
  role: "combined" | "model" | "backing",
): MeshRoleModel;
