import { useEffect, useMemo, useRef, useState } from 'react';
import { pinyin } from 'pinyin-pro';
import type { FluidSpec, IngredientSpec, ItemDef, RecipeEntry } from '@wmp/protocol';
import { useGameStore } from '../store/gameStore';
import { getLocalizedNameFromMap } from '../lib/i18n';
import { CREATE_RECIPE_TYPES, getMachineRecipes, humanizeRegistryId, inferMechanicalGridWidth } from '../lib/jeiCreate';
import { beginItemPointerDrag } from '../lib/itemDrag';
import { ItemBadge, formatCount } from '../components/ItemBadge';
import { showItemTooltip, moveItemTooltip, hideItemTooltip, getHoveredItemId, getHoveredItemStack } from '../components/ItemTooltip';
import { isMobileBrowser } from '../lib/mobile-input';

const CATEGORY_LABEL: Record<string, string> = {
  crafting: '工作台',
  smelting: '熔炉',
  blasting: '高炉',
  smoking: '烟熏炉',
  campfire_cooking: '营火',
  stonecutting: '切石机',
  smithing: '锻造台',
  enriching: '富集仓',
  crushing: '粉碎',
  sawing: '锯木机',
  metallurgic_infusing: '冶金灌注',
  combining: '融合',
  injecting: '压射',
  purifying: '提纯',
  dissolution: '溶解',
  washing: '清洗',
  oxidizing: '氧化',
  crystallizing: '结晶',
  compressing: '压缩',
  sieve: '筛子',
  compressed_sieve: '压缩筛',
  alloy_smelting: '合金炉',
  mixer: '搅拌机',
  assembler: '装配机',
  macerator: '粉碎机',
  packer: '打包机',
  unpacker: '拆包机',
  foundry: '铸造炉',
  cutting: '切割',
  chemical_conversion: '化学品转换',
  chemical_infusing: '化学灌注',
  separating: '电解分离',
  evaporating: '热力蒸馏',
  activating: '中子活化',
  centrifuging: '同位素离心',
  reaction: '加压反应',
  rotary: '回转气液转换',
  // Create 系列加工类别（精准的机器映射按命名空间 type 见 lib/jeiCreate.ts）
  mixing: '混合搅拌',
  pressing: '冲压',
  compacting: '塑形',
  milling: '研磨',
  deploying: '部署',
  filling: '注液',
  emptying: '分液',
  haunting: '批量缠魂',
  splashing: '批量洗涤',
  sandpaper_polishing: '砂纸打磨',
  mechanical_crafting: '动力合成',
  sequenced_assembly: '序列装配',
  item_application: '物品使用',
  rolling: '轧制',
  charging: '充能',
  ending: '批量终结',
  freezing: '批量冷冻',
  grinding: '研磨',
  infusing: '灌注',
};

const CATEGORY_MACHINE: Record<string, string> = {
  crafting: 'minecraft:crafting_table',
  smelting: 'minecraft:furnace',
  blasting: 'minecraft:blast_furnace',
  smoking: 'minecraft:smoker',
  campfire_cooking: 'minecraft:campfire',
  stonecutting: 'minecraft:stonecutter',
  smithing: 'minecraft:smithing_table',
  enriching: 'mekanism:enrichment_chamber',
  metallurgic_infusing: 'mekanism:metallurgic_infuser',
  crushing: 'create:crushing_wheel',
  sawing: 'mekanism:precision_sawmill',
  combining: 'mekanism:combiner',
  injecting: 'mekanism:chemical_injection_chamber',
  purifying: 'mekanism:purification_chamber',
  dissolution: 'mekanism:chemical_dissolution_chamber',
  washing: 'mekanism:chemical_washer',
  oxidizing: 'mekanism:chemical_oxidizer',
  crystallizing: 'mekanism:chemical_crystallizer',
  compressing: 'mekanism:osmium_compressor',
  sieve: 'exdeorum:oak_sieve',
  compressed_sieve: 'exdeorum:oak_compressed_sieve',
  alloy_smelting: 'enderio:alloy_smelter',
  mixer: 'create:mechanical_mixer',
  assembler: 'oritech:assembler_block',
  macerator: 'modern_industrialization:bronze_macerator',
  packer: 'modern_industrialization:bronze_packer',
  unpacker: 'modern_industrialization:bronze_unpacker',
  foundry: 'oritech:foundry_block',
  cutting: 'create:mechanical_saw',
  chemical_conversion: 'mekanism:metallurgic_infuser',
  chemical_infusing: 'mekanism:chemical_infuser',
  separating: 'mekanism:electrolytic_separator',
  evaporating: 'mekanism:thermal_evaporation_controller',
  activating: 'mekanism:solar_neutron_activator',
  centrifuging: 'mekanism:isotopic_centrifuge',
  reaction: 'mekanism:pressurized_reaction_chamber',
  rotary: 'mekanism:rotary_condensentrator',
  // 仅 Create 独占的类别才在此兜底；pressing/compacting/rolling/freezing/grinding 与其他模组共用类别名，
  // 由 CREATE_RECIPE_TYPES 按 type 精确匹配，避免给别家配方挂错机器。
  mixing: 'create:mechanical_mixer',
  milling: 'create:millstone',
  deploying: 'create:deployer',
  filling: 'create:spout',
  emptying: 'create:item_drain',
  haunting: 'create:encased_fan',
  splashing: 'create:encased_fan',
  sandpaper_polishing: 'create:sand_paper',
  mechanical_crafting: 'create:mechanical_crafter',
  sequenced_assembly: 'create:sequenced_gearshift',
  item_application: 'create:deployer',
  charging: 'createaddition:tesla_coil',
  ending: 'create:encased_fan',
  infusing: 'create_enchantment_industry:infuser',
};

function labelCategory(cat: string): string {
  return CATEGORY_LABEL[cat] || cat.replace(/_/g, ' ');
}

function resolveCategoryMachine(cat: string, itemMap: Map<string, unknown>): string | null {
  const mapped = CATEGORY_MACHINE[cat];
  if (mapped) return mapped;
  if (itemMap.has(cat)) return cat;
  const suffix = `:${cat}`;
  for (const id of itemMap.keys()) {
    if (id.endsWith(suffix)) return id;
  }
  return null;
}

const pinyinCache = new Map<string, { full: string; initials: string }>();

