/** 物品选择器：搜索内容包目录（3.4 万物品），点击填入槽位。 */
import { useEffect, useMemo, useRef, useState } from 'react';
import { api } from '../api';
import type { CatalogItem } from '../types';
import { Modal } from './Modal';
import { ItemIcon } from './ItemIcon';

export function ItemPicker({
  slot,
  format,
  onPick,
  onClose,
}: {
  slot: number;
  format: 'legacy' | 'components';
  onPick: (item: CatalogItem, count: number) => void;
  onClose: () => void;
}) {
  const [query, setQuery] = useState('');
  const [items, setItems] = useState<CatalogItem[]>([]);
  const [total, setTotal] = useState(0);
  const [count, setCount] = useState(1);
  const [loading, setLoading] = useState(false);
  const [picked, setPicked] = useState<CatalogItem | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    inputRef.current?.focus();
  }, []);

  useEffect(() => {
    let alive = true;
    setLoading(true);
    const timer = setTimeout(() => {
      api
        .catalogSearch(query, 120)
        .then((r) => {
          if (!alive) return;
          setItems(r.items);
          setTotal(r.total);
        })
        .catch(() => {
          if (alive) setItems([]);
        })
        .finally(() => alive && setLoading(false));
    }, 120);
    return () => {
      alive = false;
      clearTimeout(timer);
    };
  }, [query]);

  const chosen = picked ?? items[0];
  const maxCount = useMemo(() => (format === 'legacy' ? 127 : 99), [format]);

  return (
    <Modal
      title="选择物品"
      subtitle={`槽位 ${slot} · ${format === 'legacy' ? '1.20.1 物品格式' : '1.20.5+ 物品格式'}`}
      onClose={onClose}
      footer={
        <>
          <span className="hint" style={{ marginRight: 'auto' }}>
            {chosen ? `将放入 ${chosen.nameZh || chosen.name}` : '先在上面选一个物品'}
          </span>
          <label className="hint">
            数量
            <input
              type="number"
              min={1}
              max={maxCount}
              value={count}
              onChange={(e) => setCount(Math.max(1, Math.min(maxCount, Number(e.target.value) || 1)))}
              style={{ width: 70, marginLeft: 6 }}
            />
          </label>
          <button className="primary" disabled={!chosen} onClick={() => chosen && onPick(chosen, count)}>
            放入槽位
          </button>
        </>
      }
    >
      <div className="picker-search" style={{ padding: '0 0 10px' }}>
        <input
          ref={inputRef}
          type="text"
          placeholder="搜索物品：diamond / 钻石 / create:…"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          style={{ flex: 1 }}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && chosen) onPick(chosen, count);
            if (e.key === 'Escape') onClose();
          }}
        />
        <span className="hint" style={{ alignSelf: 'center' }}>
          {loading ? '搜索中…' : `${items.length} / ${total}`}
        </span>
      </div>
      <div className="picker-list">
        {items.map((it) => (
          <div
            key={it.id}
            className="picker-item"
            style={{ outline: picked?.id === it.id ? '1px solid #3f7ee0' : undefined }}
            onClick={() => setPicked(it)}
            onDoubleClick={() => onPick(it, count)}
          >
            <ItemIcon id={it.id} size={26} />
            <div className="meta">
              <div className="n">{it.nameZh || it.name}</div>
              <div className="i">{it.id}</div>
            </div>
          </div>
        ))}
        {items.length === 0 && !loading ? <div className="empty-state">没有匹配物品</div> : null}
      </div>
    </Modal>
  );
}
