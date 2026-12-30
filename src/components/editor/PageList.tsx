import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  ArrowDown,
  ArrowUp,
  Bookmark,
  CalendarPlus,
  Check,
  Copy,
  Ellipsis,
  RotateCw,
  Trash2,
} from 'lucide-react';
import type { PDFDocumentProxy } from 'pdfjs-dist/types/src/display/api';
import { clearThumbnailQueue, thumbnailSize } from '../../engine/pageThumbnail.ts';
import { useAppStore } from '../../store/useAppStore.ts';
import { pageDateLabels } from '../../utils/pageDates.ts';
import type { NotebookMeta, PageRef } from '../../types/schema.ts';
import { usePageThumbnail } from './usePageThumbnail.ts';

const THUMB_BOX = { w: 74, h: 56 };
const MENU = { w: 208, h: 290 };

interface PageListProps {
  notebook: NotebookMeta;
  /** The pages to show, in page order */
  pages: PageRef[];
  docFor: (page: PageRef) => PDFDocumentProxy | null;
  onJumpToPageId: (pageId: string) => void;
  /** False where neighbours are left out (bookmarks) */
  canReorder: boolean;
  /** While choosing several pages: the chosen ones. A tap then calls `onToggleSelect` instead. */
  selected?: ReadonlySet<string> | null;
  onToggleSelect?: (pageId: string) => void;
}

function PageThumb({ page, notebook, pdfDoc }: { page: PageRef; notebook: NotebookMeta; pdfDoc: PDFDocumentProxy | null }) {
  const ref = useRef<HTMLSpanElement>(null);
  const data = useAppStore((s) => s.pagesData[page.pageId]);
  const url = usePageThumbnail(ref, page, data, pdfDoc, notebook);
  const { w, h } = thumbnailSize(page, 100);
  const scale = Math.min(THUMB_BOX.w / w, THUMB_BOX.h / h);
  return (
    <span className="drawer-page-thumb" ref={ref} aria-hidden="true">
      <span className="thumb-paper" style={{ width: w * scale, height: h * scale }}>
        {url ? <img src={url} alt="" draggable={false} /> : <span className="thumb-placeholder" />}
      </span>
    </span>
  );
}

/** Pages one per line: picture, number, dates; everything else is in the ⋯ menu */
export function PageList({
  notebook,
  pages,
  docFor,
  onJumpToPageId,
  canReorder,
  selected = null,
  onToggleSelect,
}: PageListProps) {
  const currentPageId = useAppStore((s) => s.currentPageId);
  const togglePageBookmark = useAppStore((s) => s.togglePageBookmark);
  const [menu, setMenu] = useState<{ pageId: string; left: number; top: number } | null>(null);
  const dates = pageDateLabels(notebook.dateMap);

  useEffect(() => clearThumbnailQueue, []);

  const openMenu = (pageId: string, button: HTMLElement) => {
    if (menu?.pageId === pageId) {
      setMenu(null);
      return;
    }
    const r = button.getBoundingClientRect();
    setMenu({
      pageId,
      left: Math.max(8, r.right - MENU.w),
      top: Math.max(8, Math.min(r.bottom, window.innerHeight - MENU.h - 8)),
    });
  };

  return (
    <div className="drawer-page-list">
      {pages.map((page) => {
        const index = notebook.pages.indexOf(page);
        const isCurrent = page.pageId === currentPageId;
        const isSelected = selected?.has(page.pageId) ?? false;
        const note =
          dates[page.pageId] ??
          (page.sourceType === 'pdf' && !page.pdfAssetId && page.pdfPageNumber && page.pdfPageNumber !== index + 1
            ? `PDF ${page.pdfPageNumber}쪽`
            : null);
        return (
          <div
            key={page.pageId}
            data-page-id={page.pageId}
            className={`drawer-page-item ${isCurrent && !selected ? 'is-current' : ''} ${isSelected ? 'is-selected' : ''}`}
          >
            <button
              type="button"
              className="drawer-page-jump"
              aria-current={isCurrent ? 'page' : undefined}
              aria-pressed={selected ? isSelected : undefined}
              onClick={() => (selected ? onToggleSelect?.(page.pageId) : onJumpToPageId(page.pageId))}
            >
              <PageThumb page={page} notebook={notebook} pdfDoc={docFor(page)} />
              <span className="drawer-page-text">
                <strong>{index + 1}쪽</strong>
                {note && <span>{note}</span>}
              </span>
            </button>
            {selected ? (
              <span className="drawer-page-check" aria-hidden="true">
                {isSelected && <Check size={14} strokeWidth={3} />}
              </span>
            ) : (
              <>
                <button
                  type="button"
                  className={`drawer-page-btn drawer-page-mark ${page.bookmarked ? 'is-on' : ''}`}
                  aria-label={`${index + 1}쪽 북마크`}
                  aria-pressed={Boolean(page.bookmarked)}
                  title="북마크"
                  onClick={() => void togglePageBookmark(page.pageId)}
                >
                  <Bookmark size={18} fill={page.bookmarked ? 'currentColor' : 'none'} />
                </button>
                <button
                  type="button"
                  className="drawer-page-btn drawer-page-more"
                  aria-label={`${index + 1}쪽 메뉴`}
                  aria-haspopup="menu"
                  aria-expanded={menu?.pageId === page.pageId}
                  title="더보기"
                  onClick={(e) => openMenu(page.pageId, e.currentTarget)}
                >
                  <Ellipsis size={18} />
                </button>
              </>
            )}
          </div>
        );
      })}

      {menu && !selected && (
        <PageMenu
          notebook={notebook}
          pageId={menu.pageId}
          left={menu.left}
          top={menu.top}
          canReorder={canReorder}
          onClose={() => setMenu(null)}
        />
      )}
    </div>
  );
}

