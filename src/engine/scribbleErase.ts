import type { Stroke, StrokePoint } from '../types/schema.ts';
import { hitTestStroke } from './eraser.ts';

/**
 * Scribble-to-erase: a quick back-and-forth zigzag drawn over handwriting deletes the
 * strokes it covers instead of being added as ink.
 *
 * A scribble oscillates ALONG its own long axis (left-right-left-right over a word).
 * Ordinary writing such as "mmm" or "www" oscillates across its long axis instead, so it
 * is not mistaken for a scribble.
 */

/** Points are normalised to the page; `aspect` = page width / height */
interface Vec {
  x: number;
  y: number;
}

/** Turns along the long axis: 3 turns = 4 passes (→ ← → ←) */
export const SCRIBBLE_MIN_REVERSALS = 3;
/** Path length must be at least this many times the scribble's long extent */
export const SCRIBBLE_MIN_LENGTH_RATIO = 3.2;
/** Share of a stroke's points that must lie under the scribble for it to be erased */
export const SCRIBBLE_COVERAGE = 0.6;

export interface ScribbleFrame {
  cx: number;
  cy: number;
  /** Unit long axis (isotropic page-width units) */
  ex: number;
  ey: number;
  uMin: number;
  uMax: number;
  vMin: number;
  vMax: number;
}

export interface ScribbleAnalysis {
  isScribble: boolean;
  reversals: number;
  lengthRatio: number;
  frame: ScribbleFrame | null;
}

const NOT_SCRIBBLE: ScribbleAnalysis = {
  isScribble: false,
  reversals: 0,
  lengthRatio: 0,
  frame: null,
};

/** Page-normalised → isotropic units (fractions of the page width) */
function iso(p: { x: number; y: number }, aspect: number): Vec {
  return { x: p.x, y: p.y / Math.max(1e-6, aspect) };
}

export function analyzeScribble(points: StrokePoint[], aspect: number): ScribbleAnalysis {
  if (points.length < 12) return NOT_SCRIBBLE;
  // Drop jitter so tiny wobbles are not counted as turns
  const pts: Vec[] = [];
  for (const raw of points) {
    const p = iso(raw, aspect);
    const last = pts[pts.length - 1];
    if (!last || Math.hypot(p.x - last.x, p.y - last.y) >= 0.002) pts.push(p);
  }
  if (pts.length < 8) return NOT_SCRIBBLE;

  // Principal axis (PCA) of the path
  let cx = 0;
  let cy = 0;
  for (const p of pts) {
    cx += p.x;
    cy += p.y;
  }
  cx /= pts.length;
  cy /= pts.length;
  let sxx = 0;
  let syy = 0;
  let sxy = 0;
  for (const p of pts) {
    const dx = p.x - cx;
    const dy = p.y - cy;
    sxx += dx * dx;
    syy += dy * dy;
    sxy += dx * dy;
  }
  const angle = 0.5 * Math.atan2(2 * sxy, sxx - syy);
  const ex = Math.cos(angle);
  const ey = Math.sin(angle);

  let uMin = Infinity;
  let uMax = -Infinity;
  let vMin = Infinity;
  let vMax = -Infinity;
  const us: number[] = [];
  let length = 0;
  for (let i = 0; i < pts.length; i += 1) {
    const dx = pts[i].x - cx;
    const dy = pts[i].y - cy;
    const u = dx * ex + dy * ey;
    const v = -dx * ey + dy * ex;
    us.push(u);
    uMin = Math.min(uMin, u);
    uMax = Math.max(uMax, u);
    vMin = Math.min(vMin, v);
    vMax = Math.max(vMax, v);
    if (i > 0) length += Math.hypot(pts[i].x - pts[i - 1].x, pts[i].y - pts[i - 1].y);
  }
  const span = uMax - uMin;
  // Too small to be deliberate, or so large it is more likely a drawing
  if (span < 0.02 || span > 0.6) return NOT_SCRIBBLE;

  // Direction reversals along the long axis, with hysteresis
  const hysteresis = Math.max(0.006, span * 0.3);
  let reversals = 0;
  let dir = 0;
  let lo = us[0];
  let hi = us[0];
  let extreme = us[0];
  for (const u of us) {
    if (dir === 0) {
      lo = Math.min(lo, u);
      hi = Math.max(hi, u);
      if (hi - lo >= hysteresis) {
        dir = u === hi ? 1 : -1;
        extreme = u;
      }
    } else if (dir > 0) {
      if (u > extreme) extreme = u;
      else if (extreme - u >= hysteresis) {
        reversals += 1;
        dir = -1;
        extreme = u;
      }
    } else if (u < extreme) {
      extreme = u;
    } else if (u - extreme >= hysteresis) {
      reversals += 1;
      dir = 1;
      extreme = u;
    }
  }

  const lengthRatio = length / span;
  const isScribble =
    reversals >= SCRIBBLE_MIN_REVERSALS && lengthRatio >= SCRIBBLE_MIN_LENGTH_RATIO;
  return {
    isScribble,
    reversals,
    lengthRatio,
    frame: { cx, cy, ex, ey, uMin, uMax, vMin, vMax },
  };
}

function insideFrame(p: Vec, f: ScribbleFrame, margin: number): boolean {
  const dx = p.x - f.cx;
  const dy = p.y - f.cy;
  const u = dx * f.ex + dy * f.ey;
  const v = -dx * f.ey + dy * f.ex;
  return (
    u >= f.uMin - margin &&
    u <= f.uMax + margin &&
    v >= f.vMin - margin &&
    v <= f.vMax + margin
  );
}

/**
 * Strokes a scribble should erase: mostly under the scribble's area AND actually crossed
 * by it. Returns [] when the gesture is not a scribble or covers no ink.
 */
export function findScribbleVictims(
  scribble: StrokePoint[],
  strokes: Stroke[],
  aspect: number,
): string[] {
  const analysis = analyzeScribble(scribble, aspect);
  if (!analysis.isScribble || !analysis.frame) return [];
  const f = analysis.frame;
  const margin = 0.004 + 0.15 * (f.vMax - f.vMin);
  // Cheap normalised bbox of the scribble for pre-filtering
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const p of scribble) {
    minX = Math.min(minX, p.x);
    minY = Math.min(minY, p.y);
    maxX = Math.max(maxX, p.x);
    maxY = Math.max(maxY, p.y);
  }
  const pad = 0.02;
  const step = Math.max(1, Math.floor(scribble.length / 120));

  const victims: string[] = [];
  for (const stroke of strokes) {
    const [bx0, by0, bx1, by1] = stroke.bbox;
    if (bx1 < minX - pad || bx0 > maxX + pad || by1 < minY - pad || by0 > maxY + pad) continue;
    if (stroke.points.length === 0) continue;
    let inside = 0;
    for (const p of stroke.points) if (insideFrame(iso(p, aspect), f, margin)) inside += 1;
    if (inside / stroke.points.length < SCRIBBLE_COVERAGE) continue;
    let crossed = false;
    for (let i = 0; i < scribble.length && !crossed; i += step) {
      crossed = hitTestStroke(stroke, scribble[i].x, scribble[i].y, 0.003);
    }
    if (crossed) victims.push(stroke.id);
  }
  return victims;
}
