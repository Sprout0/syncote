import { describe, expect, it } from 'vitest';
import { computeStrokeBBox } from '../engine/inkRenderer.ts';
import { analyzeScribble, findScribbleVictims } from '../engine/scribbleErase.ts';
import type { Stroke, StrokePoint } from '../types/schema.ts';

const ASPECT = 0.75; // 600×800 portrait page

/** Polyline through the given vertices, sampled densely like real pointer input */
function path(vertices: [number, number][], perSegment = 8): StrokePoint[] {
  const pts: StrokePoint[] = [];
  let t = 0;
  for (let i = 1; i < vertices.length; i += 1) {
    const [x0, y0] = vertices[i - 1];
    const [x1, y1] = vertices[i];
    for (let k = 0; k < perSegment; k += 1) {
      const f = k / perSegment;
      pts.push({ x: x0 + (x1 - x0) * f, y: y0 + (y1 - y0) * f, p: 0.5, t: (t += 8) });
    }
  }
  const [lx, ly] = vertices[vertices.length - 1];
  pts.push({ x: lx, y: ly, p: 0.5, t: t + 8 });
  return pts;
}

/** Horizontal zigzag over [x0, x1] drifting down from y */
function zigzag(x0: number, x1: number, y: number, passes: number, drift = 0.004): StrokePoint[] {
  const v: [number, number][] = [];
  for (let i = 0; i <= passes; i += 1) v.push([i % 2 === 0 ? x0 : x1, y + i * drift]);
  return path(v);
}

function stroke(id: string, points: StrokePoint[]): Stroke {
  return {
    id,
    tool: 'ballpoint',
    color: '#111111',
    size: 2.5,
    opacity: 1,
    points,
    bbox: computeStrokeBBox(points, 2.5),
  };
}

/** A handwritten "word": small loops going right */
function word(x: number, y: number, width = 0.12): StrokePoint[] {
  const v: [number, number][] = [];
  const n = 6;
  for (let i = 0; i <= n; i += 1) {
    v.push([x + (width * i) / n, i % 2 === 0 ? y : y - 0.015]);
  }
  return path(v, 5);
}

describe('scribble gesture detection', () => {
  it('recognises a fast back-and-forth zigzag', () => {
    const a = analyzeScribble(zigzag(0.2, 0.35, 0.3, 6), ASPECT);
    expect(a.isScribble).toBe(true);
    expect(a.reversals).toBeGreaterThanOrEqual(3);
  });

  it('recognises a diagonal zigzag too', () => {
    const v: [number, number][] = [];
    for (let i = 0; i <= 6; i += 1) {
      const t = i % 2 === 0 ? 0 : 1;
      v.push([0.3 + t * 0.12 + i * 0.003, 0.4 + t * 0.09]);
    }
    expect(analyzeScribble(path(v), ASPECT).isScribble).toBe(true);
  });

  it('does not treat ordinary writing, lines or circles as a scribble', () => {
    // "mmm"-style writing oscillates across its long axis
    expect(analyzeScribble(word(0.2, 0.3, 0.3), ASPECT).isScribble).toBe(false);
    // Straight line
    expect(analyzeScribble(path([[0.1, 0.1], [0.5, 0.12]], 30), ASPECT).isScribble).toBe(false);
    // A single tick back and forth (only 2 passes)
    expect(analyzeScribble(zigzag(0.2, 0.35, 0.3, 2), ASPECT).isScribble).toBe(false);
    // Circle drawn once
    const circle: [number, number][] = [];
    for (let i = 0; i <= 24; i += 1) {
      const a = (i / 24) * Math.PI * 2;
      circle.push([0.5 + 0.08 * Math.cos(a), 0.5 + 0.06 * Math.sin(a)]);
    }
    expect(analyzeScribble(path(circle, 3), ASPECT).isScribble).toBe(false);
    // Too few points
    expect(analyzeScribble(zigzag(0.2, 0.35, 0.3, 6).slice(0, 8), ASPECT).isScribble).toBe(false);
  });
});

describe('scribble victims', () => {
  const target = stroke('target', word(0.22, 0.31));
  const neighbour = stroke('neighbour', word(0.22, 0.45));
  const longLine = stroke('long', path([[0.05, 0.315], [0.95, 0.315]], 40));

  it('erases only the strokes mostly under the scribble', () => {
    const scribble = zigzag(0.2, 0.36, 0.29, 7, 0.0045);
    const ids = findScribbleVictims(scribble, [target, neighbour, longLine], ASPECT);
    expect(ids).toEqual(['target']);
  });

  it('does nothing when the zigzag is not over any ink', () => {
    const scribble = zigzag(0.6, 0.75, 0.7, 7);
    expect(findScribbleVictims(scribble, [target, neighbour], ASPECT)).toEqual([]);
  });

  it('does nothing for a normal stroke drawn over ink', () => {
    const over = path([[0.2, 0.3], [0.36, 0.31]], 20);
    expect(findScribbleVictims(over, [target], ASPECT)).toEqual([]);
  });
});
