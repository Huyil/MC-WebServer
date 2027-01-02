import { useEffect, useMemo, useRef, useState } from 'react';
import type { QuestChapter, QuestChapterImage, QuestEntry } from '@wmp/protocol';
import { useGameStore } from '../store/gameStore';
import { clientAssets } from '../lib/assets';
import { getLocalizedNameFromMap } from '../lib/i18n';
import { ItemBadge } from '../components/ItemBadge';
import { showItemTooltip, moveItemTooltip, hideItemTooltip } from '../components/ItemTooltip';
import { QuestDetailFloat } from '../components/QuestDetailFloat';
import { isMobileBrowser } from '../lib/mobile-input';

const DESKTOP_MIN_ZOOM = 0.45;
const MOBILE_MIN_ZOOM = 0.2;

function QuestIcon({
  icon,
  iconTexture,
  size,
}: {
  icon: string;
  iconTexture?: string;
  size: number;
}) {
  useGameStore((s) => s.assetVersion);
  const texUrl = clientAssets.getQuestTextureUrl(iconTexture);
  const [failedUrl, setFailedUrl] = useState<string | null>(null);
  if (texUrl && failedUrl !== texUrl) {
    return (
      <img
        src={texUrl}
        alt=""
        width={size}
        height={size}
        draggable={false}
        style={{
          width: size,
          height: size,
          objectFit: 'contain',
          imageRendering: 'pixelated',
          pointerEvents: 'none',
          flexShrink: 0,
        }}
        onError={() => setFailedUrl(texUrl)}
      />
    );
  }
  return <ItemBadge id={icon} size={size} disableTooltip disableScale />;
}

function QuestShapeSvg({ shape, r, fill, stroke, strokeWidth }: {
  shape?: QuestEntry['shape'];
  r: number;
  fill: string;
  stroke: string;
  strokeWidth: number;
}) {
  const s = shape || 'circle';
  if (s === 'none') return null;
  if (s === 'square') {
    return <rect x={-r} y={-r} width={r * 2} height={r * 2} fill={fill} stroke={stroke} strokeWidth={strokeWidth} />;
  }
  if (s === 'rsquare') {
    return <rect x={-r} y={-r} width={r * 2} height={r * 2} rx={r * 0.34} fill={fill} stroke={stroke} strokeWidth={strokeWidth} />;
  }
  if (s === 'diamond') {
    const pts = `0,${-r * 1.15} ${r * 1.15},0 0,${r * 1.15} ${-r * 1.15},0`;
    return <polygon points={pts} fill={fill} stroke={stroke} strokeWidth={strokeWidth} />;
  }
  if (s === 'pentagon' || s === 'hexagon' || s === 'octagon') {
    const sides = s === 'pentagon' ? 5 : s === 'hexagon' ? 6 : 8;
    const pts: string[] = [];
    for (let i = 0; i < sides; i++) {
      const a = (Math.PI * 2 * i) / sides - Math.PI / 2;
      pts.push(`${(Math.cos(a) * r * 1.08).toFixed(1)},${(Math.sin(a) * r * 1.08).toFixed(1)}`);
    }
    return <polygon points={pts.join(' ')} fill={fill} stroke={stroke} strokeWidth={strokeWidth} />;
  }
  if (s === 'gear') {
    const teeth = 8;
    const pts: string[] = [];
    for (let i = 0; i < teeth * 2; i++) {
      const a = (Math.PI * i) / teeth - Math.PI / 2;
      const rad = i % 2 === 0 ? r * 1.18 : r * 0.88;
      pts.push(`${(Math.cos(a) * rad).toFixed(1)},${(Math.sin(a) * rad).toFixed(1)}`);
    }
    return <polygon points={pts.join(' ')} fill={fill} stroke={stroke} strokeWidth={strokeWidth} />;
  }
  if (s === 'heart') {
    const d = `M 0 ${r * 0.92} C ${-r * 1.35} ${r * 0.25}, ${-r * 1.15} ${-r * 1.1}, 0 ${-r * 0.35} C ${r * 1.15} ${-r * 1.1}, ${r * 1.35} ${r * 0.25}, 0 ${r * 0.92} Z`;
    return <path d={d} fill={fill} stroke={stroke} strokeWidth={strokeWidth} />;
  }
  return <circle r={r} fill={fill} stroke={stroke} strokeWidth={strokeWidth} />;
}

