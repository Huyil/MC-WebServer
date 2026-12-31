import type { AuthInfoResult } from '@wmp/protocol';

export function canEditWorld(auth: AuthInfoResult | null | undefined): boolean {
  return Boolean(auth?.loggedIn || auth?.guestBuildEnabled);
}

export function isGuestBuildAllowedAt(
  auth: AuthInfoResult | null | undefined,
  x: number,
  z: number,
  dimension?: string | null,
): boolean {
  if (auth?.loggedIn) return true;
  if (!auth?.guestBuildEnabled) return false;
  if (auth.guestBuildDimension && dimension && auth.guestBuildDimension !== dimension) return false;
  const { guestBuildMinX: minX, guestBuildMaxX: maxX, guestBuildMinZ: minZ, guestBuildMaxZ: maxZ } = auth;
  if (![minX, maxX, minZ, maxZ].every((v) => typeof v === 'number' && Number.isFinite(v))) return true;
  return x >= (minX as number) && x <= (maxX as number) && z >= (minZ as number) && z <= (maxZ as number);
}

export function canEditWorldAt(
  auth: AuthInfoResult | null | undefined,
  x: number,
  z: number,
  dimension?: string | null,
): boolean {
  return Boolean(auth?.loggedIn) || isGuestBuildAllowedAt(auth, x, z, dimension);
}

export function worldEditDeniedMessage(auth: AuthInfoResult | null | undefined): string {
  return auth?.guestBuildEnabled
    ? '临时访客仅可编辑出生点领地内的方块，其他区域请先登录皮肤站账号'
    : '观察者模式仅支持浏览，请点击右上角登录皮肤站账号';
}
