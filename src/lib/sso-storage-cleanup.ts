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

export interface StorageRemoveTarget {
  removeItem(key: string): void;
}

// Hapus hanya state privat browser milik UID sesi SSO tertentu saat logout/revoked;
// JANGAN memanggil storage.clear() agar data anonim tidak pernah tersentuh.
export function clearPrivateSsoClientStorage(
  uid: string | null | undefined,
  options?: {
    sessionStorage?: StorageRemoveTarget | null;
    localStorage?: StorageRemoveTarget | null;
  },
): string[] {
  const cleanUid = typeof uid === 'string' ? uid.trim() : '';
  if (!cleanUid) {
    return [];
  }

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

  const sessionKeys = [
    `${AI_CHAT_SESSION_STORAGE_PREFIX}${cleanUid}`,
    `${LEGACY_AI_CHAT_SESSION_STORAGE_PREFIX}${cleanUid}`,
    `${SSO_PRIVATE_STORAGE_PREFIX}${cleanUid}`,
  ];
  const localKeys = [`${SSO_PRIVATE_STORAGE_PREFIX}${cleanUid}`];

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
