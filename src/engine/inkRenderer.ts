import { getStroke, type StrokeOptions } from 'perfect-freehand';
import type { PenKind, Stroke, StrokePoint } from '../types/schema.ts';

function average(a: number, b: number): number {
  return (a + b) / 2;
}

/** `unit`: 1/1000 of the page width. The pointed ends are as long on the page at every zoom */
function getToolStrokeOptions(tool: PenKind, pixelSize: number, unit: number): StrokeOptions {
  switch (tool) {
    case 'fountain':
      return {
        size: pixelSize,
        thinning: 0.62,
        smoothing: 0.55,
        streamline: 0.45,
        simulatePressure: true,
        easing: (t) => t,
        start: { taper: 16 * unit, cap: true },
        end: { taper: 21 * unit, cap: true },
      };
    case 'ballpoint':
      return {
        size: pixelSize,
        thinning: 0.16,
        smoothing: 0.45,
        streamline: 0.4,
        simulatePressure: false,
        start: { taper: 0, cap: true },
        end: { taper: 0, cap: true },
      };
    case 'brush':
      return {
        size: pixelSize,
        thinning: 0.82,
        smoothing: 0.65,
        streamline: 0.55,
        simulatePressure: true,
        start: { taper: 27 * unit, cap: true },
        end: { taper: 32 * unit, cap: true },
      };
    case 'highlighter':
      return {
        size: pixelSize,
        thinning: 0,
        smoothing: 0.25,
        streamline: 0.65,
        simulatePressure: false,
        start: { taper: 0, cap: false },
        end: { taper: 0, cap: false },
      };
  }
}

export function snapPointsToStraightLine(points: StrokePoint[]): StrokePoint[] {
  if (points.length < 2) return points;
  const start = points[0];
  const rawEnd = points[points.length - 1];
  let endX = rawEnd.x;
  let endY = rawEnd.y;

  const dx = endX - start.x;
  const dy = endY - start.y;
  const dist = Math.hypot(dx, dy);
  if (dist > 0.005) {
    const angleDeg = (Math.atan2(dy, dx) * 180) / Math.PI;
    const absAngle = Math.abs(angleDeg);
    if (absAngle < 7 || absAngle > 173) {
      endY = start.y;
    } else if (Math.abs(absAngle - 90) < 7) {
      endX = start.x;
    }
  }

  return [
    start,
    {
      x: (start.x + endX) / 2,
      y: (start.y + endY) / 2,
      p: 0.5,
      t: Math.round((start.t + rawEnd.t) / 2),
    },
    {
      x: endX,
      y: endY,
      p: rawEnd.p,
      t: rawEnd.t,
    },
  ];
}

export function computeStrokeBBox(
  points: StrokePoint[],
  size: number,
  referenceWidth = 1000,
): [number, number, number, number] {
  if (points.length === 0) return [0, 0, 0, 0];
  let minX = 1;
  let minY = 1;
  let maxX = 0;
  let maxY = 0;
  for (const pt of points) {
    if (pt.x < minX) minX = pt.x;
    if (pt.y < minY) minY = pt.y;
    if (pt.x > maxX) maxX = pt.x;
    if (pt.y > maxY) maxY = pt.y;
  }
  const pad = Math.max(0.004, (size / referenceWidth) * 0.9);
  return [
    Math.max(0, minX - pad),
    Math.max(0, minY - pad),
    Math.min(1, maxX + pad),
    Math.min(1, maxY + pad),
  ];
}

export function pointsToSvgPath(outlinePoints: number[][]): string {
  const len = outlinePoints.length;
  if (len === 0) return '';
  if (len === 1) {
    const [x, y] = outlinePoints[0];
    return `M ${x.toFixed(2)} ${y.toFixed(2)} L ${x.toFixed(2)} ${y.toFixed(2)} Z`;
  }

  const first = outlinePoints[0];
  const last = outlinePoints[len - 1];
  const startX = average(last[0], first[0]);
  const startY = average(last[1], first[1]);
  const parts: string[] = [`M ${startX.toFixed(2)} ${startY.toFixed(2)}`];

  for (let i = 0; i < len; i += 1) {
    const curr = outlinePoints[i];
    const next = outlinePoints[(i + 1) % len];
    const midX = average(curr[0], next[0]);
    const midY = average(curr[1], next[1]);
    parts.push(`Q ${curr[0].toFixed(2)} ${curr[1].toFixed(2)} ${midX.toFixed(2)} ${midY.toFixed(2)}`);
  }

  parts.push('Z');
  return parts.join(' ');
}

