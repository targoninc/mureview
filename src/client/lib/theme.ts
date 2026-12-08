import { DEFAULT_UI_THEME, uiThemeOption, type UiTheme } from '../../shared/themes';

/** Remembers the last theme so the first paint matches, before /me loads. */
const THEME_STORAGE_KEY = 'mureview:theme';

export function storedUiTheme(): UiTheme {
  try {
    return uiThemeOption(localStorage.getItem(THEME_STORAGE_KEY)).id;
  } catch {
    return DEFAULT_UI_THEME;
  }
}

export function applyUiTheme(theme: UiTheme): void {
  const id = uiThemeOption(theme).id;
  document.documentElement.setAttribute('data-mv-theme', id);
  try {
    localStorage.setItem(THEME_STORAGE_KEY, id);
  } catch {
    // Private browsing may refuse storage; the theme still applies.
  }
}
