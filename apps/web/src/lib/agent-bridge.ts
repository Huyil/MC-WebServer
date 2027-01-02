/**
 * Agent bridge — 给智能体用的文本优先接口。
 *
 * - window.__mcAgent: 读取紧凑状态 + 查询/操作方块，内部走页面已有的 gatewayClient
 *   （自动带 guest 头和登录会话，在线服务器鉴权照常生效；观察者模式只能读）。
 * - <div id="agent-state" role="status">: 同一份 JSON 状态，随 store 变化节流更新，
 *   供 browser_snapshot / browser_evaluate 直接读取，不需要截图。
 */
import type { BlockFace, JadeInspectResult, Vec3 } from '@wmp/protocol';
import { useGameStore, type UiPanels } from '../store/gameStore';

const STATE_ELEMENT_ID = 'agent-state';
const PUBLISH_INTERVAL_MS = 250;

export interface AgentBlockQuery {
  /** 搜索中心，默认玩家位置；没有玩家时用世界中心 */
  center?: Vec3;
  /** 搜索半径（方块），默认 8 */
  radius?: number;
  /** 只返回这些方块 id（支持不带命名空间的 id） */
  ids?: string[];
  /** 最多返回多少条，默认 100 */
  limit?: number;
}

export interface AgentState {
  version: 1;
  connected: boolean;
  enteredWorld: boolean;
  loading: boolean;
  error: string | null;
  server: {
    active: string;
    mode: string | null;
    packName: string | null;
    mcVersion: string | null;
    loaderVersion: string | null;
    serverName: string | null;
    tps: number | null;
    mspt: number | null;
    bridgeConnected: boolean | null;
    authMode: string | null;
  };
  auth: {
    loggedIn: boolean;
    name: string | null;
    uuid: string | null;
    spectator: boolean;
    onlineMode: boolean | null;
  };
  player: {
    name: string;
    uuid: string;
    position: Vec3;
    dimension: string;
    mode: string;
    selectedHotbar: number;
    hotbar: Array<string | null>;
    inventory: Record<string, number>;
    creative: boolean;
    spectator: boolean;
    xpLevel: number;
  } | null;
  hoverPos: Vec3 | null;
  jade: {
    pos: Vec3;
    block: string;
    name: string;
    nameZh: string | null;
    modId: string;
    modName: string;
    hardness: number | null;
    harvestTool: string | null;
    canHarvest: boolean | null;
    destroyTicks: number | null;
    blockEntity: string | null;
  } | null;
  world: {
    dimension: string;
    origin: Vec3;
    size: [number, number, number];
    revision: number;
    worldVersion: number;
    droppedItems: number;
    mobs: number;
  } | null;
  ui: {
    panels: Record<string, boolean>;
    activeMachine: string | null;
    openMachines: string[];
    chatOpen: boolean;
  };
  camera: { x: number; z: number; dimension: string | null } | null;
  toasts: string[];
}

export interface McAgentApi {
  getState(): AgentState;
  help(): string;
  /** 读世界快照里某个坐标的方块（不需要网络，纯本地读取） */
  getBlock(x: number, y: number, z: number): { x: number; y: number; z: number; id: string | null } | null;
  /** 在某个中心周围找非空气方块（纯本地读取） */
  findBlocks(query?: AgentBlockQuery): Array<{ x: number; y: number; z: number; id: string }>;
  /** 调服务器 world.inspect 读取方块信息（Jade），返回文本结构 */
  inspect(x: number, y: number, z: number): Promise<JadeInspectResult | null>;
  breakBlock(x: number, y: number, z: number, opts?: { face?: BlockFace; ultimine?: boolean }): Promise<Vec3[]>;
  placeBlock(x: number, y: number, z: number, face?: BlockFace, facing?: BlockFace, explicitFacing?: boolean): Promise<void>;
  useBlock(x: number, y: number, z: number, face?: BlockFace, shift?: boolean): Promise<boolean>;
  teleport(x: number, z: number): Promise<void>;
  selectHotbar(slot: number): Promise<void>;
  togglePanel(panel: keyof UiPanels, force?: boolean): void;
  enterWorld(serverAddress?: string): Promise<void>;
  refresh(): Promise<void>;
}

