/** dry-run 报告：写盘/导出前让用户看到「到底会改什么」。 */
import type { DryRunReport } from '../types';
import { Modal } from './Modal';
import { ItemIcon } from './ItemIcon';

function kb(n: number) {
  return n > 1024 * 1024 ? `${(n / 1024 / 1024).toFixed(1)} MiB` : `${(n / 1024).toFixed(0)} KiB`;
}

export function DryRunDialog({
  report,
  onClose,
  onExportRegion,
  onExportZip,
  onWriteBack,
  onUploadMcsm,
  busy,
  mcsmReady,
}: {
  report: DryRunReport;
  onClose: () => void;
  onExportRegion: (regionName: string) => void;
  onExportZip: () => void;
  onWriteBack: () => void;
  onUploadMcsm?: () => void;
  busy: boolean;
  mcsmReady: boolean;
}) {
  const singleRegion = report.regions.length === 1 ? report.regions[0] : null;
  const bytesDelta = report.totals.bytesAfter - report.totals.bytesBefore;
  return (
    <Modal
      title="Dry-run：将要写入的改动"
      subtitle={`revision ${report.revision} · 不会自动写盘，只有点下面的按钮才会生效`}
      onClose={onClose}
      width={1000}
      footer={
        <>
          <span className="hint" style={{ marginRight: 'auto' }}>
            {report.readOnly ? '当前来源只读（zip）：只能导出' : '写回前会自动生成 .bak 并回读校验'}
          </span>
          {singleRegion ? (
            <button onClick={() => onExportRegion(singleRegion.regionName)} disabled={busy}>
              导出该 region
            </button>
          ) : null}
          <button onClick={onExportZip} disabled={busy || report.changedChunks === 0}>
            导出修改过的 region zip
          </button>
          {mcsmReady && onUploadMcsm ? (
            <button onClick={onUploadMcsm} disabled={busy || report.changedChunks === 0}>
              备份并上传到 MCSM
            </button>
          ) : null}
          <button className="primary" onClick={onWriteBack} disabled={busy || report.readOnly || report.changedChunks === 0}>
            写回本地（备份 + 校验）
          </button>
        </>
      }
    >
      <div className="stat-grid">
        <Stat k="脏 chunk" v={report.dirtyChunks} />
        <Stat k="实际改动 chunk" v={report.totals.chunkCount} />
        <Stat k="涉及 region" v={report.totals.regionCount} />
        <Stat k="新增物品" v={report.totals.added} />
        <Stat k="删除物品" v={report.totals.removed} />
        <Stat k="修改物品" v={report.totals.modified} />
        <Stat k="体积变化" v={`${bytesDelta >= 0 ? '+' : ''}${kb(bytesDelta)}`} />
      </div>

      {report.warnings.length ? (
        <ul className="warn-list">
          {report.warnings.map((w, i) => (
            <li key={i}>{w}</li>
          ))}
        </ul>
      ) : null}

      {report.containers.length ? (
        <>
          <h3 style={{ fontSize: 13, margin: '14px 0 6px' }}>容器改动</h3>
          <table className="diff">
            <tbody>
              {report.containers.map((c) => (
                <ContainerDiff key={c.key} container={c} />
              ))}
            </tbody>
          </table>
        </>
      ) : (
        <div className="empty-state">没有实际改动</div>
      )}

      {report.regions.length ? (
        <>
          <h3 style={{ fontSize: 13, margin: '16px 0 6px' }}>region 体积</h3>
          <table className="diff">
            <tbody>
              {report.regions.map((r) => (
                <tr key={`${r.dim}|${r.regionName}`}>
                  <td className="slot">{r.dim.split(':').pop()}</td>
                  <td className="mono">
                    {r.regionName} · {kb(r.oldSize)} → {kb(r.newSize)}（{r.chunks.length} chunk）
                    {r.chunks.some((c) => c.appended) ? <span className="hint"> · 有 chunk 追加扇区</span> : null}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </>
      ) : null}
    </Modal>
  );
}

function Stat({ k, v }: { k: string; v: number | string }) {
  return (
    <div className="stat">
      <div className="k">{k}</div>
      <div className="v">{v}</div>
    </div>
  );
}

function ContainerDiff({
  container,
}: {
  container: { key: string; label: string; pos: [number, number, number]; dim: string; changes: { slot: number; from: { id: string; count: number } | null; to: { id: string; count: number } | null }[] };
}) {
  return (
    <>
      <tr>
        <td colSpan={3} style={{ paddingTop: 8, color: 'var(--text)' }}>
          <b>{container.label}</b> <span className="hint mono">{container.dim} · {container.pos.join(',')}</span>
        </td>
      </tr>
      {container.changes.map((ch) => (
        <tr key={ch.slot}>
          <td className="slot">#{ch.slot}</td>
          <td>
            {ch.from ? (
              <span className="from" style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
                <ItemIcon id={ch.from.id} size={14} /> {ch.from.id} ×{ch.from.count}
              </span>
            ) : (
              <span className="hint">（空）</span>
            )}
          </td>
          <td>
            {ch.to ? (
              <span className="to" style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
                <ItemIcon id={ch.to.id} size={14} /> {ch.to.id} ×{ch.to.count}
              </span>
            ) : (
              <span className="hint">（删除）</span>
            )}
          </td>
        </tr>
      ))}
    </>
  );
}