export function QuestBook() {
  const quests = useGameStore((s) => s.quests);
  const authInfo = useGameStore((s) => s.authInfo);
  const itemMap = useGameStore((s) => s.itemMap);
  const assetVersion = useGameStore((s) => s.assetVersion);
  const completeCheckmark = useGameStore((s) => s.completeQuestCheckmark);
  const claimReward = useGameStore((s) => s.claimQuestReward);
  const collectAllQuestRewards = useGameStore((s) => s.collectAllQuestRewards);
  const claimEmergencyItems = useGameStore((s) => s.claimEmergencyItems);
  const pushToast = useGameStore((s) => s.pushToast);
  const togglePanel = useGameStore((s) => s.togglePanel);

  const questBgUrl = useMemo(() => clientAssets.getQuestBackgroundUrl(), [assetVersion]);

  const [chapterId, setChapterId] = useState<string>('');
  const [selectedQuestId, setSelectedQuestId] = useState<string>('');
  const [chapterQuery, setChapterQuery] = useState('');
  const [collapsedGroups, setCollapsedGroups] = useState<Record<string, boolean>>({});
  const [pan, setPan] = useState({ x: 0, y: 0 });
  const [zoom, setZoom] = useState(1);
  const dragRef = useRef<{ sx: number; sy: number; ox: number; oy: number } | null>(null);
  const questPointersRef = useRef<Map<number, { x: number; y: number }>>(new Map());
  const pinchRef = useRef<{ dist: number; zoom: number } | null>(null);
  const [hoverQuest, setHoverQuest] = useState<{ q: QuestEntry; x: number; y: number } | null>(null);
  const isPhone = isMobileBrowser();
  const [sidebarOpen, setSidebarOpen] = useState(() => !isPhone);
  const [detailOpen, setDetailOpen] = useState(true);
  const [detailPos, setDetailPos] = useState<{ x: number; y: number } | null>(null);
  const didAutoFitRef = useRef(false);
  const [busyAction, setBusyAction] = useState<'collect' | 'emergency' | null>(null);
  const [claiming, setClaiming] = useState(false);
  const backdropDownRef = useRef(false);
  const [bgFailed, setBgFailed] = useState(false);
  const [viewport, setViewport] = useState(() => (isMobileBrowser() ? { w: 0, h: 0 } : { w: 900, h: 560 }));
  const wrapRef = useRef<HTMLDivElement | null>(null);
  const layoutRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    const el = wrapRef.current;
    if (!el) return;
    const update = () => setViewport({ w: el.clientWidth, h: el.clientHeight });
    update();
    const ro = new ResizeObserver(update);
    ro.observe(el);
    return () => ro.disconnect();
  }, [quests]);

  useEffect(() => {
    setBgFailed(false);
  }, [questBgUrl]);

  useEffect(() => {
    const el = wrapRef.current;
    if (!el) return;
    const minZoom = isPhone ? MOBILE_MIN_ZOOM : DESKTOP_MIN_ZOOM;
    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      setZoom((z) => Math.max(minZoom, Math.min(2.6, z * (e.deltaY < 0 ? 1.12 : 0.89))));
    };
    el.addEventListener('wheel', onWheel, { passive: false });
    return () => el.removeEventListener('wheel', onWheel);
  }, [quests, isPhone]);

  const groupedChapters = useMemo(() => {
    const groups = new Map<string, QuestChapter[]>();
    const q = chapterQuery.trim().toLowerCase();
    for (const ch of quests?.chapters ?? []) {
      if (q && !ch.title.toLowerCase().includes(q) && !(ch.group || '').toLowerCase().includes(q)) continue;
      const g = ch.group?.trim() || '默认章节';
      if (!groups.has(g)) groups.set(g, []);
      groups.get(g)!.push(ch);
    }
    return Array.from(groups.entries());
  }, [quests, chapterQuery]);

  const activeChapter = useMemo(() => {
    if (!quests?.chapters.length) return null;
    return quests.chapters.find((c) => c.id === chapterId) ?? quests.chapters[0];
  }, [quests, chapterId]);

  const visibleQuests = useMemo(() => {
    if (!activeChapter) return [];
    return activeChapter.quests.filter(
      (q) => !q.invisible || q.status === 'completed' || q.status === 'claimed',
    );
  }, [activeChapter]);

  const activeQuest = useMemo(() => {
    if (visibleQuests.length === 0) return null;
    return visibleQuests.find((q) => q.id === selectedQuestId) ?? visibleQuests[0] ?? null;
  }, [visibleQuests, selectedQuestId]);

  const sortedChapterImages = useMemo(() => {
    const imgs = activeChapter?.images ?? [];
    const bg: Array<{ img: QuestChapterImage; src: string; idx: number }> = [];
    const fg: Array<{ img: QuestChapterImage; src: string; idx: number }> = [];
    const ordered = imgs
      .map((img, idx) => ({ img, idx }))
      .sort((a, b) => (a.img.order ?? 0) - (b.img.order ?? 0) || a.idx - b.idx);
    for (const entry of ordered) {
      const src = clientAssets.getQuestTextureUrl(entry.img.image);
      if (!src) continue;
      if ((entry.img.order ?? 0) > 0) {
        fg.push({ ...entry, src });
      } else {
        bg.push({ ...entry, src });
      }
    }
    return { bg, fg };
  }, [activeChapter, assetVersion]);

  const bounds = useMemo(() => {
    const list = visibleQuests;
    const imgs = activeChapter?.images ?? [];
    if (list.length === 0 && imgs.length === 0) return { minX: -2, minY: -2, maxX: 6, maxY: 4 };
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    for (const q of list) {
      if (q.x < minX) minX = q.x;
      if (q.y < minY) minY = q.y;
      if (q.x > maxX) maxX = q.x;
      if (q.y > maxY) maxY = q.y;
    }
    for (const img of imgs) {
      const hw = (img.width || 0) / 2;
      const hh = (img.height || 0) / 2;
      if (img.x - hw < minX) minX = img.x - hw;
      if (img.y - hh < minY) minY = img.y - hh;
      if (img.x + hw > maxX) maxX = img.x + hw;
      if (img.y + hh > maxY) maxY = img.y + hh;
    }
    return { minX: minX - 1.5, minY: minY - 1.5, maxX: maxX + 1.5, maxY: maxY + 1.5 };
  }, [visibleQuests, activeChapter]);

  const SCALE = 78;
  const vbW = Math.max(480, (bounds.maxX - bounds.minX) * SCALE);
  const vbH = Math.max(360, (bounds.maxY - bounds.minY) * SCALE);
  const mobileFitZoom = Math.max(MOBILE_MIN_ZOOM, Math.min(1, Math.max(1, viewport.w - 24) / vbW, Math.max(1, viewport.h - 24) / vbH));

  useEffect(() => {
    if (!isPhone || didAutoFitRef.current || viewport.w <= 0 || viewport.h <= 0) return;
    didAutoFitRef.current = true;
    setZoom(mobileFitZoom);
  }, [isPhone, viewport.w, viewport.h, mobileFitZoom]);

  if (!quests) return null;

  const isLoggedIn = Boolean(authInfo?.loggedIn ?? quests.loggedIn);
  const boundName = authInfo?.name;
  const boundUuid = authInfo?.uuid || quests.accountUuid;

  const questMap = new Map(visibleQuests.map((q) => [q.id, q]));
  const cxOf = (x: number) => (x - bounds.minX) * SCALE;
  const cyOf = (y: number) => (y - bounds.minY) * SCALE;

  const statusLabel = (s: QuestEntry['status']) =>
    s === 'claimed' ? '已领取' : s === 'completed' ? '已完成（可领奖）' : s === 'available' ? '进行中' : '未解锁';

  const runQuestAction = async (kind: 'collect' | 'emergency', fn: (() => Promise<void>) | undefined) => {
    if (!isLoggedIn) {
      pushToast('error', '请先登录账号后再操作');
      return;
    }
    if (!fn) {
      pushToast('error', '当前版本暂不支持该操作');
      return;
    }
    setBusyAction(kind);
    try {
      await fn();
    } catch (err) {
      pushToast('error', err instanceof Error ? err.message : String(err));
    } finally {
      setBusyAction(null);
    }
  };

  const handleClaimReward = async () => {
    if (!activeQuest || claiming) return;
    setClaiming(true);
    try {
      await claimReward(activeQuest.id);
    } catch (err) {
      pushToast('error', err instanceof Error ? err.message : String(err));
    } finally {
      setClaiming(false);
    }
  };

  // Theme background: 16:9 image sized to cover the larger of graph bounds and viewport,
  // centered on the stage so it zooms/pans together with quest nodes.
  const bgAspectW = 16;
  const bgAspectH = 9;
  const bgBoxW = Math.max(vbW, viewport.w);
  const bgBoxH = Math.max(vbH, viewport.h);
  const bgCover = Math.max(bgBoxW / bgAspectW, bgBoxH / bgAspectH);
  const bgW = bgCover * bgAspectW;
  const bgH = bgCover * bgAspectH;

  return (
    <div
      className="modal-backdrop"
      onPointerDown={(e) => {
        backdropDownRef.current = e.target === e.currentTarget;
      }}
      onClick={(e) => {
        // Only a gesture that both started and ended on the backdrop may close the book.
        // Re-rendering after a reward claim must never let a retargeted click dismiss the UI.
        const fromBackdrop = backdropDownRef.current && e.target === e.currentTarget;
        backdropDownRef.current = false;
        if (fromBackdrop) togglePanel('quests', false);
      }}
    >
      <div
        className="modal-card xl quest-modal-fixed"
        onPointerDown={(e) => {
          e.stopPropagation();
          backdropDownRef.current = false;
        }}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="modal-header" style={{ flexShrink: 0 }}>
          <div>
            <div className="modal-title">FTB 任务书 · {quests.title}</div>
            <div className="modal-sub">
              {isPhone ? (
                <>队伍：{quests.teamName} · {isLoggedIn ? (boundName || '已登录') : '未登录（只读）'} · 双指缩放/单指拖动 · {quests.chapters.length} 章</>
              ) : (
                <>
                  队伍：{quests.teamName} · 账号：
                  {isLoggedIn
                    ? `${boundName ? `${boundName} ` : ''}${boundUuid ? `(${boundUuid.slice(0, 8)}…)` : '已登录'}`
                    : '未登录（只读）'}
                  {' · '}滚轮缩放、拖拽画布平移 · 共 {quests.chapters.length} 章
                </>
              )}
            </div>
          </div>
          <div style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
            <button
              className="mini-btn accent"
              disabled={!isLoggedIn || busyAction !== null}
              title="一键领取所有可领取的任务奖励"
              onClick={() => void runQuestAction('collect', collectAllQuestRewards)}
            >
              {busyAction === 'collect' ? '领取中…' : '一键领取'}
            </button>
            <button
              className="mini-btn"
              disabled={!isLoggedIn || busyAction !== null}
              title="领取应急物品（卡任务时使用）"
              onClick={() => void runQuestAction('emergency', claimEmergencyItems)}
            >
              {busyAction === 'emergency' ? '发放中…' : '应急物品'}
            </button>
            <button className="mini-btn" onClick={() => { setPan({ x: 0, y: 0 }); setZoom(isPhone ? mobileFitZoom : 1); }}>
              重置视角
            </button>
            <button className="icon-btn" onClick={() => togglePanel('quests', false)}>
              ×
            </button>
          </div>
        </div>

        {!isLoggedIn && (
          <div className="quest-auth-banner">
            <span>⚠️ 未登录账号：任务书进度绑定登录的 UUID 账号，请先登录后再完成任务或领取奖励</span>
            <button
              className="mini-btn accent"
              onClick={() => togglePanel('login', true)}
            >
              立即登录
            </button>
          </div>
        )}

        <div className="quest-layout fixed" ref={layoutRef}>
          <aside className={`quest-chapters scrollable overlay ${sidebarOpen ? '' : 'collapsed'}`}>
            <input
              className="text-input sm"
              placeholder="过滤章节..."
              value={chapterQuery}
              onChange={(e) => setChapterQuery(e.target.value)}
              style={{ marginBottom: 6, flexShrink: 0 }}
            />
            <div className="quest-chapter-scroll">
              {groupedChapters.map(([groupName, chList]) => {
                const collapsed = Boolean(collapsedGroups[groupName]);
                return (
                  <div key={groupName} className="quest-group">
                    <button
                      className="quest-group-header"
                      onClick={() => setCollapsedGroups((s) => ({ ...s, [groupName]: !collapsed }))}
                    >
                      <span>{collapsed ? '▸' : '▾'} {groupName}</span>
                      <span className="panel-sub">{chList.length}</span>
                    </button>
                    {!collapsed && (
                      <div className="quest-group-items">
                        {chList.map((ch) => {
                          const pct = ch.totalCount > 0 ? Math.round((ch.completedCount / ch.totalCount) * 100) : 0;
                          return (
                            <button
                              key={ch.id}
                              className={`chapter-btn ${activeChapter?.id === ch.id ? 'active' : ''}`}
                              onClick={() => {
                                setChapterId(ch.id);
                                const firstVisible = ch.quests.find(
                                  (q) => !q.invisible || q.status === 'completed' || q.status === 'claimed',
                                );
                                setSelectedQuestId(firstVisible?.id ?? ch.quests[0]?.id ?? '');
                                setPan({ x: 0, y: 0 });
                                setZoom(1);
                              }}
                            >
                              <QuestIcon icon={ch.icon} iconTexture={ch.iconTexture} size={22} />
                              <div className="chapter-meta">
                                <div className="chapter-title">{ch.title}</div>
                                <div className="panel-sub">
                                  {ch.completedCount}/{ch.totalCount} · {pct}%
                                </div>
                              </div>
                            </button>
                          );
                        })}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          </aside>

          <div
            className="quest-graph-wrap"
            ref={wrapRef}
            onPointerDown={(e) => {
              if ((e.target as HTMLElement).closest('button')) return;
              if (e.pointerType === 'touch' || e.pointerType === 'pen') {
                try {
                  e.currentTarget.setPointerCapture(e.pointerId);
                } catch {}
                if (e.isPrimary) {
                  questPointersRef.current.clear();
                  pinchRef.current = null;
                }
                questPointersRef.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
                if (questPointersRef.current.size === 1) {
                  pinchRef.current = null;
                  dragRef.current = { sx: e.clientX, sy: e.clientY, ox: pan.x, oy: pan.y };
                } else if (questPointersRef.current.size === 2) {
                  const [a, b] = Array.from(questPointersRef.current.values());
                  pinchRef.current = { dist: Math.max(1, Math.hypot(a.x - b.x, a.y - b.y)), zoom };
                  dragRef.current = null;
                }
                return;
              }
              dragRef.current = { sx: e.clientX, sy: e.clientY, ox: pan.x, oy: pan.y };
            }}
            onPointerMove={(e) => {
              if (e.pointerType === 'touch' || e.pointerType === 'pen') {
                if (!questPointersRef.current.has(e.pointerId)) return;
                questPointersRef.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
                if (pinchRef.current && questPointersRef.current.size >= 2) {
                  const [a, b] = Array.from(questPointersRef.current.values());
                  const dist = Math.max(1, Math.hypot(a.x - b.x, a.y - b.y));
                  setZoom(Math.max(isPhone ? MOBILE_MIN_ZOOM : DESKTOP_MIN_ZOOM, Math.min(2.6, pinchRef.current.zoom * (dist / pinchRef.current.dist))));
                  return;
                }
              }
              const d = dragRef.current;
              if (!d) return;
              setPan({ x: d.ox + (e.clientX - d.sx), y: d.oy + (e.clientY - d.sy) });
            }}
            onPointerUp={(e) => {
              if (e.pointerType === 'touch' || e.pointerType === 'pen') {
                questPointersRef.current.delete(e.pointerId);
                if (questPointersRef.current.size < 2) pinchRef.current = null;
              }
              dragRef.current = null;
            }}
            onPointerCancel={(e) => {
              questPointersRef.current.delete(e.pointerId);
              if (questPointersRef.current.size < 2) pinchRef.current = null;
              dragRef.current = null;
            }}
            onPointerLeave={() => { dragRef.current = null; pinchRef.current = null; questPointersRef.current.clear(); setHoverQuest(null); }}
          >
            {activeChapter ? (
              <div
                className="quest-canvas-stage"
                style={{
                  width: vbW,
                  height: vbH,
                  transform: `translate(${pan.x}px, ${pan.y}px) scale(${zoom})`,
                  transformOrigin: 'center center',
                }}
              >
                {questBgUrl && !bgFailed && (
                  <img
                    className="quest-bg-image"
                    src={questBgUrl}
                    alt=""
                    draggable={false}
                    onError={() => setBgFailed(true)}
                    style={{
                      position: 'absolute',
                      left: (vbW - bgW) / 2,
                      top: (vbH - bgH) / 2,
                      width: bgW,
                      height: bgH,
                      zIndex: -1,
                      pointerEvents: 'none',
                      userSelect: 'none',
                    }}
                  />
                )}

                {sortedChapterImages.bg.map(({ img, src, idx }) => (
                  <img
                    key={img.id ?? `bg-${img.image}-${idx}`}
                    src={src}
                    alt=""
                    draggable={false}
                    style={{
                      position: 'absolute',
                      left: cxOf(img.x),
                      top: cyOf(img.y),
                      width: img.width * SCALE,
                      height: img.height * SCALE,
                      transform: `translate(-50%, -50%) rotate(${img.rotation ?? 0}deg)`,
                      opacity: Math.max(0, Math.min(1, (img.alpha ?? 255) / 255)),
                      pointerEvents: 'none',
                      imageRendering: 'pixelated',
                    }}
                  />
                ))}

                <svg
                  className="quest-svg-layer"
                  width={vbW}
                  height={vbH}
                  viewBox={`0 0 ${vbW} ${vbH}`}
                >
                  {visibleQuests.flatMap((q) =>
                    q.dependencies.map((depId) => {
                      const dep = questMap.get(depId);
                      if (!dep) return null;
                      const done = dep.status === 'completed' || dep.status === 'claimed';
                      return (
                        <line
                          key={`${depId}->${q.id}`}
                          x1={cxOf(dep.x)}
                          y1={cyOf(dep.y)}
                          x2={cxOf(q.x)}
                          y2={cyOf(q.y)}
                          stroke={done ? '#4be8a8' : '#334565'}
                          strokeWidth={done ? 3 : 2}
                          strokeDasharray={done ? undefined : '5 4'}
                        />
                      );
                    }),
                  )}

                  {visibleQuests.map((q) => {
                    const cx = cxOf(q.x);
                    const cy = cyOf(q.y);
                    const isSel = activeQuest?.id === q.id;
                    const r = Math.round(22 * Math.max(0.7, Math.min(2.0, q.size ?? 1)));
                    const stroke =
                      q.status === 'claimed'
                        ? '#4be8a8'
                        : q.status === 'completed'
                          ? '#ffd059'
                          : q.status === 'available'
                            ? '#58c7ff'
                            : '#3a465e';
                    return (
                      <g key={q.id} transform={`translate(${cx}, ${cy})`}>
                        <QuestShapeSvg
                          shape={q.shape}
                          r={isSel ? r + 3 : r}
                          fill={q.status === 'locked' ? '#141a29' : isSel ? '#233455' : '#1b273e'}
                          stroke={stroke}
                          strokeWidth={isSel ? 3.2 : 2}
                        />
                        {q.canClaim && <circle cx={r * 0.72} cy={-r * 0.72} r={5.5} fill="#ffd059" />}
                        {q.status === 'claimed' && (
                          <text x={r * 0.72} y={-r * 0.56} textAnchor="middle" fill="#4be8a8" fontSize="13" fontWeight="800">
                            ✓
                          </text>
                        )}
                      </g>
                    );
                  })}
                </svg>

                {visibleQuests.map((q) => {
                  const cx = cxOf(q.x);
                  const cy = cyOf(q.y);
                  const r = Math.round(22 * Math.max(0.7, Math.min(2.0, q.size ?? 1)));
                  const btnSz = r * 2;
                  const iconSz = Math.min(34, Math.max(18, Math.round(r * 1.18)));
                  return (
                    <button
                      key={q.id}
                      type="button"
                      className={`quest-node quest-node-btn ${activeQuest?.id === q.id ? 'selected' : ''}`}
                      style={{
                        left: cx - r,
                        top: cy - r,
                        width: btnSz,
                        height: btnSz,
                      }}
                      onClick={() => { setSelectedQuestId(q.id); setDetailOpen(true); }}
                      onMouseEnter={(e) => setHoverQuest({ q, x: e.clientX, y: e.clientY })}
                      onMouseMove={(e) => setHoverQuest({ q, x: e.clientX, y: e.clientY })}
                      onMouseLeave={() => setHoverQuest(null)}
                    >
                      <QuestIcon icon={q.icon} iconTexture={q.iconTexture} size={iconSz} />
                    </button>
                  );
                })}

                {sortedChapterImages.fg.map(({ img, src, idx }) => (
                  <img
                    key={img.id ?? `fg-${img.image}-${idx}`}
                    src={src}
                    alt=""
                    draggable={false}
                    style={{
                      position: 'absolute',
                      left: cxOf(img.x),
                      top: cyOf(img.y),
                      width: img.width * SCALE,
                      height: img.height * SCALE,
                      transform: `translate(-50%, -50%) rotate(${img.rotation ?? 0}deg)`,
                      opacity: Math.max(0, Math.min(1, (img.alpha ?? 255) / 255)),
                      pointerEvents: 'none',
                      imageRendering: 'pixelated',
                    }}
                  />
                ))}
              </div>
            ) : null}

            <button
              type="button"
              className="quest-sidebar-toggle"
              style={{ left: sidebarOpen ? 242 : 10 }}
              title={sidebarOpen ? '收起章节列表' : '展开章节列表'}
              aria-label={sidebarOpen ? '收起章节列表' : '展开章节列表'}
              onClick={() => setSidebarOpen((o) => !o)}
            >
              {sidebarOpen ? '◀' : '▶'} 章节
            </button>

            <div className="quest-zoom-badge">{Math.round(zoom * 100)}%</div>

            {hoverQuest && (
              <div
                className="mc-tooltip"
                style={{
                  left: Math.min(window.innerWidth - 280, hoverQuest.x + 14),
                  top: Math.max(12, hoverQuest.y - 12),
                }}
              >
                <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 4 }}>
                  <QuestIcon icon={hoverQuest.q.icon} iconTexture={hoverQuest.q.iconTexture} size={26} />
                  <div>
                    <div className="mc-tooltip-title rarity-uncommon">{hoverQuest.q.title}</div>
                    <div className="mc-tooltip-line muted" style={{ fontSize: 11 }}>
                      {getLocalizedNameFromMap(hoverQuest.q.icon, itemMap)} · {hoverQuest.q.icon}
                    </div>
                  </div>
                </div>
                {hoverQuest.q.subtitle && <div className="mc-tooltip-line muted">{hoverQuest.q.subtitle}</div>}
                <div className="mc-tooltip-line">状态：{statusLabel(hoverQuest.q.status)}</div>
                <div className="mc-tooltip-line muted">
                  任务：{hoverQuest.q.tasks.filter((t) => t.completed).length}/{hoverQuest.q.tasks.length} · 奖励：{hoverQuest.q.rewards.length}
                </div>
              </div>
            )}
          </div>

          {activeQuest && detailOpen && (
            <QuestDetailFloat
              boundsRef={layoutRef}
              pos={detailPos}
              onPosChange={setDetailPos}
              onClose={() => setDetailOpen(false)}
            >
              <>
                <div className="quest-detail-cols">
                  <div className="quest-detail-main">
                    <div className="quest-detail-head">
                      <QuestIcon icon={activeQuest.icon} iconTexture={activeQuest.iconTexture} size={36} />
                      <div>
                        <div className="quest-detail-title">{activeQuest.title}</div>
                        {activeQuest.subtitle && <div className="panel-sub">{activeQuest.subtitle}</div>}
                      </div>
                    </div>

                    {activeQuest.description.length > 0 && (
                      <div className="quest-desc">
                        {activeQuest.description.map((line, i) => (
                          <p key={i}>{line}</p>
                        ))}
                      </div>
                    )}
                  </div>

                  <div className="quest-detail-side">
                <div className="section-label">任务目标</div>
                <div className="quest-list">
                  {activeQuest.tasks.map((t) => (
                    <div
                      key={t.id}
                      className={`quest-row ${t.completed ? 'done' : ''}`}
                      onMouseEnter={(e) => {
                        if (t.item) showItemTooltip({ itemId: t.item, count: t.count, hint: `进度 ${t.progress} / ${t.count}`, x: e.clientX, y: e.clientY });
                      }}
                      onMouseMove={(e) => moveItemTooltip(e.clientX, e.clientY)}
                      onMouseLeave={hideItemTooltip}
                    >
                      {t.item ? <ItemBadge id={t.item} size={24} disableTooltip /> : <span className="check-glyph">☑</span>}
                      <div className="quest-row-info">
                        <div>{t.title || (t.item ? getLocalizedNameFromMap(t.item, itemMap) : t.type)}</div>
                        <div className="panel-sub">
                          {t.progress} / {t.count} {t.completed ? '· 已完成' : ''}
                        </div>
                      </div>
                      {t.type === 'checkmark' && !t.completed && activeQuest.status !== 'locked' && (
                        <button
                          className="mini-btn accent"
                          disabled={!isLoggedIn}
                          title={!isLoggedIn ? '请先登录账号后再完成任务' : undefined}
                          onClick={() => void completeCheckmark(activeQuest.id, t.id)}
                        >
                          确认完成
                        </button>
                      )}
                    </div>
                  ))}
                </div>

                <div className="section-label">任务奖励</div>
                <div className="quest-list">
                  {activeQuest.rewards.map((r) => (
                    <div
                      key={r.id}
                      className={`quest-row ${r.claimed ? 'done' : ''}`}
                      onMouseEnter={(e) => {
                        if (r.item) showItemTooltip({ itemId: r.item, count: r.count ?? 1, hint: r.claimed ? '已领取' : '待领取奖励', x: e.clientX, y: e.clientY });
                      }}
                      onMouseMove={(e) => moveItemTooltip(e.clientX, e.clientY)}
                      onMouseLeave={hideItemTooltip}
                    >
                      {r.item ? <ItemBadge id={r.item} size={24} disableTooltip /> : <span className="check-glyph">★</span>}
                      <div className="quest-row-info">
                        <div>
                          {r.title || (r.item ? `${getLocalizedNameFromMap(r.item, itemMap)} ×${r.count ?? 1}` : r.type)}
                        </div>
                        <div className="panel-sub">{r.claimed ? '已领取' : '待领取'}</div>
                      </div>
                    </div>
                  ))}
                </div>

                <button
                  className="primary-btn full quest-claim-btn"
                  disabled={!isLoggedIn || !activeQuest.canClaim || claiming}
                  onPointerDown={(e) => {
                    backdropDownRef.current = false;
                    e.stopPropagation();
                  }}
                  onClick={(e) => {
                    e.preventDefault();
                    e.stopPropagation();
                    void handleClaimReward();
                  }}
                >
                  {claiming
                    ? '领取中…'
                    : !isLoggedIn
                      ? '请先登录后领取奖励'
                      : activeQuest.status === 'claimed'
                        ? '已领取全部奖励'
                        : activeQuest.canClaim
                          ? '领取奖励至背包'
                          : activeQuest.status === 'locked'
                            ? '需先完成前置任务'
                            : '目标未完成'}
                </button>
                  </div>
                </div>
              </>
            </QuestDetailFloat>
          )}
        </div>
      </div>
    </div>
  );
}
