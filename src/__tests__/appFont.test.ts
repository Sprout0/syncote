import { describe, expect, it } from 'vitest';
import indexHtml from '../../index.html?raw';

const shipped = Object.keys(import.meta.glob('../assets/fonts/pretendard/*'));

describe('App font', () => {
  it('loads nothing from another server at start', () => {
    expect(indexHtml).toContain('<div id="root">');
    expect(indexHtml.match(/<(link|script)[^>]+https?:\/\/[^>]+>/g)).toBeNull();
  });

  it('ships the font files with their licence', () => {
    expect(shipped.filter((f) => f.endsWith('.woff2'))).toHaveLength(92);
    expect(shipped.some((f) => f.endsWith('LICENSE.txt'))).toBe(true);
  });
});
