import { useSyncExternalStore } from 'react';
import { useGameStore, type CreateScrollItem } from '../store/gameStore';
import { VanillaGui, type VanillaGuiIcon, type VanillaGuiLabel } from './VanillaGui';
import { CreateScrollHud } from './CreateScrollHud';

const TEX = 'create:textures/gui/value_settings.png';

export interface CreateViewportRect {
  left: number;
  top: number;
  width: number;
  height: number;
}

export interface CreateValueBoardLayout {
  signed: boolean;
  minValue: number;
  maxValue: number;
  milestoneInterval: number;
  barScale: number;
  milestoneSize: number;
  milestoneCount: number;
  valueBarWidth: number;
  rowLabels: string[];
  rowHeight: number;
  maxLabelWidth: number;
  windowWidth: number;
  windowHeight: number;
  bgWidth: number;
  guiX: number;
  guiY: number;
  canvasW: number;
  canvasH: number;
  effectiveScale: number;
  boardW: number;
  boardH: number;
  left: number;
  top: number;
  barStartLocalX: number;
  barEndLocalX: number;
  initCursorLocalX: number;
  initCursorLocalY: number;
  barLeftScreen: number;
  barRightScreen: number;
  barTopScreen: number;
  barBottomScreen: number;
}

function approxWidth(text: string): number {
  let w = 0;
  for (const ch of text) w += ch.charCodeAt(0) > 0x2e80 ? 8 : 6;
  return w;
}

function isSignedRange(item: CreateScrollItem): boolean {
  return item.min < 0 && item.max > 0;
}

function clamp(n: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, n));
}

function colToLocalX(
  guiX: number,
  maxLabelWidth: number,
  milestoneInterval: number,
  milestoneSize: number,
  barScale: number,
  col: number,
): number {
  return (
    guiX +
    ((Math.max(1, col) - 1) / milestoneInterval) * milestoneSize +
    col * barScale +
    1.5 +
    maxLabelWidth +
    14 +
    4 +
    (col % milestoneInterval === 0 ? milestoneSize / 2 : 0) +
    (col > 0 ? milestoneSize : 0)
  );
}

/**
 * Maps a numeric value to the exact local coordinate (logical MC px inside the
 * CreateValueBoard canvas) where the cursor indicator is rendered.
 */
export function valueToLocalCoord(
  layout: Pick<
    CreateValueBoardLayout,
    'signed' | 'minValue' | 'maxValue' | 'guiX' | 'guiY' | 'maxLabelWidth' | 'milestoneInterval' | 'milestoneSize' | 'barScale' | 'rowHeight'
  >,
  item: CreateScrollItem,
  val: number,
): { x: number; y: number } {
  const row = layout.signed ? (val < 0 ? 0 : 1) : 0;
  const col = layout.signed
    ? clamp(Math.abs(val), 1, layout.maxValue)
    : clamp(val - (item.min > 0 ? item.min : 0), 0, layout.maxValue);
  return {
    x: colToLocalX(
      layout.guiX,
      layout.maxLabelWidth,
      layout.milestoneInterval,
      layout.milestoneSize,
      layout.barScale,
      col,
    ),
    y: layout.guiY + (row + 0.5) * layout.rowHeight - 0.5,
  };
}

/**
 * Exact monotonic inverse of valueToLocalCoord: finds the discrete value whose
 * rendered cursor position is closest to (localX, localY).
 */
export function localCoordToValue(
  layout: Pick<
    CreateValueBoardLayout,
    'signed' | 'minValue' | 'maxValue' | 'guiX' | 'guiY' | 'maxLabelWidth' | 'milestoneInterval' | 'milestoneSize' | 'barScale' | 'rowHeight'
  >,
  item: CreateScrollItem,
  localX: number,
  localY: number,
): number {
  const minCol = layout.signed ? 1 : 0;
  let bestCol = minCol;
  let bestDist = Infinity;
  for (let c = minCol; c <= layout.maxValue; c++) {
    const cx = colToLocalX(
      layout.guiX,
      layout.maxLabelWidth,
      layout.milestoneInterval,
      layout.milestoneSize,
      layout.barScale,
      c,
    );
    const d = Math.abs(cx - localX);
    if (d < bestDist) {
      bestDist = d;
      bestCol = c;
    } else if (cx > localX && d > bestDist) {
      break;
    }
  }
  if (layout.signed) {
    const midY = layout.guiY + layout.rowHeight;
    return localY < midY ? -bestCol : bestCol;
  }
  const offset = item.min > 0 ? item.min : 0;
  return clamp(bestCol + offset, item.min, item.max);
}

/**
 * Computes a compact, viewport-clamped Create value-settings board layout whose
 * initial value cursor lands directly at (anchorX, anchorY).
 */
