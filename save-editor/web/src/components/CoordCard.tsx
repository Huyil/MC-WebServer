/**
 * 右栏顶部长方形实时坐标卡（v5 紧凑 4 行布局，防折行、无数字微调箭头）。
 *
 * 三态自动切换优先级：
 *  1. 选定（手动输入坐标 / 3D 单选方块 / 框选中心）
 *  2. 指针（未选定时，鼠标在地图或 3D 画布内实时跟随）
 *  3. 中心（未选定时，鼠标在画布外显示当前地图/3D 视图中心）
 *
 * 全字段双向联动：X/Y/Z ↔ 区块 (cx, cz) ↔ 文件 (r.X.Z.mca) ↔ 快捷粘贴输入。
 */
import { useEffect, useRef, useState } from 'react';
import type { DimensionInfo } from '../types';

export interface CoordPoint {
  x: number;
  y: number;
  z: number;
}

export interface PointerCoord {
  x: number;
  y: number | null;
  z: number;
}

type CoordSource = 'selected' | 'pointer' | 'center';

function parseQuickCoords(text: string): { x: number; y?: number; z: number } | null {
  const nums = text.match(/-?\d+(?:\.\d+)?/g);
  if (!nums || nums.length < 2) return null;
  if (nums.length >= 3) {
    return {
      x: Math.round(Number(nums[0])),
      y: Math.round(Number(nums[1])),
      z: Math.round(Number(nums[2])),
    };
  }
  return {
    x: Math.round(Number(nums[0])),
    z: Math.round(Number(nums[1])),
  };
}