function readState(): AgentState {
  const s = useGameStore.getState();
  const p = s.player;
  const h = s.handshake;
  const w = s.world;
  return {
    version: 1,
    connected: s.connected,
    enteredWorld: s.enteredWorld,
    loading: s.loading,
    error: s.error,
    server: {
      active: s.activeServer,
      mode: h?.mode ?? null,
      packName: h?.packName ?? null,
      mcVersion: h?.mcVersion ?? null,
      loaderVersion: h?.loaderVersion ?? null,
      serverName: h?.serverName ?? null,
      tps: h?.tps ?? null,
      mspt: h?.mspt ?? null,
      bridgeConnected: h?.bridgeConnected ?? null,
      authMode: h?.authMode ?? null,
    },
    auth: {
      loggedIn: s.authInfo?.loggedIn ?? false,
      name: s.authInfo?.name ?? null,
      uuid: s.authInfo?.uuid ?? null,
      spectator: s.authInfo?.spectator ?? false,
      onlineMode: s.authInfo?.onlineMode ?? null,
    },
    player: p
      ? {
          name: p.name,
          uuid: p.uuid,
          position: p.position,
          dimension: p.dimension,
          mode: p.mode,
          selectedHotbar: p.selectedHotbar,
          hotbar: p.hotbar,
          inventory: p.inventory,
          creative: p.creative ?? false,
          spectator: p.spectator ?? false,
          xpLevel: p.xpLevel,
        }
      : null,
    hoverPos: s.hoverPos,
    jade: s.jade
      ? {
          pos: s.jade.pos,
          block: s.jade.state.id,
          name: s.jade.name,
          nameZh: s.jade.nameZh ?? null,
          modId: s.jade.modId,
          modName: s.jade.modName,
          hardness: s.jade.hardness ?? null,
          harvestTool: s.jade.harvestTool ?? null,
          canHarvest: s.jade.canHarvest ?? null,
          destroyTicks: s.jade.destroyTicks ?? null,
          blockEntity: s.jade.blockEntity?.type ?? null,
        }
      : null,
    world: w
      ? {
          dimension: w.dimension,
          origin: w.origin,
          size: w.size,
          revision: w.revision,
          worldVersion: s.worldVersion,
          droppedItems: s.droppedItems.length,
          mobs: s.mobs.length,
        }
      : null,
    ui: {
      panels: { ...s.ui },
      activeMachine: s.activeMachine ? s.activeMachine.title : null,
      openMachines: s.openMachines.map((m) => m.menu.title),
      chatOpen: s.chatOpen,
    },
    camera: s.worldCenter ? { x: s.worldCenter.x, z: s.worldCenter.z, dimension: s.worldCenter.dimension ?? null } : null,
    toasts: s.toasts.slice(-5).map((t) => t.message),
  };
}

function localIndex(world: NonNullable<ReturnType<typeof useGameStore.getState>['world']>, x: number, y: number, z: number): number | null {
  const [sx, sy, sz] = world.size;
  const lx = x - world.origin.x;
  const ly = y - world.origin.y;
  const lz = z - world.origin.z;
  if (lx < 0 || lx >= sx || ly < 0 || ly >= sy || lz < 0 || lz >= sz) return null;
  return lx + sx * (lz + sz * ly);
}

function blockIdAt(
  world: NonNullable<ReturnType<typeof useGameStore.getState>['world']>,
  x: number,
  y: number,
  z: number,
): string | null {
  const index = localIndex(world, x, y, z);
  if (index === null) return null;
  return world.palette[world.blocks[index]]?.id ?? null;
}

const HELP = [
  'window.__mcAgent API:',
  '  getState() -> JSON: 连接/服务器/auth/player/hoverPos/jade/world/ui/camera/toasts',
  '  getBlock(x,y,z) -> {id} | null (本地世界快照)',
  '  findBlocks({center?, radius?, ids?, limit?}) -> [{x,y,z,id}] (本地世界快照，非空气方块)',
  '  inspect(x,y,z) -> JadeInspectResult | null (服务器 world.inspect)',
  '  breakBlock(x,y,z,{face?,ultimine?}) -> Vec3[] (需要登录；观察者只读)',
  '  placeBlock(x,y,z,face?,facing?,explicitFacing?) (需要登录)',
  '  useBlock(x,y,z,face?,shift?) -> boolean (需要登录)',
  '  teleport(x,z) / selectHotbar(slot) / togglePanel(name, force?) / enterWorld(server?) / refresh()',
  'DOM: #agent-state (role=status) 里是同一份 getState() JSON，节流更新。',
].join('\n');

