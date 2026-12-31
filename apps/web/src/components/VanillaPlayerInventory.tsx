import type { PlayerState } from '@wmp/protocol';
import { beginItemPointerDrag, registerDropZone } from '../lib/itemDrag';
import { clearHotbarSlot } from '../lib/hotbarClear';
import { showItemTooltip, moveItemTooltip, hideItemTooltip } from './ItemTooltip';
import type { VanillaGuiSlot, VanillaSlotContent } from './VanillaGui';

/** Drop zones on backpack cells (9..35) that clear a dragged hotbar slot instead of moving items. */
const BACKPACK_CLEAR_ZONE_PREFIX = 'vanilla-inv-backpack';
for (let index = 9; index < 36; index++) {
  registerDropZone(`${BACKPACK_CLEAR_ZONE_PREFIX}:${index}`, (payload) => {
    if (payload.source === 'hotbar' && payload.playerSlot !== undefined) {
      void clearHotbarSlot(payload.playerSlot);
    }
  });
}

export interface InvOrigin {
  /** Left x of the 9-column grid (logical MC px) */
  x: number;
  /** Top y of the 3-row main inventory (logical MC px) */
  y: number;
  /** Top y of the hotbar row (logical MC px) */
  hotbarY: number;
}

export function playerInventoryGrid(origin: InvOrigin): { main: Array<{ x: number; y: number; index: number }>; hotbar: Array<{ x: number; y: number; index: number }> } {
  const main: Array<{ x: number; y: number; index: number }> = [];
  for (let row = 0; row < 3; row++) {
    for (let col = 0; col < 9; col++) {
      main.push({ x: origin.x + col * 18, y: origin.y + row * 18, index: 9 + row * 9 + col });
    }
  }
  const hotbar: Array<{ x: number; y: number; index: number }> = [];
  for (let col = 0; col < 9; col++) {
    hotbar.push({ x: origin.x + col * 18, y: origin.hotbarY, index: col });
  }
  return { main, hotbar };
}

function playerSlotItems(player: PlayerState | null): Array<VanillaSlotContent | null> {
  const out: Array<VanillaSlotContent | null> = Array(36).fill(null);
  if (!player) return out;
  if (player.slots && player.slots.length >= 36) {
    for (let i = 0; i < 36; i++) {
      const st = player.slots[i];
      if (st && st.count > 0) {
        out[i] = {
          id: st.id,
          count: st.count,
          ...(st.pattern ? { pattern: st.pattern } : {}),
        };
      }
    }
    return out;
  }
  // Fallback: hotbar array + aggregated inventory map
  for (let i = 0; i < 9; i++) {
    const id = player.hotbar?.[i];
    if (id) out[i] = { id, count: player.inventory[id] ?? 1 };
  }
  let cursor = 9;
  for (const [id, count] of Object.entries(player.inventory ?? {})) {
    if (count <= 0) continue;
    let remaining = count;
    for (let i = 0; i < 9 && remaining > 0; i++) {
      if (out[i]?.id === id) remaining = 0;
    }
    while (remaining > 0 && cursor < 36) {
      const take = Math.min(64, remaining);
      out[cursor] = { id, count: take };
      remaining -= take;
      cursor++;
    }
  }
  return out;
}

export interface VanillaPlayerInvOptions {
  /** Left-click a player item */
  onEquip?: (itemId: string, playerSlot: number) => void;
  /** Shift+click a player item (e.g. move into machine) */
  onShiftClick?: (itemId: string, playerSlot: number) => void;
  /** Drop zone prefix for machine->player drops; slot gets `${dropZonePrefix}:${playerSlot}` */
  dropZonePrefix?: string;
  hint?: string;
}

export function buildVanillaPlayerInvSlots(
  player: PlayerState | null,
  origin: InvOrigin,
  opts: VanillaPlayerInvOptions = {},
): VanillaGuiSlot[] {
  const items = playerSlotItems(player);
  const { main, hotbar } = playerInventoryGrid(origin);
  const slots: VanillaGuiSlot[] = [];

  const makeSlot = (pos: { x: number; y: number; index: number }) => {
    const item = items[pos.index];
    const isHotbar = pos.index < 9;
    const payload = item
      ? {
          source: (isHotbar ? 'hotbar' : 'inventory') as 'hotbar' | 'inventory',
          itemId: item.id,
          playerSlot: pos.index,
        }
      : null;
    const zoneId = opts.dropZonePrefix
      ? `${opts.dropZonePrefix}:${pos.index}`
      : isHotbar
        ? undefined
        : `${BACKPACK_CLEAR_ZONE_PREFIX}:${pos.index}`;
    slots.push({
      x: pos.x,
      y: pos.y,
      item,
      zoneId,
      onPointerDown: (e) => {
        if (payload) beginItemPointerDrag(e, payload);
      },
      onClick: (e) => {
        if (!item) return;
        if (e.shiftKey && opts.onShiftClick) {
          opts.onShiftClick(item.id, pos.index);
          return;
        }
        if (opts.onEquip) opts.onEquip(item.id, pos.index);
      },
      onContextMenu:
        isHotbar && item
          ? (e) => {
              e.preventDefault();
              hideItemTooltip();
              void clearHotbarSlot(pos.index);
            }
          : undefined,
      onMouseEnter: (e) => {
        if (item) {
          showItemTooltip({
            itemId: item.id,
            count: item.count,
            hint:
              opts.hint ??
              (isHotbar
                ? '快捷栏 · 拖拽到机器槽位 · 拖到背包或右键清空'
                : '背包 · 拖拽到机器槽位 · 点击放入快捷栏'),
            x: e.clientX,
            y: e.clientY,
          });
        }
      },
      onMouseMove: (e) => moveItemTooltip(e.clientX, e.clientY),
      onMouseLeave: () => hideItemTooltip(),
    });
  };

  for (const pos of main) makeSlot(pos);
  for (const pos of hotbar) makeSlot(pos);
  return slots;
}
