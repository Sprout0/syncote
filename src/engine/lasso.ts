import type {
  PageElement,
  StickerItem,
  Stroke,
} from '../types/schema.ts';
import { clampNormalized, createId } from '../utils/pageOps.ts';
import { computeStrokeBBox } from './inkRenderer.ts';
import { isLocked } from './elementLock.ts';
import { normalizeElementOrder } from './elementOrder.ts';

export interface Point2D {
  x: number;
  y: number;
}

export function isPointInPolygon(x: number, y: number, poly: Point2D[]): boolean {
  if (poly.length < 3) return false;
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const xi = poly[i].x;
    const yi = poly[i].y;
    const xj = poly[j].x;
    const yj = poly[j].y;

    const intersect =
      yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi + 1e-12) + xi;
    if (intersect) inside = !inside;
  }
  return inside;
}

export function selectItemsInLasso(
  polygon: Point2D[],
  strokes: Stroke[],
  elements: PageElement[],
): {
  strokeIds: string[];
  elementIds: string[];
  bbox: [number, number, number, number] | null;
} {
  if (polygon.length < 3) {
    return { strokeIds: [], elementIds: [], bbox: null };
  }

  const strokeIds: string[] = [];
  const elementIds: string[] = [];

  let minX = 1;
  let minY = 1;
  let maxX = 0;
  let maxY = 0;
  let any = false;

  const expandBBox = (bMinX: number, bMinY: number, bMaxX: number, bMaxY: number) => {
    any = true;
    if (bMinX < minX) minX = bMinX;
    if (bMinY < minY) minY = bMinY;
    if (bMaxX > maxX) maxX = bMaxX;
    if (bMaxY > maxY) maxY = bMaxY;
  };

  for (const stroke of strokes) {
    const hit = stroke.points.some((pt) => isPointInPolygon(pt.x, pt.y, polygon));
    if (hit) {
      strokeIds.push(stroke.id);
      expandBBox(stroke.bbox[0], stroke.bbox[1], stroke.bbox[2], stroke.bbox[3]);
    }
  }

  for (const el of elements) {
    if (isLocked(el)) continue;
    const cx = el.x + el.w / 2;
    const cy = el.y + el.h / 2;
    const corners: Point2D[] = [
      { x: el.x, y: el.y },
      { x: el.x + el.w, y: el.y },
      { x: el.x + el.w, y: el.y + el.h },
      { x: el.x, y: el.y + el.h },
    ];
    const cornerHits = corners.filter((c) => isPointInPolygon(c.x, c.y, polygon)).length;
    if (isPointInPolygon(cx, cy, polygon) || cornerHits >= 2) {
      elementIds.push(el.id);
      expandBBox(el.x, el.y, el.x + el.w, el.y + el.h);
    }
  }

  return {
    strokeIds,
    elementIds,
    bbox: any ? [minX, minY, maxX, maxY] : null,
  };
}

export interface SelectionTransform {
  dx?: number;
  dy?: number;
  scaleX?: number;
  scaleY?: number;
  originX?: number;
  originY?: number;
  rotateDeg?: number;
  pageAspectRatio?: number;
  recolorHex?: string;
  /** Makes selected ink thicker or thinner in place */
  strokeSizeFactor?: number;
}

