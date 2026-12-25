/** @vitest-environment jsdom */
import { readFileSync } from 'node:fs';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { chooseTheme, currentTheme, onThemeChange, startTheme, THEME_KEY } from './theme';

let deviceDark = false;
let deviceChanged: () => void = () => {};
const setDevice = (dark: boolean) => {
  deviceDark = dark;
  deviceChanged();
};

beforeEach(() => {
  deviceDark = false;
  window.localStorage.clear();
  vi.stubGlobal('matchMedia', (query: string) => ({
    matches: query.includes('dark') && deviceDark,
    addEventListener: (_: string, listener: () => void) => {
      deviceChanged = listener;
    },
  }));
});
afterEach(() => vi.unstubAllGlobals());

it('follows the device, also when the device changes', () => {
  startTheme();
  expect(currentTheme()).toBe('light');
  setDevice(true);
  expect(currentTheme()).toBe('dark');
  expect(document.documentElement.style.colorScheme).toBe('dark');
});

it('keeps a choice, whatever the device does', () => {
  setDevice(true);
  startTheme();
  const listener = vi.fn();
  const stop = onThemeChange(listener);
  chooseTheme('light');
  stop();
  expect(listener).toHaveBeenCalledOnce();
  expect(currentTheme()).toBe('light');
  setDevice(false);
  setDevice(true);
  expect(currentTheme()).toBe('light');
});

it('follows the device again after going back to what the device uses', () => {
  setDevice(true);
  startTheme();
  chooseTheme('light');
  chooseTheme('dark');
  expect(window.localStorage.getItem(THEME_KEY)).toBeNull();
  setDevice(false);
  expect(currentTheme()).toBe('light');
});

it('picks the same before the page is drawn', () => {
  const script = /<script>([\s\S]*?)<\/script>/.exec(readFileSync('index.html', 'utf8'))![1]!;
  for (const saved of ['light', 'dark', 'nonsense', null]) {
    for (const dark of [true, false]) {
      deviceDark = dark;
      window.localStorage.clear();
      if (saved) {
        window.localStorage.setItem(THEME_KEY, saved);
      }
      new Function(script)();
      const early = currentTheme();
      startTheme();
      expect(currentTheme()).toBe(early);
    }
  }
});
