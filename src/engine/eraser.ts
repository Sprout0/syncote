import type { Stroke, StrokePoint } from '../types/schema.ts';
import { createId } from '../utils/pageOps.ts';
import { computeStrokeBBox, snapPointsToStraightLine } from './inkRenderer.ts';

function distPointToSegmentSq(
  px: number,
  py: number,
  ax: number,
  ay: number,
  bx: number,
  by: number,
): number {
  const abx = bx - ax;
  const aby = by - ay;
  const lenSq = abx * abx + aby * aby;
  if (lenSq <= 1e-12) {
    const dx = px - ax;
    const dy = py - ay;
    return dx * dx + dy * dy;
  }
  const t = Math.max(0, Math.min(1, ((px - ax) * abx + (py - ay) * aby) / lenSq));
  const projX = ax + t * abx;
  const projY = ay + t * aby;
  const dx = px - projX;
  const dy = py - projY;
  return dx * dx + dy * dy;
}

export function hitTestStroke(
  stroke: Stroke,
  xNorm: number,
  yNorm: number,
  radiusNorm: number,
): boolean {
  const [minX, minY, maxX, maxY] = stroke.bbox;
  if (
    xNorm + radiusNorm < minX ||
    xNorm - radiusNorm > maxX ||
    yNorm + radiusNorm < minY ||
    yNorm - radiusNorm > maxY
  ) {
    return false;
  }

  const pts =
    stroke.straightLine && stroke.points.length >= 2
      ? snapPointsToStraightLine(stroke.points)
      : stroke.points;

  if (pts.length === 0) return false;
  const effectiveRadius = radiusNorm + Math.max(0.002, (stroke.size / 1000) * 0.45);
  const rSq = effectiveRadius * effectiveRadius;

  if (pts.length === 1) {
    const dx = xNorm - pts[0].x;
    const dy = yNorm - pts[0].y;
    return dx * dx + dy * dy <= rSq;
  }

  for (let i = 1; i < pts.length; i += 1) {
    const a = pts[i - 1];
    const b = pts[i];
    if (distPointToSegmentSq(xNorm, yNorm, a.x, a.y, b.x, b.y) <= rSq) {
      return true;
    }
  }
  return false;
}

export function applyStrokeEraser(
  strokes: Stroke[],
  xNorm: number,
  yNorm: number,
  radiusNorm: number,
  highlighterOnly: boolean,
): { strokes: Stroke[]; changed: boolean } {
  let changed = false;
  const next = strokes.filter((stroke) => {
    if (highlighterOnly && stroke.tool !== 'highlighter') return true;
    const hit = hitTestStroke(stroke, xNorm, yNorm, radiusNorm);
    if (hit) {
      changed = true;
      return false;
    }
    return true;
  });
  return { strokes: next, changed };
}

function subdivideNearEraser(
  points: StrokePoint[],
  xNorm: number,
  yNorm: number,
  effectiveRadius: number,
): StrokePoint[] {
  if (points.length <= 1) return points.slice();
  const maxStep = Math.min(0.008, Math.max(0.0015, effectiveRadius * 0.5));
  const pad = effectiveRadius + 0.002;
  const boxMinX = xNorm - pad;
  const boxMaxX = xNorm + pad;
  const boxMinY = yNorm - pad;
  const boxMaxY = yNorm + pad;

  const out: StrokePoint[] = [points[0]];
  for (let i = 1; i < points.length; i += 1) {
    const prev = points[i - 1];
    const curr = points[i];
    const segMinX = Math.min(prev.x, curr.x);
    const segMaxX = Math.max(prev.x, curr.x);
    const segMinY = Math.min(prev.y, curr.y);
    const segMaxY = Math.max(prev.y, curr.y);
    const overlaps =
      segMaxX >= boxMinX &&
      segMinX <= boxMaxX &&
      segMaxY >= boxMinY &&
      segMinY <= boxMaxY;

    if (overlaps) {
      const dist = Math.hypot(curr.x - prev.x, curr.y - prev.y);
      if (dist > maxStep) {
        const steps = Math.min(128, Math.ceil(dist / maxStep));
        for (let s = 1; s < steps; s += 1) {
          const ratio = s / steps;
          out.push({
            x: prev.x + (curr.x - prev.x) * ratio,
            y: prev.y + (curr.y - prev.y) * ratio,
            p: prev.p + (curr.p - prev.p) * ratio,
            t: Math.round(prev.t + (curr.t - prev.t) * ratio),
          });
        }
      }
    }
    out.push(curr);
  }
  return out;
}

export function applyPartialEraser(
  strokes: Stroke[],
  xNorm: number,
  yNorm: number,
  radiusNorm: number,
  highlighterOnly: boolean,
): { strokes: Stroke[]; changed: boolean } {
  let changed = false;
  const next: Stroke[] = [];

  for (const stroke of strokes) {
    if (highlighterOnly && stroke.tool !== 'highlighter') {
      next.push(stroke);
      continue;
    }

    if (!hitTestStroke(stroke, xNorm, yNorm, radiusNorm)) {
      next.push(stroke);
      continue;
    }

    changed = true;
    const basePoints =
      stroke.straightLine && stroke.points.length >= 2
        ? snapPointsToStraightLine(stroke.points)
        : stroke.points;

    const effectiveRadius = radiusNorm + Math.max(0.001, (stroke.size / 1000) * 0.25);
    const densePoints = subdivideNearEraser(basePoints, xNorm, yNorm, effectiveRadius);
    const rSq = effectiveRadius * effectiveRadius;

    let currentSegment: StrokePoint[] = [];
    const segments: StrokePoint[][] = [];

    for (const pt of densePoints) {
      const dx = pt.x - xNorm;
      const dy = pt.y - yNorm;
      const erased = dx * dx + dy * dy <= rSq;
      if (erased) {
        if (currentSegment.length >= 2) {
          segments.push(currentSegment);
        }
        currentSegment = [];
      } else {
        currentSegment.push(pt);
      }
    }
    if (currentSegment.length >= 2) {
      segments.push(currentSegment);
    }

    for (let idx = 0; idx < segments.length; idx += 1) {
      const seg = segments[idx];
      next.push({
        ...stroke,
        id: idx === 0 ? stroke.id : createId('stk'),
        straightLine: false,
        points: seg,
        bbox: computeStrokeBBox(seg, stroke.size),
      });
    }
  }

  return { strokes: next, changed };
}
