import { describe, expect, it } from 'vitest';
import {
  MAX_CANVAS_PIXELS,
  anchorFromRect,
  clampZoom,
  computeAnchorScrollDelta,
  getCanvasDpr,
  wheelDeltaToZoomFactor,
} from '../engine/zoomAnchor.ts';

describe('zoom anchor helpers', () => {
  it('clamps zoom to 50%..400% and rounds to 1%', () => {
    expect(clampZoom(0.1)).toBe(0.5);
    expect(clampZoom(9)).toBe(4);
    expect(clampZoom(1.23456)).toBe(1.23);
  });

  it('keeps the content point under the fingers after the page grows', () => {
    const before = { left: 100, top: 50, width: 400, height: 600 };
    const anchor = anchorFromRect('p1', before, 300, 350); // centre of the page
    expect(anchor.u).toBeCloseTo(0.5);
    expect(anchor.v).toBeCloseTo(0.5);
    // Zoomed 2x, layout grew from the top-left corner: centre is now at (500, 650)
    const after = { left: 100, top: 50, width: 800, height: 1200 };
    const { dx, dy } = computeAnchorScrollDelta(anchor, after);
    expect(dx).toBe(200);
    expect(dy).toBe(300);
    // Fingers moved during the pinch: the point follows them
    const moved = computeAnchorScrollDelta({ ...anchor, targetX: 350, targetY: 300 }, after);
    expect(moved.dx).toBe(150);
    expect(moved.dy).toBe(350);
  });

  it('caps canvas resolution at high zoom', () => {
    // 100% A4 page on a 2x tablet: full device resolution
    expect(getCanvasDpr(752, 1063, 2.5, 2)).toBe(2);
    // 400%: lowered so the canvas stays within the pixel budget
    const dpr = getCanvasDpr(3008, 4252, 2.5, 2);
    expect(dpr).toBeLessThan(2);
    expect(3008 * dpr * 4252 * dpr).toBeLessThanOrEqual(MAX_CANVAS_PIXELS + 1);
    // Never above the configured maximum
    expect(getCanvasDpr(300, 400, 2.5, 4)).toBe(2.5);
  });

  it('turns wheel deltas into gentle zoom factors', () => {
    expect(wheelDeltaToZoomFactor(-100)).toBeGreaterThan(1);
    expect(wheelDeltaToZoomFactor(100)).toBeLessThan(1);
    // A mouse notch is capped; a trackpad pinch step is small
    expect(wheelDeltaToZoomFactor(-1000)).toBeCloseTo(wheelDeltaToZoomFactor(-50));
    expect(Math.abs(wheelDeltaToZoomFactor(-4) - 1)).toBeLessThan(0.02);
  });
});