export function buildStrokeOutline(
  stroke: Pick<Stroke, 'tool' | 'size' | 'points' | 'straightLine'>,
  width: number,
  height: number,
): number[][] {
  const effectivePoints =
    stroke.straightLine && stroke.points.length >= 2
      ? snapPointsToStraightLine(stroke.points)
      : stroke.points;

  if (effectivePoints.length === 0) return [];

  const scaleFactor = width / 1000;
  const pixelSize = Math.max(0.45, stroke.size * scaleFactor);

  // If straight-line highlighter, draw a clean uniform rectangular ribbon
  if (stroke.straightLine && stroke.tool === 'highlighter' && effectivePoints.length >= 2) {
    const p0 = effectivePoints[0];
    const p1 = effectivePoints[effectivePoints.length - 1];
    const x0 = p0.x * width;
    const y0 = p0.y * height;
    const x1 = p1.x * width;
    const y1 = p1.y * height;
    const dx = x1 - x0;
    const dy = y1 - y0;
    const len = Math.hypot(dx, dy) || 1;
    const nx = (-dy / len) * (pixelSize * 0.5);
    const ny = (dx / len) * (pixelSize * 0.5);
    return [
      [x0 + nx, y0 + ny],
      [x1 + nx, y1 + ny],
      [x1 - nx, y1 - ny],
      [x0 - nx, y0 - ny],
    ];
  }

  const inputPoints = effectivePoints.map((pt) => [pt.x * width, pt.y * height, pt.p]);
  if (inputPoints.length === 1) {
    const [x, y, p] = inputPoints[0];
    inputPoints.push([x + 0.05, y + 0.05, p]);
  }

  const options = getToolStrokeOptions(stroke.tool, pixelSize, scaleFactor);
  return getStroke(inputPoints, options);
}

interface CachedStrokeGeometry {
  outline: number[][];
  path: Path2D | null;
  straightRibbon: boolean;
}

const strokeGeomCache = new WeakMap<object, Map<string, CachedStrokeGeometry>>();

function getCachedStrokeGeometry(
  stroke: Stroke,
  width: number,
  height: number,
): CachedStrokeGeometry {
  let byDims = strokeGeomCache.get(stroke);
  if (!byDims) {
    byDims = new Map<string, CachedStrokeGeometry>();
    strokeGeomCache.set(stroke, byDims);
  }
  const key = `${Math.round(width)}x${Math.round(height)}`;
  const cached = byDims.get(key);
  if (cached) return cached;

  const outline = buildStrokeOutline(stroke, width, height);
  const straightRibbon = Boolean(
    stroke.straightLine && stroke.tool === 'highlighter' && outline.length === 4,
  );
  const path =
    !straightRibbon && typeof Path2D !== 'undefined' && outline.length > 0
      ? new Path2D(pointsToSvgPath(outline))
      : null;

  const entry: CachedStrokeGeometry = { outline, path, straightRibbon };
  if (byDims.size >= 3) {
    const oldestKey = byDims.keys().next().value;
    if (oldestKey !== undefined) {
      byDims.delete(oldestKey);
    }
  }
  byDims.set(key, entry);
  return entry;
}

export function renderStrokeToCanvas(
  ctx: CanvasRenderingContext2D,
  stroke: Stroke,
  pageWidthPx: number,
  pageHeightPx: number,
  _isNightInverted = false,
): void {
  const { outline, path, straightRibbon } = getCachedStrokeGeometry(
    stroke,
    pageWidthPx,
    pageHeightPx,
  );
  if (outline.length === 0) return;

  ctx.save();
  ctx.globalCompositeOperation = 'source-over';
  ctx.globalAlpha = stroke.opacity;

  ctx.fillStyle = stroke.color;

  if (straightRibbon) {
    ctx.beginPath();
    ctx.moveTo(outline[0][0], outline[0][1]);
    ctx.lineTo(outline[1][0], outline[1][1]);
    ctx.lineTo(outline[2][0], outline[2][1]);
    ctx.lineTo(outline[3][0], outline[3][1]);
    ctx.closePath();
    ctx.fill();
    ctx.restore();
    return;
  }

  if (path) {
    ctx.fill(path);
  } else {
    ctx.beginPath();
    ctx.moveTo(outline[0][0], outline[0][1]);
    for (let i = 1; i < outline.length; i += 1) {
      ctx.lineTo(outline[i][0], outline[i][1]);
    }
    ctx.closePath();
    ctx.fill();
  }
  ctx.restore();
}

export function getStrokeSvgPath(stroke: Stroke, widthPt: number, heightPt: number): string {
  const outline = buildStrokeOutline(stroke, widthPt, heightPt);
  if (outline.length === 0) return '';
  if (stroke.straightLine && stroke.tool === 'highlighter' && outline.length === 4) {
    return (
      `M ${outline[0][0].toFixed(2)} ${outline[0][1].toFixed(2)} ` +
      `L ${outline[1][0].toFixed(2)} ${outline[1][1].toFixed(2)} ` +
      `L ${outline[2][0].toFixed(2)} ${outline[2][1].toFixed(2)} ` +
      `L ${outline[3][0].toFixed(2)} ${outline[3][1].toFixed(2)} Z`
    );
  }
  return pointsToSvgPath(outline);
}

/** Strokes to draw on top when `next` only adds to what is already drawn; null: draw it all again */
export function strokesToAdd(drawn: Stroke[], next: Stroke[]): Stroke[] | null {
  if (next.length < drawn.length) return null;
  for (let i = 0; i < drawn.length; i += 1) if (drawn[i] !== next[i]) return null;
  return next.slice(drawn.length);
}
