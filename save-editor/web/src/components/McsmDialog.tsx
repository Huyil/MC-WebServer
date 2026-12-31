/**
 * MCSM 连接 / 切换实例对话框（v2 多服务器版）。
 *
 * 特点：
 *  - 按面板地址独立缓存本机 apikey，多台服务器互不覆盖；
 *  - 支持一键选择已保存服务器直接连接，也支持「切换实例」复用/自动续期连接；
 *  - 打开实例时始终回传完整的 { connectionId, base, instanceUuid, worldPath, label, daemonName }，
 *    确保「来源」下拉按服务器分栏并精准切换实例。
 */
import { useEffect, useMemo, useRef, useState } from 'react';
import { api } from '../api';
import {
  getServerAuth,
  listServerAuths,
  removeServerAuth,
  saveServerAuth,
  type McsmServerAuth,
} from '../mcsm-credentials';
import { formatServerGroupLabel, normalizeServerBase, normalizeWorldPath } from '../state/source-model';
import type { McsmEntry, McsmInstance, McsmPublicConfig, WorldSummary } from '../types';
import { Modal } from './Modal';
import { filterAndOrderInstances, loadPinnedInstances, savePinnedInstances } from './mcsm-instances';

export interface McsmOpenContext {
  connectionId: string;
  base: string;
  instanceUuid: string;
  worldPath: string;
  label: string;
  daemonName?: string;
}

type Protocol = 'http' | 'https';

interface FormState {
  protocol: Protocol;
  /** 不含协议的面板地址，如 192.168.50.40:23333 */
  base: string;
  worldPath: string;
  insecure: boolean;
}

/** 从可能带协议的输入里拆出协议与 host（粘贴整条 URL 也能识别）。 */
function splitScheme(raw: string): { protocol: Protocol | null; host: string } {
  const m = /^\s*(https?):\/\/(.*)$/i.exec(raw ?? '');
  if (!m) return { protocol: null, host: (raw ?? '').trim().replace(/\/+$/, '') };
  return { protocol: m[1].toLowerCase() as Protocol, host: m[2].replace(/\/+$/, '') };
}

/** 协议 + host → 规范化完整面板地址。 */
function joinBase(protocol: Protocol, host: string): string {
  const h = host.trim().replace(/^\/+/, '').replace(/\/+$/, '');
  return h ? normalizeServerBase(`${protocol}://${h}`) : '';
}

function initialForm(initial?: { base?: string; worldPath?: string }): FormState {
  const seedBase = initial?.base || '';
  const split = splitScheme(seedBase);
  const saved = seedBase ? getServerAuth(seedBase) : null;
  return {
    protocol: split.protocol ?? 'http',
    base: split.host,
    worldPath: initial?.worldPath ? normalizeWorldPath(initial.worldPath) : '',
    insecure: saved?.insecure === true,
  };
}

