import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const STYLES = join(process.cwd(), 'src/styles');
const SETS = readdirSync(join(STYLES, 'colors'));

function readSet(file: string): Record<string, string> {
  const css = readFileSync(join(STYLES, 'colors', file), 'utf8');
  return Object.fromEntries(
    [...css.matchAll(/--c-([a-z-]+):\s*(#[0-9a-f]{6});/g)].map((match) => [match[1], match[2]]),
  );
}

function luminance(hex: string): number {
  const [r, g, b] = [1, 3, 5].map((at) => {
    const value = parseInt(hex.slice(at, at + 2), 16) / 255;
    return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!;
}

function contrast(a: string, b: string): number {
  const [light, dark] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (light! + 0.05) / (dark! + 0.05);
}

/** Text on background pairs that are used together somewhere on the site. */
const READABLE: [string, string][] = [
  ['text', 'page'],
  ['text', 'surface'],
  ['text', 'soft'],
  ['text', 'soft-hover'],
  ['text', 'mark'],
  ['muted', 'page'],
  ['muted', 'surface'],
  ['muted', 'soft'],
  ['menu-text', 'menu'],
  ['menu-text', 'menu-hover'],
  ['on-highlight', 'highlight'],
  ['on-action', 'action'],
  ['on-action', 'action-hover'],
  ['alert', 'page'],
  ['alert', 'surface'],
  ['alert', 'soft'],
];

function filesUnder(folder: string): string[] {
  return readdirSync(folder).flatMap((name) => {
    const path = join(folder, name);
    return statSync(path).isDirectory() ? filesUnder(path) : [path];
  });
}

describe('color sets', () => {
  const names = Object.keys(readSet('ink.css')).sort();

  it.each(SETS)('%s defines every color', (file) => {
    expect(Object.keys(readSet(file)).sort()).toEqual(names);
  });

  it.each(SETS)('%s keeps text readable', (file) => {
    const set = readSet(file);
    const hard = READABLE.filter(([text, back]) => contrast(set[text]!, set[back]!) < 4.5);
    expect(hard).toEqual([]);
    // The edge of a box you type in, and the focus ring, need 3 to 1.
    expect(contrast(set.field!, set.surface!)).toBeGreaterThanOrEqual(3);
    expect(contrast(set.focus!, set.page!)).toBeGreaterThanOrEqual(3);
  });

  it('are the only place a color value is written', () => {
    const elsewhere = filesUnder(join(process.cwd(), 'src'))
      .filter((path) => /\.(css|tsx)$/.test(path) && !/\.test\./.test(path))
      .filter((path) => !path.includes('/styles/colors/'))
      .filter((path) => /#[0-9a-f]{3,8}\b(?=[;\s,)'"])|\brgba?\(|\bhsla?\(/i.test(readFileSync(path, 'utf8')));
    expect(elsewhere).toEqual([]);
  });
});
