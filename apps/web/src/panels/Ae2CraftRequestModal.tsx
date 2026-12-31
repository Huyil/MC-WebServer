import { useEffect, useState } from 'react';
import type { AeCraftPlan } from '@wmp/protocol';
import { useGameStore } from '../store/gameStore';
import { getLocalizedNameFromMap } from '../lib/i18n';
import { FloatingWindow } from '../components/FloatingWindow';
import { ItemBadge, formatCount } from '../components/ItemBadge';

export function Ae2CraftRequestModal() {
  const win = useGameStore((s) => s.ae2CraftReqWindow);
  const target = useGameStore((s) => s.ae2CraftReqTarget);
  const itemMap = useGameStore((s) => s.itemMap);
  const aeCraftPlan = useGameStore((s) => s.aeCraftPlan);
  const aeCraftSubmit = useGameStore((s) => s.aeCraftSubmit);
  const closeCraftReq = useGameStore((s) => s.closeAe2CraftReq);

  const [qty, setQty] = useState(4);
  const [plan, setPlan] = useState<AeCraftPlan | null>(null);
  const [planning, setPlanning] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  useEffect(() => {
    if (!win.open || !target) return;
    setQty(target.defaultQty ?? 4);
  }, [win.open, target?.itemId, target?.defaultQty]);

  useEffect(() => {
    if (!win.open || !target) return;
    let cancelled = false;
    const timer = window.setTimeout(() => {
      setPlanning(true);
      setErr(null);
      aeCraftPlan(target.itemId, Math.max(1, qty))
        .then((next) => {
          if (!cancelled) setPlan(next);
        })
        .catch((e) => {
          if (!cancelled) setErr(e instanceof Error ? e.message : String(e));
        })
        .finally(() => {
          if (!cancelled) setPlanning(false);
        });
    }, 120);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [win.open, target, qty, aeCraftPlan]);

  if (!win.open || !target) return null;

  return (
    <FloatingWindow
      windowId="ae2-craft-req"
      x={win.x}
      y={win.y}
      zIndex={win.zIndex}
      width={380}
      className="ae2-craft-req-win"
      onClose={closeCraftReq}
      title={
        <span style={{ display: 'inline-flex', alignItems: 'center', gap: 7 }}>
          <ItemBadge id={target.itemId} size={20} disableTooltip />
          <span>合成请求 · {getLocalizedNameFromMap(target.itemId, itemMap)}</span>
        </span>
      }
      subtitle="独立浮窗 · 调整数量保持高度稳定，无抖动"
    >
      <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
        <div className="plan-qty-row">
          {[1, 4, 16, 64, 256].map((q) => (
            <button
              key={q}
              className={`mini-btn ${qty === q ? 'accent' : ''}`}
              onClick={() => setQty(q)}
            >
              ×{q}
            </button>
          ))}
          <input
            type="number"
            min={1}
            max={100000}
            value={qty}
            className="qty-input"
            onChange={(e) => setQty(Math.max(1, Number(e.target.value) || 1))}
          />
        </div>

        {/* Fixed min-height body keeps previous plan dimmed while recalculating -> ZERO height jitter */}
        <div style={{ position: 'relative', minHeight: 220, display: 'flex', flexDirection: 'column', gap: 6 }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', fontSize: 12, minHeight: 20 }}>
            {plan ? (
              <span>
                所需内存：<b>{formatCount(plan.bytesRequired)} B</b> ·{' '}
                {plan.canSubmit ? (
                  <span className="text-ok">可启动</span>
                ) : (
                  <span className="text-err">缺 {plan.missing.length} 种</span>
                )}
              </span>
            ) : (
              <span className="panel-sub">正在准备合成计划…</span>
            )}
            {planning && (
              <span
                style={{
                  fontSize: 10.5,
                  padding: '1px 6px',
                  borderRadius: 999,
                  background: 'rgba(56, 189, 248, 0.2)',
                  color: '#7dd3fc',
                  border: '1px solid rgba(56, 189, 248, 0.45)',
                }}
              >
                计算中…
              </span>
            )}
          </div>

          {err && <div className="text-err" style={{ fontSize: 11.5 }}>{err}</div>}

          <div
            className="plan-steps"
            style={{
              height: 178,
              maxHeight: 178,
              overflowY: 'auto',
              opacity: planning ? 0.55 : 1,
              transition: 'opacity 140ms ease',
            }}
          >
            {plan && plan.steps.length > 0 ? (
              plan.steps.map((s) => (
                <div key={s.itemId} className={`plan-step ${s.missing > 0 ? 'missing' : ''}`}>
                  <ItemBadge id={s.itemId} size={18} />
                  <span className="plan-step-name">{getLocalizedNameFromMap(s.itemId, itemMap)}</span>
                  <span className="plan-step-nums">
                    {s.toCraft > 0 ? `合成 ${formatCount(s.toCraft)}` : `消耗 ${formatCount(s.needed)}`}
                    {s.missing > 0 ? ` (缺 ${formatCount(s.missing)})` : ''}
                  </span>
                </div>
              ))
            ) : !planning ? (
              <div className="empty-hint" style={{ paddingTop: 64 }}>无依赖步骤</div>
            ) : null}
          </div>
        </div>

        <button
          className="primary-btn"
          style={{ width: '100%' }}
          disabled={!plan?.canSubmit || planning}
          onClick={() => {
            if (!plan) return;
            void aeCraftSubmit(plan.planId, plan.itemId, plan.amount);
            closeCraftReq();
          }}
        >
          提交合成任务 ({qty}×)
        </button>
      </div>
    </FloatingWindow>
  );
}