export function transformSelectedItems(
  strokes: Stroke[],
  elements: PageElement[],
  selectedStrokeIds: Set<string>,
  selectedElementIds: Set<string>,
  transform: SelectionTransform,
): { strokes: Stroke[]; elements: PageElement[]; bbox: [number, number, number, number] | null } {
  const dx = transform.dx ?? 0;
  const dy = transform.dy ?? 0;
  const scaleX = transform.scaleX ?? 1;
  const scaleY = transform.scaleY ?? 1;
  const ox = transform.originX ?? 0.5;
  const oy = transform.originY ?? 0.5;
  const rad = ((transform.rotateDeg ?? 0) * Math.PI) / 180;
  const aspect = transform.pageAspectRatio && transform.pageAspectRatio > 0 ? transform.pageAspectRatio : 0.707;
  const cos = Math.cos(rad);
  const sin = Math.sin(rad);

  const transformPoint = (x: number, y: number): Point2D => {
    let px = ox + (x - ox) * scaleX;
    let py = oy + (y - oy) * scaleY;
    if (rad !== 0) {
      const rx = (px - ox) * aspect;
      const ry = py - oy;
      const nrx = rx * cos - ry * sin;
      const nry = rx * sin + ry * cos;
      px = ox + nrx / aspect;
      py = oy + nry;
    }
    return {
      x: clampNormalized(px + dx),
      y: clampNormalized(py + dy),
    };
  };

  let minX = 1;
  let minY = 1;
  let maxX = 0;
  let maxY = 0;
  let any = false;

  const nextStrokes = strokes.map((stroke) => {
    if (!selectedStrokeIds.has(stroke.id)) return stroke;
    const nextPts = stroke.points.map((pt) => {
      const mapped = transformPoint(pt.x, pt.y);
      return { ...pt, x: mapped.x, y: mapped.y };
    });
    const avgScale = (Math.abs(scaleX) + Math.abs(scaleY)) / 2;
    const nextSize = Math.max(1, Math.min(60, stroke.size * avgScale * (transform.strokeSizeFactor ?? 1)));
    const nextBBox = computeStrokeBBox(nextPts, nextSize);
    any = true;
    minX = Math.min(minX, nextBBox[0]);
    minY = Math.min(minY, nextBBox[1]);
    maxX = Math.max(maxX, nextBBox[2]);
    maxY = Math.max(maxY, nextBBox[3]);
    return {
      ...stroke,
      color: transform.recolorHex ?? stroke.color,
      size: nextSize,
      points: nextPts,
      bbox: nextBBox,
    };
  });

  const nextElements = elements.map((el) => {
    if (!selectedElementIds.has(el.id)) return el;
    const center = transformPoint(el.x + el.w / 2, el.y + el.h / 2);
    let nextW: number;
    let nextH: number;
    if (el.kind === 'image' || el.kind === 'sticker') {
      const safeOrigW = Math.max(0.01, el.w);
      const safeOrigH = Math.max(0.01, el.h);
      const uniformScale = (Math.abs(scaleX) + Math.abs(scaleY)) / 2;
      const maxFactor = Math.min(0.96 / safeOrigW, 0.96 / safeOrigH);
      const minFactor = Math.max(0.03 / safeOrigW, 0.02 / safeOrigH);
      const applied = Math.max(minFactor, Math.min(maxFactor, uniformScale));
      nextW = el.w * applied;
      nextH = el.h * applied;
    } else {
      nextW = Math.max(0.03, Math.min(0.96, el.w * Math.abs(scaleX)));
      nextH = Math.max(0.02, Math.min(0.96, el.h * Math.abs(scaleY)));
    }
    const nextX = Math.max(0, Math.min(1 - nextW, center.x - nextW / 2));
    const nextY = Math.max(0, Math.min(1 - nextH, center.y - nextH / 2));
    const nextRot = ((el.rotation ?? 0) + (transform.rotateDeg ?? 0)) % 360;

    any = true;
    minX = Math.min(minX, nextX);
    minY = Math.min(minY, nextY);
    maxX = Math.max(maxX, nextX + nextW);
    maxY = Math.max(maxY, nextY + nextH);

    if (el.kind === 'text') {
      return {
        ...el,
        x: nextX,
        y: nextY,
        w: nextW,
        h: nextH,
        rotation: nextRot,
        color: transform.recolorHex ?? el.color,
      };
    }
    return {
      ...el,
      x: nextX,
      y: nextY,
      w: nextW,
      h: nextH,
      rotation: nextRot,
    };
  });

  return {
    strokes: nextStrokes,
    elements: nextElements,
    bbox: any ? [minX, minY, maxX, maxY] : null,
  };
}

export function createVectorStickerFromStrokes(
  selectedStrokes: Stroke[],
  name: string,
  pageAspectRatio = 0.707,
): StickerItem | null {
  if (selectedStrokes.length === 0) return null;

  let minX = 1;
  let minY = 1;
  let maxX = 0;
  let maxY = 0;
  for (const s of selectedStrokes) {
    minX = Math.min(minX, s.bbox[0]);
    minY = Math.min(minY, s.bbox[1]);
    maxX = Math.max(maxX, s.bbox[2]);
    maxY = Math.max(maxY, s.bbox[3]);
  }

  const w = Math.max(0.02, maxX - minX);
  const h = Math.max(0.02, maxY - minY);
  const pad = 0.06;
  const span = 1 - pad * 2;

  const normalizedStrokes: Stroke[] = selectedStrokes.map((s) => {
    const pts = s.points.map((pt) => ({
      ...pt,
      x: clampNormalized(pad + ((pt.x - minX) / w) * span),
      y: clampNormalized(pad + ((pt.y - minY) / h) * span),
    }));
    const scaledSize = Math.max(2, Math.min(48, (s.size / w) * 0.9));
    return {
      ...s,
      id: createId('sstk'),
      size: scaledSize,
      points: pts,
      bbox: computeStrokeBBox(pts, scaledSize),
    };
  });

  const aspect = Math.max(0.25, Math.min(4, (w * pageAspectRatio) / h));

  return {
    id: createId('sticker'),
    name: name.trim() || '내 필기 스티커',
    category: '내 스티커',
    kind: 'strokes',
    strokes: normalizedStrokes,
    aspectRatio: aspect,
    createdAt: Date.now(),
  };
}

