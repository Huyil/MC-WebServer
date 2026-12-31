/**
 * 双端点滑条：一条轨道 + 两个握把（不是两条独立的进度条）。
 *
 * 两个 <input type=range> 叠在同一条轨道上，只有拇指可点，
 * 中间区间用高亮条表示，视觉上就是「一个进度条两个端点」。
 */
export function DualRange({
  min,
  max,
  lo,
  hi,
  onChange,
  disabled,
  title,
}: {
  min: number;
  max: number;
  lo: number;
  hi: number;
  onChange: (lo: number, hi: number) => void;
  disabled?: boolean;
  title?: string;
}) {
  const span = Math.max(1, max - min);
  const loPct = ((Math.min(lo, hi) - min) / span) * 100;
  const hiPct = ((Math.max(lo, hi) - min) / span) * 100;
  return (
    <div className={`dual-range ${disabled ? 'disabled' : ''}`} title={title}>
      <div className="dual-range-track" />
      <div className="dual-range-fill" style={{ left: `${loPct}%`, width: `${Math.max(0, hiPct - loPct)}%` }} />
      <input
        type="range"
        min={min}
        max={max}
        value={Math.min(lo, hi)}
        disabled={disabled}
        onChange={(e) => onChange(Math.min(Number(e.target.value), Math.max(lo, hi)), Math.max(lo, hi))}
        aria-label="下层"
      />
      <input
        type="range"
        min={min}
        max={max}
        value={Math.max(lo, hi)}
        disabled={disabled}
        onChange={(e) => onChange(Math.min(lo, hi), Math.max(Number(e.target.value), Math.min(lo, hi)))}
        aria-label="上层"
      />
    </div>
  );
}
