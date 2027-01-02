import * as THREE from 'three';
import type { BlockStateInfo, WorldSnapshot } from '@wmp/protocol';
import { clientAssets } from '../lib/assets';
import { concatGeometries } from './BlockDropMeshes';
import { buildWorldMeshes } from './VoxelMesher';

const MAX_CACHED = 48;

function hasVerts(g: THREE.BufferGeometry): boolean {
  return (g.getAttribute('position')?.count ?? 0) > 0;
}

/**
 * Meshes a single predicted block state with the real vanilla/modded block model pipeline, so a
 * slab / stair / fence / door / plant ghost shows its actual shape instead of a full cube.
 * Returns null for dynamically rendered blocks (GeckoLib / Create OBJ / AE2 cable bus / ...) that
 * the voxel mesher intentionally skips; callers fall back to a translucent cube.
 */
function buildGhostGeometry(state: BlockStateInfo): THREE.BufferGeometry | null {
  if (!clientAssets.blockAtlas) return null;
  try {
    const snap = {
      dimension: 'minecraft:overworld',
      origin: { x: 0, y: 0, z: 0 },
      size: [1, 1, 1],
      spawn: { x: 0, y: 0, z: 0 },
      bounds: { minX: 0, minY: 0, minZ: 0, maxX: 1, maxY: 1, maxZ: 1 },
      palette: [{ id: 'minecraft:air', shape: 'cube' }, state],
      blocks: [1],
      blockEntities: {},
      droppedItems: [],
      revision: 0,
    } as unknown as WorldSnapshot;
    const built = buildWorldMeshes(snap);
    const all = [built.opaque, built.transparent, built.unknown];
    const parts = all.filter(hasVerts);
    if (parts.length === 0) {
      for (const g of all) g.dispose();
      return null;
    }
    const geometry = concatGeometries(parts);
    for (const g of all) {
      if (!parts.includes(g)) g.dispose();
    }
    if (!geometry) return null;
    // buildWorldMeshes emits the single block in cell space 0..1; center it so the preview group
    // can be positioned at the target block's center.
    geometry.translate(-0.5, -0.5, -0.5);
    geometry.computeBoundingSphere();
    return geometry;
  } catch {
    return null;
  }
}

/**
 * Placement ghost rendered with the predicted block's real model geometry and textures, tinted
 * mint-green and made translucent. Falls back to the legacy translucent cube when a block has no
 * static voxel model (or while the atlas texture is not ready yet).
 */
export class BlockGhostPreview {
  readonly group = new THREE.Group();
  private readonly textured: THREE.Mesh;
  private readonly texturedMat: THREE.MeshBasicMaterial;
  private readonly fallback: THREE.Mesh;
  private readonly fallbackMat: THREE.MeshBasicMaterial;
  private readonly cache = new Map<string, THREE.BufferGeometry | null>();
  private modelsRef: unknown = null;
  private atlasIndexRef: unknown = null;
  private currentKey = '';
  private currentGeo: THREE.BufferGeometry | null = null;
  private readonly placeholderGeo = new THREE.BufferGeometry();
  private disposed = false;

  constructor() {
    this.group.visible = false;
    this.group.renderOrder = 8;
    // Additive mint hologram: real atlas texture and vertex colours add up to a glowing tinted
    // model, clearly visible over dark sky and grass while still reading as a placement preview.
    this.texturedMat = new THREE.MeshBasicMaterial({
      map: null,
      vertexColors: true,
      color: 0xb9ffd9,
      transparent: true,
      opacity: 0.72,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
      alphaTest: 0.05,
      side: THREE.FrontSide,
    });
    this.textured = new THREE.Mesh(this.placeholderGeo, this.texturedMat);
    this.textured.visible = false;
    this.textured.renderOrder = 8;
    this.group.add(this.textured);

    this.fallbackMat = new THREE.MeshBasicMaterial({
      color: '#53f2a8',
      transparent: true,
      opacity: 0.28,
      depthWrite: false,
    });
    this.fallback = new THREE.Mesh(new THREE.BoxGeometry(1.005, 1.005, 1.005), this.fallbackMat);
    this.fallback.visible = false;
    this.fallback.renderOrder = 7;
    this.group.add(this.fallback);
  }

  /**
   * Updates the visible preview for a predicted state. Returns true when the real textured shape
   * is shown, false when the cube fallback (or nothing) is shown.
   */
  update(state: BlockStateInfo | null, atlasTexture: THREE.Texture | null): boolean {
    if (this.disposed) return false;
    if (!state) {
      this.textured.visible = false;
      this.fallback.visible = false;
      this.group.visible = false;
      return false;
    }
    const models = clientAssets.blockModels;
    const atlasIndex = clientAssets.blockAtlas;
    if (models !== this.modelsRef || atlasIndex !== this.atlasIndexRef) {
      this.modelsRef = models;
      this.atlasIndexRef = atlasIndex;
      for (const geo of this.cache.values()) geo?.dispose();
      this.cache.clear();
      this.currentKey = '';
      this.currentGeo = null;
    }
    if (!atlasTexture) {
      // Atlas texture not ready yet: show the fallback cube; rebuild as soon as it becomes available.
      this.currentKey = '';
      this.currentGeo = null;
      this.textured.visible = false;
      this.fallback.visible = true;
      this.group.visible = true;
      return false;
    }
    if (this.texturedMat.map !== atlasTexture) {
      this.texturedMat.map = atlasTexture;
      this.texturedMat.needsUpdate = true;
    }
    const key = `${state.id}|${JSON.stringify(state.props ?? {})}`;
    if (key !== this.currentKey) {
      this.currentKey = key;
      let geo = this.cache.get(key);
      if (geo === undefined) {
        // The held item's model may not be part of the loaded world palette yet; request its shard
        // and rebuild automatically once clientAssets notifies (assetVersion bump).
        if (models && !models.states[state.id]) void clientAssets.ensureBlockModels([state.id]);
        geo = buildGhostGeometry(state);
        if (this.cache.size >= MAX_CACHED) {
          const oldest = this.cache.keys().next().value;
          if (typeof oldest === 'string') {
            this.cache.get(oldest)?.dispose();
            this.cache.delete(oldest);
          }
        }
        this.cache.set(key, geo);
      }
      this.currentGeo = geo ?? null;
      if (this.currentGeo) {
        this.textured.geometry = this.currentGeo;
      }
    }
    const showTextured = Boolean(this.currentGeo && this.texturedMat.map);
    this.textured.visible = showTextured;
    this.fallback.visible = !showTextured;
    this.group.visible = true;
    return showTextured;
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    for (const geo of this.cache.values()) geo?.dispose();
    this.cache.clear();
    this.currentGeo = null;
    this.placeholderGeo.dispose();
    this.texturedMat.dispose();
    this.fallbackMat.dispose();
    this.fallback.geometry.dispose();
  }
}
