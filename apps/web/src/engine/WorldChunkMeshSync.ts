import * as THREE from 'three';
import type { BlockStateInfo, WorldSnapshot } from '@wmp/protocol';
import { clientAssets } from '../lib/assets';
import {
  WorldChunkMesher,
  diffWorldChunkHashes,
  hashWorldChunk,
  listWorldChunks,
  type WorldChunkGeometry,
  type WorldChunkInfo,
} from './VoxelMesher';

export interface WorldChunkMeshEntry {
  cx: number;
  cz: number;
  hash: number;
  solid: THREE.Mesh | null;
  opaque: THREE.Mesh | null;
  transparent: THREE.Mesh | null;
  unknown: THREE.Mesh | null;
  nonAirCount: number;
  sumX: number;
  sumY: number;
  sumZ: number;
}

interface WorldMeshAssetSig {
  atlas: unknown;
  atlasImage: unknown;
  blockFaces: unknown;
  blockModels: unknown;
  modelCount: number;
  stateCount: number;
  geckoManifest: unknown;
  objManifest: unknown;
}

export interface WorldMeshMeta {
  dimension: string;
  originX: number;
  originY: number;
  originZ: number;
  sx: number;
  sy: number;
  sz: number;
  palette: BlockStateInfo[];
  paletteLength: number;
  blocksRef: WeakRef<number[]>;
  assetSig: WorldMeshAssetSig;
  hashes: Map<string, number>;
}

/** Subset of WorldCanvas's scene state used by the incremental block-mesh cache. */
export interface WorldChunkMeshScene {
  worldGroup: THREE.Group;
  pickTargets: THREE.Object3D[];
  atlasTexture: THREE.Texture | null;
  atlasImageEl: HTMLImageElement | null;
  worldSolidMaterial: THREE.MeshBasicMaterial | null;
  worldOpaqueMaterial: THREE.MeshBasicMaterial | null;
  worldTransparentMaterial: THREE.MeshBasicMaterial | null;
  worldUnknownMaterial: THREE.MeshBasicMaterial | null;
  worldChunks: Map<string, WorldChunkMeshEntry>;
  worldMeshMeta: WorldMeshMeta | null;
}

export interface WorldChunkMeshSyncResult {
  /** Set only on a full rebuild; used for one-time initial camera centering. */
  centroid: THREE.Vector3 | null;
  mode: 'full' | 'incremental' | 'none';
  rebuiltChunks: number;
}

function getWorldMeshAssetSig(): WorldMeshAssetSig {
  const models = clientAssets.blockModels;
  return {
    atlas: clientAssets.blockAtlas,
    atlasImage: clientAssets.atlasImageEl,
    blockFaces: clientAssets.blockFaces,
    blockModels: models,
    modelCount: models?.models.length ?? 0,
    stateCount: models ? Object.keys(models.states).length : 0,
    geckoManifest: clientAssets.geckoManifest,
    objManifest: clientAssets.objManifest,
  };
}

function sameWorldMeshAssetSig(a: WorldMeshAssetSig, b: WorldMeshAssetSig): boolean {
  return (
    a.atlas === b.atlas &&
    a.atlasImage === b.atlasImage &&
    a.blockFaces === b.blockFaces &&
    a.blockModels === b.blockModels &&
    a.modelCount === b.modelCount &&
    a.stateCount === b.stateCount &&
    a.geckoManifest === b.geckoManifest &&
    a.objManifest === b.objManifest
  );
}

/**
 * True when `next` keeps every previous palette entry at the same index (applyWorldDelta only
 * appends entries, and copies existing entry references). Snapshot swaps usually fail this check
 * and take the full-rebuild path, which is what we want because palette indices may be renumbered.
 */
function isPaletteExtension(prev: BlockStateInfo[], next: BlockStateInfo[]): boolean {
  if (next.length < prev.length) return false;
  for (let i = 0; i < prev.length; i++) {
    if (next[i] !== prev[i]) return false;
  }
  return true;
}

