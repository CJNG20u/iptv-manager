import { useEffect, useState } from 'react';

export function readPreference<T>(key: string, fallback: T, session = false): T {
  try {
    const value = (session ? sessionStorage : localStorage).getItem(`iptv-manager:${key}`);
    return value === null ? fallback : JSON.parse(value) as T;
  } catch {
    return fallback;
  }
}

export function savePreference<T>(key: string, value: T, session = false) {
  try {
    (session ? sessionStorage : localStorage).setItem(`iptv-manager:${key}`, JSON.stringify(value));
  } catch {
    // Browsing still works when storage is unavailable.
  }
}

export function usePreference<T>(key: string, fallback: T, session = false) {
  const [value, setValue] = useState(() => readPreference(key, fallback, session));
  useEffect(() => savePreference(key, value, session), [key, value, session]);
  return [value, setValue] as const;
}