/**
 * Hit-test page elements in normalized coordinates from topmost (last) to bottommost (first),
 * accounting for element rotation around center in page-aspect-corrected coordinates.
 */
export function findHitElementAtPoint(
  elements: PageElement[],
  xNorm: number,
  yNorm: number,
  pageAspect = 0.707,
): PageElement | null {
  const aspect = Math.max(0.1, pageAspect);
  // Front-most first: above-ink elements, then below-ink elements (array order = z-order)
  const ordered = normalizeElementOrder(elements);
  for (let i = ordered.length - 1; i >= 0; i--) {
    const el = ordered[i];
    const cx = el.x + el.w / 2;
    const cy = el.y + el.h / 2;
    const dxIso = (xNorm - cx) * aspect;
    const dyIso = yNorm - cy;
    const rad = -((el.rotation ?? 0) * Math.PI) / 180;
    const cos = Math.cos(rad);
    const sin = Math.sin(rad);
    const lxIso = dxIso * cos - dyIso * sin;
    const lyIso = dxIso * sin + dyIso * cos;
    const halfWIso = (el.w * aspect) / 2;
    const halfHIso = el.h / 2;
    if (Math.abs(lxIso) <= halfWIso && Math.abs(lyIso) <= halfHIso) {
      return el;
    }
  }
  return null;
}

/**
 * Compute resized normalized element dimensions from bottom-right pointer drag deltas,
 * projecting into the element's rotated frame and strictly preserving image/sticker aspect ratios
 * at page boundaries.
 */
export function computeResizedElementBox(params: {
  kind: PageElement['kind'];
  origX: number;
  origY: number;
  origW: number;
  origH: number;
  origRot?: number;
  dxPx: number;
  dyPx: number;
  cssWidth: number;
  cssHeight: number;
}): { w: number; h: number } {
  const {
    kind,
    origX,
    origY,
    origW,
    origH,
    origRot = 0,
    dxPx,
    dyPx,
    cssWidth,
    cssHeight,
  } = params;

  if (cssWidth <= 0 || cssHeight <= 0) {
    return { w: origW, h: origH };
  }

  const rad = (origRot * Math.PI) / 180;
  const cos = Math.cos(rad);
  const sin = Math.sin(rad);
  const localDxPx = dxPx * cos + dyPx * sin;
  const localDyPx = -dxPx * sin + dyPx * cos;

  const dw = localDxPx / cssWidth;
  const dh = localDyPx / cssHeight;

  if (kind === 'image' || kind === 'sticker') {
    const safeOrigW = Math.max(0.01, origW);
    const ratio = origH / safeOrigW;
    const minW = Math.min(safeOrigW, Math.max(0.04, 0.03 / Math.max(0.2, ratio)));
    const maxWByX = Math.max(minW, 1 - origX);
    const maxWByY = Math.max(minW, (1 - origY) / Math.max(1e-6, ratio));
    const maxW = Math.max(minW, Math.min(maxWByX, maxWByY));

    const relW = dw / safeOrigW;
    const relH = dh / Math.max(0.01, origH);
    const desiredW =
      Math.abs(relW) >= Math.abs(relH) ? origW + dw : origW * (1 + relH);
    const nextW = Math.max(minW, Math.min(maxW, desiredW));
    const nextH = nextW * ratio;
    return { w: nextW, h: nextH };
  }

  const minW = kind === 'tape' ? 0.04 : 0.06;
  const minH = kind === 'tape' ? 0.018 : 0.03;
  const maxW = Math.max(minW, 1 - origX);
  const maxH = Math.max(minH, 1 - origY);

  return {
    w: Math.max(minW, Math.min(maxW, origW + dw)),
    h: Math.max(minH, Math.min(maxH, origH + dh)),
  };
}

