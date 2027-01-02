import type { WorldSnapshot } from '@wmp/protocol';

/** Vanilla-like player dimensions used by the client-side first-person prediction. */
export const PLAYER_HALF_WIDTH = 0.3;
export const PLAYER_HEIGHT = 1.8;
export const PLAYER_EYE_HEIGHT = 1.62;
export const PLAYER_SNEAK_EYE_HEIGHT = 1.27;

export interface VoxelCollider {
  solidAt(x: number, y: number, z: number): boolean;
  fluidAt(x: number, y: number, z: number): boolean;
}

export interface ControlInputState {
  forward: number;
  strafe: number;
  jump: boolean;
  sneak: boolean;
  sprint: boolean;
}

export interface PredictedPlayer {
  x: number;
  y: number;
  z: number;
  vx: number;
  vy: number;
  vz: number;
  /** Minecraft yaw in degrees: 0 = +Z, 90 = -X. */
  yaw: number;
  /** Minecraft pitch in degrees: positive looks down. */
  pitch: number;
  onGround: boolean;
  sneaking: boolean;
  inWater: boolean;
}

const NON_SOLID_SHAPES = new Set(['cross', 'torch', 'cable', 'fluid']);

/**
 * Builds a fast approximate block collision oracle from a world snapshot. Shapes that are not full
 * cubes (slabs/stairs) are treated as full blocks, which only affects client prediction; the server
 * remains authoritative and corrects the camera position when the two diverge.
 */
export function createVoxelCollider(world: WorldSnapshot): VoxelCollider {
  const { origin, size, palette, blocks } = world;
  const [sx, sy, sz] = size;
  const solidPalette = new Uint8Array(palette.length);
  const fluidPalette = new Uint8Array(palette.length);
  for (let i = 0; i < palette.length; i++) {
    const st = palette[i];
    const id = st?.id ?? '';
    if (id === 'minecraft:air' || id === 'minecraft:cave_air' || id === 'minecraft:void_air' || id === 'minecraft:structure_void') {
      solidPalette[i] = 0;
      fluidPalette[i] = 0;
      continue;
    }
    const shape = st?.shape ?? 'cube';
    solidPalette[i] = NON_SOLID_SHAPES.has(shape) ? 0 : 1;
    fluidPalette[i] = shape === 'fluid' || Boolean(st?.waterlogged) ? 1 : 0;
  }
  const ox = origin.x;
  const oy = origin.y;
  const oz = origin.z;
  const paletteAt = (x: number, y: number, z: number): number => {
    const lx = x - ox;
    const ly = y - oy;
    const lz = z - oz;
    if (lx < 0 || lx >= sx || lz < 0 || lz >= sz) return -2; // outside loaded area: wall
    if (ly < 0) return -2; // below world: solid
    if (ly >= sy) return -1; // above world: air
    return blocks[lx + sx * (lz + sz * ly)] | 0;
  };
  return {
    solidAt(x, y, z) {
      const idx = paletteAt(x, y, z);
      if (idx === -2) return true;
      if (idx < 0) return false;
      return solidPalette[idx] === 1;
    },
    fluidAt(x, y, z) {
      const idx = paletteAt(x, y, z);
      if (idx < 0) return false;
      return fluidPalette[idx] === 1;
    },
  };
}

function collides(collider: VoxelCollider, x: number, y: number, z: number): boolean {
  const minX = Math.floor(x - PLAYER_HALF_WIDTH + 1e-7);
  const maxX = Math.floor(x + PLAYER_HALF_WIDTH - 1e-7);
  const minY = Math.floor(y + 1e-7);
  const maxY = Math.floor(y + PLAYER_HEIGHT - 1e-7);
  const minZ = Math.floor(z - PLAYER_HALF_WIDTH + 1e-7);
  const maxZ = Math.floor(z + PLAYER_HALF_WIDTH - 1e-7);
  for (let by = minY; by <= maxY; by++) {
    for (let bz = minZ; bz <= maxZ; bz++) {
      for (let bx = minX; bx <= maxX; bx++) {
        if (collider.solidAt(bx, by, bz)) return true;
      }
    }
  }
  return false;
}

function moveHorizontal(collider: VoxelCollider, p: PredictedPlayer, axis: 'x' | 'z', delta: number): boolean {
  if (delta === 0) return false;
  const nx = axis === 'x' ? p.x + delta : p.x;
  const nz = axis === 'z' ? p.z + delta : p.z;
  if (!collides(collider, nx, p.y, nz)) {
    if (axis === 'x') p.x = nx;
    else p.z = nz;
    return false;
  }
  const eps = 1e-4;
  if (axis === 'x') {
    if (delta > 0) {
      const bx = Math.floor(nx + PLAYER_HALF_WIDTH);
      p.x = Math.min(nx, bx - PLAYER_HALF_WIDTH - eps);
    } else {
      const bx = Math.floor(nx - PLAYER_HALF_WIDTH);
      p.x = Math.max(nx, bx + 1 + PLAYER_HALF_WIDTH + eps);
    }
    p.vx = 0;
  } else {
    if (delta > 0) {
      const bz = Math.floor(nz + PLAYER_HALF_WIDTH);
      p.z = Math.min(nz, bz - PLAYER_HALF_WIDTH - eps);
    } else {
      const bz = Math.floor(nz - PLAYER_HALF_WIDTH);
      p.z = Math.max(nz, bz + 1 + PLAYER_HALF_WIDTH + eps);
    }
    p.vz = 0;
  }
  return true;
}

