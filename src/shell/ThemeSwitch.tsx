import { useSyncExternalStore } from 'react';
import { Icon } from '../components/ui/Icon';
import { chooseTheme, currentTheme, onThemeChange } from '../lib/theme';

/** Light or dark, for this browser. */
export function ThemeSwitch() {
  const dark = useSyncExternalStore(onThemeChange, currentTheme) === 'dark';
  return (
    <button
      type="button"
      role="switch"
      aria-checked={dark}
      className="theme-switch"
      onClick={() => chooseTheme(dark ? 'light' : 'dark')}
    >
      <Icon name="dark" size={20} />
      Dark mode
      <span className="theme-switch__track" aria-hidden="true" />
    </button>
  );
}