export function computeCreateValueBoardLayout(
  item: CreateScrollItem,
  initialVal: number,
  requestedScale: number,
  anchorX: number,
  anchorY: number,
  viewport: CreateViewportRect,
): CreateValueBoardLayout {
  const signed = isSignedRange(item);
  const minValue = item.min;
  const maxValue = signed ? Math.max(1, item.max) : Math.max(1, item.min > 0 ? item.max - item.min : item.max);
  const milestoneInterval = signed ? 32 : maxValue >= 64 ? 16 : 10;
  const barScale = maxValue > 128 ? 1 : 2;
  const milestoneSize = 4;
  const milestoneCount = Math.floor(maxValue / milestoneInterval) + 1;
  const valueBarWidth = (maxValue + 1) * barScale + 1 + milestoneCount * milestoneSize;

  const rowLabels = signed ? ['↻', '↺'] : ['Value'];
  const rowHeight = 11;
  const maxLabelWidth = Math.max(...rowLabels.map((t) => approxWidth(t)));
  const windowWidth = maxLabelWidth + 14 + valueBarWidth + 10;
  const windowHeight = rowLabels.length * rowHeight;

  const tipText = '拖拽选值 · 滚轮微调 · 松开右键确认';
  const titleText = item.label || 'Value';
  const widestCursor = signed ? `${maxValue}↺` : String(item.max);
  const fattestLabel = Math.max(approxWidth(tipText), approxWidth(titleText), approxWidth(widestCursor), 48);
  const bgWidth = Math.max(windowWidth + 13, fattestLabel + 10);

  const guiX = 11;
  const guiY = 17;
  const canvasW = bgWidth + 22;
  const canvasH = windowHeight + 33 + 10;

  // Keep the board compact and strictly inside the game canvas viewport
  const maxBoardW = Math.max(180, Math.min(viewport.width - 16, 540));
  const maxBoardH = Math.max(70, Math.min(viewport.height - 16, 170));
  const effectiveScale = Math.max(
    0.75,
    Math.min(requestedScale, 2, maxBoardW / canvasW, maxBoardH / canvasH),
  );
  const boardW = canvasW * effectiveScale;
  const boardH = canvasH * effectiveScale;

  const partial = {
    signed,
    minValue,
    maxValue,
    guiX,
    guiY,
    maxLabelWidth,
    milestoneInterval,
    milestoneSize,
    barScale,
    rowHeight,
  };
  const initCoord = valueToLocalCoord(partial, item, initialVal);

  // Align the initial cursor straight onto the pointer, clamped inside viewport
  const minLeft = viewport.left + 8;
  const maxLeft = Math.max(minLeft, viewport.left + viewport.width - boardW - 8);
  const minTop = viewport.top + 8;
  const maxTop = Math.max(minTop, viewport.top + viewport.height - boardH - 8);
  const left = clamp(anchorX - initCoord.x * effectiveScale, minLeft, maxLeft);
  const top = clamp(anchorY - initCoord.y * effectiveScale, minTop, maxTop);

  const barStartLocalX = colToLocalX(guiX, maxLabelWidth, milestoneInterval, milestoneSize, barScale, signed ? 1 : 0);
  const barEndLocalX = colToLocalX(guiX, maxLabelWidth, milestoneInterval, milestoneSize, barScale, maxValue);
  const barLeftScreen = left + barStartLocalX * effectiveScale;
  const barRightScreen = left + barEndLocalX * effectiveScale;
  const barTopScreen = top + (guiY + 0.5 * rowHeight - 0.5) * effectiveScale;
  const barBottomScreen = top + (guiY + (rowLabels.length - 0.5) * rowHeight - 0.5) * effectiveScale;

  return {
    signed,
    minValue,
    maxValue,
    milestoneInterval,
    barScale,
    milestoneSize,
    milestoneCount,
    valueBarWidth,
    rowLabels,
    rowHeight,
    maxLabelWidth,
    windowWidth,
    windowHeight,
    bgWidth,
    guiX,
    guiY,
    canvasW,
    canvasH,
    effectiveScale,
    boardW,
    boardH,
    left,
    top,
    barStartLocalX,
    barEndLocalX,
    initCursorLocalX: initCoord.x,
    initCursorLocalY: initCoord.y,
    barLeftScreen,
    barRightScreen,
    barTopScreen,
    barBottomScreen,
  };
}

export interface CreateValueBoardProps {
  x: number;
  y: number;
  item: CreateScrollItem;
  curVal: number;
  boardLayout?: CreateValueBoardLayout | null;
  pointerLocked?: boolean;
}

