/**
 * Helpers for smooth zooming: during a pinch / ctrl+wheel gesture the page stage is only
 * scaled with a CSS transform (cheap, GPU), and the real zoom is committed once at the end.
 * The anchor keeps the content point that was under the fingers (or cursor) in place.
 */

export const MIN_ZOOM = 0.5;
export const MAX_ZOOM = 4;

/** Upper bound on pixels per page canvas: keeps memory sane and stays under iPad's 16.7M px limit */
export const MAX_CANVAS_PIXELS = 12_000_000;

export function clampZoom(zoom: number): number {
  return Math.max(MIN_ZOOM, Math.min(MAX_ZOOM, Math.round(zoom * 100) / 100));
}

/**
 * Device pixel ratio for a page canvas of the given CSS size, lowered at high zoom so that a
 * single canvas never exceeds MAX_CANVAS_PIXELS.
 */
export function getCanvasDpr(
  cssWidth: number,
  cssHeight: number,
  maxDpr = 2.5,
  devicePixelRatio: number = typeof window !== 'undefined' ? window.devicePixelRatio || 1 : 1,
): number {
  const base = Math.min(devicePixelRatio || 1, maxDpr);
  const area = Math.max(1, cssWidth) * Math.max(1, cssHeight);
  const budget = Math.sqrt(MAX_CANVAS_PIXELS / area);
  return Math.max(0.25, Math.min(base, budget));
}

export interface ZoomAnchor {
  /** Page whose frame was under the focal point */
  pageId: string;
  /** Focal point as a fraction of that page frame (0..1, can be outside) */
  u: number;
  v: number;
  /** Where (client px) that content point should end up after the zoom commit */
  targetX: number;
  targetY: number;
}

export interface RectLike {
  left: number;
  top: number;
  width: number;
  height: number;
}

export function anchorFromRect(
  pageId: string,
  rect: RectLike,
  clientX: number,
  clientY: number,
): ZoomAnchor {
  return {
    pageId,
    u: (clientX - rect.left) / Math.max(1, rect.width),
    v: (clientY - rect.top) / Math.max(1, rect.height),
    targetX: clientX,
    targetY: clientY,
  };
}

/** Scroll delta that brings the anchored content point back under target after layout changed */
export function computeAnchorScrollDelta(
  anchor: ZoomAnchor,
  rectAfter: RectLike,
): { dx: number; dy: number } {
  return {
    dx: rectAfter.left + anchor.u * rectAfter.width - anchor.targetX,
    dy: rectAfter.top + anchor.v * rectAfter.height - anchor.targetY,
  };
}

/** Converts a wheel delta into a multiplicative zoom factor (mouse notches and trackpad pinches) */
export function wheelDeltaToZoomFactor(deltaY: number, deltaMode = 0): number {
  const px = deltaMode === 1 ? deltaY * 16 : deltaMode === 2 ? deltaY * 400 : deltaY;
  const clamped = Math.max(-50, Math.min(50, px));
  return Math.exp(-clamped * 0.004);
}

export interface FitPageInput {
  pageWidthPt: number;
  pageHeightPt: number;
  /** Usable viewport area (inside padding), CSS px */
  availableWidth: number;
  availableHeight: number;
  /** 2 for a two-page spread */
  pagesAcross: 1 | 2;
  /** 'page': the whole page is visible; 'width': the page fills the width */
  fitMode: 'page' | 'width';
  gap?: number;
}

const MIN_PAGE_CSS_WIDTH = 160;
const MAX_PAGE_CSS_WIDTH = 1400;

/** CSS size of a page at 100% zoom */
export function computeFitPageSize({
  pageWidthPt,
  pageHeightPt,
  availableWidth,
  availableHeight,
  pagesAcross,
  fitMode,
  gap = 14,
}: FitPageInput): { cssWidth: number; cssHeight: number } {
  const aspect = Math.max(0.05, pageHeightPt / Math.max(1, pageWidthPt));
  // A few px of slack so rounding never produces a scrollbar
  const perPageWidth = (availableWidth - gap * (pagesAcross - 1)) / pagesAcross - 4;
  const widthFit = Math.min(MAX_PAGE_CSS_WIDTH, perPageWidth);
  const heightFit = (availableHeight - 4) / aspect;
  const base = fitMode === 'width' ? widthFit : Math.min(widthFit, heightFit);
  const cssWidth = Math.max(MIN_PAGE_CSS_WIDTH, Math.floor(base));
  return { cssWidth, cssHeight: Math.round(cssWidth * aspect) };
}
