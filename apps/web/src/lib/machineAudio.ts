import type { WorldSnapshot } from '@wmp/protocol';
import { soundManager, type AmbientLoopTarget } from './sounds';

export interface ActiveMachineSoundSource {
  key: string;
  eventId: string;
  x: number;
  y: number;
  z: number;
  baseVolume: number;
  pitch: number;
  mode: 'loop' | 'grain';
}

const GRAIN_EVENTS = new Set<string>([
  'create:chiff',
  'create:spout',
  'create:steam',
  'oritech:furnace_burn',
  'oritech:servo_noises',
  'oritech:grinder_working',
  'oritech:saw_working',
  'oritech:press',
]);

function modeForEvent(eventId: string): 'loop' | 'grain' {
  return GRAIN_EVENTS.has(eventId) ? 'grain' : 'loop';
}

const MEK_FACTORY_MAP: Record<string, string> = {
  smelting: 'energized_smelter',
  enriching: 'enrichment_chamber',
  crushing: 'crusher',
  compressing: 'compressor',
  combining: 'combiner',
  purifying: 'purification_chamber',
  injecting: 'chemical_injection_chamber',
  infusing: 'metallurgic_infuser',
  sawing: 'precision_sawmill',
};

const MEK_DIRECT_MACHINES = new Set<string>([
  'antiprotonic_nucleosynthesizer',
  'chargepad',
  'chemical_crystallizer',
  'chemical_dissolution_chamber',
  'chemical_infuser',
  'chemical_injection_chamber',
  'chemical_oxidizer',
  'chemical_washer',
  'combiner',
  'compressor',
  'crusher',
  'electrolytic_separator',
  'energized_smelter',
  'enrichment_chamber',
  'isotopic_centrifuge',
  'laser',
  'logistical_sorter',
  'metallurgic_infuser',
  'nutritional_liquifier',
  'painting_machine',
  'pigment_extractor',
  'pigment_mixer',
  'precision_sawmill',
  'pressurized_reaction_chamber',
  'purification_chamber',
  'resistive_heater',
  'rotary_condensentrator',
  'sps',
]);

function mapMekanismSound(blockPath: string): string | null {
  const clean = blockPath.replace(/^(basic|advanced|elite|ultimate)_/, '');
  const factoryMatch = /^([a-z_]+)_factory$/.exec(clean);
  if (factoryMatch) {
    const mapped = MEK_FACTORY_MAP[factoryMatch[1]];
    if (mapped) return `mekanism:tile.machine.${mapped}`;
  }
  if (MEK_DIRECT_MACHINES.has(clean)) return `mekanism:tile.machine.${clean}`;
  return null;
}

function mapMekGenSound(blockPath: string): string | null {
  if (blockPath.includes('wind')) return 'mekanismgenerators:tile.generator.wind';
  if (blockPath.includes('solar')) return 'mekanismgenerators:tile.generator.solar';
  if (blockPath.includes('heat')) return 'mekanismgenerators:tile.generator.heat';
  if (blockPath.includes('bio')) return 'mekanismgenerators:tile.generator.bio';
  if (blockPath.includes('gas')) return 'mekanismgenerators:tile.generator.gas';
  if (blockPath.includes('fission')) return 'mekanismgenerators:tile.machine.fission_reactor';
  if (blockPath.includes('fusion')) return 'mekanismgenerators:tile.machine.fusion_reactor';
  return null;
}

function mapOritechSound(blockPath: string): string {
  if (blockPath.includes('pulverizer') || blockPath.includes('fragment')) return 'oritech:grinder_working';
  if (blockPath.includes('foundry') || blockPath.includes('furnace')) return 'oritech:furnace_burn';
  if (blockPath.includes('saw') || blockPath.includes('tree')) return 'oritech:saw_working';
  if (blockPath.includes('press')) return 'oritech:press';
  if (blockPath.includes('dynamo') || blockPath.includes('generator')) return 'oritech:dynamo';
  if (blockPath.includes('reactor')) return 'oritech:reactor';
  if (blockPath.includes('bedrock_extractor')) return 'oritech:bedrock_extractor';
  return 'oritech:servo_noises';
}

