import type { SavedAccountSummary } from '@wmp/protocol';

export interface DirectAccountRecord {
  accessToken: string;
  clientToken?: string;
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

export function readDirectVault(): DirectAuthVault {
  try {
    const raw = window.localStorage.getItem(VAULT_STORAGE_KEY);
    if (!raw) return { activeUuid: '', accounts: [] };
    const parsed = JSON.parse(raw) as Partial<DirectAuthVault>;
    const accounts = Array.isArray(parsed.accounts)
      ? parsed.accounts
          .filter(
            (a): a is DirectAccountRecord =>
              Boolean(a && typeof a.accessToken === 'string' && a.accessToken && typeof a.uuid === 'string' && a.uuid && typeof a.name === 'string' && a.name),
          )
          .slice(0, MAX_ACCOUNTS)
      : [];
    const activeUuid = typeof parsed.activeUuid === 'string' ? parsed.activeUuid : '';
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
  return v.accounts.map((a) => ({
    uuid: a.uuid,
    name: a.name,
    skinUrl: a.skinUrl ?? null,
    yggdrasilUrl: a.yggdrasilUrl,
    active: a.uuid === v.activeUuid,
    updatedAt: a.updatedAt,
  }));
}

export function getActiveDirectAccount(): DirectAccountRecord | null {
  const v = readDirectVault();
  if (!v.activeUuid) return null;
  return v.accounts.find((a) => a.uuid === v.activeUuid) ?? null;
}

export function getDirectAccountByUuid(uuid: string): DirectAccountRecord | null {
  const v = readDirectVault();
  return v.accounts.find((a) => a.uuid === uuid) ?? null;
}

export function upsertDirectAccount(rec: DirectAccountRecord): SavedAccountSummary[] {
  const v = readDirectVault();
  const nextAccounts = [
    { ...rec, updatedAt: Date.now() },
    ...v.accounts.filter((a) => a.uuid !== rec.uuid),
  ].slice(0, MAX_ACCOUNTS);
  writeDirectVault({ activeUuid: rec.uuid, accounts: nextAccounts });
  return getDirectAccountSummaries();
}

export function setActiveDirectAccount(uuid: string): SavedAccountSummary[] {
  const v = readDirectVault();
  writeDirectVault({ activeUuid: uuid, accounts: v.accounts });
  return getDirectAccountSummaries();
}

export function removeDirectAccount(uuid: string): SavedAccountSummary[] {
  const v = readDirectVault();
  const nextAccounts = v.accounts.filter((a) => a.uuid !== uuid);
  const nextActive = v.activeUuid === uuid ? '' : v.activeUuid;
  writeDirectVault({ activeUuid: nextActive, accounts: nextAccounts });
  return getDirectAccountSummaries();
}
