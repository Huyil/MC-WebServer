export type MobileTouchMode = 'observe' | 'rotate' | 'pan' | 'break' | 'ultimine' | 'place';

export interface MobileTouchButtonDef {
  mode: MobileTouchMode;
  label: string;
  hint: string;
}

// Mobile-only left-hand pad. Order is top-to-bottom on phones.
export const MOBILE_TOUCH_BUTTONS: readonly MobileTouchButtonDef[] = [
  { mode: 'place', label: '放置', hint: '按住后用右手点按放置一次；长按后拖动可调整放置方向' },
  { mode: 'break', label: '破坏', hint: '按住后用右手按住方块持续破坏；滑动手指可切换目标方块' },
  { mode: 'ultimine', label: '连锁破坏', hint: '按住后用右手按住方块触发连锁采集；滑动手指可切换目标方块' },
  { mode: 'rotate', label: '旋转', hint: '按住后用右手滑动旋转视角' },
  { mode: 'pan', label: '平移', hint: '按住后用右手滑动平移视角' },
];

export const MOBILE_TOUCH_HINTS: Record<MobileTouchMode | 'default', string> = {
  default: '点按使用/放置 · 长按破坏 · 单指拖动转视角',
  observe: '观察 · 仅使用 · 滑动转视角',
  rotate: '旋转 · 滑动转视角',
  pan: '平移 · 滑动移动视角',
  break: '破坏 · 手指按住方块 · 滑动切换目标',
  ultimine: '连锁破坏 · 手指按住方块 · 滑动切换目标',
  place: '放置 · 点按一次 · 长按拖动调方向',
};

export interface MobileTouchControlBridge {
  press: (mode: MobileTouchMode) => void;
  release: (mode: MobileTouchMode) => void;
  setObserveLatched: (latched: boolean) => void;
}

export type UiModePreference = 'auto' | 'mobile' | 'desktop';

const UI_MODE_PREF_KEY = 'wmp_ui_mode_v1';

export function getUiModePreference(): UiModePreference {
  try {
    const raw = window.localStorage.getItem(UI_MODE_PREF_KEY);
    if (raw === 'mobile' || raw === 'desktop') return raw;
  } catch {}
  return 'auto';
}

export function setUiModePreference(mode: UiModePreference): void {
  try {
    if (mode === 'auto') window.localStorage.removeItem(UI_MODE_PREF_KEY);
    else window.localStorage.setItem(UI_MODE_PREF_KEY, mode);
  } catch {}
}

export function isMobileBrowser(): boolean {
  if (typeof window === 'undefined' || typeof navigator === 'undefined') return false;
  try {
    const forced = new URLSearchParams(window.location.search).get('touch');
    if (forced === '1') return true;
    if (forced === '0') return false;
  } catch {}
  const pref = getUiModePreference();
  if (pref === 'mobile') return true;
  if (pref === 'desktop') return false;

  const ua = navigator.userAgent || '';
  const uaMobile = /Android|iPhone|iPad|iPod|Mobile|HarmonyOS|OpenHarmony|Windows Phone|BlackBerry|Opera Mini|IEMobile/i.test(ua);
  const uaDataMobile = (navigator as Navigator & { userAgentData?: { mobile?: boolean } }).userAgentData?.mobile === true;
  const maxTouchPoints = navigator.maxTouchPoints ?? 0;
  const coarse = typeof window.matchMedia === 'function' && window.matchMedia('(pointer: coarse)').matches;
  const noHover = typeof window.matchMedia === 'function' && window.matchMedia('(hover: none)').matches;
  return uaMobile || uaDataMobile || (maxTouchPoints > 0 && coarse && noHover);
}