function syncWorldAtlasTexture(ctx: WorldChunkMeshScene): void {
  const atlasImg = clientAssets.atlasImageEl;
  if (!atlasImg || ctx.atlasImageEl === atlasImg) return;
  ctx.atlasTexture?.dispose();
  const tex = new THREE.Texture(atlasImg);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.magFilter = THREE.NearestFilter;
  tex.minFilter = THREE.NearestFilter;
  tex.generateMipmaps = false;
  tex.needsUpdate = true;
  ctx.atlasTexture = tex;
  ctx.atlasImageEl = atlasImg;
  if (ctx.worldSolidMaterial) {
    ctx.worldSolidMaterial.map = tex;
    ctx.worldSolidMaterial.needsUpdate = true;
  }
  if (ctx.worldOpaqueMaterial) {
    ctx.worldOpaqueMaterial.map = tex;
    ctx.worldOpaqueMaterial.needsUpdate = true;
  }
  if (ctx.worldTransparentMaterial) {
    ctx.worldTransparentMaterial.map = tex;
    ctx.worldTransparentMaterial.needsUpdate = true;
  }
}

/**
 * Patches MeshBasicMaterial for 0-padding texture atlases under 4x MSAA:
 * 1. Promotes `vMapUv` to `centroid varying` so WebGL2 MSAA never extrapolates UVs outside triangle edges.
 * 2. Clamps every fragment sample strictly inside its per-quad `aUvBounds` tile rect (or repeats
 *    inside `aUvBounds` for 2D greedy-merged flat faces when `aUvBounds.x > aUvBounds.z`).
 * Makes atlas bleeding seams across adjacent 16x16 tiles mathematically impossible at any angle/distance.
 */
function patchAtlasClampMaterial(mat: THREE.MeshBasicMaterial, cacheKey: string): THREE.MeshBasicMaterial {
  mat.customProgramCacheKey = () => cacheKey;
  mat.onBeforeCompile = (shader) => {
    shader.vertexShader = shader.vertexShader
      .replace(
        '#include <uv_pars_vertex>',
        `#include <uv_pars_vertex>
attribute vec4 aUvBounds;
varying vec4 vUvBounds;`,
      )
      .replace(
        '#include <uv_vertex>',
        `#include <uv_vertex>
vUvBounds = aUvBounds;`,
      );

    shader.fragmentShader = shader.fragmentShader
      .replace(
        '#include <map_pars_fragment>',
        `#include <map_pars_fragment>
varying vec4 vUvBounds;`,
      )
      .replace(
        '#include <map_fragment>',
        `#ifdef USE_MAP
  vec2 wmpSampledUv;
  if ( vUvBounds.x > vUvBounds.z ) {
    vec2 tileFrac = clamp( fract( vMapUv ), 0.001, 0.999 );
    wmpSampledUv = vec2(
      mix( vUvBounds.z, vUvBounds.x, tileFrac.x ),
      mix( vUvBounds.w, vUvBounds.y, tileFrac.y )
    );
  } else {
    wmpSampledUv = clamp( vMapUv, vUvBounds.xy, vUvBounds.zw );
  }
  vec4 sampledDiffuseColor = texture2D( map, wmpSampledUv );
  #ifdef DECODE_VIDEO_TEXTURE
    sampledDiffuseColor = sRGBTransferEOTF( sampledDiffuseColor );
  #endif
  diffuseColor *= sampledDiffuseColor;
#endif`,
      );
  };
  return mat;
}