/**
 * Vanilla-style Create value-settings board (right-click hold), replicating
 * `ValueSettingsScreen` from Create with the extracted `value_settings.png`
 * brass frame & tiled bar — rendered frameless (无底) and auto-fitted to the
 * game viewport so the current speed cursor spawns directly under the mouse.
 */
export function CreateValueBoard({ x, y, item, curVal, boardLayout, pointerLocked }: CreateValueBoardProps) {
  const defaultScale = useGameStore((s) => s.vanillaGuiScale);
  const layout =
    boardLayout ??
    computeCreateValueBoardLayout(item, curVal, defaultScale, x, y, {
      left: 0,
      top: 0,
      width: typeof window !== 'undefined' ? window.innerWidth : 1280,
      height: typeof window !== 'undefined' ? window.innerHeight : 720,
    });

  const {
    signed,
    maxValue,
    milestoneInterval,
    barScale,
    milestoneSize,
    milestoneCount,
    valueBarWidth,
    rowLabels,
    rowHeight,
    maxLabelWidth,
    windowHeight,
    bgWidth,
    guiX,
    guiY,
    canvasW,
    canvasH,
    effectiveScale: scale,
    left,
    top,
  } = layout;

  const curRow = signed ? (curVal < 0 ? 0 : 1) : 0;
  const curCol = signed
    ? clamp(Math.abs(curVal), 1, maxValue)
    : clamp(curVal - (item.min > 0 ? item.min : 0), 0, maxValue);
  const cursorText = signed
    ? `${curCol}${curRow === 0 ? '↻' : '↺'}`
    : curVal === item.value
      ? item.formatted
      : String(curVal);

  const tipText = '拖拽选值 · 滚轮微调 · 松开右键确认';
  const titleText = item.label || 'Value';

  const icons: VanillaGuiIcon[] = [];
  const labels: VanillaGuiLabel[] = [];

  // Title + tip text: high-contrast shadowed white text (no solid dark box behind Create)
  labels.push(
    { x: Math.max(bgWidth / 2, canvasW / 2 - 4), y: 2, text: titleText, color: '#f8fafc', align: 'center', shadow: true },
    { x: Math.max(bgWidth / 2, canvasW / 2 - 4), y: guiY + windowHeight + 6, text: tipText, color: '#e2e8f0', align: 'center', shadow: true, size: 0.82 },
  );

  // Value bar background (inside the brass bar itself only)
  const barBgX = guiX + maxLabelWidth + 17;
  const barBgY = guiY;
  icons.push({
    x: barBgX,
    y: barBgY,
    w: valueBarWidth + 2,
    h: windowHeight - 1,
    texture: TEX,
    srcRect: { x: 75, y: 9, w: 1, h: 1 },
  });

  // Rows: label bg, tiled value bar, milestones, row label
  const valueBarX = guiX + maxLabelWidth + 14 + 4;
  rowLabels.forEach((label, i) => {
    const rowY = guiY + i * rowHeight;
    icons.push({
      x: guiX - 4,
      y: rowY,
      w: maxLabelWidth + 8,
      h: 11,
      texture: TEX,
      srcRect: { x: 0, y: 31, w: maxLabelWidth + 8, h: 11 },
    });
    for (let w = 0; w < valueBarWidth; w += 248) {
      const segW = Math.min(248, valueBarWidth - w);
      icons.push({
        x: valueBarX + w,
        y: rowY + 1,
        w: segW,
        h: 8,
        texture: TEX,
        srcRect: { x: 7, y: 0, w: segW, h: 8 },
      });
    }
    let milestoneX = valueBarX;
    for (let m = 0; m < milestoneCount; m++) {
      icons.push({
        x: milestoneX,
        y: rowY + 1,
        w: 7,
        h: 8,
        texture: TEX,
        srcRect: { x: 0, y: 0, w: 7, h: 8 },
      });
      milestoneX += milestoneSize + milestoneInterval * barScale;
    }
    labels.push({ x: guiX, y: rowY + 1, text: label, color: '#442000', shadow: false });
  });

  // Brass frames: label block + value bar block
  const pushBrassFrame = (fx: number, fy: number, fw: number, fh: number) => {
    icons.push(
      { x: fx, y: fy, w: 4, h: 4, texture: TEX, srcRect: { x: 65, y: 9, w: 4, h: 4 } },
      { x: fx + fw - 4, y: fy, w: 4, h: 4, texture: TEX, srcRect: { x: 70, y: 9, w: 4, h: 4 } },
      { x: fx, y: fy + fh - 4, w: 4, h: 4, texture: TEX, srcRect: { x: 65, y: 19, w: 4, h: 4 } },
      { x: fx + fw - 4, y: fy + fh - 4, w: 4, h: 4, texture: TEX, srcRect: { x: 70, y: 19, w: 4, h: 4 } },
    );
    if (fh > 8) {
      icons.push(
        { x: fx, y: fy + 4, w: 3, h: fh - 8, texture: TEX, srcRect: { x: 65, y: 14, w: 3, h: 4 } },
        { x: fx + fw - 3, y: fy + 4, w: 3, h: fh - 8, texture: TEX, srcRect: { x: 71, y: 14, w: 3, h: 4 } },
      );
    }
    if (fw > 8) {
      const span = fw - 8;
      for (let off = 0; off < span; off += 248) {
        const segW = Math.min(248, span - off);
        icons.push(
          { x: fx + 4 + off, y: fy, w: segW, h: 3, texture: TEX, srcRect: { x: 0, y: 24, w: segW, h: 3 } },
          { x: fx + 4 + off, y: fy + fh - 3, w: segW, h: 3, texture: TEX, srcRect: { x: 0, y: 27, w: segW, h: 3 } },
        );
      }
    }
  };
  pushBrassFrame(guiX + maxLabelWidth + 14, guiY - 3, valueBarWidth + 8, windowHeight + 5);
  pushBrassFrame(guiX - 7, guiY - 3, maxLabelWidth + 14, windowHeight + 5);

  // Cursor highlight at the selected (row, value)
  const coord = valueToLocalCoord(layout, item, curVal);
  const cursorWidth = Math.floor(approxWidth(cursorText) / 2) * 2 + 3;
  const cursorX = Math.floor(coord.x) - cursorWidth / 2;
  const cursorY = Math.floor(coord.y) - 7;
  icons.push(
    { x: cursorX - 3, y: cursorY, w: 3, h: 14, texture: TEX, srcRect: { x: 0, y: 9, w: 3, h: 14 } },
    { x: cursorX, y: cursorY, w: cursorWidth, h: 14, texture: TEX, srcRect: { x: 4, y: 9, w: cursorWidth, h: 14 } },
    { x: cursorX + cursorWidth, y: cursorY, w: 3, h: 14, texture: TEX, srcRect: { x: 61, y: 9, w: 3, h: 14 } },
  );
  labels.push({ x: cursorX + 2, y: cursorY + 3, text: cursorText, color: '#442000', shadow: false });

  return (
    <div className="create-value-board" style={{ left, top }}>
      <VanillaGui
        width={canvasW}
        height={canvasH}
        scale={scale}
        texture={null}
        bgVariant="none"
        slotTexture={null}
        icons={icons}
        labels={labels}
      >
        {pointerLocked && (
          <div
            className="cvb-virtual-cursor"
            style={{
              left: coord.x * scale,
              top: (cursorY + 14) * scale,
            }}
          />
        )}
      </VanillaGui>
    </div>
  );
}

