import { useEffect, useRef, useState } from 'react';
import { Link2 } from 'lucide-react';
import type { PDFDocumentProxy } from 'pdfjs-dist/types/src/display/api';
import { applyPartialEraser, applyStrokeEraser } from '../../engine/eraser.ts';
import {
  LONG_PRESS_LINK_MS,
  SPEN_HOVER_CONTACT_ARM_MS,
  SPEN_HOVER_COOLDOWN_AFTER_STROKE_MS,
  SPEN_HOVER_LEAVE_GRACE_MS,
  createInitialSPenHoverState,
  extractCoalescedSamples,
  hasExceededLongPressDrift,
  isSPenContactArmed,
  isSPenHoverButtonSignal,
  isSPenSideButtonEraser,
  markSPenHoverLeave,
  shouldAllowPointerForWriting,
  stepSPenHoverMove,
  type SPenHoverState,
} from '../../engine/gestures.ts';
import { computeStrokeBBox, renderStrokeToCanvas, strokesToAdd } from '../../engine/inkRenderer.ts';
import {
  createVectorStickerFromStrokes,
  findHitElementAtPoint,
  selectItemsInLasso,
  transformSelectedItems,
  type Point2D,
} from '../../engine/lasso.ts';
import { renderPaperTemplateToCanvas } from '../../engine/paperTemplates.ts';
import { cancelPdfRender, extractPdfLinks, renderPdfPageToCanvas } from '../../engine/pdfLoader.ts';
import { getCanvasDpr } from '../../engine/zoomAnchor.ts';
import {
  MIN_SAMPLE_ALPHA,
  boxPointToContainedImagePixel,
  pickTopColor,
  pointInRotatedBox,
  readCanvasAtFraction,
  readSourcePixel,
  type Rgba,
} from '../../engine/colorSampling.ts';
import type { SearchRect } from '../../engine/pageSearch.ts';
import { recognizeShape } from '../../engine/shapeRecognition.ts';
import { isLocked, withLock } from '../../engine/elementLock.ts';
import { findScribbleVictims } from '../../engine/scribbleErase.ts';
import type { ZoomBox } from '../../store/useAppStore.ts';
import type {
  ActiveTool,
  ClipboardPayload,
  DiaryTemplate,
  EraserMode,
  LassoSelection,
  MaskingTapeElement,
  PageElement,
  PageRef,
  PdfLinkAnnotation,
  PenKind,
  PenPresetConfig,
  SPenButtonAction,
  StickerItem,
  Stroke,
  TapePattern,
  TextDefaultsConfig,
  TextElement,
} from '../../types/schema.ts';
import { createId, normalizePointToPage } from '../../utils/pageOps.ts';
import { DiaryEventsLayer } from './DiaryEventsLayer.tsx';
import { newTextSize } from '../../engine/textSize.ts';
import { ElementsOverlay, type ElementLiveDrag } from './ElementsOverlay.tsx';
import {
  getElementOpacity,
  isBelowInk,
  moveElementsToEdge,
  setElementsBelowInk,
  setElementsOpacity,
  splitElementsByLayer,
  type ElementOrderAction,
} from '../../engine/elementOrder.ts';
import { LassoSelectionOverlay } from './LassoSelectionOverlay.tsx';

interface PageCanvasProps {
  pageRef: PageRef;
  /** Set for notebooks made from the default diary */
  diaryTemplate?: DiaryTemplate;
  pdfDoc: PDFDocumentProxy | null;
  cssWidth: number;
  cssHeight: number;
  zoom: number;
  /** Eyedropper armed: the next tap on this page picks a colour instead of drawing */
  eyedropperActive?: boolean;
  onPickColor?: (color: string | null) => void;
  /** Search result marks for this page (cleared by the editor after a few seconds) */
  searchHighlight?: { rects: SearchRect[]; key: number } | null;
  /** Zigzag over ink erases the covered strokes instead of adding the zigzag */
  scribbleEraseEnabled?: boolean;
  onScribbleErase?: (pageId: string, strokeIds: string[]) => void;
  /** User page links: pick a target for an element / a lasso area, follow a link */
  onRequestElementLink?: (pageId: string, elementId: string) => void;
  onCreateLinkArea?: (pageId: string, bbox: [number, number, number, number]) => void;
  onFollowPageLink?: (targetPageId: string, fromPageId: string) => void;
  readOnlyMode: boolean;
  activeTool: ActiveTool;
  penConfigs: Record<PenKind, PenPresetConfig>;
  eraserMode: EraserMode;
  eraserSize: number;
  highlighterOnlyEraser: boolean;
  straightLineHighlighter: boolean;
  shapeSnapEnabled: boolean;
  sPenButtonAction: SPenButtonAction;
  sPenOneShotArmed?: boolean;
  tapeColor: string;
  tapePattern: TapePattern;
  textDefaults: TextDefaultsConfig;
  palmRejection: boolean;
  isNightInverted: boolean;
  strokes: Stroke[];
  elements: PageElement[];
  isCurrentPage: boolean;
  zoomWindowOpen: boolean;
  zoomBox: ZoomBox;
  lassoSelection: LassoSelection | null;
  editingTextId: string | null;
  selectedElementId: string | null;
  onCommitStroke: (pageId: string, stroke: Stroke) => void;
  onEraseStrokes: (pageId: string, nextStrokes: Stroke[]) => void;
  onToggleSPenEraser: () => void;
  onToggleSPenOneShot?: () => void;
  onConsumeSPenOneShot?: () => void;
  onApplyPageSnapshot: (
    pageId: string,
    nextStrokes: Stroke[],
    nextElements: PageElement[],
    pushHistory?: boolean,
  ) => void;
  onAddElement: (pageId: string, element: PageElement) => void;
  onUpdateElement: (
    pageId: string,
    elementId: string,
    patch: Partial<PageElement>,
    pushHistory?: boolean,
  ) => void;
  onDeleteElement: (pageId: string, elementId: string) => void;
  onReorderElement?: (pageId: string, elementId: string, action: ElementOrderAction) => void;
  onSetElementBelowInk?: (pageId: string, elementId: string, belowInk: boolean) => void;
  onSetElementsLocked?: (pageId: string, ids: string[], locked: boolean) => void;
  onToggleTapeReveal: (pageId: string, elementId: string) => void;
  onSelectElement: (id: string | null) => void;
  onStartEditText: (id: string | null) => void;
  onStopEditText: () => void;
  onRecropImage: (pageId: string, elementId: string, dataUrl: string) => void;
  onRequestImagePicker: () => void;
  onSetLassoSelection: (sel: LassoSelection | null) => void;
  onSetClipboard: (payload: ClipboardPayload) => void;
  recentColors?: string[];
  onPickCustomColor?: (hex: string) => void;
  onSaveVectorSticker: (item: StickerItem) => void;
  onMoveZoomBox: (box: ZoomBox) => void;
  onShowToast: (msg: string) => void;
  onNavigateLink: (link: PdfLinkAnnotation, fromPageId: string) => void;
  onLinkHoldStateChange: (
    pos: { x: number; y: number; kind: 'link' | 'element' } | null,
  ) => void;
  registerFrameRef?: (pageId: string, el: HTMLDivElement | null) => void;
}

const SHAPE_HOLD_MS = 460;

