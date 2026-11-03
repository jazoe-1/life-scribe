export type Locale = 'zh' | 'en';

export const localeStorageKey = 'life-scribe-locale';
export const authStorageKey = 'life-scribe-auth';

export function getStoredLocale(): Locale {
  try {
    const value = globalThis.localStorage?.getItem(localeStorageKey);
    return value === 'en' ? 'en' : 'zh';
  } catch {
    return 'zh';
  }
}

export function setStoredLocale(locale: Locale) {
  try {
    globalThis.localStorage?.setItem(localeStorageKey, locale);
  } catch {
    // Native builds can use the in-memory preference for this session.
  }
}

export function getStoredAuth(): string | null {
  try {
    return globalThis.localStorage?.getItem(authStorageKey) ?? null;
  } catch {
    return null;
  }
}

export function setStoredAuth(email: string) {
  try {
    globalThis.localStorage?.setItem(authStorageKey, email);
  } catch {
    // Native builds keep the developer session in memory.
  }
}

export function clearStoredAuth() {
  try {
    globalThis.localStorage?.removeItem(authStorageKey);
  } catch {
    // Ignore storage errors during sign out.
  }
}
