import { useEffect, useRef, useState } from 'react';
import { Check, Crop, Lasso, RotateCw, X } from 'lucide-react';
import type { Point2D } from '../../engine/lasso.ts';

interface ImageCropModalProps {
  file?: File | null;
  initialDataUrl?: string | null;
  onClose: () => void;
  onConfirm: (croppedDataUrl: string, aspectRatio: number) => void;
}

export function ImageCropModal({
  file,
  initialDataUrl,
  onClose,
  onConfirm,
}: ImageCropModalProps) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const [imgEl, setImgEl] = useState<HTMLImageElement | null>(null);
  const [cropMode, setCropMode] = useState<'rect' | 'freehand'>('rect');
  const [rotation, setRotation] = useState<0 | 90 | 180 | 270>(0);

  // Normalized [0..1] crop rectangle & freehand polygon
  const [rectBox, setRectBox] = useState({ x: 0, y: 0, w: 1, h: 1 });
  const [freePoly, setFreePoly] = useState<Point2D[]>([]);
  const draggingRef = useRef<{
    startX: number;
    startY: number;
  } | null>(null);

  useEffect(() => {
    let urlToRevoke: string | null = null;
    const src =
      initialDataUrl ??
      (file ? ((urlToRevoke = URL.createObjectURL(file)), urlToRevoke) : null);
    if (!src) return;

    const img = new Image();
    img.onload = () => setImgEl(img);
    img.src = src;

    return () => {
      if (urlToRevoke) URL.revokeObjectURL(urlToRevoke);
    };
  }, [file, initialDataUrl]);

  const getRotatedDimensions = (img: HTMLImageElement, rot: number) => {
    if (rot === 90 || rot === 270) {
      return { w: img.naturalHeight, h: img.naturalWidth };
    }
    return { w: img.naturalWidth, h: img.naturalHeight };
  };

  // Render preview canvas with image + crop overlay
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas || !imgEl) return;
    const { w: srcW, h: srcH } = getRotatedDimensions(imgEl, rotation);
    const maxPreviewW = 420;
    const maxPreviewH = 340;
    const scale = Math.min(maxPreviewW / srcW, maxPreviewH / srcH, 1);
    const viewW = Math.max(120, Math.round(srcW * scale));
    const viewH = Math.max(120, Math.round(srcH * scale));

    canvas.width = viewW;
    canvas.height = viewH;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    ctx.clearRect(0, 0, viewW, viewH);
    ctx.save();
    ctx.translate(viewW / 2, viewH / 2);
    ctx.rotate((rotation * Math.PI) / 180);
    const drawW = rotation === 90 || rotation === 270 ? viewH : viewW;
    const drawH = rotation === 90 || rotation === 270 ? viewW : viewH;
    ctx.drawImage(imgEl, -drawW / 2, -drawH / 2, drawW, drawH);
    ctx.restore();

    if (cropMode === 'rect') {
      const rx = rectBox.x * viewW;
      const ry = rectBox.y * viewH;
      const rw = rectBox.w * viewW;
      const rh = rectBox.h * viewH;

      ctx.save();
      ctx.fillStyle = 'rgba(15, 23, 42, 0.45)';
      ctx.beginPath();
      ctx.rect(0, 0, viewW, viewH);
      ctx.rect(rx, ry, rw, rh);
      ctx.fill('evenodd');
      ctx.strokeStyle = '#60a5fa';
      ctx.lineWidth = 2;
      ctx.strokeRect(rx, ry, rw, rh);
      ctx.restore();
    } else if (freePoly.length >= 2) {
      ctx.save();
      ctx.fillStyle = 'rgba(15, 23, 42, 0.45)';
      ctx.beginPath();
      ctx.rect(0, 0, viewW, viewH);
      ctx.moveTo(freePoly[0].x * viewW, freePoly[0].y * viewH);
      for (let i = 1; i < freePoly.length; i += 1) {
        ctx.lineTo(freePoly[i].x * viewW, freePoly[i].y * viewH);
      }
      ctx.closePath();
      ctx.fill('evenodd');

      ctx.strokeStyle = '#60a5fa';
      ctx.lineWidth = 2;
      ctx.setLineDash([5, 4]);
      ctx.beginPath();
      ctx.moveTo(freePoly[0].x * viewW, freePoly[0].y * viewH);
      for (let i = 1; i < freePoly.length; i += 1) {
        ctx.lineTo(freePoly[i].x * viewW, freePoly[i].y * viewH);
      }
      ctx.closePath();
      ctx.stroke();
      ctx.restore();
    }
  }, [imgEl, rotation, cropMode, rectBox, freePoly]);

  const toNorm = (e: React.PointerEvent<HTMLCanvasElement>): Point2D => {
    const rect = e.currentTarget.getBoundingClientRect();
    return {
      x: Math.max(0, Math.min(1, (e.clientX - rect.left) / Math.max(1, rect.width))),
      y: Math.max(0, Math.min(1, (e.clientY - rect.top) / Math.max(1, rect.height))),
    };
  };

  const handlePointerDown = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const pt = toNorm(e);
    try {
      e.currentTarget.setPointerCapture(e.pointerId);
    } catch {
      // Ignore
    }
    draggingRef.current = { startX: pt.x, startY: pt.y };
    if (cropMode === 'rect') {
      setRectBox({ x: pt.x, y: pt.y, w: 0.02, h: 0.02 });
    } else {
      setFreePoly([pt]);
    }
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const d = draggingRef.current;
    if (!d) return;
    const pt = toNorm(e);
    if (cropMode === 'rect') {
      const x = Math.min(d.startX, pt.x);
      const y = Math.min(d.startY, pt.y);
      const w = Math.max(0.04, Math.abs(pt.x - d.startX));
      const h = Math.max(0.04, Math.abs(pt.y - d.startY));
      setRectBox({ x, y, w, h });
    } else {
      setFreePoly((prev) => [...prev, pt]);
    }
  };

  const handlePointerUp = (e: React.PointerEvent<HTMLCanvasElement>) => {
    draggingRef.current = null;
    try {
      if (e.currentTarget.hasPointerCapture(e.pointerId)) {
        e.currentTarget.releasePointerCapture(e.pointerId);
      }
    } catch {
      // Ignore
    }
  };

  const handleApply = () => {
    if (!imgEl) return;
    const { w: rawW, h: rawH } = getRotatedDimensions(imgEl, rotation);
    const maxEdge = 1200;
    const baseScale = Math.min(1, maxEdge / Math.max(rawW, rawH));
    const fullW = Math.max(1, Math.round(rawW * baseScale));
    const fullH = Math.max(1, Math.round(rawH * baseScale));

    // Draw full rotated source onto offscreen canvas
    const srcCanvas = document.createElement('canvas');
    srcCanvas.width = fullW;
    srcCanvas.height = fullH;
    const sctx = srcCanvas.getContext('2d');
    if (!sctx) return;
    sctx.save();
    sctx.translate(fullW / 2, fullH / 2);
    sctx.rotate((rotation * Math.PI) / 180);
    const drawW = rotation === 90 || rotation === 270 ? fullH : fullW;
    const drawH = rotation === 90 || rotation === 270 ? fullW : fullH;
    sctx.drawImage(imgEl, -drawW / 2, -drawH / 2, drawW, drawH);
    sctx.restore();

    if (cropMode === 'freehand' && freePoly.length >= 3) {
      let minX = 1;
      let minY = 1;
      let maxX = 0;
      let maxY = 0;
      for (const p of freePoly) {
        if (p.x < minX) minX = p.x;
        if (p.y < minY) minY = p.y;
        if (p.x > maxX) maxX = p.x;
        if (p.y > maxY) maxY = p.y;
      }
      const cropX = Math.floor(minX * fullW);
      const cropY = Math.floor(minY * fullH);
      const cropW = Math.max(16, Math.round((maxX - minX) * fullW));
      const cropH = Math.max(16, Math.round((maxY - minY) * fullH));

      const outCanvas = document.createElement('canvas');
      outCanvas.width = cropW;
      outCanvas.height = cropH;
      const octx = outCanvas.getContext('2d');
      if (!octx) return;
      octx.beginPath();
      octx.moveTo(freePoly[0].x * fullW - cropX, freePoly[0].y * fullH - cropY);
      for (let i = 1; i < freePoly.length; i += 1) {
        octx.lineTo(freePoly[i].x * fullW - cropX, freePoly[i].y * fullH - cropY);
      }
      octx.closePath();
      octx.clip();
      octx.drawImage(srcCanvas, cropX, cropY, cropW, cropH, 0, 0, cropW, cropH);

      onConfirm(outCanvas.toDataURL('image/png'), cropW / cropH);
      return;
    }

    const cropX = Math.floor(rectBox.x * fullW);
    const cropY = Math.floor(rectBox.y * fullH);
    const cropW = Math.max(16, Math.round(rectBox.w * fullW));
    const cropH = Math.max(16, Math.round(rectBox.h * fullH));
    const outCanvas = document.createElement('canvas');
    outCanvas.width = cropW;
    outCanvas.height = cropH;
    const octx = outCanvas.getContext('2d');
    if (!octx) return;
    octx.drawImage(srcCanvas, cropX, cropY, cropW, cropH, 0, 0, cropW, cropH);
    onConfirm(outCanvas.toDataURL('image/png'), cropW / cropH);
  };

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div
        className="modal-card"
        style={{ maxWidth: 500 }}
        onClick={(e) => e.stopPropagation()}
        role="dialog"
        aria-modal="true"
      >
        <div className="modal-header">
          <h2 className="modal-title">이미지 자르기 및 삽입</h2>
          <button type="button" className="icon-btn" onClick={onClose} aria-label="닫기">
            <X size={18} />
          </button>
        </div>

        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
          <div className="segmented-control">
            <button
              type="button"
              className={`segmented-btn ${cropMode === 'rect' ? 'is-active' : ''}`}
              onClick={() => setCropMode('rect')}
            >
              <Crop size={13} style={{ marginRight: 4, verticalAlign: -2 }} />
              사각형 자르기
            </button>
            <button
              type="button"
              className={`segmented-btn ${cropMode === 'freehand' ? 'is-active' : ''}`}
              onClick={() => {
                setCropMode('freehand');
                setFreePoly([]);
              }}
            >
              <Lasso size={13} style={{ marginRight: 4, verticalAlign: -2 }} />
              자유 자르기
            </button>
          </div>

          <div style={{ display: 'flex', gap: 6 }}>
            <button
              type="button"
              className="btn"
              style={{ height: 30, fontSize: 12 }}
              onClick={() => setRotation((r) => (((r + 90) % 360) as 0 | 90 | 180 | 270))}
            >
              <RotateCw size={13} /> 90°
            </button>
            <button
              type="button"
              className="btn"
              style={{ height: 30, fontSize: 12 }}
              onClick={() => {
                setRectBox({ x: 0, y: 0, w: 1, h: 1 });
                setFreePoly([]);
              }}
            >
              전체
            </button>
          </div>
        </div>

        <div className="crop-stage-wrap">
          <canvas
            ref={canvasRef}
            className="crop-preview-canvas"
            onPointerDown={handlePointerDown}
            onPointerMove={handlePointerMove}
            onPointerUp={handlePointerUp}
          />
          <div style={{ fontSize: 11.5, color: 'var(--text-muted)' }}>
            {cropMode === 'rect'
              ? '드래그하여 자를 영역을 지정하거나 "전체" 상태로 바로 삽입하세요.'
              : '올가미처럼 자유롭게 그려 이미지 일부만 오려낼 수 있습니다.'}
          </div>
        </div>

        <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8 }}>
          <button type="button" className="btn" onClick={onClose}>
            취소
          </button>
          <button
            type="button"
            id="btn-confirm-crop-image"
            className="btn btn-primary"
            disabled={!imgEl}
            onClick={handleApply}
          >
            <Check size={15} /> 페이지에 적용
          </button>
        </div>
      </div>
    </div>
  );
}