export function PageCanvas({
  pageRef,
  diaryTemplate,
  pdfDoc,
  cssWidth,
  cssHeight,
  zoom,
  eyedropperActive = false,
  onPickColor,
  searchHighlight = null,
  scribbleEraseEnabled = false,
  onScribbleErase,
  onRequestElementLink,
  onCreateLinkArea,
  onFollowPageLink,
  readOnlyMode,
  activeTool,
  penConfigs,
  eraserMode,
  eraserSize,
  highlighterOnlyEraser,
  straightLineHighlighter,
  shapeSnapEnabled,
  sPenButtonAction,
  sPenOneShotArmed = false,
  tapeColor,
  tapePattern,
  textDefaults,
  palmRejection,
  isNightInverted,
  strokes,
  elements,
  isCurrentPage,
  zoomWindowOpen,
  zoomBox,
  lassoSelection,
  editingTextId,
  selectedElementId,
  onCommitStroke,
  onEraseStrokes,
  onToggleSPenEraser,
  onToggleSPenOneShot,
  onConsumeSPenOneShot,
  onApplyPageSnapshot,
  onAddElement,
  onUpdateElement,
  onDeleteElement,
  onReorderElement,
  onSetElementBelowInk,
  onSetElementsLocked,
  onToggleTapeReveal,
  onSelectElement,
  onStartEditText,
  onStopEditText,
  onRecropImage,
  onRequestImagePicker,
  onSetLassoSelection,
  onSetClipboard,
  recentColors,
  onPickCustomColor,
  onSaveVectorSticker,
  onMoveZoomBox,
  onShowToast,
  onNavigateLink,
  onLinkHoldStateChange,
  registerFrameRef,
}: PageCanvasProps) {
  const frameRef = useRef<HTMLDivElement>(null);
  const bgCanvasRef = useRef<HTMLCanvasElement>(null);
  const inkCanvasRef = useRef<HTMLCanvasElement>(null);
  const liveCanvasRef = useRef<HTMLCanvasElement>(null);
  /** What the ink canvas shows now, so that a new stroke does not redraw all the others */
  const drawnInkRef = useRef<{
    size: string;
    strokes: Stroke[];
    /** Drawn the moment the pen went up, before they reached `strokes` */
    ahead: Stroke[];
  } | null>(null);

  const [links, setLinks] = useState<PdfLinkAnnotation[]>([]);
  // Shared live move/resize/opacity preview for the below-ink and above-ink element layers
  const [elementLiveDrag, setElementLiveDrag] = useState<ElementLiveDrag | null>(null);
  // Lasso group opacity slider: first change of a gesture pushes one undo entry
  const lassoOpacityGestureRef = useRef(false);
  const [debouncedDims, setDebouncedDims] = useState({ w: cssWidth, h: cssHeight });
  const [activeLassoPath, setActiveLassoPath] = useState<Point2D[]>([]);

  const pdfLinks = pageRef.sourceType === 'pdf' && pdfDoc ? links : [];
  // User links: link areas are always tappable (hand / read-only mode); linked images,
  // text and stickers only in read-only mode so the hand tool can still move them
  const userLinks: PdfLinkAnnotation[] = elements
    .filter((el) => el.linkPageId && (el.kind === 'link' || readOnlyMode))
    .map((el) => ({
      id: `user-${el.id}`,
      x: el.x,
      y: el.y,
      w: el.w,
      h: el.h,
      targetPageId: el.linkPageId,
    }));
  const effectiveLinks = userLinks.length > 0 ? [...pdfLinks, ...userLinks] : pdfLinks;
  const linkedElements = elements.filter((el) => el.linkPageId);

  // Active pointer interaction refs
  const pointerIdRef = useRef<number | null>(null);
  const activePointerTypeRef = useRef<string | null>(null);
  const sPenHoverRef = useRef<SPenHoverState>(createInitialSPenHoverState());
  const touchEraseRef = useRef<{ touchId: number } | null>(null);
  const contactTouchBridgeRef = useRef<{
    strokes: Stroke[];
    pageId: string;
    runEraserAt: (xNorm: number, yNorm: number) => boolean;
    scheduleErasePreviewRedraw: () => void;
    cancelErasePreviewRedraw: () => void;
    drawLiveStroke: (stroke: Stroke | null) => void;
    drawEraserCursor: (xPx: number, yPx: number, activeErasing: boolean) => void;
    redrawWorkingStrokesPreview: (list: Stroke[]) => void;
    onEraseStrokes: (pageId: string, nextStrokes: Stroke[]) => void;
  } | null>(null);
  const modeRef = useRef<'draw' | 'erase' | 'lasso' | 'tape' | 'element-press' | null>(null);
  const activeStrokeRef = useRef<Stroke | null>(null);
  const strokeStartTimeRef = useRef<number>(0);
  const workingStrokesRef = useRef<Stroke[]>([]);
  const eraseChangedRef = useRef<boolean>(false);
  const eraseRedrawRafRef = useRef<number | null>(null);
  const lassoPathRef = useRef<Point2D[]>([]);
  const tapeStartRef = useRef<Point2D | null>(null);

  // Shape hold-to-snap timer refs
  const shapeHoldTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const shapeAnchorRef = useRef<{ x: number; y: number }>({ x: 0, y: 0 });
  const shapeSnappedRef = useRef<boolean>(false);

  // Long-press hyperlink & element selection refs
  const longPressTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const holdRingTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const longPressTriggeredRef = useRef<boolean>(false);
  const downClientRef = useRef<{ x: number; y: number }>({ x: 0, y: 0 });
  const downHitElRef = useRef<{ id: string; kind: PageElement['kind'] } | null>(null);
  const downMovedRef = useRef<boolean>(false);

  // Finger touch element / link long-press & masking-tape tap (works even with palm rejection ON)
  const touchElPressRef = useRef<{
    pointerId: number;
    startX: number;
    startY: number;
    elId: string | null;
    elKind: PageElement['kind'] | null;
    link: PdfLinkAnnotation | null;
    moved: boolean;
    longPressed: boolean;
    timer: ReturnType<typeof setTimeout> | null;
    ringTimer: ReturnType<typeof setTimeout> | null;
  } | null>(null);

  // Anchor snapshot for non-cumulative lasso transforms (1 Undo history entry per drag)
  const lassoDragBaseRef = useRef<{
    strokes: Stroke[];
    elements: PageElement[];
    bbox: [number, number, number, number];
    historyCommitted: boolean;
  } | null>(null);

  // ZoomBox frame drag ref
  const zoomBoxDragRef = useRef<{
    startX: number;
    startY: number;
    origX: number;
    origY: number;
  } | null>(null);

  useEffect(() => {
    const timer = setTimeout(() => {
      setDebouncedDims({ w: cssWidth, h: cssHeight });
    }, 90);
    return () => clearTimeout(timer);
  }, [cssWidth, cssHeight, zoom]);

  useEffect(() => {
    let cancelled = false;
    if (pageRef.sourceType !== 'pdf' || !pdfDoc || !pageRef.pdfPageNumber) {
      return;
    }
    void extractPdfLinks(pdfDoc, pageRef.pdfPageNumber, pageRef.rotation)
      .then((extracted) => {
        if (!cancelled) setLinks(extracted);
      })
      .catch(() => {
        if (!cancelled) setLinks([]);
      });
    return () => {
      cancelled = true;
    };
  }, [pageRef.sourceType, pageRef.pdfPageNumber, pageRef.rotation, pdfDoc]);

  useEffect(() => {
    const canvas = bgCanvasRef.current;
    if (!canvas) return;
    const dpr = getCanvasDpr(debouncedDims.w, debouncedDims.h);

    if (pageRef.sourceType === 'pdf') {
      if (!pdfDoc || !pageRef.pdfPageNumber) return;
      void renderPdfPageToCanvas(
        pdfDoc,
        pageRef.pdfPageNumber,
        canvas,
        debouncedDims.w,
        pageRef.rotation,
        dpr,
      );
      return;
    }

    canvas.width = Math.max(1, Math.round(debouncedDims.w * dpr));
    canvas.height = Math.max(1, Math.round(debouncedDims.h * dpr));
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    renderPaperTemplateToCanvas(
      ctx,
      pageRef.template ?? 'blank',
      debouncedDims.w,
      debouncedDims.h,
      pageRef.paperColor,
    );
  }, [
    pageRef.sourceType,
    pageRef.pdfPageNumber,
    pageRef.template,
    pageRef.paperColor,
    pageRef.rotation,
    pdfDoc,
    debouncedDims.w,
    debouncedDims.h,
  ]);

  /** Paint `list` on the ink canvas: only the added strokes when the rest is already there */
  const paintInk = (list: Stroke[]) => {
    const canvas = inkCanvasRef.current;
    if (!canvas) return;
    const dpr = getCanvasDpr(cssWidth, cssHeight);
    const targetW = Math.max(1, Math.round(cssWidth * dpr));
    const targetH = Math.max(1, Math.round(cssHeight * dpr));
    const ctx = canvas.getContext('2d', { alpha: true });
    if (!ctx) return;
    const size = `${cssWidth}x${cssHeight}@${dpr}`;
    const drawn = drawnInkRef.current;
    const added = drawn?.size === size ? strokesToAdd(drawn.strokes, list) : null;
    drawnInkRef.current = { size, strokes: list, ahead: [] };
    // Strokes drawn ahead must be the first added ones, or something would be missing or left over
    if (drawn && added && drawn.ahead.every((s, i) => added[i] === s)) {
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      for (const stroke of added.slice(drawn.ahead.length)) {
        renderStrokeToCanvas(ctx, stroke, cssWidth, cssHeight, isNightInverted);
      }
      return;
    }
    if (canvas.width !== targetW || canvas.height !== targetH) {
      canvas.width = targetW;
      canvas.height = targetH;
    }
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, cssWidth, cssHeight);
    for (const stroke of list) {
      renderStrokeToCanvas(ctx, stroke, cssWidth, cssHeight, isNightInverted);
    }
  };
  const paintInkRef = useRef(paintInk);
  const strokesRef = useRef(strokes);
  useEffect(() => {
    paintInkRef.current = paintInk;
    strokesRef.current = strokes;
  });

  useEffect(() => {
    paintInkRef.current(strokes);
  }, [strokes, cssWidth, cssHeight, isNightInverted]);

  // The browser can take a canvas back (tablet in the background): draw it all again
  useEffect(() => {
    const canvases = [bgCanvasRef.current, inkCanvasRef.current, liveCanvasRef.current];
    const ink = inkCanvasRef.current;
    const redrawAll = () => {
      drawnInkRef.current = null;
      paintInkRef.current(strokesRef.current);
    };
    ink?.addEventListener('contextrestored', redrawAll);
    return () => {
      ink?.removeEventListener('contextrestored', redrawAll);
      // Safari keeps the memory of a removed canvas for a while unless it is made empty
      drawnInkRef.current = null;
      for (const canvas of canvases) {
        if (!canvas) continue;
        cancelPdfRender(canvas);
        canvas.width = 0;
        canvas.height = 0;
      }
    };
  }, []);

  useEffect(() => {
    const live = liveCanvasRef.current;
    if (!live) return;
    const dpr = getCanvasDpr(cssWidth, cssHeight);
    const targetW = Math.max(1, Math.round(cssWidth * dpr));
    const targetH = Math.max(1, Math.round(cssHeight * dpr));
    if (live.width !== targetW || live.height !== targetH) {
      live.width = targetW;
      live.height = targetH;
    }
  }, [cssWidth, cssHeight]);

  const clearLongPressTimers = () => {
    if (longPressTimerRef.current) {
      clearTimeout(longPressTimerRef.current);
      longPressTimerRef.current = null;
    }
    if (holdRingTimerRef.current) {
      clearTimeout(holdRingTimerRef.current);
      holdRingTimerRef.current = null;
    }
    onLinkHoldStateChange(null);
  };

  const clearShapeTimer = () => {
    if (shapeHoldTimerRef.current) {
      clearTimeout(shapeHoldTimerRef.current);
      shapeHoldTimerRef.current = null;
    }
  };

  const clearTouchElTimers = () => {
    const t = touchElPressRef.current;
    if (!t) return;
    if (t.timer) {
      clearTimeout(t.timer);
      t.timer = null;
    }
    if (t.ringTimer) {
      clearTimeout(t.ringTimer);
      t.ringTimer = null;
    }
    onLinkHoldStateChange(null);
  };

  const cancelErasePreviewRedraw = () => {
    if (eraseRedrawRafRef.current !== null && typeof cancelAnimationFrame !== 'undefined') {
      cancelAnimationFrame(eraseRedrawRafRef.current);
      eraseRedrawRafRef.current = null;
    }
  };

  const scheduleErasePreviewRedraw = () => {
    if (typeof requestAnimationFrame === 'undefined') {
      redrawWorkingStrokesPreview(workingStrokesRef.current);
      return;
    }
    if (eraseRedrawRafRef.current !== null) return;
    eraseRedrawRafRef.current = requestAnimationFrame(() => {
      eraseRedrawRafRef.current = null;
      redrawWorkingStrokesPreview(workingStrokesRef.current);
    });
  };

  const onLinkHoldStateChangeRef = useRef(onLinkHoldStateChange);
  useEffect(() => {
    onLinkHoldStateChangeRef.current = onLinkHoldStateChange;
  }, [onLinkHoldStateChange]);

  useEffect(() => {
    const handleWindowTouchEnd = (e: PointerEvent) => {
      const cur = touchElPressRef.current;
      if (cur && cur.pointerId === e.pointerId) {
        if (cur.timer) {
          clearTimeout(cur.timer);
          cur.timer = null;
        }
        if (cur.ringTimer) {
          clearTimeout(cur.ringTimer);
          cur.ringTimer = null;
        }
        onLinkHoldStateChangeRef.current(null);
        touchElPressRef.current = null;
      }
    };
    window.addEventListener('pointerup', handleWindowTouchEnd);
    window.addEventListener('pointercancel', handleWindowTouchEnd);
    return () => {
      window.removeEventListener('pointerup', handleWindowTouchEnd);
      window.removeEventListener('pointercancel', handleWindowTouchEnd);
    };
  }, []);

  useEffect(() => {
    return () => {
      const hadTimer = Boolean(
        longPressTimerRef.current ||
          holdRingTimerRef.current ||
          touchElPressRef.current?.timer ||
          touchElPressRef.current?.ringTimer,
      );
      if (longPressTimerRef.current) clearTimeout(longPressTimerRef.current);
      if (holdRingTimerRef.current) clearTimeout(holdRingTimerRef.current);
      if (shapeHoldTimerRef.current) clearTimeout(shapeHoldTimerRef.current);
      if (touchElPressRef.current?.timer) clearTimeout(touchElPressRef.current.timer);
      if (touchElPressRef.current?.ringTimer) clearTimeout(touchElPressRef.current.ringTimer);
      if (eraseRedrawRafRef.current !== null && typeof cancelAnimationFrame !== 'undefined') {
        cancelAnimationFrame(eraseRedrawRafRef.current);
      }
      if (hadTimer) {
        onLinkHoldStateChangeRef.current(null);
      }
    };
  }, []);

  const drawLiveStroke = (stroke: Stroke | null) => {
    const live = liveCanvasRef.current;
    if (!live) return;
    const dpr = getCanvasDpr(cssWidth, cssHeight);
    const ctx = live.getContext('2d', { alpha: true });
    if (!ctx) return;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, cssWidth, cssHeight);
    if (stroke) {
      renderStrokeToCanvas(ctx, stroke, cssWidth, cssHeight, isNightInverted);
    }
  };

  const drawEraserCursor = (xPx: number, yPx: number, activeErasing: boolean) => {
    const live = liveCanvasRef.current;
    if (!live) return;
    const dpr = getCanvasDpr(cssWidth, cssHeight);
    const ctx = live.getContext('2d', { alpha: true });
    if (!ctx) return;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, cssWidth, cssHeight);
    const r = Math.max(3, (eraserSize / 1000) * cssWidth);
    ctx.save();
    ctx.beginPath();
    ctx.arc(xPx, yPx, r, 0, Math.PI * 2);
    if (activeErasing) {
      ctx.fillStyle = 'rgba(225, 29, 72, 0.14)';
      ctx.fill();
      ctx.strokeStyle = 'rgba(225, 29, 72, 0.85)';
      ctx.lineWidth = 1.6;
    } else {
      ctx.strokeStyle = 'rgba(37, 99, 235, 0.72)';
      ctx.setLineDash([4, 3]);
      ctx.lineWidth = 1.4;
    }
    ctx.stroke();
    ctx.restore();
  };

  const drawTapePreview = (a: Point2D, b: Point2D) => {
    const live = liveCanvasRef.current;
    if (!live) return;
    const dpr = getCanvasDpr(cssWidth, cssHeight);
    const ctx = live.getContext('2d', { alpha: true });
    if (!ctx) return;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, cssWidth, cssHeight);

    const x = Math.min(a.x, b.x) * cssWidth;
    const y = Math.min(a.y, b.y) * cssHeight;
    const w = Math.max(18, Math.abs(b.x - a.x) * cssWidth);
    const h = Math.max(22, Math.abs(b.y - a.y) * cssHeight);
    ctx.save();
    ctx.globalAlpha = 0.95;
    ctx.fillStyle = tapeColor;
    ctx.fillRect(x, y, w, h);
    ctx.strokeStyle = '#ffffff';
    ctx.setLineDash([4, 3]);
    ctx.strokeRect(x, y, w, h);
    ctx.restore();
  };

  const redrawWorkingStrokesPreview = paintInk;

  const handlePointerLeave = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (
      e.nativeEvent.pointerType === 'touch' &&
      touchElPressRef.current?.pointerId === e.pointerId
    ) {
      clearTouchElTimers();
      touchElPressRef.current = null;
      return;
    }
    if (pointerIdRef.current !== null) return;
    const wasActive = sPenHoverRef.current.active;
    const { nextState, commitErase } = markSPenHoverLeave(
      sPenHoverRef.current,
      sPenButtonAction,
      performance.now(),
    );
    sPenHoverRef.current = nextState;
    if (wasActive) {
      drawLiveStroke(null);
    }
    if (commitErase && eraseChangedRef.current) {
      cancelErasePreviewRedraw();
      onEraseStrokes(pageRef.pageId, workingStrokesRef.current);
      eraseChangedRef.current = false;
    }
  };

  const findHitLink = (xNorm: number, yNorm: number): PdfLinkAnnotation | undefined => {
    return effectiveLinks.find(
      (l) => xNorm >= l.x && xNorm <= l.x + l.w && yNorm >= l.y && yNorm <= l.y + l.h,
    );
  };

  const runEraserAt = (xNorm: number, yNorm: number): boolean => {
    const radiusNorm = eraserSize / 1000;
    const result =
      eraserMode === 'stroke'
        ? applyStrokeEraser(
            workingStrokesRef.current,
            xNorm,
            yNorm,
            radiusNorm,
            highlighterOnlyEraser,
          )
        : applyPartialEraser(
            workingStrokesRef.current,
            xNorm,
            yNorm,
            radiusNorm,
            highlighterOnlyEraser,
          );
    if (result.changed) {
      workingStrokesRef.current = result.strokes;
      eraseChangedRef.current = true;
    }
    return result.changed;
  };

  useEffect(() => {
    contactTouchBridgeRef.current = {
      strokes,
      pageId: pageRef.pageId,
      runEraserAt,
      scheduleErasePreviewRedraw,
      cancelErasePreviewRedraw,
      drawLiveStroke,
      drawEraserCursor,
      redrawWorkingStrokesPreview,
      onEraseStrokes,
    };
  });

  useEffect(() => {
    const live = liveCanvasRef.current;
    if (!live || sPenButtonAction !== 'contact-erase' || readOnlyMode || activeTool === 'hand') {
      touchEraseRef.current = null;
      return;
    }

    const findTrackedTouch = (list: TouchList, id: number): Touch | null => {
      for (let i = 0; i < list.length; i += 1) {
        const item = list.item(i);
        if (item && item.identifier === id) return item;
      }
      return null;
    };

    const onTouchStart = (ev: TouchEvent) => {
      if (
        pointerIdRef.current !== null ||
        touchEraseRef.current !== null ||
        ev.touches.length !== 1
      ) {
        return;
      }
      const touch = ev.touches.item(0);
      if (!touch) return;
      const touchType = (touch as Touch & { touchType?: string }).touchType;
      if (touchType === 'direct') return;
      if (!isSPenContactArmed(sPenHoverRef.current, performance.now())) return;
      const bridge = contactTouchBridgeRef.current;
      if (!bridge) return;

      ev.preventDefault();
      touchEraseRef.current = { touchId: touch.identifier };
      sPenHoverRef.current = {
        ...createInitialSPenHoverState(),
        lastPenUpTs: 0,
      };
      workingStrokesRef.current = bridge.strokes.slice();
      eraseChangedRef.current = false;
      strokeStartTimeRef.current = performance.now();

      const rect = live.getBoundingClientRect();
      const pt = normalizePointToPage(
        touch.clientX,
        touch.clientY,
        rect,
        0.5,
        strokeStartTimeRef.current,
      );
      if (bridge.runEraserAt(pt.x, pt.y)) {
        bridge.scheduleErasePreviewRedraw();
      }
      bridge.drawEraserCursor(touch.clientX - rect.left, touch.clientY - rect.top, true);
    };

    const onTouchMove = (ev: TouchEvent) => {
      const tracked = touchEraseRef.current;
      if (!tracked) return;
      const touch =
        findTrackedTouch(ev.touches, tracked.touchId) ??
        findTrackedTouch(ev.changedTouches, tracked.touchId);
      if (!touch) return;
      const bridge = contactTouchBridgeRef.current;
      if (!bridge) return;

      ev.preventDefault();
      const rect = live.getBoundingClientRect();
      const pt = normalizePointToPage(
        touch.clientX,
        touch.clientY,
        rect,
        0.5,
        strokeStartTimeRef.current,
      );
      if (bridge.runEraserAt(pt.x, pt.y)) {
        bridge.scheduleErasePreviewRedraw();
      }
      bridge.drawEraserCursor(touch.clientX - rect.left, touch.clientY - rect.top, true);
    };

    const finishTouchErase = (ev: TouchEvent, cancelled: boolean) => {
      const tracked = touchEraseRef.current;
      if (!tracked) return;
      const matched = findTrackedTouch(ev.changedTouches, tracked.touchId);
      if (!matched && ev.touches.length > 0) return;
      touchEraseRef.current = null;
      const bridge = contactTouchBridgeRef.current;
      if (!bridge) return;

      bridge.cancelErasePreviewRedraw();
      bridge.drawLiveStroke(null);
      if (!cancelled && eraseChangedRef.current) {
        bridge.onEraseStrokes(bridge.pageId, workingStrokesRef.current);
      } else if (cancelled && eraseChangedRef.current) {
        bridge.redrawWorkingStrokesPreview(bridge.strokes);
      }
      eraseChangedRef.current = false;
    };

    const onTouchEnd = (ev: TouchEvent) => finishTouchErase(ev, false);
    const onTouchCancel = (ev: TouchEvent) => finishTouchErase(ev, true);

    live.addEventListener('touchstart', onTouchStart, { passive: false });
    live.addEventListener('touchmove', onTouchMove, { passive: false });
    live.addEventListener('touchend', onTouchEnd, { passive: false });
    live.addEventListener('touchcancel', onTouchCancel, { passive: false });

    return () => {
      live.removeEventListener('touchstart', onTouchStart);
      live.removeEventListener('touchmove', onTouchMove);
      live.removeEventListener('touchend', onTouchEnd);
      live.removeEventListener('touchcancel', onTouchCancel);
      touchEraseRef.current = null;
    };
  }, [sPenButtonAction, readOnlyMode, activeTool]);

  const scheduleShapeSnapCheck = (penKind: PenKind) => {
    clearShapeTimer();
    if (!shapeSnapEnabled || penKind === 'highlighter' || shapeSnappedRef.current) return;
    shapeHoldTimerRef.current = setTimeout(() => {
      const current = activeStrokeRef.current;
      if (!current || current.points.length < 4) return;
      const aspect = cssWidth / Math.max(1, cssHeight);
      const recognized = recognizeShape(current.points, aspect);
      if (recognized) {
        shapeSnappedRef.current = true;
        const snappedStroke: Stroke = {
          ...current,
          straightLine: false,
          points: recognized.points,
          bbox: computeStrokeBBox(recognized.points, current.size),
        };
        activeStrokeRef.current = snappedStroke;
        drawLiveStroke(snappedStroke);
        onShowToast(`도형 자동 보정: ${recognized.labelKo}`);
      }
    }, SHAPE_HOLD_MS);
  };

  const createTextBoxAt = (xNorm: number, yNorm: number) => {
    const boxW = 0.36;
    const boxH = 0.085;
    const x = Math.max(0.02, Math.min(1 - boxW - 0.02, xNorm));
    const y = Math.max(0.02, Math.min(1 - boxH - 0.02, yNorm));
    const newTextEl: TextElement = {
      id: createId('el'),
      kind: 'text',
      x,
      y,
      w: boxW,
      h: boxH,
      rotation: 0,
      mode: 'text',
      text: '',
      checklist: [],
      fontFamily: textDefaults.fontFamily,
      fontSize: newTextSize(textDefaults.fontSize, cssWidth),
      color: textDefaults.color,
      backgroundColor: textDefaults.backgroundColor,
      bold: false,
      italic: false,
      align: 'left',
    };
    onAddElement(pageRef.pageId, newTextEl);
    onSelectElement(newTextEl.id);
    onStartEditText(newTextEl.id);
  };

  const handlePointerDown = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (readOnlyMode || activeTool === 'hand') return;

    const native = e.nativeEvent;
    if (!shouldAllowPointerForWriting(native, palmRejection)) {
      // Palm rejection ON: finger can still long-press elements/links or tap masking tape
      if (native.pointerType === 'touch') {
        const liveCanvas = liveCanvasRef.current;
        if (!liveCanvas) return;
        const r = liveCanvas.getBoundingClientRect();
        const tx = (e.clientX - r.left) / Math.max(1, r.width);
        const ty = (e.clientY - r.top) / Math.max(1, r.height);
        clearTouchElTimers();
        touchElPressRef.current = null;
        const touchHit = findHitElementAtPoint(elements, tx, ty, pageAspect);
        const touchLink = touchHit ? null : (findHitLink(tx, ty) ?? null);
        if (touchHit || touchLink) {
          const pid = e.pointerId;
          const holdX = e.clientX;
          const holdY = e.clientY;
          const press = {
            pointerId: pid,
            startX: holdX,
            startY: holdY,
            elId: touchHit ? touchHit.id : null,
            elKind: touchHit ? touchHit.kind : null,
            link: touchLink,
            moved: false,
            longPressed: false,
            timer: null as ReturnType<typeof setTimeout> | null,
            ringTimer: null as ReturnType<typeof setTimeout> | null,
          };
          press.ringTimer = setTimeout(() => {
            onLinkHoldStateChange({
              x: holdX,
              y: holdY,
              kind: touchHit ? 'element' : 'link',
            });
          }, 110);
          press.timer = setTimeout(() => {
            const cur = touchElPressRef.current;
            if (cur && cur.pointerId === pid && !cur.moved) {
              cur.longPressed = true;
              clearTouchElTimers();
              if (touchHit) {
                onSelectElement(touchHit.id);
              } else if (touchLink) {
                onNavigateLink(touchLink, pageRef.pageId);
              }
            }
          }, LONG_PRESS_LINK_MS);
          touchElPressRef.current = press;
        } else if (selectedElementId || editingTextId) {
          touchElPressRef.current = {
            pointerId: e.pointerId,
            startX: e.clientX,
            startY: e.clientY,
            elId: null,
            elKind: null,
            link: null,
            moved: false,
            longPressed: false,
            timer: null,
            ringTimer: null,
          };
        }
      }
      return;
    }

    const handOffFromTouchErase = touchEraseRef.current !== null;
    if (handOffFromTouchErase) {
      touchEraseRef.current = null;
    }

    const now = performance.now();
    const hoverState = sPenHoverRef.current;
    const hoverArmed =
      sPenButtonAction === 'contact-erase' &&
      native.pointerType === 'pen' &&
      isSPenContactArmed(hoverState, now);

    // S Pen barrel button held while hovering (not yet armed): arm contact-erase, never draw a dot
    if (
      sPenButtonAction === 'contact-erase' &&
      !hoverArmed &&
      !handOffFromTouchErase &&
      isSPenHoverButtonSignal(native)
    ) {
      e.preventDefault();
      sPenHoverRef.current = {
        ...hoverState,
        active: true,
        erasing: false,
        armedUntil: now + SPEN_HOVER_CONTACT_ARM_MS,
        releasedAt: 0,
      };
      return;
    }

    if (sPenButtonAction === 'one-shot' && isSPenHoverButtonSignal(native)) {
      e.preventDefault();
      if (!hoverState.active) {
        const cooledDown =
          hoverState.lastPenUpTs > 0 &&
          now - hoverState.lastPenUpTs < SPEN_HOVER_COOLDOWN_AFTER_STROKE_MS &&
          !isSPenSideButtonEraser(native);
        if (!cooledDown) {
          onToggleSPenOneShot?.();
          sPenHoverRef.current = {
            ...hoverState,
            active: true,
            erasing: false,
            armedUntil: 0,
            releasedAt: 0,
          };
        }
      }
      return;
    }

    // Clicking empty canvas clears active element/text focus
    onSelectElement(null);
    if (editingTextId) {
      onStopEditText();
    }

    if (pointerIdRef.current !== null) {
      // Never let a stray palm/finger touch cancel an active S Pen stroke
      if (activePointerTypeRef.current === 'pen' && native.pointerType !== 'pen') {
        return;
      }
      clearLongPressTimers();
      clearShapeTimer();
      pointerIdRef.current = null;
      activePointerTypeRef.current = null;
      modeRef.current = null;
      activeStrokeRef.current = null;
      setActiveLassoPath([]);
      drawLiveStroke(null);
      if (native.pointerType !== 'pen') {
        return;
      }
    }

    const oneShotErase =
      sPenButtonAction === 'one-shot' &&
      Boolean(sPenOneShotArmed) &&
      native.pointerType === 'pen';
    const continuedHoverErase = (hoverArmed && hoverState.erasing) || handOffFromTouchErase;
    const sPenErase =
      isSPenSideButtonEraser(native) ||
      hoverArmed ||
      oneShotErase ||
      handOffFromTouchErase;
    if (native.pointerType !== 'pen' && e.button !== 0 && !sPenErase) return;
    if (native.pointerType === 'pen') {
      e.preventDefault();
    }

    if (hoverState.active || hoverArmed) {
      sPenHoverRef.current = {
        ...createInitialSPenHoverState(),
        lastPenUpTs: hoverState.lastPenUpTs,
      };
      drawLiveStroke(null);
    }

    const canvas = liveCanvasRef.current;
    if (!canvas) return;
    const rect = canvas.getBoundingClientRect();
    strokeStartTimeRef.current = now;
    const firstPt = normalizePointToPage(
      e.clientX,
      e.clientY,
      rect,
      e.pressure,
      now,
      now,
    );

    // Elements sent below the handwriting are a writing surface for the pen: a still pen must not
    // long-press-select them (finger / mouse long-press still does). Same for locked ones, except
    // that tapping locked tape still opens it.
    const penSelectableElements =
      native.pointerType === 'pen'
        ? elements.filter((el) => !isBelowInk(el) && (!isLocked(el) || el.kind === 'tape'))
        : elements;
    const hitEl = !sPenErase
      ? findHitElementAtPoint(penSelectableElements, firstPt.x, firstPt.y, pageAspect)
      : null;
    const hitLink = !sPenErase && !hitEl ? findHitLink(firstPt.x, firstPt.y) : undefined;
    downHitElRef.current = hitEl ? { id: hitEl.id, kind: hitEl.kind } : null;
    downMovedRef.current = false;

    const startElementLongPress = (targetEl: PageElement, holdX: number, holdY: number) => {
      if (native.pointerType === 'pen' && isLocked(targetEl)) return;
      holdRingTimerRef.current = setTimeout(() => {
        onLinkHoldStateChange({ x: holdX, y: holdY, kind: 'element' });
      }, 110);
      longPressTimerRef.current = setTimeout(() => {
        longPressTriggeredRef.current = true;
        activeStrokeRef.current = null;
        lassoPathRef.current = [];
        tapeStartRef.current = null;
        setActiveLassoPath([]);
        clearShapeTimer();
        drawLiveStroke(null);
        if (modeRef.current === 'erase' && eraseChangedRef.current) {
          cancelErasePreviewRedraw();
          eraseChangedRef.current = false;
          redrawWorkingStrokesPreview(strokes);
        }
        clearLongPressTimers();
        onSelectElement(targetEl.id);
      }, LONG_PRESS_LINK_MS);
    };

    const startLinkLongPress = (targetLink: PdfLinkAnnotation, holdX: number, holdY: number) => {
      holdRingTimerRef.current = setTimeout(() => {
        onLinkHoldStateChange({ x: holdX, y: holdY, kind: 'link' });
      }, 110);
      longPressTimerRef.current = setTimeout(() => {
        longPressTriggeredRef.current = true;
        activeStrokeRef.current = null;
        lassoPathRef.current = [];
        tapeStartRef.current = null;
        setActiveLassoPath([]);
        clearShapeTimer();
        drawLiveStroke(null);
        if (modeRef.current === 'erase' && eraseChangedRef.current) {
          cancelErasePreviewRedraw();
          eraseChangedRef.current = false;
          redrawWorkingStrokesPreview(strokes);
        }
        clearLongPressTimers();
        onNavigateLink(targetLink, pageRef.pageId);
      }, LONG_PRESS_LINK_MS);
    };

    // Insertion tools pressed on top of an existing element or hyperlink: wait for tap vs long-press
    if (
      (hitEl || hitLink) &&
      !sPenErase &&
      (activeTool === 'text' || activeTool === 'image' || activeTool === 'sticker')
    ) {
      e.preventDefault();
      pointerIdRef.current = e.pointerId;
      activePointerTypeRef.current = native.pointerType || null;
      longPressTriggeredRef.current = false;
      downClientRef.current = { x: e.clientX, y: e.clientY };
      try {
        canvas.setPointerCapture(e.pointerId);
      } catch {
        // Ignore synthetic events
      }
      modeRef.current = 'element-press';
      if (hitEl) {
        startElementLongPress(hitEl, e.clientX, e.clientY);
      } else if (hitLink) {
        startLinkLongPress(hitLink, e.clientX, e.clientY);
      }
      return;
    }

    // Handle Text tool single-tap creation
    if (!sPenErase && activeTool === 'text') {
      e.preventDefault();
      createTextBoxAt(firstPt.x, firstPt.y);
      return;
    }

    if (!sPenErase && activeTool === 'image') {
      onRequestImagePicker();
      return;
    }

    if (!sPenErase && activeTool === 'sticker') {
      return;
    }

    pointerIdRef.current = e.pointerId;
    activePointerTypeRef.current = native.pointerType || null;
    longPressTriggeredRef.current = false;
    shapeSnappedRef.current = false;
    downClientRef.current = { x: e.clientX, y: e.clientY };

    try {
      canvas.setPointerCapture(e.pointerId);
    } catch {
      // Ignore synthetic events
    }

    if (hitEl) {
      startElementLongPress(hitEl, e.clientX, e.clientY);
    } else if (hitLink) {
      startLinkLongPress(hitLink, e.clientX, e.clientY);
    }

    if (sPenErase || activeTool === 'eraser') {
      if (oneShotErase) {
        onConsumeSPenOneShot?.();
      }
      modeRef.current = 'erase';
      if (!continuedHoverErase) {
        workingStrokesRef.current = strokes.slice();
        eraseChangedRef.current = false;
      }
      if (runEraserAt(firstPt.x, firstPt.y)) {
        scheduleErasePreviewRedraw();
      }
      drawEraserCursor(e.clientX - rect.left, e.clientY - rect.top, true);
      return;
    }

    if (activeTool === 'lasso') {
      modeRef.current = 'lasso';
      onSetLassoSelection(null);
      lassoPathRef.current = [{ x: firstPt.x, y: firstPt.y }];
      setActiveLassoPath([{ x: firstPt.x, y: firstPt.y }]);
      return;
    }

    if (activeTool === 'tape') {
      modeRef.current = 'tape';
      tapeStartRef.current = { x: firstPt.x, y: firstPt.y };
      drawTapePreview(firstPt, firstPt);
      return;
    }

    // Pen drawing mode
    const penKind: PenKind =
      activeTool === 'ballpoint' || activeTool === 'brush' || activeTool === 'highlighter'
        ? activeTool
        : 'fountain';
    const cfg = penConfigs[penKind];
    modeRef.current = 'draw';
    shapeAnchorRef.current = { x: e.clientX, y: e.clientY };

    const draft: Stroke = {
      id: createId('stk'),
      tool: penKind,
      color: cfg.color,
      size: cfg.size,
      opacity: cfg.opacity,
      straightLine: penKind === 'highlighter' ? straightLineHighlighter : false,
      points: [firstPt],
      bbox: [firstPt.x, firstPt.y, firstPt.x, firstPt.y],
    };
    activeStrokeRef.current = draft;
    drawLiveStroke(draft);
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const touchPress = touchElPressRef.current;
    if (touchPress && touchPress.pointerId === e.pointerId) {
      if (
        !touchPress.moved &&
        Math.hypot(e.clientX - touchPress.startX, e.clientY - touchPress.startY) > 10
      ) {
        touchPress.moved = true;
        clearTouchElTimers();
      }
      return;
    }

    if (pointerIdRef.current === null) {
      if (
        !readOnlyMode &&
        activeTool !== 'hand' &&
        sPenButtonAction !== 'off' &&
        e.nativeEvent.pointerType === 'pen'
      ) {
        const canvas = liveCanvasRef.current;
        if (!canvas) return;
        const { nextState, action } = stepSPenHoverMove(
          sPenHoverRef.current,
          e.nativeEvent,
          sPenButtonAction,
          performance.now(),
        );
        sPenHoverRef.current = nextState;

        if (action.kind === 'erase-start' || action.kind === 'erase-move') {
          e.preventDefault();
        }

        if (action.kind === 'erase-start') {
          workingStrokesRef.current = strokes.slice();
          eraseChangedRef.current = false;
          const rect = canvas.getBoundingClientRect();
          const samples = extractCoalescedSamples(e.nativeEvent);
          let dirty = false;
          for (const sample of samples) {
            const pt = normalizePointToPage(
              sample.x,
              sample.y,
              rect,
              sample.pressure,
              strokeStartTimeRef.current,
            );
            if (runEraserAt(pt.x, pt.y)) dirty = true;
          }
          if (dirty) scheduleErasePreviewRedraw();
          drawEraserCursor(e.clientX - rect.left, e.clientY - rect.top, true);
        } else if (action.kind === 'erase-move') {
          const rect = canvas.getBoundingClientRect();
          const samples = extractCoalescedSamples(e.nativeEvent);
          let dirty = false;
          for (const sample of samples) {
            const pt = normalizePointToPage(
              sample.x,
              sample.y,
              rect,
              sample.pressure,
              strokeStartTimeRef.current,
            );
            if (runEraserAt(pt.x, pt.y)) dirty = true;
          }
          if (dirty) scheduleErasePreviewRedraw();
          drawEraserCursor(e.clientX - rect.left, e.clientY - rect.top, true);
        } else if (action.kind === 'erase-end') {
          cancelErasePreviewRedraw();
          drawLiveStroke(null);
          if (action.commit && eraseChangedRef.current) {
            onEraseStrokes(pageRef.pageId, workingStrokesRef.current);
          }
          eraseChangedRef.current = false;
        } else if (action.kind === 'toggle-eraser') {
          cancelErasePreviewRedraw();
          drawLiveStroke(null);
          onToggleSPenEraser();
        } else if (action.kind === 'toggle-one-shot') {
          cancelErasePreviewRedraw();
          drawLiveStroke(null);
          onToggleSPenOneShot?.();
        }
      }
      return;
    }

    if (pointerIdRef.current !== e.pointerId) return;

    if (
      !downMovedRef.current &&
      hasExceededLongPressDrift(
        downClientRef.current.x,
        downClientRef.current.y,
        e.clientX,
        e.clientY,
      )
    ) {
      downMovedRef.current = true;
      if (longPressTimerRef.current) {
        clearLongPressTimers();
      }
    }

    if (longPressTriggeredRef.current) return;
    if (modeRef.current === 'element-press') return;

    const canvas = liveCanvasRef.current;
    if (!canvas) return;
    const rect = canvas.getBoundingClientRect();
    const samples = extractCoalescedSamples(e.nativeEvent);

    // Allow holding S Pen barrel button mid-stroke to erase cleanly
    if (modeRef.current === 'draw' && isSPenSideButtonEraser(e.nativeEvent)) {
      clearShapeTimer();
      activeStrokeRef.current = null;
      drawLiveStroke(null);
      modeRef.current = 'erase';
      workingStrokesRef.current = strokes.slice();
      eraseChangedRef.current = false;
    }

    if (modeRef.current === 'erase') {
      let dirty = false;
      for (const sample of samples) {
        const pt = normalizePointToPage(
          sample.x,
          sample.y,
          rect,
          sample.pressure,
          strokeStartTimeRef.current,
        );
        if (runEraserAt(pt.x, pt.y)) dirty = true;
      }
      if (dirty) scheduleErasePreviewRedraw();
      drawEraserCursor(e.clientX - rect.left, e.clientY - rect.top, true);
      return;
    }

    if (modeRef.current === 'lasso') {
      const nextPts = lassoPathRef.current.slice();
      for (const sample of samples) {
        const pt = normalizePointToPage(
          sample.x,
          sample.y,
          rect,
          sample.pressure,
          strokeStartTimeRef.current,
        );
        nextPts.push({ x: pt.x, y: pt.y });
      }
      lassoPathRef.current = nextPts;
      setActiveLassoPath(nextPts);
      return;
    }

    if (modeRef.current === 'tape' && tapeStartRef.current) {
      const pt = normalizePointToPage(
        e.clientX,
        e.clientY,
        rect,
        e.pressure,
        strokeStartTimeRef.current,
      );
      drawTapePreview(tapeStartRef.current, { x: pt.x, y: pt.y });
      return;
    }

    if (modeRef.current === 'draw' && activeStrokeRef.current) {
      if (shapeSnappedRef.current) {
        // Keep snapped shape crisp once hold-to-snap triggers until pointer up
        return;
      }

      if (Math.hypot(e.clientX - shapeAnchorRef.current.x, e.clientY - shapeAnchorRef.current.y) > 5) {
        shapeAnchorRef.current = { x: e.clientX, y: e.clientY };
        scheduleShapeSnapCheck(activeStrokeRef.current.tool);
      }

      const nextPoints = activeStrokeRef.current.points.slice();
      for (const sample of samples) {
        nextPoints.push(
          normalizePointToPage(
            sample.x,
            sample.y,
            rect,
            sample.pressure,
            strokeStartTimeRef.current,
          ),
        );
      }
      activeStrokeRef.current = {
        ...activeStrokeRef.current,
        points: nextPoints,
      };
      drawLiveStroke(activeStrokeRef.current);
    }
  };

  const finishPointer = (e: React.PointerEvent<HTMLCanvasElement>, cancelled = false) => {
    const touchPress = touchElPressRef.current;
    if (touchPress && touchPress.pointerId === e.pointerId) {
      clearTouchElTimers();
      touchElPressRef.current = null;
      if (!cancelled && !touchPress.moved && !touchPress.longPressed) {
        if (touchPress.elKind === 'tape' && touchPress.elId) {
          onToggleTapeReveal(pageRef.pageId, touchPress.elId);
        } else if (!touchPress.elId && !touchPress.link) {
          onSelectElement(null);
          if (editingTextId) onStopEditText();
        }
      }
      return;
    }

    if (pointerIdRef.current === null) {
      if (sPenHoverRef.current.active && e.nativeEvent.pointerType === 'pen') {
        const nowUp = performance.now();
        if (sPenButtonAction === 'contact-erase' && !sPenHoverRef.current.erasing) {
          sPenHoverRef.current = {
            ...sPenHoverRef.current,
            active: false,
            erasing: false,
            armedUntil: nowUp + SPEN_HOVER_LEAVE_GRACE_MS,
            releasedAt: 0,
            movedPx: 0,
          };
          return;
        }
        const { nextState, action } = stepSPenHoverMove(
          sPenHoverRef.current,
          {
            pointerType: e.nativeEvent.pointerType,
            button: e.nativeEvent.button,
            buttons: 0,
            pressure: 0,
            clientX: e.clientX,
            clientY: e.clientY,
          },
          sPenButtonAction,
          nowUp,
        );
        sPenHoverRef.current = nextState;
        if (action.kind === 'erase-end') {
          cancelErasePreviewRedraw();
          drawLiveStroke(null);
          if (action.commit && !cancelled && eraseChangedRef.current) {
            onEraseStrokes(pageRef.pageId, workingStrokesRef.current);
          } else if (cancelled && eraseChangedRef.current) {
            redrawWorkingStrokesPreview(strokes);
          }
          eraseChangedRef.current = false;
        }
      }
      return;
    }

    if (pointerIdRef.current !== e.pointerId) return;
    clearLongPressTimers();
    clearShapeTimer();

    try {
      if (e.currentTarget.hasPointerCapture(e.pointerId)) {
        e.currentTarget.releasePointerCapture(e.pointerId);
      }
    } catch {
      // Ignore synthetic events
    }

    const mode = modeRef.current;
    const endedType = activePointerTypeRef.current;
    pointerIdRef.current = null;
    activePointerTypeRef.current = null;
    modeRef.current = null;
    if (endedType === 'pen') {
      const nowEnd = performance.now();
      const keepArmed =
        sPenButtonAction === 'contact-erase' &&
        mode === 'erase' &&
        e.nativeEvent.buttons > 0;
      sPenHoverRef.current = {
        ...sPenHoverRef.current,
        active: keepArmed,
        erasing: false,
        armedUntil: keepArmed ? nowEnd + SPEN_HOVER_CONTACT_ARM_MS : 0,
        releasedAt: 0,
        lastPenUpTs: mode === 'erase' ? 0 : nowEnd,
      };
    }

    const downHit = downHitElRef.current;
    const downMoved = downMovedRef.current;
    const elapsed = performance.now() - strokeStartTimeRef.current;
    downHitElRef.current = null;
    downMovedRef.current = false;

    if (longPressTriggeredRef.current || cancelled) {
      longPressTriggeredRef.current = false;
      activeStrokeRef.current = null;
      lassoPathRef.current = [];
      tapeStartRef.current = null;
      setActiveLassoPath([]);
      cancelErasePreviewRedraw();
      drawLiveStroke(null);
      if (cancelled && mode === 'erase') {
        redrawWorkingStrokesPreview(strokes);
      }
      return;
    }

    // Quick tap on masking tape toggles reveal with ANY tool (no dot / erase / lasso side effects)
    if (downHit?.kind === 'tape' && !downMoved && elapsed < 320) {
      activeStrokeRef.current = null;
      lassoPathRef.current = [];
      tapeStartRef.current = null;
      setActiveLassoPath([]);
      cancelErasePreviewRedraw();
      drawLiveStroke(null);
      if (mode === 'erase' && eraseChangedRef.current) {
        eraseChangedRef.current = false;
        redrawWorkingStrokesPreview(strokes);
      }
      onToggleTapeReveal(pageRef.pageId, downHit.id);
      return;
    }

    if (mode === 'element-press') {
      if (!downMoved && elapsed < 320) {
        if (activeTool === 'text') {
          const rectUp = e.currentTarget.getBoundingClientRect();
          const upPt = normalizePointToPage(
            downClientRef.current.x,
            downClientRef.current.y,
            rectUp,
            0.5,
            strokeStartTimeRef.current,
          );
          createTextBoxAt(upPt.x, upPt.y);
        } else if (activeTool === 'image') {
          onRequestImagePicker();
        }
      }
      return;
    }

    if (mode === 'erase') {
      cancelErasePreviewRedraw();
      drawLiveStroke(null);
      if (eraseChangedRef.current) {
        onEraseStrokes(pageRef.pageId, workingStrokesRef.current);
      }
      eraseChangedRef.current = false;
      return;
    }

    if (mode === 'lasso') {
      const poly = lassoPathRef.current;
      lassoPathRef.current = [];
      setActiveLassoPath([]);
      const picked = selectItemsInLasso(poly, strokes, elements);
      if (picked.bbox && (picked.strokeIds.length > 0 || picked.elementIds.length > 0)) {
        onSetLassoSelection({
          pageId: pageRef.pageId,
          strokeIds: picked.strokeIds,
          elementIds: picked.elementIds,
          bbox: picked.bbox,
        });
      } else {
        onSetLassoSelection(null);
      }
      return;
    }

    if (mode === 'tape' && tapeStartRef.current) {
      const start = tapeStartRef.current;
      tapeStartRef.current = null;
      drawLiveStroke(null);
      const rect = e.currentTarget.getBoundingClientRect();
      const endPt = normalizePointToPage(
        e.clientX,
        e.clientY,
        rect,
        e.pressure,
        strokeStartTimeRef.current,
      );
      const x = Math.min(start.x, endPt.x);
      const y = Math.min(start.y, endPt.y);
      const w = Math.max(0.12, Math.abs(endPt.x - start.x));
      const h = Math.max(0.036, Math.abs(endPt.y - start.y));

      const tapeEl: MaskingTapeElement = {
        id: createId('el'),
        kind: 'tape',
        x: Math.min(1 - w, x),
        y: Math.min(1 - h, y),
        w,
        h,
        rotation: 0,
        color: tapeColor,
        pattern: tapePattern,
        revealed: false,
      };
      onAddElement(pageRef.pageId, tapeEl);
      return;
    }

    if (mode === 'draw' && activeStrokeRef.current) {
      const finalized: Stroke = {
        ...activeStrokeRef.current,
        bbox: computeStrokeBBox(
          activeStrokeRef.current.points,
          activeStrokeRef.current.size,
        ),
      };
      activeStrokeRef.current = null;
      if (
        scribbleEraseEnabled &&
        onScribbleErase &&
        finalized.tool !== 'highlighter' &&
        !finalized.straightLine
      ) {
        const victims = findScribbleVictims(
          finalized.points,
          strokes,
          cssWidth / Math.max(1, cssHeight),
        );
        if (victims.length > 0) {
          drawLiveStroke(null);
          onScribbleErase(pageRef.pageId, victims);
          return;
        }
      }
      const inkCanvas = inkCanvasRef.current;
      const inkCtx = inkCanvas?.getContext('2d', { alpha: true });
      if (inkCtx) {
        const dpr = getCanvasDpr(cssWidth, cssHeight);
        inkCtx.setTransform(dpr, 0, 0, dpr, 0, 0);
        renderStrokeToCanvas(inkCtx, finalized, cssWidth, cssHeight, isNightInverted);
        drawnInkRef.current?.ahead.push(finalized);
      }
      drawLiveStroke(null);
      onCommitStroke(pageRef.pageId, finalized);
    }
  };

  // Lasso transform handlers scoped to this page
  const pageSelection =
    lassoSelection && lassoSelection.pageId === pageRef.pageId ? lassoSelection : null;
  const pageAspect = cssWidth / Math.max(1, cssHeight);

  const runSelectionTransform = (
    transform: Parameters<typeof transformSelectedItems>[4],
    pushHistory: boolean,
    useDragBase = false,
  ) => {
    if (!pageSelection) return;
    const strokeSet = new Set(pageSelection.strokeIds);
    const elSet = new Set(pageSelection.elementIds);
    const base = useDragBase ? lassoDragBaseRef.current : null;
    const result = transformSelectedItems(
      base ? base.strokes : strokes,
      base ? base.elements : elements,
      strokeSet,
      elSet,
      { ...transform, pageAspectRatio: pageAspect },
    );
    let shouldPush = pushHistory;
    if (base) {
      shouldPush = !base.historyCommitted;
      base.historyCommitted = true;
    }
    onApplyPageSnapshot(pageRef.pageId, result.strokes, result.elements, shouldPush);
    if (result.bbox) {
      onSetLassoSelection({
        ...pageSelection,
        bbox: result.bbox,
      });
    }
  };

  const copySelection = () => {
    if (!pageSelection) return;
    const sSet = new Set(pageSelection.strokeIds);
    const eSet = new Set(pageSelection.elementIds);
    onSetClipboard({
      strokes: strokes.filter((s) => sSet.has(s.id)),
      elements: elements.filter((el) => eSet.has(el.id)),
    });
  };

  const deleteSelection = () => {
    if (!pageSelection) return;
    const sSet = new Set(pageSelection.strokeIds);
    const eSet = new Set(pageSelection.elementIds);
    onApplyPageSnapshot(
      pageRef.pageId,
      strokes.filter((s) => !sSet.has(s.id)),
      elements.filter((el) => !eSet.has(el.id)),
      true,
    );
    onSetLassoSelection(null);
  };

  const handleDuplicateElement = (pId: string, el: PageElement) => {
    const cloned: PageElement = {
      ...withLock(el, false),
      id: createId('el'),
      x: Math.min(0.9, el.x + 0.03),
      y: Math.min(0.9, el.y + 0.03),
    };
    onAddElement(pId, cloned);
    onSelectElement(cloned.id);
  };

  /** Visible colour at a client point: above-ink images → ink → below-ink images → page */
  const sampleColorAt = (clientX: number, clientY: number): string | null => {
    const frame = frameRef.current;
    if (!frame) return null;
    const r = frame.getBoundingClientRect();
    const fx = (clientX - r.left) / Math.max(1, r.width);
    const fy = (clientY - r.top) / Math.max(1, r.height);
    const x = fx * cssWidth;
    const y = fy * cssHeight;
    const sampleImages = (list: PageElement[]): Rgba | null => {
      for (const el of [...list].reverse()) {
        const isImage = el.kind === 'image' || (el.kind === 'sticker' && el.stickerKind === 'image');
        if (!isImage) continue;
        const box = {
          left: el.x * cssWidth,
          top: el.y * cssHeight,
          width: el.w * cssWidth,
          height: el.h * cssHeight,
          rotation: el.rotation ?? 0,
        };
        const uv = pointInRotatedBox(x, y, box);
        if (!uv) continue;
        const img = frame.querySelector<HTMLImageElement>(
          `[data-element-id="${el.id}"] img.page-el-media`,
        );
        if (!img || !img.naturalWidth) continue;
        const px = boxPointToContainedImagePixel(
          uv.u,
          uv.v,
          box.width,
          box.height,
          img.naturalWidth,
          img.naturalHeight,
        );
        if (!px) continue;
        const sample = readSourcePixel(img, px.x, px.y);
        if (sample) {
          const a = sample.a * getElementOpacity(el);
          if (a >= MIN_SAMPLE_ALPHA) return { ...sample, a };
        }
      }
      return null;
    };
    const { below, above } = splitElementsByLayer(elements);
    return pickTopColor([
      sampleImages(above),
      readCanvasAtFraction(inkCanvasRef.current, fx, fy),
      sampleImages(below),
      readCanvasAtFraction(bgCanvasRef.current, fx, fy),
    ]);
  };

  const activeLayerClass = [
    'page-layer-canvas',
    'page-layer-active',
    activeTool === 'eraser' ? 'is-eraser' : '',
    activeTool === 'hand' ? 'is-hand' : '',
    activeTool === 'text' ? 'is-text-tool' : '',
  ]
    .filter(Boolean)
    .join(' ');

  return (
    <div
      ref={(el) => {
        frameRef.current = el;
        registerFrameRef?.(pageRef.pageId, el);
      }}
      data-page-id={pageRef.pageId}
      className={`page-frame ${isNightInverted ? 'is-night-inverted' : ''} ${
        eyedropperActive ? 'is-eyedropper' : ''
      }`}
      // --u: 1/1000 of the page width, for what keeps its proportion to the page (see PageScaled)
      style={{ width: cssWidth, height: cssHeight, ['--u' as string]: `${cssWidth / 1000}px` }}
      onPointerDownCapture={(e) => {
        if (!eyedropperActive) return;
        // Buttons on the page (🔗 badges, element / lasso bars) keep working as buttons
        if ((e.target as HTMLElement).closest('button, input, select, textarea, a')) return;
        // Eyedropper takes this tap: no stroke, no element selection, no panning
        e.preventDefault();
        e.stopPropagation();
        onPickColor?.(sampleColorAt(e.clientX, e.clientY));
      }}
    >
      <div className="page-visual-stack">
        <canvas ref={bgCanvasRef} className="page-layer-canvas" />
        {diaryTemplate && (
          <DiaryEventsLayer template={diaryTemplate} page={pageRef} cssWidth={cssWidth} cssHeight={cssHeight} />
        )}
        {/* Elements sent "below handwriting": painted over the page but under the ink */}
        <ElementsOverlay
          pageId={pageRef.pageId}
          layer="below"
          liveDrag={elementLiveDrag}
          onLiveDragChange={setElementLiveDrag}
          cssWidth={cssWidth}
          cssHeight={cssHeight}
          elements={elements}
          activeTool={activeTool}
          readOnlyMode={readOnlyMode}
          editingTextId={editingTextId}
          selectedElementId={selectedElementId}
          onSelectElement={onSelectElement}
          onStartEditText={onStartEditText}
          onStopEditText={onStopEditText}
          onUpdateElement={onUpdateElement}
          onDeleteElement={onDeleteElement}
          onToggleTapeReveal={onToggleTapeReveal}
          onRecropImage={onRecropImage}
          onDuplicateElement={handleDuplicateElement}
          onRequestElementLink={onRequestElementLink}
          onFollowPageLink={onFollowPageLink}
        />
        <canvas ref={inkCanvasRef} className="page-layer-canvas" />
        <canvas
          ref={liveCanvasRef}
          className={activeLayerClass}
          onContextMenu={(e) => e.preventDefault()}
          onPointerDown={handlePointerDown}
          onPointerMove={handlePointerMove}
          onPointerUp={(e) => finishPointer(e, false)}
          onPointerCancel={(e) => finishPointer(e, true)}
          onPointerLeave={handlePointerLeave}
          onLostPointerCapture={(e) => {
            if (pointerIdRef.current === e.pointerId) {
              finishPointer(e, false);
            }
          }}
        />
      </div>

      {/* Milestone 2 Page Elements Overlay (Text, Images, Stickers, Masking Tape) */}
      <ElementsOverlay
        pageId={pageRef.pageId}
        layer="above"
        liveDrag={elementLiveDrag}
        onLiveDragChange={setElementLiveDrag}
        onReorderElement={onReorderElement}
        onSetElementBelowInk={onSetElementBelowInk}
        onSetElementsLocked={onSetElementsLocked}
        cssWidth={cssWidth}
        cssHeight={cssHeight}
        elements={elements}
        activeTool={activeTool}
        readOnlyMode={readOnlyMode}
        editingTextId={editingTextId}
        selectedElementId={selectedElementId}
        onSelectElement={onSelectElement}
        onStartEditText={onStartEditText}
        onStopEditText={onStopEditText}
        onUpdateElement={onUpdateElement}
        onDeleteElement={onDeleteElement}
        onToggleTapeReveal={onToggleTapeReveal}
        onRecropImage={onRecropImage}
        onDuplicateElement={handleDuplicateElement}
        onRequestElementLink={onRequestElementLink}
        onFollowPageLink={onFollowPageLink}
      />

      {searchHighlight && searchHighlight.rects.length > 0 && (
        <div key={searchHighlight.key} className="search-hit-layer" aria-hidden="true">
          {searchHighlight.rects.map((r, i) => (
            <div
              key={i}
              className="search-hit"
              style={{
                left: `${r.x * 100}%`,
                top: `${r.y * 100}%`,
                width: `${r.w * 100}%`,
                height: `${r.h * 100}%`,
                transform: r.rotation ? `rotate(${r.rotation}deg)` : undefined,
              }}
            />
          ))}
        </div>
      )}

      {linkedElements.length > 0 && (
        <div className="page-link-badges">
          {linkedElements.map((el) => {
            const patch = elementLiveDrag?.elId === el.id ? elementLiveDrag.patch : null;
            const x = patch?.x ?? el.x;
            const y = patch?.y ?? el.y;
            const w = patch?.w ?? el.w;
            return (
              <button
                key={el.id}
                type="button"
                className={`page-link-badge ${el.kind === 'link' ? 'is-area' : ''}`}
                data-link-element-id={el.id}
                style={{ left: `${(x + w) * 100}%`, top: `${y * 100}%` }}
                title="연결된 페이지로 이동"
                aria-label="연결된 페이지로 이동"
                onPointerDown={(e) => e.stopPropagation()}
                onClick={(e) => {
                  e.stopPropagation();
                  if (el.linkPageId) onFollowPageLink?.(el.linkPageId, pageRef.pageId);
                }}
              >
                <Link2 />
              </button>
            );
          })}
        </div>
      )}

      {/* Lasso Active Path & Selection Box */}
      <LassoSelectionOverlay
        activePath={activeLassoPath}
        selection={pageSelection}
        cssWidth={cssWidth}
        cssHeight={cssHeight}
        onTransformStart={() => {
          if (pageSelection) {
            lassoDragBaseRef.current = {
              strokes,
              elements,
              bbox: pageSelection.bbox,
              historyCommitted: false,
            };
          }
        }}
        onTransformEnd={() => {
          lassoDragBaseRef.current = null;
        }}
        onTranslate={(dx, dy) => runSelectionTransform({ dx, dy }, false, true)}
        onScale={(sx, sy, ox, oy) =>
          runSelectionTransform({ scaleX: sx, scaleY: sy, originX: ox, originY: oy }, false, true)
        }
        onRotate={(deg, ox, oy) =>
          runSelectionTransform({ rotateDeg: deg, originX: ox, originY: oy }, false, true)
        }
        onRecolor={(hex) => runSelectionTransform({ recolorHex: hex }, true)}
        onCopy={() => {
          if (!pageSelection) return;
          copySelection();
          onShowToast('선택한 항목을 복사했습니다.');
        }}
        onCut={() => {
          if (!pageSelection) return;
          copySelection();
          deleteSelection();
          onShowToast('선택한 항목을 잘라냈습니다.');
        }}
        onStrokeThickness={(factor) => runSelectionTransform({ strokeSizeFactor: factor }, true)}
        recentColors={recentColors}
        onCustomColor={onPickCustomColor}
        onCreateLink={
          onCreateLinkArea && pageSelection
            ? () => onCreateLinkArea(pageRef.pageId, pageSelection.bbox)
            : undefined
        }
        onSaveAsSticker={() => {
          if (!pageSelection) return;
          const sSet = new Set(pageSelection.strokeIds);
          const picked = strokes.filter((s) => sSet.has(s.id));
          const sticker = createVectorStickerFromStrokes(picked, '내 필기 스티커', pageAspect);
          if (sticker) {
            onSaveVectorSticker(sticker);
          }
        }}
        selectedElements={
          pageSelection
            ? elements.filter((el) => pageSelection.elementIds.includes(el.id))
            : []
        }
        onSetElementsBelowInk={(below) => {
          if (!pageSelection) return;
          const next = setElementsBelowInk(elements, new Set(pageSelection.elementIds), below);
          if (next !== elements) onApplyPageSnapshot(pageRef.pageId, strokes, next, true);
        }}
        onLockElements={
          onSetElementsLocked && pageSelection
            ? () => {
                onSetElementsLocked(pageRef.pageId, pageSelection.elementIds, true);
                onSetLassoSelection(null);
                onShowToast('잠갔습니다. 손 도구로 톡 누르면 풀 수 있습니다.');
              }
            : undefined
        }
        onMoveElementsToEdge={(edge) => {
          if (!pageSelection) return;
          const next = moveElementsToEdge(elements, new Set(pageSelection.elementIds), edge);
          if (next !== elements) onApplyPageSnapshot(pageRef.pageId, strokes, next, true);
        }}
        onSetElementsOpacity={(opacity, final) => {
          if (!pageSelection) return;
          if (final) {
            lassoOpacityGestureRef.current = false;
            return;
          }
          const next = setElementsOpacity(elements, new Set(pageSelection.elementIds), opacity);
          if (next === elements) return;
          onApplyPageSnapshot(pageRef.pageId, strokes, next, !lassoOpacityGestureRef.current);
          lassoOpacityGestureRef.current = true;
        }}
        onDelete={deleteSelection}
      />

      {/* Zoom Window Target Box Indicator */}
      {isCurrentPage && zoomWindowOpen && (
        <div
          className="zoom-target-rect"
          style={{
            left: `${zoomBox.x * 100}%`,
            top: `${zoomBox.y * 100}%`,
            width: `${zoomBox.w * 100}%`,
            height: `${zoomBox.h * 100}%`,
          }}
          onPointerDown={(e) => {
            e.stopPropagation();
            try {
              e.currentTarget.setPointerCapture(e.pointerId);
            } catch {
              // Ignore
            }
            zoomBoxDragRef.current = {
              startX: e.clientX,
              startY: e.clientY,
              origX: zoomBox.x,
              origY: zoomBox.y,
            };
          }}
          onPointerMove={(e) => {
            const d = zoomBoxDragRef.current;
            if (!d) return;
            const dx = (e.clientX - d.startX) / Math.max(1, cssWidth);
            const dy = (e.clientY - d.startY) / Math.max(1, cssHeight);
            onMoveZoomBox({
              ...zoomBox,
              x: Math.max(0, Math.min(1 - zoomBox.w, d.origX + dx)),
              y: Math.max(0, Math.min(1 - zoomBox.h, d.origY + dy)),
            });
          }}
          onPointerUp={(e) => {
            zoomBoxDragRef.current = null;
            try {
              if (e.currentTarget.hasPointerCapture(e.pointerId)) {
                e.currentTarget.releasePointerCapture(e.pointerId);
              }
            } catch {
              // Ignore
            }
          }}
          title="드래그하여 확대 필기 영역 이동"
        />
      )}

      {/* PDF Hyperlinks Overlay */}
      {effectiveLinks.length > 0 && (
        <div
          className={`page-links-overlay ${
            readOnlyMode ? 'is-readonly' : activeTool === 'hand' ? 'is-hand' : ''
          }`}
        >
          {effectiveLinks.map((link) => (
            <button
              key={link.id}
              type="button"
              className="pdf-link-hotspot"
              style={{
                left: `${link.x * 100}%`,
                top: `${link.y * 100}%`,
                width: `${link.w * 100}%`,
                height: `${link.h * 100}%`,
              }}
              tabIndex={readOnlyMode || activeTool === 'hand' ? 0 : -1}
              aria-label={
                link.targetPageId
                  ? '연결된 페이지로 이동'
                  : link.targetPdfPageNumber
                  ? `${link.targetPdfPageNumber}쪽으로 이동`
                  : link.url || '외부 링크'
              }
              onClick={(e) => {
                if (readOnlyMode || activeTool === 'hand') {
                  e.stopPropagation();
                  onNavigateLink(link, pageRef.pageId);
                }
              }}
            />
          ))}
        </div>
      )}
    </div>
  );
}