function PageMenu({
  notebook,
  pageId,
  left,
  top,
  canReorder,
  onClose,
}: {
  notebook: NotebookMeta;
  pageId: string;
  left: number;
  top: number;
  canReorder: boolean;
  onClose: () => void;
}) {
  const { movePageOrder, rotatePage, duplicatePage, mapPageToTodayDate, deletePage } = useAppStore();
  const ref = useRef<HTMLDivElement>(null);
  const index = notebook.pages.findIndex((p) => p.pageId === pageId);
  const last = notebook.pages.length - 1;

  useEffect(() => {
    const onDown = (e: Event) => {
      const target = e.target as Element;
      // The ⋯ buttons open, move or close the menu themselves
      if (!ref.current?.contains(target) && !target.closest?.('.drawer-page-more')) onClose();
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    const onScroll = (e: Event) => {
      if (!ref.current?.contains(e.target as Node)) onClose();
    };
    document.addEventListener('pointerdown', onDown, true);
    document.addEventListener('keydown', onKey);
    document.addEventListener('scroll', onScroll, true);
    window.addEventListener('resize', onClose);
    return () => {
      document.removeEventListener('pointerdown', onDown, true);
      document.removeEventListener('keydown', onKey);
      document.removeEventListener('scroll', onScroll, true);
      window.removeEventListener('resize', onClose);
    };
  }, [onClose]);

  if (index < 0) return null;
  const items = [
    ...(canReorder
      ? [
          { icon: ArrowUp, label: '위로 옮기기', off: index === 0, run: () => movePageOrder(index, index - 1) },
          { icon: ArrowDown, label: '아래로 옮기기', off: index === last, run: () => movePageOrder(index, index + 1) },
        ]
      : []),
    { icon: RotateCw, label: '돌리기', off: false, run: () => rotatePage(pageId) },
    { icon: Copy, label: '복제', off: false, run: () => duplicatePage(pageId) },
    { icon: CalendarPlus, label: '오늘 날짜로 연결', off: false, run: () => mapPageToTodayDate(pageId) },
    { icon: Trash2, label: '삭제', off: last === 0, run: () => deletePage(pageId), danger: true },
  ];

  return createPortal(
    <div
      ref={ref}
      className="page-menu"
      role="menu"
      aria-label={`${index + 1}쪽 메뉴`}
      style={{ left, top, width: MENU.w }}
    >
      {items.map(({ icon: Icon, label, off, run, ...rest }) => (
        <button
          key={label}
          type="button"
          role="menuitem"
          className={`page-menu-item ${'danger' in rest ? 'is-danger' : ''}`}
          disabled={off}
          onClick={() => {
            onClose();
            void run();
          }}
        >
          <Icon size={18} />
          {label}
        </button>
      ))}
    </div>,
    document.body,
  );
}
