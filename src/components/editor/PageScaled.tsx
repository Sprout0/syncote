import type { CSSProperties, ReactNode } from 'react';

/** Width of the page in the sizes used inside PageScaled (the unit of text sizes, too) */
export const PAGE_UNITS = 1000;

/**
 * Content of a box on the page. It is laid out once, for a page 1000px wide, and then scaled to
 * the page on the screen: every size in it, line breaks included, keeps its proportion to the
 * page at any zoom. Controls (handles, toolbars) stay outside, so they keep their size.
 */
export function PageScaled({
  w,
  h,
  pageWidth,
  className,
  style,
  children,
}: {
  /** Size of the box in page units */
  w: number;
  h: number;
  /** Width of the page on the screen, in CSS px */
  pageWidth: number;
  className?: string;
  style?: CSSProperties;
  children: ReactNode;
}) {
  return (
    <div
      className={`page-scaled ${className ?? ''}`}
      style={{ ...style, width: w, height: h, transform: `scale(${pageWidth / PAGE_UNITS})` }}
    >
      {children}
    </div>
  );
}
