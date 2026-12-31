import { useEffect, useMemo, useRef, useState } from 'react';
import type { AeKeyKind, AeNetworkStatus, AeStorageBucket, CraftPreviewResult, PlayerState } from '@wmp/protocol';
import { useGameStore } from '../store/gameStore';
import { gatewayClient } from '../lib/ws-client';
import { getLocalizedNameFromMap } from '../lib/i18n';
import {
  beginItemPointerDrag,
  registerDropZone,
  useItemDragState,
  type DragItemPayload,
} from '../lib/itemDrag';
import { ItemBadge, formatCount } from '../components/ItemBadge';
import { FloatingWindow } from '../components/FloatingWindow';
import { showItemTooltip, moveItemTooltip, hideItemTooltip } from '../components/ItemTooltip';
import { Ae2VanillaTerminal } from './Ae2VanillaTerminal';

interface ProcessingSlot {
  itemId: string;
  count: number;
}

type CraftPatSubMode = 'crafting' | 'stonecutting' | 'smithing';

interface PatternPreviewResp {
  mode: string;
  matched: boolean;
  recipeId?: string;
  output?: { item: string; count: number };
  outputs?: Array<{ item: string; count: number; recipeId?: string }>;
}

const MAX_PROC_INPUTS = 36;
const DEFAULT_PROC_INPUTS = 18;
const PROC_OUTPUTS = 6;

function renderBucketRow(label: string, accent: string, b?: AeStorageBucket) {
  if (!b) return null;
  const bPct = b.totalBytes > 0 ? Math.min(100, Math.round((b.usedBytes / b.totalBytes) * 100)) : 0;
  return (
    <div key={label} style={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 10.5, alignItems: 'baseline' }}>
        <span style={{ color: accent, fontWeight: 600 }}>{label}</span>
        <span style={{ color: '#cbd5e1' }}>
          <b>{formatCount(b.usedBytes)}</b>/{formatCount(b.totalBytes)} B · {b.usedTypes}/{b.totalTypes} 种
        </span>
      </div>
      <div className="progress-track" style={{ height: 4, background: 'rgba(15,23,42,0.85)' }}>
        <div
          className="progress-fill"
          style={{
            width: `${bPct}%`,
            background: bPct >= 90 ? '#ef4444' : bPct >= 70 ? '#f59e0b' : accent,
          }}
        />
      </div>
    </div>
  );
}

export function Ae2Terminal() {
  const uiRenderMode = useGameStore((s) => s.uiRenderMode);
  if (uiRenderMode === 'vanilla') return <Ae2VanillaTerminal />;
  return <Ae2TerminalReal />;
}

