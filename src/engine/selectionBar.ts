export interface PxBox {
  left: number;
  top: number;
  right: number;
  bottom: number;
}
interface Size {
  width: number;
  height: number;
}

const EDGE = 4;
/** Room above the selection for its rotate handle */
const GAP_ABOVE = 34;
const GAP_BELOW = 14;

/**
 * Where the selection's toolbar goes (page px): above, else below, always inside the page and
 * inside the part of it that is on screen
 */
export function placeSelectionBar(
  selection: PxBox,
  bar: Size,
  page: Size,
  opts: { visible?: PxBox; gapAbove?: number; gapBelow?: number } = {},
): { left: number; top: number } {
  const area = opts.visible ?? { left: 0, top: 0, right: page.width, bottom: page.height };
  const left = Math.max(area.left + EDGE, Math.min(selection.left, area.right - bar.width - EDGE));
  const lowest = area.bottom - EDGE - bar.height;
  const above = selection.top - (opts.gapAbove ?? GAP_ABOVE) - bar.height;
  const below = selection.bottom + (opts.gapBelow ?? GAP_BELOW);
  const top = above >= area.top + EDGE ? above : below <= lowest ? below : area.top + EDGE;
  return { left, top: Math.max(area.top + EDGE, Math.min(top, lowest)) };
}

/**
 * The part of a page that is on screen, in page px. `page` and `view` are client rectangles;
 * `bottomPx` of the view is taken by the page bar. The whole page when that says nothing
 * (nothing of the page is visible, or there is no layout).
 */
export function visiblePagePart(page: PxBox, view: PxBox, bottomPx: number): PxBox {
  const width = page.right - page.left;
  const height = page.bottom - page.top;
  const part = {
    left: Math.max(0, view.left - page.left),
    top: Math.max(0, view.top - page.top),
    right: Math.min(width, view.right - page.left),
    bottom: Math.min(height, view.bottom - bottomPx - page.top),
  };
  return part.right - part.left < 40 || part.bottom - part.top < 40
    ? { left: 0, top: 0, right: width, bottom: height }
    : part;
}

/** Middle of the rotate handle, away from the edge of its box */
const HANDLE_OUT = 14;
const HANDLE_RADIUS = 10;

/** The rotate handle sits above its box, or below it when only that is on the page */
export function rotateHandleBelow(
  box: { x: number; y: number; w: number; h: number },
  deg: number | undefined,
  page: Size,
): boolean {
  const rad = ((deg ?? 0) * Math.PI) / 180;
  const reach = box.h / 2 + HANDLE_OUT;
  const onPage = (dir: 1 | -1) => {
    const x = box.x + box.w / 2 + dir * Math.sin(rad) * reach;
    const y = box.y + box.h / 2 - dir * Math.cos(rad) * reach;
    return (
      x >= HANDLE_RADIUS && x <= page.width - HANDLE_RADIUS && y >= HANDLE_RADIUS && y <= page.height - HANDLE_RADIUS
    );
  };
  return !onPage(1) && onPage(-1);
}

/** Outer box of a box rotated around its centre */
export function rotatedBounds(box: { x: number; y: number; w: number; h: number }, deg = 0): PxBox {
  const rad = (deg * Math.PI) / 180;
  const [cos, sin] = [Math.abs(Math.cos(rad)), Math.abs(Math.sin(rad))];
  const halfW = (box.w * cos + box.h * sin) / 2;
  const halfH = (box.w * sin + box.h * cos) / 2;
  const [cx, cy] = [box.x + box.w / 2, box.y + box.h / 2];
  return { left: cx - halfW, top: cy - halfH, right: cx + halfW, bottom: cy + halfH };
}
