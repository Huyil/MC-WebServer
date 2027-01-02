import type { OpenFluxWindow, FloatingWinState, UiPanels } from '../store/gameStore';

export interface PersistedMachineWindow {
  id: string;
  pos: { x: number; y: number; z: number };
  face?: string;
  x: number;
  y: number;
  zIndex: number;
}

export interface PersistedUiSession {
  version: 1;
  machines: PersistedMachineWindow[];
  flux: OpenFluxWindow[];
  ae2Window: FloatingWinState;
  ae2PatternAccessWindow: FloatingWinState;
  ae2CpuWindow: FloatingWinState;
  ae2CraftReqWindow: FloatingWinState;
  ae2CraftReqTarget: { itemId: string; defaultQty?: number } | null;
  teamsModalOpen: boolean;
  panels: Pick<UiPanels, 'workbenchDock' | 'jei'>;
}

const UI_SESSION_KEY = 'wmp_ui_session_v1';

function readAll(): Record<string, PersistedUiSession> {
  try {
    const parsed = JSON.parse(localStorage.getItem(UI_SESSION_KEY) || '{}');
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
  } catch {
    return {};
  }
}

export function loadUiSession(scope: string): PersistedUiSession | null {
  const saved = readAll()[scope];
  return saved && saved.version === 1 ? saved : null;
}

export function saveUiSession(scope: string, session: PersistedUiSession): void {
  try {
    const all = readAll();
    all[scope] = session;
    const trimmed = Object.entries(all).slice(-10);
    localStorage.setItem(UI_SESSION_KEY, JSON.stringify(Object.fromEntries(trimmed)));
  } catch {}
}
