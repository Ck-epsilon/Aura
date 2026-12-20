// Theme preference is a user choice; the rendered theme is derived from it.
// Keep this module DOM-light so the resolution rules can be tested in Node.
export const THEME_STORAGE_KEY = 'folio.theme';
export const THEME_PREFERENCES = Object.freeze(['light', 'dark', 'system']);
export const DARK_QUERY = '(prefers-color-scheme: dark)';

export function normalizeThemePreference(value) {
  return THEME_PREFERENCES.includes(value) ? value : 'system';
}

export function resolveTheme(preference, systemDark) {
  const normalized = normalizeThemePreference(preference);
  if (normalized === 'system') return systemDark ? 'dark' : 'light';
  return normalized;
}

export function readThemePreference(storage) {
  try {
    return normalizeThemePreference(storage?.getItem(THEME_STORAGE_KEY));
  } catch {
    return 'system';
  }
}

export function persistThemePreference(preference, storage) {
  const normalized = normalizeThemePreference(preference);
  try {
    storage?.setItem(THEME_STORAGE_KEY, normalized);
  } catch {
    // The current session can still use the choice if storage is unavailable.
  }
  return normalized;
}

export function prefersDark() {
  return typeof window !== 'undefined'
    && typeof window.matchMedia === 'function'
    && window.matchMedia(DARK_QUERY).matches;
}

export function applyDocumentTheme(theme) {
  if (typeof document === 'undefined') return;
  const root = document.documentElement;
  root.dataset.theme = theme;
  root.style.colorScheme = theme;
  const themeColor = document.querySelector('meta[name="theme-color"]');
  if (themeColor) themeColor.setAttribute('content', theme === 'dark' ? '#181413' : '#f6f0e7');
}