export function CoordCard({
  dims,
  currentDim,
  selectedCoord,
  pointerCoord,
  centerCoord,
  defaultY = 64,
  disabled = false,
  onJump,
  onClearSelection,
}: {
  dims: DimensionInfo[];
  currentDim: string | null;
  selectedCoord: CoordPoint | null;
  pointerCoord: PointerCoord | null;
  centerCoord: CoordPoint | null;
  defaultY?: number;
  disabled?: boolean;
  onJump: (target: { dim: string; x: number; y: number; z: number; mode: 'map' | '3d' }) => void;
  onClearSelection?: () => void;
}) {
  const [targetDim, setTargetDim] = useState<string>(currentDim ?? dims[0]?.id ?? 'minecraft:overworld');
  const [manualLock, setManualLock] = useState(false);
  const [xText, setXText] = useState('0');
  const [yText, setYText] = useState(String(defaultY));
  const [zText, setZText] = useState('0');
  const [cxText, setCxText] = useState('0');
  const [czText, setCzText] = useState('0');
  const [regionText, setRegionText] = useState('r.0.0.mca');
  const [quickText, setQuickText] = useState('');
  const editingRef = useRef(false);

  // 外部切换维度时同步卡片维度
  useEffect(() => {
    if (currentDim) setTargetDim(currentDim);
    else if (dims[0]?.id) setTargetDim(dims[0].id);
  }, [currentDim, dims]);

  // 新的 3D/地图选定出现时解除旧手工锁定，跟随新选定
  useEffect(() => {
    if (selectedCoord) setManualLock(false);
  }, [selectedCoord?.x, selectedCoord?.y, selectedCoord?.z]);

  const activeMode: CoordSource = manualLock
    ? 'selected'
    : selectedCoord
      ? 'selected'
      : pointerCoord
        ? 'pointer'
        : 'center';

  const liveCoord: CoordPoint = selectedCoord
    ? selectedCoord
    : pointerCoord
      ? { x: pointerCoord.x, y: pointerCoord.y ?? (centerCoord?.y ?? defaultY), z: pointerCoord.z }
      : centerCoord ?? { x: 0, y: defaultY, z: 0 };

  // 未手动锁定时，把外部实时坐标同步进输入框
  useEffect(() => {
    if (manualLock || editingRef.current) return;
    const x = Math.round(liveCoord.x);
    const y = Math.round(liveCoord.y);
    const z = Math.round(liveCoord.z);
    setXText(String(x));
    setYText(String(y));
    setZText(String(z));
    setCxText(String(Math.floor(x / 16)));
    setCzText(String(Math.floor(z / 16)));
    setRegionText(`r.${Math.floor(x / 512)}.${Math.floor(z / 512)}.mca`);
  }, [manualLock, liveCoord.x, liveCoord.y, liveCoord.z]);

  const applyXYZ = (x: number, y: number | undefined, z: number, lock = true) => {
    const rx = Math.round(x);
    const rz = Math.round(z);
    setXText(String(rx));
    if (y !== undefined && Number.isFinite(y)) setYText(String(Math.round(y)));
    setZText(String(rz));
    setCxText(String(Math.floor(rx / 16)));
    setCzText(String(Math.floor(rz / 16)));
    setRegionText(`r.${Math.floor(rx / 512)}.${Math.floor(rz / 512)}.mca`);
    if (lock) setManualLock(true);
  };

  const onEditX = (v: string) => {
    setXText(v);
    setManualLock(true);
    const n = Number(v);
    if (v.trim() !== '' && Number.isFinite(n)) {
      const ix = Math.floor(n);
      setCxText(String(Math.floor(ix / 16)));
      const iz = Math.floor(Number(zText) || 0);
      setRegionText(`r.${Math.floor(ix / 512)}.${Math.floor(iz / 512)}.mca`);
    }
  };

  const onEditY = (v: string) => {
    setYText(v);
    setManualLock(true);
  };

  const onEditZ = (v: string) => {
    setZText(v);
    setManualLock(true);
    const n = Number(v);
    if (v.trim() !== '' && Number.isFinite(n)) {
      const iz = Math.floor(n);
      setCzText(String(Math.floor(iz / 16)));
      const ix = Math.floor(Number(xText) || 0);
      setRegionText(`r.${Math.floor(ix / 512)}.${Math.floor(iz / 512)}.mca`);
    }
  };

  const onEditChunk = (nextCx: string, nextCz: string) => {
    setCxText(nextCx);
    setCzText(nextCz);
    setManualLock(true);
    const cx = Number(nextCx);
    const cz = Number(nextCz);
    if (nextCx.trim() !== '' && nextCz.trim() !== '' && Number.isFinite(cx) && Number.isFinite(cz)) {
      const icx = Math.floor(cx);
      const icz = Math.floor(cz);
      setXText(String(icx * 16 + 8));
      setZText(String(icz * 16 + 8));
      setRegionText(`r.${Math.floor(icx / 32)}.${Math.floor(icz / 32)}.mca`);
    }
  };

  const onEditRegion = (v: string) => {
    setRegionText(v);
    setManualLock(true);
    const m = /^r\.(-?\d+)\.(-?\d+)(?:\.mca)?$/i.exec(v.trim());
    if (m) {
      const rx = Number(m[1]);
      const rz = Number(m[2]);
      const cx = rx * 32 + 16;
      const cz = rz * 32 + 16;
      setCxText(String(cx));
      setCzText(String(cz));
      setXText(String(cx * 16 + 8));
      setZText(String(cz * 16 + 8));
    }
  };

  const onQuickInput = (v: string) => {
    setQuickText(v);
    const parsed = parseQuickCoords(v);
    if (parsed) {
      applyXYZ(parsed.x, parsed.y, parsed.z, true);
    }
  };

  const triggerJump = (mode: 'map' | '3d') => {
    if (disabled || !targetDim) return;
    const x = Number(xText);
    const y = Number(yText);
    const z = Number(zText);
    if (![x, y, z].every(Number.isFinite)) return;
    onJump({
      dim: targetDim,
      x: Math.round(x),
      y: Math.round(y),
      z: Math.round(z),
      mode,
    });
  };

  const handlePaste = (e: React.ClipboardEvent<HTMLInputElement>) => {
    const raw = e.clipboardData?.getData('text') ?? '';
    const parsed = parseQuickCoords(raw);
    if (parsed) {
      e.preventDefault();
      applyXYZ(parsed.x, parsed.y, parsed.z, true);
    }
  };

  const unlock = () => {
    setManualLock(false);
    setQuickText('');
    onClearSelection?.();
  };

  const yTooltip =
    targetDim === 'minecraft:the_nether' || targetDim === 'minecraft:the_end'
      ? '下界/末地高度范围 0 ~ 255'
      : '高版本主世界高度支持 -64 ~ 319（老版本 0 ~ 255）';

  const modeLabel = activeMode === 'selected' ? '选定' : activeMode === 'pointer' ? '指针' : '中心';

  return (
    <div className="coord-card" aria-label="实时坐标与跳转">
      {/* 行 1（宽屏并排，窄屏按组折行）：维度 + 状态 | 快捷输入 + 地图/3D */}
      <div className="coord-line">
        <div className="coord-grp">
          <select
            className="coord-dim mono"
            value={targetDim}
            disabled={disabled || dims.length === 0}
            onChange={(e) => {
              setTargetDim(e.target.value);
              setManualLock(true);
            }}
            title="目标维度（与地图/3D 共用）"
          >
            {dims.length === 0 ? <option value="">未打开存档</option> : null}
            {dims.map((d) => (
              <option key={d.id} value={d.id}>
                {d.label !== d.id ? `${d.label} (${d.id.split(':')[1] ?? d.id})` : d.id}
              </option>
            ))}
          </select>
          <button
            type="button"
            className={`coord-badge mode-${activeMode}`}
            onClick={() => (activeMode === 'selected' ? unlock() : undefined)}
            title={
              activeMode === 'selected'
                ? '当前已锁定选定/手动坐标；点击恢复实时跟随指针/视图中心'
                : activeMode === 'pointer'
                  ? '实时显示鼠标指向的方块坐标'
                  : '鼠标在画布外，显示当前地图/3D 视图中心坐标'
            }
          >
            <span className="coord-dot" />
            <span>{modeLabel}</span>
            {activeMode === 'selected' ? <span className="coord-x">×</span> : null}
          </button>
        </div>

        <div className="coord-grp">
          <input
            type="text"
            className="coord-quick mono"
            placeholder="粘贴 x y z / /tp"
            value={quickText}
            disabled={disabled}
            onChange={(e) => onQuickInput(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') {
                triggerJump(e.ctrlKey || e.metaKey ? '3d' : 'map');
              }
            }}
          />
          <button type="button" className="coord-btn" disabled={disabled || !targetDim} onClick={() => triggerJump('map')} title="定位到 2D 地图">
            地图
          </button>
          <button type="button" className="coord-btn primary" disabled={disabled || !targetDim} onClick={() => triggerJump('3d')} title="定位到 3D 视图">
            3D
          </button>
        </div>
      </div>

      {/* 行 2（固定宽度；宽屏 X/Y/Z + 区块 + 文件合并为一行，窄屏按组折行） */}
      <div className="coord-line mono">
        <div className="coord-grp">
          <label className="coord-box coord-x-box" title="方块 X 坐标（支持直接粘贴 x y z 或 /tp）">
            <span className="coord-lbl">X</span>
            <input
              type="number"
              className="no-spin"
              value={xText}
              disabled={disabled}
              onFocus={() => {
                editingRef.current = true;
              }}
              onBlur={() => {
                editingRef.current = false;
              }}
              onChange={(e) => onEditX(e.target.value)}
              onPaste={handlePaste}
              onKeyDown={(e) => {
                if (e.key === 'Enter') triggerJump('map');
                if (e.key === 'Escape') unlock();
              }}
            />
          </label>
          <label className="coord-box coord-y-box" title={yTooltip}>
            <span className="coord-lbl">Y</span>
            <input
              type="number"
              className="no-spin"
              value={yText}
              disabled={disabled}
              onFocus={() => {
                editingRef.current = true;
              }}
              onBlur={() => {
                editingRef.current = false;
              }}
              onChange={(e) => onEditY(e.target.value)}
              onPaste={handlePaste}
              onKeyDown={(e) => {
                if (e.key === 'Enter') triggerJump('3d');
                if (e.key === 'Escape') unlock();
              }}
            />
          </label>
          <label className="coord-box coord-z-box" title="方块 Z 坐标（支持直接粘贴 x y z 或 /tp）">
            <span className="coord-lbl">Z</span>
            <input
              type="number"
              className="no-spin"
              value={zText}
              disabled={disabled}
              onFocus={() => {
                editingRef.current = true;
              }}
              onBlur={() => {
                editingRef.current = false;
              }}
              onChange={(e) => onEditZ(e.target.value)}
              onPaste={handlePaste}
              onKeyDown={(e) => {
                if (e.key === 'Enter') triggerJump('map');
                if (e.key === 'Escape') unlock();
              }}
            />
          </label>
        </div>

        <div className="coord-grp">
          <div className="coord-box coord-chunk-box" title="区块坐标 (cx, cz)：修改自动联动方块坐标与文件名">
            <span className="coord-lbl sans">区块</span>
            <input
              type="number"
              className="no-spin coord-chunk-in"
              value={cxText}
              disabled={disabled}
              onFocus={() => {
                editingRef.current = true;
              }}
              onBlur={() => {
                editingRef.current = false;
              }}
              onChange={(e) => onEditChunk(e.target.value, czText)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') triggerJump('map');
              }}
            />
            <span className="coord-sep">,</span>
            <input
              type="number"
              className="no-spin coord-chunk-in"
              value={czText}
              disabled={disabled}
              onFocus={() => {
                editingRef.current = true;
              }}
              onBlur={() => {
                editingRef.current = false;
              }}
              onChange={(e) => onEditChunk(cxText, e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') triggerJump('map');
              }}
            />
          </div>
          <label className="coord-box coord-file-box" title="所属 region 文件名：输入 r.X.Z.mca 自动联动区块与坐标">
            <span className="coord-lbl sans">文件</span>
            <input
              type="text"
              value={regionText}
              disabled={disabled}
              onFocus={() => {
                editingRef.current = true;
              }}
              onBlur={() => {
                editingRef.current = false;
              }}
              onChange={(e) => onEditRegion(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') triggerJump('map');
              }}
            />
          </label>
        </div>
      </div>
    </div>
  );
}
