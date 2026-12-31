/**
 * NBT 类型树编辑器（对标 `/ftblibrary nbtedit` 的 Web 版，并补齐它的缺口）。
 *
 * 与 FTB 原版的关键差异：
 *  - 撤销/重做（草稿级，见 NbtTreePanel）；
 *  - 复制/粘贴子树（SNBT 互通）；
 *  - 类型转换（带可转换性判断）、LongArray 完整支持、long 用十进制字符串保精度；
 *  - 保护字段（坐标 / id / Pos）以「🔒 只读行」呈现而不是偷偷删掉；
 *  - 删除 id/Items/Count 这类危险字段要二次确认；
 *  - 输入整串解析（不在逐字符阶段吞掉 `1e`、`0x` 这类中间态）。
 *
 * 树只通过一个 `onUpdate(path, fn)` 更新；路径段对 compound 是键名、对 list 是下标。
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { api } from '../../api';
import { ItemIcon, useAtlas } from '../ItemIcon';
import type { JTag, JTagType } from './jtag';
import {
  ALL_TYPES,
  SCALAR_TYPES,
  TYPE_COLOR,
  TYPE_LABEL,
  addChild,
  childCount,
  countNodes,
  convertListElement,
  convertTag,
  defaultTag,
  deleteChild,
  formatArray,
  formatScalar,
  isContainer,
  parseArrayInput,
  parseScalar,
  renameKey,
  toSnbtJ,
  updateAt,
} from './ops';

type Path = (string | number)[];

const DANGEROUS_KEYS = new Set(['id', 'Items', 'Count', 'count', 'Slot', 'slot', 'components', 'tag']);
/** 单个容器一次最多渲染的子行数（防止异常数据把 DOM 撑爆）。 */
const MAX_VISIBLE_CHILDREN = 400;

