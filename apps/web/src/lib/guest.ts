export interface GuestIdentity {
  guestId: string;
  guestName: string;
  fingerprint: string;
}

const STORAGE_KEY = 'wmp_guest_id';

function fnv1aHex(str: string): string {
  let hash = 0x811c9dc5;
  for (let i = 0; i < str.length; i++) {
    hash ^= str.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 0).toString(16).padStart(8, '0');
}

function computeBrowserFingerprint(): string {
  try {
    const parts = [
      navigator.userAgent || '',
      navigator.language || '',
      String(Intl.DateTimeFormat().resolvedOptions().timeZone || ''),
      `${window.screen?.width ?? 0}x${window.screen?.height ?? 0}x${window.screen?.colorDepth ?? 0}`,
      String(navigator.hardwareConcurrency || 0),
    ];
    try {
      const c = document.createElement('canvas');
      c.width = 120;
      c.height = 24;
      const ctx = c.getContext('2d');
      if (ctx) {
        ctx.textBaseline = 'top';
        ctx.font = '12px sans-serif';
        ctx.fillStyle = '#38bdf8';
        ctx.fillRect(0, 0, 40, 20);
        ctx.fillStyle = '#0f172a';
        ctx.fillText('wmp-fp', 4, 4);
        parts.push(c.toDataURL().slice(-64));
      }
    } catch {
      // Ignore canvas restrictions
    }
    return fnv1aHex(parts.join('|'));
  } catch {
    return '00000000';
  }
}

let cachedGuest: GuestIdentity | null = null;

export function getOrCreateGuestIdentity(): GuestIdentity {
  if (cachedGuest) return cachedGuest;
  const fingerprint = computeBrowserFingerprint();
  let guestId = '';
  try {
    const saved = window.localStorage.getItem(STORAGE_KEY);
    if (saved && /^[a-zA-Z0-9_-]{8,64}$/.test(saved)) {
      guestId = saved;
    }
  } catch {
    // Ignore storage access errors
  }
  if (!guestId) {
    const rand = Math.random().toString(36).slice(2, 8);
    guestId = `guest-${fingerprint}-${rand}`;
    try {
      window.localStorage.setItem(STORAGE_KEY, guestId);
    } catch {
      // Ignore storage access errors
    }
  }
  const guestName = `Guest_${fingerprint.slice(0, 4)}`;
  cachedGuest = { guestId, guestName, fingerprint };
  return cachedGuest;
}
