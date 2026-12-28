import { useLayoutEffect, useRef, type ReactNode } from 'react';
import { placeSelectionBar, visiblePagePart, type PxBox } from '../../engine/selectionBar.ts';

/** Height the page bar (.editor-bottom-hud) takes at the bottom of the canvas */
const PAGE_BAR_PX = 62;

/**
 * Holds the toolbar of a selection and keeps it where it can be used: the page clips what leaves
 * it, and a zoomed page is only partly on screen.
 */
export function SelectionBarDock({
  box,
  origin,
  pageWidth,
  pageHeight,
  gapAbove,
  gapBelow,
  maxWidth = Infinity,
  children,
}: {
  /** The selection, in page px */
  box: PxBox;
  /** Top left of the dock's offset parent, in page px */
  origin: { left: number; top: number };
  pageWidth: number;
  pageHeight: number;
  gapAbove?: number;
  gapBelow?: number;
  maxWidth?: number;
  children: ReactNode;
}) {
  const ref = useRef<HTMLDivElement>(null);
  // After every render: the selection, the page and the toolbar's own size can all change
  useLayoutEffect(() => {
    const dock = ref.current;
    if (!dock) return;
    const page = dock.closest('.page-frame')?.getBoundingClientRect();
    const view = dock.closest('.canvas-viewport')?.getBoundingClientRect();
    const visible =
      page && view ? visiblePagePart(page, view, PAGE_BAR_PX) : { left: 0, top: 0, right: pageWidth, bottom: pageHeight };
    dock.style.maxWidth = `${Math.min(maxWidth, visible.right - visible.left - 8)}px`;
    const at = placeSelectionBar(
      box,
      { width: dock.offsetWidth, height: dock.offsetHeight },
      { width: pageWidth, height: pageHeight },
      { visible, gapAbove, gapBelow },
    );
    dock.style.left = `${at.left - origin.left}px`;
    dock.style.top = `${at.top - origin.top}px`;
  });
  return (
    // The layer around it lets the pen through
    <div ref={ref} className="selection-bar-dock" style={{ pointerEvents: 'auto' }}>
      {children}
    </div>
  );
}
