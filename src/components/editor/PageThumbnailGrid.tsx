import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { Bookmark, Check } from 'lucide-react';
import type { PDFDocumentProxy } from 'pdfjs-dist/types/src/display/api';
import {
  clearThumbnailQueue,
  getCachedThumbnail,
  requestThumbnail,
  subscribeThumbnails,
  thumbnailKey,
  thumbnailSize,
} from '../../engine/pageThumbnail.ts';
import type { TrackerNotebook } from '../../engine/trackerRender.ts';
import type { NotebookMeta, PageData, PageRef } from '../../types/schema.ts';

interface PageThumbnailGridProps {
  notebook: NotebookMeta;
  docFor: (page: PageRef) => PDFDocumentProxy | null;
  pagesData: Record<string, PageData | undefined>;
  currentPageId: string | null;
  onJumpToPageId: (pageId: string) => void;
  /** Same semantics as reorderPages: the page ends up at `toIndex` */
  onMovePage: (fromIndex: number, toIndex: number) => void;
  /** While choosing several pages: the chosen ones. A tap then calls `onToggleSelect` instead. */
  selected?: ReadonlySet<string> | null;
  onToggleSelect?: (pageId: string) => void;
}

/** Press this long (without moving) to pick a page up */
export const THUMB_LONG_PRESS_MS = 380;
const MOVE_CANCEL_PX = 8;

function useThumbnailUrl(pageId: string, key: string): string | null {
  return useSyncExternalStore(subscribeThumbnails, () => getCachedThumbnail(pageId, key).url);
}

function ThumbCell({
  page,
  index,
  data,
  pdfDoc,
  nb,
  isCurrent,
  dateLabel,
  dragState,
  isSelected,
  onPress,
}: {
  page: PageRef;
  index: number;
  data: PageData | undefined;
  pdfDoc: PDFDocumentProxy | null;
  nb: TrackerNotebook;
  isCurrent: boolean;
  dateLabel: string | null;
  dragState: 'none' | 'source' | 'target';
  /** null: not choosing pages */
  isSelected: boolean | null;
  onPress: (e: React.PointerEvent<HTMLButtonElement>, index: number) => void;
}) {
  const ref = useRef<HTMLButtonElement>(null);
  const [visible, setVisible] = useState(false);
  const key = thumbnailKey(page, data, Boolean(pdfDoc), nb);
  const url = useThumbnailUrl(page.pageId, key);
  const { w, h } = thumbnailSize(page, 100);

  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    if (typeof IntersectionObserver === 'undefined') {
      setVisible(true); // oxlint-disable-line react/set-state-in-effect
      return;
    }
    const io = new IntersectionObserver(
      (entries) => setVisible(entries.some((en) => en.isIntersecting)),
      { rootMargin: '200px 0px' },
    );
    io.observe(el);
    return () => io.disconnect();
  }, []);

  useEffect(() => {
    if (visible) requestThumbnail(page, data, pdfDoc, undefined, nb);
  }, [visible, page, data, pdfDoc, nb, key]);

  return (
    <button
      ref={ref}
      type="button"
      className={`thumb-cell ${isCurrent && isSelected === null ? 'is-current' : ''} ${
        dragState === 'source' ? 'is-drag-source' : ''
      } ${dragState === 'target' ? 'is-drop-target' : ''} ${isSelected ? 'is-selected' : ''}`}
      data-grid-index={index}
      data-page-id={page.pageId}
      aria-label={
        isSelected === null ? `${index + 1}쪽으로 이동 (길게 눌러 끌면 순서 바꾸기)` : `${index + 1}쪽 선택`
      }
      aria-pressed={isSelected ?? undefined}
      onPointerDown={(e) => onPress(e, index)}
      onContextMenu={(e) => e.preventDefault()}
    >
      <span className="thumb-paper" style={{ aspectRatio: `${w} / ${h}` }}>
        {url ? (
          <img src={url} alt="" draggable={false} />
        ) : (
          <span className="thumb-placeholder" aria-hidden="true" />
        )}
        {isSelected !== null && (
          <span className="thumb-check" aria-hidden="true">
            {isSelected && <Check size={13} strokeWidth={3} />}
          </span>
        )}
        {page.bookmarked && (
          <span className="thumb-bookmark" aria-label="북마크">
            <Bookmark size={11} fill="currentColor" />
          </span>
        )}
      </span>
      <span className="thumb-label">
        {index + 1}
        {dateLabel && <span className="thumb-date">{dateLabel}</span>}
      </span>
    </button>
  );
}

