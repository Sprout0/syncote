import type { StrokePoint } from '../types/schema.ts';
import { clampNormalized } from '../utils/pageOps.ts';

export type RecognizedShapeKind =
  | 'line'
  | 'arrow'
  | 'circle'
  | 'ellipse'
  | 'rectangle'
  | 'triangle';

export interface RecognizedShapeResult {
  kind: RecognizedShapeKind;
  labelKo: string;
  points: StrokePoint[];
}

interface IsoPt {
  x: number;
  y: number;
}

function toIso(pts: StrokePoint[], aspectRatio: number): IsoPt[] {
  return pts.map((p) => ({ x: p.x * aspectRatio, y: p.y }));
}

function fromIso(
  pts: IsoPt[],
  aspectRatio: number,
  totalDurationMs: number,
): StrokePoint[] {
  const safeAspect = aspectRatio > 0 ? aspectRatio : 1;
  const n = Math.max(1, pts.length - 1);
  return pts.map((pt, idx) => ({
    x: clampNormalized(pt.x / safeAspect),
    y: clampNormalized(pt.y),
    p: 0.5,
    t: Math.round((idx / n) * totalDurationMs),
  }));
}

function dist(a: IsoPt, b: IsoPt): number {
  return Math.hypot(b.x - a.x, b.y - a.y);
}

function arcLength(pts: IsoPt[]): number {
  let len = 0;
  for (let i = 1; i < pts.length; i += 1) {
    len += dist(pts[i - 1], pts[i]);
  }
  return len;
}

function pointToLineDist(p: IsoPt, a: IsoPt, b: IsoPt): number {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const len = Math.hypot(dx, dy);
  if (len <= 1e-9) return dist(p, a);
  return Math.abs(dy * p.x - dx * p.y + b.x * a.y - b.y * a.x) / len;
}

function rdpSimplify(pts: IsoPt[], epsilon: number): IsoPt[] {
  if (pts.length <= 2) return pts.slice();
  let maxDist = 0;
  let maxIdx = 0;
  const first = pts[0];
  const last = pts[pts.length - 1];
  for (let i = 1; i < pts.length - 1; i += 1) {
    const d = pointToLineDist(pts[i], first, last);
    if (d > maxDist) {
      maxDist = d;
      maxIdx = i;
    }
  }
  if (maxDist > epsilon) {
    const left = rdpSimplify(pts.slice(0, maxIdx + 1), epsilon);
    const right = rdpSimplify(pts.slice(maxIdx), epsilon);
    return [...left.slice(0, -1), ...right];
  }
  return [first, last];
}

function resampleSegment(a: IsoPt, b: IsoPt, steps: number): IsoPt[] {
  const out: IsoPt[] = [];
  for (let i = 0; i <= steps; i += 1) {
    const t = i / steps;
    out.push({
      x: a.x + (b.x - a.x) * t,
      y: a.y + (b.y - a.y) * t,
    });
  }
  return out;
}

function snapLineAngle(a: IsoPt, b: IsoPt): IsoPt {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const len = Math.hypot(dx, dy);
  if (len < 1e-6) return b;
  const deg = (Math.atan2(dy, dx) * 180) / Math.PI;
  const targets = [0, 45, 90, 135, 180, -180, -135, -90, -45];
  for (const target of targets) {
    if (Math.abs(deg - target) <= 6) {
      const rad = (target * Math.PI) / 180;
      return {
        x: a.x + Math.cos(rad) * len,
        y: a.y + Math.sin(rad) * len,
      };
    }
  }
  return b;
}

function resamplePolygon(vertices: IsoPt[], stepsPerEdge = 8): IsoPt[] {
  const out: IsoPt[] = [];
  for (let i = 0; i < vertices.length; i += 1) {
    const a = vertices[i];
    const b = vertices[(i + 1) % vertices.length];
    const seg = resampleSegment(a, b, stepsPerEdge);
    if (i > 0) seg.shift();
    out.push(...seg);
  }
  return out;
}

