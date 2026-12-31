import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import {
  Bookmark,
  ChevronLeft,
  ChevronRight,
  CornerUpLeft,
  Maximize2,
  MoveHorizontal,
  Pipette,
  ZoomIn,
  ZoomOut,
} from 'lucide-react';
import { getNotebookPdfBlob } from '../../db/storage.ts';
import { getTouchDistance } from '../../engine/gestures.ts';
import {
  anchorFromRect,
  clampZoom,
  computeAnchorScrollDelta,
  computeFitPageSize,
  wheelDeltaToZoomFactor,
  type ZoomAnchor,
} from '../../engine/zoomAnchor.ts';
import {
  computeFittedNormalizedBox,
  computeSavingsPercent,
  extractClipboardImageFile,
  formatBytes,
} from '../../engine/imageOptimize.ts';
import { extractPdfOutline } from '../../engine/pdfLoader.ts';
import { useAppStore } from '../../store/useAppStore.ts';
import type {
  ImageElement,
  NotebookMeta,
  PageRef,
  PdfLinkAnnotation,
  PdfOutlineItem,
  ViewMode,
} from '../../types/schema.ts';
import {
  createId,
  findPdfPageIndex,
  getEffectivePageDimensionsPt,
  sanitizeExternalUrl,
} from '../../utils/pageOps.ts';
import { CalendarDrawer } from './CalendarDrawer.tsx';
import { EditorToolbar } from './EditorToolbar.tsx';
import { ImageCropModal, type ImageCropConfirmMeta } from './ImageCropModal.tsx';
import { PageCanvas } from './PageCanvas.tsx';
import type { ExportFormat } from '../../engine/exportFiles.ts';
import { canShareFiles, downloadFile, shareFiles } from '../../utils/saveFile.ts';
import { ExportModal } from './ExportModal.tsx';
import { PageNumberJump } from './PageNumberJump.tsx';
import { PageDrawer } from './PageDrawer.tsx';
import { PageLinkPicker } from './PageLinkPicker.tsx';
import { HabitManagerDialog, TrackerInsertDialog } from './TrackerDialogs.tsx';
import { renderPageThumbnail, thumbnailKey } from '../../engine/pageThumbnail.ts';
import { StickerDrawer } from './StickerDrawer.tsx';
import { ZoomWindow } from './ZoomWindow.tsx';
import { useNearbyPages } from './useNearbyPages.ts';
import { usePdfSources } from './usePdfSources.ts';

interface EditorViewProps {
  notebook: NotebookMeta;
}

interface TouchTrack {
  startX: number;
  startY: number;
  currX: number;
  currY: number;
  downAt: number;
}