/** Page previews in a grid; tap to open, long-press + drag to reorder (touch, pen, mouse) */
export function PageThumbnailGrid({
  notebook,
  docFor,
  pagesData,
  currentPageId,
  onJumpToPageId,
  onMovePage,
  selected = null,
  onToggleSelect,
}: PageThumbnailGridProps) {
  const gridRef = useRef<HTMLDivElement>(null);
  const pressRef = useRef<{
    index: number;
    pointerId: number;
    startX: number;
    startY: number;
    target: HTMLElement;
    timer: ReturnType<typeof setTimeout> | null;
    cancelled: boolean;
  } | null>(null);
  const draggingRef = useRef(false);
  type DragState = { from: number; over: number; x: number; y: number };
  const [drag, setDragState] = useState<DragState | null>(null);
  const dragRef = useRef<DragState | null>(null);
  const setDrag = (next: DragState | null) => {
    dragRef.current = next;
    setDragState(next);
  };
  const autoScrollRef = useRef<number | null>(null);

  // mm-dd of the first diary date mapped to each page
  const dateByPage: Record<string, string> = {};
  for (const [date, pageId] of Object.entries(notebook.dateMap)) {
    if (!dateByPage[pageId] || date < dateByPage[pageId]) dateByPage[pageId] = date;
  }

  // While dragging, the page must not scroll under the finger
  useEffect(() => {
    const el = gridRef.current;
    if (!el) return;
    const onTouchMove = (e: TouchEvent) => {
      if (draggingRef.current && e.cancelable) e.preventDefault();
    };
    el.addEventListener('touchmove', onTouchMove, { passive: false });
    return () => el.removeEventListener('touchmove', onTouchMove);
  }, []);

  useEffect(
    () => () => {
      clearThumbnailQueue();
      // Drawer closed mid-press or mid-drag: stop the long-press timer and auto-scroll
      const p = pressRef.current;
      if (p?.timer) clearTimeout(p.timer);
      pressRef.current = null;
      if (autoScrollRef.current !== null) cancelAnimationFrame(autoScrollRef.current);
      autoScrollRef.current = null;
    },
    [],
  );

  const stopAutoScroll = () => {
    if (autoScrollRef.current !== null) cancelAnimationFrame(autoScrollRef.current);
    autoScrollRef.current = null;
  };

  const finish = (commit: boolean) => {
    const p = pressRef.current;
    if (p?.timer) clearTimeout(p.timer);
    pressRef.current = null;
    stopAutoScroll();
    if (draggingRef.current) {
      draggingRef.current = false;
      const d = dragRef.current;
      setDrag(null);
      if (d && commit && d.over !== d.from) onMovePage(d.from, d.over);
    }
  };

  const overIndexAt = (x: number, y: number): number | null => {
    const hit = document.elementFromPoint(x, y)?.closest<HTMLElement>('[data-grid-index]');
    if (!hit || !gridRef.current?.contains(hit)) return null;
    return Number(hit.dataset.gridIndex);
  };

  const scrollParent = (): HTMLElement | null =>
    gridRef.current?.closest<HTMLElement>('.page-drawer-body') ?? null;

  const autoScroll = (y: number) => {
    stopAutoScroll();
    const sc = scrollParent();
    if (!sc) return;
    const r = sc.getBoundingClientRect();
    const edge = 48;
    const dir = y < r.top + edge ? -1 : y > r.bottom - edge ? 1 : 0;
    if (dir === 0) return;
    const step = () => {
      sc.scrollTop += dir * 10;
      autoScrollRef.current = requestAnimationFrame(step);
    };
    autoScrollRef.current = requestAnimationFrame(step);
  };

  const onPress = (e: React.PointerEvent<HTMLButtonElement>, index: number) => {
    if (e.button !== 0 && e.pointerType === 'mouse') return;
    finish(false);
    const target = e.currentTarget;
    const press = {
      index,
      pointerId: e.pointerId,
      startX: e.clientX,
      startY: e.clientY,
      target,
      timer: null as ReturnType<typeof setTimeout> | null,
      cancelled: false,
    };
    pressRef.current = press;
    if (selected) return; // choosing pages: no dragging
    press.timer = setTimeout(() => {
      const cur = pressRef.current;
      if (!cur || cur !== press || cur.cancelled) return;
      cur.timer = null;
      draggingRef.current = true;
      try {
        target.setPointerCapture(cur.pointerId);
      } catch {
        // pointer already gone
      }
      navigator.vibrate?.(12);
      setDrag({ from: index, over: index, x: cur.startX, y: cur.startY });
    }, THUMB_LONG_PRESS_MS);
  };

  const onPointerMove = (e: React.PointerEvent) => {
    const p = pressRef.current;
    if (!p || p.pointerId !== e.pointerId) return;
    if (!draggingRef.current) {
      // Moving before the long-press fires means scrolling, not dragging
      if (Math.hypot(e.clientX - p.startX, e.clientY - p.startY) > MOVE_CANCEL_PX) {
        p.cancelled = true;
        if (p.timer) clearTimeout(p.timer);
        p.timer = null;
      }
      return;
    }
    const over = overIndexAt(e.clientX, e.clientY);
    const d = dragRef.current;
    if (d) setDrag({ ...d, x: e.clientX, y: e.clientY, over: over ?? d.over });
    autoScroll(e.clientY);
  };

  const activate = (index: number) => {
    const page = notebook.pages[index];
    if (!page) return;
    if (selected) onToggleSelect?.(page.pageId);
    else onJumpToPageId(page.pageId);
  };

  const onPointerUp = (e: React.PointerEvent) => {
    const p = pressRef.current;
    if (!p || p.pointerId !== e.pointerId) return;
    if (draggingRef.current) {
      finish(true);
      return;
    }
    const wasTap = !p.cancelled;
    finish(false);
    if (wasTap) {
      activate(p.index);
    }
  };

  const dragged = drag ? notebook.pages[drag.from] : null;
  const draggedKey = dragged
    ? thumbnailKey(dragged, pagesData[dragged.pageId], Boolean(docFor(dragged)), notebook)
    : '';
  const draggedUrl = dragged ? getCachedThumbnail(dragged.pageId, draggedKey).url : null;

  return (
    <div
      ref={gridRef}
      className={`thumb-grid ${drag ? 'is-dragging' : ''}`}
      onPointerMove={onPointerMove}
      onPointerUp={onPointerUp}
      onPointerCancel={() => finish(false)}
      onKeyDown={(e) => {
        // Keyboard: Enter/Space opens the focused page (buttons do this natively via click)
        if (e.key === 'Enter' || e.key === ' ') {
          const idx = Number((e.target as HTMLElement).dataset.gridIndex);
          if (notebook.pages[idx]) {
            e.preventDefault();
            activate(idx);
          }
        }
      }}
    >
      {notebook.pages.map((page, index) => (
        <ThumbCell
          key={page.pageId}
          page={page}
          index={index}
          data={pagesData[page.pageId]}
          pdfDoc={docFor(page)}
          nb={notebook}
          isCurrent={page.pageId === currentPageId}
          dateLabel={dateByPage[page.pageId]?.slice(5).replace('-', '/') ?? null}
          dragState={
            !drag ? 'none' : drag.from === index ? 'source' : drag.over === index ? 'target' : 'none'
          }
          isSelected={selected ? selected.has(page.pageId) : null}
          onPress={onPress}
        />
      ))}

      {drag && dragged && (
        <div
          className="thumb-drag-ghost"
          style={{ left: drag.x, top: drag.y }}
          aria-hidden="true"
        >
          {draggedUrl ? <img src={draggedUrl} alt="" /> : <span className="thumb-placeholder" />}
          <span className="thumb-drag-badge">
            {drag.from + 1} → {drag.over + 1}
          </span>
        </div>
      )}
    </div>
  );
}