function Ae2TerminalReal() {
  const ae2 = useGameStore((s) => s.ae2);
  const ae2DirectTerminal = useGameStore((s) => s.ae2DirectTerminal);
  const ae2Mode = useGameStore((s) => s.ae2Mode);
  const ae2Window = useGameStore((s) => s.ae2Window);
  const ae2FillRequest = useGameStore((s) => s.ae2FillRequest);
  const ae2PatternAccessWindow = useGameStore((s) => s.ae2PatternAccessWindow);
  const ae2CpuWindow = useGameStore((s) => s.ae2CpuWindow);
  const player = useGameStore((s) => s.player);
  const itemMap = useGameStore((s) => s.itemMap);

  const aeStore = useGameStore((s) => s.aeStore);
  const aeExtract = useGameStore((s) => s.aeExtract);
  const openAe2CraftReq = useGameStore((s) => s.openAe2CraftReq);
  const toggleAe2CpuWindow = useGameStore((s) => s.toggleAe2CpuWindow);
  const setAe2Mode = useGameStore((s) => s.setAe2Mode);
  const toggleAe2PatternAccess = useGameStore((s) => s.toggleAe2PatternAccess);
  const ae2EncodePattern = useGameStore((s) => s.ae2EncodePattern);
  const togglePanel = useGameStore((s) => s.togglePanel);
  const pushToast = useGameStore((s) => s.pushToast);

  const [query, setQuery] = useState('');
  const [filter, setFilter] = useState<'all' | 'stored' | 'craftable'>('all');
  const [kindFilter, setKindFilter] = useState<'all' | AeKeyKind>('all');

  // 2-in-1 ME Crafting + Pattern Encoding state
  const [meGrid, setMeGrid] = useState<Array<string | null>>(() => Array(9).fill(null));
  const [mePreview, setMePreview] = useState<CraftPreviewResult | null>(null);
  const [craftingGridBusy, setCraftingGridBusy] = useState(false);

  const [patSubMode, setPatSubMode] = useState<CraftPatSubMode>('crafting');
  const [stoneInput, setStoneInput] = useState<string | null>(null);
  const [stoneOptions, setStoneOptions] = useState<Array<{ item: string; count: number }>>([]);
  const [stoneSelectedOut, setStoneSelectedOut] = useState<string | null>(null);
  const [smithSlots, setSmithSlots] = useState<[string | null, string | null, string | null]>([null, null, null]);
  const [smithPreview, setSmithPreview] = useState<{ item: string; count: number } | null>(null);

  const [procInputCount, setProcInputCount] = useState(DEFAULT_PROC_INPUTS);
  const [procInputs, setProcInputs] = useState<Array<ProcessingSlot | null>>(() => Array(MAX_PROC_INPUTS).fill(null));
  const [procOutputs, setProcOutputs] = useState<Array<ProcessingSlot | null>>(() => Array(PROC_OUTPUTS).fill(null));

  const [allowSubstitutes, setAllowSubstitutes] = useState(true);
  const [allowFluidSubstitutes, setAllowFluidSubstitutes] = useState(false);
  const [autoInsertAssembler, setAutoInsertAssembler] = useState(true);
  const [encodingBusy, setEncodingBusy] = useState(false);

  const { hoveredZone } = useItemDragState();
  const lastFillSeqRef = useRef(0);

  // Respond to JEI fill requests directed at the ME Terminal
  useEffect(() => {
    if (!ae2FillRequest || ae2FillRequest.seq === lastFillSeqRef.current) return;
    lastFillSeqRef.current = ae2FillRequest.seq;
    const r = ae2FillRequest.recipe;
    if (r.category === 'crafting') {
      const next: Array<string | null> = Array(9).fill(null);
      if (r.grid && r.grid.length > 0) {
        for (let i = 0; i < Math.min(9, r.grid.length); i++) {
          const spec = r.grid[i];
          next[i] = spec?.item ?? spec?.alternatives?.[0] ?? null;
        }
      } else {
        let idx = 0;
        for (const inp of r.inputs) {
          const id = inp.item ?? inp.alternatives?.[0];
          if (!id) continue;
          for (let c = 0; c < inp.count && idx < 9; c++) next[idx++] = id;
        }
      }
      setMeGrid(next);
      setPatSubMode('crafting');
    } else if (r.category === 'stonecutting') {
      const inId = r.inputs[0]?.item ?? r.inputs[0]?.alternatives?.[0] ?? null;
      const outId = r.outputs[0]?.item ?? null;
      setStoneInput(inId);
      setStoneSelectedOut(outId);
      setPatSubMode('stonecutting');
      setAe2Mode('crafting_pattern');
    } else if (r.category === 'smithing') {
      setSmithSlots([
        r.inputs[0]?.item ?? r.inputs[0]?.alternatives?.[0] ?? null,
        r.inputs[1]?.item ?? r.inputs[1]?.alternatives?.[0] ?? null,
        r.inputs[2]?.item ?? r.inputs[2]?.alternatives?.[0] ?? null,
      ]);
      setPatSubMode('smithing');
      setAe2Mode('crafting_pattern');
    } else {
      const nextIn: Array<ProcessingSlot | null> = Array(MAX_PROC_INPUTS).fill(null);
      const nextOut: Array<ProcessingSlot | null> = Array(PROC_OUTPUTS).fill(null);
      r.inputs.slice(0, MAX_PROC_INPUTS).forEach((inp, i) => {
        const id = inp.item ?? inp.alternatives?.[0];
        if (id) nextIn[i] = { itemId: id, count: Math.max(1, inp.count || 1) };
      });
      r.outputs.slice(0, PROC_OUTPUTS).forEach((out, i) => {
        if (out.item) nextOut[i] = { itemId: out.item, count: Math.max(1, out.count || 1) };
      });
      if (r.inputs.length > procInputCount) {
        setProcInputCount(Math.min(MAX_PROC_INPUTS, Math.ceil(r.inputs.length / 6) * 6));
      }
      setProcInputs(nextIn);
      setProcOutputs(nextOut);
      setAe2Mode('processing_pattern');
    }
  }, [ae2FillRequest, procInputCount, setAe2Mode]);

  // Register unified pointer drop zones for ME deposit + 2-in-1 crafting/pattern slots
  const dropRef = useRef((zone: string, payload: DragItemPayload) => {
    void zone;
    void payload;
  });
  dropRef.current = (zone, payload) => {
    if (!payload.itemId) return;
    if (zone === 'ae2-store') {
      if (payload.source === 'inventory' || payload.source === 'hotbar') {
        const have = useGameStore.getState().player?.inventory[payload.itemId] ?? 0;
        if (have > 0) void aeStore(payload.itemId, Math.min(64, have));
      }
      return;
    }
    if (zone.startsWith('ae2-craft:')) {
      const idx = Number(zone.slice('ae2-craft:'.length));
      setMeGrid((prev) => {
        const next = [...prev];
        next[idx] = payload.itemId;
        return next;
      });
      return;
    }
    if (zone === 'ae2-stone-in') {
      setStoneInput(payload.itemId);
      setStoneSelectedOut(null);
      return;
    }
    if (zone.startsWith('ae2-smith:')) {
      const idx = Number(zone.slice('ae2-smith:'.length)) as 0 | 1 | 2;
      setSmithSlots((prev) => {
        const next: [string | null, string | null, string | null] = [...prev];
        next[idx] = payload.itemId;
        return next;
      });
      return;
    }
    if (zone.startsWith('ae2-proc-in:')) {
      const idx = Number(zone.slice('ae2-proc-in:'.length));
      setProcInputs((prev) => {
        const next = [...prev];
        next[idx] = { itemId: payload.itemId, count: prev[idx]?.itemId === payload.itemId ? prev[idx]!.count + 1 : 1 };
        return next;
      });
      return;
    }
    if (zone.startsWith('ae2-proc-out:')) {
      const idx = Number(zone.slice('ae2-proc-out:'.length));
      setProcOutputs((prev) => {
        const next = [...prev];
        next[idx] = { itemId: payload.itemId, count: prev[idx]?.itemId === payload.itemId ? prev[idx]!.count + 1 : 1 };
        return next;
      });
    }
  };

  useEffect(() => {
    if (!ae2Window.open) return;
    const unsubs: Array<() => void> = [
      registerDropZone('ae2-store', (p) => dropRef.current('ae2-store', p)),
      registerDropZone('ae2-stone-in', (p) => dropRef.current('ae2-stone-in', p)),
    ];
    for (let i = 0; i < 9; i++) {
      const idx = i;
      unsubs.push(registerDropZone(`ae2-craft:${idx}`, (p) => dropRef.current(`ae2-craft:${idx}`, p)));
    }
    for (let i = 0; i < procInputCount; i++) {
      const idx = i;
      unsubs.push(registerDropZone(`ae2-proc-in:${idx}`, (p) => dropRef.current(`ae2-proc-in:${idx}`, p)));
    }
    for (let i = 0; i < 3; i++) {
      const idx = i;
      unsubs.push(registerDropZone(`ae2-smith:${idx}`, (p) => dropRef.current(`ae2-smith:${idx}`, p)));
    }
    for (let i = 0; i < PROC_OUTPUTS; i++) {
      const idx = i;
      unsubs.push(registerDropZone(`ae2-proc-out:${idx}`, (p) => dropRef.current(`ae2-proc-out:${idx}`, p)));
    }
    return () => {
      for (const fn of unsubs) fn();
    };
  }, [ae2Window.open, procInputCount]);

  // Live crafting / pattern recipe preview
  useEffect(() => {
    if (!ae2Window.open) return;
    if (ae2Mode === 'processing_pattern') return;
    if (ae2Mode === 'crafting_pattern' && patSubMode === 'stonecutting') {
      if (!stoneInput) {
        setStoneOptions([]);
        setStoneSelectedOut(null);
        return;
      }
      const timer = window.setTimeout(() => {
        void gatewayClient
          .call<PatternPreviewResp>('ae2.patternPreview', { mode: 'stonecutting', inputItem: stoneInput })
          .then((res) => {
            const opts = res.outputs ?? [];
            setStoneOptions(opts);
            setStoneSelectedOut((prev) => (prev && opts.some((o) => o.item === prev) ? prev : opts[0]?.item ?? null));
          })
          .catch(() => setStoneOptions([]));
      }, 90);
      return () => window.clearTimeout(timer);
    }
    if (ae2Mode === 'crafting_pattern' && patSubMode === 'smithing') {
      if (!smithSlots[0] || !smithSlots[1] || !smithSlots[2]) {
        setSmithPreview(null);
        return;
      }
      const timer = window.setTimeout(() => {
        void gatewayClient
          .call<PatternPreviewResp>('ae2.patternPreview', {
            mode: 'smithing',
            template: smithSlots[0],
            base: smithSlots[1],
            addition: smithSlots[2],
          })
          .then((res) => setSmithPreview(res.matched && res.output ? res.output : null))
          .catch(() => setSmithPreview(null));
      }, 90);
      return () => window.clearTimeout(timer);
    }
    if (meGrid.every((s) => !s)) {
      setMePreview(null);
      return;
    }
    const timer = window.setTimeout(() => {
      void gatewayClient
        .call<CraftPreviewResult>('recipes.preview', { grid: meGrid })
        .then((res) => setMePreview(res))
        .catch(() => setMePreview(null));
    }, 90);
    return () => window.clearTimeout(timer);
  }, [meGrid, stoneInput, smithSlots, ae2Mode, patSubMode, ae2Window.open]);

  const items = useMemo(() => {
    const list = ae2?.items ?? [];
    const q = query.trim().toLowerCase();
    return list.filter((it) => {
      const k = it.kind ?? 'item';
      if (kindFilter !== 'all' && k !== kindFilter) return false;
      if (filter === 'stored' && it.amount <= 0) return false;
      if (filter === 'craftable' && !it.craftable) return false;
      if (!q) return true;
      const def = itemMap.get(it.id);
      const zh = getLocalizedNameFromMap(it.id, itemMap, def?.name).toLowerCase();
      return (
        it.id.toLowerCase().includes(q) ||
        (def?.name && def.name.toLowerCase().includes(q)) ||
        zh.includes(q)
      );
    });
  }, [ae2, filter, kindFilter, query, itemMap]);

  const meItemCounts = useMemo(() => {
    const m = new Map<string, number>();
    for (const it of ae2?.items ?? []) {
      if ((it.kind ?? 'item') === 'item') m.set(it.id, it.amount);
    }
    return m;
  }, [ae2]);

  if (!ae2Window.open || !ae2 || !player) return null;

  const blankPatternCount = ae2.blankPatternCount ?? meItemCounts.get('ae2:blank_pattern') ?? 0;

  const scaleProcPattern = (fn: (n: number) => number) => {
    setProcInputs((prev) => prev.map((s) => (s ? { ...s, count: Math.max(1, Math.min(99999, Math.round(fn(s.count)))) } : null)));
    setProcOutputs((prev) => prev.map((s) => (s ? { ...s, count: Math.max(1, Math.min(99999, Math.round(fn(s.count)))) } : null)));
  };

  const executeMeGridCraft = async (craftAll: boolean) => {
    if (!mePreview?.matched || craftingGridBusy) return;
    setCraftingGridBusy(true);
    try {
      const res = await gatewayClient.call<{
        ok: boolean;
        crafted: number;
        outputId: string;
        count: number;
        ae2?: AeNetworkStatus;
        player?: PlayerState;
      }>('ae2.craftGrid', {
        grid: meGrid,
        craftAll,
        directTerminal: ae2DirectTerminal,
      });
      if (res.ae2 || res.player) {
        useGameStore.setState((s) => ({
          ...(res.ae2 ? { ae2: res.ae2 } : {}),
          ...(res.player ? { player: res.player } : {}),
        }));
      }
      pushToast('success', `ME 合成成功：${res.count}× ${getLocalizedNameFromMap(res.outputId, itemMap)}`);
    } catch (e) {
      pushToast('error', e instanceof Error ? e.message : String(e));
    } finally {
      setCraftingGridBusy(false);
    }
  };

  const executeEncodePattern = async () => {
    if (encodingBusy) return;
    if (blankPatternCount <= 0 && (player.inventory['ae2:blank_pattern'] ?? 0) <= 0 && !player.creative) {
      pushToast('error', 'ME 网络和背包中没有可用的空白样板 (ae2:blank_pattern)');
      return;
    }
    setEncodingBusy(true);
    try {
      if (ae2Mode === 'processing_pattern') {
        const inputs = procInputs.slice(0, procInputCount).filter((s): s is ProcessingSlot => Boolean(s && s.itemId && s.count > 0));
        const outputs = procOutputs.filter((s): s is ProcessingSlot => Boolean(s && s.itemId && s.count > 0));
        if (inputs.length === 0 || outputs.length === 0) {
          pushToast('error', '处理样板至少需要 1 个输入和 1 个输出');
          return;
        }
        await ae2EncodePattern({
          mode: 'processing',
          inputs,
          outputs,
          autoInsertAssembler: false,
        });
      } else if (patSubMode === 'stonecutting') {
        if (!stoneInput || !stoneSelectedOut) {
          pushToast('error', '请放入输入物品并选择一个切石机产物');
          return;
        }
        await ae2EncodePattern({
          mode: 'stonecutting',
          inputItem: stoneInput,
          outputItem: stoneSelectedOut,
          allowSubstitutes,
          autoInsertAssembler,
        });
      } else if (patSubMode === 'smithing') {
        if (!smithSlots[0] || !smithSlots[1] || !smithSlots[2] || !smithPreview) {
          pushToast('error', '请放入完整的锻造台模板、基底和材料');
          return;
        }
        await ae2EncodePattern({
          mode: 'smithing',
          template: smithSlots[0],
          base: smithSlots[1],
          addition: smithSlots[2],
          allowSubstitutes,
          autoInsertAssembler,
        });
      } else {
        if (!mePreview?.matched) {
          pushToast('error', '当前 3×3 合成网格无法匹配任何配方');
          return;
        }
        await ae2EncodePattern({
          mode: 'crafting',
          grid: meGrid,
          allowSubstitutes,
          allowFluidSubstitutes,
          autoInsertAssembler,
        });
      }
    } finally {
      setEncodingBusy(false);
    }
  };

  const canEncode =
    ae2Mode === 'processing_pattern'
      ? procInputs.slice(0, procInputCount).some(Boolean) && procOutputs.some(Boolean)
      : patSubMode === 'stonecutting'
        ? Boolean(stoneInput && stoneSelectedOut)
        : patSubMode === 'smithing'
          ? Boolean(smithPreview)
          : Boolean(mePreview?.matched);

  const storedFe = ae2.storedEnergyFe ?? Math.round(ae2.storedEnergyAe * 2);
  const maxFe = ae2.maxEnergyFe ?? Math.round(ae2.maxEnergyAe * 2);
  const injFe = ae2.avgInjectionFe ?? Math.round((ae2.avgInjectionAe ?? 0) * 20) / 10;
  const useFe = ae2.avgUsageFe ?? Math.round((ae2.avgUsageAe ?? ae2.idlePowerUsageAe) * 20) / 10;
  const energyPct = maxFe > 0 ? Math.min(100, Math.round((storedFe / maxFe) * 100)) : 0;
  const cells = ae2.cells ?? [];
  const sbt = ae2.storageByType ?? {
    item: {
      usedBytes: ae2.usedItemBytes,
      totalBytes: ae2.totalItemBytes,
      usedTypes: ae2.usedItemTypes ?? 0,
      totalTypes: ae2.totalItemTypes ?? 0,
    },
    fluid: { usedBytes: 0, totalBytes: 0, usedTypes: 0, totalTypes: 0 },
    chemical: { usedBytes: 0, totalBytes: 0, usedTypes: 0, totalTypes: 0 },
  };
  const busyCpus = ae2.cpus.filter((c) => c.busy).length;

  const renderBlankPatternCounter = () => (
    <div
      className={`ae-blank-pattern-counter ${blankPatternCount <= 0 ? 'empty' : ''}`}
      title="不可移动 · 编写样板时自动消耗 ME 网络内的空白样板 (ae2:blank_pattern)"
    >
      <ItemBadge id="ae2:blank_pattern" size={22} disableTooltip disableScale />
      <span className="ae-blank-count">×{formatCount(blankPatternCount)}</span>
    </div>
  );

  return (
    <FloatingWindow
      windowId="ae2"
      x={ae2Window.x}
      y={ae2Window.y}
      zIndex={ae2Window.zIndex}
      width={960}
      className="ae2-float-win"
      onClose={() => togglePanel('ae2', false)}
      title={
        <span style={{ display: 'inline-flex', alignItems: 'center', gap: 8 }}>
          <span>ME 终端</span>
          <span className={`pill ${ae2.online ? 'ok' : 'warn'}`}>
            {ae2.online ? '在线' : '未绑定'}
          </span>
          <button
            className={`mini-btn ${ae2PatternAccessWindow.open ? 'accent' : ''}`}
            onClick={(e) => {
              e.stopPropagation();
              toggleAe2PatternAccess();
            }}
            title="打开独立的样板接口终端窗口"
          >
            ⊞ 接口终端
          </button>
          <button
            className={`mini-btn ${ae2CpuWindow.open ? 'accent' : ''}`}
            onClick={(e) => {
              e.stopPropagation();
              toggleAe2CpuWindow();
            }}
            title="打开独立的合成存储器 (CPU) 监控窗口"
          >
            ⚙ 合成存储器 ({busyCpus}/{ae2.cpus.length})
          </button>
        </span>
      }
      subtitle={`频道 ${ae2.usedChannels}/${ae2.maxChannels}${ae2.controllerPos ? ` · (${ae2.controllerPos.x}, ${ae2.controllerPos.y}, ${ae2.controllerPos.z})` : ''}${cells.length > 0 ? ` · ${cells.length} 块硬盘` : ''}`}
    >
      {!ae2DirectTerminal && ae2.online && ae2.hasWirelessAccessPoint === false && (
        <div className="map-unlogged-hint" style={{ marginBottom: 8 }}>
          远程使用 ME 终端需要网络中至少有 1 个通电的无线访问点 (ae2:wireless_access_point)，或请直接右键世界中的 ME 终端方块。
        </div>
      )}

      {/* Clean 2-column layout: Left = spacious storage list; Right (compact) = Energy + Split Storage + 2-in-1 Workbench */}
      <div className="ae-layout-2col">
        {/* LEFT COLUMN: ME Storage Item / Fluid / Chemical List */}
        <div className="ae-left-col">
          <div className="ae-toolbar">
            <input
              className="text-input sm"
              style={{ flex: 1, minWidth: 140 }}
              placeholder="搜索 ME 存储 / 样板..."
              value={query}
              onChange={(e) => setQuery(e.target.value)}
            />
            <div className="tab-row compact">
              {(['all', 'stored', 'craftable'] as const).map((f) => (
                <button
                  key={f}
                  className={`tab-btn ${filter === f ? 'active' : ''}`}
                  onClick={() => setFilter(f)}
                >
                  {f === 'all' ? '全部' : f === 'stored' ? '库存' : '可合成'}
                </button>
              ))}
            </div>
          </div>

          <div style={{ display: 'flex', gap: 4, flexWrap: 'wrap' }}>
            {(
              [
                ['all', '全部类型'],
                ['item', '物品'],
                ['fluid', '流体'],
                ['chemical', '化学品'],
              ] as const
            ).map(([k, lbl]) => (
              <button
                key={k}
                className={`mini-btn ${kindFilter === k ? 'accent' : ''}`}
                onClick={() => setKindFilter(k)}
              >
                {lbl}
              </button>
            ))}
          </div>

          <div
            data-drop-zone="ae2-store"
            className={`ae-grid-tall ${hoveredZone === 'ae2-store' ? 'drag-over' : ''}`}
            title="从底部背包拖入此处即可存入 ME 存储"
          >
            {items.map((it) => {
              const kind = it.kind ?? 'item';
              return (
                <div
                  key={`${kind}:${it.id}`}
                  onPointerDown={(e) => {
                    if (kind === 'item') beginItemPointerDrag(e, { source: 'ae2', itemId: it.id });
                  }}
                  className={`ae-slot ${it.craftable ? 'craftable' : ''} kind-${kind}`}
                  onClick={() => {
                    if (kind === 'item' && it.amount > 0) void aeExtract(it.id, Math.min(64, it.amount));
                    else if (it.craftable) openAe2CraftReq(it.id, 4);
                  }}
                  onContextMenu={(e) => {
                    e.preventDefault();
                    if (it.craftable) openAe2CraftReq(it.id, 4);
                  }}
                  onMouseEnter={(e) => {
                    showItemTooltip({
                      itemId: it.id,
                      count: it.amount,
                      hint: kind !== 'item'
                        ? `${kind === 'fluid' ? '流体' : '化学品'} · 存储量 ${formatCount(it.amount)} mB`
                        : it.craftable
                          ? '左键取出×64 · 拖拽至右侧合成/样板格 · 右键打开合成请求'
                          : '左键取出最多 64 个 · 拖拽至右侧合成/样板格',
                      x: e.clientX,
                      y: e.clientY,
                    });
                  }}
                  onMouseMove={(e) => moveItemTooltip(e.clientX, e.clientY)}
                  onMouseLeave={hideItemTooltip}
                >
                  <ItemBadge id={it.id} size={30} disableTooltip />
                  {it.amount > 0 && <span className="slot-count">{formatCount(it.amount)}</span>}
                  {it.craftable && (
                    <button
                      className="craft-tag-btn"
                      onClick={(e) => {
                        e.stopPropagation();
                        openAe2CraftReq(it.id, 4);
                      }}
                    >
                      合成
                    </button>
                  )}
                </div>
              );
            })}
          </div>
        </div>

        {/* RIGHT COLUMN (Compact): Energy + Split Storage Usage + 2-in-1 Workbench */}
        <div className="ae-right-col">
          {/* Network Energy (EF / FE) */}
          <div className="ae-compact-card energy">
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'baseline', fontSize: 11 }}>
              <span style={{ fontWeight: 700, color: '#7dd3fc' }}>⚡ 网络电量 (EF / FE)</span>
              <span style={{ fontWeight: 700, color: energyPct > 20 ? '#4ade80' : '#f87171' }}>{energyPct}%</span>
            </div>
            <div className="progress-track" style={{ height: 6, background: 'rgba(15,23,42,0.9)' }}>
              <div className="progress-fill" style={{ width: `${energyPct}%`, background: 'linear-gradient(90deg, #0ea5e9, #38bdf8, #4ade80)' }} />
            </div>
            <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 10.5, color: '#cbd5e1' }}>
              <span><b>{formatCount(storedFe)}</b> / {formatCount(maxFe)} FE</span>
              <span>
                <span style={{ color: '#4ade80' }}>+{injFe}</span> / <span style={{ color: '#fbbf24' }}>-{useFe}</span> FE/t
              </span>
            </div>
          </div>

          {/* Storage Usage split by Item / Fluid / Chemical */}
          <div className="ae-compact-card">
            <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 11, fontWeight: 700, color: '#cbd5e1', marginBottom: 3 }}>
              <span>💾 存储占用</span>
              <span className="panel-sub" style={{ fontWeight: 400 }}>{formatCount(ae2.usedItemBytes)} / {formatCount(ae2.totalItemBytes)} B</span>
            </div>
            <div style={{ display: 'flex', flexDirection: 'column', gap: 5 }}>
              {renderBucketRow('物品', '#38bdf8', sbt.item)}
              {renderBucketRow('流体', '#60a5fa', sbt.fluid)}
              {renderBucketRow('化学品', '#c084fc', sbt.chemical)}
              {sbt.other && (sbt.other.totalBytes > 0 || sbt.other.usedBytes > 0)
                ? renderBucketRow('其他', '#94a3b8', sbt.other)
                : null}
            </div>
          </div>

          {/* 2-in-1 ME Crafting + Pattern Encoding Area */}
          <div className="ae-workbench-box compact">
            <div className="ae-workbench-head">
              <div className="ae-workbench-tabs">
                <button className={`tab-btn ${ae2Mode === 'craft' ? 'active' : ''}`} onClick={() => setAe2Mode('craft')}>
                  合成
                </button>
                <button className={`tab-btn ${ae2Mode === 'crafting_pattern' ? 'active pat-craft-tab' : ''}`} onClick={() => setAe2Mode('crafting_pattern')}>
                  合成样板
                </button>
                <button className={`tab-btn ${ae2Mode === 'processing_pattern' ? 'active pat-proc-tab' : ''}`} onClick={() => setAe2Mode('processing_pattern')}>
                  处理样板
                </button>
              </div>
              {ae2Mode === 'crafting_pattern' && (
                <div className="tab-row compact">
                  {([['crafting', '工作台'], ['stonecutting', '切石'], ['smithing', '锻造']] as const).map(([sub, lbl]) => (
                    <button key={sub} className={`mini-btn ${patSubMode === sub ? 'accent' : ''}`} onClick={() => setPatSubMode(sub)}>
                      {lbl}
                    </button>
                  ))}
                </div>
              )}
            </div>

            {ae2Mode === 'processing_pattern' ? (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 7 }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', fontSize: 10.5 }}>
                  <span className="panel-sub">输入（{procInputCount} 格，可滚动）</span>
                  <div style={{ display: 'flex', gap: 3, alignItems: 'center' }}>
                    {procInputCount < MAX_PROC_INPUTS && (
                      <button className="mini-btn" onClick={() => setProcInputCount((n) => Math.min(MAX_PROC_INPUTS, n + 6))}>
                        +6格
                      </button>
                    )}
                    {procInputCount > DEFAULT_PROC_INPUTS && (
                      <button className="mini-btn" onClick={() => setProcInputCount((n) => Math.max(DEFAULT_PROC_INPUTS, n - 6))}>
                        -6格
                      </button>
                    )}
                  </div>
                </div>

                {/* Scrollable >9 processing input slots (18 default, expandable to 36) */}
                <div className="ae-proc-inputs-scroll">
                  {procInputs.slice(0, procInputCount).map((slot, idx) => {
                    const z = `ae2-proc-in:${idx}`;
                    return (
                      <div
                        key={idx}
                        data-drop-zone={z}
                        className={`pat-edit-slot ${hoveredZone === z ? 'drag-over' : ''}`}
                        onContextMenu={(e) => {
                          e.preventDefault();
                          setProcInputs((prev) => {
                            const next = [...prev];
                            next[idx] = null;
                            return next;
                          });
                        }}
                        onWheel={(e) => {
                          if (!slot) return;
                          e.preventDefault();
                          const delta = e.deltaY < 0 ? 1 : -1;
                          setProcInputs((prev) => {
                            const next = [...prev];
                            if (next[idx]) next[idx] = { ...next[idx]!, count: Math.max(1, Math.min(99999, next[idx]!.count + delta)) };
                            return next;
                          });
                        }}
                      >
                        {slot ? (
                          <>
                            <ItemBadge id={slot.itemId} size={26} disableTooltip disableScale />
                            <input
                              className="pat-qty-input"
                              type="number"
                              min={1}
                              max={99999}
                              value={slot.count}
                              onChange={(e) => {
                                const v = Math.max(1, Math.min(99999, Number(e.target.value) || 1));
                                setProcInputs((prev) => {
                                  const next = [...prev];
                                  if (next[idx]) next[idx] = { ...next[idx]!, count: v };
                                  return next;
                                });
                              }}
                            />
                          </>
                        ) : null}
                      </div>
                    );
                  })}
                </div>

                {/* Multiplier quick buttons: ×2 ×3 ÷2 ÷3 +1 -1 */}
                <div style={{ display: 'flex', gap: 4, alignItems: 'center', flexWrap: 'wrap' }}>
                  <span className="panel-sub" style={{ fontSize: 10 }}>倍乘:</span>
                  <button className="mini-btn" onClick={() => scaleProcPattern((n) => n * 2)}>×2</button>
                  <button className="mini-btn" onClick={() => scaleProcPattern((n) => n * 3)}>×3</button>
                  <button className="mini-btn" onClick={() => scaleProcPattern((n) => Math.max(1, Math.ceil(n / 2)))}>÷2</button>
                  <button className="mini-btn" onClick={() => scaleProcPattern((n) => Math.max(1, Math.ceil(n / 3)))}>÷3</button>
                  <button className="mini-btn" onClick={() => scaleProcPattern((n) => n + 1)}>+1</button>
                  <button className="mini-btn" onClick={() => scaleProcPattern((n) => Math.max(1, n - 1))}>-1</button>
                </div>

                <div className="panel-sub" style={{ fontSize: 10.5 }}>输出（{PROC_OUTPUTS} 格）</div>
                <div style={{ display: 'grid', gridTemplateColumns: `repeat(${PROC_OUTPUTS}, 44px)`, gap: 4 }}>
                  {procOutputs.map((slot, idx) => {
                    const z = `ae2-proc-out:${idx}`;
                    return (
                      <div
                        key={idx}
                        data-drop-zone={z}
                        className={`pat-edit-slot ${hoveredZone === z ? 'drag-over' : ''}`}
                        onContextMenu={(e) => {
                          e.preventDefault();
                          setProcOutputs((prev) => {
                            const next = [...prev];
                            next[idx] = null;
                            return next;
                          });
                        }}
                        onWheel={(e) => {
                          if (!slot) return;
                          e.preventDefault();
                          const delta = e.deltaY < 0 ? 1 : -1;
                          setProcOutputs((prev) => {
                            const next = [...prev];
                            if (next[idx]) next[idx] = { ...next[idx]!, count: Math.max(1, Math.min(99999, next[idx]!.count + delta)) };
                            return next;
                          });
                        }}
                      >
                        {slot ? (
                          <>
                            <ItemBadge id={slot.itemId} size={26} disableTooltip disableScale />
                            <input
                              className="pat-qty-input"
                              type="number"
                              min={1}
                              max={99999}
                              value={slot.count}
                              onChange={(e) => {
                                const v = Math.max(1, Math.min(99999, Number(e.target.value) || 1));
                                setProcOutputs((prev) => {
                                  const next = [...prev];
                                  if (next[idx]) next[idx] = { ...next[idx]!, count: v };
                                  return next;
                                });
                              }}
                            />
                          </>
                        ) : null}
                      </div>
                    );
                  })}
                </div>

                <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap', marginTop: 2 }}>
                  {renderBlankPatternCounter()}
                  <button className="primary-btn sm" disabled={!canEncode || encodingBusy} onClick={() => void executeEncodePattern()}>
                    {encodingBusy ? '编码中...' : '编写处理样板'}
                  </button>
                  <button
                    className="mini-btn"
                    onClick={() => {
                      setProcInputs(Array(MAX_PROC_INPUTS).fill(null));
                      setProcOutputs(Array(PROC_OUTPUTS).fill(null));
                    }}
                  >
                    清空
                  </button>
                </div>
              </div>
            ) : ae2Mode === 'crafting_pattern' && patSubMode === 'stonecutting' ? (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                <div className="ae-proc-row">
                  <div
                    data-drop-zone="ae2-stone-in"
                    className={`pat-edit-slot lg ${hoveredZone === 'ae2-stone-in' ? 'drag-over' : ''}`}
                    onContextMenu={(e) => {
                      e.preventDefault();
                      setStoneInput(null);
                      setStoneSelectedOut(null);
                    }}
                  >
                    {stoneInput ? <ItemBadge id={stoneInput} size={30} disableTooltip /> : <span className="muted" style={{ fontSize: 10 }}>输入</span>}
                  </div>
                  <div style={{ fontSize: 16, color: '#facc15' }}>⇒</div>
                  <div className="stone-opts-grid" style={{ maxWidth: 210 }}>
                    {stoneOptions.length === 0 ? (
                      <span className="muted" style={{ fontSize: 11 }}>请拖入可切石物品</span>
                    ) : (
                      stoneOptions.slice(0, 18).map((opt) => (
                        <button
                          key={opt.item}
                          className={`inv-slot ${stoneSelectedOut === opt.item ? 'selected' : ''}`}
                          style={{ width: 32, height: 32, borderColor: stoneSelectedOut === opt.item ? '#facc15' : undefined }}
                          onClick={() => setStoneSelectedOut(opt.item)}
                        >
                          <ItemBadge id={opt.item} size={22} disableTooltip />
                          {opt.count > 1 && <span className="slot-count">{opt.count}</span>}
                        </button>
                      ))
                    )}
                  </div>
                </div>
                <label className="pat-check">
                  <input type="checkbox" checked={autoInsertAssembler} onChange={(e) => setAutoInsertAssembler(e.target.checked)} />
                  <span>自动放入分子装配仓</span>
                </label>
                <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                  {renderBlankPatternCounter()}
                  <button className="primary-btn sm" disabled={!canEncode || encodingBusy} onClick={() => void executeEncodePattern()}>
                    {encodingBusy ? '编码中...' : '编写切石样板'}
                  </button>
                </div>
              </div>
            ) : ae2Mode === 'crafting_pattern' && patSubMode === 'smithing' ? (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                <div className="ae-proc-row">
                  {(['模板', '基底', '材料'] as const).map((lbl, idx) => {
                    const z = `ae2-smith:${idx}`;
                    const id = smithSlots[idx];
                    return (
                      <div
                        key={lbl}
                        data-drop-zone={z}
                        className={`pat-edit-slot ${hoveredZone === z ? 'drag-over' : ''}`}
                        onContextMenu={(e) => {
                          e.preventDefault();
                          setSmithSlots((prev) => {
                            const next: [string | null, string | null, string | null] = [...prev];
                            next[idx] = null;
                            return next;
                          });
                        }}
                      >
                        {id ? <ItemBadge id={id} size={28} disableTooltip /> : <span className="muted" style={{ fontSize: 10 }}>{lbl}</span>}
                      </div>
                    );
                  })}
                  <div style={{ fontSize: 16, color: '#facc15' }}>⇒</div>
                  <div className="pat-edit-slot" style={{ borderColor: smithPreview ? '#facc15' : undefined }}>
                    {smithPreview ? (
                      <>
                        <ItemBadge id={smithPreview.item} size={28} disableTooltip />
                        {smithPreview.count > 1 && <span className="slot-count">{smithPreview.count}</span>}
                      </>
                    ) : null}
                  </div>
                </div>
                <label className="pat-check">
                  <input type="checkbox" checked={autoInsertAssembler} onChange={(e) => setAutoInsertAssembler(e.target.checked)} />
                  <span>自动放入分子装配仓</span>
                </label>
                <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                  {renderBlankPatternCounter()}
                  <button className="primary-btn sm" disabled={!canEncode || encodingBusy} onClick={() => void executeEncodePattern()}>
                    {encodingBusy ? '编码中...' : '编写锻造样板'}
                  </button>
                </div>
              </div>
            ) : (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 7 }}>
                <div className="ae-proc-row">
                  <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, 38px)', gap: 4 }}>
                    {meGrid.map((id, idx) => {
                      const z = `ae2-craft:${idx}`;
                      const totalAvail = id ? (meItemCounts.get(id) ?? 0) + (player.inventory[id] ?? 0) : 0;
                      const lack = Boolean(ae2Mode === 'craft' && id && totalAvail <= 0 && !player.creative);
                      return (
                        <div
                          key={idx}
                          data-drop-zone={z}
                          className={`pat-edit-slot ${hoveredZone === z ? 'drag-over' : ''} ${lack ? 'lacked' : ''}`}
                          style={{ width: 38, height: 38 }}
                          onClick={() => {
                            if (id) {
                              setMeGrid((prev) => {
                                const next = [...prev];
                                next[idx] = null;
                                return next;
                              });
                            }
                          }}
                          onContextMenu={(e) => {
                            e.preventDefault();
                            setMeGrid((prev) => {
                              const next = [...prev];
                              next[idx] = null;
                              return next;
                            });
                          }}
                        >
                          {id && <ItemBadge id={id} size={26} disableTooltip />}
                        </div>
                      );
                    })}
                  </div>
                  <div style={{ fontSize: 16, color: ae2Mode === 'crafting_pattern' ? '#facc15' : '#64748b' }}>⇒</div>
                  <button
                    className="inv-slot"
                    style={{
                      width: 44,
                      height: 44,
                      borderColor: mePreview?.matched
                        ? ae2Mode === 'crafting_pattern'
                          ? '#facc15'
                          : 'rgba(74, 222, 128, 0.7)'
                        : undefined,
                    }}
                    disabled={!mePreview?.matched || craftingGridBusy || encodingBusy}
                    onClick={(e) => {
                      if (ae2Mode === 'crafting_pattern') void executeEncodePattern();
                      else void executeMeGridCraft(e.shiftKey);
                    }}
                  >
                    {mePreview?.output && (
                      <>
                        <ItemBadge id={mePreview.output.item} size={30} disableTooltip />
                        {mePreview.output.count > 1 && <span className="slot-count">{mePreview.output.count}</span>}
                      </>
                    )}
                  </button>
                </div>

                {ae2Mode === 'craft' ? (
                  <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                    <button className="mini-btn" onClick={() => setMeGrid(Array(9).fill(null))} disabled={meGrid.every((s) => !s)}>
                      清空
                    </button>
                    {mePreview?.matched && (
                      <>
                        <button className="primary-btn sm" disabled={craftingGridBusy} onClick={() => void executeMeGridCraft(false)}>
                          合成×1
                        </button>
                        <button className="mini-btn accent" disabled={craftingGridBusy} onClick={() => void executeMeGridCraft(true)}>
                          批量合成
                        </button>
                      </>
                    )}
                  </div>
                ) : (
                  <>
                    <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                      <label className="pat-check">
                        <input type="checkbox" checked={allowSubstitutes} onChange={(e) => setAllowSubstitutes(e.target.checked)} />
                        <span>允许替换</span>
                      </label>
                      <label className="pat-check">
                        <input type="checkbox" checked={allowFluidSubstitutes} onChange={(e) => setAllowFluidSubstitutes(e.target.checked)} />
                        <span>流体替换</span>
                      </label>
                      <label className="pat-check">
                        <input type="checkbox" checked={autoInsertAssembler} onChange={(e) => setAutoInsertAssembler(e.target.checked)} />
                        <span>自动放装配仓</span>
                      </label>
                    </div>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                      {renderBlankPatternCounter()}
                      <button className="primary-btn sm" disabled={!canEncode || encodingBusy} onClick={() => void executeEncodePattern()}>
                        {encodingBusy ? '编码中...' : '编写合成样板'}
                      </button>
                      <button className="mini-btn" onClick={() => setMeGrid(Array(9).fill(null))} disabled={meGrid.every((s) => !s)}>
                        清空
                      </button>
                    </div>
                  </>
                )}
              </div>
            )}
          </div>
        </div>
      </div>
    </FloatingWindow>
  );
}
