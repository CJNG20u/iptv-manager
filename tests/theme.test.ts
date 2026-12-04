import assert from 'node:assert/strict';
import test from 'node:test';
import {
  DEFAULT_THEME,
  THEMES,
  THEME_STORAGE_KEY,
  isThemeId,
  nextTheme,
  normalizeTheme,
  persistTheme,
  readStoredTheme,
  resolveInitialTheme,
  themeAttributes,
} from '../src/services/theme.ts';

class MemoryStorage {
  values = new Map<string, string>();
  getItem(key: string) { return this.values.get(key) ?? null; }
  setItem(key: string, value: string) { this.values.set(key, value); }
}

test('four complete themes are defined with stable ids', () => {
  assert.deepEqual(THEMES.map(theme => theme.id), ['midnight', 'emerald', 'oled', 'light']);
  assert.equal(DEFAULT_THEME, 'midnight');
  for (const theme of THEMES) {
    assert.equal(isThemeId(theme.id), true);
    assert.notEqual(theme.preview.primary, theme.preview.background);
  }
});

test('invalid and legacy stored themes fall back safely', () => {
  assert.equal(normalizeTheme('neon-disco'), 'midnight');
  assert.equal(normalizeTheme(undefined), 'midnight');
  assert.equal(normalizeTheme('dark'), 'midnight');
  assert.equal(normalizeTheme('light'), 'light');
  assert.equal(normalizeTheme('system', true), 'midnight');
  assert.equal(normalizeTheme('system', false), 'light');

  const storage = new MemoryStorage();
  storage.setItem(THEME_STORAGE_KEY, '{broken');
  assert.equal(readStoredTheme(storage), null);
  assert.equal(resolveInitialTheme(storage), 'midnight');

  storage.setItem(THEME_STORAGE_KEY, JSON.stringify('not-a-theme'));
  assert.equal(readStoredTheme(storage), null);
  assert.equal(resolveInitialTheme(storage), 'midnight');
});

test('theme selection persists and survives a reload', () => {
  const storage = new MemoryStorage();
  assert.equal(resolveInitialTheme(storage), 'midnight');
  for (const theme of THEMES) {
    persistTheme(theme.id, storage);
    assert.equal(storage.getItem(THEME_STORAGE_KEY), JSON.stringify(theme.id));
    assert.equal(readStoredTheme(storage), theme.id);
    assert.equal(resolveInitialTheme(storage), theme.id);
  }
});

test('theme switching cycles through every theme and reports dark mode', () => {
  assert.equal(nextTheme('midnight'), 'emerald');
  assert.equal(nextTheme('emerald'), 'oled');
  assert.equal(nextTheme('oled'), 'light');
  assert.equal(nextTheme('light'), 'midnight');
  assert.deepEqual(themeAttributes('midnight'), { theme: 'midnight', dark: true, colorScheme: 'dark' });
  assert.deepEqual(themeAttributes('light'), { theme: 'light', dark: false, colorScheme: 'light' });
});
