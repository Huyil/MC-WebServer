import { useEffect, useRef, useState } from 'react';
import type React from 'react';
import { hideItemTooltip } from '../components/ItemTooltip';

export const DRAG_MIME = 'application/x-wmp-item';

export interface DragItemPayload {
  source: 'inventory' | 'hotbar' | 'jei' | 'craft' | 'machine' | 'ae2';
  itemId: string;
  fromSlot?: number;
  slotIndex?: number;
  playerSlot?: number;
  machineId?: string;
  srcPos?: { x: number; y: number; z: number };
  ghost?: boolean;
}

export interface DropEventContext {
  clientX: number;
  clientY: number;
  shiftKey: boolean;
}

export type DropHandler = (payload: DragItemPayload, ctx: DropEventContext) => void;

export interface ItemDragSnapshot {
  activePayload: DragItemPayload | null;
  x: number;
  y: number;
  hoveredZone: string | null;
}

const dropHandlers = new Map<string, DropHandler>();
const subscribers = new Set<(snap: ItemDragSnapshot) => void>();

let currentSnapshot: ItemDragSnapshot = {
  activePayload: null,
  x: 0,
  y: 0,
  hoveredZone: null,
};

function emit() {
  for (const fn of subscribers) fn(currentSnapshot);
}

export function getItemDragSnapshot(): ItemDragSnapshot {
  return currentSnapshot;
}

export function useItemDragState(): ItemDragSnapshot {
  const [snap, setSnap] = useState<ItemDragSnapshot>(currentSnapshot);
  useEffect(() => {
    subscribers.add(setSnap);
    return () => {
      subscribers.delete(setSnap);
    };
  }, []);
  return snap;
}

export function registerDropZone(zoneId: string, handler: DropHandler): () => void {
  dropHandlers.set(zoneId, handler);
  return () => {
    if (dropHandlers.get(zoneId) === handler) {
      dropHandlers.delete(zoneId);
    }
  };
}

export function useDropZone(zoneId: string | null, handler: DropHandler): void {
  const handlerRef = useRef<DropHandler>(handler);
  handlerRef.current = handler;
  useEffect(() => {
    if (!zoneId) return;
    return registerDropZone(zoneId, (payload, ctx) => handlerRef.current(payload, ctx));
  }, [zoneId]);
}

export function writeHtml5Drag(e: React.DragEvent, payload: DragItemPayload): void {
  const json = JSON.stringify(payload);
  e.dataTransfer.setData(DRAG_MIME, json);
  e.dataTransfer.setData('text/plain', json);
  e.dataTransfer.effectAllowed = 'copyMove';
}

export function readHtml5Drag(e: React.DragEvent): DragItemPayload | null {
  const raw = e.dataTransfer.getData(DRAG_MIME) || e.dataTransfer.getData('text/plain');
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as DragItemPayload;
    if (parsed && typeof parsed.itemId === 'string' && parsed.itemId.length > 0) {
      return parsed;
    }
  } catch {
    const trimmed = raw.trim();
    if (trimmed.includes(':')) {
      return { source: 'jei', itemId: trimmed };
    }
  }
  return null;
}

function findDropZoneAt(x: number, y: number): string | null {
  if (typeof document === 'undefined') return null;
  const el = document.elementFromPoint(x, y) as HTMLElement | null;
  const zoneEl = el?.closest?.('[data-drop-zone]') as HTMLElement | null;
  return zoneEl?.getAttribute('data-drop-zone') ?? null;
}

let activeCleanup: (() => void) | null = null;

/**
 * Starts a unified, browser-independent, CSS-zoom-independent pointer drag session.
 * Does NOT call preventDefault on pointerdown so normal clicks work unchanged.
 * Once pointer moves > 5px, a floating drag ghost follows the cursor and releasing
 * over any `[data-drop-zone]` element invokes its registered drop handler while
 * suppressing the trailing click event.
 */
export function beginItemPointerDrag(e: React.PointerEvent, payload: DragItemPayload): void {
  if (e.button !== 0 || !payload.itemId) return;
  if (activeCleanup) {
    activeCleanup();
    activeCleanup = null;
  }

  const startX = e.clientX;
  const startY = e.clientY;
  const pointerId = e.pointerId;
  let dragging = false;

  const onMove = (ev: PointerEvent) => {
    if (ev.pointerId !== pointerId) return;
    if (!dragging) {
      if (Math.hypot(ev.clientX - startX, ev.clientY - startY) <= 5) return;
      dragging = true;
      hideItemTooltip();
      document.body.classList.add('is-item-dragging');
    }
    const zone = findDropZoneAt(ev.clientX, ev.clientY);
    currentSnapshot = {
      activePayload: payload,
      x: ev.clientX,
      y: ev.clientY,
      hoveredZone: zone,
    };
    emit();
  };

  const finish = (ev: PointerEvent, allowDrop: boolean) => {
    if (ev.pointerId !== pointerId) return;
    cleanup();
    if (!dragging) return;

    // Suppress the synthetic click that follows pointerup after a drag
    const suppressClick = (ce: MouseEvent) => {
      ce.preventDefault();
      ce.stopPropagation();
    };
    window.addEventListener('click', suppressClick, { capture: true, once: true });
    window.setTimeout(() => {
      window.removeEventListener('click', suppressClick, { capture: true });
    }, 150);

    if (allowDrop) {
      const zone = findDropZoneAt(ev.clientX, ev.clientY);
      if (zone) {
        const handler = dropHandlers.get(zone);
        if (handler) {
          handler(payload, {
            clientX: ev.clientX,
            clientY: ev.clientY,
            shiftKey: ev.shiftKey,
          });
        }
      }
    }
  };

  const onUp = (ev: PointerEvent) => finish(ev, true);
  const onCancel = (ev: PointerEvent) => finish(ev, false);

  const onKeyDown = (ev: KeyboardEvent) => {
    if (ev.key === 'Escape') {
      // Cancel the drag without letting the same Escape close the underlying window/panel.
      ev.preventDefault();
      ev.stopPropagation();
      cleanup();
    }
  };

  const cleanup = () => {
    window.removeEventListener('pointermove', onMove, true);
    window.removeEventListener('pointerup', onUp, true);
    window.removeEventListener('pointercancel', onCancel, true);
    window.removeEventListener('keydown', onKeyDown, true);
    document.body.classList.remove('is-item-dragging');
    if (currentSnapshot.activePayload !== null) {
      currentSnapshot = { activePayload: null, x: 0, y: 0, hoveredZone: null };
      emit();
    }
    if (activeCleanup === cleanup) {
      activeCleanup = null;
    }
  };

  activeCleanup = cleanup;
  window.addEventListener('pointermove', onMove, true);
  window.addEventListener('pointerup', onUp, true);
  window.addEventListener('pointercancel', onCancel, true);
  window.addEventListener('keydown', onKeyDown, true);
}
