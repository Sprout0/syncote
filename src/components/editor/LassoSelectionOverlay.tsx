import { useRef, useState } from 'react';
import { BookmarkPlus, Copy, Palette, RotateCw, Trash2 } from 'lucide-react';
import { PEN_SWATCHES } from '../../db/defaults.ts';
import type { Point2D } from '../../engine/lasso.ts';
import type { LassoSelection } from '../../types/schema.ts';

interface LassoSelectionOverlayProps {
  activePath: Point2D[];
  selection: LassoSelection | null;
  cssWidth: number;
  cssHeight: number;
  onTransformStart: () => void;
  onTransformEnd: () => void;
  onTranslate: (dx: number, dy: number) => void;
  onScale: (scaleX: number, scaleY: number, ox: number, oy: number) => void;
  onRotate: (deg: number, ox: number, oy: number) => void;
  onRecolor: (hex: string) => void;
  onCopy: () => void;
  onSaveAsSticker: () => void;
  onDelete: () => void;
}

export function LassoSelectionOverlay({
  activePath,
  selection,
  cssWidth,
  cssHeight,
  onTransformStart,
  onTransformEnd,
  onTranslate,
  onScale,
  onRotate,
  onRecolor,
  onCopy,
  onSaveAsSticker,
  onDelete,
}: LassoSelectionOverlayProps) {
  const [paletteOpen, setPaletteOpen] = useState(false);
  const dragRef = useRef<{
    mode: 'move' | 'scale' | 'rotate';
    startX: number;
    startY: number;
    centerX: number;
    centerY: number;
    origOx: number;
    origOy: number;
    startDist: number;
    startAngle: number;
    moved: boolean;
  } | null>(null);

  const bbox = selection?.bbox;

  const startDrag = (
    e: React.PointerEvent,
    mode: 'move' | 'scale' | 'rotate',
  ) => {
    if (!bbox) return;
    e.stopPropagation();
    const target = e.currentTarget as HTMLElement;
    try {
      target.setPointerCapture(e.pointerId);
    } catch {
      // Ignore synthetic events
    }

    const frameRect = target.closest('.page-frame')?.getBoundingClientRect();
    const origOx = (bbox[0] + bbox[2]) / 2;
    const origOy = (bbox[1] + bbox[3]) / 2;
    const centerX = frameRect ? frameRect.left + origOx * frameRect.width : e.clientX;
    const centerY = frameRect ? frameRect.top + origOy * frameRect.height : e.clientY;
    const startAngle = Math.atan2(e.clientY - centerY, e.clientX - centerX);
    const startDist = Math.max(12, Math.hypot(e.clientX - centerX, e.clientY - centerY));

    onTransformStart();
    dragRef.current = {
      mode,
      startX: e.clientX,
      startY: e.clientY,
      centerX,
      centerY,
      origOx,
      origOy,
      startDist,
      startAngle,
      moved: false,
    };
  };

  const handleMove = (e: React.PointerEvent) => {
    const d = dragRef.current;
    if (!d || !bbox) return;
    e.stopPropagation();

    const dxPx = e.clientX - d.startX;
    const dyPx = e.clientY - d.startY;
    if (!d.moved && Math.hypot(dxPx, dyPx) <= 2) {
      return;
    }
    d.moved = true;

    if (d.mode === 'move') {
      const totalDx = dxPx / Math.max(1, cssWidth);
      const totalDy = dyPx / Math.max(1, cssHeight);
      onTranslate(totalDx, totalDy);
    } else if (d.mode === 'scale') {
      const currDist = Math.max(4, Math.hypot(e.clientX - d.centerX, e.clientY - d.centerY));
      const factor = Math.max(0.2, Math.min(4.0, currDist / d.startDist));
      onScale(factor, factor, d.origOx, d.origOy);
    } else if (d.mode === 'rotate') {
      const angle = Math.atan2(e.clientY - d.centerY, e.clientX - d.centerX);
      const totalDeg = ((angle - d.startAngle) * 180) / Math.PI;
      onRotate(totalDeg, d.origOx, d.origOy);
    }
  };

  const endDrag = (e: React.PointerEvent) => {
    if (!dragRef.current) return;
    dragRef.current = null;
    try {
      const target = e.currentTarget as HTMLElement;
      if (target.hasPointerCapture(e.pointerId)) {
        target.releasePointerCapture(e.pointerId);
      }
    } catch {
      // Ignore
    }
    onTransformEnd();
  };

  const polyPoints =
    activePath.length >= 2
      ? activePath.map((p) => `${(p.x * 1000).toFixed(1)},${(p.y * 1000).toFixed(1)}`).join(' ')
      : '';

  return (
    <>
      {polyPoints && (
        <svg
          className="lasso-path-svg"
          viewBox="0 0 1000 1000"
          preserveAspectRatio="none"
        >
          <polygon points={polyPoints} className="lasso-active-poly" />
        </svg>
      )}

      {selection && bbox && (
        <div
          className="lasso-selection-box"
          style={{
            left: `${bbox[0] * 100}%`,
            top: `${bbox[1] * 100}%`,
            width: `${Math.max(0.04, bbox[2] - bbox[0]) * 100}%`,
            height: `${Math.max(0.04, bbox[3] - bbox[1]) * 100}%`,
          }}
          onPointerDown={(e) => startDrag(e, 'move')}
          onPointerMove={handleMove}
          onPointerUp={endDrag}
          onPointerCancel={endDrag}
          onLostPointerCapture={endDrag}
        >
          <div
            className="element-floating-bar"
            onPointerDown={(e) => e.stopPropagation()}
            onClick={(e) => e.stopPropagation()}
          >
            <button
              type="button"
              id="btn-lasso-recolor"
              className={`el-bar-btn ${paletteOpen ? 'is-active' : ''}`}
              onClick={() => setPaletteOpen((v) => !v)}
              title="색상 변경"
            >
              <Palette size={13} /> 색상
            </button>
            <button
              type="button"
              id="btn-lasso-copy"
              className="el-bar-btn"
              onClick={onCopy}
              title="복사"
            >
              <Copy size={13} /> 복사
            </button>
            {selection.strokeIds.length > 0 && (
              <button
                type="button"
                id="btn-lasso-sticker"
                className="el-bar-btn"
                onClick={onSaveAsSticker}
                title="선택 필기를 스티커북에 저장"
              >
                <BookmarkPlus size={13} /> 스티커
              </button>
            )}
            <button
              type="button"
              id="btn-lasso-delete"
              className="el-bar-btn is-danger"
              onClick={onDelete}
              title="선택 삭제"
            >
              <Trash2 size={13} />
            </button>
          </div>

          {paletteOpen && (
            <div
              className="lasso-color-popover"
              onPointerDown={(e) => e.stopPropagation()}
            >
              {PEN_SWATCHES.map((c) => (
                <button
                  key={c}
                  type="button"
                  className="el-color-dot"
                  style={{ backgroundColor: c, width: 20, height: 20 }}
                  onClick={() => {
                    onRecolor(c);
                    setPaletteOpen(false);
                  }}
                  aria-label={`올가미 색상 ${c}`}
                />
              ))}
            </div>
          )}

          <button
            type="button"
            className="el-handle-rotate"
            onPointerDown={(e) => startDrag(e, 'rotate')}
            onPointerMove={handleMove}
            onPointerUp={endDrag}
            onPointerCancel={endDrag}
            onLostPointerCapture={endDrag}
            title="회전"
            aria-label="선택 영역 회전"
          >
            <RotateCw size={11} />
          </button>

          <button
            type="button"
            className="el-handle-resize"
            onPointerDown={(e) => startDrag(e, 'scale')}
            onPointerMove={handleMove}
            onPointerUp={endDrag}
            onPointerCancel={endDrag}
            onLostPointerCapture={endDrag}
            title="크기 조절"
            aria-label="선택 영역 크기 조절"
          />
        </div>
      )}
    </>
  );
}
