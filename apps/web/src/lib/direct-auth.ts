import type { AuthProvider, SavedAccountSummary } from '@wmp/protocol';

export interface DirectAccountRecord {
  accessToken: string;
  clientToken?: string;
  refreshToken?: string;
  provider?: AuthProvider;
  uuid: string;
  name: string;
  skinUrl?: string | null;
  yggdrasilUrl?: string;
  updatedAt: number;
}

export interface DirectAuthVault {
  activeUuid: string;
  accounts: DirectAccountRecord[];
}

const VAULT_STORAGE_KEY = 'wmp_direct_vault_v1';
const MAX_ACCOUNTS = 6;

function normalizeUuid(raw: string): string {
  return (raw || '').replace(/-/g, '').toLowerCase();
}

export function readDirectVault(): DirectAuthVault {
  try {
    const raw = window.localStorage.getItem(VAULT_STORAGE_KEY);
    if (!raw) return { activeUuid: '', accounts: [] };
    const parsed = JSON.parse(raw) as Partial<DirectAuthVault>;
    const rawAccounts = Array.isArray(parsed.accounts)
      ? parsed.accounts.filter(
          (a): a is DirectAccountRecord =>
            Boolean(a && typeof a.accessToken === 'string' && a.accessToken && typeof a.uuid === 'string' && a.uuid && typeof a.name === 'string' && a.name),
        )
      : [];
    // Deduplicate strictly by normalized UUID (without dashes). Do NOT collapse by username:
    // Microsoft accounts and skin-site (Yggdrasil) accounts may legitimately share the exact same
    // in-game name while having different UUIDs and independent playerdata on the server.
    const rawActive = typeof parsed.activeUuid === 'string' ? parsed.activeUuid : '';
    const rawActiveNorm = normalizeUuid(rawActive);
    const orderedAccounts = [...rawAccounts].sort(
      (a, b) => Number(normalizeUuid(b.uuid) === rawActiveNorm) - Number(normalizeUuid(a.uuid) === rawActiveNorm),
    );
    const seenUuid = new Set<string>();
    const accounts: DirectAccountRecord[] = [];
    for (const acc of orderedAccounts) {
      const nu = normalizeUuid(acc.uuid);
      if (seenUuid.has(nu)) continue;
      seenUuid.add(nu);
      accounts.push(acc);
      if (accounts.length >= MAX_ACCOUNTS) break;
    }
    const activeAcc = accounts.find((a) => normalizeUuid(a.uuid) === rawActiveNorm);
    const activeUuid = activeAcc?.uuid ?? '';
    return { activeUuid, accounts };
  } catch {
    return { activeUuid: '', accounts: [] };
  }
}

function writeDirectVault(vault: DirectAuthVault): void {
  try {
    window.localStorage.setItem(
      VAULT_STORAGE_KEY,
      JSON.stringify({
        activeUuid: vault.activeUuid,
        accounts: vault.accounts.slice(0, MAX_ACCOUNTS),
      }),
    );
  } catch {
    // Ignore storage quota errors
  }
}

export function getDirectAccountSummaries(): SavedAccountSummary[] {
  const v = readDirectVault();
  const activeNorm = normalizeUuid(v.activeUuid);
  return v.accounts.map((a) => ({
    uuid: a.uuid,
    name: a.name,
    skinUrl: a.skinUrl ?? null,
    provider: a.provider ?? 'yggdrasil',
    yggdrasilUrl: a.yggdrasilUrl,
    active: Boolean(activeNorm) && normalizeUuid(a.uuid) === activeNorm,
    updatedAt: a.updatedAt,
  }));
}

export function getActiveDirectAccount(): DirectAccountRecord | null {
  const v = readDirectVault();
  if (!v.activeUuid) return null;
  const activeNorm = normalizeUuid(v.activeUuid);
  return v.accounts.find((a) => normalizeUuid(a.uuid) === activeNorm) ?? null;
}

export function getDirectAccountByUuid(uuid: string): DirectAccountRecord | null {
  const v = readDirectVault();
  const target = normalizeUuid(uuid);
  return v.accounts.find((a) => normalizeUuid(a.uuid) === target) ?? null;
}

export function upsertDirectAccount(rec: DirectAccountRecord): SavedAccountSummary[] {
  const v = readDirectVault();
  const recNorm = normalizeUuid(rec.uuid);
  const nextAccounts = [
    { ...rec, provider: rec.provider ?? 'yggdrasil', updatedAt: Date.now() },
    ...v.accounts.filter((a) => normalizeUuid(a.uuid) !== recNorm),
  ].slice(0, MAX_ACCOUNTS);
  writeDirectVault({ activeUuid: rec.uuid, accounts: nextAccounts });
  return getDirectAccountSummaries();
}

export function setActiveDirectAccount(uuid: string): SavedAccountSummary[] {
  const v = readDirectVault();
  const target = normalizeUuid(uuid);
  const found = v.accounts.find((a) => normalizeUuid(a.uuid) === target);
  writeDirectVault({ activeUuid: found?.uuid ?? '', accounts: v.accounts });
  return getDirectAccountSummaries();
}

export function removeDirectAccount(uuid: string): SavedAccountSummary[] {
  const v = readDirectVault();
  const target = normalizeUuid(uuid);
  const nextAccounts = v.accounts.filter((a) => normalizeUuid(a.uuid) !== target);
  const nextActive = normalizeUuid(v.activeUuid) === target ? '' : v.activeUuid;
  writeDirectVault({ activeUuid: nextActive, accounts: nextAccounts });
  return getDirectAccountSummaries();
}
