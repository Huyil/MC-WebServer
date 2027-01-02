import * as THREE from 'three';

/**
 * Vanilla-like baked per-face diffuse shading shared by all entity renderers.
 * Matches VoxelMesher's block face constants so mobs, players and GeckoLib models sit in the
 * same light range as the unlit vertex-colored world mesh (no dependency on scene lights).
 */
export const ENTITY_FACE_SHADE = {
  up: 1.0,
  down: 0.52,
  north: 0.84,
  south: 0.84,
  east: 0.72,
  west: 0.72,
} as const;

/** Three.js BoxGeometry face order: +X, -X, +Y, -Y, +Z, -Z. */
export const BOX_FACE_SHADES: readonly number[] = [
  ENTITY_FACE_SHADE.east,
  ENTITY_FACE_SHADE.west,
  ENTITY_FACE_SHADE.up,
  ENTITY_FACE_SHADE.down,
  ENTITY_FACE_SHADE.south,
  ENTITY_FACE_SHADE.north,
];

/**
 * Writes a per-face grayscale vertex color attribute onto a BoxGeometry so a
 * MeshBasicMaterial({ vertexColors: true }) renders baked directional shading.
 */
export function applyBakedBoxShading<T extends THREE.BufferGeometry>(geo: T): T {
  const pos = geo.getAttribute('position');
  const count = pos ? pos.count : 24;
  const colors = new Float32Array(count * 3);
  for (let i = 0; i < count; i++) {
    const face = Math.min(5, Math.floor(i / 4));
    const shade = BOX_FACE_SHADES[face];
    colors[i * 3] = shade;
    colors[i * 3 + 1] = shade;
    colors[i * 3 + 2] = shade;
  }
  geo.setAttribute('color', new THREE.BufferAttribute(colors, 3));
  return geo;
}