function getPinyinKey(zh: string): { full: string; initials: string } {
  const hit = pinyinCache.get(zh);
  if (hit) return hit;
  try {
    const arr = pinyin(zh, { toneType: 'none', type: 'array', nonZh: 'consecutive' });
    const full = arr.join('').toLowerCase().replace(/\s+/g, '');
    const initials = arr.map((seg) => seg[0] || '').join('').toLowerCase().replace(/\s+/g, '');
    const val = { full, initials };
    pinyinCache.set(zh, val);
    return val;
  } catch {
    return { full: '', initials: '' };
  }
}

function pickCyclingItem(spec: IngredientSpec | null, tick: number): string | null {
  if (!spec) return null;
  const alts = spec.alternatives && spec.alternatives.length > 0 ? spec.alternatives : spec.item ? [spec.item] : [];
  if (!alts.length) return null;
  return alts[tick % alts.length];
}

const RECIPE_PAGE_SIZE = 24;
const RECIPE_PAGE_STEP = 48;

/** Fluid/chemical ids fall back to a readable name when the language pack has no entry. */
function fluidDisplayName(id: string, itemMap: Map<string, ItemDef>): string {
  // "#c:milk": bridge could not resolve any fluid for this fluid tag
  if (id.startsWith('#')) return id;
  return getLocalizedNameFromMap(id, itemMap, humanizeRegistryId(id));
}

type FluidSpecWithHints = FluidSpec & { tag?: string; alternatives?: string[] };

/** Tooltip for a fluid chip: id, fluid tag and accepted alternatives when the bridge provides them. */
function fluidSpecTitle(fl: FluidSpec, kindLabel: string, itemMap: Map<string, ItemDef>): string {
  const spec = fl as FluidSpecWithHints;
  const parts = [`${kindLabel} ${fl.id}`];
  if (spec.tag) parts.push(`流体标签 #${spec.tag}`);
  const all = spec.alternatives && spec.alternatives.length > 0 ? spec.alternatives : [fl.id];
  if (all.length > 1) {
    const names = all.slice(0, 6).map((id) => fluidDisplayName(id, itemMap));
    parts.push(`可用 ${all.length} 种：${names.join(' / ')}${all.length > 6 ? ' …' : ''}`);
  }
  parts.push('左键查配方/来源 · 右键查用途');
  return parts.join(' · ');
}

const HEAT_LABEL: Record<string, string> = {
  heated: '🔥 加热',
  superheated: '🔥 超级加热',
};

function ingredientHint(spec: IngredientSpec, itemMap: Map<string, ItemDef>): string | undefined {
  const parts: string[] = [];
  if (spec.tag) parts.push(`标签 #${spec.tag}`);
  const alts = spec.alternatives ?? [];
  if (alts.length > 1) {
    const names = alts.slice(0, 6).map((id) => getLocalizedNameFromMap(id, itemMap));
    parts.push(`可用替代 ${alts.length} 种：${names.join(' / ')}${alts.length > 6 ? ' …' : ''}`);
  }
  return parts.length > 0 ? parts.join(' · ') : undefined;
}

/**
 * Floating recipe/uses popover displayed over the viewport beside the JEI dock
 * so selecting an item NEVER pushes the JEI item grid down.
 */