function mapImmersiveSound(blockPath: string): string | null {
  if (blockPath.includes('crusher')) return 'immersiveengineering:crusher';
  if (blockPath.includes('metal_press')) return 'immersiveengineering:metal_press_piston';
  if (blockPath.includes('arc_furnace')) return 'immersiveengineering:arc_furnace';
  if (blockPath.includes('mixer')) return 'immersiveengineering:mixer';
  if (blockPath.includes('sawmill')) return 'immersiveengineering:saw_full';
  return null;
}

/**
 * Scans the current WorldSnapshot once per world update and caches active
 * sound-emitting machines so the animation loop only computes distances.
 */
export function scanActiveMachineSounds(world: WorldSnapshot): ActiveMachineSoundSource[] {
  const sources: ActiveMachineSoundSource[] = [];
  const { origin, size, palette, blocks, blockEntities } = world;
  const [sx, sy, sz] = size;

  const paletteMeta = palette.map((st) => {
    const id = st.id;
    const colon = id.indexOf(':');
    const ns = colon >= 0 ? id.slice(0, colon) : 'minecraft';
    const path = colon >= 0 ? id.slice(colon + 1) : id;
    const props = st.props;
    const propActive = props?.active === 'true';
    const propLit = props?.lit === 'true';
    return { id, ns, path, propActive, propLit };
  });

  // Scan block entities (Create, Mekanism, Oritech, IE, furnaces, etc.)
  const seenCoords = new Set<string>();
  for (const [key, be] of Object.entries(blockEntities ?? {})) {
    const parts = key.split(',');
    if (parts.length !== 3) continue;
    const wx = Number(parts[0]);
    const wy = Number(parts[1]);
    const wz = Number(parts[2]);
    if (!Number.isFinite(wx) || !Number.isFinite(wy) || !Number.isFinite(wz)) continue;
    const lx = wx - origin.x;
    const ly = wy - origin.y;
    const lz = wz - origin.z;
    if (lx < 0 || lx >= sx || ly < 0 || ly >= sy || lz < 0 || lz >= sz) continue;
    const pIdx = blocks[lx + lz * sx + ly * sz * sx];
    const meta = paletteMeta[pIdx];
    if (!meta || meta.id === 'minecraft:air') continue;

    const extra = be?.extra as Record<string, unknown> | undefined;
    const rawSpeed =
      typeof extra?.createSpeed === 'number'
        ? extra.createSpeed
        : typeof extra?.createRpm === 'number'
          ? extra.createRpm
          : 0;
    const rpm = Math.abs(rawSpeed);
    const createRunning = Boolean(extra?.createRunning);
    const active = meta.propActive || Boolean(extra?.active) || Boolean(extra?.working);
    const lit = meta.propLit || Boolean(extra?.lit);

    let eventId: string | null = null;
    let baseVolume = 0.28;
    let pitch = 1;

    const isCreateMod =
      meta.ns === 'create' ||
      meta.ns === 'createaddition' ||
      meta.ns === 'create_enchantment_industry';

    if (isCreateMod) {
      if (meta.path === 'mechanical_mixer' && createRunning) {
        eventId = 'create:chiff';
        baseVolume = 0.34;
        pitch = 0.85 + Math.min(0.4, rpm / 256);
      } else if (meta.path === 'spout' && (createRunning || active)) {
        eventId = 'create:spout';
        baseVolume = 0.34;
      } else if (
        (meta.path === 'steam_engine' || meta.path === 'fluid_tank') &&
        (active || Boolean(extra?.boilerActive))
      ) {
        eventId = 'create:steam';
        baseVolume = 0.26;
      } else if (rpm >= 1) {
        const heavy =
          meta.path === 'crushing_wheel' ||
          meta.path === 'millstone' ||
          meta.path === 'mechanical_saw' ||
          meta.path === 'mechanical_drill';
        eventId = 'create:cogs';
        baseVolume = heavy ? 0.28 : 0.2;
        pitch = 0.72 + Math.min(0.6, rpm / 256);
      }
    } else if (meta.ns === 'mekanism' && active) {
      eventId = mapMekanismSound(meta.path);
      baseVolume = 0.3;
    } else if (meta.ns === 'mekanismgenerators') {
      const alwaysOn = meta.path.includes('wind') || meta.path.includes('solar');
      if (active || lit || alwaysOn) {
        eventId = mapMekGenSound(meta.path);
        baseVolume = alwaysOn ? 0.18 : 0.28;
      }
    } else if (
      meta.ns === 'oritech' &&
      (extra?.geckoState === 'working' || active || lit)
    ) {
      eventId = mapOritechSound(meta.path);
      baseVolume = 0.28;
    } else if (meta.ns === 'immersiveengineering' && (active || lit)) {
      eventId = mapImmersiveSound(meta.path);
      baseVolume = 0.28;
    } else if (
      lit &&
      (meta.path.includes('furnace') || meta.path.includes('smoker') || meta.path.includes('blast_furnace'))
    ) {
      eventId = 'oritech:furnace_burn';
      baseVolume = 0.22;
    }

    if (eventId) {
      seenCoords.add(key);
      sources.push({
        key,
        eventId,
        x: wx + 0.5,
        y: wy + 0.5,
        z: wz + 0.5,
        baseVolume,
        pitch,
        mode: modeForEvent(eventId),
      });
    }
  }

  // Lightweight fallback check for palette-lit furnaces/mekanism blocks without BE entries
  const interestingFlags = paletteMeta.map((m) => {
    if (m.ns === 'mekanism' && m.propActive && mapMekanismSound(m.path)) return true;
    if (m.ns === 'mekanismgenerators' && (m.propActive || m.path.includes('wind') || m.path.includes('solar'))) return true;
    if (m.propLit && (m.path.includes('furnace') || m.path.includes('smoker'))) return true;
    return false;
  });
  if (interestingFlags.some(Boolean)) {
    for (let ly = 0; ly < sy; ly++) {
      const wy = origin.y + ly;
      const yOff = ly * sz * sx;
      for (let lz = 0; lz < sz; lz++) {
        const wz = origin.z + lz;
        const rowOff = yOff + lz * sx;
        for (let lx = 0; lx < sx; lx++) {
          const pIdx = blocks[lx + rowOff];
          if (!interestingFlags[pIdx]) continue;
          const wx = origin.x + lx;
          const key = `${wx},${wy},${wz}`;
          if (seenCoords.has(key)) continue;
          const meta = paletteMeta[pIdx];
          let eventId: string | null = null;
          let baseVolume = 0.16;
          if (meta.ns === 'mekanism') {
            eventId = mapMekanismSound(meta.path);
            baseVolume = 0.24;
          } else if (meta.ns === 'mekanismgenerators') {
            eventId = mapMekGenSound(meta.path);
            baseVolume = 0.14;
          } else {
            eventId = 'oritech:furnace_burn';
            baseVolume = 0.15;
          }
          if (eventId) {
            sources.push({
              key,
              eventId,
              x: wx + 0.5,
              y: wy + 0.5,
              z: wz + 0.5,
              baseVolume,
              pitch: 1,
              mode: modeForEvent(eventId),
            });
          }
        }
      }
    }
  }

  return sources;
}