export function McsmDialog({
  onClose,
  onOpened,
  onOpenedRemote,
  initial,
  resume,
  allowPull = true,
  toast,
}: {
  onClose: () => void;
  onOpened: (world: WorldSummary, ctx: McsmOpenContext) => void;
  onOpenedRemote?: (ctx: McsmOpenContext) => void | Promise<void>;
  /** 从「来源」下拉重新打开时预填面板地址 / 世界目录 / 实例 */
  initial?: { base?: string; worldPath?: string; instanceUuid?: string };
  /** 云端 bridge 没有本地存档 API，只能按需打开 */
  allowPull?: boolean;
  /** 从「切换实例」重开：复用或按服务器凭据自动续期连接，不要求重填 apikey */
  resume?: { connectionId: string; base: string; instanceUuid?: string };
  toast: (message: string, kind?: 'info' | 'error' | 'success') => void;
}) {
  const [savedServers, setSavedServers] = useState<McsmServerAuth[]>(() => listServerAuths());
  const [form, setForm] = useState<FormState>(() => initialForm(initial));
  const [apikey, setApikey] = useState('');
  const baseInputRef = useRef<HTMLInputElement>(null);
  const apikeyInputRef = useRef<HTMLInputElement>(null);
  const [connectionId, setConnectionId] = useState<string | null>(null);
  const [connectedBase, setConnectedBase] = useState<string>('');
  const [publicConfig, setPublicConfig] = useState<McsmPublicConfig | null>(null);
  const [instances, setInstances] = useState<McsmInstance[]>([]);
  const [instanceQuery, setInstanceQuery] = useState('');
  const [pinned, setPinned] = useState<Set<string>>(() => loadPinnedInstances());
  const visibleInstances = useMemo(
    () => filterAndOrderInstances(instances, instanceQuery, pinned),
    [instances, instanceQuery, pinned],
  );
  const togglePin = (uuid: string) => {
    setPinned((prev) => {
      const next = new Set(prev);
      if (next.has(uuid)) next.delete(uuid);
      else next.add(uuid);
      savePinnedInstances(next);
      return next;
    });
  };
  const [selected, setSelected] = useState<string | null>(null);
  const [detailOpen, setDetailOpen] = useState(false);
  const [entries, setEntries] = useState<McsmEntry[]>([]);
  const [listWorks, setListWorks] = useState(true);
  const [regionsText, setRegionsText] = useState('');
  const [path, setPath] = useState('/');
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const currentFormBase = joinBase(form.protocol, form.base);
  const savedAuthForForm = useMemo(() => getServerAuth(currentFormBase), [currentFormBase, savedServers]);

  /** 同步浏览器密码管理器自动填充到 DOM 的值（Chrome/Edge 往往不触发 React onChange）。 */
  const syncAutofillFromDom = () => {
    const domBase = baseInputRef.current?.value;
    const domKey = apikeyInputRef.current?.value;
    if (typeof domBase === 'string' && domBase && domBase !== form.base) {
      patchBase(domBase);
    }
    if (typeof domKey === 'string' && domKey && domKey !== apikey) {
      setApikey(domKey);
    }
  };

  // 打开连接框后短延迟扫一次 DOM，捕获浏览器自动填充的账号/密码
  useEffect(() => {
    if (connectionId) return;
    const t1 = window.setTimeout(syncAutofillFromDom, 120);
    const t2 = window.setTimeout(syncAutofillFromDom, 450);
    return () => {
      window.clearTimeout(t1);
      window.clearTimeout(t2);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [connectionId]);

  const patch = <K extends keyof FormState>(key: K, value: FormState[K]) => {
    setForm((prev) => ({ ...prev, [key]: value }));
  };

  /** 地址框里带了 http(s):// 时，顺势切协议并只留 host。 */
  const patchBase = (value: string) => {
    const split = splitScheme(value);
    setForm((prev) => {
      const protocol = split.protocol ?? prev.protocol;
      const nextBase = joinBase(protocol, split.host);
      const saved = nextBase ? getServerAuth(nextBase) : null;
      return {
        ...prev,
        base: split.host,
        protocol,
        insecure: saved ? saved.insecure : prev.insecure,
      };
    });
  };

  const selectInstance = async (cid: string, inst: McsmInstance, fallbackWorldPath?: string) => {
    setBusy(`选择实例 ${inst.nickname}…`);
    setError(null);
    try {
      const res = await api.mcsmSelect(cid, inst.uuid);
      setPublicConfig(res.config);
      setSelected(inst.uuid);
      setDetailOpen(true);
      await list(cid, '/');
      const found = await api.mcsmFindWorld(cid).catch(() => ({ worldPath: null }));
      const resolvedWorld = found.worldPath ? normalizeWorldPath(found.worldPath) : fallbackWorldPath ? normalizeWorldPath(fallbackWorldPath) : '';
      if (resolvedWorld) {
        setPath(resolvedWorld);
        setForm((prev) => ({ ...prev, worldPath: resolvedWorld }));
        await list(cid, resolvedWorld);
      } else {
        setForm((prev) => ({ ...prev, worldPath: '' }));
      }
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(null);
    }
  };

  const connectWith = async (opts: { base: string; apikey: string; insecure: boolean; autoSelectUuid?: string; fallbackWorldPath?: string }) => {
    const targetBase = normalizeServerBase(opts.base);
    if (!targetBase || !opts.apikey.trim()) return;
    setBusy(`连接 ${formatServerGroupLabel(targetBase)}…`);
    setError(null);
    try {
      const result = await api.mcsmConnect({
        base: targetBase,
        apikey: opts.apikey.trim(),
        insecure: opts.insecure,
        save: true,
      });
      const canonicalBase = normalizeServerBase(result.config.base || targetBase);
      saveServerAuth({ base: canonicalBase, apikey: opts.apikey.trim(), insecure: opts.insecure });
      setSavedServers(listServerAuths());
      setConnectionId(result.connectionId);
      setConnectedBase(canonicalBase);
      setPublicConfig(result.config);
      setInstances(result.instances);
      setSelected(null);
      setDetailOpen(false);
      const split = splitScheme(canonicalBase);
      setForm((prev) => ({
        ...prev,
        protocol: split.protocol ?? prev.protocol,
        base: split.host,
        insecure: opts.insecure,
      }));
      toast(`已连接 ${canonicalBase} · ${result.instances.length} 个实例`, 'success');
      const preset = opts.autoSelectUuid ? result.instances.find((i) => i.uuid === opts.autoSelectUuid) : undefined;
      if (preset) {
        await selectInstance(result.connectionId, preset, opts.fallbackWorldPath);
      } else if (result.instances.length === 1) {
        await selectInstance(result.connectionId, result.instances[0], opts.fallbackWorldPath);
      }
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(null);
    }
  };

  const connect = async () => {
    const rawBase = baseInputRef.current?.value ?? form.base;
    const split = splitScheme(rawBase);
    const proto = split.protocol ?? form.protocol;
    const resolvedBase = joinBase(proto, split.host);
    const rawKey = apikeyInputRef.current?.value ?? apikey;
    const saved = resolvedBase ? getServerAuth(resolvedBase) : null;
    const effectiveKey = rawKey.trim() || saved?.apikey || '';
    if (!resolvedBase || !effectiveKey) return;
    await connectWith({
      base: resolvedBase,
      apikey: effectiveKey,
      insecure: form.insecure,
      autoSelectUuid: initial?.instanceUuid,
      fallbackWorldPath: initial?.worldPath,
    });
  };

  const list = async (cid: string, target: string) => {
    setBusy('列目录…');
    try {
      const res = await api.mcsmList(cid, target);
      setEntries(res.entries);
      setListWorks(res.entries.length > 0);
      setPath(target);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(null);
    }
  };

  const disconnect = () => {
    setConnectionId(null);
    setConnectedBase('');
    setPublicConfig(null);
    setInstances([]);
    setSelected(null);
    setDetailOpen(false);
    setEntries([]);
    setPath('/');
    setError(null);
  };

  // 恢复已有连接（切换实例）：优先复用服务端内存连接，过期则按本服务器凭据自动静默续期
  useEffect(() => {
    if (!resume?.connectionId && !resume?.base) return;
    let alive = true;
    const targetBase = normalizeServerBase(resume.base);
    const applySplit = (baseStr: string) => {
      const split = splitScheme(baseStr);
      const auth = getServerAuth(baseStr);
      setForm((prev) => ({
        ...prev,
        protocol: split.protocol ?? prev.protocol,
        base: split.host,
        insecure: auth?.insecure ?? prev.insecure,
      }));
    };
    if (targetBase) applySplit(targetBase);

    setBusy('加载服务器实例列表…');
    setError(null);
    void (async () => {
      try {
        if (resume.connectionId) {
          const res = await api.mcsmInstances(resume.connectionId);
          if (!alive) return;
          const canonicalBase = normalizeServerBase(res.config.base || targetBase);
          setConnectionId(resume.connectionId);
          setConnectedBase(canonicalBase);
          setPublicConfig(res.config);
          setInstances(res.instances);
          setSelected(resume.instanceUuid || res.config.uuid || null);
          setDetailOpen(false);
          applySplit(canonicalBase);
          return;
        }
        throw new Error('no cid');
      } catch {
        // 连接已过期：若本机存有该服务器凭据，自动静默重连
        const auth = getServerAuth(targetBase);
        if (!alive) return;
        if (auth) {
          try {
            const conn = await api.mcsmConnect({ base: auth.base, apikey: auth.apikey, insecure: auth.insecure });
            if (!alive) return;
            const canonicalBase = normalizeServerBase(conn.config.base || auth.base);
            setConnectionId(conn.connectionId);
            setConnectedBase(canonicalBase);
            setPublicConfig(conn.config);
            setInstances(conn.instances);
            setSelected(resume.instanceUuid || null);
            setDetailOpen(false);
            applySplit(canonicalBase);
            return;
          } catch (err) {
            if (!alive) return;
            setError(`自动重连 ${targetBase} 失败：${(err as Error).message}`);
            return;
          }
        }
        setError('MCSM 连接已过期，请重新输入 apikey；面板地址已保留');
      } finally {
        if (alive) setBusy(null);
      }
    })();
    return () => {
      alive = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [resume?.connectionId, resume?.base]);

  const buildContext = (): McsmOpenContext | null => {
    if (!connectionId || !selected || !form.worldPath.trim()) return null;
    const base = normalizeServerBase(connectedBase || publicConfig?.base || currentFormBase);
    if (!base) return null;
    const inst = instances.find((i) => i.uuid === selected);
    return {
      connectionId,
      base,
      instanceUuid: selected,
      worldPath: normalizeWorldPath(form.worldPath),
      label: inst?.nickname || publicConfig?.nickname || selected.slice(0, 8),
      daemonName: inst?.daemonName,
    };
  };

  const pull = async () => {
    const ctx = buildContext();
    if (!ctx) return;
    if (!regionsText.trim()) {
      const ok = window.confirm(
        '没有填写 region 文件名：会下载 level.dat + region/ 下【全部】.mca 到服务器缓存。\n\n' +
          '整个 region 目录可能有数 GB；不含 entities/poi，也不含其它维度。\n\n' +
          '只想要单个 region：点「按需打开」，或在上面的输入框填 r.-1.0.mca。\n\n继续下载全部？',
      );
      if (!ok) return;
    }
    setBusy('下载中（level.dat + region 文件）…');
    setError(null);
    try {
      const regions = regionsText
        .split(/[,\s]+/)
        .map((s) => s.trim())
        .filter(Boolean);
      const world = await api.mcsmPull(ctx.connectionId, ctx.worldPath, regions.length ? regions : undefined);
      toast(`已下载 ${world.downloads} 个文件（${(world.bytes / 1024 / 1024).toFixed(1)} MiB）`, 'success');
      onOpened(world, ctx);
      onClose();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(null);
    }
  };

  const effectiveCanConnect = Boolean(currentFormBase && (apikey.trim() || savedAuthForForm?.apikey));

  return (
    <Modal
      title="连接 MCSManager"
      subtitle="按服务器地址独立记住 apikey；切换同服或跨服实例均不覆盖凭据"
      onClose={onClose}
      width={860}
      footer={
        <>
          <span className="hint" style={{ marginRight: 'auto' }}>
            {busy ??
              (connectionId
                ? `已连接 ${connectedBase || publicConfig?.base || ''} · ${publicConfig?.nickname ?? '未选实例'} · ${publicConfig?.apikeyMasked ?? ''}`
                : '选择已保存服务器，或填写新的面板地址和 apikey')}
          </span>
          {!connectionId ? (
            <button type="submit" form="mcsm-connect-form" className="primary" disabled={!!busy || !effectiveCanConnect}>
              连接
            </button>
          ) : !detailOpen ? (
            <span className="hint">先在列表里选一个实例</span>
          ) : (
            <>
              {onOpenedRemote ? (
                <button
                  className="primary"
                  onClick={() => {
                    const ctx = buildContext();
                    if (!ctx) return;
                    void onOpenedRemote(ctx);
                    onClose();
                  }}
                  disabled={!!busy || !selected || !form.worldPath.trim()}
                  title="只拉 region 清单和需要的 region，不下载整个存档"
                >
                  按需打开
                </button>
              ) : null}
              {allowPull ? (
                <button
                  onClick={() => void pull()}
                  disabled={!!busy || !selected || !form.worldPath.trim()}
                  title="把 level.dat + 填写的 region（留空则 region/ 下全部 .mca）下载到服务器缓存后打开"
                >
                  下载并打开
                </button>
              ) : (
                <span className="hint">云端部署只支持「按需打开」</span>
              )}
            </>
          )}
        </>
      }
    >
      {error ? (
        <div className="toast error inline" style={{ marginBottom: 12 }}>
          {error}
        </div>
      ) : null}

      {!connectionId ? (
        <>
          {savedServers.length ? (
            <div className="field" style={{ marginBottom: 12 }}>
              <label>已保存的 MCSM 服务器（点击直连）</label>
              <div className="mcsm-server-chips">
                {savedServers.map((srv) => (
                  <div key={srv.base} className="mcsm-server-chip">
                    <button
                      type="button"
                      className="tiny"
                      disabled={!!busy}
                      onClick={() =>
                        void connectWith({
                          base: srv.base,
                          apikey: srv.apikey,
                          insecure: srv.insecure,
                          autoSelectUuid: initial?.base && normalizeServerBase(initial.base) === srv.base ? initial.instanceUuid : undefined,
                          fallbackWorldPath: initial?.base && normalizeServerBase(initial.base) === srv.base ? initial.worldPath : undefined,
                        })
                      }
                      title={`使用本机保存的 apikey 直接连接 ${srv.base}`}
                    >
                      {formatServerGroupLabel(srv.base).replace(/^MCSM · /, '')}
                    </button>
                    <button
                      type="button"
                      className="tiny ghost"
                      disabled={!!busy}
                      title={`移除 ${srv.base} 的已保存 apikey`}
                      onClick={() => {
                        removeServerAuth(srv.base);
                        setSavedServers(listServerAuths());
                      }}
                    >
                      ×
                    </button>
                  </div>
                ))}
              </div>
            </div>
          ) : null}

          <form
            id="mcsm-connect-form"
            autoComplete="on"
            onSubmit={(e) => {
              e.preventDefault();
              void connect();
            }}
          >
          <div className="two-col">
            <div className="field">
              <label htmlFor="mcsm-panel-base">面板地址</label>
              <div style={{ display: 'flex', gap: 6 }}>
                <select
                  aria-label="协议"
                  value={form.protocol}
                  onChange={(e) => patch('protocol', e.target.value as Protocol)}
                  style={{ flex: '0 0 auto', width: 96 }}
                  title="面板走 http 还是 https（反代/证书用 https）"
                >
                  <option value="http">http://</option>
                  <option value="https">https://</option>
                </select>
                <input
                  ref={baseInputRef}
                  id="mcsm-panel-base"
                  name="username"
                  type="text"
                  autoComplete="username"
                  value={form.base}
                  onChange={(e) => patchBase(e.target.value)}
                  onInput={(e) => patchBase((e.target as HTMLInputElement).value)}
                  onBlur={syncAutofillFromDom}
                  onAnimationStart={(e) => {
                    if (e.animationName === 'mcsmAutofillStart') syncAutofillFromDom();
                  }}
                  placeholder="192.168.50.40:23333"
                  style={{ flex: 1, minWidth: 0 }}
                />
              </div>
              <span className="help">
                {form.base ? (
                  <>
                    <code>{currentFormBase}</code> · 面板地址（MCSM 默认 :23333），不用填 daemon
                  </>
                ) : (
                  'MCSM 面板地址（默认 :23333）；粘贴完整 URL 会自动识别 http/https'
                )}
              </span>
            </div>
            <div className="field">
              <label htmlFor="mcsm-panel-apikey">apikey</label>
              <input
                ref={apikeyInputRef}
                id="mcsm-panel-apikey"
                name="password"
                type="password"
                autoComplete="current-password"
                value={apikey}
                onChange={(e) => setApikey(e.target.value)}
                onInput={(e) => setApikey((e.target as HTMLInputElement).value)}
                onBlur={syncAutofillFromDom}
                onAnimationStart={(e) => {
                  if (e.animationName === 'mcsmAutofillStart') syncAutofillFromDom();
                }}
                placeholder={savedAuthForForm ? '已缓存该服 apikey（留空直连，或输入新值更新）' : '32 位十六进制'}
              />
            </div>
          </div>
          <label className="hint" style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
            <input type="checkbox" checked={form.insecure} onChange={(e) => patch('insecure', e.target.checked)} />
            允许自签证书（insecure，仅内网/测试环境）
          </label>
          </form>
        </>
      ) : (
        <div className="hint" style={{ marginBottom: 10 }}>
          已连接 <code>{connectedBase || publicConfig?.base || currentFormBase}</code> · {publicConfig?.apikeyMasked}；切换实例不需要重新输入 apikey
        </div>
      )}

      {connectionId ? (
        <div style={{ marginTop: 14 }}>
          <div className="row" style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 8 }}>
            {detailOpen ? (
              <button className="tiny" onClick={() => setDetailOpen(false)} title="不重新输入 apikey，直接回到实例列表">
                ← 实例列表
              </button>
            ) : (
              <span className="hint">选择实例后可浏览世界目录 · 无需重新输入 apikey</span>
            )}
            <button className="tiny ghost" style={{ marginLeft: 'auto' }} onClick={disconnect} title="断开当前面板连接，换一个服务器 / apikey">
              切换服务器 / 断开
            </button>
          </div>
          <div className="field">
            <label>实例（按昵称选择）</label>
            <div className="instance-tools">
              <input
                type="text"
                placeholder="搜索实例昵称 / daemon / uuid…"
                value={instanceQuery}
                onChange={(e) => setInstanceQuery(e.target.value)}
              />
              <span className="hint">
                {visibleInstances.length}/{instances.length} · 置顶 {pinned.size}
              </span>
            </div>
            <div className="nbt-body" style={{ maxHeight: 170, border: '1px solid var(--line-soft)', borderRadius: 8 }}>
              {visibleInstances.map((inst) => (
                <div
                  key={inst.uuid}
                  className="region-item instance-row"
                  onClick={() => void selectInstance(connectionId, inst)}
                  style={{ cursor: 'pointer', background: selected === inst.uuid ? 'var(--accent-soft)' : undefined, justifyContent: 'flex-start' }}
                >
                  <span>
                    {inst.started || inst.status === 3 ? '🟢' : '⚪'} <strong>{inst.nickname}</strong>
                    <span className="hint"> · {inst.daemonName}</span>
                  </span>
                  <span className="mono hint" style={{ marginLeft: 'auto' }}>
                    {inst.uuid.slice(0, 8)}…
                  </span>
                  <button
                    className={`pin-btn ${pinned.has(inst.uuid) ? 'active' : ''}`}
                    title={pinned.has(inst.uuid) ? '取消置顶' : '置顶这个实例'}
                    onClick={(e) => {
                      e.stopPropagation();
                      togglePin(inst.uuid);
                    }}
                  >
                    {pinned.has(inst.uuid) ? '★' : '☆'}
                  </button>
                </div>
              ))}
              {visibleInstances.length === 0 ? <div className="empty-state">{instances.length ? '没有匹配的实例' : '面板里没有实例'}</div> : null}
            </div>
            <span className="help">实例 ID 只用于内部；daemon 地址会自动从面板推导（localhost 也兼容）</span>
            {publicConfig?.role === 'user' ? (
              <span className="help" style={{ color: 'var(--warn, #e6c07b)' }}>
                这个 apikey 属于普通用户：只列出该账号名下的实例（MCSM 的节点列表仅管理员可读，daemon 地址由实例的 hostIp 推断）
              </span>
            ) : null}
          </div>

          {detailOpen ? (
            <>
              <div className="field">
                <label>世界目录（实例内路径）</label>
                <input value={form.worldPath} onChange={(e) => patch('worldPath', e.target.value)} placeholder="/world" />
              </div>

              <div className="row" style={{ display: 'flex', gap: 6, marginBottom: 8 }}>
                <button className="tiny" onClick={() => void list(connectionId, '/')}>
                  /
                </button>
                <button className="tiny" onClick={() => void list(connectionId, form.worldPath || '/world')}>
                  世界目录
                </button>
                <span className="hint mono" style={{ marginLeft: 'auto' }}>
                  {path}
                </span>
              </div>
              {!listWorks ? (
                <div className="toast warn" style={{ position: 'static', marginBottom: 8, background: '#2a2416', borderColor: '#5c4a1c', color: '#f0d99a' }}>
                  该面板的文件列表接口返回空（常见于面板 10.12.4 + daemon 4.12.2 的组合）。
                  已改用「下载票据 + HEAD」探测；请在下框填要拉取的 region 文件名（留空则自动探测 8 个常见名字）。
                </div>
              ) : null}
              <div className="field">
                <label>要拉取的 region 文件（逗号分隔，可留空）</label>
                <input value={regionsText} onChange={(e) => setRegionsText(e.target.value)} placeholder="r.-1.0.mca, r.0.0.mca" />
                <span className="help">「按需打开」只会下载用到的 region；「下载并打开」会按这里填的文件名下载，留空则下载 region/ 下全部 .mca</span>
              </div>
              <div className="nbt-body" style={{ maxHeight: 180, border: '1px solid var(--line-soft)', borderRadius: 8 }}>
                {entries.map((e) => (
                  <div
                    key={e.name}
                    className="region-item"
                    onClick={() => e.isDirectory && void list(connectionId, `${path.replace(/\/$/, '')}/${e.name}`)}
                    style={{ cursor: e.isDirectory ? 'pointer' : 'default' }}
                  >
                    <span>
                      {e.isDirectory ? '📁' : '📄'} {e.name}
                    </span>
                    <span className="size">{e.isDirectory ? '' : `${(e.size / 1024).toFixed(0)} KiB`}</span>
                  </div>
                ))}
                {entries.length === 0 ? <div className="empty-state">目录为空</div> : null}
              </div>
              <div className="hint" style={{ marginTop: 6 }}>
                下载只取 level.dat 与 region/entities 的 .mca；上传会在实例内先 <code>files/copy</code> 一份 <code>.bak</code>。
              </div>
            </>
          ) : (
            <div className="hint">选中实例后这里显示世界目录、region 清单与「按需打开」。</div>
          )}
        </div>
      ) : null}
    </Modal>
  );
}
