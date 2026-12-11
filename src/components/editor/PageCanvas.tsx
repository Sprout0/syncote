import { useEffect, useRef, useState } from 'react';
import type { PDFDocumentProxy } from 'pdfjs-dist/types/src/display/api';
import { applyPartialEraser, applyStrokeEraser } from '../../engine/eraser.ts';
import {
  LONG_PRESS_LINK_MS,
  createInitialSPenHoverState,
  extractCoalescedSamples,
  hasExceededLongPressDrift,
  isSPenSideButtonEraser,
  shouldAllowPointerForWriting,
  stepSPenHoverMove,
  type SPenHoverState,
} from '../../engine/gestures.ts';
import { computeStrokeBBox, renderStrokeToCanvas } from '../../engine/inkRenderer.ts';
import {
  createVectorStickerFromStrokes,
  selectItemsInLasso,
  transformSelectedItems,
  type Point2D,
} from '../../engine/lasso.ts';
import { renderPaperTemplateToCanvas } from '../../engine/paperTemplates.ts';
import { extractPdfLinks, renderPdfPageToCanvas } from '../../engine/pdfLoader.ts';
import { recognizeShape } from '../../engine/shapeRecognition.ts';
import type { ZoomBox } from '../../store/useAppStore.ts';
import type {
  ActiveTool,
  ClipboardPayload,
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
import { ElementsOverlay } from './ElementsOverlay.tsx';
import { LassoSelectionOverlay } from './LassoSelectionOverlay.tsx';

interface PageCanvasProps {
  pageRef: PageRef;
  pdfDoc: PDFDocumentProxy | null;
  cssWidth: number;
  cssHeight: number;
  zoom: number;
  readOnlyMode: boolean;
  activeTool: ActiveTool;
  penConfigs: Record<PenKind, PenPresetConfig>;
  eraserMode: EraserMode;
  eraserSize: number;
  highlighterOnlyEraser: boolean;
  straightLineHighlighter: boolean;
  shapeSnapEnabled: boolean;
  sPenButtonAction: SPenButtonAction;
  tapeColor: string;
  tapePattern: TapePattern;
  textDefaults: TextDefaultsConfig;
  palmRejection: boolean;
  isNightInverted: boolean;
  strokes: Stroke[];
  elements: PageElement[];
  lazyLoad: boolean;
  isCurrentPage: boolean;
  zoomWindowOpen: boolean;
  zoomBox: ZoomBox;
  lassoSelection: LassoSelection | null;
  editingTextId: string | null;
  selectedElementId: string | null;
  onCommitStroke: (pageId: string, stroke: Stroke) => void;
  onEraseStrokes: (pageId: string, nextStrokes: Stroke[]) => void;
  onToggleSPenEraser: () => void;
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
  onToggleTapeReveal: (pageId: string, elementId: string) => void;
  onSelectElement: (id: string | null) => void;
  onStartEditText: (id: string | null) => void;
  onStopEditText: () => void;
  onRecropImage: (pageId: string, elementId: string, dataUrl: string) => void;
  onRequestImagePicker: () => void;
  onSetLassoSelection: (sel: LassoSelection | null) => void;
  onSetClipboard: (payload: ClipboardPayload) => void;
  onSaveVectorSticker: (item: StickerItem) => void;
  onMoveZoomBox: (box: ZoomBox) => void;
  onShowToast: (msg: string) => void;
  onNavigateLink: (link: PdfLinkAnnotation, fromPageId: string) => void;
  onLinkHoldStateChange: (pos: { x: number; y: number } | null) => void;
  registerFrameRef?: (pageId: string, el: HTMLDivElement | null) => void;
}

const SHAPE_HOLD_MS = 460;

export function PageCanvas({
  pageRef,
  pdfDoc,
  cssWidth,
  cssHeight,
  zoom,
  readOnlyMode,
  activeTool,
  penConfigs,
  eraserMode,
  eraserSize,
  highlighterOnlyEraser,
  straightLineHighlighter,
  shapeSnapEnabled,
  sPenButtonAction,
  tapeColor,
  tapePattern,
  textDefaults,
  palmRejection,
  isNightInverted,
  strokes,
  elements,
  lazyLoad,
  isCurrentPage,
  zoomWindowOpen,
  zoomBox,
  lassoSelection,
  editingTextId,
  selectedElementId,
  onCommitStroke,
  onEraseStrokes,
  onToggleSPenEraser,
  onApplyPageSnapshot,
  onAddElement,
  onUpdateElement,
  onDeleteElement,
  onToggleTapeReveal,
  onSelectElement,
  onStartEditText,
  onStopEditText,
  onRecropImage,
  onRequestImagePicker,
  onSetLassoSelection,
  onSetClipboard,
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

  const [observedVisible, setObservedVisible] = useState(!lazyLoad);
  const [links, setLinks] = useState<PdfLinkAnnotation[]>([]);
  const [debouncedDims, setDebouncedDims] = useState({ w: cssWidth, h: cssHeight });
  const [activeLassoPath, setActiveLassoPath] = useState<Point2D[]>([]);

  const isVisible = !lazyLoad || observedVisible;
  const effectiveLinks =
    pageRef.sourceType === 'pdf' && pdfDoc && isVisible ? links : [];

  // Active pointer interaction refs
  const pointerIdRef = useRef<number | null>(null);
  const activePointerTypeRef = useRef<string | null>(null);
  const sPenHoverRef = useRef<SPenHoverState>(createInitialSPenHoverState());
  const modeRef = useRef<'draw' | 'erase' | 'lasso' | 'tape' | null>(null);
  const activeStrokeRef = useRef<Stroke | null>(null);
  const strokeStartTimeRef = useRef<number>(0);
  const workingStrokesRef = useRef<Stroke[]>([]);
  const eraseChangedRef = useRef<boolean>(false);
  const lassoPathRef = useRef<Point2D[]>([]);
  const tapeStartRef = useRef<Point2D | null>(null);

  // Shape hold-to-snap timer refs
  const shapeHoldTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const shapeAnchorRef = useRef<{ x: number; y: number }>({ x: 0, y: 0 });
  const shapeSnappedRef = useRef<boolean>(false);

  // Long-press hyperlink refs (writing mode)
  const longPressTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const holdRingTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const longPressTriggeredRef = useRef<boolean>(false);
  const downClientRef = useRef<{ x: number; y: number }>({ x: 0, y: 0 });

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
    if (!lazyLoad || observedVisible) return;
    const el = frameRef.current;
    if (!el || typeof IntersectionObserver === 'undefined') return;
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) {
          setObservedVisible(true);
        }
      },
      { rootMargin: '420px 0px' },
    );
    observer.observe(el);
    return () => observer.disconnect();
  }, [lazyLoad, observedVisible]);

  useEffect(() => {
    let cancelled = false;
    if (pageRef.sourceType !== 'pdf' || !pdfDoc || !pageRef.pdfPageNumber || !isVisible) {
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
  }, [pageRef.sourceType, pageRef.pdfPageNumber, pageRef.rotation, pdfDoc, isVisible]);

  useEffect(() => {
    if (!isVisible) return;
    const canvas = bgCanvasRef.current;
    if (!canvas) return;
    const dpr = Math.min(window.devicePixelRatio || 1, 2.5);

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
    isVisible,
    pageRef.sourceType,
    pageRef.pdfPageNumber,
    pageRef.template,
    pageRef.paperColor,
    pageRef.rotation,
    pdfDoc,
    debouncedDims.w,
    debouncedDims.h,
  ]);

  useEffect(() => {
    const canvas = inkCanvasRef.current;
    if (!canvas) return;
    const dpr = Math.min(window.devicePixelRatio || 1, 2.5);
    const targetW = Math.max(1, Math.round(cssWidth * dpr));
    const targetH = Math.max(1, Math.round(cssHeight * dpr));
    if (canvas.width !== targetW || canvas.height !== targetH) {
      canvas.width = targetW;
      canvas.height = targetH;
    }
    const ctx = canvas.getContext('2d', { alpha: true });
    if (!ctx) return;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, cssWidth, cssHeight);

    for (const stroke of strokes) {
      renderStrokeToCanvas(ctx, stroke, cssWidth, cssHeight, isNightInverted);
    }
  }, [strokes, cssWidth, cssHeight, isNightInverted]);

  useEffect(() => {
    const live = liveCanvasRef.current;
    if (!live) return;
    const dpr = Math.min(window.devicePixelRatio || 1, 2.5);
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

  useEffect(() => {
    return () => {
      if (longPressTimerRef.current) clearTimeout(longPressTimerRef.current);
      if (holdRingTimerRef.current) clearTimeout(holdRingTimerRef.current);
      if (shapeHoldTimerRef.current) clearTimeout(shapeHoldTimerRef.current);
    };
  }, []);

  const drawLiveStroke = (stroke: Stroke | null) => {
    const live = liveCanvasRef.current;
    if (!live) return;
    const dpr = Math.min(window.devicePixelRatio || 1, 2.5);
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
    const dpr = Math.min(window.devicePixelRatio || 1, 2.5);
    const ctx = live.getContext('2d', { alpha: true });
    if (!ctx) return;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, cssWidth, cssHeight);
    const r = Math.max(8, (eraserSize / 1000) * cssWidth);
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
    const dpr = Math.min(window.devicePixelRatio || 1, 2.5);
    const ctx = live.getContext('2d', { alpha: true });
    if (!ctx) return;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, cssWidth, cssHeight);

    const x = Math.min(a.x, b.x) * cssWidth;
    const y = Math.min(a.y, b.y) * cssHeight;
    const w = Math.max(18, Math.abs(b.x - a.x) * cssWidth);
    const h = Math.max(22, Math.abs(b.y - a.y) * cssHeight);
    ctx.save();
    ctx.globalAlpha = 0.72;
    ctx.fillStyle = tapeColor;
    ctx.fillRect(x, y, w, h);
    ctx.strokeStyle = '#ffffff';
    ctx.setLineDash([4, 3]);
    ctx.strokeRect(x, y, w, h);
    ctx.restore();
  };

  const redrawWorkingStrokesPreview = (list: Stroke[]) => {
    const canvas = inkCanvasRef.current;
    if (!canvas) return;
    const dpr = Math.min(window.devicePixelRatio || 1, 2.5);
    const targetW = Math.max(1, Math.round(cssWidth * dpr));
    const targetH = Math.max(1, Math.round(cssHeight * dpr));
    if (canvas.width !== targetW || canvas.height !== targetH) {
      canvas.width = targetW;
      canvas.height = targetH;
    }
    const ctx = canvas.getContext('2d', { alpha: true });
    if (!ctx) return;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, cssWidth, cssHeight);
    for (const stroke of list) {
      renderStrokeToCanvas(ctx, stroke, cssWidth, cssHeight, isNightInverted);
    }
  };

  const endHoverSession = (commit: boolean) => {
    const wasActive = sPenHoverRef.current.active || sPenHoverRef.current.armedUntil > 0;
    sPenHoverRef.current = {
      ...createInitialSPenHoverState(),
      lastPenUpTs: sPenHoverRef.current.lastPenUpTs,
    };
    if (wasActive) {
      drawLiveStroke(null);
    }
    if (commit && eraseChangedRef.current) {
      onEraseStrokes(pageRef.pageId, workingStrokesRef.current);
      eraseChangedRef.current = false;
    } else if (!commit && eraseChangedRef.current) {
      eraseChangedRef.current = false;
      redrawWorkingStrokesPreview(strokes);
    }
  };

  const findHitLink = (xNorm: number, yNorm: number): PdfLinkAnnotation | undefined => {
    return effectiveLinks.find(
      (l) => xNorm >= l.x && xNorm <= l.x + l.w && yNorm >= l.y && yNorm <= l.y + l.h,
    );
  };

  const runEraserAt = (xNorm: number, yNorm: number) => {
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
      redrawWorkingStrokesPreview(result.strokes);
    }
  };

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

  const handlePointerDown = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (readOnlyMode || activeTool === 'hand') return;

    const native = e.nativeEvent;
    if (!shouldAllowPointerForWriting(native, palmRejection)) return;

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

    const now = performance.now();
    const hoverState = sPenHoverRef.current;
    const hoverArmed =
      sPenButtonAction === 'hover-erase' &&
      native.pointerType === 'pen' &&
      (hoverState.active || now <= hoverState.armedUntil);
    const continuedHoverErase = hoverArmed && hoverState.erasing;
    const sPenErase = isSPenSideButtonEraser(native) || hoverArmed;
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

    // Handle Text tool single-tap creation
    if (!sPenErase && activeTool === 'text') {
      e.preventDefault();
      const boxW = 0.36;
      const boxH = 0.085;
      const x = Math.max(0.02, Math.min(1 - boxW - 0.02, firstPt.x));
      const y = Math.max(0.02, Math.min(1 - boxH - 0.02, firstPt.y));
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
        fontSize: textDefaults.fontSize,
        color: textDefaults.color,
        backgroundColor: textDefaults.backgroundColor,
        bold: false,
        italic: false,
        align: 'left',
      };
      onAddElement(pageRef.pageId, newTextEl);
      onSelectElement(newTextEl.id);
      onStartEditText(newTextEl.id);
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

    if (sPenErase || activeTool === 'eraser') {
      modeRef.current = 'erase';
      if (!continuedHoverErase) {
        workingStrokesRef.current = strokes.slice();
        eraseChangedRef.current = false;
      }
      runEraserAt(firstPt.x, firstPt.y);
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

    const hitLink = findHitLink(firstPt.x, firstPt.y);
    if (hitLink) {
      const holdClientX = e.clientX;
      const holdClientY = e.clientY;
      holdRingTimerRef.current = setTimeout(() => {
        onLinkHoldStateChange({ x: holdClientX, y: holdClientY });
      }, 110);

      longPressTimerRef.current = setTimeout(() => {
        longPressTriggeredRef.current = true;
        activeStrokeRef.current = null;
        clearShapeTimer();
        drawLiveStroke(null);
        clearLongPressTimers();
        onNavigateLink(hitLink, pageRef.pageId);
      }, LONG_PRESS_LINK_MS);
    }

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

        if (action.kind === 'hover-armed') {
          const rect = canvas.getBoundingClientRect();
          drawEraserCursor(e.clientX - rect.left, e.clientY - rect.top, false);
        } else if (action.kind === 'erase-start') {
          workingStrokesRef.current = strokes.slice();
          eraseChangedRef.current = false;
          const rect = canvas.getBoundingClientRect();
          const samples = extractCoalescedSamples(e.nativeEvent);
          for (const sample of samples) {
            const pt = normalizePointToPage(
              sample.x,
              sample.y,
              rect,
              sample.pressure,
              strokeStartTimeRef.current,
            );
            runEraserAt(pt.x, pt.y);
          }
          drawEraserCursor(e.clientX - rect.left, e.clientY - rect.top, true);
        } else if (action.kind === 'erase-move') {
          const rect = canvas.getBoundingClientRect();
          const samples = extractCoalescedSamples(e.nativeEvent);
          for (const sample of samples) {
            const pt = normalizePointToPage(
              sample.x,
              sample.y,
              rect,
              sample.pressure,
              strokeStartTimeRef.current,
            );
            runEraserAt(pt.x, pt.y);
          }
          drawEraserCursor(e.clientX - rect.left, e.clientY - rect.top, true);
        } else if (action.kind === 'erase-end') {
          drawLiveStroke(null);
          if (action.commit && eraseChangedRef.current) {
            onEraseStrokes(pageRef.pageId, workingStrokesRef.current);
          }
          eraseChangedRef.current = false;
        } else if (action.kind === 'toggle-eraser') {
          drawLiveStroke(null);
          onToggleSPenEraser();
        } else if (action.kind === 'clear-ring') {
          drawLiveStroke(null);
        }
      }
      return;
    }

    if (pointerIdRef.current !== e.pointerId) return;

    if (
      longPressTimerRef.current &&
      hasExceededLongPressDrift(
        downClientRef.current.x,
        downClientRef.current.y,
        e.clientX,
        e.clientY,
      )
    ) {
      clearLongPressTimers();
    }

    if (longPressTriggeredRef.current) return;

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
      for (const sample of samples) {
        const pt = normalizePointToPage(
          sample.x,
          sample.y,
          rect,
          sample.pressure,
          strokeStartTimeRef.current,
        );
        runEraserAt(pt.x, pt.y);
      }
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
    if (pointerIdRef.current === null) {
      if (sPenHoverRef.current.active && e.nativeEvent.pointerType === 'pen') {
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
          performance.now(),
        );
        sPenHoverRef.current = nextState;
        if (action.kind === 'erase-end') {
          drawLiveStroke(null);
          if (action.commit && !cancelled && eraseChangedRef.current) {
            onEraseStrokes(pageRef.pageId, workingStrokesRef.current);
          } else if (cancelled && eraseChangedRef.current) {
            redrawWorkingStrokesPreview(strokes);
          }
          eraseChangedRef.current = false;
        } else if (action.kind === 'toggle-eraser' && !cancelled) {
          drawLiveStroke(null);
          onToggleSPenEraser();
        } else if (action.kind !== 'none') {
          drawLiveStroke(null);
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
      sPenHoverRef.current = {
        ...sPenHoverRef.current,
        lastPenUpTs: performance.now(),
      };
    }

    if (longPressTriggeredRef.current || cancelled) {
      longPressTriggeredRef.current = false;
      activeStrokeRef.current = null;
      lassoPathRef.current = [];
      tapeStartRef.current = null;
      setActiveLassoPath([]);
      drawLiveStroke(null);
      if (cancelled && mode === 'erase') {
        redrawWorkingStrokesPreview(strokes);
      }
      return;
    }

    if (mode === 'erase') {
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
      const inkCanvas = inkCanvasRef.current;
      const inkCtx = inkCanvas?.getContext('2d', { alpha: true });
      if (inkCtx) {
        const dpr = Math.min(window.devicePixelRatio || 1, 2.5);
        inkCtx.setTransform(dpr, 0, 0, dpr, 0, 0);
        renderStrokeToCanvas(inkCtx, finalized, cssWidth, cssHeight, isNightInverted);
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
  ) => {
    if (!pageSelection) return;
    const strokeSet = new Set(pageSelection.strokeIds);
    const elSet = new Set(pageSelection.elementIds);
    const result = transformSelectedItems(
      strokes,
      elements,
      strokeSet,
      elSet,
      { ...transform, pageAspectRatio: pageAspect },
    );
    onApplyPageSnapshot(pageRef.pageId, result.strokes, result.elements, pushHistory);
    if (result.bbox) {
      onSetLassoSelection({
        ...pageSelection,
        bbox: result.bbox,
      });
    }
  };

  const handleDuplicateElement = (pId: string, el: PageElement) => {
    const cloned: PageElement = {
      ...el,
      id: createId('el'),
      x: Math.min(0.9, el.x + 0.03),
      y: Math.min(0.9, el.y + 0.03),
    };
    onAddElement(pId, cloned);
    onSelectElement(cloned.id);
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
      className={`page-frame ${isNightInverted ? 'is-night-inverted' : ''}`}
      style={{ width: cssWidth, height: cssHeight }}
    >
      <div className="page-visual-stack">
        <canvas ref={bgCanvasRef} className="page-layer-canvas" />
        <canvas ref={inkCanvasRef} className="page-layer-canvas" />
        <canvas
          ref={liveCanvasRef}
          className={activeLayerClass}
          onContextMenu={(e) => e.preventDefault()}
          onPointerDown={handlePointerDown}
          onPointerMove={handlePointerMove}
          onPointerUp={(e) => finishPointer(e, false)}
          onPointerCancel={(e) => finishPointer(e, true)}
          onPointerLeave={() => {
            if (pointerIdRef.current === null && sPenHoverRef.current.active) {
              endHoverSession(sPenHoverRef.current.erasing);
            }
          }}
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
      />

      {/* Lasso Active Path & Selection Box */}
      <LassoSelectionOverlay
        activePath={activeLassoPath}
        selection={pageSelection}
        cssWidth={cssWidth}
        cssHeight={cssHeight}
        onTranslate={(dx, dy) => runSelectionTransform({ dx, dy }, false)}
        onScale={(sx, sy, ox, oy) =>
          runSelectionTransform({ scaleX: sx, scaleY: sy, originX: ox, originY: oy }, false)
        }
        onRotate={(deg, ox, oy) =>
          runSelectionTransform({ rotateDeg: deg, originX: ox, originY: oy }, false)
        }
        onRecolor={(hex) => runSelectionTransform({ recolorHex: hex }, true)}
        onCopy={() => {
          if (!pageSelection) return;
          const sSet = new Set(pageSelection.strokeIds);
          const eSet = new Set(pageSelection.elementIds);
          onSetClipboard({
            strokes: strokes.filter((s) => sSet.has(s.id)),
            elements: elements.filter((el) => eSet.has(el.id)),
          });
          onShowToast('선택한 항목을 복사했습니다.');
        }}
        onSaveAsSticker={() => {
          if (!pageSelection) return;
          const sSet = new Set(pageSelection.strokeIds);
          const picked = strokes.filter((s) => sSet.has(s.id));
          const sticker = createVectorStickerFromStrokes(picked, '내 필기 스티커', pageAspect);
          if (sticker) {
            onSaveVectorSticker(sticker);
          }
        }}
        onDelete={() => {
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
        }}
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
        <div className={`page-links-overlay ${readOnlyMode ? 'is-readonly' : ''}`}>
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
              tabIndex={readOnlyMode ? 0 : -1}
              aria-label={
                link.targetPdfPageNumber
                  ? `${link.targetPdfPageNumber}쪽으로 이동`
                  : link.url || '외부 링크'
              }
              onClick={() => {
                if (readOnlyMode) {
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
