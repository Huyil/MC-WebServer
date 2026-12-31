import type React from 'react';

export function FluxWebSwitch({
  checked,
  onChange,
  accent,
  size = 1,
  style,
  ariaLabel,
}: {
  checked: boolean;
  onChange: () => void;
  accent: string;
  /** 1 = 32×16px; the vanilla GUI passes scale/2 to keep the 16×8 logical footprint. */
  size?: number;
  style?: React.CSSProperties;
  ariaLabel?: string;
}) {
  const width = 32 * size;
  const height = 16 * size;
  const thumb = 12 * size;
  const margin = 2 * size;
  return (
    <button
      type="button"
      aria-label={ariaLabel}
      aria-pressed={checked}
      onClick={onChange}
      style={{
        position: 'relative',
        display: 'inline-block',
        width,
        height,
        padding: 0,
        border: 'none',
        background: 'transparent',
        cursor: 'pointer',
        flexShrink: 0,
        outline: 'none',
        ...style,
      }}
    >
      <span
        style={{
          position: 'absolute',
          inset: 0,
          borderRadius: height / 2,
          background: checked ? accent : 'rgba(148,163,184,0.32)',
          boxShadow: 'inset 0 0 0 1px rgba(255,255,255,0.16)',
          transition: 'background 0.15s ease',
        }}
      />
      <span
        style={{
          position: 'absolute',
          top: margin,
          left: checked ? width - thumb - margin : margin,
          width: thumb,
          height: thumb,
          borderRadius: '50%',
          background: '#ffffff',
          boxShadow: '0 1px 3px rgba(0,0,0,0.5)',
          transition: 'left 0.15s ease',
        }}
      />
    </button>
  );
}
