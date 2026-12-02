// Utilitas Pembersihan Penyimpanan Klien Khusus Sesi SSO Privat (Tanpa Menyentuh Data Anonim)

export const AI_CHAT_SESSION_STORAGE_PREFIX = 'siska-ai-chat:';
export const LEGACY_AI_CHAT_SESSION_STORAGE_PREFIX = 'siska_ai_chat_';
export const SSO_PRIVATE_STORAGE_PREFIX = 'siska-sso-private:';
export const ANONYMOUS_STORAGE_PREFIXES = [
  'siska-anon:',
  'siska_anon_',
] as const;

export function isAnonymousStorageKey(key: string): boolean {
  const normalized = key.trim().toLowerCase();
  return ANONYMOUS_STORAGE_PREFIXES.some((prefix) =>
    normalized.startsWith(prefix),
  );
}

export function isPrivateSsoStorageKey(key: string): boolean {
  const trimmed = key.trim();
  if (!trimmed || isAnonymousStorageKey(trimmed)) {
    return false;
  }
  return (
    trimmed.startsWith(AI_CHAT_SESSION_STORAGE_PREFIX) ||
    trimmed.startsWith(LEGACY_AI_CHAT_SESSION_STORAGE_PREFIX) ||
    trimmed.startsWith(SSO_PRIVATE_STORAGE_PREFIX)
  );
}

export interface StorageRemoveTarget {
  length?: number;
  key?(index: number): string | null;
  removeItem(key: string): void;
}

function collectPrivateKeysFromStorage(target: StorageRemoveTarget): string[] {
  if (typeof target.length !== 'number' || typeof target.key !== 'function') {
    return [];
  }
  const keys: string[] = [];
  try {
    const total = Math.max(0, Math.floor(target.length));
    for (let i = 0; i < total; i += 1) {
      const candidate = target.key(i);
      if (typeof candidate === 'string' && isPrivateSsoStorageKey(candidate)) {
        keys.push(candidate);
      }
    }
  } catch {
    return keys;
  }
  return keys;
}

// Hapus hanya state privat browser milik UID sesi SSO tertentu saat logout/revoked;
// jika UID belum sempat terisi (mis. 401 saat mount awal), sapu hanya key berprefix privat SSO;
// JANGAN memanggil storage.clear() agar data anonim tidak pernah tersentuh.
export function clearPrivateSsoClientStorage(
  uid: string | null | undefined,
  options?: {
    sessionStorage?: StorageRemoveTarget | null;
    localStorage?: StorageRemoveTarget | null;
  },
): string[] {
  const cleanUid = typeof uid === 'string' ? uid.trim() : '';

  const sessionTarget =
    options?.sessionStorage !== undefined
      ? options.sessionStorage
      : typeof window !== 'undefined'
        ? window.sessionStorage
        : null;

  const localTarget =
    options?.localStorage !== undefined
      ? options.localStorage
      : typeof window !== 'undefined'
        ? window.localStorage
        : null;

  const sessionKeys = cleanUid
    ? [
        `${AI_CHAT_SESSION_STORAGE_PREFIX}${cleanUid}`,
        `${LEGACY_AI_CHAT_SESSION_STORAGE_PREFIX}${cleanUid}`,
        `${SSO_PRIVATE_STORAGE_PREFIX}${cleanUid}`,
      ]
    : sessionTarget
      ? collectPrivateKeysFromStorage(sessionTarget)
      : [];

  const localKeys = cleanUid
    ? [`${SSO_PRIVATE_STORAGE_PREFIX}${cleanUid}`]
    : localTarget
      ? collectPrivateKeysFromStorage(localTarget)
      : [];

  const removedKeys: string[] = [];

  if (sessionTarget) {
    for (const key of sessionKeys) {
      if (isAnonymousStorageKey(key)) continue;
      try {
        sessionTarget.removeItem(key);
        removedKeys.push(key);
      } catch {
        // Abaikan pembatasan storage browser
      }
    }
  }

  if (localTarget) {
    for (const key of localKeys) {
      if (isAnonymousStorageKey(key)) continue;
      try {
        localTarget.removeItem(key);
        if (!removedKeys.includes(key)) {
          removedKeys.push(key);
        }
      } catch {
        // Abaikan pembatasan storage browser
      }
    }
  }

  return removedKeys;
}
