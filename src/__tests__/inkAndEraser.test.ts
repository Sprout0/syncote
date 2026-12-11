import { describe, expect, it } from 'vitest';
import { applyPartialEraser, applyStrokeEraser } from '../engine/eraser.ts';
import { computeStrokeBBox, pointsToSvgPath } from '../engine/inkRenderer.ts';
import type { Stroke } from '../types/schema.ts';

function makeStroke(overrides: Partial<Stroke>): Stroke {
  const points = overrides.points ?? [
    { x: 0.1, y: 0.5, p: 0.5, t: 0 },
    { x: 0.5, y: 0.5, p: 0.5, t: 20 },
    { x: 0.9, y: 0.5, p: 0.5, t: 40 },
  ];
  const size = overrides.size ?? 4;
  return {
    id: overrides.id ?? 'stk_test',
    tool: overrides.tool ?? 'fountain',
    color: overrides.color ?? '#1e293b',
    size,
    opacity: overrides.opacity ?? 1,
    straightLine: overrides.straightLine,
    points,
    bbox: computeStrokeBBox(points, size),
  };
}

describe('inkRenderer & eraser', () => {
  it('computes normalized bounding box with padding clamped to [0, 1]', () => {
    const bbox = computeStrokeBBox(
      [
        { x: 0.001, y: 0.2, p: 0.5, t: 0 },
        { x: 0.999, y: 0.8, p: 0.5, t: 10 },
      ],
      12,
    );
    expect(bbox[0]).toBeGreaterThanOrEqual(0);
    expect(bbox[1]).toBeLessThan(0.2);
    expect(bbox[2]).toBeLessThanOrEqual(1);
    expect(bbox[3]).toBeGreaterThan(0.8);
  });

  it('builds closed explicit M/Q/Z SVG paths without T commands for pdf-lib compatibility', () => {
    const svg = pointsToSvgPath([
      [10, 10],
      [30, 15],
      [40, 35],
      [15, 40],
    ]);
    expect(svg.startsWith('M ')).toBe(true);
    expect(svg.includes(' Q ')).toBe(true);
    expect(svg.endsWith(' Z')).toBe(true);
    expect(svg.includes(' T ')).toBe(false);
    expect(svg.includes(' t ')).toBe(false);
  });

  it('stroke eraser removes hit strokes and respects highlighterOnly filter', () => {
    const penStroke = makeStroke({ id: 'pen_1', tool: 'fountain' });
    const hlStroke = makeStroke({
      id: 'hl_1',
      tool: 'highlighter',
      color: '#fde047',
      size: 20,
      opacity: 0.38,
    });

    // With highlighterOnly = true, pen stroke survives while highlighter is removed
    const hlOnly = applyStrokeEraser([penStroke, hlStroke], 0.5, 0.5, 0.02, true);
    expect(hlOnly.changed).toBe(true);
    expect(hlOnly.strokes.map((s) => s.id)).toEqual(['pen_1']);

    // Miss outside bbox leaves strokes untouched
    const miss = applyStrokeEraser([penStroke], 0.5, 0.1, 0.02, false);
    expect(miss.changed).toBe(false);
    expect(miss.strokes).toHaveLength(1);
  });

  it('partial eraser splits an intersected stroke into multiple valid vector sub-strokes', () => {
    const longStroke = makeStroke({
      id: 'long_1',
      points: [
        { x: 0.1, y: 0.5, p: 0.5, t: 0 },
        { x: 0.9, y: 0.5, p: 0.5, t: 100 },
      ],
    });

    const result = applyPartialEraser([longStroke], 0.5, 0.5, 0.05, false);
    expect(result.changed).toBe(true);
    expect(result.strokes.length).toBe(2);

    const [leftSeg, rightSeg] = result.strokes;
    expect(leftSeg.points.length).toBeGreaterThanOrEqual(2);
    expect(rightSeg.points.length).toBeGreaterThanOrEqual(2);
    expect(leftSeg.bbox[2]).toBeLessThan(0.5);
    expect(rightSeg.bbox[0]).toBeGreaterThan(0.5);
    expect(leftSeg.id).not.toBe(rightSeg.id);
  });
});
