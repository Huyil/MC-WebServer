import { useGameStore, type CreateScrollItem } from '../store/gameStore';
import { VanillaGui, type VanillaGuiIcon, type VanillaGuiLabel } from './VanillaGui';

const TEX = 'create:textures/gui/value_settings.png';

function approxWidth(text: string): number {
  let w = 0;
  for (const ch of text) w += ch.charCodeAt(0) > 0x2e80 ? 8 : 6;
  return w;
}

function isSignedRange(item: CreateScrollItem): boolean {
  return item.min < 0 && item.max > 0;
}

export interface CreateValueBoardProps {
  x: number;
  y: number;
  item: CreateScrollItem;
  curVal: number;
}

/**
 * Vanilla-style Create value-settings board (right-click hold), replicating
 * `ValueSettingsScreen` from Create with the extracted `value_settings.png`
 * texture: outer background, brass frame, row labels (↻ / ↺ for signed ranges
 * such as the Creative Motor), tiled value bars, milestones and the value cursor.
 */
export function CreateValueBoard({ x, y, item, curVal }: CreateValueBoardProps) {
  const scale = useGameStore((s) => s.vanillaGuiScale);
  const signed = isSignedRange(item);
  const maxValue = Math.max(1, signed ? item.max : item.max);
  const milestoneInterval = signed ? 32 : 10;
  const barScale = maxValue > 128 ? 1 : 2;
  const milestoneSize = 4;
  const milestoneCount = Math.floor(maxValue / milestoneInterval) + 1;
  const valueBarWidth = (maxValue + 1) * barScale + 1 + milestoneCount * milestoneSize;

  const rowLabels = signed ? ['↻', '↺'] : ['Value'];
  const rowHeight = 11;
  const maxLabelWidth = Math.max(...rowLabels.map((t) => approxWidth(t)));
  const windowWidth = maxLabelWidth + 14 + valueBarWidth + 10;
  const windowHeight = rowLabels.length * rowHeight;

  const curRow = signed ? (curVal < 0 ? 0 : 1) : 0;
  const curCol = signed
    ? Math.max(1, Math.min(maxValue, Math.abs(curVal)))
    : Math.max(0, Math.min(maxValue, curVal));
  const cursorText = signed
    ? `${curCol}${curRow === 0 ? '↻' : '↺'}`
    : curVal === item.value
      ? item.formatted
      : String(curVal);

  const tipText = '松开右键确认';
  const titleText = item.label || 'Value';
  const fattestLabel = Math.max(approxWidth(tipText), approxWidth(titleText), approxWidth(cursorText), 40);
  const bgWidth = Math.max(windowWidth + 13, fattestLabel + 10);

  // Canvas origin: outer background starts at (0, 0); the board window at (guiX, guiY)
  const guiX = 11;
  const guiY = 17;
  const canvasW = bgWidth + 22;
  const canvasH = windowHeight + 33 + 17;

  const icons: VanillaGuiIcon[] = [];
  const labels: VanillaGuiLabel[] = [];

  // Title + tip text
  labels.push(
    { x: bgWidth / 2, y: 3, text: titleText, color: '#dddddd', align: 'center', shadow: false },
    { x: bgWidth / 2, y: windowHeight + 23, text: tipText, color: '#dddddd', align: 'center', shadow: false },
  );

  // Value bar background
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
      icons.push(
        { x: fx + 4, y: fy, w: fw - 8, h: 3, texture: TEX, srcRect: { x: 0, y: 24, w: fw - 8, h: 3 } },
        { x: fx + 4, y: fy + fh - 3, w: fw - 8, h: 3, texture: TEX, srcRect: { x: 0, y: 27, w: fw - 8, h: 3 } },
      );
    }
  };
  pushBrassFrame(guiX + maxLabelWidth + 14, guiY - 3, valueBarWidth + 8, windowHeight + 5);
  pushBrassFrame(guiX - 7, guiY - 3, maxLabelWidth + 14, windowHeight + 5);

  // Cursor highlight at the selected (row, value)
  const coordX =
    guiX +
    ((Math.max(1, curCol) - 1) / milestoneInterval) * milestoneSize +
    curCol * barScale +
    1.5 +
    maxLabelWidth +
    14 +
    4 +
    (curCol % milestoneInterval === 0 ? milestoneSize / 2 : 0) +
    (curCol > 0 ? milestoneSize : 0);
  const coordY = guiY + (curRow + 0.5) * rowHeight - 0.5;
  const cursorWidth = Math.floor(approxWidth(cursorText) / 2) * 2 + 3;
  const cursorX = Math.floor(coordX) - cursorWidth / 2;
  const cursorY = Math.floor(coordY) - 7;
  icons.push(
    { x: cursorX - 3, y: cursorY, w: 3, h: 14, texture: TEX, srcRect: { x: 0, y: 9, w: 3, h: 14 } },
    { x: cursorX, y: cursorY, w: cursorWidth, h: 14, texture: TEX, srcRect: { x: 4, y: 9, w: cursorWidth, h: 14 } },
    { x: cursorX + cursorWidth, y: cursorY, w: 3, h: 14, texture: TEX, srcRect: { x: 61, y: 9, w: 3, h: 14 } },
  );
  labels.push({ x: cursorX + 2, y: cursorY + 3, text: cursorText, color: '#442000', shadow: false });

  const boardW = canvasW * scale;
  const boardH = canvasH * scale;
  const left = Math.max(6, Math.min(window.innerWidth - boardW - 6, x));
  const top = Math.max(6, Math.min(window.innerHeight - boardH - 6, y));

  return (
    <div className="create-value-board" style={{ left, top }}>
      <div
        className="cvb-backdrop"
        style={{ width: bgWidth * scale, height: (windowHeight + 33) * scale }}
      />
      <VanillaGui
        width={canvasW}
        height={canvasH}
        scale={scale}
        slotTexture={null}
        icons={icons}
        labels={labels}
      />
    </div>
  );
}
