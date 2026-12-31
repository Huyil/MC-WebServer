import test from 'node:test';
import assert from 'node:assert/strict';

import {
  AE2_CABLE_RADII,
  armBox,
  cableColorsCompatible,
  parseCableBusSnbt,
  parseCableId,
  partStyleForId,
  shouldCableConnectToBlock,
  sidePlateBox,
} from '../web/src/three/ae2-cables.ts';
import { buildChunkMesh, type MeshAssets, type RenderPayloadLike } from '../web/src/three/mesher.ts';

function encodeSection(indices: Uint16Array): string {
  return Buffer.from(indices.buffer, indices.byteOffset, indices.byteLength).toString('base64');
}

test('AE2 parseCableId: variants and all color edge cases', () => {
  assert.deepEqual(parseCableId('ae2:fluix_glass_cable'), { variant: 'glass', color: 'transparent' });
  assert.deepEqual(parseCableId('ae2:blue_smart_cable'), { variant: 'smart', color: 'blue' });
  assert.deepEqual(parseCableId('ae2:light_blue_covered_cable'), { variant: 'covered', color: 'light_blue' });
  assert.deepEqual(parseCableId('ae2:light_gray_covered_dense_cable'), { variant: 'dense_covered', color: 'light_gray' });
  assert.deepEqual(parseCableId('ae2:red_smart_dense_cable'), { variant: 'dense_smart', color: 'red' });
  assert.deepEqual(parseCableId('ae2:black_dense_smart_cable'), { variant: 'dense_smart', color: 'black' });
  assert.deepEqual(parseCableId('ae2:smart_dense_cable'), { variant: 'dense_smart', color: 'transparent' });
});

test('AE2 parseCableBusSnbt: parses cable color, variant, and mounted parts', () => {
  const snbt = `{
    id: "ae2:cable_bus",
    x: 1, y: 2, z: 3,
    hasRedstone: 0,
    cable: { id: "ae2:orange_smart_dense_cable" },
    north: { id: "ae2:crafting_terminal" },
    down: { id: "ae2:storage_bus" }
  }`;
  const parsed = parseCableBusSnbt(snbt);
  assert.ok(parsed);
  assert.equal(parsed.variant, 'dense_smart');
  assert.equal(parsed.color, 'orange');
  assert.deepEqual(parsed.parts, {
    north: 'ae2:crafting_terminal',
    down: 'ae2:storage_bus',
  });
});

test('AE2 cable connection compatibility & box geometry', () => {
  assert.equal(cableColorsCompatible('blue', 'blue'), true);
  assert.equal(cableColorsCompatible('blue', 'transparent'), true);
  assert.equal(cableColorsCompatible('transparent', 'red'), true);
  assert.equal(cableColorsCompatible('blue', 'red'), false);

  assert.equal(shouldCableConnectToBlock('ae2:drive'), true);
  assert.equal(shouldCableConnectToBlock('ae2:cable_bus'), true);
  assert.equal(shouldCableConnectToBlock('ae2:quartz_glass'), false);
  assert.equal(shouldCableConnectToBlock('minecraft:chest'), false);

  assert.deepEqual(AE2_CABLE_RADII.dense_smart, { core: 5, arm: 4 });
  assert.deepEqual(armBox('north', 2, 2), [6, 6, 0, 10, 10, 6]);
  assert.deepEqual(sidePlateBox('south', 2, 6), [2, 2, 14, 14, 14, 16]);
  assert.equal(partStyleForId('ae2:crafting_terminal').frontTex, 'ae2:part/crafting_terminal_on');
  assert.equal(partStyleForId('ae2:storage_bus').frontTex, 'ae2:part/storage_bus_front');
});