function ensureWorldMaterials(ctx: WorldChunkMeshScene): void {
  if (!ctx.worldUnknownMaterial) {
    ctx.worldUnknownMaterial = new THREE.MeshBasicMaterial({ vertexColors: true });
  }
  if (!ctx.atlasTexture) return;
  if (!ctx.worldSolidMaterial) {
    // Solid opaque blocks have no alpha cutouts -> omit alphaTest so GPU Early-Z stays enabled!
    ctx.worldSolidMaterial = patchAtlasClampMaterial(
      new THREE.MeshBasicMaterial({
        map: ctx.atlasTexture,
        vertexColors: true,
      }),
      'wmp-world-solid-atlas-clamp-v1',
    );
  } else if (ctx.worldSolidMaterial.map !== ctx.atlasTexture) {
    ctx.worldSolidMaterial.map = ctx.atlasTexture;
    ctx.worldSolidMaterial.needsUpdate = true;
  }
  if (!ctx.worldOpaqueMaterial) {
    ctx.worldOpaqueMaterial = patchAtlasClampMaterial(
      new THREE.MeshBasicMaterial({
        map: ctx.atlasTexture,
        vertexColors: true,
        alphaTest: 0.45,
      }),
      'wmp-world-cutout-atlas-clamp-v1',
    );
  } else if (ctx.worldOpaqueMaterial.map !== ctx.atlasTexture) {
    ctx.worldOpaqueMaterial.map = ctx.atlasTexture;
    ctx.worldOpaqueMaterial.needsUpdate = true;
  }
  if (!ctx.worldTransparentMaterial) {
    ctx.worldTransparentMaterial = patchAtlasClampMaterial(
      new THREE.MeshBasicMaterial({
        map: ctx.atlasTexture,
        vertexColors: true,
        transparent: true,
        opacity: 0.78,
        depthWrite: false,
        side: THREE.FrontSide,
        polygonOffset: true,
        polygonOffsetFactor: 1,
        polygonOffsetUnits: 1,
      }),
      'wmp-world-trans-atlas-clamp-v1',
    );
  } else if (ctx.worldTransparentMaterial.map !== ctx.atlasTexture) {
    ctx.worldTransparentMaterial.map = ctx.atlasTexture;
    ctx.worldTransparentMaterial.needsUpdate = true;
  }
}

function disposeChunkEntry(ctx: WorldChunkMeshScene, entry: WorldChunkMeshEntry): void {
  for (const mesh of [entry.solid, entry.opaque, entry.transparent, entry.unknown]) {
    if (!mesh) continue;
    ctx.worldGroup.remove(mesh);
    mesh.geometry.dispose();
  }
  entry.solid = null;
  entry.opaque = null;
  entry.transparent = null;
  entry.unknown = null;
}

function attachChunkGeometry(
  ctx: WorldChunkMeshScene,
  entry: WorldChunkMeshEntry,
  built: WorldChunkGeometry,
): void {
  if (ctx.atlasTexture && ctx.worldSolidMaterial && built.solid.getAttribute('position').count > 0) {
    const mesh = new THREE.Mesh(built.solid, ctx.worldSolidMaterial);
    mesh.position.set(built.offsetX, built.offsetY, built.offsetZ);
    ctx.worldGroup.add(mesh);
    entry.solid = mesh;
  } else {
    built.solid.dispose();
  }

  if (ctx.atlasTexture && ctx.worldOpaqueMaterial && built.opaque.getAttribute('position').count > 0) {
    const mesh = new THREE.Mesh(built.opaque, ctx.worldOpaqueMaterial);
    mesh.position.set(built.offsetX, built.offsetY, built.offsetZ);
    ctx.worldGroup.add(mesh);
    entry.opaque = mesh;
  } else {
    built.opaque.dispose();
  }

  if (ctx.atlasTexture && ctx.worldTransparentMaterial && built.transparent.getAttribute('position').count > 0) {
    const mesh = new THREE.Mesh(built.transparent, ctx.worldTransparentMaterial);
    mesh.position.set(built.offsetX, built.offsetY, built.offsetZ);
    mesh.renderOrder = 2;
    ctx.worldGroup.add(mesh);
    entry.transparent = mesh;
  } else {
    built.transparent.dispose();
  }

  if (ctx.worldUnknownMaterial && built.unknown.getAttribute('position').count > 0) {
    const mesh = new THREE.Mesh(built.unknown, ctx.worldUnknownMaterial);
    mesh.position.set(built.offsetX, built.offsetY, built.offsetZ);
    ctx.worldGroup.add(mesh);
    entry.unknown = mesh;
  } else {
    built.unknown.dispose();
  }

  entry.cx = built.cx;
  entry.cz = built.cz;
  entry.hash = built.hash;
  entry.nonAirCount = built.nonAirCount;
  entry.sumX = built.sumX;
  entry.sumY = built.sumY;
  entry.sumZ = built.sumZ;
}

