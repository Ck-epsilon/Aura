import test from 'node:test';
import assert from 'node:assert/strict';
import {
  THEME_STORAGE_KEY,
  normalizeThemePreference,
  resolveTheme,
  readThemePreference,
  persistThemePreference,
} from '../src/theme.js';

function memoryStorage(initial = {}) {
  const values = new Map(Object.entries(initial));
  return {
    getItem: (key) => values.has(key) ? values.get(key) : null,
    setItem: (key, value) => values.set(key, String(value)),
    value: (key) => values.get(key),
  };
}

test('only the three documented preferences are accepted', () => {
  assert.deepEqual(['light', 'dark', 'system'].map(normalizeThemePreference), ['light', 'dark', 'system']);
  for (const invalid of [null, undefined, '', 'Dark', 'auto', 'light dark']) {
    assert.equal(normalizeThemePreference(invalid), 'system');
  }
});

test('explicit preferences ignore the operating system', () => {
  for (const systemDark of [false, true]) {
    assert.equal(resolveTheme('light', systemDark), 'light');
    assert.equal(resolveTheme('dark', systemDark), 'dark');
  }
});

test('system follows both operating-system appearances', () => {
  assert.equal(resolveTheme('system', false), 'light');
  assert.equal(resolveTheme('system', true), 'dark');
  assert.equal(resolveTheme('unknown', true), 'dark');
});

test('a stored choice round-trips under its own key', () => {
  const storage = memoryStorage();
  assert.equal(readThemePreference(storage), 'system');
  for (const preference of ['dark', 'light', 'system']) {
    assert.equal(persistThemePreference(preference, storage), preference);
    assert.equal(storage.value(THEME_STORAGE_KEY), preference);
    assert.equal(readThemePreference(storage), preference);
  }
});

test('storage failures do not break rendering or switch the chosen appearance', () => {
  let writes = 0;
  const blocked = {
    getItem() { throw new Error('blocked'); },
    setItem() { writes += 1; throw new Error('blocked'); },
  };
  assert.equal(readThemePreference(blocked), 'system');
  assert.equal(persistThemePreference('dark', blocked), 'dark');
  assert.equal(writes, 1);
  assert.equal(readThemePreference(undefined), 'system');
  assert.equal(resolveTheme('dark', false), 'dark');
});