function createApi(): McAgentApi {
  return {
    getState: readState,
    help: () => HELP,
    getBlock(x, y, z) {
      const w = useGameStore.getState().world;
      if (!w) return null;
      return { x, y, z, id: blockIdAt(w, x, y, z) };
    },
    findBlocks(query) {
      const s = useGameStore.getState();
      const w = s.world;
      if (!w) return [];
      const center = query?.center ?? s.player?.position ?? {
        x: w.origin.x + Math.floor(w.size[0] / 2),
        y: w.origin.y + Math.floor(w.size[1] / 2),
        z: w.origin.z + Math.floor(w.size[2] / 2),
      };
      const radius = Math.max(0, Math.min(64, Math.floor(query?.radius ?? 8)));
      const limit = Math.max(1, Math.min(1000, Math.floor(query?.limit ?? 100)));
      const ids = query?.ids?.length ? new Set(query.ids) : null;
      const matches = (id: string): boolean => {
        if (!ids) return true;
        if (ids.has(id)) return true;
        const short = id.includes(':') ? id.slice(id.indexOf(':') + 1) : id;
        return ids.has(short) || ids.has(`minecraft:${short}`);
      };
      const [sx, sy, sz] = w.size;
      const minX = Math.max(w.origin.x, Math.floor(center.x) - radius);
      const maxX = Math.min(w.origin.x + sx - 1, Math.floor(center.x) + radius);
      const minY = Math.max(w.origin.y, Math.floor(center.y) - radius);
      const maxY = Math.min(w.origin.y + sy - 1, Math.floor(center.y) + radius);
      const minZ = Math.max(w.origin.z, Math.floor(center.z) - radius);
      const maxZ = Math.min(w.origin.z + sz - 1, Math.floor(center.z) + radius);
      const result: Array<{ x: number; y: number; z: number; id: string }> = [];
      for (let y = minY; y <= maxY && result.length < limit; y++) {
        for (let z = minZ; z <= maxZ && result.length < limit; z++) {
          for (let x = minX; x <= maxX && result.length < limit; x++) {
            const index = localIndex(w, x, y, z);
            if (index === null) continue;
            const paletteIndex = w.blocks[index];
            if (paletteIndex === 0) continue;
            const id = w.palette[paletteIndex]?.id;
            if (!id || !matches(id)) continue;
            result.push({ x, y, z, id });
          }
        }
      }
      return result;
    },
    inspect(x, y, z) {
      return useGameStore.getState().fetchInspect(x, y, z);
    },
    breakBlock(x, y, z, opts) {
      return useGameStore.getState().breakBlock(x, y, z, opts);
    },
    placeBlock(x, y, z, face, facing, explicitFacing) {
      return useGameStore.getState().placeBlock(x, y, z, face, facing, explicitFacing);
    },
    useBlock(x, y, z, face, shift) {
      return useGameStore.getState().useBlock(x, y, z, face, shift);
    },
    teleport(x, z) {
      return useGameStore.getState().teleportTo(x, z);
    },
    selectHotbar(slot) {
      return useGameStore.getState().selectHotbar(slot);
    },
    togglePanel(panel, force) {
      useGameStore.getState().togglePanel(panel, force);
    },
    enterWorld(serverAddress) {
      return useGameStore.getState().enterWorld(serverAddress);
    },
    refresh() {
      return useGameStore.getState().refreshAll();
    },
  };
}

declare global {
  interface Window {
    __mcAgent?: McAgentApi;
  }
}

/** 安装 agent bridge（幂等）。在应用启动时调用。 */
export function installAgentBridge(): void {
  if (typeof window === 'undefined' || window.__mcAgent) return;
  const el = document.createElement('div');
  el.id = STATE_ELEMENT_ID;
  el.setAttribute('role', 'status');
  el.setAttribute('aria-live', 'polite');
  el.setAttribute('aria-label', 'agent state');
  el.style.cssText =
    'position:absolute;width:1px;height:1px;padding:0;margin:-1px;overflow:hidden;clip:rect(0 0 0 0);white-space:pre;border:0;';
  document.body.appendChild(el);

  let timer: number | undefined;
  let last = '';
  const publish = (): void => {
    const json = JSON.stringify(readState());
    if (json === last) return;
    last = json;
    el.textContent = json;
  };
  const schedule = (): void => {
    if (timer !== undefined) return;
    timer = window.setTimeout(() => {
      timer = undefined;
      publish();
    }, PUBLISH_INTERVAL_MS);
  };

  window.__mcAgent = createApi();
  useGameStore.subscribe(schedule);
  publish();
}