export interface CreateScrollOverlayState {
  x: number;
  y: number;
  items: CreateScrollItem[];
  activeIdx: number;
  curVal: number;
  boardLayout?: CreateValueBoardLayout | null;
  pointerLocked?: boolean;
}

class CreateScrollOverlayStore {
  private snapshot: CreateScrollOverlayState | null = null;
  private listeners = new Set<() => void>();

  subscribe = (fn: () => void): (() => void) => {
    this.listeners.add(fn);
    return () => {
      this.listeners.delete(fn);
    };
  };

  getSnapshot = (): CreateScrollOverlayState | null => this.snapshot;

  set(next: CreateScrollOverlayState | null): void {
    this.snapshot = next;
    for (const fn of this.listeners) fn();
  }

  update(fn: (prev: CreateScrollOverlayState | null) => CreateScrollOverlayState | null): void {
    const next = fn(this.snapshot);
    if (next === this.snapshot) return;
    this.snapshot = next;
    for (const l of this.listeners) l();
  }
}

export const createScrollOverlayStore = new CreateScrollOverlayStore();

/**
 * Isolated overlay host so sliding Create's RPM/value bar only re-renders the
 * board itself and NEVER re-renders WorldCanvas.
 */
export function CreateScrollOverlayHost() {
  const hud = useSyncExternalStore(
    createScrollOverlayStore.subscribe,
    createScrollOverlayStore.getSnapshot,
  );
  const uiRenderMode = useGameStore((s) => s.uiRenderMode);
  if (!hud) return null;
  const cur = hud.items[hud.activeIdx];
  if (!cur) return null;
  return uiRenderMode === 'vanilla' ? (
    <CreateValueBoard
      x={hud.x}
      y={hud.y}
      item={cur}
      curVal={hud.curVal}
      boardLayout={hud.boardLayout}
      pointerLocked={Boolean(hud.pointerLocked)}
    />
  ) : (
    <CreateScrollHud
      x={hud.x}
      y={hud.y}
      item={cur}
      curVal={hud.curVal}
      vanilla={false}
    />
  );
}
