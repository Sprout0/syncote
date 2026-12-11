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
    prevX: number;
    prevY: number;
    centerX: number;
    centerY: number;
    prevAngle: number;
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
    const cx = (bbox[0] + bbox[2]) / 2;
    const cy = (bbox[1] + bbox[3]) / 2;
    const centerX = frameRect ? frameRect.left + cx * frameRect.width : e.clientX;
    const centerY = frameRect ? frameRect.top + cy * frameRect.height : e.clientY;
    const prevAngle = Math.atan2(e.clientY - centerY, e.clientX - centerX);

    dragRef.current = {
      mode,
      prevX: e.clientX,
      prevY: e.clientY,
      centerX,
      centerY,
      prevAngle,
    };
  };

  const handleMove = (e: React.PointerEvent) => {
    const d = dragRef.current;
    if (!d || !bbox) return;
    e.stopPropagation();

    const dxPx = e.clientX - d.prevX;
    const dyPx = e.clientY - d.prevY;
    d.prevX = e.clientX;
    d.prevY = e.clientY;

    const ox = (bbox[0] + bbox[2]) / 2;
    const oy = (bbox[1] + bbox[3]) / 2;

    if (d.mode === 'move') {
      const dx = dxPx / Math.max(1, cssWidth);
      const dy = dyPx / Math.max(1, cssHeight);
      if (Math.abs(dx) > 1e-5 || Math.abs(dy) > 1e-5) {
        onTranslate(dx, dy);
      }
    } else if (d.mode === 'scale') {
      const bw = Math.max(0.03, (bbox[2] - bbox[0]) * cssWidth);
      const bh = Math.max(0.03, (bbox[3] - bbox[1]) * cssHeight);
      const factor = Math.max(0.5, Math.min(1.8, 1 + (dxPx / bw + dyPx / bh)));
      onScale(factor, factor, ox, oy);
    } else if (d.mode === 'rotate') {
      const angle = Math.atan2(e.clientY - d.centerY, e.clientX - d.centerX);
      const deltaDeg = ((angle - d.prevAngle) * 180) / Math.PI;
      d.prevAngle = angle;
      if (Math.abs(deltaDeg) > 0.2) {
        onRotate(deltaDeg, ox, oy);
      }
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
            title="크기 조절"
            aria-label="선택 영역 크기 조절"
          />
        </div>
      )}
    </>
  );
}
