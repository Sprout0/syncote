import { useEffect, useRef, useState } from 'react';
import { ArrowLeft, ArrowRight, CornerDownLeft, X } from 'lucide-react';
import type { PDFDocumentProxy } from 'pdfjs-dist/types/src/display/api';
import { applyPartialEraser, applyStrokeEraser } from '../../engine/eraser.ts';
import {
  SPEN_HOVER_CONTACT_ARM_MS,
  SPEN_HOVER_LEAVE_GRACE_MS,
  createInitialSPenHoverState,
  extractCoalescedSamples,
  isSPenContactArmed,
  isSPenHoverButtonSignal,
  isSPenSideButtonEraser,
  markSPenHoverLeave,
  shouldAllowPointerForWriting,
  stepSPenHoverMove,
  type SPenHoverState,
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
    toggleEraserWithSPen,
  } = useAppStore();

  const wrapRef = useRef<HTMLDivElement>(null);
  const bgCanvasRef = useRef<HTMLCanvasElement>(null);
  const inkCanvasRef = useRef<HTMLCanvasElement>(null);
  const liveCanvasRef = useRef<HTMLCanvasElement>(null);

  const [autoAdvance, setAutoAdvance] = useState(true);
  const [paneWidth, setPaneWidth] = useState(640);

  const pointerIdRef = useRef<number | null>(null);
  const activePointerTypeRef = useRef<string | null>(null);
  const sPenHoverRef = useRef<SPenHoverState>(createInitialSPenHoverState());
  const activeStrokeRef = useRef<Stroke | null>(null);
  const modeRef = useRef<'draw' | 'erase' | null>(null);
  const workingStrokesRef = useRef<Stroke[]>([]);
  const eraseChangedRef = useRef(false);
  const startTimeRef = useRef(0);
  const zoomEraseRafRef = useRef<number | null>(null);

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

  const drawZoomEraserCursor = (xPx: number, yPx: number, activeErasing: boolean) => {
    const live = liveCanvasRef.current;
    if (!live) return;
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const ctx = live.getContext('2d', { alpha: true });
    if (!ctx) return;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, paneWidth, paneHeight);
    const r = Math.max(3, (settings.eraserSize / 1000) * fullVirtualWidth);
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

  const redrawZoomWorkingStrokes = (list: Stroke[]) => {
    const canvas = inkCanvasRef.current;
    if (!canvas) return;
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const targetW = Math.max(1, Math.round(paneWidth * dpr));
    const targetH = Math.max(1, Math.round(paneHeight * dpr));
    if (canvas.width !== targetW || canvas.height !== targetH) {
      canvas.width = targetW;
      canvas.height = targetH;
    }
    const ctx = canvas.getContext('2d', { alpha: true });
    if (!ctx) return;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, paneWidth, paneHeight);
    ctx.save();
    ctx.translate(-zoomBox.x * fullVirtualWidth, -zoomBox.y * fullVirtualHeight);
    for (const stroke of list) {
      renderStrokeToCanvas(
        ctx,
        stroke,
        fullVirtualWidth,
        fullVirtualHeight,
        settings.pdfNightMode,
      );
    }
    ctx.restore();
  };

  const cancelZoomEraseRedraw = () => {
    if (zoomEraseRafRef.current !== null && typeof cancelAnimationFrame !== 'undefined') {
      cancelAnimationFrame(zoomEraseRafRef.current);
      zoomEraseRafRef.current = null;
    }
  };

  const scheduleZoomEraseRedraw = () => {
    if (typeof requestAnimationFrame === 'undefined') {
      redrawZoomWorkingStrokes(workingStrokesRef.current);
      return;
    }
    if (zoomEraseRafRef.current !== null) return;
    zoomEraseRafRef.current = requestAnimationFrame(() => {
      zoomEraseRafRef.current = null;
      redrawZoomWorkingStrokes(workingStrokesRef.current);
    });
  };

  useEffect(() => {
    return () => {
      if (zoomEraseRafRef.current !== null && typeof cancelAnimationFrame !== 'undefined') {
        cancelAnimationFrame(zoomEraseRafRef.current);
      }
    };
  }, []);

  const handleZoomPointerLeave = () => {
    if (pointerIdRef.current !== null) return;
    const wasErasing = sPenHoverRef.current.erasing;
    const { nextState, commitErase } = markSPenHoverLeave(
      sPenHoverRef.current,
      settings.sPenButtonAction,
      performance.now(),
    );
    sPenHoverRef.current = nextState;
    if (wasErasing) {
      drawLiveCropStroke(null);
    }
    if (commitErase && eraseChangedRef.current) {
      cancelZoomEraseRedraw();
      replacePageStrokes(pageRef.pageId, workingStrokesRef.current, true);
      eraseChangedRef.current = false;
    } else if (!commitErase && eraseChangedRef.current) {
      cancelZoomEraseRedraw();
      eraseChangedRef.current = false;
      redrawZoomWorkingStrokes(strokes);
    }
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

  const runZoomEraserAt = (xNorm: number, yNorm: number): boolean => {
    const rad = settings.eraserSize / 1000;
    const res =
      settings.eraserMode === 'stroke'
        ? applyStrokeEraser(workingStrokesRef.current, xNorm, yNorm, rad, settings.highlighterOnlyEraser)
        : applyPartialEraser(workingStrokesRef.current, xNorm, yNorm, rad, settings.highlighterOnlyEraser);
    if (res.changed) {
      workingStrokesRef.current = res.strokes;
      eraseChangedRef.current = true;
    }
    return res.changed;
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
    const native = e.nativeEvent;
    if (!shouldAllowPointerForWriting(native, settings.palmRejection)) return;

    if (pointerIdRef.current !== null) {
      if (activePointerTypeRef.current === 'pen' && native.pointerType !== 'pen') {
        return;
      }
      pointerIdRef.current = null;
      activePointerTypeRef.current = null;
      modeRef.current = null;
      activeStrokeRef.current = null;
      drawLiveCropStroke(null);
      if (native.pointerType !== 'pen') {
        return;
      }
    }

    const nowMs = performance.now();
    const hoverState = sPenHoverRef.current;
    const hoverArmed =
      settings.sPenButtonAction === 'contact-erase' &&
      native.pointerType === 'pen' &&
      isSPenContactArmed(hoverState, nowMs);
    if (
      settings.sPenButtonAction === 'contact-erase' &&
      !hoverArmed &&
      isSPenHoverButtonSignal(native)
    ) {
      e.preventDefault();
      sPenHoverRef.current = {
        ...hoverState,
        active: true,
        erasing: false,
        armedUntil: nowMs + SPEN_HOVER_CONTACT_ARM_MS,
        releasedAt: 0,
      };
      return;
    }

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
      drawLiveCropStroke(null);
    }

    pointerIdRef.current = e.pointerId;
    activePointerTypeRef.current = native.pointerType || null;
    startTimeRef.current = nowMs;
    try {
      e.currentTarget.setPointerCapture(e.pointerId);
    } catch {
      // Ignore
    }

    const pt = toPagePoint(e.clientX, e.clientY, e.pressure, startTimeRef.current);
    const isEraser = sPenErase || activeTool === 'eraser';
    if (isEraser) {
      modeRef.current = 'erase';
      if (!continuedHoverErase) {
        workingStrokesRef.current = strokes.slice();
        eraseChangedRef.current = false;
      }
      if (runZoomEraserAt(pt.x, pt.y)) {
        scheduleZoomEraseRedraw();
      }
      const rect = e.currentTarget.getBoundingClientRect();
      drawZoomEraserCursor(e.clientX - rect.left, e.clientY - rect.top, true);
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
    if (pointerIdRef.current === null) {
      if (settings.sPenButtonAction !== 'off' && e.nativeEvent.pointerType === 'pen') {
        const el = liveCanvasRef.current;
        if (!el) return;
        const { nextState, action } = stepSPenHoverMove(
          sPenHoverRef.current,
          e.nativeEvent,
          settings.sPenButtonAction,
          performance.now(),
        );
        sPenHoverRef.current = nextState;

        if (action.kind === 'erase-start') {
          workingStrokesRef.current = strokes.slice();
          eraseChangedRef.current = false;
          const rect = el.getBoundingClientRect();
          const samples = extractCoalescedSamples(e.nativeEvent);
          let dirty = false;
          for (const s of samples) {
            const pt = toPagePoint(s.x, s.y, s.pressure, performance.now());
            if (runZoomEraserAt(pt.x, pt.y)) dirty = true;
          }
          if (dirty) scheduleZoomEraseRedraw();
          drawZoomEraserCursor(e.clientX - rect.left, e.clientY - rect.top, true);
        } else if (action.kind === 'erase-move') {
          const rect = el.getBoundingClientRect();
          const samples = extractCoalescedSamples(e.nativeEvent);
          let dirty = false;
          for (const s of samples) {
            const pt = toPagePoint(s.x, s.y, s.pressure, performance.now());
            if (runZoomEraserAt(pt.x, pt.y)) dirty = true;
          }
          if (dirty) scheduleZoomEraseRedraw();
          drawZoomEraserCursor(e.clientX - rect.left, e.clientY - rect.top, true);
        } else if (action.kind === 'erase-end') {
          cancelZoomEraseRedraw();
          drawLiveCropStroke(null);
          if (action.commit && eraseChangedRef.current) {
            replacePageStrokes(pageRef.pageId, workingStrokesRef.current, true);
          }
          eraseChangedRef.current = false;
        } else if (action.kind === 'toggle-eraser') {
          cancelZoomEraseRedraw();
          drawLiveCropStroke(null);
          toggleEraserWithSPen();
        }
      }
      return;
    }

    if (pointerIdRef.current !== e.pointerId) return;
    const samples = extractCoalescedSamples(e.nativeEvent);
    if (modeRef.current === 'erase') {
      const rect = e.currentTarget.getBoundingClientRect();
      let dirty = false;
      for (const s of samples) {
        const pt = toPagePoint(s.x, s.y, s.pressure, performance.now());
        if (runZoomEraserAt(pt.x, pt.y)) dirty = true;
      }
      if (dirty) scheduleZoomEraseRedraw();
      drawZoomEraserCursor(e.clientX - rect.left, e.clientY - rect.top, true);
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
    if (pointerIdRef.current === null) {
      if (sPenHoverRef.current.active && e.nativeEvent.pointerType === 'pen') {
        const nowUp = performance.now();
        if (
          settings.sPenButtonAction === 'contact-erase' &&
          !sPenHoverRef.current.erasing
        ) {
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
          settings.sPenButtonAction,
          nowUp,
        );
        sPenHoverRef.current = nextState;
        if (action.kind === 'erase-end') {
          cancelZoomEraseRedraw();
          drawLiveCropStroke(null);
          if (action.commit && eraseChangedRef.current) {
            replacePageStrokes(pageRef.pageId, workingStrokesRef.current, true);
          }
          eraseChangedRef.current = false;
        }
      }
      return;
    }
    if (pointerIdRef.current !== e.pointerId) return;
    const endedType = activePointerTypeRef.current;
    pointerIdRef.current = null;
    activePointerTypeRef.current = null;
    if (endedType === 'pen') {
      const keepArmed =
        settings.sPenButtonAction === 'contact-erase' &&
        modeRef.current === 'erase' &&
        e.nativeEvent.buttons > 0;
      sPenHoverRef.current = {
        ...sPenHoverRef.current,
        active: keepArmed,
        erasing: false,
        armedUntil: keepArmed ? performance.now() + SPEN_HOVER_CONTACT_ARM_MS : 0,
        releasedAt: 0,
        lastPenUpTs: performance.now(),
      };
    }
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
      cancelZoomEraseRedraw();
      drawLiveCropStroke(null);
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
          onPointerLeave={handleZoomPointerLeave}
          onLostPointerCapture={(e) => {
            if (pointerIdRef.current === e.pointerId) {
              finishPointer(e);
            }
          }}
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
