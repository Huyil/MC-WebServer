import type { MachineMenuState, PlayerState } from '@wmp/protocol';
import { gatewayClient } from './ws-client';

/** Create filter RPCs are not part of the shared @wmp/protocol BridgeMethod union yet. */
export type CreateFilterRpcName =
  | 'create.filterGet'
  | 'create.filterSet'
  | 'create.filterItemGet'
  | 'create.filterItemSet';

export interface CreateFilterSlot {
  index: number;
  itemId: string | null;
  count: number;
  name?: string | null;
  isFilterItem?: boolean;
  /** Block filters: configured extraction amount (0 = any amount). */
  amount?: number;
  upTo?: boolean;
  anyAmount?: boolean;
  countVisible?: boolean;
  maxAmount?: number;
  active?: boolean;
  fluid?: boolean;
  recipe?: boolean;
  /** Present for sided filters (brass tunnel), e.g. "north". */
  side?: string | null;
}

export interface CreateFilterMarker {
  itemId: string | null;
  count: number;
}

export interface CreateFilterBlockState {
  ok?: boolean;
  supported?: boolean;
  blockId?: string;
  title?: string;
  reason?: string;
  slots?: CreateFilterSlot[];
  behaviours?: CreateFilterSlot[];
  marker?: CreateFilterMarker | null;
  /** Present only when the block also has a real container/machine GUI (e.g. Create Basin). */
  menu?: MachineMenuState;
  player?: PlayerState;
  slot?: number;
}

export interface CreateFilterItemState {
  ok?: boolean;
  supported?: boolean;
  itemId?: string;
  title?: string;
  kind?: string;
  reason?: string;
  slots?: CreateFilterSlot[];
  blacklist?: boolean;
  respectNbt?: boolean;
  player?: PlayerState;
}

export interface CreateFilterModalState {
  kind: 'block' | 'item';
  x: number;
  y: number;
  z: number;
  blockId?: string;
  itemId?: string;
  title?: string;
  slots: CreateFilterSlot[];
  blacklist?: boolean;
  respectNbt?: boolean;
  /** Set when this filter panel is embedded beside a machine/container window. */
  embeddedMachineId?: string;
  /** Click face used for menu resolution (menu.state polling / window id). */
  face?: string;
}

export function createFilterRpc<T>(
  method: CreateFilterRpcName,
  params: Record<string, unknown> = {},
): Promise<T> {
  const call = gatewayClient.call as unknown as (m: string, p?: Record<string, unknown>) => Promise<T>;
  return call.call(gatewayClient, method, params);
}

/** Item id currently held in the player's main hand (selected hotbar slot). */
export function heldItemIdOf(player: PlayerState | null | undefined): string | null {
  if (!player) return null;
  const sel = player.selectedHotbar ?? 0;
  const hot = player.hotbar?.[sel];
  if (hot) return hot;
  const slot = player.slots?.[sel];
  return slot && slot.count > 0 ? slot.id : null;
}

export function isListFilterId(itemId: string | null | undefined): boolean {
  return itemId === 'create:filter';
}
