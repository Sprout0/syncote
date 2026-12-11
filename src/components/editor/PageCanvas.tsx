import { useEffect, useRef, useState } from 'react';
import type { PDFDocumentProxy } from 'pdfjs-dist/types/src/display/api';
import { applyPartialEraser, applyStrokeEraser } from '../../engine/eraser.ts';
import {
  LONG_PRESS_LINK_MS,
  extractCoalescedSamples,
  hasExceededLongPressDrift,
  isSPenSideButtonEraser,
  shouldAllowPointerForWriting,
} from '../../engine/gestures.ts';
import { computeStrokeBBox, renderStrokeToCanvas } from '../../engine/inkRenderer.ts';
import { renderPaperTemplateToCanvas } from '../../engine/paperTemplates.ts';
import { extractPdfLinks, renderPdfPageToCanvas } from '../../engine/pdfLoader.ts';
import type {
  ActiveTool,
  EraserMode,
  PageRef,
  PdfLinkAnnotation,
  PenKind,
  PenPresetConfig,
  Stroke,
} from '../../types/schema.ts';
import { createId, normalizePointToPage } from '../../utils/pageOps.ts';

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
  palmRejection: boolean;
  isNightInverted: boolean;
  strokes: Stroke[];
  lazyLoad: boolean;
  onCommitStroke: (pageId: string, stroke: Stroke) => void;
  onEraseStrokes: (pageId: string, nextStrokes: Stroke[]) => void;
  onNavigateLink: (link: PdfLinkAnnotation, fromPageId: string) => void;
  onLinkHoldStateChange: (pos: { x: number; y: number } | null) => void;
  registerFrameRef?: (pageId: string, el: HTMLDivElement | null) => void;
}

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
  palmRejection,
  isNightInverted,
  strokes,
  lazyLoad,
  onCommitStroke,
  onEraseStrokes,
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

  const isVisible = !lazyLoad || observedVisible;
  const effectiveLinks =
    pageRef.sourceType === 'pdf' && pdfDoc && isVisible ? links : [];

  // Active pointer interaction refs
  const pointerIdRef = useRef<number | null>(null);
  const modeRef = useRef<'draw' | 'erase' | null>(null);
  const activeStrokeRef = useRef<Stroke | null>(null);
  const strokeStartTimeRef = useRef<number>(0);
  const workingStrokesRef = useRef<Stroke[]>([]);
  const eraseChangedRef = useRef<boolean>(false);

  // Long-press hyperlink refs (writing mode)
  const longPressTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const holdRingTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const longPressTriggeredRef = useRef<boolean>(false);
  const downClientRef = useRef<{ x: number; y: number }>({ x: 0, y: 0 });

  // Debounce PDF background canvas re-render during zoom/resize
  useEffect(() => {
    const timer = setTimeout(() => {
      setDebouncedDims({ w: cssWidth, h: cssHeight });
    }, 90);
    return () => clearTimeout(timer);
  }, [cssWidth, cssHeight, zoom]);

  // Lazy visibility observer in vertical scroll mode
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

  // Extract PDF links once per PDF page + rotation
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

  // Render static PDF or paper template background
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

  // Render committed strokes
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

  // Keep live canvas sized cleanly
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

  useEffect(() => {
    return () => {
      if (longPressTimerRef.current) clearTimeout(longPressTimerRef.current);
      if (holdRingTimerRef.current) clearTimeout(holdRingTimerRef.current);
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

  const handlePointerDown = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (readOnlyMode || activeTool === 'hand') return;
    if (pointerIdRef.current !== null) {
      // Multi-touch started; abort any accidental 1-point stroke
      clearLongPressTimers();
      pointerIdRef.current = null;
      modeRef.current = null;
      activeStrokeRef.current = null;
      drawLiveStroke(null);
      return;
    }

    const native = e.nativeEvent;
    if (!shouldAllowPointerForWriting(native, palmRejection)) return;

    const sPenErase = isSPenSideButtonEraser(native);
    if (e.button !== 0 && !sPenErase) return;

    const canvas = liveCanvasRef.current;
    if (!canvas) return;
    const rect = canvas.getBoundingClientRect();

    pointerIdRef.current = e.pointerId;
    longPressTriggeredRef.current = false;
    downClientRef.current = { x: e.clientX, y: e.clientY };

    try {
      canvas.setPointerCapture(e.pointerId);
    } catch {
      // Ignore synthetic events that lack pointer capture
    }

    const now = performance.now();
    strokeStartTimeRef.current = now;
    const firstPt = normalizePointToPage(
      e.clientX,
      e.clientY,
      rect,
      e.pressure,
      now,
      now,
    );

    const effectiveTool = sPenErase ? 'eraser' : activeTool;

    if (effectiveTool === 'eraser') {
      modeRef.current = 'erase';
      workingStrokesRef.current = strokes.slice();
      eraseChangedRef.current = false;
      runEraserAt(firstPt.x, firstPt.y);
      return;
    }

    // Pen drawing mode
    const penKind: PenKind = effectiveTool;
    const cfg = penConfigs[penKind];
    modeRef.current = 'draw';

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

    if (modeRef.current === 'draw' && activeStrokeRef.current) {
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
    if (pointerIdRef.current !== e.pointerId) return;
    clearLongPressTimers();

    try {
      if (e.currentTarget.hasPointerCapture(e.pointerId)) {
        e.currentTarget.releasePointerCapture(e.pointerId);
      }
    } catch {
      // Ignore synthetic events
    }

    const mode = modeRef.current;
    pointerIdRef.current = null;
    modeRef.current = null;

    if (longPressTriggeredRef.current || cancelled) {
      longPressTriggeredRef.current = false;
      activeStrokeRef.current = null;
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

  const activeLayerClass = [
    'page-layer-canvas',
    'page-layer-active',
    activeTool === 'eraser' ? 'is-eraser' : '',
    activeTool === 'hand' ? 'is-hand' : '',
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
          onPointerDown={handlePointerDown}
          onPointerMove={handlePointerMove}
          onPointerUp={(e) => finishPointer(e, false)}
          onPointerCancel={(e) => finishPointer(e, true)}
        />
      </div>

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
