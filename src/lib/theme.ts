/**
 * Light or dark. It follows the device until somebody uses the switch in the
 * menu. That choice is kept in this browser and wins over the device.
 *
 * `index.html` does the same before the page is drawn, so a dark screen never
 * flashes white. `theme.test.ts` checks that the two agree.
 */
export type Theme = 'light' | 'dark';

export const THEME_KEY = 'sml.theme';
const DARK_DEVICE = '(prefers-color-scheme: dark)';

const listeners = new Set<() => void>();

function deviceTheme(): Theme {
  return window.matchMedia?.(DARK_DEVICE).matches ? 'dark' : 'light';
}

function chosenTheme(): Theme | null {
  try {
    const saved = window.localStorage.getItem(THEME_KEY);
    return saved === 'light' || saved === 'dark' ? saved : null;
  } catch {
    return null;
  }
}

export function currentTheme(): Theme {
  return document.documentElement.dataset.theme === 'dark' ? 'dark' : 'light';
}

function show(theme: Theme) {
  document.documentElement.dataset.theme = theme;
  // Scroll bars, tick boxes and other parts the browser draws itself.
  document.documentElement.style.colorScheme = theme;
  listeners.forEach((listener) => listener());
}

/** Picks the colors, and keeps them right while the page is open. */
export function startTheme() {
  const update = () => show(chosenTheme() ?? deviceTheme());
  update();
  window.matchMedia?.(DARK_DEVICE).addEventListener?.('change', update);
  // The switch was used in another tab.
  window.addEventListener('storage', (event) => {
    if (event.key === THEME_KEY || event.key === null) {
      update();
    }
  });
}

/** What the switch does. Going back to what the device uses makes it follow the device again. */
export function chooseTheme(theme: Theme) {
  try {
    if (theme === deviceTheme()) {
      window.localStorage.removeItem(THEME_KEY);
    } else {
      window.localStorage.setItem(THEME_KEY, theme);
    }
  } catch {
    // It still changes now. It is only not remembered.
  }
  const still = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
  if (document.startViewTransition && !still) {
    document.startViewTransition(() => show(theme));
  } else {
    show(theme);
  }
}

export function onThemeChange(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}