export function NbtTreeEditor({
  value,
  onChange,
  label = '根',
  readOnly = false,
  lockedKeys = [],
  maxHeight = 420,
  showSearch = true,
}: {
  value: JTag;
  onChange: (next: JTag) => void;
  label?: string;
  readOnly?: boolean;
  /** 顶层只读字段（坐标 / id / Pos）：显示但不可编辑 */
  lockedKeys?: string[];
  maxHeight?: number;
  showSearch?: boolean;
}) {
  const [expanded, setExpanded] = useState<Set<string>>(() => new Set(['']));
  const [query, setQuery] = useState('');
  const [newKey, setNewKey] = useState<Record<string, string>>({});
  const [selectedPath, setSelectedPath] = useState<Path | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const searchRef = useRef<HTMLInputElement>(null);

  const flash = useCallback((text: string, ms = 2500) => {
    setNotice(text);
    setTimeout(() => setNotice((prev) => (prev === text ? null : prev)), ms);
  }, []);

  const toggle = useCallback((key: string) => {
    setExpanded((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  }, []);

  const onUpdate = useCallback(
    (path: Path, fn: (node: JTag) => JTag) => {
      onChange(updateAt(value, path, fn));
    },
    [value, onChange],
  );

  const selectedNode = selectedPath ? getNodeAt(value, selectedPath) : undefined;
  const selectedIsLocked = !!selectedPath && isLockedPath(selectedPath, lockedKeys);

  const copySelected = useCallback(async () => {
    if (!selectedPath || !selectedNode) return;
    const text = toSnbtJ(selectedNode);
    try {
      await navigator.clipboard.writeText(text);
      flash('已复制选中节点（SNBT）');
    } catch {
      window.prompt('剪贴板不可用，请手动复制：', text);
    }
  }, [selectedPath, selectedNode, flash]);

  const pasteInto = useCallback(async () => {
    if (!selectedPath || !selectedNode || readOnly || selectedIsLocked) return;
    const text = window.prompt('粘贴 SNBT（作为子项加入 compound，或替换当前节点）：', '');
    if (!text || !text.trim()) return;
    try {
      const res = await api.parseSnbt(text);
      const parsed = res.tree as JTag;
      onUpdate(selectedPath, (node) =>
        node.t === 'compound' ? addChild(node, uniqueKey(node, 'pasted'), parsed) : parsed,
      );
      flash('已粘贴');
    } catch (err) {
      flash(`粘贴失败：${(err as Error).message}`, 6000);
    }
  }, [selectedPath, selectedNode, readOnly, selectedIsLocked, onUpdate, flash]);

  const deleteSelected = useCallback(() => {
    if (!selectedPath || selectedPath.length === 0 || readOnly || selectedIsLocked) return;
    const key = String(selectedPath[selectedPath.length - 1]);
    if (DANGEROUS_KEYS.has(key)) {
      const ok = window.confirm(
        `确定删除字段「${key}」？\n\n这会直接影响游戏识别（删掉 Items 等于清空容器，删掉 Count 物品会失效）。`,
      );
      if (!ok) return;
    }
    const parentPath = selectedPath.slice(0, -1);
    onUpdate(parentPath, (parent) => deleteChild(parent, selectedPath[selectedPath.length - 1]));
    setSelectedPath(parentPath.length ? parentPath : null);
  }, [selectedPath, readOnly, selectedIsLocked, onUpdate]);

  const expandAll = () => {
    const all = new Set<string>();
    const walk = (node: JTag, path: Path) => {
      if (!isContainer(node)) return;
      all.add(pathKey(path));
      if (node.t === 'compound') for (const [k, v] of node.v) walk(v, [...path, k]);
      if (node.t === 'list') node.v.forEach((v, i) => walk(v, [...path, i]));
    };
    walk(value, []);
    setExpanded(all);
  };

  const onKeyDown = (e: React.KeyboardEvent) => {
    const target = e.target as HTMLElement;
    const inField = /^(INPUT|TEXTAREA|SELECT)$/.test(target.tagName);
    const mod = e.ctrlKey || e.metaKey;
    if (e.key === 'Escape') {
      if (inField) return;
      setSelectedPath(null);
      return;
    }
    if (inField) return;
    if (mod && e.key.toLowerCase() === 'c') {
      e.preventDefault();
      void copySelected();
      return;
    }
    if (mod && e.key.toLowerCase() === 'v') {
      e.preventDefault();
      void pasteInto();
      return;
    }
    if (mod && e.key.toLowerCase() === 'f') {
      e.preventDefault();
      searchRef.current?.focus();
      return;
    }
    if (e.key === 'Delete' || e.key === 'Backspace') {
      e.preventDefault();
      deleteSelected();
      return;
    }
    if (e.key === ' ') {
      e.preventDefault();
      if (selectedPath) toggle(pathKey(selectedPath));
      return;
    }
  };

  const total = useMemo(() => countNodes(value), [value]);
  const lowerQuery = query.trim().toLowerCase();
  const matches = useCallback(
    (node: JTag, key: string): boolean => {
      if (!lowerQuery) return true;
      if (key.toLowerCase().includes(lowerQuery)) return true;
      if (!isContainer(node) && formatScalar(node).toLowerCase().includes(lowerQuery)) return true;
      if (node.t === 'compound') return node.v.some(([k, v]) => matches(v, k));
      if (node.t === 'list') return node.v.some((v, i) => matches(v, String(i)));
      return false;
    },
    [lowerQuery],
  );

  return (
    <div className="nbt-tree" tabIndex={0} onKeyDown={onKeyDown} style={{ outline: 'none' }}>
      <div className="nbt-toolbar">
        {showSearch ? (
          <input
            ref={searchRef}
            type="text"
            placeholder="过滤键名 / 值… (Ctrl+F)"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            className="nbt-search"
          />
        ) : null}
        <button className="tiny" onClick={expandAll}>
          展开全部
        </button>
        <button className="tiny" onClick={() => setExpanded(new Set(['']))}>
          折叠
        </button>
        <span style={{ width: 1, height: 14, background: 'var(--line)' }} />
        <button className="tiny" disabled={!selectedPath} onClick={() => void copySelected()} title="复制选中节点为 SNBT (Ctrl+C)">
          复制
        </button>
        <button
          className="tiny"
          disabled={!selectedPath || readOnly || selectedIsLocked}
          onClick={() => void pasteInto()}
          title="从 SNBT 粘贴为子项或替换 (Ctrl+V)"
        >
          粘贴
        </button>
        <button
          className="tiny danger"
          disabled={!selectedPath || readOnly || selectedIsLocked}
          onClick={deleteSelected}
          title="删除选中节点 (Delete)"
        >
          删除
        </button>
        <span className="hint" style={{ marginLeft: 'auto' }}>
          {notice ?? `${TYPE_LABEL[value.t]} · ${total} 节点`}
        </span>
      </div>
      <div className="nbt-body" style={{ maxHeight }}>
        <Row
          node={value}
          label={label}
          path={[]}
          depth={0}
          expanded={expanded}
          toggle={toggle}
          onUpdate={onUpdate}
          canDelete={false}
          matches={matches}
          readOnly={readOnly}
          lockedKeys={lockedKeys}
          newKey={newKey}
          setNewKey={setNewKey}
          selectedPath={selectedPath}
          onSelect={setSelectedPath}
        />
      </div>
    </div>
  );
}

const NAMESPACED_ID_RE = /^[a-z0-9_.-]+:[a-z0-9_./-]+$/;

/** 若一个 compound 像物品堆栈（含 namespaced `id` 字段），提取其物品 id 与数量，用于在 NBT 树上渲染图标。 */
function compoundItemHint(node: JTag): { id: string; count?: number } | null {
  if (node.t !== 'compound') return null;
  let id: string | null = null;
  let count: number | undefined;
  for (const [k, v] of node.v) {
    if (k === 'id' && v.t === 'string' && NAMESPACED_ID_RE.test(v.v)) {
      id = v.v;
    } else if ((k === 'Count' || k === 'count') && (v.t === 'byte' || v.t === 'short' || v.t === 'int')) {
      count = Number(v.v);
    }
  }
  return id ? { id, count } : null;
}

function Row({
  node,
  label,
  path,
  depth,
  expanded,
  toggle,
  onUpdate,
  canDelete,
  matches,
  readOnly,
  lockedKeys,
  newKey,
  setNewKey,
  selectedPath,
  onSelect,
}: {
  node: JTag;
  label: string;
  path: Path;
  depth: number;
  expanded: Set<string>;
  toggle: (key: string) => void;
  onUpdate: (path: Path, fn: (node: JTag) => JTag) => void;
  canDelete: boolean;
  matches: (node: JTag, key: string) => boolean;
  readOnly: boolean;
  lockedKeys: string[];
  newKey: Record<string, string>;
  setNewKey: (fn: (prev: Record<string, string>) => Record<string, string>) => void;
  selectedPath: Path | null;
  onSelect: (path: Path) => void;
}) {
  const pkey = pathKey(path);
  const isOpen = isContainer(node) && expanded.has(pkey);
  const selected = selectedPath ? pathKey(selectedPath) === pkey : false;
  const locked = depth === 1 && lockedKeys.includes(String(path[path.length - 1]));
  const disabled = readOnly || locked;
  const n = childCount(node);
  const parentPath = path.slice(0, -1);
  const selfKey = path[path.length - 1];
  const itemHint = node.t === 'compound' ? compoundItemHint(node) : null;

  const setValue = (next: JTag) => onUpdate(path, () => next);

  const children: { key: string | number; label: string; node: JTag }[] = [];
  if (node.t === 'compound') {
    for (const [k, v] of node.v) if (matches(v, k)) children.push({ key: k, label: k, node: v });
  } else if (node.t === 'list') {
    node.v.forEach((v, i) => {
      if (matches(v, String(i))) children.push({ key: i, label: String(i), node: v });
    });
  }
  const hidden = Math.max(0, children.length - MAX_VISIBLE_CHILDREN);
  const visible = hidden ? children.slice(0, MAX_VISIBLE_CHILDREN) : children;

  const changeType = (target: JTagType) => {
    if (target === node.t) return;
    const converted = convertTag(node, target);
    if (converted) setValue(converted);
  };

  const addElement = () => {
    if (node.t === 'compound') {
      // 弹窗输入键名（FTB 也是这个交互）：比在行内长期放一个输入框更省空间
      const suggested = `field_${node.v.length}`;
      const key = (window.prompt('新字段名：', suggested) ?? '').trim();
      if (!key) return;
      if (node.v.some(([k]) => k === key)) {
        window.alert(`字段「${key}」已存在`);
        return;
      }
      setValue(addChild(node, key, defaultTag('int')));
      toggle(pkey);
    } else if (node.t === 'list') {
      setValue(addChild(node, '', defaultTag(node.e)));
      toggle(pkey);
    }
  };

  return (
    <div className="nbt-node">
      <div
        className={`nbt-row ${depth === 0 ? 'root' : ''} ${selected ? 'selected' : ''} ${locked ? 'locked' : ''}`}
        style={{ paddingLeft: depth * 16 }}
        data-key={typeof selfKey === 'number' ? `#${selfKey}` : String(selfKey ?? 'root')}
        data-type={node.t}
        data-locked={locked ? '1' : undefined}
        onMouseDown={() => onSelect(path)}
      >
        {isContainer(node) ? (
          <button className="nbt-arrow" onClick={() => toggle(pkey)} title={isOpen ? '折叠' : '展开'}>
            {isOpen ? '▾' : '▸'}
          </button>
        ) : (
          <span className="nbt-arrow ghost" />
        )}

        {canDelete && typeof selfKey === 'number' ? (
          <span className="nbt-key static">#{selfKey}</span>
        ) : canDelete ? (
          <input
            className="nbt-key"
            defaultValue={label}
            key={`k:${pkey}:${label}`}
            disabled={disabled}
            onBlur={(e) => {
              const v = e.target.value.trim();
              if (!v || v === label) {
                e.target.value = label;
                return;
              }
              onUpdate(parentPath, (parent) => renameKey(parent, label, v));
            }}
            onKeyDown={(e) => {
              if (e.key === 'Enter' || e.key === 'Escape') (e.target as HTMLInputElement).blur();
            }}
          />
        ) : (
          <span className="nbt-key static">{label}</span>
        )}

        <select
          className="nbt-type"
          style={{ color: TYPE_COLOR[node.t], borderColor: `${TYPE_COLOR[node.t]}55` }}
          value={node.t}
          disabled={disabled}
          onChange={(e) => changeType(e.target.value as JTagType)}
          title="切换类型（会尝试转换现有值）"
        >
          {ALL_TYPES.map((t) => (
            <option key={t} value={t} disabled={!convertible(node.t, t)}>
              {TYPE_LABEL[t]}
            </option>
          ))}
        </select>

        {node.t === 'list' ? (
          <span className="nbt-value">
            <span className="hint">元素</span>
            <select
              className="nbt-type narrow"
              value={node.e}
              disabled={disabled}
              onChange={(e) => {
                const next = convertListElement(node, e.target.value as JTagType);
                if (next) setValue(next);
              }}
            >
              {ALL_TYPES.map((t) => (
                <option key={t} value={t} disabled={t === 'list'}>
                  {TYPE_LABEL[t]}
                </option>
              ))}
            </select>
            <span className="hint">{n} 项</span>
          </span>
        ) : node.t === 'compound' ? (
          <span className="nbt-value hint nbt-compound-summary">
            {itemHint ? (
              <span className="nbt-item-chip" title={`${itemHint.id}${itemHint.count !== undefined ? ` ×${itemHint.count}` : ''}`}>
                <ItemIcon id={itemHint.id} size={16} />
                <span className="mono">{itemHint.id}</span>
                {itemHint.count !== undefined ? <b>×{itemHint.count}</b> : null}
              </span>
            ) : null}
            <span>{n} 项</span>
          </span>
        ) : node.t === 'string' ? (
          <StringEditor node={node} fieldKey={String(selfKey ?? label)} disabled={disabled} onChange={setValue} />
        ) : node.t === 'byteArray' || node.t === 'intArray' || node.t === 'longArray' ? (
          <ArrayEditor node={node} disabled={disabled} onChange={setValue} />
        ) : (
          <ScalarEditor node={node} disabled={disabled} onChange={setValue} />
        )}

        <span className="nbt-actions">
          {locked ? (
            <span className="nbt-lock" title="只读字段：坐标 / id / Pos 由服务端固定，改了会让区块或实体失效">
              只读
            </span>
          ) : null}
          {!disabled && node.t === 'compound' ? (
            <button className="tiny" onClick={addElement} title="添加字段（弹窗输入键名）">
              ＋
            </button>
          ) : null}
          {!disabled && node.t === 'list' ? (
            <button className="tiny" onClick={addElement} title={`添加 ${TYPE_LABEL[node.e]} 元素`}>
              ＋
            </button>
          ) : null}
          {canDelete && !disabled ? (
            <button
              className="tiny danger"
              onClick={() => {
                const key = String(selfKey);
                if (DANGEROUS_KEYS.has(key)) {
                  const ok = window.confirm(
                    `确定删除字段「${key}」？\n\n这会影响游戏对物品/容器的识别（例如删掉 Items 等于清空容器，删掉 Count 物品会失效）。`,
                  );
                  if (!ok) return;
                }
                onUpdate(parentPath, (parent) => deleteChild(parent, selfKey));
              }}
              title="删除该节点 (Delete)"
            >
              🗑
            </button>
          ) : null}
        </span>
      </div>

      {isOpen
        ? visible.map((c) => (
            <Row
              key={`${pkey}/${String(c.key)}`}
              node={c.node}
              label={c.label}
              path={[...path, c.key]}
              depth={depth + 1}
              expanded={expanded}
              toggle={toggle}
              onUpdate={onUpdate}
              canDelete
              matches={matches}
              readOnly={readOnly}
              lockedKeys={lockedKeys}
              newKey={newKey}
              setNewKey={setNewKey}
              selectedPath={selectedPath}
              onSelect={onSelect}
            />
          ))
        : null}
      {isOpen && hidden ? (
        <div className="nbt-more" style={{ paddingLeft: depth * 16 + 24 }}>
          还有 {hidden} 项未渲染（用过滤缩小范围）
        </div>
      ) : null}
    </div>
  );
}

function pathKey(path: Path): string {
  return path.map((p) => (typeof p === 'number' ? `#${p}` : p)).join('\u0000');
}

function isLockedPath(path: Path, lockedKeys: string[]): boolean {
  return path.length === 1 && lockedKeys.includes(String(path[0]));
}

function convertible(from: JTagType, to: JTagType): boolean {
  if (from === to) return true;
  const scalar = (t: JTagType) => SCALAR_TYPES.includes(t);
  if (scalar(from) && scalar(to)) return true;
  if (from === 'list' && (to === 'byteArray' || to === 'intArray' || to === 'longArray')) return true;
  if ((from === 'byteArray' || from === 'intArray' || from === 'longArray') && to === 'list') return true;
  return false;
}

function ScalarEditor({ node, disabled, onChange }: { node: JTag; disabled: boolean; onChange: (n: JTag) => void }) {
  const [text, setText] = useState(() => formatScalar(node));
  const [error, setError] = useState<string | null>(null);
  const dirty = useRef(false);

  useEffect(() => {
    if (!dirty.current) {
      setText(formatScalar(node));
      setError(null);
    }
  }, [node]);

  const commit = () => {
    const { tag, error: err } = parseScalar(node.t, text);
    dirty.current = false;
    setError(err ?? null);
    if (!err || err.startsWith('已截断')) {
      setText(formatScalar(tag));
      if (formatScalar(tag) !== formatScalar(node)) onChange(tag);
    }
  };

  return (
    <span className="nbt-value">
      <input
        className={`nbt-scalar ${error ? 'bad' : ''}`}
        value={text}
        disabled={disabled}
        title={error ?? undefined}
        onChange={(e) => {
          dirty.current = true;
          setText(e.target.value);
        }}
        onBlur={commit}
        onKeyDown={(e) => {
          if (e.key === 'Enter') (e.target as HTMLInputElement).blur();
        }}
      />
      <span className="nbt-suffix">{suffixOf(node.t)}</span>
      {error ? <span className="nbt-error">{error}</span> : null}
    </span>
  );
}

function suffixOf(t: JTagType): string {
  switch (t) {
    case 'byte':
      return 'b';
    case 'short':
      return 's';
    case 'long':
      return 'L';
    case 'float':
      return 'f';
    case 'double':
      return 'd';
    default:
      return '';
  }
}

function StringEditor({
  node,
  fieldKey,
  disabled,
  onChange,
}: {
  node: JTag;
  fieldKey?: string;
  disabled: boolean;
  onChange: (n: JTag) => void;
}) {
  const [text, setText] = useState(node.t === 'string' ? node.v : '');
  const dirty = useRef(false);
  const atlas = useAtlas();
  useEffect(() => {
    if (!dirty.current) setText(node.t === 'string' ? node.v : '');
  }, [node]);
  const trimmed = text.trim();
  const showIcon =
    NAMESPACED_ID_RE.test(trimmed) &&
    (fieldKey === 'id' || fieldKey === 'item' || fieldKey === 'Item' || fieldKey === 'Name' || Boolean(atlas?.icons?.[trimmed]));
  return (
    <span className="nbt-value">
      {showIcon ? <ItemIcon id={trimmed} size={16} /> : null}
      <input
        className="nbt-string"
        value={text}
        disabled={disabled}
        onChange={(e) => {
          dirty.current = true;
          setText(e.target.value);
        }}
        onBlur={() => {
          dirty.current = false;
          if (text !== (node.t === 'string' ? node.v : '')) onChange({ t: 'string', v: text });
        }}
        onKeyDown={(e) => {
          if (e.key === 'Enter') (e.target as HTMLInputElement).blur();
        }}
      />
      <span className="nbt-suffix" />
    </span>
  );
}

function ArrayEditor({ node, disabled, onChange }: { node: JTag; disabled: boolean; onChange: (n: JTag) => void }) {
  const [text, setText] = useState(() => formatArray(node, 64));
  const [error, setError] = useState<string | null>(null);
  const dirty = useRef(false);

  useEffect(() => {
    if (!dirty.current) {
      setText(formatArray(node, 64));
      setError(null);
    }
  }, [node]);

  const commit = () => {
    const parsed = parseArrayInput(node.t, text);
    dirty.current = false;
    if (parsed.error) {
      setError(parsed.error);
      return;
    }
    setError(null);
    onChange({ t: node.t, v: parsed.value } as JTag);
  };

  return (
    <span className="nbt-value">
      <input
        className={`nbt-array ${error ? 'bad' : ''}`}
        value={text}
        disabled={disabled}
        title={error ?? '逗号分隔的整数列表'}
        onChange={(e) => {
          dirty.current = true;
          setText(e.target.value);
        }}
        onBlur={commit}
        onKeyDown={(e) => {
          if (e.key === 'Enter') (e.target as HTMLInputElement).blur();
        }}
      />
      <span className="nbt-suffix">×{childCount(node)}</span>
      {error ? <span className="nbt-error">{error}</span> : null}
    </span>
  );
}

function uniqueKey(node: JTag, base: string): string {
  if (node.t !== 'compound') return base;
  const keys = new Set(node.v.map(([k]) => k));
  if (!keys.has(base)) return base;
  for (let i = 2; i < 1000; i++) {
    const k = `${base}_${i}`;
    if (!keys.has(k)) return k;
  }
  return `${base}_${Date.now()}`;
}

function getNodeAt(root: JTag, path: Path): JTag | undefined {
  let node: JTag | undefined = root;
  for (const seg of path) {
    if (!node) return undefined;
    if (node.t === 'compound') node = node.v.find(([k]) => k === String(seg))?.[1];
    else if (node.t === 'list') node = node.v[Number(seg)];
    else return undefined;
  }
  return node;
}
