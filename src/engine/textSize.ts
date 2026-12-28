/**
 * Text size of a text box, in 1/1000 of the page width: text keeps its place on the page like ink
 * does, on every screen and when zoomed. There is no smallest size in screen pixels.
 */
export const MIN_TEXT_SIZE = 5;
export const MAX_TEXT_SIZE = 48;
/** New text can be read on this screen without zooming in */
const READABLE_PX = 11;

export const textSizePx = (size: number, pageWidthPx: number): number => (size / 1000) * pageWidthPx;

/** A- / A+: finer steps where one step is a big change */
export function stepTextSize(size: number, dir: 1 | -1): number {
  const fine = dir < 0 ? size <= 13 : size < 12;
  const next = size + dir * (fine || size === 12 ? 1 : 2);
  return Math.max(MIN_TEXT_SIZE, Math.min(MAX_TEXT_SIZE, next));
}

/** Size for a new text box: the default, or larger on a page that is small on this screen */
export function newTextSize(defaultSize: number, pageWidthPx: number): number {
  if (!(pageWidthPx > 0)) return defaultSize;
  return Math.max(defaultSize, Math.min(MAX_TEXT_SIZE, Math.ceil((READABLE_PX * 1000) / pageWidthPx)));
}
