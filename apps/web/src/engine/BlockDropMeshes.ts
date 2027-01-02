import * as THREE from 'three';
import type { WorldSnapshot } from '@wmp/protocol';
import { clientAssets } from '../lib/assets';
import { buildWorldMeshes } from './VoxelMesher';

interface CachedBlockMesh {
  geometry: THREE.BufferGeometry;
  material: THREE.MeshBasicMaterial;
  atlas: THREE.Texture;
}

const cache = new Map<string, CachedBlockMesh>();

function hasVerts(g: THREE.BufferGeometry): boolean {
  return (g.getAttribute('position')?.count ?? 0) > 0;
}

export function concatGeometries(parts: THREE.BufferGeometry[]): THREE.BufferGeometry | null {
  const valid = parts.filter(hasVerts);
  if (valid.length === 0) return null;
  if (valid.length === 1) return valid[0];
  const pos: number[] = [];
  const norm: number[] = [];
  const uv: number[] = [];
  const col: number[] = [];
  const idx: number[] = [];
  let offset = 0;
  for (const g of valid) {
    const p = g.getAttribute('position');
    const n = g.getAttribute('normal');
    const u = g.getAttribute('uv');
    const c = g.getAttribute('color');
    for (let i = 0; i < p.count; i++) {
      pos.push(p.getX(i), p.getY(i), p.getZ(i));
      norm.push(n.getX(i), n.getY(i), n.getZ(i));
      uv.push(u.getX(i), u.getY(i));
      col.push(c.getX(i), c.getY(i), c.getZ(i));
    }
    const ind = g.getIndex();
    if (ind) for (let i = 0; i < ind.count; i++) idx.push(ind.getX(i) + offset);
    else for (let i = 0; i < p.count; i++) idx.push(i + offset);
    offset += p.count;
  }
  const geom = new THREE.BufferGeometry();
  geom.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  geom.setAttribute('normal', new THREE.Float32BufferAttribute(norm, 3));
  geom.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  geom.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
  geom.setIndex(idx);
  geom.computeBoundingSphere();
  return geom;
}

/**
 * Builds (and caches) a centered, block-sized geometry for a dropped block item using the
 * vanilla block-model mesher. Returns null when the model isn't loaded yet or has no
 * atlas-backed geometry; callers fall back to the generic block cube.
 */
export function getBlockDropMesh(
  blockId: string,
  atlasTexture: THREE.Texture | null,
): { geometry: THREE.BufferGeometry; material: THREE.Material } | null {
  if (!atlasTexture) return null;
  const hit = cache.get(blockId);
  if (hit) {
    if (hit.atlas === atlasTexture) return hit;
    hit.geometry.dispose();
    hit.material.dispose();
    cache.delete(blockId);
  }
  const models = clientAssets.blockModels;
  if (!models?.states[blockId]) {
    void clientAssets.ensureBlockModels([blockId]);
    return null;
  }

  let built;
  try {
    const snap = {
      dimension: 'minecraft:overworld',
      origin: { x: 0, y: 0, z: 0 },
      size: [1, 1, 1],
      spawn: { x: 0, y: 0, z: 0 },
      bounds: { minX: 0, minY: 0, minZ: 0, maxX: 1, maxY: 1, maxZ: 1 },
      palette: [{ id: 'minecraft:air' }, { id: blockId }],
      blocks: [1],
      blockEntities: {},
      droppedItems: [],
      revision: 0,
    } as unknown as WorldSnapshot;
    built = buildWorldMeshes(snap);
  } catch {
    return null;
  }

  const opaqueCount = built.opaque.getAttribute('position')?.count ?? 0;
  const transCount = built.transparent.getAttribute('position')?.count ?? 0;
  built.unknown.dispose();
  if (opaqueCount === 0 && transCount === 0) {
    built.opaque.dispose();
    built.transparent.dispose();
    return null;
  }
  const parts = [built.opaque, built.transparent].filter(hasVerts);
  const geometry = concatGeometries(parts);
  for (const g of [built.opaque, built.transparent]) {
    if (!parts.includes(g)) g.dispose();
  }
  if (!geometry) return null;
  geometry.translate(-0.5, -0.5, -0.5);
  geometry.computeBoundingSphere();

  const translucent = transCount > 0;
  const material = new THREE.MeshBasicMaterial({
    map: atlasTexture,
    vertexColors: true,
    alphaTest: translucent ? 0.1 : 0.45,
    transparent: translucent,
    opacity: translucent ? 0.8 : 1,
    depthWrite: !translucent,
    side: THREE.FrontSide,
  });
  const entry: CachedBlockMesh = { geometry, material, atlas: atlasTexture };
  cache.set(blockId, entry);
  return entry;
}

/** Dispose cached block-drop meshes that are no longer referenced by any drop/display item. */
export function pruneBlockDropCache(activeIds: Set<string>): void {
  for (const [id, entry] of cache) {
    if (activeIds.has(id)) continue;
    entry.geometry.dispose();
    entry.material.dispose();
    cache.delete(id);
  }
}
