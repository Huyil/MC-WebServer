import type { CreateScrollItem } from '../store/gameStore';

export interface CreateScrollHudProps {
  x: number;
  y: number;
  item: CreateScrollItem;
  curVal: number;
  /** 'vanilla' renders a MC/Create-style value box, otherwise the framework panel */
  vanilla: boolean;
}

function isSignedRange(item: CreateScrollItem): boolean {
  return item.min < 0 && item.max > 0;
}

/**
 * Floating parameter popup for Create ScrollValueBehaviour (right-click hold).
 * Signed ranges (e.g. Creative Motor speed, where the sign is the rotation
 * direction) are shown as Create's two-row value board: ↻ / ↺ direction plus
 * magnitude, instead of a single raw number.
 */
export function CreateScrollHud({ x, y, item, curVal, vanilla }: CreateScrollHudProps) {
  const signed = isSignedRange(item);
  const dirRow = curVal < 0 ? 0 : 1; // 0 = ↻ (negative), 1 = ↺ (positive), matches Create KineticScrollValueBehaviour
  const mag = signed ? Math.abs(curVal) : curVal;
  const pct = signed
    ? Math.max(0, Math.min(100, Math.round((Math.abs(curVal) / Math.max(1, item.max)) * 100)))
    : item.max > item.min
      ? Math.max(0, Math.min(100, Math.round(((curVal - item.min) / (item.max - item.min)) * 100)))
      : 0;
  const valueText = signed
    ? `${dirRow === 0 ? '↻' : '↺'} ${mag}`
    : curVal === item.value
      ? item.formatted
      : String(curVal);

  return (
    <div
      className={`create-scroll-hud ${vanilla ? 'vanilla' : 'framework'}`}
      style={{ left: x, top: y }}
    >
      <div className="csh-head">
        <span className="csh-label">{item.label}</span>
        <span className="csh-val">{valueText}</span>
      </div>

      {signed && (
        <div className="csh-rows" aria-label="旋转方向">
          <div className={`csh-row ${dirRow === 0 ? 'active' : ''}`} title="顺时针 ↻（向上拖拽）">
            ↻
          </div>
          <div className={`csh-row ${dirRow === 1 ? 'active' : ''}`} title="逆时针 ↺（向下拖拽）">
            ↺
          </div>
        </div>
      )}

      <div className="csh-bar">
        <div className="csh-fill" style={{ width: `${pct}%` }} />
      </div>

      <div className="csh-foot">
        <span>{signed ? 1 : item.min}</span>
        <span>
          {signed ? '左右调速度 · 上下换方向 · 滚轮微调' : '左右拖拽 / 滚轮调参 · 松开右键保存'}
        </span>
        <span>{item.max}</span>
      </div>
    </div>
  );
}