export function JeiRecipePopover() {
  const player = useGameStore((s) => s.player);
  const authInfo = useGameStore((s) => s.authInfo);
  const jeiGiveMode = useGameStore((s) => s.jeiGiveMode);
  const isOp = Boolean(authInfo?.loggedIn && (authInfo?.isOp || player?.isOp));
  const canGive = isOp ? jeiGiveMode : Boolean(player?.creative);
  const itemMap = useGameStore((s) => s.itemMap);
  const recipesByOutput = useGameStore((s) => s.recipesByOutput);
  const recipesByInput = useGameStore((s) => s.recipesByInput);
  const catalog = useGameStore((s) => s.catalog);
  const selectedItem = useGameStore((s) => s.jeiSelectedItem);
  const patternView = useGameStore((s) => s.jeiPatternView);
  const tab = useGameStore((s) => s.jeiTab);
  const bookmarks = useGameStore((s) => s.bookmarks);

  const openJeiRecipe = useGameStore((s) => s.openJeiRecipe);
  const openPatternViewer = useGameStore((s) => s.openPatternViewer);
  const closePatternViewer = useGameStore((s) => s.closePatternViewer);
  const toggleBookmark = useGameStore((s) => s.toggleBookmark);
  const fillCraftingFromRecipe = useGameStore((s) => s.fillCraftingFromRecipe);
  const creativeGive = useGameStore((s) => s.creativeGive);
  const openMachines = useGameStore((s) => s.openMachines);
  const transferMachine = useGameStore((s) => s.transferMachine);
  const ae2Window = useGameStore((s) => s.ae2Window);
  const requestAe2Fill = useGameStore((s) => s.requestAe2Fill);
  const pushToast = useGameStore((s) => s.pushToast);

  const [activeCategory, setActiveCategory] = useState<string>('all');
  const [visibleLimit, setVisibleLimit] = useState(RECIPE_PAGE_SIZE);
  const [cycleTick, setCycleTick] = useState(0);
  const popRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!selectedItem) return;
    const id = window.setInterval(() => setCycleTick((t) => t + 1), 1200);
    return () => window.clearInterval(id);
  }, [selectedItem]);

  useEffect(() => {
    setActiveCategory('all');
  }, [selectedItem, tab]);

  useEffect(() => {
    setVisibleLimit(RECIPE_PAGE_SIZE);
  }, [selectedItem, tab, activeCategory]);

  // Global R-key pattern viewer even when JEI dock is collapsed
  useEffect(() => {
    const onPatternKey = (e: KeyboardEvent) => {
      if (e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement) return;
      const st = useGameStore.getState();
      if (st.ui.jei) return; // handled by JeiPanel's unified hotkey listener when JEI dock is open
      const hovered = getHoveredItemId();
      const hoveredStack = getHoveredItemStack();
      if (!hovered || !hoveredStack?.pattern) return;
      if (e.key.toLowerCase() === st.keybindings.jeiRecipe.toLowerCase()) {
        e.preventDefault();
        openPatternViewer(hovered, hoveredStack.pattern);
      }
    };
    window.addEventListener('keydown', onPatternKey);
    return () => window.removeEventListener('keydown', onPatternKey);
  }, [openPatternViewer]);

  // Dismiss when clicking outside popover and outside JEI dock
  useEffect(() => {
    if (!selectedItem && !patternView) return;
    const onDown = (e: PointerEvent) => {
      const target = e.target as HTMLElement | null;
      if (!target) return;
      if (popRef.current?.contains(target)) return;
      if (target.closest('.jei-dock')) return;
      if (patternView) closePatternViewer();
      if (selectedItem) openJeiRecipe('', 'recipes');
    };
    window.addEventListener('pointerdown', onDown);
    return () => window.removeEventListener('pointerdown', onDown);
  }, [selectedItem, patternView, openJeiRecipe, closePatternViewer]);

  const directUses = useMemo(() => {
    if (!selectedItem) return [];
    return recipesByInput.get(selectedItem) ?? [];
  }, [selectedItem, recipesByInput]);

  // Create 系列机器：把「该机器能加工的配方」并入用途列表（如 动力搅拌器 → 混合搅拌）。
  const machineRecipes = useMemo(() => getMachineRecipes(catalog, selectedItem ?? ''), [catalog, selectedItem]);

  const allUses = useMemo(() => {
    if (machineRecipes.length === 0) return directUses;
    const seen = new Set<string>();
    const merged: RecipeEntry[] = [];
    for (const r of machineRecipes) {
      if (seen.has(r.id)) continue;
      seen.add(r.id);
      merged.push(r);
    }
    for (const r of directUses) {
      if (seen.has(r.id)) continue;
      seen.add(r.id);
      merged.push(r);
    }
    return merged;
  }, [machineRecipes, directUses]);

  const allActiveRecipes = useMemo(() => {
    if (!selectedItem) return [];
    return tab === 'recipes' ? recipesByOutput.get(selectedItem) ?? [] : allUses;
  }, [selectedItem, tab, recipesByOutput, allUses]);

  const categories = useMemo(() => {
    const counts = new Map<string, number>();
    for (const r of allActiveRecipes) {
      counts.set(r.category, (counts.get(r.category) ?? 0) + 1);
    }
    return Array.from(counts.entries()).sort((a, b) => b[1] - a[1]);
  }, [allActiveRecipes]);

  const visibleRecipes = useMemo(() => {
    if (activeCategory === 'all') return allActiveRecipes;
    return allActiveRecipes.filter((r) => r.category === activeCategory);
  }, [allActiveRecipes, activeCategory]);

  // Dedicated AE2 Encoded Pattern Viewer (opened via R key while hovering any encoded pattern)
  if (patternView) {
    const pat = patternView.pattern;
    const kindLabel =
      pat.kind === 'stonecutting'
        ? '切石样板'
        : pat.kind === 'smithing'
          ? '锻造样板'
          : pat.isCrafting
            ? '合成样板'
            : '处理样板';
    const primaryId = pat.primaryOutput || patternView.itemId;
    return (
      <div ref={popRef} className="jei-recipe-popover ae2-pattern-viewer">
        <div className="jei-detail-head">
          <ItemBadge
            id={patternView.itemId}
            stack={{ id: patternView.itemId, count: 1, pattern: pat }}
            size={32}
          />
          <div className="jei-detail-meta">
            <div className="jei-detail-name">
              {getLocalizedNameFromMap(primaryId, itemMap)}
              <span
                className={`tag-chip ${pat.isCrafting ? 'pat-craft' : 'pat-proc'}`}
                style={{ marginLeft: 6, fontSize: 10 }}
              >
                {kindLabel}
              </span>
            </div>
            <div className="jei-detail-id">{primaryId}</div>
          </div>
          <div style={{ display: 'flex', gap: 4, marginLeft: 'auto' }}>
            {pat.primaryOutput && (
              <button
                type="button"
                className="mini-btn"
                title="在 JEI 中查看主要产物的所有配方"
                onClick={() => openJeiRecipe(pat.primaryOutput, 'recipes')}
              >
                查产物配方
              </button>
            )}
            <button type="button" className="icon-btn" onClick={closePatternViewer} title="关闭 (Esc)">
              ✕
            </button>
          </div>
        </div>

        <div className="ae2-pat-view-body">
          <div className="ae2-pat-view-sec">
            <div className="ae2-pat-view-head">
              输入物品栏（{pat.inputs.length} 项）
            </div>
            <div className="ae2-pat-view-grid">
              {pat.inputs.length === 0 ? (
                <div className="empty-hint">无输入项</div>
              ) : (
                pat.inputs.map((inp, idx) => (
                  <button
                    key={`in-${idx}-${inp.id}`}
                    type="button"
                    className="ae2-pat-view-slot"
                    onClick={() => openJeiRecipe(inp.id, 'recipes')}
                    onContextMenu={(e) => {
                      e.preventDefault();
                      openJeiRecipe(inp.id, 'uses');
                    }}
                    onMouseEnter={(e) =>
                      showItemTooltip({
                        itemId: inp.id,
                        count: inp.count,
                        hint: '左键查配方 · 右键查用途',
                        x: e.clientX,
                        y: e.clientY,
                      })
                    }
                    onMouseMove={(e) => moveItemTooltip(e.clientX, e.clientY)}
                    onMouseLeave={hideItemTooltip}
                  >
                    <ItemBadge id={inp.id} size={28} disableTooltip />
                    <span className="ae2-pat-view-name">{getLocalizedNameFromMap(inp.id, itemMap)}</span>
                    <span className="ae2-pat-view-cnt">×{formatCount(inp.count)}</span>
                  </button>
                ))
              )}
            </div>
          </div>

          <div className="ae2-pat-view-arrow">⬇ 产出</div>

          <div className="ae2-pat-view-sec">
            <div className="ae2-pat-view-head">
              输出物品栏（{pat.outputs.length} 项）
            </div>
            <div className="ae2-pat-view-grid">
              {pat.outputs.length === 0 ? (
                <div className="empty-hint">无输出项</div>
              ) : (
                pat.outputs.map((out, idx) => (
                  <button
                    key={`out-${idx}-${out.id}`}
                    type="button"
                    className="ae2-pat-view-slot is-output"
                    onClick={() => openJeiRecipe(out.id, 'recipes')}
                    onContextMenu={(e) => {
                      e.preventDefault();
                      openJeiRecipe(out.id, 'uses');
                    }}
                    onMouseEnter={(e) =>
                      showItemTooltip({
                        itemId: out.id,
                        count: out.count,
                        hint: '左键查配方 · 右键查用途',
                        x: e.clientX,
                        y: e.clientY,
                      })
                    }
                    onMouseMove={(e) => moveItemTooltip(e.clientX, e.clientY)}
                    onMouseLeave={hideItemTooltip}
                  >
                    <ItemBadge id={out.id} size={28} disableTooltip />
                    <span className="ae2-pat-view-name">{getLocalizedNameFromMap(out.id, itemMap)}</span>
                    <span className="ae2-pat-view-cnt">×{formatCount(out.count)}</span>
                  </button>
                ))
              )}
            </div>
          </div>
        </div>
      </div>
    );
  }

  if (!selectedItem) return null;

  const shownRecipes = visibleRecipes.slice(0, visibleLimit);
  const remainingRecipes = visibleRecipes.length - shownRecipes.length;

  const canFillFromPlayer = (r: RecipeEntry): boolean => {
    if (!player) return false;
    return r.inputs.every((inp) => {
      const alts = [inp.item, ...(inp.alternatives ?? [])].filter(Boolean) as string[];
      return alts.some((id) => (player.inventory[id] ?? 0) >= inp.count);
    });
  };

  const selectedDef = itemMap.get(selectedItem);
  const isChemical = !selectedDef && selectedItem.startsWith('mekanism:');
  const isBookmarked = bookmarks.includes(selectedItem);

  return (
    <div ref={popRef} className="jei-recipe-popover">
      <div className="jei-detail-head">
        <ItemBadge id={selectedItem} size={30} />
        <div className="jei-detail-meta">
          <div className="jei-detail-name">
            {getLocalizedNameFromMap(selectedItem, itemMap, selectedDef?.name)}
            {isChemical && <span className="tag-chip" style={{ marginLeft: 6, fontSize: 10 }}>⚗ 化学品</span>}
          </div>
          <div className="jei-detail-id">{selectedItem}</div>
        </div>
        {canGive && (
          <button
            className="mini-btn accent"
            onClick={(e) => void creativeGive(selectedItem, { count: 64, dropOnGround: e.shiftKey })}
            title="取物模式：左键放入背包一组 · Shift+左键丢到地上"
          >
            +64
          </button>
        )}
        <button
          className={`icon-btn ${isBookmarked ? 'starred' : ''}`}
          onClick={() => toggleBookmark(selectedItem)}
          title="收藏/取消收藏 (B)"
        >
          {isBookmarked ? '★' : '☆'}
        </button>
        <button className="icon-btn" onClick={() => openJeiRecipe('', 'recipes')} title="关闭">
          ×
        </button>
      </div>

      <div className="tab-row">
        <button
          className={`tab-btn ${tab === 'recipes' ? 'active' : ''}`}
          onClick={() => openJeiRecipe(selectedItem, 'recipes')}
        >
          配方 ({recipesByOutput.get(selectedItem)?.length ?? 0})
        </button>
        <button
          className={`tab-btn ${tab === 'uses' ? 'active' : ''}`}
          onClick={() => openJeiRecipe(selectedItem, 'uses')}
        >
          用途 ({allUses.length})
        </button>
      </div>

      {machineRecipes.length > 0 && (
        <div
          className="tag-chip"
          style={{ alignSelf: 'flex-start', display: 'inline-flex', alignItems: 'center', gap: 6, fontSize: 10.5 }}
        >
          <span>
            ⚙ 机器配方：可加工 {machineRecipes.length} 条{tab === 'uses' ? '（已并入下方列表）' : ''}
          </span>
          {tab !== 'uses' && (
            <button
              type="button"
              className="mini-btn accent"
              style={{ padding: '1px 6px', fontSize: 10 }}
              onClick={() => openJeiRecipe(selectedItem, 'uses')}
            >
              查看用途
            </button>
          )}
        </div>
      )}

      {categories.length > 1 && (
        <div className="cat-pills">
          <button
            className={`cat-pill ${activeCategory === 'all' ? 'active' : ''}`}
            onClick={() => setActiveCategory('all')}
          >
            全部
          </button>
          {categories.map(([cat, cnt]) => (
            <button
              key={cat}
              className={`cat-pill ${activeCategory === cat ? 'active' : ''}`}
              onClick={() => setActiveCategory(cat)}
            >
              {labelCategory(cat)} ({cnt})
            </button>
          ))}
        </div>
      )}

      <div className="jei-recipe-list">
        {visibleRecipes.length === 0 ? (
          <div className="empty-hint">暂无{tab === 'recipes' ? '合成配方' : '关联用途'}</div>
        ) : (
          shownRecipes.map((r) => {
            const craftable = r.category === 'crafting';
            const hasAll = craftable && canFillFromPlayer(r);
            // Create 系列的机器/类别名按命名空间 type 精确解析（category 会被多个模组共用）。
            const typeInfo = CREATE_RECIPE_TYPES[r.type];
            // Create 系列额外字段（bridge 输出，协议类型尚未声明）
            const requiredHeat = (r as RecipeEntry & { requiredHeat?: string }).requiredHeat;
            const categoryLabel = typeInfo?.label ?? labelCategory(r.category);
            const machineId = typeInfo?.machine ?? resolveCategoryMachine(r.category, itemMap);
            const gridArr = r.grid ?? [];
            const gridCols = craftable
              ? gridArr.length > 0
                ? 3
                : null
              : r.category === 'mechanical_crafting' && gridArr.length > 0
                ? inferMechanicalGridWidth(gridArr)
                : null;
            const showGrid = gridCols !== null;
            const gridCellCount = craftable ? 9 : gridArr.length;

            return (
              <div key={r.id} className="recipe-card">
                <div className="recipe-card-head">
                  {machineId ? (
                    <button
                      type="button"
                      className="tag-chip machine-badge-btn"
                      onClick={() => openJeiRecipe(machineId, 'recipes')}
                      onContextMenu={(e) => {
                        e.preventDefault();
                        openJeiRecipe(machineId, 'uses');
                      }}
                      onMouseEnter={(e) =>
                        showItemTooltip({
                          itemId: machineId,
                          hint: '左键查看该机器的合成配方 · 右键查看它能加工的配方',
                          x: e.clientX,
                          y: e.clientY,
                        })
                      }
                      onMouseMove={(e) => moveItemTooltip(e.clientX, e.clientY)}
                      onMouseLeave={hideItemTooltip}
                    >
                      <ItemBadge id={machineId} size={18} disableTooltip />
                      <span>{categoryLabel}</span>
                    </button>
                  ) : (
                    <span className="tag-chip">{categoryLabel}</span>
                  )}
                  {r.source === 'kubejs' && <span className="tag-chip kubejs">KubeJS</span>}
                  {r.energyFe ? <span className="tag-chip energy">{r.energyFe} FE</span> : null}
                  {requiredHeat ? (
                    <span className="tag-chip energy" title="该配方需要烈焰人燃烧室提供对应热量">
                      {HEAT_LABEL[requiredHeat] ?? requiredHeat}
                    </span>
                  ) : null}
                  {r.timeTicks ? <span className="tag-chip">{(r.timeTicks / 20).toFixed(1)}s</span> : null}
                  {craftable && (
                    <button
                      className={`mini-btn fill-btn ${hasAll ? 'ready' : 'missing'}`}
                      onClick={() => fillCraftingFromRecipe(r)}
                      title={hasAll ? '原料充足，一键填入底部工作台' : '填入底部工作台（部分原料不足）'}
                    >
                      + 填充
                    </button>
                  )}
                  {ae2Window.open && (craftable || r.category === 'stonecutting' || r.category === 'smithing') && (
                    <button
                      className="mini-btn fill-btn ready"
                      onClick={() => {
                        requestAe2Fill(r);
                        pushToast('info', '已填入 ME 合成 / 样板编写台');
                      }}
                      title="填入 ME 终端的 2 合 1 合成/样板编写网格"
                    >
                      + 填入 ME
                    </button>
                  )}
                  {ae2Window.open && !craftable && r.category !== 'stonecutting' && r.category !== 'smithing' && r.inputs.length > 0 && r.outputs.length > 0 && (
                    <button
                      className="mini-btn fill-btn ready"
                      onClick={() => {
                        requestAe2Fill(r);
                        pushToast('info', '已切换至处理样板并填入输入/输出');
                      }}
                      title="填入 ME 处理样板编写台（自动携带数量）"
                    >
                      + 填入处理样板
                    </button>
                  )}
                  {!craftable && openMachines.length > 0 && r.inputs.length > 0 && (
                    <button
                      className="mini-btn fill-btn ready"
                      onClick={async () => {
                        let moved = 0;
                        for (const inp of r.inputs) {
                          const alts = [inp.item, ...(inp.alternatives ?? [])].filter(Boolean) as string[];
                          const hitId = alts.find((id) => (player?.inventory[id] ?? 0) > 0);
                          if (hitId) {
                            await transferMachine({
                              direction: 'to_machine',
                              itemId: hitId,
                              amount: Math.min(64, player?.inventory[hitId] ?? 1),
                            });
                            moved++;
                          }
                        }
                        if (moved === 0) pushToast('info', '背包中没有该机器配方所需的原料');
                      }}
                    >
                      → 填入机器
                    </button>
                  )}
                </div>

                <div className="recipe-flow">
                  {showGrid ? (
                    <div
                      className={gridCols === 3 ? 'jei-mini-3x3' : undefined}
                      style={
                        gridCols === 3
                          ? undefined
                          : { display: 'grid', gridTemplateColumns: `repeat(${gridCols}, 26px)`, gap: 2 }
                      }
                    >
                      {Array.from({ length: gridCellCount }, (_, i) => {
                        const spec = gridArr[i] ?? null;
                        const id = pickCyclingItem(spec, cycleTick);
                        return (
                          <button
                            key={i}
                            className="slot-mini grid"
                            onClick={() => id && openJeiRecipe(id, 'recipes')}
                            onMouseEnter={(e) => {
                              if (id) {
                                showItemTooltip({
                                  itemId: id,
                                  hint: spec ? ingredientHint(spec, itemMap) : undefined,
                                  x: e.clientX,
                                  y: e.clientY,
                                });
                              }
                            }}
                            onMouseMove={(e) => moveItemTooltip(e.clientX, e.clientY)}
                            onMouseLeave={hideItemTooltip}
                          >
                            {id ? <ItemBadge id={id} size={20} disableTooltip /> : null}
                          </button>
                        );
                      })}
                    </div>
                  ) : (
                    <div className="recipe-inputs">
                      {r.inputs.map((inp, idx) => {
                        const id = pickCyclingItem(inp, cycleTick) ?? '';
                        if (!id) {
                          // 纯标签原料：Create 的流体标签（如 c:honey 1000）没有对应物品
                          const tag = inp.tag ?? '?';
                          const fluidTag = inp.count > 64;
                          return (
                            <span
                              key={idx}
                              className={fluidTag ? 'fluid-chip' : 'tag-chip'}
                              style={{ cursor: 'default', alignSelf: 'center' }}
                              title={
                                fluidTag
                                  ? `流体标签 #${tag} · ${inp.count}mB（该标签下任意流体均可）`
                                  : `物品标签 #${tag} ×${inp.count}（该标签下任意物品均可）`
                              }
                            >
                              {fluidTag ? `💧 #${tag} ${inp.count}mB` : `#${tag} ×${inp.count}`}
                            </span>
                          );
                        }
                        const hint = ingredientHint(inp, itemMap);
                        return (
                          <button
                            key={idx}
                            className="slot-mini"
                            onClick={() => openJeiRecipe(id, 'recipes')}
                            onMouseEnter={(e) => {
                              showItemTooltip({ itemId: id, count: inp.count, hint, x: e.clientX, y: e.clientY });
                            }}
                            onMouseMove={(e) => moveItemTooltip(e.clientX, e.clientY)}
                            onMouseLeave={hideItemTooltip}
                          >
                            <ItemBadge id={id} size={24} disableTooltip />
                            {inp.count > 1 && <span className="slot-mini-cnt">{inp.count}</span>}
                          </button>
                        );
                      })}
                      {r.fluidInputs?.map((fl, idx) => {
                        const isChem = fl.kind === 'chemical' || (!itemMap.has(fl.id) && fl.id.startsWith('mekanism:'));
                        return (
                          <button
                            key={`fi-${idx}`}
                            type="button"
                            className="fluid-chip"
                            style={{ cursor: 'pointer', border: '1px solid rgba(78, 200, 255, 0.35)' }}
                            onClick={() => openJeiRecipe(fl.id, 'recipes')}
                            onContextMenu={(e) => {
                              e.preventDefault();
                              openJeiRecipe(fl.id, 'uses');
                            }}
                            title={fluidSpecTitle(fl, isChem ? '化学品' : '流体', itemMap)}
                          >
                            {isChem ? '⚗' : '💧'} {fluidDisplayName(fl.id, itemMap)} {fl.amount}mB
                          </button>
                        );
                      })}
                    </div>
                  )}

                  <span className="recipe-arrow">→</span>

                  <div className="recipe-outputs">
                    {r.outputs.map((out, idx) => (
                      <button
                        key={idx}
                        className="slot-mini out"
                        onClick={() => openJeiRecipe(out.item, 'recipes')}
                        onMouseEnter={(e) => {
                          showItemTooltip({
                            itemId: out.item,
                            count: out.count,
                            hint: out.chance ? `产物概率 ${Math.round(out.chance * 100)}%` : undefined,
                            x: e.clientX,
                            y: e.clientY,
                          });
                        }}
                        onMouseMove={(e) => moveItemTooltip(e.clientX, e.clientY)}
                        onMouseLeave={hideItemTooltip}
                      >
                        <ItemBadge id={out.item} size={24} disableTooltip />
                        {out.count > 1 && <span className="slot-mini-cnt">{out.count}</span>}
                        {out.chance !== undefined && out.chance < 1 && (
                          <span className="chance-badge">{Math.round(out.chance * 100)}%</span>
                        )}
                      </button>
                    ))}
                    {r.fluidOutputs?.map((fl, idx) => {
                      const isChem = fl.kind === 'chemical' || (!itemMap.has(fl.id) && fl.id.startsWith('mekanism:'));
                      return (
                        <button
                          key={`fo-${idx}`}
                          type="button"
                          className="fluid-chip out"
                          style={{ cursor: 'pointer', border: '1px solid rgba(83, 242, 168, 0.35)' }}
                          onClick={() => openJeiRecipe(fl.id, 'recipes')}
                          onContextMenu={(e) => {
                            e.preventDefault();
                            openJeiRecipe(fl.id, 'uses');
                          }}
                          title={fluidSpecTitle(fl, isChem ? '化学品' : '流体', itemMap)}
                        >
                          {isChem ? '⚗' : '💧'} {fluidDisplayName(fl.id, itemMap)} {fl.amount}mB
                        </button>
                      );
                    })}
                  </div>
                </div>
              </div>
            );
          })
        )}
        {remainingRecipes > 0 && (
          <button
            type="button"
            className="mini-btn"
            style={{ alignSelf: 'center', margin: '4px 0' }}
            onClick={() => setVisibleLimit((n) => n + RECIPE_PAGE_STEP)}
            title="列表较长时分批加载，避免一次渲染大量配方"
          >
            显示更多（剩余 {remainingRecipes} 条）
          </button>
        )}
      </div>
    </div>
  );
}

