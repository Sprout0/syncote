import { useEffect, useMemo, useRef, useState } from 'react';
import { Check, Crop, Lasso, RotateCw, X } from 'lucide-react';
import {
  IMAGE_QUALITY_PRESETS,
  computeSavingsPercent,
  estimateDataUrlBytes,
  formatBytes,
  formatMimeBadge,
  renderAndOptimizeCrop,
  type OptimizedImageResult,
} from '../../engine/imageOptimize.ts';
import type { Point2D } from '../../engine/lasso.ts';
import type { ImageQualityPreset } from '../../types/schema.ts';

export interface ImageCropConfirmMeta {
  originalBytes: number;
  optimizedBytes: number;
  preset: ImageQualityPreset;
  mimeType: string;
  width: number;
  height: number;
}

interface ImageCropModalProps {
  file?: File | null;
  initialDataUrl?: string | null;
  defaultPreset?: ImageQualityPreset;
  onChangeDefaultPreset?: (preset: ImageQualityPreset) => void;
  onClose: () => void;
  onConfirm: (croppedDataUrl: string, aspectRatio: number, meta?: ImageCropConfirmMeta) => void;
}

const PRESET_ORDER: ImageQualityPreset[] = ['saving', 'standard', 'high'];

export function ImageCropModal({
  file,
  initialDataUrl,
  defaultPreset = 'standard',
  onChangeDefaultPreset,
  onClose,
  onConfirm,
}: ImageCropModalProps) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const [imgEl, setImgEl] = useState<HTMLImageElement | null>(null);
  const [cropMode, setCropMode] = useState<'rect' | 'freehand'>('rect');
  const [rotation, setRotation] = useState<0 | 90 | 180 | 270>(0);
  const [qualityPreset, setQualityPreset] = useState<ImageQualityPreset>(defaultPreset);

  // Normalized [0..1] crop rectangle & freehand polygon
  const [rectBox, setRectBox] = useState({ x: 0, y: 0, w: 1, h: 1 });
  const [freePoly, setFreePoly] = useState<Point2D[]>([]);
  const draggingRef = useRef<{
    startX: number;
    startY: number;
  } | null>(null);

  const [previewCache, setPreviewCache] = useState<{
    key: string;
    result: OptimizedImageResult;
  } | null>(null);
  const prevPresetRef = useRef<ImageQualityPreset>(defaultPreset);

  const originalBytes = useMemo(() => {
    if (file) return file.size;
    if (initialDataUrl) return estimateDataUrlBytes(initialDataUrl);
    return 0;
  }, [file, initialDataUrl]);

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

  const cropSignature = useMemo(() => {
    const rectSig = `${rectBox.x.toFixed(4)},${rectBox.y.toFixed(4)},${rectBox.w.toFixed(4)},${rectBox.h.toFixed(4)}`;
    const polyFirst = freePoly[0];
    const polyLast = freePoly[freePoly.length - 1];
    const polySig =
      freePoly.length === 0
        ? '0'
        : `${freePoly.length}:${polyFirst.x.toFixed(4)},${polyFirst.y.toFixed(4)}:${polyLast.x.toFixed(4)},${polyLast.y.toFixed(4)}`;
    return `${imgEl ? `${imgEl.naturalWidth}x${imgEl.naturalHeight}` : 'none'}|${cropMode}|${rotation}|${qualityPreset}|${rectSig}|${polySig}`;
  }, [imgEl, cropMode, rotation, qualityPreset, rectBox, freePoly]);

  // Debounced live compression preview (immediate on preset switch or initial load)
  useEffect(() => {
    if (!imgEl) {
      return;
    }
    const presetChanged = prevPresetRef.current !== qualityPreset;
    prevPresetRef.current = qualityPreset;
    const delayMs = !previewCache || presetChanged ? 0 : 120;

    const timer = window.setTimeout(() => {
      const result = renderAndOptimizeCrop(imgEl, {
        cropMode,
        rectBox,
        freePoly,
        rotation,
        preset: qualityPreset,
      });
      if (result) {
        setPreviewCache({ key: cropSignature, result });
      }
    }, delayMs);

    return () => window.clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [imgEl, cropSignature]);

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
    const maxPreviewH = 320;
    const scale = Math.min(maxPreviewW / srcW, maxPreviewH / srcH, 1);
    const viewW = Math.max(24, Math.round(srcW * scale));
    const viewH = Math.max(24, Math.round(srcH * scale));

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

  const handleSelectPreset = (preset: ImageQualityPreset) => {
    setQualityPreset(preset);
    onChangeDefaultPreset?.(preset);
  };

  const handleApply = () => {
    if (!imgEl) return;
    const result =
      previewCache && previewCache.key === cropSignature
        ? previewCache.result
        : renderAndOptimizeCrop(imgEl, {
            cropMode,
            rectBox,
            freePoly,
            rotation,
            preset: qualityPreset,
          });
    if (!result) return;

    const aspect = result.width / Math.max(1, result.height);
    onConfirm(result.dataUrl, aspect, {
      originalBytes,
      optimizedBytes: result.byteSize,
      preset: qualityPreset,
      mimeType: result.mimeType,
      width: result.width,
      height: result.height,
    });
  };

  const previewResult = imgEl ? (previewCache?.result ?? null) : null;
  const savingsPct = previewResult
    ? computeSavingsPercent(originalBytes, previewResult.byteSize)
    : 0;

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div
        className="modal-card"
        style={{ maxWidth: 520 }}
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

        <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
          <div className="segmented-control crop-modes">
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
              style={{ height: 38, fontSize: 13 }}
              onClick={() => setRotation((r) => (((r + 90) % 360) as 0 | 90 | 180 | 270))}
            >
              <RotateCw size={13} /> 90°
            </button>
            <button
              type="button"
              className="btn"
              style={{ height: 38, fontSize: 13 }}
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
          <div style={{ fontSize: 12, color: 'var(--text-muted)' }}>
            {cropMode === 'rect'
              ? '드래그하여 자를 영역을 지정하거나 "전체" 상태로 바로 삽입하세요.'
              : '올가미처럼 자유롭게 그려 이미지 일부만 오려낼 수 있습니다.'}
          </div>
        </div>

        {/* Image Lightweighting Preset & Live Size Stats */}
        <div className="crop-optimize-panel">
          <div className="crop-optimize-header">
            <span style={{ fontSize: 12, fontWeight: 650, color: 'var(--text-secondary)' }}>
              삽입 화질 (자동 경량화)
            </span>
            <div className="segmented-control" aria-label="삽입 화질 프리셋">
              {PRESET_ORDER.map((presetKey) => {
                const spec = IMAGE_QUALITY_PRESETS[presetKey];
                return (
                  <button
                    key={presetKey}
                    type="button"
                    id={`crop-preset-${presetKey}`}
                    className={`segmented-btn ${qualityPreset === presetKey ? 'is-active' : ''}`}
                    onClick={() => handleSelectPreset(presetKey)}
                  >
                    {spec.label}
                  </button>
                );
              })}
            </div>
          </div>

          <div id="crop-optimize-stats" className="crop-optimize-bar">
            {previewResult ? (
              <>
                <span className="crop-optimize-sizes">
                  {originalBytes > 0 && previewResult.byteSize < originalBytes ? (
                    <>
                      원본 {formatBytes(originalBytes)} →{' '}
                      <strong>적용 {formatBytes(previewResult.byteSize)}</strong>
                      <span className="crop-optimize-saving">(-{savingsPct}%)</span>
                    </>
                  ) : (
                    <>
                      <strong>적용 {formatBytes(previewResult.byteSize)}</strong>
                      {originalBytes > 0 ? ` (원본 ${formatBytes(originalBytes)})` : ''}
                    </>
                  )}
                </span>
                <span className="crop-optimize-meta">
                  {previewResult.width}×{previewResult.height} ·{' '}
                  {formatMimeBadge(previewResult.mimeType)}
                  {previewResult.hasAlpha ? ' · 투명' : ''}
                </span>
              </>
            ) : (
              <span style={{ color: 'var(--text-muted)' }}>용량 계산 중...</span>
            )}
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
