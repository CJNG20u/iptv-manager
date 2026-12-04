import type { ThemeId } from '../types/iptv';

export const THEME_STORAGE_KEY = 'iptv-manager:theme';
export const DEFAULT_THEME: ThemeId = 'midnight';

export interface ThemeDefinition {
  id: ThemeId;
  label: string;
  description: string;
  preview: { background: string; surface: string; primary: string; secondary: string; text: string };
}

export const THEMES: ThemeDefinition[] = [
  {
    id: 'midnight',
    label: 'Midnight Purple',
    description: 'Deep navy surfaces with violet and cyan accents.',
    preview: { background: '#080B1A', surface: '#171D38', primary: '#8B5CF6', secondary: '#06B6D4', text: '#F8FAFC' },
  },
  {
    id: 'emerald',
    label: 'Emerald Dark',
    description: 'Charcoal green with a refined emerald glow.',
    preview: { background: '#0B1110', surface: '#14201C', primary: '#10B981', secondary: '#34D399', text: '#F1F5F3' },
  },
  {
    id: 'oled',
    label: 'OLED Black',
    description: 'True black surfaces with restrained indigo accents.',
    preview: { background: '#000000', surface: '#0D0D0D', primary: '#6366F1', secondary: '#818CF8', text: '#FFFFFF' },
  },
  {
    id: 'light',
    label: 'Light Mode',
    description: 'Clean white surfaces with crisp indigo actions.',
    preview: { background: '#F5F7FB', surface: '#FFFFFF', primary: '#4F46E5', secondary: '#0EA5E9', text: '#111827' },
  },
];

const VALID = new Set<ThemeId>(THEMES.map(theme => theme.id));

export function isThemeId(value: unknown): value is ThemeId {
  return typeof value === 'string' && VALID.has(value as ThemeId);
}

/** Resolve legacy server values and invalid storage without breaking startup. */
export function normalizeTheme(value: unknown, prefersDark = true): ThemeId {
  if (isThemeId(value)) return value;
  if (value === 'system') return prefersDark ? 'midnight' : 'light';
  if (value === 'dark') return 'midnight';
  if (value === 'light') return 'light';
  return DEFAULT_THEME;
}

type ThemeStorage = Pick<Storage, 'getItem' | 'setItem'>;

function storage(): ThemeStorage | null {
  try {
    return window.localStorage;
  } catch {
    return null;
  }
}

export function readStoredTheme(source: ThemeStorage | null = storage()): ThemeId | null {
  try {
    const raw = source?.getItem(THEME_STORAGE_KEY);
    if (!raw) return null;
    let value: unknown = raw;
    try {
      value = JSON.parse(raw);
    } catch {
      // Older installs stored a raw string rather than JSON.
    }
    return isThemeId(value) ? value : null;
  } catch {
    return null;
  }
}

export function resolveInitialTheme(source: ThemeStorage | null = storage()): ThemeId {
  // New users always start on the primary Midnight Purple theme. Legacy
  // "system"/"dark"/"light" values are normalized when they are read from
  // storage or server settings.
  return readStoredTheme(source) ?? DEFAULT_THEME;
}

export function persistTheme(theme: ThemeId, target: ThemeStorage | null = storage()) {
  try {
    target?.setItem(THEME_STORAGE_KEY, JSON.stringify(theme));
  } catch {
    // Theme switching still works when storage is unavailable.
  }
}

export function themeAttributes(theme: ThemeId) {
  return {
    theme,
    dark: theme !== 'light',
    colorScheme: theme === 'light' ? 'light' : 'dark',
  } as const;
}

export function applyTheme(theme: ThemeId) {
  const attributes = themeAttributes(theme);
  const root = document.documentElement;
  root.dataset.theme = attributes.theme;
  root.classList.toggle('dark', attributes.dark);
  root.style.colorScheme = attributes.colorScheme;
  const definition = THEMES.find(candidate => candidate.id === theme);
  const meta = document.getElementById('theme-color');
  if (definition && meta) meta.setAttribute('content', definition.preview.background);
}

export function nextTheme(theme: ThemeId): ThemeId {
  const index = THEMES.findIndex(candidate => candidate.id === theme);
  return THEMES[(index + 1) % THEMES.length].id;
}