/**
 * Picks up to `maxLoops` nearest distinct ambient machine sounds around the
 * camera/listener with smooth distance attenuation.
 */
export function selectNearestAmbientLoops(
  sources: ActiveMachineSoundSource[],
  focusPos: { x: number; y: number; z: number },
  maxLoops = 4,
  maxDistance = 26,
  zoomGain = 1,
): AmbientLoopTarget[] {
  if (sources.length === 0) return [];
  const bestByEvent = new Map<string, { target: AmbientLoopTarget; dist: number }>();
  for (const s of sources) {
    const dist = Math.hypot(s.x - focusPos.x, s.y - focusPos.y, s.z - focusPos.z);
    if (dist > maxDistance) continue;
    const falloff = Math.pow(Math.max(0, 1 - dist / maxDistance), 1.4);
    const vol = s.baseVolume * falloff * zoomGain;
    if (vol < 0.01) continue;
    const existing = bestByEvent.get(s.eventId);
    if (!existing || dist < existing.dist) {
      bestByEvent.set(s.eventId, {
        dist,
        target: {
          key: `loop:${s.eventId}`,
          eventId: s.eventId,
          volume: vol,
          pitch: s.pitch,
          mode: s.mode,
          maxDistance,
          position: { x: s.x, y: s.y, z: s.z },
        },
      });
    }
  }
  return Array.from(bestByEvent.values())
    .sort((a, b) => b.target.volume - a.target.volume)
    .slice(0, maxLoops)
    .map((e) => e.target);
}