function moveVertical(collider: VoxelCollider, p: PredictedPlayer, delta: number): void {
  p.onGround = false;
  if (delta === 0) return;
  const ny = p.y + delta;
  if (!collides(collider, p.x, ny, p.z)) {
    p.y = ny;
    return;
  }
  const eps = 1e-4;
  if (delta < 0) {
    const by = Math.floor(ny);
    p.y = Math.max(ny, by + 1 + eps);
    p.vy = 0;
    p.onGround = true;
  } else {
    const by = Math.floor(ny + PLAYER_HEIGHT);
    p.y = Math.min(ny, by - PLAYER_HEIGHT - eps);
    p.vy = 0;
  }
}

/**
 * Advances the predicted first-person player by one 50 ms server tick. Mirrors vanilla enough for
 * responsive local camera movement; the server's real physics stays authoritative.
 */
export function stepPlayerPhysics(collider: VoxelCollider, p: PredictedPlayer, input: ControlInputState): void {
  const yawRad = (p.yaw * Math.PI) / 180;
  const sin = Math.sin(yawRad);
  const cos = Math.cos(yawRad);
  let forward = Math.max(-1, Math.min(1, input.forward));
  let strafe = Math.max(-1, Math.min(1, input.strafe));
  const len = Math.hypot(forward, strafe);
  if (len > 1) {
    forward /= len;
    strafe /= len;
  }
  // forward = (-sin, cos), right = (-cos, -sin)
  const dirX = -sin * forward - cos * strafe;
  const dirZ = cos * forward - sin * strafe;
  const moving = Math.hypot(dirX, dirZ) > 0.01;
  p.sneaking = input.sneak;

  const feetY = Math.floor(p.y + 0.1);
  const bx = Math.floor(p.x);
  const bz = Math.floor(p.z);
  const fluidFeet = collider.fluidAt(bx, feetY, bz);
  const fluidHead = collider.fluidAt(bx, feetY + 1, bz);
  p.inWater = fluidFeet || fluidHead;

  // Vanilla player speeds are blocks per second; stepPlayerPhysics runs once per 20 Hz server tick.
  const TICK_SECONDS = 0.05;
  let speed = 4.317 * TICK_SECONDS;
  if (input.sneak) speed = 1.295 * TICK_SECONDS;
  else if (input.sprint && forward > 0.1) speed = 5.612 * TICK_SECONDS;
  if (p.inWater) speed *= 0.55;

  const accel = p.onGround ? 0.34 : 0.06;
  if (moving) {
    p.vx += (dirX * speed - p.vx) * accel;
    p.vz += (dirZ * speed - p.vz) * accel;
  } else {
    const friction = p.onGround ? 0.62 : 0.9;
    p.vx *= friction;
    p.vz *= friction;
    if (Math.abs(p.vx) < 0.001) p.vx = 0;
    if (Math.abs(p.vz) < 0.001) p.vz = 0;
  }

  if (p.inWater) {
    p.vy -= 0.014;
    p.vy *= 0.8;
    if (input.jump) p.vy = Math.min(0.16, p.vy + 0.09);
    if (p.onGround) p.vy = Math.max(0, p.vy);
  } else {
    if (input.jump && p.onGround) {
      p.vy = 0.42;
      p.onGround = false;
    }
    p.vy -= 0.08;
    p.vy *= 0.98;
    if (p.vy < -3.2) p.vy = -3.2;
  }

  moveHorizontal(collider, p, 'x', p.vx);
  moveHorizontal(collider, p, 'z', p.vz);
  moveVertical(collider, p, p.vy);

  // Auto-jump onto a one-block step when walking into it (matches the server-side helper).
  if (moving && forward > 0.1 && p.onGround) {
    const aheadX = p.x + dirX * 0.62;
    const aheadZ = p.z + dirZ * 0.62;
    const ax = Math.floor(aheadX);
    const ay = Math.floor(p.y + 0.1);
    const az = Math.floor(aheadZ);
    if (
      collider.solidAt(ax, ay, az) &&
      !collider.solidAt(ax, ay + 1, az) &&
      !collider.solidAt(ax, ay + 2, az)
    ) {
      p.vy = 0.42;
      p.onGround = false;
    }
  }
}

export function normalizeYaw(yaw: number): number {
  let y = yaw % 360;
  if (y >= 180) y -= 360;
  if (y < -180) y += 360;
  return y;
}

export function clampPitch(pitch: number): number {
  return Math.max(-89.9, Math.min(89.9, pitch));
}
