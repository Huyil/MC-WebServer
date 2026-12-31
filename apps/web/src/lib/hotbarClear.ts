import { useGameStore } from '../store/gameStore';

/**
 * Clears a hotbar slot by dropping its binding (`player.setHotbarSlot` with a null itemId).
 * Backpack stacks are never touched from the web side; the bridge decides where the stack goes.
 * Returns true only when the server-confirmed player state actually shows the slot as empty.
 */
export async function clearHotbarSlot(slot: number): Promise<boolean> {
  if (!Number.isInteger(slot) || slot < 0 || slot > 8) return false;
  const before = useGameStore.getState().player;
  if (!before) return false;
  const previousId = before.hotbar?.[slot] ?? null;
  if (!previousId) return false;

  try {
    await useGameStore.getState().setHotbarSlot(slot, null);
    const after = useGameStore.getState().player;
    if (!after || after.hotbar?.[slot]) {
      useGameStore
        .getState()
        .pushToast('error', `清空快捷栏槽位 ${slot + 1} 失败：服务器未移除该槽位（背包可能已满或桥接未支持）`);
      return false;
    }
    useGameStore.getState().pushToast('info', `已清空快捷栏槽位 ${slot + 1}`);
    return true;
  } catch (err) {
    useGameStore
      .getState()
      .pushToast('error', `清空快捷栏槽位 ${slot + 1} 失败：${err instanceof Error ? err.message : String(err)}`);
    return false;
  }
}
