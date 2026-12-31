/** MCSM 实例列表：搜索 + 置顶（收藏）排序，纯函数便于单测。 */
export interface InstanceLike {
  uuid: string;
  nickname: string;
  daemonName: string;
}

const PINS_KEY = 'save-editor.mcsm.pins';

export function loadPinnedInstances(): Set<string> {
  try {
    const raw = localStorage.getItem(PINS_KEY);
    const list = raw ? (JSON.parse(raw) as unknown) : [];
    return new Set(Array.isArray(list) ? list.map(String) : []);
  } catch {
    return new Set();
  }
}

export function savePinnedInstances(pinned: Set<string>): void {
  try {
    localStorage.setItem(PINS_KEY, JSON.stringify([...pinned]));
  } catch {
    /* 隐私模式下忽略 */
  }
}

/** 过滤（昵称 / daemon / uuid 前缀）+ 置顶排前；其余保持面板返回顺序（稳定排序）。 */
export function filterAndOrderInstances<T extends InstanceLike>(instances: T[], query: string, pinned: Set<string>): T[] {
  const q = query.trim().toLowerCase();
  const list = q
    ? instances.filter(
        (i) =>
          i.nickname.toLowerCase().includes(q) ||
          i.daemonName.toLowerCase().includes(q) ||
          i.uuid.toLowerCase().includes(q),
      )
    : instances.slice();
  return list.sort((a, b) => Number(pinned.has(b.uuid)) - Number(pinned.has(a.uuid)));
}
