/**
 * 按需打开 MCSM 远程世界：
 * 只拉 region 清单 + level.dat，之后哪个 region 被地图/容器/3D 用到才下载哪个。
 */
import { World, dimensionLabel, type DimensionInfo } from '../../../core/world.ts';
import { api } from '../api';
import { RemoteWorldStorage, type RemoteDim } from '../io/remote-storage.ts';
import { LocalEditor } from './local-api';

export interface OpenRemoteWorldOptions {
  connectionId: string;
  worldPath: string;
  label: string;
  base?: string;
  instanceUuid?: string;
  onDimension?: (dim: DimensionInfo) => void;
  /** 若返回 true（例如已切换到别的实例），停止后台维度探测。 */
  isStale?: () => boolean;
}

export async function openRemoteWorld(opts: OpenRemoteWorldOptions): Promise<LocalEditor> {
  const { connectionId, worldPath, label, base, instanceUuid, onDimension, isStale } = opts;
  const root = worldPath.replace(/\/+$/, '');
  const errors: string[] = [];

  const fetchDim = async (c: { id: string; basePath: string }): Promise<RemoteDim | null> => {
    if (isStale?.()) return null;
    try {
      const dimBase = c.basePath ? `${root}/${c.basePath}` : root;
      const res = await api.mcsmRegions(connectionId, dimBase);
      if (res.error) {
        errors.push(res.error);
        return null;
      }
      if (!res.regions?.length) return null;
      return { id: c.id, basePath: c.basePath, regions: res.regions.map((r) => ({ name: r.name, size: r.size, mtime: r.mtime ?? null })) };
    } catch (err) {
      errors.push((err as Error).message);
      return null;
    }
  };

  // 主世界优先：先把主世界的 region 清单拿到并打开 UI。
  // 下界/末地、自定义维度、它们的 region 清单全部放到后台按顺序补。
  const overworld = await fetchDim({ id: 'minecraft:overworld', basePath: '' });
  if (!overworld) {
    throw new Error(errors.length ? `读取主世界 region 清单失败：${errors[0]}` : '远程世界里没有找到主世界的 region 文件');
  }

  const storage = new RemoteWorldStorage({
    connectionId,
    worldPath,
    label,
    base,
    instanceUuid,
    dims: [overworld],
    // 自定义维度第一次展开时才拉 region 清单（后台已经拉过的直接命中）
    loadRegions: async (basePath) => {
      const res = await api.mcsmRegions(connectionId, basePath ? `${root}/${basePath}` : root);
      if (res.error) throw new Error(res.error);
      return res.regions.map((r) => ({ name: r.name, size: r.size, mtime: r.mtime ?? null }));
    },
  });
  await storage.init();
  const world = await World.fromStorage(storage, { label });

  const makeInfo = (id: string, basePath: string): DimensionInfo => ({
    id,
    label: dimensionLabel(id),
    basePath,
    regionDir: basePath ? `${basePath}/region` : 'region',
    entityDir: basePath ? `${basePath}/entities` : 'entities',
    regionCount: -1,
    sizeBytes: 0,
  });

  const addRemoteDim = (dim: RemoteDim) => {
    if (isStale?.()) return;
    storage.addDim(dim);
    const info = makeInfo(dim.id, dim.basePath);
    if (world.addDimension(info)) onDimension?.(info);
  };

  // 后台：先下界/末地（各拉一次 region 清单），再读 dimensions/ 目录；
  // 自定义维度先挂名字（左栏/队伍跳转立刻可用），region 清单随后逐个补。
  void (async () => {
    for (const c of [
      { id: 'minecraft:the_nether', basePath: 'DIM-1' },
      { id: 'minecraft:the_end', basePath: 'DIM1' },
    ]) {
      if (isStale?.()) return;
      const d = await fetchDim(c);
      if (d) addRemoteDim(d);
    }

    if (isStale?.()) return;
    const custom: { id: string; basePath: string }[] = [];
    try {
      const nsList = await api.mcsmList(connectionId, `${root}/dimensions`);
      for (const ns of nsList.entries.filter((e) => e.isDirectory)) {
        if (isStale?.()) return;
        let inner;
        try {
          inner = await api.mcsmList(connectionId, `${root}/dimensions/${ns.name}`);
        } catch {
          continue;
        }
        for (const d of inner.entries.filter((e) => e.isDirectory)) {
          custom.push({ id: `${ns.name}:${d.name}`, basePath: `dimensions/${ns.name}/${d.name}` });
        }
      }
    } catch {
      /* 没有 dimensions 目录，或面板不支持列目录 */
    }

    for (const c of custom) {
      if (isStale?.()) return;
      if (world.dims.some((x) => x.id === c.id)) continue;
      addRemoteDim({ id: c.id, basePath: c.basePath, regions: [] });
    }

    // 自定义维度的 region 清单：后台一个个补，不阻塞主世界
    for (const c of custom) {
      if (isStale?.()) return;
      try {
        const res = await api.mcsmRegions(connectionId, `${root}/${c.basePath}`);
        if (isStale?.() || res.error) continue;
        storage.setDimRegions(c.id, res.regions.map((r) => ({ name: r.name, size: r.size, mtime: r.mtime ?? null })));
      } catch {
        /* 单个维度失败不影响其它 */
      }
    }
  })();

  return LocalEditor.fromWorld(world, storage);
}
