// Vitest leaves imported CSS empty, so the files are read from the disk
// @ts-expect-error the types of Node are not installed
import { readdirSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const STYLES = 'src/styles';
const read = (path: string): string => readFileSync(path, 'utf8');
const css = (name: string) => read(`${STYLES}/${name}`);

type Rgba = [number, number, number, number];

function parse(value: string): Rgba {
  if (value.startsWith('#')) {
    return [1, 3, 5].map((i) => parseInt(value.slice(i, i + 2), 16)).concat(1) as Rgba;
  }
  const [r, g, b, a = 1] = value.match(/[\d.]+/g)!.map(Number);
  return [r, g, b, a];
}

/** `top` as it looks when painted over `base` */
const over = (top: Rgba, base: Rgba): Rgba =>
  [0, 1, 2].map((i) => top[i] * top[3] + base[i] * (1 - top[3])).concat(1) as Rgba;

function luminance(c: Rgba): number {
  const [r, g, b] = c.slice(0, 3).map((v) => {
    const x = v / 255;
    return x <= 0.03928 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

function contrast(a: Rgba, b: Rgba): number {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
}

const [lightPart, darkPart] = css('tokens.css').split("[data-theme='dark']");
const token = (part: string, name: string) =>
  parse(part.match(new RegExp(`--${name}:\\s*(#[0-9a-f]{6}|rgba?\\([^)]+\\))`))![1]);

describe('Words are readable', () => {
  for (const [theme, part] of [
    ['light', lightPart],
    ['dark', darkPart],
  ] as const) {
    for (const base of ['bg-surface', 'bg-surface-elevated', 'bg-app', 'bg-muted']) {
      it(`${theme}: quiet words on ${base}`, () => {
        expect(contrast(token(part, 'text-muted'), token(part, base))).toBeGreaterThanOrEqual(4.5);
      });
    }

    it(`${theme}: words on a chosen button`, () => {
      for (const base of ['bg-surface', 'bg-surface-elevated']) {
        for (const chosen of ['accent-soft', 'bg-active']) {
          const back = over(token(part, chosen), token(part, base));
          expect(contrast(token(part, 'accent-text'), back)).toBeGreaterThanOrEqual(4.5);
          expect(contrast(token(part, 'text-muted'), back)).toBeGreaterThanOrEqual(4.5);
        }
      }
    });
  }

  it('are at least 12px, except signs inside small dots', () => {
    const signs = ['.fav-pen-dot-badge', '.month-cal-mood', '.month-cal-dot-more'];
    const small: string[] = [];
    for (const file of readdirSync(STYLES) as string[]) {
      for (const [, selector, body] of css(file).matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
        const size = Number(body.match(/font-size:\s*([\d.]+)px/)?.[1] ?? 12);
        const name = selector.trim().split('\n').at(-1)!;
        if (size < 12 && !signs.includes(name)) small.push(`${name} ${size}`);
      }
    }
    const dir = 'src/components';
    for (const file of readdirSync(dir, { recursive: true }) as string[]) {
      if (!file.endsWith('.tsx')) continue;
      for (const [, size] of read(`${dir}/${file}`).matchAll(/fontSize: '?([\d.]+)/g)) {
        if (Number(size) < 12) small.push(`${file} ${size}`);
      }
    }
    expect(small).toEqual([]);
  });
});
