import { useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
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

type AeSortKey = 'amount' | 'id' | 'name' | 'mod';
type AeSortDir = 'desc' | 'asc';
const AE_SORT_CYCLE: ReadonlyArray<{ key: AeSortKey; dir: AeSortDir; label: string }> = [
  { key: 'amount', dir: 'desc', label: '数量 ↓' },
  { key: 'amount', dir: 'asc', label: '数量 ↑' },
  { key: 'id', dir: 'asc', label: 'ID ↑' },
  { key: 'id', dir: 'desc', label: 'ID ↓' },
  { key: 'name', dir: 'asc', label: '名称 ↑' },
  { key: 'name', dir: 'desc', label: '名称 ↓' },
  { key: 'mod', dir: 'asc', label: '模组 ↑' },
  { key: 'mod', dir: 'desc', label: '模组 ↓' },
];

interface QtyModalState {
  kind: 'in' | 'out';
  idx: number;
  itemId: string;
  draft: string;
  x: number;
  y: number;
}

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
  const aeStoreAllBackpack = useGameStore((s) => s.aeStoreAllBackpack);
  const aeExtract = useGameStore((s) => s.aeExtract);
  const recentAeCrafts = useGameStore((s) => s.recentAeCrafts);
  const dismissRecentAeCraft = useGameStore((s) => s.dismissRecentAeCraft);
  const clearRecentAeCrafts = useGameStore((s) => s.clearRecentAeCrafts);
  const refreshAe2Status = useGameStore((s) => s.refreshAe2Status);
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
  const [sortIdx, setSortIdx] = useState(0);
  const [storingBackpack, setStoringBackpack] = useState(false);
  const [qtyModal, setQtyModal] = useState<QtyModalState | null>(null);
  const procAreaRef = useRef<HTMLDivElement | null>(null);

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
        setProcInputCount(Math.min(MAX_PROC_INPUTS, Math.ceil(r.inputs.length / 3) * 3));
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

  // Poll live crafting job progress while ME Terminal is open and jobs are active/recent
  const hasActiveCpus = Boolean(ae2?.cpus?.some((c) => c.busy));
  useEffect(() => {
    if (!ae2Window.open || (!hasActiveCpus && recentAeCrafts.length === 0)) return;
    const timer = window.setInterval(() => {
      void refreshAe2Status();
    }, 2500);
    return () => window.clearInterval(timer);
  }, [ae2Window.open, hasActiveCpus, recentAeCrafts.length, refreshAe2Status]);

  // Native non-passive wheel listener for processing pattern slot quantity adjustment
  useEffect(() => {
    if (!ae2Window.open || ae2Mode !== 'processing_pattern') return;
    const el = procAreaRef.current;
    if (!el) return;
    const onWheel = (e: WheelEvent) => {
      const slotEl = (e.target as HTMLElement | null)?.closest<HTMLElement>('[data-proc-slot]');
      if (!slotEl) return;
      const spec = slotEl.dataset.procSlot;
      if (!spec) return;
      const sep = spec.indexOf(':');
      if (sep < 0) return;
      const kind = spec.slice(0, sep);
      const idx = Number(spec.slice(sep + 1));
      if (!Number.isFinite(idx)) return;
      e.preventDefault();
      e.stopPropagation();
      const step = e.ctrlKey ? 64 : e.shiftKey ? 16 : 1;
      const delta = (e.deltaY < 0 ? 1 : -1) * step;
      if (kind === 'in') {
        setProcInputs((prev) => {
          if (!prev[idx]) return prev;
          const next = [...prev];
          next[idx] = { ...next[idx]!, count: Math.max(1, Math.min(99999, next[idx]!.count + delta)) };
          return next;
        });
      } else if (kind === 'out') {
        setProcOutputs((prev) => {
          if (!prev[idx]) return prev;
          const next = [...prev];
          next[idx] = { ...next[idx]!, count: Math.max(1, Math.min(99999, next[idx]!.count + delta)) };
          return next;
        });
      }
    };
    el.addEventListener('wheel', onWheel, { passive: false });
    return () => el.removeEventListener('wheel', onWheel);
  }, [ae2Window.open, ae2Mode]);

  // Dismiss quantity popover with Escape
  useEffect(() => {
    if (!qtyModal) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        setQtyModal(null);
      }
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [qtyModal]);

  const items = useMemo(() => {
    const list = ae2?.items ?? [];
    const q = query.trim().toLowerCase();
    const filtered = list.filter((it) => {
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
    const sortSpec = AE_SORT_CYCLE[sortIdx] ?? AE_SORT_CYCLE[0];
    const mul = sortSpec.dir === 'asc' ? 1 : -1;
    return [...filtered].sort((a, b) => {
      if (sortSpec.key === 'amount') {
        const diff = a.amount - b.amount;
        if (diff !== 0) return diff * mul;
        return a.id.localeCompare(b.id);
      }
      if (sortSpec.key === 'id') {
        return a.id.localeCompare(b.id) * mul;
      }
      if (sortSpec.key === 'name') {
        const na = getLocalizedNameFromMap(a.id, itemMap, itemMap.get(a.id)?.name);
        const nb = getLocalizedNameFromMap(b.id, itemMap, itemMap.get(b.id)?.name);
        const diff = na.localeCompare(nb, 'zh-CN');
        if (diff !== 0) return diff * mul;
        return a.id.localeCompare(b.id);
      }
      const [ma, pa = ''] = a.id.split(':');
      const [mb, pb = ''] = b.id.split(':');
      const md = ma.localeCompare(mb);
      if (md !== 0) return md * mul;
      return pa.localeCompare(pb) * mul;
    });
  }, [ae2, filter, kindFilter, query, itemMap, sortIdx]);

  const meItemCounts = useMemo(() => {
    const m = new Map<string, number>();
    for (const it of ae2?.items ?? []) {
      if ((it.kind ?? 'item') === 'item') m.set(it.id, it.amount);
    }
    return m;
  }, [ae2]);

  const pinnedCrafts = useMemo(() => {
    const activeIds = new Set<string>();
    const list: Array<{
      key: string;
      itemId: string;
      amount: number;
      percent: number;
      active: boolean;
      suspended: boolean;
      stored: number;
      cpuName?: string;
    }> = [];
    for (const c of ae2?.cpus ?? []) {
      if (c.busy && c.job) {
        activeIds.add(c.job.targetItem);
        list.push({
          key: `cpu:${c.id}`,
          itemId: c.job.targetItem,
          amount: c.job.targetAmount,
          percent: Math.max(0, Math.min(100, Math.round(c.job.percent ?? 0))),
          active: true,
          suspended: Boolean(c.job.suspended),
          stored: meItemCounts.get(c.job.targetItem) ?? 0,
          cpuName: c.name,
        });
      }
    }
    for (const r of recentAeCrafts) {
      if (activeIds.has(r.itemId)) continue;
      list.push({
        key: `recent:${r.itemId}`,
        itemId: r.itemId,
        amount: r.amount,
        percent: 100,
        active: false,
        suspended: false,
        stored: meItemCounts.get(r.itemId) ?? 0,
      });
    }
    return list;
  }, [ae2?.cpus, recentAeCrafts, meItemCounts]);

  if (!ae2Window.open || !ae2 || !player) return null;

  const blankPatternCount = ae2.blankPatternCount ?? meItemCounts.get('ae2:blank_pattern') ?? 0;
  const sortSpec = AE_SORT_CYCLE[sortIdx] ?? AE_SORT_CYCLE[0];
  const hasCompletedPinned = pinnedCrafts.some((p) => !p.active);

  const workbenchHasContent =
    ae2Mode === 'processing_pattern'
      ? procInputs.some(Boolean) || procOutputs.some(Boolean)
      : ae2Mode === 'crafting_pattern' && patSubMode === 'stonecutting'
        ? Boolean(stoneInput || stoneSelectedOut)
        : ae2Mode === 'crafting_pattern' && patSubMode === 'smithing'
          ? smithSlots.some(Boolean)
          : meGrid.some(Boolean);

  const handleClearWorkbench = () => {
    if (ae2Mode === 'processing_pattern') {
      setProcInputs(Array(MAX_PROC_INPUTS).fill(null));
      setProcOutputs(Array(PROC_OUTPUTS).fill(null));
      setQtyModal(null);
    } else if (ae2Mode === 'crafting_pattern' && patSubMode === 'stonecutting') {
      setStoneInput(null);
      setStoneSelectedOut(null);
      setStoneOptions([]);
    } else if (ae2Mode === 'crafting_pattern' && patSubMode === 'smithing') {
      setSmithSlots([null, null, null]);
      setSmithPreview(null);
    } else {
      setMeGrid(Array(9).fill(null));
      setMePreview(null);
    }
  };

  const applyQtyModal = (val: number) => {
    if (!qtyModal) return;
    const clamped = Math.max(1, Math.min(99999, Math.round(val) || 1));
    if (qtyModal.kind === 'in') {
      setProcInputs((prev) => {
        if (!prev[qtyModal.idx]) return prev;
        const next = [...prev];
        next[qtyModal.idx] = { ...next[qtyModal.idx]!, count: clamped };
        return next;
      });
    } else {
      setProcOutputs((prev) => {
        if (!prev[qtyModal.idx]) return prev;
        const next = [...prev];
        next[qtyModal.idx] = { ...next[qtyModal.idx]!, count: clamped };
        return next;
      });
    }
    setQtyModal(null);
  };

  const removeQtyModalSlot = () => {
    if (!qtyModal) return;
    if (qtyModal.kind === 'in') {
      setProcInputs((prev) => {
        const next = [...prev];
        next[qtyModal.idx] = null;
        return next;
      });
    } else {
      setProcOutputs((prev) => {
        const next = [...prev];
        next[qtyModal.idx] = null;
        return next;
      });
    }
    setQtyModal(null);
  };

  const cycleFilter = (dir: 1 | -1) => {
    const order: Array<'all' | 'stored' | 'craftable'> = ['all', 'stored', 'craftable'];
    const i = order.indexOf(filter);
    setFilter(order[(i + dir + order.length) % order.length]);
  };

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
      {!ae2DirectTerminal && !ae2.online && ae2.error && (
        <div className="map-unlogged-hint" style={{ marginBottom: 8 }}>
          {ae2.error}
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
            <button
              className="mini-btn accent"
              disabled={storingBackpack}
              onClick={(e) => {
                setStoringBackpack(true);
                void aeStoreAllBackpack(e.shiftKey).finally(() => setStoringBackpack(false));
              }}
              title="一键将背包物品（9~62格，保留快捷栏）全部存入 ME 网络；按住 Shift 点击可连同快捷栏一起存入"
            >
              {storingBackpack ? '存入中...' : '⬇ 存背包'}
            </button>
          </div>

          <div className="ae-filter-row">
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
            <div className="ae-filter-row-right">
              <button
                className={`mini-btn ${filter !== 'all' ? 'accent' : ''}`}
                onClick={() => cycleFilter(1)}
                onContextMenu={(e) => {
                  e.preventDefault();
                  cycleFilter(-1);
                }}
                title="点击循环切换：全部 / 仅存储 / 可合成（右键反向切换）"
              >
                {filter === 'all' ? '显示: 全部' : filter === 'stored' ? '显示: 仅存储' : '显示: 可合成'}
              </button>
              <button
                className="mini-btn"
                onClick={() => setSortIdx((i) => (i + 1) % AE_SORT_CYCLE.length)}
                onContextMenu={(e) => {
                  e.preventDefault();
                  setSortIdx((i) => i ^ 1);
                }}
                title="左键循环切换排序方式（数量/ID/名称/模组 及 递增/递减）；右键快速反转升降序"
              >
                排序: {sortSpec.label}
              </button>
            </div>
          </div>

          {pinnedCrafts.length > 0 && (
            <div className="ae-pinned-crafts">
              <div className="ae-pinned-crafts-head">
                <span>⚙ 合成产物 ({pinnedCrafts.length})</span>
                {hasCompletedPinned && (
                  <button className="mini-btn" style={{ padding: '1px 6px', fontSize: 10 }} onClick={clearRecentAeCrafts}>
                    清除已完成
                  </button>
                )}
              </div>
              <div className="ae-pinned-crafts-list">
                {pinnedCrafts.map((p) => {
                  const name = getLocalizedNameFromMap(p.itemId, itemMap);
                  return (
                    <div
                      key={p.key}
                      className={`ae-pinned-chip ${p.active ? 'is-active' : 'is-done'}`}
                      onClick={() => {
                        if (p.active) toggleAe2CpuWindow(true);
                        else if (p.stored > 0) void aeExtract(p.itemId, Math.min(64, p.stored));
                        else openAe2CraftReq(p.itemId, p.amount);
                      }}
                      onMouseEnter={(e) =>
                        showItemTooltip({
                          itemId: p.itemId,
                          count: p.amount,
                          hint: p.active
                            ? `${p.cpuName ?? 'CPU'} · ${p.suspended ? '已暂停' : `合成中 ${p.percent}%`} · 点击打开合成存储器`
                            : p.stored > 0
                              ? `已完成 · ME 库存 ${formatCount(p.stored)} · 点击取出`
                              : '已完成 · 点击重新发起合成',
                          x: e.clientX,
                          y: e.clientY,
                        })
                      }
                      onMouseMove={(e) => moveItemTooltip(e.clientX, e.clientY)}
                      onMouseLeave={hideItemTooltip}
                    >
                      <ItemBadge id={p.itemId} size={22} disableTooltip disableScale />
                      <div className="ae-pinned-chip-info">
                        <span className="ae-pinned-chip-name">{name}</span>
                        <span className="ae-pinned-chip-meta">
                          ×{formatCount(p.amount)} ·{' '}
                          <b style={{ color: p.active ? (p.suspended ? '#fbbf24' : '#38bdf8') : '#4ade80' }}>
                            {p.active ? (p.suspended ? '已暂停' : `${p.percent}%`) : '已完成'}
                          </b>
                        </span>
                      </div>
                      {!p.active && (
                        <button
                          type="button"
                          className="ae-pinned-chip-dismiss"
                          title="移除"
                          onClick={(e) => {
                            e.stopPropagation();
                            dismissRecentAeCraft(p.itemId);
                          }}
                        >
                          ×
                        </button>
                      )}
                      {p.active && (
                        <div className="ae-pinned-chip-bar">
                          <div style={{ width: `${p.percent}%` }} />
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            </div>
          )}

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
                    const patStack = it.pattern ? { id: it.id, count: it.amount, pattern: it.pattern } : undefined;
                    showItemTooltip({
                      itemId: it.id,
                      count: it.amount,
                      ...(patStack ? { stack: patStack } : {}),
                      hint: kind !== 'item'
                        ? `${kind === 'fluid' ? '流体' : kind === 'chemical' ? '化学品' : kind === 'energy' ? '能量' : kind === 'source' ? '源力' : '其他类型'} · 存储量 ${formatCount(it.amount)} ${kind === 'energy' || kind === 'source' ? '单位' : kind === 'other' ? '' : 'mB'}`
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
                  <ItemBadge
                    id={it.id}
                    stack={it.pattern ? { id: it.id, count: it.amount, pattern: it.pattern } : undefined}
                    size={30}
                    disableTooltip
                  />
                  {it.amount > 0 && !it.pattern && <span className="slot-count">{formatCount(it.amount)}</span>}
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
              {sbt.energy && (sbt.energy.totalBytes > 0 || sbt.energy.usedBytes > 0)
                ? renderBucketRow('能量 (FE)', '#fbbf24', sbt.energy)
                : null}
              {sbt.source && (sbt.source.totalBytes > 0 || sbt.source.usedBytes > 0)
                ? renderBucketRow('源力 (Source)', '#f472b6', sbt.source)
                : null}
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
              <button
                className="mini-btn ae-wb-clear-btn"
                disabled={!workbenchHasContent}
                onClick={handleClearWorkbench}
                title="清空当前合成/样板格子"
              >
                清空
              </button>
            </div>
            {ae2Mode === 'crafting_pattern' && (
              <div className="ae-workbench-subtabs">
                {([['crafting', '工作台'], ['stonecutting', '切石'], ['smithing', '锻造']] as const).map(([sub, lbl]) => (
                  <button key={sub} className={`mini-btn ${patSubMode === sub ? 'accent' : ''}`} onClick={() => setPatSubMode(sub)}>
                    {lbl}
                  </button>
                ))}
              </div>
            )}

            {ae2Mode === 'processing_pattern' ? (
              <div ref={procAreaRef} style={{ display: 'flex', flexDirection: 'column', gap: 7 }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', fontSize: 10.5 }}>
                  <span className="panel-sub">输入（{procInputCount} 格，3列滚动）</span>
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

                {/* Scrollable 3-column processing input slots (18 default, expandable to 36) */}
                <div className="ae-proc-inputs-scroll">
                  {procInputs.slice(0, procInputCount).map((slot, idx) => {
                    const z = `ae2-proc-in:${idx}`;
                    return (
                      <div
                        key={idx}
                        data-drop-zone={z}
                        data-proc-slot={slot ? `in:${idx}` : undefined}
                        className={`pat-edit-slot ${hoveredZone === z ? 'drag-over' : ''}`}
                        onMouseDown={(e) => {
                          if (e.button === 1 && slot) {
                            e.preventDefault();
                            e.stopPropagation();
                            setQtyModal({ kind: 'in', idx, itemId: slot.itemId, draft: String(slot.count), x: e.clientX, y: e.clientY });
                          }
                        }}
                        onAuxClick={(e) => {
                          if (e.button === 1) {
                            e.preventDefault();
                            e.stopPropagation();
                          }
                        }}
                        onContextMenu={(e) => {
                          e.preventDefault();
                          setProcInputs((prev) => {
                            const next = [...prev];
                            next[idx] = null;
                            return next;
                          });
                        }}
                        onMouseEnter={(e) => {
                          if (!slot) return;
                          showItemTooltip({
                            itemId: slot.itemId,
                            count: slot.count,
                            hint: '滚轮调数量 (Shift±16 / Ctrl±64) · 中键打开数量浮窗 · 右键清空',
                            x: e.clientX,
                            y: e.clientY,
                          });
                        }}
                        onMouseMove={(e) => {
                          if (slot) moveItemTooltip(e.clientX, e.clientY);
                        }}
                        onMouseLeave={hideItemTooltip}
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
                <div style={{ display: 'flex', gap: 3, alignItems: 'center', flexWrap: 'wrap' }}>
                  <span className="panel-sub" style={{ fontSize: 10 }}>倍乘:</span>
                  <button className="mini-btn" style={{ padding: '2px 5px' }} onClick={() => scaleProcPattern((n) => n * 2)}>×2</button>
                  <button className="mini-btn" style={{ padding: '2px 5px' }} onClick={() => scaleProcPattern((n) => n * 3)}>×3</button>
                  <button className="mini-btn" style={{ padding: '2px 5px' }} onClick={() => scaleProcPattern((n) => Math.max(1, Math.ceil(n / 2)))}>÷2</button>
                  <button className="mini-btn" style={{ padding: '2px 5px' }} onClick={() => scaleProcPattern((n) => Math.max(1, Math.ceil(n / 3)))}>÷3</button>
                  <button className="mini-btn" style={{ padding: '2px 5px' }} onClick={() => scaleProcPattern((n) => n + 1)}>+1</button>
                  <button className="mini-btn" style={{ padding: '2px 5px' }} onClick={() => scaleProcPattern((n) => Math.max(1, n - 1))}>-1</button>
                </div>

                <div className="panel-sub" style={{ fontSize: 10.5 }}>输出（{PROC_OUTPUTS} 格）</div>
                <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, 44px)', gap: 4 }}>
                  {procOutputs.map((slot, idx) => {
                    const z = `ae2-proc-out:${idx}`;
                    return (
                      <div
                        key={idx}
                        data-drop-zone={z}
                        data-proc-slot={slot ? `out:${idx}` : undefined}
                        className={`pat-edit-slot ${hoveredZone === z ? 'drag-over' : ''}`}
                        onMouseDown={(e) => {
                          if (e.button === 1 && slot) {
                            e.preventDefault();
                            e.stopPropagation();
                            setQtyModal({ kind: 'out', idx, itemId: slot.itemId, draft: String(slot.count), x: e.clientX, y: e.clientY });
                          }
                        }}
                        onAuxClick={(e) => {
                          if (e.button === 1) {
                            e.preventDefault();
                            e.stopPropagation();
                          }
                        }}
                        onContextMenu={(e) => {
                          e.preventDefault();
                          setProcOutputs((prev) => {
                            const next = [...prev];
                            next[idx] = null;
                            return next;
                          });
                        }}
                        onMouseEnter={(e) => {
                          if (!slot) return;
                          showItemTooltip({
                            itemId: slot.itemId,
                            count: slot.count,
                            hint: '滚轮调数量 (Shift±16 / Ctrl±64) · 中键打开数量浮窗 · 右键清空',
                            x: e.clientX,
                            y: e.clientY,
                          });
                        }}
                        onMouseMove={(e) => {
                          if (slot) moveItemTooltip(e.clientX, e.clientY);
                        }}
                        onMouseLeave={hideItemTooltip}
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
                  mePreview?.matched ? (
                    <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                      <button className="primary-btn sm" disabled={craftingGridBusy} onClick={() => void executeMeGridCraft(false)}>
                        合成×1
                      </button>
                      <button className="mini-btn accent" disabled={craftingGridBusy} onClick={() => void executeMeGridCraft(true)}>
                        批量合成
                      </button>
                    </div>
                  ) : null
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
                    </div>
                  </>
                )}
              </div>
            )}
          </div>
        </div>
      </div>

      {qtyModal &&
        createPortal(
          <div className="ae-qty-backdrop" onMouseDown={() => setQtyModal(null)}>
            <div
              className="ae-qty-popover"
              style={{
                left: Math.max(8, Math.min((typeof window !== 'undefined' ? window.innerWidth : 1280) - 236, qtyModal.x - 20)),
                top: Math.max(8, Math.min((typeof window !== 'undefined' ? window.innerHeight : 800) - 200, qtyModal.y - 20)),
              }}
              onMouseDown={(e) => e.stopPropagation()}
            >
              <div className="ae-qty-head">
                <ItemBadge id={qtyModal.itemId} size={22} disableTooltip disableScale />
                <span className="ae-qty-title">{getLocalizedNameFromMap(qtyModal.itemId, itemMap)}</span>
                <button type="button" className="ae-pinned-chip-dismiss" onClick={() => setQtyModal(null)}>
                  ×
                </button>
              </div>
              <input
                className="text-input sm"
                type="number"
                min={1}
                max={99999}
                autoFocus
                value={qtyModal.draft}
                onChange={(e) => setQtyModal((prev) => (prev ? { ...prev, draft: e.target.value } : null))}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') applyQtyModal(Number(qtyModal.draft) || 1);
                  if (e.key === 'Escape') setQtyModal(null);
                }}
              />
              <div className="ae-qty-quick">
                {(
                  [
                    ['-1', (n: number) => n - 1],
                    ['+1', (n: number) => n + 1],
                    ['+16', (n: number) => n + 16],
                    ['×2', (n: number) => n * 2],
                    ['×3', (n: number) => n * 3],
                    ['÷2', (n: number) => Math.ceil(n / 2)],
                    ['÷3', (n: number) => Math.ceil(n / 3)],
                    ['=1', () => 1],
                    ['=64', () => 64],
                  ] as const
                ).map(([lbl, fn]) => (
                  <button
                    key={lbl}
                    type="button"
                    className="mini-btn"
                    onClick={() => {
                      const cur = Math.max(1, Number(qtyModal.draft) || 1);
                      const next = Math.max(1, Math.min(99999, Math.round(fn(cur))));
                      setQtyModal((prev) => (prev ? { ...prev, draft: String(next) } : null));
                    }}
                  >
                    {lbl}
                  </button>
                ))}
              </div>
              <div style={{ display: 'flex', gap: 6, justifyContent: 'space-between' }}>
                <button type="button" className="mini-btn" onClick={removeQtyModalSlot}>
                  移除
                </button>
                <button type="button" className="primary-btn sm" onClick={() => applyQtyModal(Number(qtyModal.draft) || 1)}>
                  确定
                </button>
              </div>
            </div>
          </div>,
          document.body,
        )}
    </FloatingWindow>
  );
}
