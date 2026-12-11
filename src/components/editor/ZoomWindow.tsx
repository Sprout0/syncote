import { useEffect, useRef, useState } from 'react';
import { ArrowLeft, ArrowRight, CornerDownLeft, X } from 'lucide-react';
import type { PDFDocumentProxy } from 'pdfjs-dist/types/src/display/api';
import { applyPartialEraser, applyStrokeEraser } from '../../engine/eraser.ts';
import {
  extractCoalescedSamples,
  isSPenSideButtonEraser,
  shouldAllowPointerForWriting,
} from '../../engine/gestures.ts';
import { computeStrokeBBox, renderStrokeToCanvas } from '../../engine/inkRenderer.ts';
import { renderPaperTemplateToCanvas } from '../../engine/paperTemplates.ts';
import { renderPdfPageToCanvas } from '../../engine/pdfLoader.ts';
import { useAppStore, type ZoomBox } from '../../store/useAppStore.ts';
import type { PageRef, PenKind, Stroke } from '../../types/schema.ts';
import { createId, getEffectivePageDimensionsPt, normalizePointToPage } from '../../utils/pageOps.ts';

interface ZoomWindowProps {
  pageRef: PageRef;
  pdfDoc: PDFDocumentProxy | null;
  strokes: Stroke[];
}

