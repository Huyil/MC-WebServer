/**
 * 坐标跳转：填维度 + X/Y/Z，直接定位到地图或 3D。
 *
 * 地图侧会自动切到目标 region（r.floor(x/512).floor(z/512).mca），
 * 没下载的 region 仍然会走「按需打开」的下载流程。
 */
import { useState } from 'react';
import { Modal } from './Modal';
import type { DimensionInfo } from '../types';

export function JumpDialog({
  dims,
  currentDim,
  onClose,
  onJump,
}: {
  dims: DimensionInfo[];
  currentDim: string | null;
  onClose: () => void;
  onJump: (target: { dim: string; x: number; y: number; z: number; mode: 'map' | '3d' }) => void;
}) {
  const [dim, setDim] = useState(currentDim ?? dims[0]?.id ?? 'minecraft:overworld');
  const [x, setX] = useState('0');
  const [y, setY] = useState('64');
  const [z, setZ] = useState('0');
  const [error, setError] = useState<string | null>(null);

  const submit = (mode: 'map' | '3d') => {
    const nx = Number(x);
    const ny = Number(y);
    const nz = Number(z);
    if (![nx, ny, nz].every(Number.isFinite)) {
      setError('坐标必须是数字');
      return;
    }
    onJump({ dim, x: Math.round(nx), y: Math.round(ny), z: Math.round(nz), mode });
    onClose();
  };

  return (
    <Modal
      title="跳转坐标"
      subtitle="选维度 + 填坐标；地图会自动切到对应的 r.X.Z.mca"
      onClose={onClose}
      width={560}
      footer={
        <>
          <span className="hint" style={{ marginRight: 'auto' }}>
            {error ?? 'Y 只对 3D 定位生效'}
          </span>
          <button onClick={() => submit('map')}>地图定位</button>
          <button className="primary" onClick={() => submit('3d')}>
            3D 定位
          </button>
        </>
      }
    >
      <div className="two-col">
        <div className="field">
          <label>维度</label>
          <select value={dim} onChange={(e) => setDim(e.target.value)}>
            {dims.map((d) => (
              <option key={d.id} value={d.id}>
                {d.label || d.id}
              </option>
            ))}
          </select>
        </div>
        <div className="field">
          <label>X</label>
          <input value={x} onChange={(e) => setX(e.target.value)} inputMode="numeric" />
        </div>
      </div>
      <div className="two-col">
        <div className="field">
          <label>Y（3D 用）</label>
          <input value={y} onChange={(e) => setY(e.target.value)} inputMode="numeric" />
        </div>
        <div className="field">
          <label>Z</label>
          <input value={z} onChange={(e) => setZ(e.target.value)} inputMode="numeric" />
        </div>
      </div>
      <div className="hint mono">
        对应 region：r.{Math.floor((Number(x) || 0) / 512)}.{Math.floor((Number(z) || 0) / 512)}.mca
      </div>
    </Modal>
  );
}