function refreshPickTargets(ctx: WorldChunkMeshScene): void {
  const targets: THREE.Object3D[] = [];
  for (const entry of ctx.worldChunks.values()) {
    if (entry.solid) targets.push(entry.solid);
    if (entry.opaque) targets.push(entry.opaque);
    if (entry.transparent) targets.push(entry.transparent);
    if (entry.unknown) targets.push(entry.unknown);
  }
  ctx.pickTargets = targets;
}

/**
 * Keeps the world block meshes in sync with `world`.
 *
 * - Same layout/palette and the same `blocks` array reference (blockEntities-only updates such
 *   as `useBlock` opening a door/chest): no geometry work at all.
 * - Same layout and a compatible palette (world.delta): hash each 16x16 chunk (border included)
 *   and rebuild only chunks whose hash changed; everything else keeps its geometry/material.
 * - Snapshot swap / resize / palette renumbering / atlas or model assets changed: full rebuild.
 *
 * The first full rebuild returns the snapshot centroid so WorldCanvas can center the camera once.
 */
export function syncWorldBlockMeshes(
  ctx: WorldChunkMeshScene,
  world: WorldSnapshot,
): WorldChunkMeshSyncResult {
  const assetSig = getWorldMeshAssetSig();
  const meta = ctx.worldMeshMeta;
  const [sx, sy, sz] = world.size;
  const { origin, palette, blocks } = world;

  const layoutChanged =
    !meta ||
    meta.dimension !== world.dimension ||
    meta.originX !== origin.x ||
    meta.originY !== origin.y ||
    meta.originZ !== origin.z ||
    meta.sx !== sx ||
    meta.sy !== sy ||
    meta.sz !== sz;
  const assetChanged = !meta || !sameWorldMeshAssetSig(meta.assetSig, assetSig);
  const paletteCompatible = !meta || isPaletteExtension(meta.palette, palette);

  if (meta && !layoutChanged && !assetChanged && paletteCompatible && meta.blocksRef.deref() === blocks) {
    meta.palette = palette;
    meta.paletteLength = palette.length;
    return { centroid: null, mode: 'none', rebuiltChunks: 0 };
  }

  if (layoutChanged || assetChanged || !paletteCompatible) {
    for (const entry of ctx.worldChunks.values()) disposeChunkEntry(ctx, entry);
    ctx.worldChunks.clear();
    syncWorldAtlasTexture(ctx);
    ensureWorldMaterials(ctx);

    const chunks = listWorldChunks(world);
    const hashes = new Map<string, number>();
    const mesher = new WorldChunkMesher(world);
    let sumX = 0;
    let sumY = 0;
    let sumZ = 0;
    let nonAirCount = 0;

    for (const chunk of chunks) {
      const hash = hashWorldChunk(world, chunk);
      hashes.set(chunk.key, hash);
      const built = mesher.build(chunk, hash);
      const entry: WorldChunkMeshEntry = {
        cx: chunk.cx,
        cz: chunk.cz,
        hash,
        solid: null,
        opaque: null,
        transparent: null,
        unknown: null,
        nonAirCount: built.nonAirCount,
        sumX: built.sumX,
        sumY: built.sumY,
        sumZ: built.sumZ,
      };
      attachChunkGeometry(ctx, entry, built);
      ctx.worldChunks.set(chunk.key, entry);
      sumX += built.sumX;
      sumY += built.sumY;
      sumZ += built.sumZ;
      nonAirCount += built.nonAirCount;
    }

    refreshPickTargets(ctx);
    ctx.worldMeshMeta = {
      dimension: world.dimension,
      originX: origin.x,
      originY: origin.y,
      originZ: origin.z,
      sx,
      sy,
      sz,
      palette,
      paletteLength: palette.length,
      blocksRef: new WeakRef(blocks),
      assetSig,
      hashes,
    };
    const centroid =
      nonAirCount > 0
        ? new THREE.Vector3(sumX / nonAirCount, sumY / nonAirCount, sumZ / nonAirCount)
        : new THREE.Vector3(world.spawn.x + 0.5, world.spawn.y + 0.5, world.spawn.z + 0.5);
    return { centroid, mode: 'full', rebuiltChunks: chunks.length };
  }

  // Incremental update: same layout, compatible palette, mesh-relevant assets unchanged.
  const chunks = listWorldChunks(world);
  const nextHashes = new Map<string, number>();
  for (const chunk of chunks) nextHashes.set(chunk.key, hashWorldChunk(world, chunk));
  const diff = diffWorldChunkHashes(meta.hashes, nextHashes);
  if (!diff.changed) {
    meta.palette = palette;
    meta.paletteLength = palette.length;
    meta.blocksRef = new WeakRef(blocks);
    meta.hashes = nextHashes;
    return { centroid: null, mode: 'none', rebuiltChunks: 0 };
  }

  ensureWorldMaterials(ctx);
  const chunkByKey = new Map<string, WorldChunkInfo>();
  for (const chunk of chunks) chunkByKey.set(chunk.key, chunk);

  for (const key of diff.removed) {
    const entry = ctx.worldChunks.get(key);
    if (entry) {
      disposeChunkEntry(ctx, entry);
      ctx.worldChunks.delete(key);
    }
  }

  let mesher: WorldChunkMesher | null = null;
  for (const key of diff.dirty) {
    const chunk = chunkByKey.get(key);
    if (!chunk) continue;
    const hash = nextHashes.get(key) ?? hashWorldChunk(world, chunk);
    if (!mesher) mesher = new WorldChunkMesher(world);
    const built = mesher.build(chunk, hash);
    let entry = ctx.worldChunks.get(key);
    if (entry) {
      disposeChunkEntry(ctx, entry);
    } else {
      entry = {
        cx: chunk.cx,
        cz: chunk.cz,
        hash,
        solid: null,
        opaque: null,
        transparent: null,
        unknown: null,
        nonAirCount: 0,
        sumX: 0,
        sumY: 0,
        sumZ: 0,
      };
      ctx.worldChunks.set(key, entry);
    }
    attachChunkGeometry(ctx, entry, built);
  }

  refreshPickTargets(ctx);
  meta.palette = palette;
  meta.paletteLength = palette.length;
  meta.blocksRef = new WeakRef(blocks);
  meta.hashes = nextHashes;
  return { centroid: null, mode: 'incremental', rebuiltChunks: diff.dirty.size };
}

/** Disposes all chunk geometries and shared world materials (scene unmount). */
export function disposeWorldBlockMeshes(ctx: WorldChunkMeshScene): void {
  for (const entry of ctx.worldChunks.values()) disposeChunkEntry(ctx, entry);
  ctx.worldChunks.clear();
  ctx.pickTargets = [];
  ctx.worldMeshMeta = null;
  ctx.worldSolidMaterial?.dispose();
  ctx.worldOpaqueMaterial?.dispose();
  ctx.worldTransparentMaterial?.dispose();
  ctx.worldUnknownMaterial?.dispose();
  ctx.worldSolidMaterial = null;
  ctx.worldOpaqueMaterial = null;
  ctx.worldTransparentMaterial = null;
  ctx.worldUnknownMaterial = null;
  ctx.atlasTexture?.dispose();
  ctx.atlasTexture = null;
  ctx.atlasImageEl = null;
}