export function ZoomWindow({ pageRef, pdfDoc, strokes }: ZoomWindowProps) {
  const {
    zoomBox,
    activeTool,
    settings,
    setZoomBox,
    setZoomWindowOpen,
    setZoomWindowScale,
    commitNewStroke,
    replacePageStrokes,
  } = useAppStore();

  const wrapRef = useRef<HTMLDivElement>(null);
  const bgCanvasRef = useRef<HTMLCanvasElement>(null);
  const inkCanvasRef = useRef<HTMLCanvasElement>(null);
  const liveCanvasRef = useRef<HTMLCanvasElement>(null);

  const [autoAdvance, setAutoAdvance] = useState(true);
  const [paneWidth, setPaneWidth] = useState(640);

  const pointerIdRef = useRef<number | null>(null);
  const activeStrokeRef = useRef<Stroke | null>(null);
  const modeRef = useRef<'draw' | 'erase' | null>(null);
  const workingStrokesRef = useRef<Stroke[]>([]);
  const eraseChangedRef = useRef(false);
  const startTimeRef = useRef(0);

  const { widthPt, heightPt } = getEffectivePageDimensionsPt(pageRef);
  const pageAspect = widthPt / Math.max(1, heightPt);
  const paneHeight = 196;
  const fullVirtualWidth = Math.max(paneWidth, Math.round(paneWidth / Math.max(0.15, zoomBox.w)));
  const fullVirtualHeight = Math.round(fullVirtualWidth / pageAspect);
  const boxHeightNorm = Math.min(0.35, paneHeight / Math.max(1, fullVirtualHeight));

  // Sync zoomBox height to pane ratio
  useEffect(() => {
    if (Math.abs(zoomBox.h - boxHeightNorm) > 0.01) {
      setZoomBox({
        ...zoomBox,
        h: boxHeightNorm,
        y: Math.max(0, Math.min(1 - boxHeightNorm, zoomBox.y)),
      });
    }
  }, [boxHeightNorm, zoomBox, setZoomBox]);

  useEffect(() => {
    const el = wrapRef.current;
    if (!el) return;
    const update = () => setPaneWidth(el.clientWidth || 640);
    update();
    if (typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(update);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  // Render magnified background crop
  useEffect(() => {
    const outCanvas = bgCanvasRef.current;
    if (!outCanvas) return;
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    outCanvas.width = Math.max(1, Math.round(paneWidth * dpr));
    outCanvas.height = Math.max(1, Math.round(paneHeight * dpr));
    const ctx = outCanvas.getContext('2d', { alpha: false });
    if (!ctx) return;

    let cancelled = false;
    void (async () => {
      const offscreen = document.createElement('canvas');
      if (pageRef.sourceType === 'pdf' && pdfDoc && pageRef.pdfPageNumber) {
        await renderPdfPageToCanvas(
          pdfDoc,
          pageRef.pdfPageNumber,
          offscreen,
          fullVirtualWidth,
          pageRef.rotation,
          1.2,
        );
      } else {
        offscreen.width = fullVirtualWidth;
        offscreen.height = fullVirtualHeight;
        const octx = offscreen.getContext('2d');
        if (octx) {
          renderPaperTemplateToCanvas(
            octx,
            pageRef.template ?? 'blank',
            fullVirtualWidth,
            fullVirtualHeight,
            pageRef.paperColor,
          );
        }
      }
      if (cancelled) return;
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(0, 0, paneWidth, paneHeight);
      const sx = zoomBox.x * offscreen.width;
      const sy = zoomBox.y * offscreen.height;
      const sw = zoomBox.w * offscreen.width;
      const sh = boxHeightNorm * offscreen.height;
      ctx.drawImage(offscreen, sx, sy, sw, sh, 0, 0, paneWidth, paneHeight);
    })();

    return () => {
      cancelled = true;
    };
  }, [
    paneWidth,
    paneHeight,
    fullVirtualWidth,
    fullVirtualHeight,
    zoomBox.x,
    zoomBox.y,
    zoomBox.w,
    boxHeightNorm,
    pageRef.sourceType,
    pageRef.pdfPageNumber,
    pageRef.template,
    pageRef.paperColor,
    pageRef.rotation,
    pdfDoc,
  ]);

  // Render magnified committed strokes
  useEffect(() => {
    const canvas = inkCanvasRef.current;
    if (!canvas) return;
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    canvas.width = Math.max(1, Math.round(paneWidth * dpr));
    canvas.height = Math.max(1, Math.round(paneHeight * dpr));
    const ctx = canvas.getContext('2d', { alpha: true });
    if (!ctx) return;

    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, paneWidth, paneHeight);

    ctx.save();
    ctx.translate(-zoomBox.x * fullVirtualWidth, -zoomBox.y * fullVirtualHeight);
    for (const stroke of strokes) {
      renderStrokeToCanvas(
        ctx,
        stroke,
        fullVirtualWidth,
        fullVirtualHeight,
        settings.pdfNightMode,
      );
    }
    ctx.restore();
  }, [
    strokes,
    paneWidth,
    paneHeight,
    zoomBox.x,
    zoomBox.y,
    fullVirtualWidth,
    fullVirtualHeight,
    settings.pdfNightMode,
  ]);

  useEffect(() => {
    const live = liveCanvasRef.current;
    if (!live) return;
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    live.width = Math.max(1, Math.round(paneWidth * dpr));
    live.height = Math.max(1, Math.round(paneHeight * dpr));
  }, [paneWidth, paneHeight]);

  const drawLiveCropStroke = (stroke: Stroke | null) => {
    const live = liveCanvasRef.current;
    if (!live) return;
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const ctx = live.getContext('2d', { alpha: true });
    if (!ctx) return;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, paneWidth, paneHeight);
    if (!stroke) return;
    ctx.save();
    ctx.translate(-zoomBox.x * fullVirtualWidth, -zoomBox.y * fullVirtualHeight);
    renderStrokeToCanvas(
      ctx,
      stroke,
      fullVirtualWidth,
      fullVirtualHeight,
      settings.pdfNightMode,
    );
    ctx.restore();
  };

  const toPagePoint = (clientX: number, clientY: number, pressure: number, now: number) => {
    const el = liveCanvasRef.current;
    if (!el) return { x: 0, y: 0, p: 0.5, t: 0 };
    const rect = el.getBoundingClientRect();
    const localPt = normalizePointToPage(clientX, clientY, rect, pressure, startTimeRef.current, now);
    return {
      x: Math.max(0, Math.min(1, zoomBox.x + localPt.x * zoomBox.w)),
      y: Math.max(0, Math.min(1, zoomBox.y + localPt.y * boxHeightNorm)),
      p: localPt.p,
      t: localPt.t,
    };
  };

  const shiftBox = (dxFactor: number, dyFactor: number) => {
    const nextX = Math.max(0, Math.min(1 - zoomBox.w, zoomBox.x + zoomBox.w * dxFactor));
    const nextY = Math.max(0, Math.min(1 - boxHeightNorm, zoomBox.y + boxHeightNorm * dyFactor));
    setZoomBox({ ...zoomBox, x: nextX, y: nextY });
  };

  const carriageReturn = () => {
    const nextY = Math.min(1 - boxHeightNorm, zoomBox.y + boxHeightNorm * 0.78);
    setZoomBox({ ...zoomBox, x: 0.06, y: nextY });
  };

  const advanceZoomBox = () => {
    if (zoomBox.x + zoomBox.w >= 0.94) {
      carriageReturn();
    } else {
      shiftBox(0.58, 0);
    }
  };

  const handlePointerDown = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (!shouldAllowPointerForWriting(e.nativeEvent, settings.palmRejection)) return;
    const sPenErase = isSPenSideButtonEraser(e.nativeEvent);
    if (e.button !== 0 && !sPenErase) return;

    pointerIdRef.current = e.pointerId;
    startTimeRef.current = performance.now();
    try {
      e.currentTarget.setPointerCapture(e.pointerId);
    } catch {
      // Ignore
    }

    const pt = toPagePoint(e.clientX, e.clientY, e.pressure, startTimeRef.current);
    const isEraser = sPenErase || activeTool === 'eraser';
    if (isEraser) {
      modeRef.current = 'erase';
      workingStrokesRef.current = strokes.slice();
      eraseChangedRef.current = false;
      const rad = settings.eraserSize / 1000;
      const res =
        settings.eraserMode === 'stroke'
          ? applyStrokeEraser(workingStrokesRef.current, pt.x, pt.y, rad, settings.highlighterOnlyEraser)
          : applyPartialEraser(workingStrokesRef.current, pt.x, pt.y, rad, settings.highlighterOnlyEraser);
      if (res.changed) {
        workingStrokesRef.current = res.strokes;
        eraseChangedRef.current = true;
      }
      return;
    }

    const penKind: PenKind =
      activeTool === 'ballpoint' || activeTool === 'brush' || activeTool === 'highlighter'
        ? activeTool
        : 'fountain';
    const cfg = settings.penConfigs[penKind];
    modeRef.current = 'draw';
    const draft: Stroke = {
      id: createId('stk'),
      tool: penKind,
      color: cfg.color,
      size: cfg.size,
      opacity: cfg.opacity,
      straightLine: penKind === 'highlighter' ? settings.straightLineHighlighter : false,
      points: [pt],
      bbox: [pt.x, pt.y, pt.x, pt.y],
    };
    activeStrokeRef.current = draft;
    drawLiveCropStroke(draft);
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (pointerIdRef.current !== e.pointerId) return;
    const samples = extractCoalescedSamples(e.nativeEvent);
    if (modeRef.current === 'erase') {
      const rad = settings.eraserSize / 1000;
      for (const s of samples) {
        const pt = toPagePoint(s.x, s.y, s.pressure, performance.now());
        const res =
          settings.eraserMode === 'stroke'
            ? applyStrokeEraser(workingStrokesRef.current, pt.x, pt.y, rad, settings.highlighterOnlyEraser)
            : applyPartialEraser(workingStrokesRef.current, pt.x, pt.y, rad, settings.highlighterOnlyEraser);
        if (res.changed) {
          workingStrokesRef.current = res.strokes;
          eraseChangedRef.current = true;
        }
      }
      return;
    }
    if (modeRef.current === 'draw' && activeStrokeRef.current) {
      const pts = activeStrokeRef.current.points.slice();
      for (const s of samples) {
        pts.push(toPagePoint(s.x, s.y, s.pressure, performance.now()));
      }
      activeStrokeRef.current = { ...activeStrokeRef.current, points: pts };
      drawLiveCropStroke(activeStrokeRef.current);
    }
  };

  const finishPointer = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (pointerIdRef.current !== e.pointerId) return;
    pointerIdRef.current = null;
    try {
      if (e.currentTarget.hasPointerCapture(e.pointerId)) {
        e.currentTarget.releasePointerCapture(e.pointerId);
      }
    } catch {
      // Ignore
    }

    const mode = modeRef.current;
    modeRef.current = null;

    if (mode === 'erase') {
      if (eraseChangedRef.current) {
        replacePageStrokes(pageRef.pageId, workingStrokesRef.current, true);
      }
      eraseChangedRef.current = false;
      return;
    }

    if (mode === 'draw' && activeStrokeRef.current) {
      const rect = e.currentTarget.getBoundingClientRect();
      const endLocalX = (e.clientX - rect.left) / Math.max(1, rect.width);
      const finalized: Stroke = {
        ...activeStrokeRef.current,
        bbox: computeStrokeBBox(activeStrokeRef.current.points, activeStrokeRef.current.size),
      };
      activeStrokeRef.current = null;
      drawLiveCropStroke(null);
      commitNewStroke(pageRef.pageId, finalized);

      if (autoAdvance && endLocalX >= 0.78) {
        advanceZoomBox();
      }
    }
  };

  const handleScaleChange = (scaleVal: number) => {
    setZoomWindowScale(scaleVal);
    // Larger magnification => smaller normalized zoomBox.w
    const nextW = Math.max(0.22, Math.min(0.6, 1 / scaleVal));
    const nextX = Math.max(0, Math.min(1 - nextW, zoomBox.x));
    const nextBox: ZoomBox = { ...zoomBox, w: nextW, x: nextX };
    setZoomBox(nextBox);
  };

  return (
    <section className="zoom-window-dock" aria-label="확대 필기창">
      <div className="zoom-window-header">
        <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
          <strong style={{ fontSize: 12.5 }}>확대 필기창</strong>
          <button
            type="button"
            id="btn-zoom-win-left"
            className="icon-btn"
            style={{ width: 26, height: 26 }}
            onClick={() => shiftBox(-0.35, 0)}
            title="왼쪽으로 이동"
          >
            <ArrowLeft size={14} />
          </button>
          <button
            type="button"
            id="btn-zoom-win-right"
            className="icon-btn"
            style={{ width: 26, height: 26 }}
            onClick={() => shiftBox(0.35, 0)}
            title="오른쪽으로 이동"
          >
            <ArrowRight size={14} />
          </button>
          <button
            type="button"
            id="btn-zoom-win-return"
            className="btn"
            style={{ height: 26, padding: '0 8px', fontSize: 11.5 }}
            onClick={carriageReturn}
            title="다음 줄 처음으로 이동"
          >
            <CornerDownLeft size={13} /> 줄바꿈
          </button>
        </div>

        <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
          <label style={{ display: 'inline-flex', alignItems: 'center', gap: 5, fontSize: 11.5 }}>
            <input
              type="checkbox"
              checked={autoAdvance}
              onChange={(e) => setAutoAdvance(e.target.checked)}
            />
            자동 넘김
          </label>
          <label style={{ display: 'inline-flex', alignItems: 'center', gap: 5, fontSize: 11.5 }}>
            배율
            <input
              type="range"
              min={1.6}
              max={3.5}
              step={0.2}
              value={settings.zoomWindowScale}
              onChange={(e) => handleScaleChange(Number(e.target.value))}
              style={{ width: 72, accentColor: 'var(--accent)' }}
            />
          </label>
          <button
            type="button"
            id="btn-zoom-win-close"
            className="icon-btn"
            style={{ width: 26, height: 26 }}
            onClick={() => setZoomWindowOpen(false)}
            aria-label="확대 필기창 닫기"
          >
            <X size={15} />
          </button>
        </div>
      </div>

      <div
        ref={wrapRef}
        className={`zoom-window-canvas-wrap ${settings.pdfNightMode ? 'is-night-inverted' : ''}`}
        style={{ height: paneHeight }}
      >
        <canvas ref={bgCanvasRef} className="page-layer-canvas" />
        <canvas ref={inkCanvasRef} className="page-layer-canvas" />
        <canvas
          ref={liveCanvasRef}
          className="page-layer-canvas page-layer-active"
          onContextMenu={(e) => e.preventDefault()}
          onPointerDown={handlePointerDown}
          onPointerMove={handlePointerMove}
          onPointerUp={finishPointer}
          onPointerCancel={finishPointer}
        />
        {autoAdvance && (
          <div className="zoom-advance-zone" title="이 영역까지 쓰면 자동으로 다음 칸으로 넘어갑니다">
            <span>자동 이동 →</span>
          </div>
        )}
      </div>
    </section>
  );
}