export function recognizeShape(
  points: StrokePoint[],
  aspectRatio = 0.707,
): RecognizedShapeResult | null {
  if (points.length < 3) return null;
  const iso = toIso(points, aspectRatio);
  const totalLen = arcLength(iso);
  if (totalLen < 0.04) return null;

  const duration = Math.max(80, points[points.length - 1].t - points[0].t);
  const start = iso[0];
  const end = iso[iso.length - 1];
  const chord = dist(start, end);

  // 1. Check closed shape (start and end meet closely)
  const isClosed = chord <= Math.max(0.055, totalLen * 0.22);

  if (!isClosed) {
    // 2. Check straight line first
    const lineRatio = chord / totalLen;
    if (lineRatio >= 0.9) {
      let maxDev = 0;
      for (const p of iso) {
        const d = pointToLineDist(p, start, end);
        if (d > maxDev) maxDev = d;
      }
      if (maxDev <= Math.max(0.015, chord * 0.08)) {
        const snappedEnd = snapLineAngle(start, end);
        return {
          kind: 'line',
          labelKo: '직선',
          points: fromIso(resampleSegment(start, snappedEnd, 16), aspectRatio, duration),
        };
      }
    }

    // 3. Check Arrow: straight shaft from start to first tip peak, then short V / hook head
    const minSearchIdx = Math.floor(iso.length * 0.35);
    let maxTipDist = 0;
    for (let i = minSearchIdx; i < iso.length; i += 1) {
      const d = dist(start, iso[i]);
      if (d > maxTipDist) maxTipDist = d;
    }

    let tipIdx = 0;
    let tipDist = 0;
    for (let i = minSearchIdx; i < iso.length - 1; i += 1) {
      const d = dist(start, iso[i]);
      if (d >= maxTipDist - 0.015) {
        // Walk to immediate local peak before retreating back toward start
        let j = i;
        let peakD = d;
        while (j + 1 < iso.length && dist(start, iso[j + 1]) >= peakD - 0.002) {
          j += 1;
          peakD = Math.max(peakD, dist(start, iso[j]));
        }
        tipIdx = j;
        tipDist = dist(start, iso[j]);
        break;
      }
    }

    if (tipDist >= 0.08 && tipIdx < iso.length - 2) {
      const shaftPts = iso.slice(0, tipIdx + 1);
      const tailPts = iso.slice(tipIdx);
      const shaftLen = arcLength(shaftPts);
      const tailLen = arcLength(tailPts);
      const tip = iso[tipIdx];

      if (
        shaftPts.length >= 3 &&
        tipDist / Math.max(1e-6, shaftLen) >= 0.88 &&
        tailLen >= 0.018 &&
        tailLen <= shaftLen * 0.75
      ) {
        const snappedTip = snapLineAngle(start, tip);
        const angle = Math.atan2(snappedTip.y - start.y, snappedTip.x - start.x);
        const headLen = Math.max(0.018, Math.min(0.048, tipDist * 0.16));
        const wingAngle = (28 * Math.PI) / 180;
        const wing1: IsoPt = {
          x: snappedTip.x - headLen * Math.cos(angle - wingAngle),
          y: snappedTip.y - headLen * Math.sin(angle - wingAngle),
        };
        const wing2: IsoPt = {
          x: snappedTip.x - headLen * Math.cos(angle + wingAngle),
          y: snappedTip.y - headLen * Math.sin(angle + wingAngle),
        };

        const arrowPts: IsoPt[] = [
          ...resampleSegment(start, snappedTip, 14),
          ...resampleSegment(snappedTip, wing1, 4).slice(1),
          ...resampleSegment(wing1, snappedTip, 2).slice(1),
          ...resampleSegment(snappedTip, wing2, 4).slice(1),
        ];
        return {
          kind: 'arrow',
          labelKo: '화살표',
          points: fromIso(arrowPts, aspectRatio, duration),
        };
      }
    }

    return null;
  }

  // Closed shape analysis
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const p of iso) {
    if (p.x < minX) minX = p.x;
    if (p.y < minY) minY = p.y;
    if (p.x > maxX) maxX = p.x;
    if (p.y > maxY) maxY = p.y;
  }

  const w = maxX - minX;
  const h = maxY - minY;
  if (w < 0.025 || h < 0.025) return null;

  const cx = (minX + maxX) / 2;
  const cy = (minY + maxY) / 2;
  const rx = w / 2;
  const ry = h / 2;

  // Polygon simplification (treat start as split point, pick farthest vertex from start as opposite anchor)
  let farIdx = 0;
  let farDist = 0;
  for (let i = 1; i < iso.length; i += 1) {
    const d = dist(start, iso[i]);
    if (d > farDist) {
      farDist = d;
      farIdx = i;
    }
  }
  const eps = Math.max(w, h) * 0.13;
  const half1 = rdpSimplify(iso.slice(0, farIdx + 1), eps);
  const half2 = rdpSimplify(iso.slice(farIdx), eps);
  const rawVertices = [...half1.slice(0, -1), ...half2.slice(0, -1)];

  // Merge closing vertices that are too close
  const vertices: IsoPt[] = [];
  for (const v of rawVertices) {
    const prev = vertices[vertices.length - 1];
    if (!prev || dist(prev, v) > eps * 0.9) {
      vertices.push(v);
    }
  }
  if (vertices.length >= 2 && dist(vertices[0], vertices[vertices.length - 1]) <= eps * 0.9) {
    vertices.pop();
  }

  // Compute ellipse fit residual
  let errSum = 0;
  for (const p of iso) {
    const nx = (p.x - cx) / Math.max(1e-6, rx);
    const ny = (p.y - cy) / Math.max(1e-6, ry);
    errSum += Math.abs(Math.hypot(nx, ny) - 1);
  }
  const ellipseMeanErr = errSum / iso.length;

  // Triangle (3 vertices)
  if (vertices.length === 3 && ellipseMeanErr > 0.08) {
    return {
      kind: 'triangle',
      labelKo: '삼각형',
      points: fromIso(resamplePolygon(vertices, 10), aspectRatio, duration),
    };
  }

  // Rectangle / Square (4 vertices)
  if (vertices.length === 4 && ellipseMeanErr > 0.06) {
    // Check if roughly axis-aligned; if so snap cleanly to axis-aligned box
    const isSquare = Math.min(w, h) / Math.max(w, h) >= 0.85;
    const finalW = isSquare ? (w + h) / 2 : w;
    const finalH = isSquare ? (w + h) / 2 : h;
    const halfW = finalW / 2;
    const halfH = finalH / 2;
    const rectVerts: IsoPt[] = [
      { x: cx - halfW, y: cy - halfH },
      { x: cx + halfW, y: cy - halfH },
      { x: cx + halfW, y: cy + halfH },
      { x: cx - halfW, y: cy + halfH },
    ];
    return {
      kind: 'rectangle',
      labelKo: isSquare ? '정사각형' : '사각형',
      points: fromIso(resamplePolygon(rectVerts, 10), aspectRatio, duration),
    };
  }

  // Circle / Ellipse
  if (ellipseMeanErr <= 0.28) {
    const ratio = Math.min(rx, ry) / Math.max(rx, ry);
    const isCircle = ratio >= 0.82;
    const finalRx = isCircle ? (rx + ry) / 2 : rx;
    const finalRy = isCircle ? (rx + ry) / 2 : ry;
    const circlePts: IsoPt[] = [];
    const steps = 44;
    for (let i = 0; i <= steps; i += 1) {
      const theta = (i / steps) * Math.PI * 2;
      circlePts.push({
        x: cx + Math.cos(theta) * finalRx,
        y: cy + Math.sin(theta) * finalRy,
      });
    }
    return {
      kind: isCircle ? 'circle' : 'ellipse',
      labelKo: isCircle ? '원' : '타원',
      points: fromIso(circlePts, aspectRatio, duration),
    };
  }

  return null;
}