export function EditorView({ notebook }: EditorViewProps) {
  const {
    currentPageId,
    pagesData,
    zoom,
    readOnlyMode,
    pageDrawerOpen,
    calendarDrawerOpen,
    stickerDrawerOpen,
    zoomWindowOpen,
    zoomBox,
    linkReturnStack,
    activeTool,
    settings,
    lassoSelection,
    editingTextId,
    selectedElementId,
    pendingCropFile,
    recropTarget,
    settingsOpen,
    setCurrentPageId,
    setReadOnlyMode,
    popLinkReturn,
    setZoom,
    setPageFitMode,
    setZoomBox,
    togglePageBookmark,
    commitNewStroke,
    replacePageStrokes,
    applyPageSnapshot,
    addPageElement,
    updatePageElement,
    deletePageElement,
    reorderPageElement,
    setPageElementBelowInk,
    setElementsLocked,
    restoreToolAfterImageInsert,
    toggleMaskingTapeReveal,
    setSelectedElementId,
    setEditingTextId,
    setLassoSelection,
    setClipboard,
    pushRecentColor,
    pasteClipboardToPage,
    setPendingCropFile,
    setRecropTarget,
    addCustomSticker,
    undo,
    redo,
    sPenOneShotArmed,
    toggleEraserWithSPen,
    toggleSPenOneShot,
    setSPenOneShotArmed,
    setImageQualityPreset,
    showToast,
    eyedropperTarget,
    setEyedropperTarget,
    applyEyedropperColor,
    searchHighlight,
    setSearchHighlight,
    trackerDialog,
    setTrackerDialog,
  } = useAppStore();

  // Search hit: bring the mark into view, then fade it out after a few seconds
  useEffect(() => {
    if (!searchHighlight) return;
    const raf = requestAnimationFrame(() => {
      const frame = frameRefsMap.current.get(searchHighlight.pageId);
      frame
        ?.querySelector('.search-hit')
        ?.scrollIntoView({ behavior: 'smooth', block: 'center', inline: 'center' });
    });
    const timer = window.setTimeout(() => setSearchHighlight(null), 4500);
    return () => {
      cancelAnimationFrame(raf);
      window.clearTimeout(timer);
    };
  }, [searchHighlight, setSearchHighlight]);

  // Escape cancels an armed eyedropper
  useEffect(() => {
    if (!eyedropperTarget) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setEyedropperTarget(null);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [eyedropperTarget, setEyedropperTarget]);

  const viewportRef = useRef<HTMLDivElement>(null);
  const frameRefsMap = useRef<Map<string, HTMLDivElement>>(new Map());
  const imageInputRef = useRef<HTMLInputElement>(null);
  const preferInternalClipboardRef = useRef(false);

  const { mainDoc, docFor } = usePdfSources(notebook);
  const [outline, setOutline] = useState<PdfOutlineItem[]>([]);
  // Usable area of the page viewport (inside its padding), for fitting pages
  const [viewportBox, setViewportBox] = useState({ w: 920, h: 1100, measured: false });
  const [exportOpen, setExportOpen] = useState(false);
  const [linkHoldPos, setLinkHoldPos] = useState<{
    x: number;
    y: number;
    kind: 'link' | 'element';
  } | null>(null);

  const touchesRef = useRef<Map<number, TouchTrack>>(new Map());
  const activePenIdsRef = useRef<Set<number>>(new Set());
  const lastPenHoverTsRef = useRef<number>(0);
  const maxTouchCountRef = useRef<number>(0);
  const pinchStartDistRef = useRef<number | null>(null);
  const pinchEngagedRef = useRef(false);
  const stageRef = useRef<HTMLDivElement>(null);
  // Live zoom gesture: the stage is only CSS-scaled; the real zoom is committed once at the end
  const zoomPreviewRef = useRef<{
    startZoom: number;
    scale: number;
    startMidX: number;
    startMidY: number;
    midX: number;
    midY: number;
    anchor: ZoomAnchor | null;
  } | null>(null);
  const pendingZoomAnchorRef = useRef<ZoomAnchor | null>(null);
  const wheelCommitTimerRef = useRef<number | null>(null);

  /** Content point (as a fraction of the nearest page frame) under a client position */
  const captureZoomAnchor = useCallback((clientX: number, clientY: number) => {
    let best: ZoomAnchor | null = null;
    let bestDist = Infinity;
    for (const [pageId, el] of frameRefsMap.current) {
      const r = el.getBoundingClientRect();
      const dx = clientX < r.left ? r.left - clientX : clientX > r.right ? clientX - r.right : 0;
      const dy = clientY < r.top ? r.top - clientY : clientY > r.bottom ? clientY - r.bottom : 0;
      const d = dx * dx + dy * dy;
      if (d < bestDist) {
        bestDist = d;
        best = anchorFromRect(pageId, r, clientX, clientY);
        if (d === 0) break;
      }
    }
    return best;
  }, []);

  const applyZoomAnchor = useCallback((anchor: ZoomAnchor) => {
    const viewport = viewportRef.current;
    const frame = frameRefsMap.current.get(anchor.pageId);
    if (!viewport || !frame) return;
    const { dx, dy } = computeAnchorScrollDelta(anchor, frame.getBoundingClientRect());
    viewport.scrollLeft += dx;
    viewport.scrollTop += dy;
  }, []);

  /** Content point at the top of the screen, kept there when the pages change their size */
  const topAnchorRef = useRef<ZoomAnchor | null>(null);
  const rememberTop = useCallback(() => {
    const r = viewportRef.current?.getBoundingClientRect();
    topAnchorRef.current = r ? captureZoomAnchor(r.left + r.width / 2, r.top) : null;
  }, [captureZoomAnchor]);

  const clearStagePreview = useCallback(() => {
    const stage = stageRef.current;
    if (!stage) return;
    stage.style.transform = '';
    stage.style.transformOrigin = '';
    stage.style.willChange = '';
  }, []);

  const beginZoomPreview = useCallback(
    (clientX: number, clientY: number) => {
      const stage = stageRef.current;
      if (!stage || zoomPreviewRef.current) return;
      const rect = stage.getBoundingClientRect();
      zoomPreviewRef.current = {
        startZoom: useAppStore.getState().zoom,
        scale: 1,
        startMidX: clientX,
        startMidY: clientY,
        midX: clientX,
        midY: clientY,
        anchor: captureZoomAnchor(clientX, clientY),
      };
      stage.style.transformOrigin = `${clientX - rect.left}px ${clientY - rect.top}px`;
      stage.style.willChange = 'transform';
    },
    [captureZoomAnchor],
  );

  const updateZoomPreview = useCallback((scale: number, midX: number, midY: number) => {
    const p = zoomPreviewRef.current;
    const stage = stageRef.current;
    if (!p || !stage) return;
    p.scale = clampZoom(p.startZoom * scale) / p.startZoom;
    p.midX = midX;
    p.midY = midY;
    stage.style.transform = `translate(${midX - p.startMidX}px, ${midY - p.startMidY}px) scale(${p.scale})`;
  }, []);

  const commitZoomPreview = useCallback(() => {
    if (wheelCommitTimerRef.current !== null) {
      window.clearTimeout(wheelCommitTimerRef.current);
      wheelCommitTimerRef.current = null;
    }
    const p = zoomPreviewRef.current;
    zoomPreviewRef.current = null;
    if (!p) return;
    const target = clampZoom(p.startZoom * p.scale);
    const anchor = p.anchor ? { ...p.anchor, targetX: p.midX, targetY: p.midY } : null;
    if (target === useAppStore.getState().zoom) {
      clearStagePreview();
      if (anchor) applyZoomAnchor(anchor);
      return;
    }
    // Cleared and re-anchored in the layout effect, in the same frame as the new page sizes
    pendingZoomAnchorRef.current = anchor;
    setZoom(target);
  }, [applyZoomAnchor, clearStagePreview, setZoom]);

  /** Button / keyboard zoom: keep the content at the centre of the viewport in place */
  const zoomAroundViewportCenter = useCallback(
    (nextZoom: number) => {
      const target = clampZoom(nextZoom);
      if (target === useAppStore.getState().zoom) return;
      const viewport = viewportRef.current;
      if (viewport) {
        const r = viewport.getBoundingClientRect();
        pendingZoomAnchorRef.current = captureZoomAnchor(
          r.left + r.width / 2,
          r.top + r.height / 2,
        );
      }
      setZoom(target);
    },
    [captureZoomAnchor, setZoom],
  );

  useLayoutEffect(() => {
    clearStagePreview();
    const anchor = pendingZoomAnchorRef.current;
    pendingZoomAnchorRef.current = null;
    if (anchor) applyZoomAnchor(anchor);
  }, [zoom, applyZoomAnchor, clearStagePreview]);
  const panPrevRef = useRef<{ x: number; y: number } | null>(null);
  const panStartRef = useRef<{ x: number; y: number } | null>(null);
  const panActiveRef = useRef(false);

  useEffect(() => {
    const handleWindowPointerEnd = (e: PointerEvent) => {
      if (e.pointerType === 'pen') {
        activePenIdsRef.current.delete(e.pointerId);
        lastPenHoverTsRef.current = performance.now();
        return;
      }
      if (e.pointerType === 'touch') {
        touchesRef.current.delete(e.pointerId);
        if (touchesRef.current.size < 2 && zoomPreviewRef.current) {
          pinchStartDistRef.current = null;
          commitZoomPreview();
        }
        if (touchesRef.current.size === 0) {
          pinchStartDistRef.current = null;
          panPrevRef.current = null;
          panStartRef.current = null;
          panActiveRef.current = false;
        }
      }
    };
    window.addEventListener('pointerup', handleWindowPointerEnd);
    window.addEventListener('pointercancel', handleWindowPointerEnd);
    return () => {
      window.removeEventListener('pointerup', handleWindowPointerEnd);
      window.removeEventListener('pointercancel', handleWindowPointerEnd);
    };
  }, [commitZoomPreview]);

  useEffect(() => {
    let active = true;
    if (!mainDoc) return;
    void extractPdfOutline(mainDoc).then((items) => {
      if (active) setOutline(items);
    });
    return () => {
      active = false;
    };
  }, [mainDoc]);

  useEffect(() => {
    const el = viewportRef.current;
    if (!el) return;
    const updateSize = () => {
      const cs = window.getComputedStyle(el);
      const padX = (parseFloat(cs.paddingLeft) || 0) + (parseFloat(cs.paddingRight) || 0);
      const padY = (parseFloat(cs.paddingTop) || 0) + (parseFloat(cs.paddingBottom) || 0);
      const w = (el.clientWidth || 920) - padX;
      const h = (el.clientHeight || 1100) - padY;
      rememberTop(); // the pages still have their old size here
      setViewportBox((prev) =>
        prev.measured && prev.w === w && prev.h === h ? prev : { w, h, measured: true },
      );
    };
    updateSize();
    if (typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(updateSize);
    ro.observe(el);
    return () => ro.disconnect();
    // The zoom dock changes the bottom padding
  }, [zoomWindowOpen, rememberTop]);

  // Two pages side by side do not fit a portrait screen: show one page at a time there
  const isPortraitViewport = viewportBox.h > viewportBox.w * 1.05;
  const layoutMode: ViewMode =
    notebook.viewMode === 'spread' && isPortraitViewport ? 'single' : notebook.viewMode;

  const currentIndex = useMemo(() => {
    const idx = notebook.pages.findIndex((p) => p.pageId === currentPageId);
    return idx >= 0 ? idx : 0;
  }, [notebook.pages, currentPageId]);

  const currentPage = notebook.pages[currentIndex] ?? notebook.pages[0];

  const visiblePages: PageRef[] = useMemo(() => {
    if (notebook.pages.length === 0) return [];
    if (layoutMode === 'vertical') return notebook.pages;
    if (layoutMode === 'single') return [currentPage];

    const pairStart = Math.floor(currentIndex / 2) * 2;
    return notebook.pages.slice(pairStart, pairStart + 2);
  }, [notebook.pages, layoutMode, currentIndex, currentPage]);

  // Vertical view: every page keeps its place, but only those near the screen are drawn.
  // A page in use stays too, so scrolling away does not end what is being edited there.
  const isVertical = layoutMode === 'vertical';
  const nearbyPages = useNearbyPages(viewportRef, isVertical, notebook.pages);
  const elementInUse = editingTextId ?? selectedElementId;
  const elementPageId = useMemo(
    () =>
      isVertical && elementInUse
        ? notebook.pages.find((p) =>
            pagesData[p.pageId]?.elements?.some((el) => el.id === elementInUse),
          )?.pageId
        : undefined,
    [isVertical, elementInUse, notebook.pages, pagesData],
  );
  const verticalShownRef = useRef(false);

  // Turning the screen or changing the fit resizes every page above: stay at the same place
  useLayoutEffect(() => {
    const anchor = topAnchorRef.current;
    topAnchorRef.current = null;
    const r = viewportRef.current?.getBoundingClientRect();
    if (!anchor || !r || !verticalShownRef.current) return;
    applyZoomAnchor({ ...anchor, targetX: r.left + r.width / 2, targetY: r.top });
  }, [viewportBox, settings.pageFitMode, applyZoomAnchor]);

  // Vertical view shows all pages, so the current one has to be brought into view: at once when
  // the notebook opens or the view changes, later only if it was just added or is not on the
  // screen already (writing on a page makes it the current one, and must not move it)
  const isVerticalReady = isVertical && viewportBox.measured;
  const knownPagesRef = useRef(notebook.pages);
  const currentPageKey = currentPage?.pageId;
  useLayoutEffect(() => {
    const isNew = !knownPagesRef.current.some((p) => p.pageId === currentPageKey);
    if (!isVerticalReady) {
      verticalShownRef.current = false;
      return;
    }
    const isStart = !verticalShownRef.current;
    verticalShownRef.current = true;
    const slot = frameRefsMap.current.get(currentPageKey ?? '');
    const viewport = viewportRef.current;
    if (!slot || !viewport) return;
    if (isStart) {
      // The first page is there anyway, with the margin above it
      if (slot.previousElementSibling) slot.scrollIntoView({ block: 'start' });
      return;
    }
    const page = slot.getBoundingClientRect();
    const screen = viewport.getBoundingClientRect();
    if (isNew || page.bottom <= screen.top || page.top >= screen.bottom) {
      slot.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }
  }, [isVerticalReady, currentPageKey]);
  useLayoutEffect(() => {
    knownPagesRef.current = notebook.pages; // after the effect above has compared
  }, [notebook.pages]);

  const isPageDrawn = (pageId: string) =>
    !isVertical ||
    nearbyPages.has(pageId) ||
    pageId === currentPage?.pageId ||
    pageId === elementPageId ||
    pageId === lassoSelection?.pageId ||
    pageId === searchHighlight?.pageId;

  const jumpToPageByIndex = useCallback(
    (targetIdx: number, pushReturnFrom?: string) => {
      const clamped = Math.max(0, Math.min(notebook.pages.length - 1, targetIdx));
      const target = notebook.pages[clamped];
      if (!target) return;
      setCurrentPageId(target.pageId, pushReturnFrom);
      if (notebook.viewMode === 'vertical') {
        requestAnimationFrame(() => {
          const frame = frameRefsMap.current.get(target.pageId);
          frame?.scrollIntoView({ behavior: 'smooth', block: 'start' });
        });
      } else if (viewportRef.current) {
        viewportRef.current.scrollTo({ top: 0 });
      }
    },
    [notebook.pages, notebook.viewMode, setCurrentPageId],
  );

  const handleNavigateLink = useCallback(
    (link: PdfLinkAnnotation, fromPageId: string) => {
      if (link.targetPageId) {
        const targetIdx = notebook.pages.findIndex((p) => p.pageId === link.targetPageId);
        if (targetIdx >= 0) {
          jumpToPageByIndex(targetIdx, fromPageId);
          showToast(`${targetIdx + 1}페이지로 이동했습니다.`);
        } else {
          showToast('연결된 페이지가 삭제되어 이동할 수 없습니다.');
        }
        return;
      }
      if (link.targetPdfPageNumber) {
        const from = notebook.pages.find((p) => p.pageId === fromPageId);
        const targetIdx = findPdfPageIndex(notebook.pages, link.targetPdfPageNumber, from);
        if (targetIdx >= 0) {
          jumpToPageByIndex(targetIdx, fromPageId);
          showToast(`${targetIdx + 1}페이지로 이동했습니다.`);
          return;
        }
        if (!link.url) showToast('연결된 페이지가 이 노트에 없습니다.');
      }
      if (link.url) {
        const safeUrl = sanitizeExternalUrl(link.url);
        if (safeUrl) {
          window.open(safeUrl, '_blank', 'noopener,noreferrer');
        } else {
          showToast('허용되지 않은 외부 링크 형식입니다.');
        }
      }
    },
    [notebook.pages, jumpToPageByIndex, showToast],
  );

  // Library cover: after the first page changes, redraw it (with handwriting) as the cover
  const coverPage = notebook.pages[0];
  const coverData = coverPage ? pagesData[coverPage.pageId] : undefined;
  const coverDoc = coverPage ? docFor(coverPage) : null;
  const coverReady = coverPage && (coverPage.sourceType !== 'pdf' || coverDoc);
  const coverKey = coverReady ? thumbnailKey(coverPage, coverData, Boolean(coverDoc), notebook) : '';
  const coverBaseKeyRef = useRef<string | null>(null);
  const coverPendingRef = useRef<(() => void) | null>(null);
  useEffect(() => {
    if (!coverKey || !coverPage) return;
    if (coverBaseKeyRef.current === null) {
      coverBaseKeyRef.current = coverKey;
      return;
    }
    if (coverKey === coverBaseKeyRef.current) return;
    const notebookId = notebook.id;
    const run = () => {
      coverPendingRef.current = null;
      coverBaseKeyRef.current = coverKey;
      void renderPageThumbnail(coverPage, coverData, coverDoc, 320, notebook)
        // The cover is only a preview: a failed save must not surface as an error
        .then((url) => (url ? useAppStore.getState().setNotebookThumbnail(notebookId, url) : undefined))
        .catch(() => undefined);
    };
    coverPendingRef.current = run;
    const timer = window.setTimeout(run, 2500);
    return () => window.clearTimeout(timer);
  }, [coverKey, coverPage, coverData, coverDoc, notebook]);
  // Leaving the notebook before the delay: still update the cover
  useEffect(() => () => coverPendingRef.current?.(), []);

  const handleFollowPageLink = useCallback(
    (targetPageId: string, fromPageId: string) => {
      handleNavigateLink({ id: 'user', x: 0, y: 0, w: 0, h: 0, targetPageId }, fromPageId);
    },
    [handleNavigateLink],
  );

  // Page-link picker: for an existing element, or a new link area from a lasso selection
  const [linkPicker, setLinkPicker] = useState<
    | { pageId: string; elementId: string }
    | { pageId: string; bbox: [number, number, number, number] }
    | null
  >(null);
  const linkPickerElement =
    linkPicker && 'elementId' in linkPicker
      ? (pagesData[linkPicker.pageId]?.elements ?? []).find(
          (el) => el.id === linkPicker.elementId,
        )
      : undefined;

  const handlePickLinkTarget = (targetPageId: string) => {
    if (!linkPicker) return;
    if ('elementId' in linkPicker) {
      updatePageElement(linkPicker.pageId, linkPicker.elementId, { linkPageId: targetPageId }, true);
    } else {
      const [x0, y0, x1, y1] = linkPicker.bbox;
      const pad = 0.006;
      const x = Math.max(0, x0 - pad);
      const y = Math.max(0, y0 - pad);
      addPageElement(linkPicker.pageId, {
        id: createId('el'),
        kind: 'link',
        x,
        y,
        w: Math.max(0.03, Math.min(1, x1 + pad) - x),
        h: Math.max(0.02, Math.min(1, y1 + pad) - y),
        rotation: 0,
        linkPageId: targetPageId,
      });
      setLassoSelection(null);
    }
    const idx = notebook.pages.findIndex((p) => p.pageId === targetPageId);
    showToast(`${idx + 1}페이지로 가는 링크를 만들었습니다. 🔗 표시를 누르면 이동합니다.`);
    setLinkPicker(null);
  };

  const handleRemoveLink = () => {
    if (!linkPicker || !('elementId' in linkPicker)) return;
    if (linkPickerElement?.kind === 'link') {
      deletePageElement(linkPicker.pageId, linkPicker.elementId);
    } else {
      updatePageElement(linkPicker.pageId, linkPicker.elementId, { linkPageId: undefined }, true);
    }
    showToast('링크를 해제했습니다.');
    setLinkPicker(null);
  };

  const handleScribbleErase = useCallback(
    (pageId: string, strokeIds: string[]) => {
      const current = useAppStore.getState().pagesData[pageId]?.strokes ?? [];
      const drop = new Set(strokeIds);
      replacePageStrokes(
        pageId,
        current.filter((s) => !drop.has(s.id)),
        true,
      );
      showToast(`문질러 지우기: 필기 ${strokeIds.length}개를 지웠습니다.`, {
        label: '되돌리기',
        run: () => useAppStore.getState().undo(pageId),
      });
    },
    [replacePageStrokes, showToast],
  );

  const handleJumpToPageId = useCallback(
    (pageId: string) => {
      const idx = notebook.pages.findIndex((p) => p.pageId === pageId);
      if (idx >= 0) jumpToPageByIndex(idx);
    },
    [notebook.pages, jumpToPageByIndex],
  );

  const handleJumpToPdfPageNumber = useCallback(
    (pdfPageNumber: number) => {
      const idx = findPdfPageIndex(notebook.pages, pdfPageNumber);
      if (idx >= 0) jumpToPageByIndex(idx);
    },
    [notebook.pages, jumpToPageByIndex],
  );

  // Keyboard shortcuts: Ctrl+Z/Y, Ctrl+C/X/V, Delete selection, Arrow Left/Right
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      if (
        target &&
        (target.tagName === 'INPUT' ||
          target.tagName === 'TEXTAREA' ||
          target.tagName === 'SELECT')
      ) {
        return;
      }

      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'z') {
        e.preventDefault();
        if (e.shiftKey) {
          redo();
        } else {
          undo();
        }
        return;
      }

      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'y') {
        e.preventDefault();
        redo();
        return;
      }

      const isCut = e.key.toLowerCase() === 'x';
      if ((e.metaKey || e.ctrlKey) && (isCut || e.key.toLowerCase() === 'c') && lassoSelection) {
        e.preventDefault();
        const pgData = pagesData[lassoSelection.pageId];
        if (!pgData) return;
        const sSet = new Set(lassoSelection.strokeIds);
        const eSet = new Set(lassoSelection.elementIds);
        setClipboard({
          strokes: pgData.strokes.filter((s) => sSet.has(s.id)),
          elements: (pgData.elements ?? []).filter((el) => eSet.has(el.id)),
        });
        preferInternalClipboardRef.current = true;
        if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
          navigator.clipboard.writeText('').catch(() => {});
        }
        if (isCut) {
          applyPageSnapshot(
            lassoSelection.pageId,
            pgData.strokes.filter((s) => !sSet.has(s.id)),
            (pgData.elements ?? []).filter((el) => !eSet.has(el.id)),
            true,
          );
          setLassoSelection(null);
        }
        showToast(isCut ? '선택한 항목을 잘라냈습니다.' : '선택한 항목을 복사했습니다.');
        return;
      }

      if ((e.key === 'Delete' || e.key === 'Backspace') && lassoSelection) {
        e.preventDefault();
        const pgData = pagesData[lassoSelection.pageId];
        if (!pgData) return;
        const sSet = new Set(lassoSelection.strokeIds);
        const eSet = new Set(lassoSelection.elementIds);
        applyPageSnapshot(
          lassoSelection.pageId,
          pgData.strokes.filter((s) => !sSet.has(s.id)),
          (pgData.elements ?? []).filter((el) => !eSet.has(el.id)),
          true,
        );
        setLassoSelection(null);
        return;
      }

      if (layoutMode !== 'vertical') {
        const step = layoutMode === 'spread' ? 2 : 1;
        if (e.key === 'ArrowLeft') {
          e.preventDefault();
          jumpToPageByIndex(currentIndex - step);
        } else if (e.key === 'ArrowRight') {
          e.preventDefault();
          jumpToPageByIndex(currentIndex + step);
        }
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [
    layoutMode,
    currentIndex,
    jumpToPageByIndex,
    undo,
    redo,
    lassoSelection,
    pagesData,
    setClipboard,
    applyPageSnapshot,
    setLassoSelection,
    showToast,
  ]);

  // Clipboard paste handler: opens ImageCropModal directly when clipboard contains an image,
  // or falls back to internal Lasso clipboard paste.
  useEffect(() => {
    const resetPreferInternal = () => {
      preferInternalClipboardRef.current = false;
    };

    const isEditableElement = (el: HTMLElement | null): boolean => {
      if (!el) return false;
      return (
        el.tagName === 'INPUT' ||
        el.tagName === 'TEXTAREA' ||
        el.tagName === 'SELECT' ||
        el.isContentEditable
      );
    };

    const onPaste = (e: ClipboardEvent) => {
      if (settingsOpen || pendingCropFile || recropTarget) return;
      const target = e.target as HTMLElement | null;
      const activeEl = document.activeElement as HTMLElement | null;
      if (isEditableElement(target) || isEditableElement(activeEl)) {
        return;
      }

      const pastedImage = extractClipboardImageFile(e.clipboardData);
      const hasInternalClipboard = Boolean(useAppStore.getState().clipboard);

      if (pastedImage && (!preferInternalClipboardRef.current || !hasInternalClipboard)) {
        e.preventDefault();
        if (readOnlyMode) {
          setReadOnlyMode(false);
        }
        setRecropTarget(null);
        setPendingCropFile(pastedImage);
        return;
      }

      if (hasInternalClipboard) {
        e.preventDefault();
        pasteClipboardToPage();
      }
    };

    window.addEventListener('focus', resetPreferInternal);
    document.addEventListener('visibilitychange', resetPreferInternal);
    window.addEventListener('paste', onPaste);
    return () => {
      window.removeEventListener('focus', resetPreferInternal);
      document.removeEventListener('visibilitychange', resetPreferInternal);
      window.removeEventListener('paste', onPaste);
    };
  }, [
    settingsOpen,
    pendingCropFile,
    recropTarget,
    readOnlyMode,
    setReadOnlyMode,
    setRecropTarget,
    setPendingCropFile,
    pasteClipboardToPage,
  ]);

  useEffect(() => {
    const el = viewportRef.current;
    if (!el) return;
    const onWheel = (e: WheelEvent) => {
      if (!(e.ctrlKey || e.metaKey)) return;
      e.preventDefault();
      if (!zoomPreviewRef.current) beginZoomPreview(e.clientX, e.clientY);
      const p = zoomPreviewRef.current;
      if (!p) return;
      updateZoomPreview(
        p.scale * wheelDeltaToZoomFactor(e.deltaY, e.deltaMode),
        p.startMidX,
        p.startMidY,
      );
      if (wheelCommitTimerRef.current !== null) {
        window.clearTimeout(wheelCommitTimerRef.current);
      }
      wheelCommitTimerRef.current = window.setTimeout(commitZoomPreview, 160);
    };
    el.addEventListener('wheel', onWheel, { passive: false });
    return () => {
      el.removeEventListener('wheel', onWheel);
      if (wheelCommitTimerRef.current !== null) {
        window.clearTimeout(wheelCommitTimerRef.current);
        wheelCommitTimerRef.current = null;
      }
    };
  }, [beginZoomPreview, updateZoomPreview, commitZoomPreview]);

  const handleViewportPointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    const now = performance.now();
    if (e.pointerType === 'pen') {
      activePenIdsRef.current.add(e.pointerId);
      lastPenHoverTsRef.current = now;
      panPrevRef.current = null;
      panStartRef.current = null;
      panActiveRef.current = false;
      return;
    }
    if (e.pointerType !== 'touch') return;

    const target = e.target as HTMLElement | null;
    if (
      target &&
      (target.tagName === 'INPUT' ||
        target.tagName === 'TEXTAREA' ||
        target.tagName === 'BUTTON' ||
        target.tagName === 'SELECT')
    ) {
      return;
    }

    touchesRef.current.set(e.pointerId, {
      startX: e.clientX,
      startY: e.clientY,
      currX: e.clientX,
      currY: e.clientY,
      downAt: now,
    });

    const count = touchesRef.current.size;
    if (count > maxTouchCountRef.current) {
      maxTouchCountRef.current = count;
    }

    const penNearby =
      activePenIdsRef.current.size > 0 || now - lastPenHoverTsRef.current < 300;

    if (
      count === 1 &&
      settings.palmRejection &&
      !readOnlyMode &&
      activeTool !== 'hand' &&
      !penNearby
    ) {
      panPrevRef.current = { x: e.clientX, y: e.clientY };
      panStartRef.current = { x: e.clientX, y: e.clientY };
      panActiveRef.current = false;
    } else if (count === 2) {
      panPrevRef.current = null;
      panStartRef.current = null;
      panActiveRef.current = false;
      const pts = Array.from(touchesRef.current.values());
      if (pts.length >= 2) {
        pinchStartDistRef.current = getTouchDistance(
          { clientX: pts[0].currX, clientY: pts[0].currY },
          { clientX: pts[1].currX, clientY: pts[1].currY },
        );
        pinchEngagedRef.current = false;
        beginZoomPreview(
          (pts[0].currX + pts[1].currX) / 2,
          (pts[0].currY + pts[1].currY) / 2,
        );
      }
    }
  };

  const handleViewportPointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    const now = performance.now();
    if (e.pointerType === 'pen') {
      lastPenHoverTsRef.current = now;
      panPrevRef.current = null;
      panStartRef.current = null;
      panActiveRef.current = false;
      return;
    }
    if (e.pointerType !== 'touch') return;

    const existing = touchesRef.current.get(e.pointerId);
    if (existing) {
      existing.currX = e.clientX;
      existing.currY = e.clientY;
    }

    if (touchesRef.current.size === 2 && pinchStartDistRef.current) {
      const pts = Array.from(touchesRef.current.values());
      if (pts.length >= 2) {
        const dist = getTouchDistance(
          { clientX: pts[0].currX, clientY: pts[0].currY },
          { clientX: pts[1].currX, clientY: pts[1].currY },
        );
        if (!pinchEngagedRef.current && Math.abs(dist - pinchStartDistRef.current) > 8) {
          pinchEngagedRef.current = true;
        }
        updateZoomPreview(
          pinchEngagedRef.current ? dist / pinchStartDistRef.current : 1,
          (pts[0].currX + pts[1].currX) / 2,
          (pts[0].currY + pts[1].currY) / 2,
        );
      }
      return;
    }

    const penNearby =
      activePenIdsRef.current.size > 0 || now - lastPenHoverTsRef.current < 300;
    if (
      touchesRef.current.size === 1 &&
      settings.palmRejection &&
      !readOnlyMode &&
      activeTool !== 'hand' &&
      !penNearby &&
      panPrevRef.current &&
      panStartRef.current &&
      viewportRef.current
    ) {
      if (!panActiveRef.current) {
        if (
          Math.hypot(
            e.clientX - panStartRef.current.x,
            e.clientY - panStartRef.current.y,
          ) <= 6
        ) {
          return;
        }
        panActiveRef.current = true;
      }
      const dx = e.clientX - panPrevRef.current.x;
      const dy = e.clientY - panPrevRef.current.y;
      viewportRef.current.scrollLeft -= dx;
      viewportRef.current.scrollTop -= dy;
      panPrevRef.current = { x: e.clientX, y: e.clientY };
    }
  };

  const handleViewportPointerEnd = (
    e: React.PointerEvent<HTMLDivElement>,
    cancelled = false,
  ) => {
    const now = performance.now();
    if (e.pointerType === 'pen') {
      activePenIdsRef.current.delete(e.pointerId);
      lastPenHoverTsRef.current = now;
      return;
    }
    if (e.pointerType !== 'touch') return;

    let maxDrift = 0;
    let oldestDown = now;
    touchesRef.current.forEach((tr) => {
      const d = Math.hypot(tr.currX - tr.startX, tr.currY - tr.startY);
      if (d > maxDrift) maxDrift = d;
      if (tr.downAt < oldestDown) oldestDown = tr.downAt;
    });

    touchesRef.current.delete(e.pointerId);

    if (touchesRef.current.size < 2 && zoomPreviewRef.current) {
      pinchStartDistRef.current = null;
      commitZoomPreview();
    }

    if (touchesRef.current.size === 0) {
      const duration = now - oldestDown;
      if (!cancelled && maxTouchCountRef.current > 0 && duration < 320 && maxDrift < 16) {
        if (maxTouchCountRef.current === 2) {
          undo();
        } else if (maxTouchCountRef.current === 3) {
          redo();
        }
      }
      maxTouchCountRef.current = 0;
      pinchStartDistRef.current = null;
      panPrevRef.current = null;
      panStartRef.current = null;
      panActiveRef.current = false;
    }
  };

  const computePageCssDimensions = (page: PageRef) => {
    const { widthPt, heightPt } = getEffectivePageDimensionsPt(page);
    const { cssWidth: baseW } = computeFitPageSize({
      pageWidthPt: widthPt,
      pageHeightPt: heightPt,
      availableWidth: viewportBox.w,
      availableHeight: viewportBox.h,
      pagesAcross: layoutMode === 'spread' ? 2 : 1,
      fitMode: settings.pageFitMode,
    });
    const cssW = Math.round(baseW * zoom);
    const cssH = Math.round(cssW * (heightPt / widthPt));
    return { cssWidth: cssW, cssHeight: cssH };
  };


  const buildExport = async (
    pages: number[],
    format: ExportFormat,
    onProgress: (done: number, total: number) => void,
  ): Promise<File[]> => {
    const blob = notebook.hasSourcePdf ? await getNotebookPdfBlob(notebook.id) : null;
    // pdf-lib is only needed for export: load it on demand
    const { buildExportFiles } = await import('../../engine/exportFiles.ts');
    const data = new Map(Object.entries(pagesData));
    return buildExportFiles(notebook, blob, data, pages, format, onProgress);
  };

  const saveExport = async (files: File[]) => {
    for (const [i, file] of files.entries()) {
      // Browsers drop downloads that start at the same moment
      if (i > 0) await new Promise((resolve) => setTimeout(resolve, 250));
      downloadFile(file, file.name);
    }
    showToast(files.length > 1 ? `이미지 ${files.length}장을 저장했습니다.` : '파일로 저장했습니다.');
  };

  const registerFrameRef = useCallback((pageId: string, el: HTMLDivElement | null) => {
    if (el) {
      frameRefsMap.current.set(pageId, el);
    } else {
      frameRefsMap.current.delete(pageId);
    }
  }, []);

  const handleConfirmImageCrop = (
    dataUrl: string,
    aspectRatio: number,
    meta?: ImageCropConfirmMeta,
  ) => {
    const isRecrop = Boolean(recropTarget);
    if (recropTarget) {
      const existing = pagesData[recropTarget.pageId]?.elements?.find(
        (el) => el.id === recropTarget.elementId,
      );
      if (existing && existing.kind === 'image') {
        const targetPage =
          notebook.pages.find((p) => p.pageId === recropTarget.pageId) ?? currentPage;
        const dims = targetPage
          ? getEffectivePageDimensionsPt(targetPage)
          : { widthPt: 595.28, heightPt: 841.89 };
        const pageAspect = dims.widthPt / Math.max(1, dims.heightPt);
        const cx = existing.x + existing.w / 2;
        const cy = existing.y + existing.h / 2;
        const { w, h } = computeFittedNormalizedBox({
          contentAspect: aspectRatio,
          pageAspect,
          targetW: existing.w,
          maxW: 0.9,
          maxH: 0.85,
          minW: 0.04,
          minH: 0.04,
        });
        const nextX = Math.max(0.01, Math.min(0.99 - w, cx - w / 2));
        const nextY = Math.max(0.01, Math.min(0.99 - h, cy - h / 2));
        updatePageElement(
          recropTarget.pageId,
          recropTarget.elementId,
          { dataUrl, x: nextX, y: nextY, w, h },
          true,
        );
      }
      setRecropTarget(null);
    } else {
      if (currentPage) {
        const dims = getEffectivePageDimensionsPt(currentPage);
        const pageAspect = dims.widthPt / Math.max(1, dims.heightPt);
        const { w, h } = computeFittedNormalizedBox({
          contentAspect: aspectRatio,
          pageAspect,
          targetW: 0.36,
          maxW: 0.52,
          maxH: 0.62,
          minW: 0.06,
          minH: 0.06,
        });
        const x = Math.max(0.02, Math.min(0.98 - w, (1 - w) / 2));
        const y = Math.max(0.02, Math.min(0.98 - h, (1 - h) / 2));
        const newImg: ImageElement = {
          id: createId('el'),
          kind: 'image',
          x,
          y,
          w,
          h,
          rotation: 0,
          dataUrl,
        };
        addPageElement(currentPage.pageId, newImg);
        // Go back to the pen (or the tool used before the image tool) so writing can continue right away
        restoreToolAfterImageInsert();
        setSelectedElementId(newImg.id);
      }
      setPendingCropFile(null);
    }

    if (meta && meta.originalBytes > 0 && meta.optimizedBytes < meta.originalBytes) {
      const pct = computeSavingsPercent(meta.originalBytes, meta.optimizedBytes);
      showToast(
        `${isRecrop ? '이미지 수정 완료' : '이미지 삽입 완료'} (${formatBytes(meta.originalBytes)} → ${formatBytes(meta.optimizedBytes)}, ${pct}% 절감)`,
      );
    } else if (meta) {
      showToast(
        `${isRecrop ? '이미지 수정 완료' : '이미지 삽입 완료'} (${formatBytes(meta.optimizedBytes)})`,
      );
    }
  };

  const returnTargetId = linkReturnStack[linkReturnStack.length - 1];
  const returnTargetIdx = returnTargetId
    ? notebook.pages.findIndex((p) => p.pageId === returnTargetId)
    : -1;

  const isWritingActive = !readOnlyMode && activeTool !== 'hand';
  const stageClass =
    layoutMode === 'vertical'
      ? 'pages-stack-vertical'
      : layoutMode === 'spread'
        ? 'pages-stage-spread'
        : 'pages-stage-single';

  const pageStep = layoutMode === 'spread' ? 2 : 1;

  return (
    <div className="editor-shell" data-dock={settings.toolbarDock}>
      <input
        ref={imageInputRef}
        type="file"
        accept="image/*"
        className="sr-only"
        onChange={(e) => {
          const f = e.target.files?.[0];
          if (f) {
            setPendingCropFile(f);
            e.target.value = '';
          }
        }}
      />

      <EditorToolbar
        notebook={notebook}
        exporting={exportOpen}
        onExportPdf={() => setExportOpen(true)}
        onRequestImagePicker={() => imageInputRef.current?.click()}
      />

      <div className="editor-workspace">
        {/* Beside the drawers, so that they never cover the page bar */}
        <div className="canvas-area">
          {eyedropperTarget && !readOnlyMode && (
            <button
              type="button"
              id="eyedropper-pill"
              className="spen-oneshot-pill eyedropper-pill"
              onClick={() => setEyedropperTarget(null)}
              title="탭하여 스포이드 취소"
            >
              <Pipette size={14} aria-hidden="true" />
              <span>스포이드: 페이지를 탭해 색 고르기</span>
              <span className="spen-oneshot-cancel">취소</span>
            </button>
          )}

          {sPenOneShotArmed &&
            !readOnlyMode &&
            activeTool !== 'hand' &&
            activeTool !== 'eraser' && (
              <button
                type="button"
                id="spen-oneshot-pill"
                className="spen-oneshot-pill"
                onClick={() => setSPenOneShotArmed(false)}
                title="탭하여 1회 지우개 대기 취소"
              >
                <span className="spen-oneshot-dot" aria-hidden="true" />
                <span>1회 지우개 대기 · 문지르면 펜 복귀</span>
                <span className="spen-oneshot-cancel">취소</span>
              </button>
            )}

          <div
            ref={viewportRef}
            className={`canvas-viewport ${isWritingActive ? 'is-writing' : ''} ${
              zoomWindowOpen ? 'has-zoom-dock' : ''
            }`}
            onContextMenu={(e) => e.preventDefault()}
            onPointerDown={handleViewportPointerDown}
            onPointerMove={handleViewportPointerMove}
            onPointerUp={(e) => handleViewportPointerEnd(e, false)}
            onPointerCancel={(e) => handleViewportPointerEnd(e, true)}
          >
            <div ref={stageRef} className={stageClass}>
              {visiblePages.map((pg) => {
                const { cssWidth, cssHeight } = computePageCssDimensions(pg);
                const pgData = pagesData[pg.pageId];
                const strokes = pgData?.strokes ?? [];
                const elements = pgData?.elements ?? [];
                const isCurr = pg.pageId === currentPage?.pageId;
                const pageCanvas = !isPageDrawn(pg.pageId) ? null : (
                  <PageCanvas
                    key={pg.pageId}
                    pageRef={pg}
                    diaryTemplate={notebook.diaryTemplate}
                    pdfDoc={docFor(pg)}
                    cssWidth={cssWidth}
                    cssHeight={cssHeight}
                    zoom={zoom}
                    readOnlyMode={readOnlyMode}
                    activeTool={activeTool}
                    penConfigs={settings.penConfigs}
                    eraserMode={settings.eraserMode}
                    eraserSize={settings.eraserSize}
                    highlighterOnlyEraser={settings.highlighterOnlyEraser}
                    straightLineHighlighter={settings.straightLineHighlighter}
                    shapeSnapEnabled={settings.shapeSnapEnabled}
                    sPenButtonAction={settings.sPenButtonAction}
                    sPenOneShotArmed={sPenOneShotArmed}
                    eyedropperActive={!!eyedropperTarget && !readOnlyMode}
                    scribbleEraseEnabled={settings.scribbleEraseEnabled}
                    onScribbleErase={handleScribbleErase}
                    onRequestElementLink={(pageId, elementId) =>
                      setLinkPicker({ pageId, elementId })
                    }
                    onCreateLinkArea={(pageId, bbox) => setLinkPicker({ pageId, bbox })}
                    onFollowPageLink={handleFollowPageLink}
                    searchHighlight={
                      searchHighlight?.pageId === pg.pageId ? searchHighlight : null
                    }
                    onPickColor={(color) => {
                      if (color) applyEyedropperColor(color);
                      else {
                        setEyedropperTarget(null);
                        showToast('이 위치에서 색을 읽지 못했습니다.');
                      }
                    }}
                    tapeColor={settings.tapeColor}
                    tapePattern={settings.tapePattern}
                    textDefaults={settings.textDefaults}
                    palmRejection={settings.palmRejection}
                    isNightInverted={settings.pdfNightMode}
                    strokes={strokes}
                    elements={elements}
                    isCurrentPage={isCurr}
                    zoomWindowOpen={zoomWindowOpen}
                    zoomBox={zoomBox}
                    lassoSelection={lassoSelection}
                    editingTextId={editingTextId}
                    selectedElementId={selectedElementId}
                    onCommitStroke={commitNewStroke}
                    onEraseStrokes={(pageId, next) =>
                      replacePageStrokes(pageId, next, true)
                    }
                    onToggleSPenEraser={toggleEraserWithSPen}
                    onToggleSPenOneShot={toggleSPenOneShot}
                    onConsumeSPenOneShot={() => setSPenOneShotArmed(false)}
                    onApplyPageSnapshot={applyPageSnapshot}
                    onAddElement={addPageElement}
                    onUpdateElement={updatePageElement}
                    onDeleteElement={deletePageElement}
                    onReorderElement={reorderPageElement}
                    onSetElementBelowInk={setPageElementBelowInk}
                    onSetElementsLocked={setElementsLocked}
                    onToggleTapeReveal={toggleMaskingTapeReveal}
                    onSelectElement={setSelectedElementId}
                    onStartEditText={setEditingTextId}
                    onStopEditText={() => setEditingTextId(null)}
                    onRecropImage={(pId, elId, dataUrl) =>
                      setRecropTarget({ pageId: pId, elementId: elId, dataUrl })
                    }
                    onRequestImagePicker={() => imageInputRef.current?.click()}
                    onSetLassoSelection={setLassoSelection}
                    onSetClipboard={setClipboard}
                    recentColors={settings.recentColors}
                    onPickCustomColor={pushRecentColor}
                    onSaveVectorSticker={(st) => void addCustomSticker(st)}
                    onMoveZoomBox={setZoomBox}
                    onShowToast={showToast}
                    onNavigateLink={handleNavigateLink}
                    onLinkHoldStateChange={setLinkHoldPos}
                    registerFrameRef={isVertical ? undefined : registerFrameRef}
                  />
                );
                if (!isVertical) return pageCanvas;
                return (
                  <div
                    key={pg.pageId}
                    ref={(el) => registerFrameRef(pg.pageId, el)}
                    data-page-slot={pg.pageId}
                    className={`page-slot ${settings.pdfNightMode ? 'is-night-inverted' : ''}`}
                    style={{ width: cssWidth, height: cssHeight }}
                  >
                    {pageCanvas}
                  </div>
                );
              })}
            </div>
          </div>

          {/* Bottom Floating HUD */}
          <div className={`editor-bottom-hud ${zoomWindowOpen ? 'is-raised' : ''}`}>
            {returnTargetId && returnTargetIdx >= 0 && (
              <button
                type="button"
                id="btn-link-return"
                className="hud-return-btn"
                title={`이전 페이지로 돌아가기 (${returnTargetIdx + 1}쪽)`}
                aria-label={`이전 페이지로 돌아가기 (${returnTargetIdx + 1}쪽)`}
                onClick={() => {
                  popLinkReturn();
                  if (notebook.viewMode === 'vertical') {
                    requestAnimationFrame(() => {
                      frameRefsMap.current
                        .get(returnTargetId)
                        ?.scrollIntoView({ behavior: 'smooth', block: 'start' });
                    });
                  }
                }}
              >
                <CornerUpLeft size={14} />
                <span>{returnTargetIdx + 1}쪽</span>
              </button>
            )}

            <button
              type="button"
              id="btn-prev-page"
              className="icon-btn"
              style={{ width: 28, height: 28 }}
              disabled={currentIndex <= 0}
              onClick={() => jumpToPageByIndex(currentIndex - pageStep)}
              title="이전 페이지"
              aria-label="이전 페이지"
            >
              <ChevronLeft size={16} />
            </button>

            <PageNumberJump
              current={currentIndex + 1}
              total={notebook.pages.length}
              onJump={(n) => jumpToPageByIndex(n - 1, currentPage?.pageId)}
            />

            <button
              type="button"
              id="btn-next-page"
              className="icon-btn"
              style={{ width: 28, height: 28 }}
              disabled={currentIndex >= notebook.pages.length - 1}
              onClick={() => jumpToPageByIndex(currentIndex + pageStep)}
              title="다음 페이지"
              aria-label="다음 페이지"
            >
              <ChevronRight size={16} />
            </button>

            {currentPage && (
              <button
                type="button"
                id="btn-hud-bookmark"
                className={`icon-btn ${currentPage.bookmarked ? 'is-active' : ''}`}
                style={{ width: 28, height: 28 }}
                onClick={() => void togglePageBookmark(currentPage.pageId)}
                title="현재 페이지 북마크"
                aria-label="북마크 토글"
              >
                <Bookmark
                  size={14}
                  fill={currentPage.bookmarked ? 'currentColor' : 'none'}
                />
              </button>
            )}

            <div className="toolbar-divider" style={{ height: 16 }} />

            <button
              type="button"
              id="btn-zoom-out"
              className="icon-btn"
              style={{ width: 28, height: 28 }}
              onClick={() => zoomAroundViewportCenter(zoom - 0.15)}
              title="축소"
              aria-label="축소"
            >
              <ZoomOut size={15} />
            </button>

            <button
              type="button"
              className="hud-page-label"
              onClick={() => zoomAroundViewportCenter(1)}
              title="100%로 초기화"
            >
              {Math.round(zoom * 100)}%
            </button>

            <button
              type="button"
              id="btn-zoom-in"
              className="icon-btn"
              style={{ width: 28, height: 28 }}
              onClick={() => zoomAroundViewportCenter(zoom + 0.15)}
              title="확대"
              aria-label="확대"
            >
              <ZoomIn size={15} />
            </button>

            <button
              type="button"
              id="btn-fit-mode"
              className="hud-fit-btn"
              onClick={() => {
                rememberTop();
                setPageFitMode(settings.pageFitMode === 'page' ? 'width' : 'page');
                setZoom(1);
              }}
              title={
                settings.pageFitMode === 'page'
                  ? '전체 맞춤: 페이지 전체가 한 화면에 보입니다 (누르면 폭 맞춤)'
                  : '폭 맞춤: 페이지가 화면 너비를 채웁니다 (누르면 전체 맞춤)'
              }
              aria-label={settings.pageFitMode === 'page' ? '전체 맞춤' : '폭 맞춤'}
            >
              {settings.pageFitMode === 'page' ? (
                <Maximize2 size={14} />
              ) : (
                <MoveHorizontal size={14} />
              )}
              <span>{settings.pageFitMode === 'page' ? '전체' : '폭'}</span>
            </button>
          </div>

        </div>

        {exportOpen && (
          <ExportModal
            notebook={notebook}
            currentPageNumber={currentIndex + 1}
            buildFiles={buildExport}
            onSave={saveExport}
            onShare={shareFiles}
            canShare={canShareFiles()}
            onClose={() => setExportOpen(false)}
          />
        )}

        {/* Magnified Zoom Window Dock */}
        {zoomWindowOpen && currentPage && (
          <ZoomWindow
            pageRef={currentPage}
            pdfDoc={docFor(currentPage)}
            strokes={pagesData[currentPage.pageId]?.strokes ?? []}
          />
        )}

        {trackerDialog === 'insert' && currentPage && (
          <TrackerInsertDialog
            notebook={notebook}
            pageId={currentPage.pageId}
            onClose={() => setTrackerDialog(null)}
          />
        )}
        {trackerDialog === 'habits' && (
          <HabitManagerDialog notebook={notebook} onClose={() => setTrackerDialog(null)} />
        )}

        {linkPicker && (
          <PageLinkPicker
            notebook={notebook}
            fromPageId={linkPicker.pageId}
            currentTargetId={linkPickerElement?.linkPageId}
            onPick={handlePickLinkTarget}
            onRemove={linkPickerElement?.linkPageId ? handleRemoveLink : undefined}
            onClose={() => setLinkPicker(null)}
          />
        )}

        {pageDrawerOpen && (
          <PageDrawer
            notebook={notebook}
            docFor={docFor}
            outline={outline}
            onJumpToPageId={handleJumpToPageId}
            onJumpToPdfPageNumber={handleJumpToPdfPageNumber}
          />
        )}

        {stickerDrawerOpen && currentPage && (
          <StickerDrawer currentPageId={currentPage.pageId} />
        )}

        {calendarDrawerOpen && currentPage && (
          <CalendarDrawer
            notebook={notebook}
            currentPageId={currentPage.pageId}
            pageWidthPx={computePageCssDimensions(currentPage).cssWidth}
            onJumpToPageId={handleJumpToPageId}
          />
        )}
      </div>

      {(pendingCropFile || recropTarget) && (
        <ImageCropModal
          file={pendingCropFile}
          initialDataUrl={recropTarget?.dataUrl}
          defaultPreset={settings.imageQualityPreset}
          onChangeDefaultPreset={setImageQualityPreset}
          onClose={() => {
            if (pendingCropFile && !recropTarget) {
              restoreToolAfterImageInsert();
            }
            setPendingCropFile(null);
            setRecropTarget(null);
          }}
          onConfirm={handleConfirmImageCrop}
        />
      )}

      {linkHoldPos && (
        <svg
          className={`link-hold-ring ${linkHoldPos.kind === 'element' ? 'is-element' : 'is-link'}`}
          style={{ left: linkHoldPos.x, top: linkHoldPos.y }}
          viewBox="0 0 40 40"
        >
          <circle className="track" cx="20" cy="20" r="16" />
          <circle
            className="progress"
            cx="20"
            cy="20"
            r="16"
            pathLength={100}
          />
        </svg>
      )}
    </div>
  );
}