/**
 * Detects rising-edge working strokes on Create Mechanical Presses and AE2
 * Inscribers and plays positional one-shot smash SFX.
 */
export function detectMachineOneShotEvents(
  prevState: Map<string, { pressRunning: boolean; pressTicks: number; inscriberSmash: boolean }>,
  world: WorldSnapshot,
  focusPos: { x: number; y: number; z: number },
  maxDistance = 28,
): void {
  const { origin, size, palette, blocks, blockEntities } = world;
  const [sx, sy, sz] = size;
  const nextKeys = new Set<string>();

  for (const [key, be] of Object.entries(blockEntities ?? {})) {
    const extra = be?.extra as Record<string, unknown> | undefined;
    if (!extra) continue;
    const parts = key.split(',');
    if (parts.length !== 3) continue;
    const wx = Number(parts[0]);
    const wy = Number(parts[1]);
    const wz = Number(parts[2]);
    const lx = wx - origin.x;
    const ly = wy - origin.y;
    const lz = wz - origin.z;
    if (lx < 0 || lx >= sx || ly < 0 || ly >= sy || lz < 0 || lz >= sz) continue;
    const id = palette[blocks[lx + lz * sx + ly * sz * sx]]?.id;
    if (!id) continue;

    if (id !== 'create:mechanical_press' && id !== 'ae2:inscriber') continue;
    nextKeys.add(key);

    const pressRunning = Boolean(extra.createRunning);
    const pressTicks = typeof extra.createRunningTicks === 'number' ? extra.createRunningTicks : 0;
    const inscriberSmash = Boolean(extra.inscriberSmash);
    const prev = prevState.get(key);
    prevState.set(key, { pressRunning, pressTicks, inscriberSmash });
    if (!prev) continue;

    const dist = Math.hypot(wx + 0.5 - focusPos.x, wy + 0.5 - focusPos.y, wz + 0.5 - focusPos.z);
    if (dist > maxDistance) continue;
    const vol = Math.pow(Math.max(0, 1 - dist / maxDistance), 1.3);

    if (id === 'create:mechanical_press') {
      if ((!prev.pressRunning && pressRunning) || (pressRunning && pressTicks < prev.pressTicks)) {
        soundManager.playEvent('immersiveengineering:metal_press_smash', {
          volume: 0.52 * vol,
          minIntervalMs: 70,
          maxDistance,
          position: { x: wx + 0.5, y: wy + 0.5, z: wz + 0.5 },
        });
      }
    } else if (id === 'ae2:inscriber') {
      if (!prev.inscriberSmash && inscriberSmash) {
        soundManager.playEvent('oritech:press', {
          volume: 0.45 * vol,
          minIntervalMs: 70,
          maxDistance,
          position: { x: wx + 0.5, y: wy + 0.5, z: wz + 0.5 },
        });
      }
    }
  }

  for (const key of prevState.keys()) {
    if (!nextKeys.has(key)) prevState.delete(key);
  }
}