test('mesher: applies element.rotation, bsRot, and tight UV padding', () => {
  const secData = new Uint16Array(4096);
  // Block (0, 0, 0) = rotated cogwheel (palette 1), Block (2, 0, 0) = axis=x box (palette 2)
  secData[0] = 1;
  secData[2] = 2;
  const payload: RenderPayloadLike = {
    cx: 0,
    cz: 0,
    radius: 0,
    palettes: ['minecraft:air', 'create:cogwheel', 'test:axis_box'],
    states: [null, { axis: 'y' }, { axis: 'x' }],
    chunks: [{ cx: 0, cz: 0, sections: [{ y: 0, palette: [0, 1, 2], data: encodeSection(secData) }] }],
  };
  const assets: MeshAssets = {
    atlasSize: 100,
    atlasUrl: '/atlas.png',
    textures: {
      __missing: { x: 1, y: 1, w: 16, h: 16 },
      'test:block/a': { x: 20, y: 1, w: 16, h: 16 },
    },
    blocks: {
      'create:cogwheel': {
        faces: { top: 'test:block/a', bottom: 'test:block/a', side: 'test:block/a' },
        elements: [
          {
            from: [0, 7, 7],
            to: [16, 9, 9],
            rotation: { origin: [8, 8, 8], axis: 'y', angle: 45 },
            faces: { up: { texture: 'test:block/a', uv: [0, 0, 16, 16] } },
          },
        ],
      },
      'test:axis_box': {
        faces: { top: 'test:block/a', bottom: 'test:block/a', side: 'test:block/a' },
        bsRot: { 'axis=x': [90, 90], 'axis=y': [0, 0] },
        elements: [
          {
            from: [6, 0, 6],
            to: [10, 16, 10],
            faces: { up: { texture: 'test:block/a', uv: [0, 0, 16, 16] } },
          },
        ],
      },
    },
  };

  const mesh = buildChunkMesh(payload, assets);
  const pos = mesh.opaque.getAttribute('position');
  const uv = mesh.opaque.getAttribute('uv');
  assert.ok(pos.count >= 8);

  // First quad is the 45-deg rotated cogwheel bar: Z should expand from [0.4375,0.5625] to ~[0.10,0.90]
  const barXs = [0, 1, 2, 3].map((i) => pos.getX(i));
  const barZs = [0, 1, 2, 3].map((i) => pos.getZ(i));
  assert.ok(
    Math.max(...barZs) - Math.min(...barZs) > 0.7 && Math.max(...barXs) - Math.min(...barXs) > 0.7,
    `45° element.rotation should rotate bar diagonally, got X=${barXs} Z=${barZs}`,
  );

  // UV should NOT be cropped by 1.0px on a 16px tile in a 100px atlas (min U near 20.05/100, not 21/100)
  const minU = Math.min(uv.getX(0), uv.getX(1), uv.getX(2), uv.getX(3));
  assert.ok(Math.abs(minU - 20.05 / 100) < 1e-4, `expected tight UV inset ~0.2005, got ${minU}`);

  // Second quad (axis=x rotated [90,90]) should have X spanning [2, 3] (full axis-aligned rod along X)
  const xCoords = [4, 5, 6, 7].map((i) => pos.getX(i));
  const yCoords = [4, 5, 6, 7].map((i) => pos.getY(i));
  assert.ok(Math.min(...xCoords) >= 1.99 && Math.max(...xCoords) <= 3.01, `expected X in [2,3], got ${xCoords}`);
  assert.ok(Math.max(...yCoords) - Math.min(...yCoords) > 0.2, 'axis=x rotation should orient rod horizontally along X');
});

test('mesher: renders colored ae2:cable_bus, respects color compatibility, and emits part plates', () => {
  const secData = new Uint16Array(4096);
  // (0,0,0)=blue smart cable, (1,0,0)=blue smart cable (compatible -> connects),
  // (2,0,0)=red smart cable (incompatible -> no arm between x=1 and x=2)
  secData[0] = 1;
  secData[1] = 1;
  secData[2] = 1;

  const payload: RenderPayloadLike = {
    cx: 0,
    cz: 0,
    radius: 0,
    palettes: ['minecraft:air', 'ae2:cable_bus'],
    states: [null, null],
    chunks: [
      {
        cx: 0,
        cz: 0,
        sections: [{ y: 0, palette: [0, 1], data: encodeSection(secData) }],
        entities: [
          { x: 0, y: 0, z: 0, id: 'ae2:cable_bus', snbt: '{id:"ae2:cable_bus",x:0,y:0,z:0,cable:{id:"ae2:blue_smart_cable"},north:{id:"ae2:crafting_terminal"}}' },
          { x: 1, y: 0, z: 0, id: 'ae2:cable_bus', snbt: '{id:"ae2:cable_bus",x:1,y:0,z:0,cable:{id:"ae2:blue_smart_cable"}}' },
          { x: 2, y: 0, z: 0, id: 'ae2:cable_bus', snbt: '{id:"ae2:cable_bus",x:2,y:0,z:0,cable:{id:"ae2:red_smart_cable"}}' },
        ],
      },
    ],
  };

  const assets: MeshAssets = {
    atlasSize: 100,
    atlasUrl: '/atlas.png',
    textures: {
      __missing: { x: 1, y: 1, w: 16, h: 16 },
      'ae2:part/cable/smart/blue': { x: 20, y: 1, w: 16, h: 16 },
      'ae2:part/cable/smart/red': { x: 40, y: 1, w: 16, h: 16 },
      'ae2:part/crafting_terminal_on': { x: 60, y: 1, w: 16, h: 16 },
      'ae2:part/display_base': { x: 80, y: 1, w: 16, h: 16 },
    },
    blocks: {},
  };

  const mesh = buildChunkMesh(payload, assets);
  assert.equal(mesh.missing.includes('ae2:cable_bus'), false, 'ae2:cable_bus must not be reported as missing');
  // palettes[0] is minecraft:air (not in test assets.blocks), so only 1 non-cable entry is counted
  assert.deepEqual(mesh.missing, ['minecraft:air']);
  // 3 cores (3*6=18) + 2 arms between x=0 and x=1 (2*6=12) + 1 north arm on x=0 (6) + 1 crafting terminal plate (6) = 42 faces
  assert.equal(mesh.stats.opaqueFaces, 42, `expected 42 textured cable/part faces, got ${mesh.stats.opaqueFaces}`);
});
