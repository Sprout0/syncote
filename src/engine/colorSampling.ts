/**
 * Eyedropper helpers: pick the visible colour at a point on a page.
 * The page is a stack (background → below-ink elements → ink → above-ink elements);
 * the topmost layer with enough coverage at that point wins.
 */

export interface Rgba {
  r: number;
  g: number;
  b: number;
  a: number;
}

/** Layers with less coverage than this (0..255) are treated as see-through */
export const MIN_SAMPLE_ALPHA = 40;

export function rgbToHex(r: number, g: number, b: number): string {
  const h = (v: number) =>
    Math.max(0, Math.min(255, Math.round(v)))
      .toString(16)
      .padStart(2, '0');
  return `#${h(r)}${h(g)}${h(b)}`;
}

/** First sample (top-down) that is opaque enough, as #rrggbb; null if all are see-through */
export function pickTopColor(samplesTopDown: (Rgba | null)[]): string | null {
  for (const s of samplesTopDown) {
    if (s && s.a >= MIN_SAMPLE_ALPHA) return rgbToHex(s.r, s.g, s.b);
  }
  return null;
}

export interface RotatedBox {
  /** CSS px, top-left before rotation */
  left: number;
  top: number;
  width: number;
  height: number;
  /** Degrees, clockwise (CSS), about the centre */
  rotation: number;
}

/** Position of a point inside a rotated box as fractions (0..1), or null when outside */
export function pointInRotatedBox(
  px: number,
  py: number,
  box: RotatedBox,
): { u: number; v: number } | null {
  const cx = box.left + box.width / 2;
  const cy = box.top + box.height / 2;
  const rad = (-box.rotation * Math.PI) / 180;
  const dx = px - cx;
  const dy = py - cy;
  const rx = dx * Math.cos(rad) - dy * Math.sin(rad);
  const ry = dx * Math.sin(rad) + dy * Math.cos(rad);
  const u = (rx + box.width / 2) / Math.max(1e-6, box.width);
  const v = (ry + box.height / 2) / Math.max(1e-6, box.height);
  if (u < 0 || u > 1 || v < 0 || v > 1) return null;
  return { u, v };
}

/**
 * Maps a fractional point in a box to image pixels for `object-fit: contain`
 * (the image is letterboxed inside the box). Null when the point is in the empty margin.
 */
export function boxPointToContainedImagePixel(
  u: number,
  v: number,
  boxW: number,
  boxH: number,
  naturalW: number,
  naturalH: number,
): { x: number; y: number } | null {
  if (naturalW <= 0 || naturalH <= 0 || boxW <= 0 || boxH <= 0) return null;
  const scale = Math.min(boxW / naturalW, boxH / naturalH);
  const drawW = naturalW * scale;
  const drawH = naturalH * scale;
  const offX = (boxW - drawW) / 2;
  const offY = (boxH - drawH) / 2;
  const bx = u * boxW - offX;
  const by = v * boxH - offY;
  if (bx < 0 || by < 0 || bx > drawW || by > drawH) return null;
  return {
    x: Math.min(naturalW - 1, Math.max(0, Math.floor(bx / scale))),
    y: Math.min(naturalH - 1, Math.max(0, Math.floor(by / scale))),
  };
}

/** Keeps the most recent colours first, unique (case-insensitive), at most `max` */
export function pushRecentColor(list: string[], color: string, max = 8): string[] {
  const c = color.toLowerCase();
  if (!/^#[0-9a-f]{6}$/.test(c)) return list;
  return [c, ...list.filter((x) => x.toLowerCase() !== c)].slice(0, max);
}

let probeCtx: CanvasRenderingContext2D | null | undefined;

/** Reads one pixel of a canvas or loaded image (DOM only); null when unavailable */
export function readSourcePixel(
  source: CanvasImageSource,
  sx: number,
  sy: number,
): Rgba | null {
  try {
    if (probeCtx === undefined) {
      const c = document.createElement('canvas');
      c.width = 1;
      c.height = 1;
      probeCtx = c.getContext('2d', { willReadFrequently: true });
    }
    if (!probeCtx) return null;
    probeCtx.clearRect(0, 0, 1, 1);
    probeCtx.drawImage(source, Math.floor(sx), Math.floor(sy), 1, 1, 0, 0, 1, 1);
    const d = probeCtx.getImageData(0, 0, 1, 1).data;
    return { r: d[0], g: d[1], b: d[2], a: d[3] };
  } catch {
    return null;
  }
}

/** Pixel of a page-sized canvas at a fractional page position (canvas resolution may differ) */
export function readCanvasAtFraction(
  canvas: HTMLCanvasElement | null,
  fx: number,
  fy: number,
): Rgba | null {
  if (!canvas || canvas.width < 1 || canvas.height < 1) return null;
  if (fx < 0 || fy < 0 || fx > 1 || fy > 1) return null;
  return readSourcePixel(
    canvas,
    Math.min(canvas.width - 1, fx * canvas.width),
    Math.min(canvas.height - 1, fy * canvas.height),
  );
}
