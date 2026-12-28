import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import {
  Blend,
  BookmarkPlus,
  BringToFront,
  Copy,
  Layers,
  Link2,
  Lock,
  Palette,
  Minus,
  Plus,
  RotateCw,
  Scissors,
  SendToBack,
  Trash2,
} from 'lucide-react';
import { PEN_SWATCHES } from '../../db/defaults.ts';
import { clampElementOpacity, getElementOpacity, isBelowInk } from '../../engine/elementOrder.ts';
import { canLock } from '../../engine/elementLock.ts';
import type { Point2D } from '../../engine/lasso.ts';
import { placeSelectionBar } from '../../engine/selectionBar.ts';
import type { LassoSelection, PageElement } from '../../types/schema.ts';

/** One tap on 얇게/굵게 */
const THICKNESS_STEP = 1.25;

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
  onCut: () => void;
  /** Multiplies the thickness of the selected ink */
  onStrokeThickness: (factor: number) => void;
  recentColors?: string[];
  /** A colour chosen with the custom picker, to remember it */
  onCustomColor?: (hex: string) => void;
  onSaveAsSticker: () => void;
  /** Turn the selected area into a link to another page */
  onCreateLink?: () => void;
  onDelete: () => void;
  /** Elements (images, stickers, tapes, text) inside the selection — enables layer/opacity tools */
  selectedElements?: PageElement[];
  onSetElementsBelowInk?: (belowInk: boolean) => void;
  onLockElements?: () => void;
  onMoveElementsToEdge?: (edge: 'front' | 'back') => void;
  /** Live opacity preview while dragging; `final` = gesture finished */
  onSetElementsOpacity?: (opacity: number, final: boolean) => void;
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
  onCut,
  onStrokeThickness,
  recentColors = [],
  onCustomColor,
  onSaveAsSticker,
  onCreateLink,
  onDelete,
  selectedElements = [],
  onSetElementsBelowInk,
  onLockElements,
  onMoveElementsToEdge,
  onSetElementsOpacity,
}: LassoSelectionOverlayProps) {
  const [paletteOpen, setPaletteOpen] = useState(false);
  const [opacityOpen, setOpacityOpen] = useState(false);
  const hasElements = selectedElements.length > 0;
  const allBelowInk = hasElements && selectedElements.every(isBelowInk);
  const groupOpacityPct = hasElements
    ? Math.round(
        (selectedElements.reduce((sum, el) => sum + getElementOpacity(el), 0) /
          selectedElements.length) *
          100,
      )
    : 100;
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

  const customColorRef = useRef<(hex: string) => void>(() => {});
  useEffect(() => {
    customColorRef.current = (hex) => {
      onRecolor(hex);
      onCustomColor?.(hex);
    };
  });
  /** Native 'change' = picker closed. React's onChange fires on every move (one undo step each). */
  const bindCustomColor = useCallback((el: HTMLInputElement | null) => {
    if (!el) return;
    const onPicked = () => customColorRef.current(el.value);
    el.addEventListener('change', onPicked);
    return () => el.removeEventListener('change', onPicked);
  }, []);

  const bbox = selection?.bbox;

  // Keep the toolbar (and the open colour/opacity panel) inside the page, which clips its content
  const dockRef = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const dock = dockRef.current;
    if (!dock || !bbox) return;
    const box = {
      left: bbox[0] * cssWidth,
      top: bbox[1] * cssHeight,
      right: bbox[2] * cssWidth,
      bottom: bbox[3] * cssHeight,
    };
    const at = placeSelectionBar(
      box,
      { width: dock.offsetWidth, height: dock.offsetHeight },
      { width: cssWidth, height: cssHeight },
    );
    // The dock's parent is the selection box
    dock.style.left = `${at.left - box.left}px`;
    dock.style.top = `${at.top - box.top}px`;
  });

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
          <div ref={dockRef} className="lasso-bar-dock" style={{ maxWidth: cssWidth - 8 }}>
            <div
              className="element-floating-bar"
              onPointerDown={(e) => e.stopPropagation()}
              onClick={(e) => e.stopPropagation()}
            >
              <button
                type="button"
                id="btn-lasso-recolor"
                className={`el-bar-btn ${paletteOpen ? 'is-active' : ''}`}
                onClick={() => {
                  setPaletteOpen((v) => !v);
                  setOpacityOpen(false);
                }}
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
              <button
                type="button"
                id="btn-lasso-cut"
                className="el-bar-btn"
                onClick={onCut}
                title="잘라내기"
              >
                <Scissors size={13} /> 잘라내기
              </button>
              {selection.strokeIds.length > 0 && (
                <span className="lasso-thickness" role="group" aria-label="선택한 필기 굵기">
                  <button
                    type="button"
                    id="btn-lasso-thinner"
                    className="el-bar-btn"
                    onClick={() => onStrokeThickness(1 / THICKNESS_STEP)}
                    title="선택한 필기 얇게"
                    aria-label="선택한 필기 얇게"
                  >
                    <Minus size={13} />
                  </button>
                  굵기
                  <button
                    type="button"
                    id="btn-lasso-thicker"
                    className="el-bar-btn"
                    onClick={() => onStrokeThickness(THICKNESS_STEP)}
                    title="선택한 필기 굵게"
                    aria-label="선택한 필기 굵게"
                  >
                    <Plus size={13} />
                  </button>
                </span>
              )}
              {hasElements && onSetElementsBelowInk && (
                <button
                  type="button"
                  id="btn-lasso-layer"
                  className={`el-bar-btn ${allBelowInk ? 'is-active' : ''}`}
                  onClick={() => onSetElementsBelowInk(!allBelowInk)}
                  title={
                    allBelowInk
                      ? '선택한 객체를 필기 위로 올리기'
                      : '선택한 객체를 필기 아래로 보내기 (위에 펜으로 쓰기)'
                  }
                >
                  <Layers size={13} /> {allBelowInk ? '필기 위로' : '필기 아래로'}
                </button>
              )}
              {onLockElements && selectedElements.some(canLock) && (
                <button
                  type="button"
                  id="btn-lasso-lock"
                  className="el-bar-btn"
                  onClick={onLockElements}
                  title="선택한 객체 잠그기 (움직이지 않게 고정)"
                  aria-label="선택한 객체 잠그기"
                >
                  <Lock size={13} />
                </button>
              )}
              {hasElements && onMoveElementsToEdge && (
                <>
                  <button
                    type="button"
                    id="btn-lasso-front"
                    className="el-bar-btn"
                    onClick={() => onMoveElementsToEdge('front')}
                    title="맨 앞으로 가져오기"
                    aria-label="맨 앞으로 가져오기"
                  >
                    <BringToFront size={13} />
                  </button>
                  <button
                    type="button"
                    id="btn-lasso-back"
                    className="el-bar-btn"
                    onClick={() => onMoveElementsToEdge('back')}
                    title="맨 뒤로 보내기 (필기 아래)"
                    aria-label="맨 뒤로 보내기"
                  >
                    <SendToBack size={13} />
                  </button>
                </>
              )}
              {hasElements && onSetElementsOpacity && (
                <button
                  type="button"
                  id="btn-lasso-opacity"
                  className={`el-bar-btn ${opacityOpen ? 'is-active' : ''}`}
                  onClick={() => {
                    setOpacityOpen((v) => !v);
                    setPaletteOpen(false);
                  }}
                  title="선택한 객체 투명도"
                >
                  <Blend size={13} /> {groupOpacityPct}%
                </button>
              )}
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
              {onCreateLink && (
                <button
                  type="button"
                  id="btn-lasso-link"
                  className="el-bar-btn"
                  onClick={onCreateLink}
                  title="선택한 부분을 다른 페이지로 가는 링크로 만들기"
                >
                  <Link2 size={13} /> 링크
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

            {opacityOpen && hasElements && onSetElementsOpacity && (
              <div
                className="lasso-color-popover lasso-opacity-popover"
                onPointerDown={(e) => e.stopPropagation()}
              >
                <label className="el-opacity-control">
                  <span className="el-opacity-label">투명도</span>
                  <input
                    type="range"
                    id="lasso-opacity-range"
                    className="el-opacity-range"
                    min={10}
                    max={100}
                    step={5}
                    value={groupOpacityPct}
                    aria-label="선택한 객체 투명도"
                    onChange={(e) =>
                      onSetElementsOpacity(clampElementOpacity(Number(e.target.value) / 100), false)
                    }
                    onPointerUp={() => onSetElementsOpacity(groupOpacityPct / 100, true)}
                    onKeyUp={() => onSetElementsOpacity(groupOpacityPct / 100, true)}
                    onBlur={() => onSetElementsOpacity(groupOpacityPct / 100, true)}
                  />
                  <span className="el-opacity-value">{groupOpacityPct}%</span>
                </label>
              </div>
            )}

            {paletteOpen && (
              <div
                className="lasso-color-popover"
                onPointerDown={(e) => e.stopPropagation()}
              >
                {[...PEN_SWATCHES, ...recentColors].map((c, i) => (
                  <button
                    key={`${i}-${c}`}
                    type="button"
                    className="el-color-dot"
                    style={{ backgroundColor: c, width: 20, height: 20 }}
                    onClick={() => {
                      onRecolor(c);
                      setPaletteOpen(false);
                    }}
                    aria-label={i < PEN_SWATCHES.length ? `올가미 색상 ${c}` : `최근 색 ${c}`}
                  />
                ))}
                <input
                  type="color"
                  id="input-lasso-custom-color"
                  className="lasso-custom-color"
                  defaultValue="#1d4ed8"
                  title="다른 색 고르기"
                  aria-label="다른 색 고르기"
                  ref={bindCustomColor}
                />
              </div>
            )}
          </div>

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