const MOBILE_JEI = isMobileBrowser();
const MOBILE_JEI_CELL = 30;
const MOBILE_JEI_GAP = 3;
// 2×1px border + 2×8px dock padding + 4px grid scrollbar gutter.
const MOBILE_JEI_CHROME = 22;
const CELL_SIZE = MOBILE_JEI ? MOBILE_JEI_CELL : 44;
const CELL_GAP = MOBILE_JEI ? MOBILE_JEI_GAP : 5;
const JEI_ICON_SIZE = MOBILE_JEI ? 22 : 32;

/** Phone JEI width is floored to an exact whole number of item cells (never a clipped column). */
export function mobileJeiRegionWidth(viewportWidth: number): number {
  const target = Math.min(220, Math.max(0, viewportWidth) * 0.38);
  const cols = Math.max(1, Math.floor((target - MOBILE_JEI_CHROME + MOBILE_JEI_GAP) / (MOBILE_JEI_CELL + MOBILE_JEI_GAP)));
  return MOBILE_JEI_CHROME + cols * MOBILE_JEI_CELL + (cols - 1) * MOBILE_JEI_GAP;
}

export function JeiPanel() {
  const catalog = useGameStore((s) => s.catalog);
  const player = useGameStore((s) => s.player);
  const authInfo = useGameStore((s) => s.authInfo);
  const jeiGiveMode = useGameStore((s) => s.jeiGiveMode);
  const isOp = Boolean(authInfo?.loggedIn && (authInfo?.isOp || player?.isOp));
  // OP: the explicit JEI switch controls give vs recipe. Non-OP creative keeps the legacy give behavior.
  const opGiveMode = Boolean(isOp && jeiGiveMode);
  const canGive = isOp ? opGiveMode : Boolean(player?.creative);
  const itemMap = useGameStore((s) => s.itemMap);
  const selectedItem = useGameStore((s) => s.jeiSelectedItem);
  const bookmarks = useGameStore((s) => s.bookmarks);
  const keybindings = useGameStore((s) => s.keybindings);

  const openJeiRecipe = useGameStore((s) => s.openJeiRecipe);
  const openPatternViewer = useGameStore((s) => s.openPatternViewer);
  const setJeiGiveMode = useGameStore((s) => s.setJeiGiveMode);
  const toggleBookmark = useGameStore((s) => s.toggleBookmark);
  const creativeGive = useGameStore((s) => s.creativeGive);
  const togglePanel = useGameStore((s) => s.togglePanel);

  const [query, setQuery] = useState('');
  const [scrollTop, setScrollTop] = useState(0);
  const [gridDims, setGridDims] = useState({ cols: 6, rows: 10, height: 480 });
  const gridRef = useRef<HTMLDivElement>(null);
  const hoveredItemRef = useRef<string | null>(null);
  const touchRef = useRef<{ pointerId: number; startX: number; startY: number; moved: boolean } | null>(null);
  const suppressTouchClickRef = useRef(false);
  const lastTouchAtRef = useRef(0);

  // Measure available JEI grid area for screen-height auto-split virtual pagination
  useEffect(() => {
    const el = gridRef.current;
    if (!el) return;
    const measure = () => {
      const w = el.clientWidth;
      const h = el.clientHeight;
      if (w <= 0 || h <= 0) return;
      const innerW = Math.max(0, w - (MOBILE_JEI ? 4 : 8));
      const cols = MOBILE_JEI
        ? Math.max(1, Math.floor((innerW + CELL_GAP) / (CELL_SIZE + CELL_GAP)))
        : Math.max(4, Math.floor((innerW + CELL_GAP) / (CELL_SIZE + CELL_GAP)));
      const rows = Math.max(3, Math.floor((h + CELL_GAP) / (CELL_SIZE + CELL_GAP)));
      setGridDims((prev) => (prev.cols === cols && prev.rows === rows && Math.abs(prev.height - h) < 2 ? prev : { cols, rows, height: h }));
    };
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  // JEI hotkeys while hovering any item cell anywhere (JEI, backpack, hotbar, machine, quests)
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement) return;
      const hovered = hoveredItemRef.current || getHoveredItemId();
      if (!hovered) return;
      const kb = useGameStore.getState().keybindings;
      const k = e.key.toLowerCase();
      if (k === kb.jeiRecipe.toLowerCase()) {
        e.preventDefault();
        const hoveredStack = getHoveredItemStack();
        if (hoveredStack?.pattern) {
          openPatternViewer(hovered, hoveredStack.pattern);
        } else {
          openJeiRecipe(hovered, 'recipes');
        }
      } else if (k === kb.jeiUses.toLowerCase()) {
        e.preventDefault();
        const hoveredStack = getHoveredItemStack();
        openJeiRecipe(hoveredStack?.pattern?.primaryOutput || hovered, 'uses');
      } else if (k === kb.jeiBookmark.toLowerCase()) {
        e.preventDefault();
        const hoveredStack = getHoveredItemStack();
        toggleBookmark(hoveredStack?.pattern?.primaryOutput || hovered);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [openJeiRecipe, openPatternViewer, toggleBookmark]);

  const filtered = useMemo(() => {
    const items = catalog?.items ?? [];
    // Strip IME pinyin syllable separators (e.g. he'jin -> hejin) automatically
    const raw = query.trim().toLowerCase().replace(/['’＇`]+/g, '');
    if (!raw) return items;

    // Operator precedence: AND (whitespace) binds tighter than OR ('|') -> "先与再或"
    const orGroups = raw
      .split('|')
      .map((branch) => branch.trim().split(/\s+/).filter(Boolean))
      .filter((terms) => terms.length > 0);
    if (orGroups.length === 0) return items;

    const matchTerm = (
      it: (typeof items)[number],
      idLower: string,
      nameLower: string,
      modLower: string,
      modNameLower: string,
      zhLower: string,
      hasZh: boolean,
      term: string,
    ): boolean => {
      if (term.startsWith('@')) {
        const modQ = term.slice(1);
        if (!modQ) return true;
        return modLower.includes(modQ) || modNameLower.includes(modQ);
      }
      if (idLower.includes(term) || nameLower.includes(term)) return true;
      if (zhLower && zhLower.includes(term)) return true;
      if (hasZh && /^[a-z0-9_:-]+$/.test(term)) {
        const py = getPinyinKey(zhLower);
        if (py.full.includes(term) || py.initials.includes(term)) return true;
      }
      return false;
    };

    return items.filter((it) => {
      const idLower = it.id.toLowerCase();
      const nameLower = it.name.toLowerCase();
      const modLower = it.mod.toLowerCase();
      const modNameLower = it.modName.toLowerCase();
      const zh = it.nameZh || getLocalizedNameFromMap(it.id, itemMap, '');
      const zhLower = zh ? zh.toLowerCase() : '';
      const hasZh = Boolean(zhLower && /[\u4e00-\u9fff]/.test(zhLower));
      return orGroups.some((andTerms) =>
        andTerms.every((term) => matchTerm(it, idLower, nameLower, modLower, modNameLower, zhLower, hasZh, term)),
      );
    });
  }, [catalog, query, itemMap]);

  const rowStride = CELL_SIZE + CELL_GAP;
  const totalRows = Math.max(1, Math.ceil(filtered.length / gridDims.cols));
  const totalHeight = Math.max(gridDims.height, totalRows * rowStride - CELL_GAP);
  const pageRows = Math.max(1, gridDims.rows);
  const pagePixelHeight = pageRows * rowStride;
  const totalPages = Math.max(1, Math.ceil(totalRows / pageRows));
  const atBottom = totalHeight > gridDims.height && scrollTop + gridDims.height >= totalHeight - 4;
  const currentPage = atBottom
    ? totalPages - 1
    : Math.min(totalPages - 1, Math.max(0, Math.floor((scrollTop + 4) / Math.max(1, pagePixelHeight))));

  const overscanRows = 4;
  const startRow = Math.max(0, Math.floor(scrollTop / rowStride) - overscanRows);
  const endRow = Math.min(totalRows, Math.ceil((scrollTop + gridDims.height) / rowStride) + overscanRows);
  const slice = filtered.slice(startRow * gridDims.cols, endRow * gridDims.cols);

  const jumpToPage = (targetPage: number) => {
    const clamped = Math.max(0, Math.min(totalPages - 1, targetPage));
    const nextTop = clamped * pagePixelHeight;
    if (gridRef.current) gridRef.current.scrollTop = nextTop;
    setScrollTop(nextTop);
  };

  const handleWheel = (e: React.WheelEvent<HTMLDivElement>) => {
    if (!e.shiftKey) return;
    if (totalPages <= 1 || e.deltaY === 0) return;
    e.preventDefault();
    jumpToPage(e.deltaY > 0 ? currentPage + 1 : currentPage - 1);
  };

  const isTouchPointer = (e: React.PointerEvent) => e.pointerType === 'touch' || e.pointerType === 'pen';

  // Touch: a stationary tap opens only the recipe; sliding across cells shows item tooltips.
  const handleGridPointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!isTouchPointer(e)) return;
    const cell = (e.target as HTMLElement | null)?.closest?.('.jei-cell') as HTMLElement | null;
    if (!cell) return;
    lastTouchAtRef.current = Date.now();
    suppressTouchClickRef.current = false;
    touchRef.current = { pointerId: e.pointerId, startX: e.clientX, startY: e.clientY, moved: false };
    hoveredItemRef.current = null;
    hideItemTooltip();
  };

  const handleGridPointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    const t = touchRef.current;
    if (!t || t.pointerId !== e.pointerId || !isTouchPointer(e)) return;
    lastTouchAtRef.current = Date.now();
    if (!t.moved) {
      if (Math.hypot(e.clientX - t.startX, e.clientY - t.startY) < 6) return;
      t.moved = true;
      suppressTouchClickRef.current = true;
    }
    const under = document.elementFromPoint(e.clientX, e.clientY) as HTMLElement | null;
    const cell = under?.closest?.('.jei-cell') as HTMLElement | null;
    const id = cell?.dataset.itemId;
    if (!id) {
      hoveredItemRef.current = null;
      hideItemTooltip();
      return;
    }
    hoveredItemRef.current = id;
    showItemTooltip({ itemId: id, hint: canGive ? '滑动查看物品信息 · 单击获取一组' : '滑动查看物品信息 · 单击查看配方', x: e.clientX, y: e.clientY });
  };

  const handleGridPointerEnd = (e: React.PointerEvent<HTMLDivElement>) => {
    const t = touchRef.current;
    if (!t || t.pointerId !== e.pointerId) return;
    lastTouchAtRef.current = Date.now();
    touchRef.current = null;
    hoveredItemRef.current = null;
    hideItemTooltip();
    if (t.moved) {
      suppressTouchClickRef.current = true;
      window.setTimeout(() => {
        suppressTouchClickRef.current = false;
      }, 420);
    }
  };

  return (
    <aside className="jei-dock">
      <div className="panel-header jei-panel-head">
        <div>
          <div className="panel-title">JEI 物品与配方</div>
          <div className="panel-sub">
            {filtered.length.toLocaleString()} / {(catalog?.items.length ?? 0).toLocaleString()} 物品 ·{' '}
            {(catalog?.recipes.length ?? 0).toLocaleString()} 配方
            {canGive ? ' · 取物：点击拿一组' : ''}
          </div>
        </div>
        <button
          type="button"
          className="icon-btn jei-mobile-close"
          onClick={() => togglePanel('jei', false)}
          aria-label="关闭 JEI 浮窗"
          title="关闭 JEI"
        >
          ×
        </button>
      </div>

      {isOp && (
        <div className="jei-mode-row">
          <button
            type="button"
            className={`jei-mode-toggle mini-btn ${opGiveMode ? 'accent' : ''}`}
            aria-pressed={opGiveMode}
            aria-label={`JEI 点击模式：当前${opGiveMode ? '获取物品' : '查看配方'}，点击切换`}
            onClick={() => setJeiGiveMode(!opGiveMode)}
            title={
              opGiveMode
                ? '当前：点击/点按物品直接获取一组；再点此按钮切回查看配方'
                : '当前：点击物品查看配方；点此按钮切换为直接获取一组（Shift+点击丢出）'
            }
          >
            <span className="jei-mode-toggle-text">JEI：{opGiveMode ? '获取物品' : '查看配方'}</span>
            <span className="jei-mode-toggle-swap" aria-hidden="true">⇄</span>
          </button>
        </div>
      )}

      {bookmarks.length > 0 && (
        <div className="bookmark-strip">
          <span className="bookmark-label">★</span>
          {bookmarks.slice(0, 10).map((id) => (
            <button
              key={id}
              className={`bookmark-cell ${selectedItem === id ? 'selected' : ''}`}
              onClick={() => openJeiRecipe(id, 'recipes')}
              onContextMenu={(e) => {
                e.preventDefault();
                toggleBookmark(id);
              }}
              onMouseEnter={(e) => {
                showItemTooltip({ itemId: id, hint: '左键查配方 · 右键取消收藏', x: e.clientX, y: e.clientY });
              }}
              onMouseMove={(e) => moveItemTooltip(e.clientX, e.clientY)}
              onMouseLeave={hideItemTooltip}
            >
              <ItemBadge id={id} size={22} disableTooltip />
            </button>
          ))}
        </div>
      )}

      <div
        ref={gridRef}
        className="jei-grid jei-virtual-scroll"
        onScroll={(e) => setScrollTop(e.currentTarget.scrollTop)}
        onWheel={handleWheel}
        onPointerDown={handleGridPointerDown}
        onPointerMove={handleGridPointerMove}
        onPointerUp={handleGridPointerEnd}
        onPointerCancel={handleGridPointerEnd}
        title="无限滚轮浏览全部物品 · Shift+滚轮按屏幕高度翻页"
      >
        <div style={{ position: 'relative', width: '100%', height: totalHeight }}>
          <div
            className="jei-virtual-slice"
            style={{
              position: 'absolute',
              top: startRow * rowStride,
              left: 0,
              right: 0,
              display: 'grid',
              gridTemplateColumns: `repeat(${gridDims.cols}, 1fr)`,
              gap: `${CELL_GAP}px`,
            }}
          >
            {slice.map((item) => (
              <button
                key={item.id}
                data-item-id={item.id}
                className={`jei-cell ${selectedItem === item.id ? 'selected' : ''}`}
                style={{ height: CELL_SIZE }}
                onPointerDown={(e) => {
                  if (isTouchPointer(e) || Date.now() - lastTouchAtRef.current < 800) return;
                  beginItemPointerDrag(e, { source: 'jei', itemId: item.id });
                }}
                onMouseEnter={(e) => {
                  if (Date.now() - lastTouchAtRef.current < 800) return;
                  hoveredItemRef.current = item.id;
                  showItemTooltip({
                    itemId: item.id,
                    hint: canGive
                      ? `点击/左键放入背包一组 · Shift+左键丢出 · 右键/${keybindings.jeiRecipe.toUpperCase()}查配方 · ${keybindings.jeiUses.toUpperCase()}查用途 · ${keybindings.jeiBookmark.toUpperCase()}收藏`
                      : `左键/${keybindings.jeiRecipe.toUpperCase()}查配方 · 拖拽生成虚影 · 右键/${keybindings.jeiUses.toUpperCase()}查用途 · ${keybindings.jeiBookmark.toUpperCase()}收藏`,
                    x: e.clientX,
                    y: e.clientY,
                  });
                }}
                onMouseMove={(e) => {
                  if (Date.now() - lastTouchAtRef.current < 800) return;
                  moveItemTooltip(e.clientX, e.clientY);
                }}
                onMouseLeave={() => {
                  if (Date.now() - lastTouchAtRef.current < 800) return;
                  if (hoveredItemRef.current === item.id) hoveredItemRef.current = null;
                  hideItemTooltip();
                }}
                onClick={(e) => {
                  const touchTap = Date.now() - lastTouchAtRef.current < 800;
                  if (touchTap) {
                    const wasSliding = suppressTouchClickRef.current;
                    suppressTouchClickRef.current = false;
                    hideItemTooltip();
                    if (wasSliding) return;
                  }
                  if (canGive) {
                    // Touch tap / mouse click both give one full stack in give mode.
                    void creativeGive(item.id, { count: 64, dropOnGround: e.shiftKey });
                  } else {
                    openJeiRecipe(item.id, 'recipes');
                  }
                }}
                onContextMenu={(e) => {
                  e.preventDefault();
                  openJeiRecipe(item.id, canGive ? 'recipes' : 'uses');
                }}
              >
                <ItemBadge id={item.id} size={JEI_ICON_SIZE} disableTooltip />
              </button>
            ))}
          </div>
        </div>
      </div>

      <div className="jei-pager">
        <button className="mini-btn" disabled={currentPage <= 0} onClick={() => jumpToPage(currentPage - 1)}>
          上一页
        </button>
        <span title={`每屏 ${gridDims.cols}×${pageRows} = ${gridDims.cols * pageRows} 个物品`}>
          {currentPage + 1} / {totalPages}
        </span>
        <button
          className="mini-btn"
          disabled={currentPage >= totalPages - 1}
          onClick={() => jumpToPage(currentPage + 1)}
        >
          下一页
        </button>
      </div>

      <div className="jei-search-row">
        <input
          className="text-input"
          placeholder="搜索中文/英文/ID/@mod (无限滚动 · Shift+滚轮翻页)"
          value={query}
          onChange={(e) => {
            setQuery(e.target.value);
            jumpToPage(0);
          }}
        />
      </div>
    </aside>
  );
}
