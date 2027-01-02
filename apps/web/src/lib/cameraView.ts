export const DEFAULT_CAMERA_FOV = 48;
export const MIN_CAMERA_FOV = 30;
export const MAX_CAMERA_FOV = 110;

export interface CameraViewState {
  x: number;
  y: number;
  z: number;
  radius: number;
  theta: number;
  phi: number;
  fov: number;
  dimension?: string;
  updatedAt: number;
}

/** Live minimap camera pose: x/z is the view focus in orbit mode or the player in first-person. */
export interface LiveCameraState {
  x: number;
  y: number;
  z: number;
  /** Horizontal look direction on the XZ plane (normalized or zero). */
  dirX: number;
  dirZ: number;
  mode: 'orbit' | 'firstPerson';
  dimension?: string;
}

const CAMERA_VIEW_KEY = 'wmp_camera_views_v1';

export function cameraScope(server?: string | null): string {
  const raw = (server || 'default').trim().toLowerCase().replace(/^wss?:\/\//, '').replace(/\/+$/, '');
  return raw || 'default';
}

export function normalizeCameraView(raw: unknown): CameraViewState | null {
  if (!raw || typeof raw !== 'object') return null;
  const v = raw as Partial<CameraViewState>;
  if (![v.x, v.y, v.z, v.radius, v.theta, v.phi].every((n) => typeof n === 'number' && Number.isFinite(n))) return null;
  const radius = Math.max(5, Math.min(130, v.radius as number));
  const theta = v.theta as number;
  const phi = Math.max(0.18, Math.min(Math.PI * 0.49, v.phi as number));
  const fov = Math.max(MIN_CAMERA_FOV, Math.min(MAX_CAMERA_FOV, typeof v.fov === 'number' && Number.isFinite(v.fov) ? v.fov : DEFAULT_CAMERA_FOV));
  return {
    x: v.x as number,
    y: v.y as number,
    z: v.z as number,
    radius,
    theta,
    phi,
    fov,
    ...(typeof v.dimension === 'string' && v.dimension ? { dimension: v.dimension } : {}),
    updatedAt: typeof v.updatedAt === 'number' && Number.isFinite(v.updatedAt) ? v.updatedAt : Date.now(),
  };
}

function readAll(): Record<string, CameraViewState> {
  try {
    const parsed = JSON.parse(localStorage.getItem(CAMERA_VIEW_KEY) || '{}');
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
    const out: Record<string, CameraViewState> = {};
    for (const [key, value] of Object.entries(parsed)) {
      const view = normalizeCameraView(value);
      if (view) out[key] = view;
    }
    return out;
  } catch {
    return {};
  }
}

export function loadLocalCameraView(server?: string | null): CameraViewState | null {
  return readAll()[cameraScope(server)] ?? null;
}

export function saveLocalCameraView(server: string | null | undefined, view: Omit<CameraViewState, 'updatedAt'>): CameraViewState | null {
  const normalized = normalizeCameraView({ ...view, updatedAt: Date.now() });
  if (!normalized) return null;
  try {
    const all = readAll();
    all[cameraScope(server)] = normalized;
    const trimmed = Object.entries(all)
      .sort((a, b) => b[1].updatedAt - a[1].updatedAt)
      .slice(0, 8);
    localStorage.setItem(CAMERA_VIEW_KEY, JSON.stringify(Object.fromEntries(trimmed)));
  } catch {}
  return normalized;
}
