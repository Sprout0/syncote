import { useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import {
  AlignCenter,
  AlignLeft,
  AlignRight,
  ArrowDown,
  ArrowUp,
  Blend,
  CheckSquare,
  Copy,
  Crop,
  Eye,
  EyeOff,
  Layers,
  Link2,
  ListTodo,
  Lock,
  LockOpen,
  Move,
  RotateCw,
  Trash2,
  Type,
} from 'lucide-react';
import { PEN_SWATCHES, TEXT_BG_SWATCHES } from '../../db/defaults.ts';
import { useAppStore } from '../../store/useAppStore.ts';
import { TrackerBlock } from './TrackerBlock.tsx';
import { SelectionBarDock } from './SelectionBarDock.tsx';
import { rotatedBounds, rotateHandleBelow } from '../../engine/selectionBar.ts';
import { PAGE_UNITS, PageScaled } from './PageScaled.tsx';
import { MAX_TEXT_SIZE, MIN_TEXT_SIZE, stepTextSize } from '../../engine/textSize.ts';
import { getStrokeSvgPath } from '../../engine/inkRenderer.ts';
import { computeResizedElementBox } from '../../engine/lasso.ts';
import {
  canMoveElement,
  clampElementOpacity,
  getElementOpacity,
  isBelowInk,
  type ElementOrderAction,
} from '../../engine/elementOrder.ts';
import { canLock, isLocked } from '../../engine/elementLock.ts';
import type {
  ActiveTool,
  PageElement,
  StickerElement,
  TapePattern,
  TextElement,
  TextFontFamily,
} from '../../types/schema.ts';
import { createId } from '../../utils/pageOps.ts';

export interface ElementLivePatch {
  x?: number;
  y?: number;
  w?: number;
  h?: number;
  rotation?: number;
  opacity?: number;
}

export interface ElementLiveDrag {
  elId: string;
  patch: ElementLivePatch;
}

/**
 * - 'above': elements painted over the handwriting layer (fully interactive). Selected
 *   below-ink elements also get an interactive "ghost" frame here (handles + toolbar) so they
 *   can still be moved, while their pixels stay under the ink.
 * - 'below': visual-only paint of below-ink elements, placed between the page background and
 *   the handwriting canvas so pen strokes appear on top of them.
 */
export type ElementsOverlayLayer = 'above' | 'below';

interface ElementsOverlayProps {
  pageId: string;
  layer?: ElementsOverlayLayer;
  /** Shared live drag/opacity preview (lifted so the below/above layers stay in sync). */
  liveDrag?: ElementLiveDrag | null;
  onLiveDragChange?: (drag: ElementLiveDrag | null) => void;
  onReorderElement?: (pageId: string, elementId: string, action: ElementOrderAction) => void;
  onSetElementBelowInk?: (pageId: string, elementId: string, belowInk: boolean) => void;
  onSetElementsLocked?: (pageId: string, ids: string[], locked: boolean) => void;
  cssWidth: number;
  cssHeight: number;
  elements: PageElement[];
  activeTool: ActiveTool;
  readOnlyMode: boolean;
  editingTextId: string | null;
  selectedElementId: string | null;
  onSelectElement: (id: string | null) => void;
  onStartEditText: (id: string | null) => void;
  onStopEditText: () => void;
  onUpdateElement: (
    pageId: string,
    elementId: string,
    patch: Partial<PageElement>,
    pushHistory?: boolean,
  ) => void;
  onDeleteElement: (pageId: string, elementId: string) => void;
  onToggleTapeReveal: (pageId: string, elementId: string) => void;
  onRecropImage: (pageId: string, elementId: string, dataUrl: string) => void;
  onDuplicateElement: (pageId: string, el: PageElement) => void;
  /** Open the page picker to set/change/remove this element's page link */
  onRequestElementLink?: (pageId: string, elementId: string) => void;
  /** Follow a page link from this page */
  onFollowPageLink?: (targetPageId: string, fromPageId: string) => void;
}

function getFontFamilyCss(family: TextFontFamily): string {
  if (family === 'serif') return 'Georgia, "Noto Serif KR", serif';
  if (family === 'mono') return '"JetBrains Mono", "Fira Code", monospace';
  return 'var(--font-sans)';
}

function getTapeStyleVars(pattern: TapePattern, color: string): React.CSSProperties {
  if (pattern === 'stripe') {
    return {
      backgroundColor: color,
      backgroundImage:
        'repeating-linear-gradient(45deg, rgba(255,255,255,0.28) 0 6px, transparent 6px 12px)',
    };
  }
  if (pattern === 'dot') {
    return {
      backgroundColor: color,
      backgroundImage: 'radial-gradient(rgba(255,255,255,0.45) 1.6px, transparent 1.6px)',
      backgroundSize: '10px 10px',
    };
  }
  if (pattern === 'study') {
    return {
      backgroundColor: color,
      backgroundImage:
        'repeating-linear-gradient(90deg, rgba(255,255,255,0.16) 0 18px, transparent 18px 22px)',
    };
  }
  return { backgroundColor: color };
}

function VectorStickerSvg({ sticker, opacity = 1 }: { sticker: StickerElement; opacity?: number }) {
  const strokes = sticker.strokes ?? [];
  return (
    <svg
      viewBox="0 0 1000 1000"
      preserveAspectRatio="none"
      style={{
        width: '100%',
        height: '100%',
        display: 'block',
        pointerEvents: 'none',
        opacity: opacity < 1 ? opacity : undefined,
      }}
    >
      {strokes.map((st) => {
        const d = getStrokeSvgPath(st, 1000, 1000);
        if (!d) return null;
        return (
          <path
            key={st.id}
            d={d}
            fill={st.color}
            fillOpacity={st.opacity}
          />
        );
      })}
    </svg>
  );
}

export function ElementsOverlay({
  pageId,
  layer = 'above',
  liveDrag: liveDragProp,
  onLiveDragChange,
  onReorderElement,
  onSetElementBelowInk,
  onSetElementsLocked,
  cssWidth,
  cssHeight,
  elements,
  activeTool,
  readOnlyMode,
  editingTextId,
  selectedElementId,
  onSelectElement,
  onStartEditText,
  onStopEditText,
  onUpdateElement,
  onDeleteElement,
  onToggleTapeReveal,
  onRecropImage,
  onDuplicateElement,
  onRequestElementLink,
  onFollowPageLink,
}: ElementsOverlayProps) {
  const [checklistDraft, setChecklistDraft] = useState('');
  const [layerNode, setLayerNode] = useState<HTMLDivElement | null>(null);
  const activeNotebook = useAppStore((s) =>
    s.notebooks.find((n) => n.id === s.activeNotebookId),
  );
  const setTrackerDialog = useAppStore((s) => s.setTrackerDialog);
  const [internalLiveDrag, setInternalLiveDrag] = useState<ElementLiveDrag | null>(null);
  const liveDrag = liveDragProp !== undefined ? liveDragProp : internalLiveDrag;
  const setLiveDrag = (next: ElementLiveDrag | null) => {
    if (onLiveDragChange) onLiveDragChange(next);
    else setInternalLiveDrag(next);
  };
  const dragStateRef = useRef<{
    type: 'move' | 'resize' | 'rotate';
    elId: string;
    startX: number;
    startY: number;
    origX: number;
    origY: number;
    origW: number;
    origH: number;
    origRot: number;
    centerX: number;
    centerY: number;
    moved: boolean;
    /** Already selected before this press (a press selects the element right away) */
    wasSelected: boolean;
    lastPatch: { x?: number; y?: number; w?: number; h?: number; rotation?: number } | null;
  } | null>(null);

  /** Press on a locked object that is a tap unless it moves */
  const lockedPressRef = useRef<{ elId: string; x: number; y: number } | null>(null);

  const isElementInteractive = (el: PageElement): boolean => {
    if (readOnlyMode) {
      return el.kind === 'tape';
    }
    // Everything but the hand tool works on the page as if it were not there
    if (isLocked(el)) return activeTool === 'hand';
    if (el.id === selectedElementId || el.id === editingTextId) return true;
    if (activeTool === 'hand') return true;
    if (activeTool === 'text' && el.kind === 'text') return true;
    if (activeTool === 'image' && el.kind === 'image') return true;
    if (activeTool === 'sticker' && el.kind === 'sticker') return true;
    if (activeTool === 'tape' && el.kind === 'tape') return true;
    return false;
  };

  const startManipulation = (
    e: React.PointerEvent,
    el: PageElement,
    type: 'move' | 'resize' | 'rotate',
  ) => {
    if (isLocked(el)) {
      // Not captured or stopped, so that dragging pans the page
      lockedPressRef.current = { elId: el.id, x: e.clientX, y: e.clientY };
      return;
    }
    e.stopPropagation();
    const target = e.currentTarget as HTMLElement;
    try {
      target.setPointerCapture(e.pointerId);
    } catch {
      // Ignore synthetic events
    }
    const parentRect = target.closest('.page-frame')?.getBoundingClientRect();
    const centerX = parentRect
      ? parentRect.left + (el.x + el.w / 2) * parentRect.width
      : e.clientX;
    const centerY = parentRect
      ? parentRect.top + (el.y + el.h / 2) * parentRect.height
      : e.clientY;

    dragStateRef.current = {
      type,
      elId: el.id,
      startX: e.clientX,
      startY: e.clientY,
      origX: el.x,
      origY: el.y,
      origW: el.w,
      origH: el.h,
      origRot: el.rotation ?? 0,
      centerX,
      centerY,
      moved: false,
      wasSelected: el.id === selectedElementId,
      lastPatch: null,
    };
    setLiveDrag(null);
    onSelectElement(el.id);
  };

  const handleManipulationMove = (e: React.PointerEvent, el: PageElement) => {
    const d = dragStateRef.current;
    if (!d || d.elId !== el.id) return;
    const dxPx = e.clientX - d.startX;
    const dyPx = e.clientY - d.startY;
    if (!d.moved && Math.hypot(dxPx, dyPx) <= 3) {
      return;
    }
    d.moved = true;

    let patch: { x?: number; y?: number; w?: number; h?: number; rotation?: number };
    if (d.type === 'move') {
      const dx = dxPx / Math.max(1, cssWidth);
      const dy = dyPx / Math.max(1, cssHeight);
      patch = {
        x: Math.max(0, Math.min(1 - d.origW, d.origX + dx)),
        y: Math.max(0, Math.min(1 - d.origH, d.origY + dy)),
      };
    } else if (d.type === 'resize') {
      patch = computeResizedElementBox({
        kind: el.kind,
        origX: d.origX,
        origY: d.origY,
        origW: d.origW,
        origH: d.origH,
        origRot: d.origRot,
        dxPx,
        dyPx,
        cssWidth,
        cssHeight,
      });
    } else {
      const startAngle = Math.atan2(d.startY - d.centerY, d.startX - d.centerX);
      const currAngle = Math.atan2(e.clientY - d.centerY, e.clientX - d.centerX);
      const deg = d.origRot + ((currAngle - startAngle) * 180) / Math.PI;
      patch = { rotation: Math.round(deg) };
    }

    d.lastPatch = patch;
    setLiveDrag({ elId: el.id, patch });
  };

  const finishManipulation = (
    e: React.PointerEvent,
    el: PageElement,
    cancelled = false,
  ) => {
    if (isLocked(el)) {
      const press = lockedPressRef.current;
      lockedPressRef.current = null;
      if (cancelled || press?.elId !== el.id) return;
      if (Math.hypot(e.clientX - press.x, e.clientY - press.y) > 6) return;
      if (el.kind === 'tape') {
        onToggleTapeReveal(pageId, el.id);
        onSelectElement(el.id);
      } else {
        onSelectElement(el.id === selectedElementId ? null : el.id);
      }
      return;
    }
    const d = dragStateRef.current;
    if (!d || d.elId !== el.id) return;
    dragStateRef.current = null;
    setLiveDrag(null);
    try {
      const target = e.currentTarget as HTMLElement;
      if (target.hasPointerCapture(e.pointerId)) {
        target.releasePointerCapture(e.pointerId);
      }
    } catch {
      // Ignore synthetic events
    }

    if (d.moved && d.lastPatch) {
      onUpdateElement(pageId, el.id, d.lastPatch, true);
    } else if (!cancelled && !d.moved && el.kind === 'tape' && d.type === 'move') {
      onToggleTapeReveal(pageId, el.id);
    } else if (
      !cancelled &&
      !d.moved &&
      el.kind === 'link' &&
      d.type === 'move' &&
      activeTool === 'hand' &&
      !d.wasSelected
    ) {
      // Hand tool: tapping a link area follows it (dragging still moves it)
      onFollowPageLink?.(el.linkPageId, pageId);
    }
  };

  const commitOpacityDraft = (el: PageElement) => {
    if (!liveDrag || liveDrag.elId !== el.id || liveDrag.patch.opacity === undefined) return;
    const next = clampElementOpacity(liveDrag.patch.opacity);
    setLiveDrag(null);
    if (Math.abs(next - getElementOpacity(el)) > 0.001) {
      onUpdateElement(pageId, el.id, { opacity: next }, true);
    }
  };

  /** The object's toolbar, beside its box: it must not turn with the object */
  const inDock = (el: PageElement, bar: ReactNode) => {
    if (!layerNode) return null;
    const live = liveDrag?.elId === el.id ? liveDrag.patch : null;
    const box = rotatedBounds(
      {
        x: (live?.x ?? el.x) * cssWidth,
        y: (live?.y ?? el.y) * cssHeight,
        w: (live?.w ?? el.w) * cssWidth,
        h: (live?.h ?? el.h) * cssHeight,
      },
      live?.rotation ?? el.rotation,
    );
    const hasRotateHandle = (el.kind === 'image' || el.kind === 'sticker') && !isLocked(el);
    return createPortal(
      <SelectionBarDock
        box={box}
        origin={{ left: 0, top: 0 }}
        pageWidth={cssWidth}
        pageHeight={cssHeight}
        gapAbove={hasRotateHandle ? undefined : 14}
        gapBelow={hasRotateHandle ? 34 : undefined}
        maxWidth={520}
      >
        {bar}
      </SelectionBarDock>,
      layerNode,
    );
  };

  const renderUnlockBar = (el: PageElement) => inDock(el,
    <div
      className="element-floating-bar"
      onPointerDown={(e) => e.stopPropagation()}
      onClick={(e) => e.stopPropagation()}
    >
      <button
        type="button"
        className="el-bar-btn"
        onClick={() => onSetElementsLocked?.(pageId, [el.id], false)}
        title="잠금 해제"
        aria-label="잠금 해제"
      >
        <LockOpen size={13} /> 잠금 해제
      </button>
    </div>,
  );

  /** Opacity slider + "under/over handwriting" toggle + forward/backward. */
  const renderLayerControls = (el: PageElement) => {
    const below = isBelowInk(el);
    const draftOpacity =
      liveDrag && liveDrag.elId === el.id && liveDrag.patch.opacity !== undefined
        ? liveDrag.patch.opacity
        : getElementOpacity(el);
    const pct = Math.round(draftOpacity * 100);
    return (
      <>
        {onRequestElementLink && (
          <button
            type="button"
            className={`el-bar-btn el-link-btn ${el.linkPageId ? 'is-active' : ''}`}
            onClick={() => onRequestElementLink(pageId, el.id)}
            title={el.linkPageId ? '연결된 페이지 바꾸기/해제' : '다른 페이지로 가는 링크 연결'}
            aria-label={el.linkPageId ? '링크 바꾸기' : '링크 연결'}
          >
            <Link2 size={13} />
          </button>
        )}
        {onSetElementsLocked && canLock(el) && (
          <button
            type="button"
            className="el-bar-btn"
            onClick={() => onSetElementsLocked(pageId, [el.id], true)}
            title="잠그기 (움직이지 않게 고정)"
            aria-label="잠그기"
          >
            <Lock size={13} />
          </button>
        )}
        <span className="el-bar-sep" />
        <label className="el-opacity-control" title="투명도">
          <Blend size={14} aria-hidden />
          <input
            type="range"
            className="el-opacity-range"
            min={10}
            max={100}
            step={5}
            value={pct}
            aria-label="투명도"
            onPointerDown={(e) => e.stopPropagation()}
            onChange={(e) => {
              const v = clampElementOpacity(Number(e.target.value) / 100);
              setLiveDrag({ elId: el.id, patch: { opacity: v } });
            }}
            onPointerUp={() => commitOpacityDraft(el)}
            onKeyUp={() => commitOpacityDraft(el)}
            onBlur={() => commitOpacityDraft(el)}
          />
          <span className="el-opacity-value">{pct}%</span>
        </label>
        {onSetElementBelowInk && (
          <button
            type="button"
            className={`el-bar-btn el-layer-toggle ${below ? 'is-active' : ''}`}
            onClick={() => onSetElementBelowInk(pageId, el.id, !below)}
            title={below ? '필기 위로 올리기 (객체가 필기를 덮음)' : '필기 아래로 보내기 (위에 펜으로 쓰기)'}
            aria-label={below ? '필기 위로 올리기' : '필기 아래로 보내기'}
            aria-pressed={below}
          >
            <Layers size={13} /> {below ? '필기 아래' : '필기 위'}
          </button>
        )}
        {onReorderElement && (
          <>
            <button
              type="button"
              className="el-bar-btn"
              disabled={!canMoveElement(elements, el.id, 'forward')}
              onClick={() => onReorderElement(pageId, el.id, 'forward')}
              title="앞으로 가져오기"
              aria-label="앞으로 가져오기"
            >
              <ArrowUp size={13} />
            </button>
            <button
              type="button"
              className="el-bar-btn"
              disabled={!canMoveElement(elements, el.id, 'backward')}
              onClick={() => onReorderElement(pageId, el.id, 'backward')}
              title="뒤로 보내기"
              aria-label="뒤로 보내기"
            >
              <ArrowDown size={13} />
            </button>
          </>
        )}
      </>
    );
  };

  const renderTextFormatBar = (el: TextElement) => {
    return inDock(
      el,
      <div
        className="element-floating-bar"
        onMouseDown={(e) => {
          if ((e.target as HTMLElement).tagName !== 'SELECT') {
            e.preventDefault();
          }
        }}
        onPointerDown={(e) => e.stopPropagation()}
        onClick={(e) => e.stopPropagation()}
      >
        <button
          type="button"
          className={`el-bar-btn ${el.mode === 'text' ? 'is-active' : ''}`}
          onClick={() => onUpdateElement(pageId, el.id, { mode: 'text' }, true)}
          title="일반 텍스트"
        >
          <Type size={13} />
        </button>
        <button
          type="button"
          className={`el-bar-btn ${el.mode === 'checklist' ? 'is-active' : ''}`}
          onClick={() => {
            const items =
              el.checklist.length > 0
                ? el.checklist
                : (el.text || '할 일 항목')
                    .split(/\r?\n/)
                    .filter(Boolean)
                    .map((line) => ({ id: createId('chk'), text: line, checked: false }));
            onUpdateElement(pageId, el.id, { mode: 'checklist', checklist: items }, true);
          }}
          title="체크리스트"
        >
          <ListTodo size={13} />
        </button>

        <span className="el-bar-sep" />

        <select
          className="el-bar-select"
          value={el.fontFamily}
          onChange={(e) =>
            onUpdateElement(pageId, el.id, { fontFamily: e.target.value as TextFontFamily }, true)
          }
          aria-label="글꼴"
        >
          <option value="sans">고딕</option>
          <option value="serif">명조</option>
          <option value="mono">고정폭</option>
        </select>

        <button
          type="button"
          className="el-bar-btn"
          disabled={el.fontSize <= MIN_TEXT_SIZE}
          onClick={() => onUpdateElement(pageId, el.id, { fontSize: stepTextSize(el.fontSize, -1) }, true)}
          title="글자 작게"
        >
          A-
        </button>
        <span className="el-font-size">{Math.round(el.fontSize)}</span>
        <button
          type="button"
          className="el-bar-btn"
          disabled={el.fontSize >= MAX_TEXT_SIZE}
          onClick={() => onUpdateElement(pageId, el.id, { fontSize: stepTextSize(el.fontSize, 1) }, true)}
          title="글자 크게"
        >
          A+
        </button>

        <button
          type="button"
          className={`el-bar-btn ${el.bold ? 'is-active' : ''}`}
          onClick={() => onUpdateElement(pageId, el.id, { bold: !el.bold }, true)}
          title="굵게"
        >
          <strong>B</strong>
        </button>
        <button
          type="button"
          className={`el-bar-btn ${el.italic ? 'is-active' : ''}`}
          onClick={() => onUpdateElement(pageId, el.id, { italic: !el.italic }, true)}
          title="기울임"
        >
          <em>I</em>
        </button>

        <button
          type="button"
          className="el-bar-btn"
          onClick={() => {
            const order: ('left' | 'center' | 'right')[] = ['left', 'center', 'right'];
            const next = order[(order.indexOf(el.align) + 1) % order.length];
            onUpdateElement(pageId, el.id, { align: next }, true);
          }}
          title="정렬"
        >
          {el.align === 'center' ? (
            <AlignCenter size={13} />
          ) : el.align === 'right' ? (
            <AlignRight size={13} />
          ) : (
            <AlignLeft size={13} />
          )}
        </button>

        <span className="el-bar-sep" />

        {PEN_SWATCHES.slice(0, 4).map((c) => (
          <button
            key={c}
            type="button"
            className={`el-color-dot ${el.color === c ? 'is-active' : ''}`}
            style={{ backgroundColor: c }}
            onClick={() => onUpdateElement(pageId, el.id, { color: c }, true)}
            aria-label={`글자 색상 ${c}`}
          />
        ))}

        {TEXT_BG_SWATCHES.slice(0, 4).map((bg) => (
          <button
            key={bg}
            type="button"
            className={`el-color-dot ${el.backgroundColor === bg ? 'is-active' : ''}`}
            style={{
              backgroundColor: bg === 'transparent' ? '#ffffff' : bg,
              backgroundImage:
                bg === 'transparent'
                  ? 'linear-gradient(45deg, transparent 42%, #dc2626 45%, #dc2626 55%, transparent 58%)'
                  : undefined,
            }}
            onClick={() => onUpdateElement(pageId, el.id, { backgroundColor: bg }, true)}
            aria-label={`배경색 ${bg}`}
            title={bg === 'transparent' ? '투명 배경' : '배경색'}
          />
        ))}

        {renderLayerControls(el)}

        <button
          type="button"
          className="el-bar-btn is-danger"
          onClick={() => onDeleteElement(pageId, el.id)}
          title="텍스트 상자 삭제"
        >
          <Trash2 size={13} />
        </button>
      </div>,
    );
  };

  if (elements.length === 0) return null;

  const visualOnly = layer === 'below';
  const layerElements = elements.filter((el) => {
    const below = isBelowInk(el);
    const editingThis = !readOnlyMode && el.id === editingTextId;
    if (visualOnly) return below && !editingThis;
    // Below-ink elements only get an (invisible) interactive frame here when they need input
    const unlockBar = isLocked(el) && !readOnlyMode && el.id === selectedElementId;
    return !below || editingThis || unlockBar || isElementInteractive(el);
  });
  if (layerElements.length === 0) return null;

  return (
    <div
      ref={visualOnly ? undefined : setLayerNode}
      className={`page-elements-layer ${visualOnly ? 'is-below-ink' : 'is-above-ink'}`}
      data-layer={layer}
    >
      {layerElements.map((el) => {
        const locked = isLocked(el);
        const isEditing = !readOnlyMode && !locked && el.id === editingTextId;
        const isGhost = !visualOnly && isBelowInk(el) && !isEditing;
        const interactive = !visualOnly && isElementInteractive(el);
        const isSelected =
          !visualOnly && !readOnlyMode && (el.id === selectedElementId || el.id === editingTextId);

        const activePatch = liveDrag && liveDrag.elId === el.id ? liveDrag.patch : null;
        const effX = activePatch?.x ?? el.x;
        const effY = activePatch?.y ?? el.y;
        const effW = activePatch?.w ?? el.w;
        const effH = activePatch?.h ?? el.h;
        const effRot = activePatch?.rotation ?? el.rotation;
        const effOpacity =
          activePatch?.opacity !== undefined
            ? clampElementOpacity(activePatch.opacity)
            : getElementOpacity(el);
        const ghostClass = `${isGhost ? 'is-ghost' : ''} ${locked ? 'is-locked' : ''}`;

        const baseStyle: React.CSSProperties = {
          left: `${effX * 100}%`,
          top: `${effY * 100}%`,
          width: `${effW * 100}%`,
          height: `${effH * 100}%`,
          transform: effRot ? `rotate(${effRot}deg)` : undefined,
          pointerEvents: interactive ? 'auto' : 'none',
        };
        const inPage = {
          w: Math.round(effW * PAGE_UNITS),
          h: Math.round((effH * PAGE_UNITS * cssHeight) / Math.max(1, cssWidth)),
          pageWidth: cssWidth,
        };

        if (el.kind === 'tape') {
          return (
            <div
              key={el.id}
              data-element-id={el.id}
              className={`page-el-box page-el-tape ${el.revealed ? 'is-revealed' : ''} ${
                isSelected ? 'is-selected' : ''
              } ${ghostClass}`}
              style={baseStyle}
              onPointerDown={(e) => {
                if (readOnlyMode) {
                  e.stopPropagation();
                  onToggleTapeReveal(pageId, el.id);
                  return;
                }
                startManipulation(e, el, 'move');
              }}
              onPointerMove={(e) => {
                if (!readOnlyMode) handleManipulationMove(e, el);
              }}
              onPointerUp={(e) => {
                if (!readOnlyMode) finishManipulation(e, el, false);
              }}
              onPointerCancel={(e) => {
                if (!readOnlyMode) finishManipulation(e, el, true);
              }}
              onLostPointerCapture={(e) => {
                if (!readOnlyMode) finishManipulation(e, el, false);
              }}
              title={el.revealed ? '탭하여 다시 가리기' : '탭하여 내용 보기'}
            >
              {!isGhost && (
                <span
                  className="page-el-tape-fill"
                  style={{
                    ...getTapeStyleVars(el.pattern, el.color),
                    opacity: (el.revealed ? 0.22 : 1) * effOpacity,
                  }}
                />
              )}
              {!isGhost && (
                <PageScaled {...inPage} className="page-el-tape-sign">
                  <span className="tape-status-badge">{el.revealed ? <Eye size={15} /> : <EyeOff size={15} />}</span>
                </PageScaled>
              )}

              {isSelected && locked && renderUnlockBar(el)}
              {isSelected && !locked && (
                <>
                  {inDock(
                    el,
                    <div
                      className="element-floating-bar"
                      onPointerDown={(e) => e.stopPropagation()}
                    >
                      <button
                        type="button"
                        className="el-bar-btn"
                        onClick={() => onToggleTapeReveal(pageId, el.id)}
                        title={el.revealed ? '가리기' : '내용 보기'}
                      >
                        {el.revealed ? <EyeOff size={13} /> : <Eye size={13} />}
                      </button>
                      <button
                        type="button"
                        className="el-bar-btn"
                        onClick={() => onDuplicateElement(pageId, el)}
                        title="테이프 복제"
                        aria-label="테이프 복제"
                      >
                        <Copy size={13} />
                      </button>
                      {renderLayerControls(el)}
                      <button
                        type="button"
                        className="el-bar-btn is-danger"
                        onClick={() => onDeleteElement(pageId, el.id)}
                        title="테이프 삭제"
                      >
                        <Trash2 size={13} />
                      </button>
                    </div>,
                  )}
                  <button
                    type="button"
                    className="el-handle-resize"
                    onPointerDown={(e) => startManipulation(e, el, 'resize')}
                    onPointerMove={(e) => handleManipulationMove(e, el)}
                    onPointerUp={(e) => finishManipulation(e, el, false)}
                    onPointerCancel={(e) => finishManipulation(e, el, true)}
                    onLostPointerCapture={(e) => finishManipulation(e, el, false)}
                    aria-label="크기 조절"
                  />
                </>
              )}
            </div>
          );
        }

        if (el.kind === 'image' || el.kind === 'sticker') {
          return (
            <div
              key={el.id}
              data-element-id={el.id}
              className={`page-el-box ${isSelected ? 'is-selected' : ''} ${ghostClass}`}
              style={baseStyle}
              onPointerDown={(e) => startManipulation(e, el, 'move')}
              onPointerMove={(e) => handleManipulationMove(e, el)}
              onPointerUp={(e) => finishManipulation(e, el, false)}
              onPointerCancel={(e) => finishManipulation(e, el, true)}
              onLostPointerCapture={(e) => finishManipulation(e, el, false)}
            >
              {isGhost ? null : (el.kind === 'image' ||
                (el.kind === 'sticker' && el.stickerKind === 'image')) &&
              !el.dataUrl ? (
                <PageScaled {...inPage}>
                  <div className="page-el-missing" role="img" aria-label="이미지 불러오는 중">
                    이미지 동기화 대기 중
                  </div>
                </PageScaled>
              ) : el.kind === 'image' ? (
                <img
                  src={el.dataUrl}
                  alt="삽입된 이미지"
                  className="page-el-media"
                  style={effOpacity < 1 ? { opacity: effOpacity } : undefined}
                  draggable={false}
                />
              ) : el.stickerKind === 'image' && el.dataUrl ? (
                <img
                  src={el.dataUrl}
                  alt="스티커"
                  className="page-el-media"
                  style={effOpacity < 1 ? { opacity: effOpacity } : undefined}
                  draggable={false}
                />
              ) : (
                <VectorStickerSvg sticker={el} opacity={effOpacity} />
              )}

              {isSelected && locked && renderUnlockBar(el)}
              {isSelected && !locked && (
                <>
                  {inDock(
                    el,
                    <div
                      className="element-floating-bar"
                      onPointerDown={(e) => e.stopPropagation()}
                    >
                      {el.kind === 'image' && el.dataUrl && (
                        <button
                          type="button"
                          className="el-bar-btn"
                          onClick={() => onRecropImage(pageId, el.id, el.dataUrl)}
                          title="이미지 자르기"
                        >
                          <Crop size={13} /> 자르기
                        </button>
                      )}
                      <button
                        type="button"
                        className="el-bar-btn"
                        onClick={() => onDuplicateElement(pageId, el)}
                        title="복제"
                      >
                        <Copy size={13} />
                      </button>
                      {renderLayerControls(el)}
                      <button
                        type="button"
                        className="el-bar-btn is-danger"
                        onClick={() => onDeleteElement(pageId, el.id)}
                        title="삭제"
                      >
                        <Trash2 size={13} />
                      </button>
                    </div>,
                  )}
                  <button
                    type="button"
                    // From the stored box: it keeps its side while it is dragged
                    className={`el-handle-rotate ${
                      rotateHandleBelow(
                        { x: el.x * cssWidth, y: el.y * cssHeight, w: el.w * cssWidth, h: el.h * cssHeight },
                        el.rotation,
                        { width: cssWidth, height: cssHeight },
                      )
                        ? 'is-below'
                        : ''
                    }`}
                    onPointerDown={(e) => startManipulation(e, el, 'rotate')}
                    onPointerMove={(e) => handleManipulationMove(e, el)}
                    onPointerUp={(e) => finishManipulation(e, el, false)}
                    onPointerCancel={(e) => finishManipulation(e, el, true)}
                    onLostPointerCapture={(e) => finishManipulation(e, el, false)}
                    aria-label="회전"
                  >
                    <RotateCw size={11} />
                  </button>
                  <button
                    type="button"
                    className="el-handle-resize"
                    onPointerDown={(e) => startManipulation(e, el, 'resize')}
                    onPointerMove={(e) => handleManipulationMove(e, el)}
                    onPointerUp={(e) => finishManipulation(e, el, false)}
                    onPointerCancel={(e) => finishManipulation(e, el, true)}
                    onLostPointerCapture={(e) => finishManipulation(e, el, false)}
                    aria-label="크기 조절"
                  />
                </>
              )}
            </div>
          );
        }

        if (el.kind === 'link') {
          return (
            <div
              key={el.id}
              data-element-id={el.id}
              className={`page-el-box page-el-linkarea ${isSelected ? 'is-selected' : ''}`}
              style={baseStyle}
              onPointerDown={(e) => startManipulation(e, el, 'move')}
              onPointerMove={(e) => handleManipulationMove(e, el)}
              onPointerUp={(e) => finishManipulation(e, el, false)}
              onPointerCancel={(e) => finishManipulation(e, el, true)}
              onLostPointerCapture={(e) => finishManipulation(e, el, false)}
            >
              {isSelected && (
                <>
                  {inDock(
                    el,
                    <div
                      className="element-floating-bar"
                      onPointerDown={(e) => e.stopPropagation()}
                    >
                      {onFollowPageLink && (
                        <button
                          type="button"
                          className="el-bar-btn"
                          id="btn-linkarea-follow"
                          onClick={() => onFollowPageLink(el.linkPageId, pageId)}
                          title="연결된 페이지로 이동"
                        >
                          <Link2 size={13} /> 이동
                        </button>
                      )}
                      {onRequestElementLink && (
                        <button
                          type="button"
                          className="el-bar-btn"
                          onClick={() => onRequestElementLink(pageId, el.id)}
                          title="연결할 페이지 바꾸기"
                        >
                          바꾸기
                        </button>
                      )}
                      <button
                        type="button"
                        className="el-bar-btn is-danger"
                        onClick={() => onDeleteElement(pageId, el.id)}
                        title="링크 영역 삭제"
                        aria-label="링크 영역 삭제"
                      >
                        <Trash2 size={13} />
                      </button>
                    </div>,
                  )}
                  <button
                    type="button"
                    className="el-handle-resize"
                    onPointerDown={(e) => startManipulation(e, el, 'resize')}
                    onPointerMove={(e) => handleManipulationMove(e, el)}
                    onPointerUp={(e) => finishManipulation(e, el, false)}
                    onPointerCancel={(e) => finishManipulation(e, el, true)}
                    onLostPointerCapture={(e) => finishManipulation(e, el, false)}
                    aria-label="크기 조절"
                  />
                </>
              )}
            </div>
          );
        }

        if (el.kind === 'tracker') {
          return (
            <div
              key={el.id}
              data-element-id={el.id}
              className={`page-el-box page-el-tracker ${isSelected ? 'is-selected' : ''} ${ghostClass}`}
              style={{ ...baseStyle, opacity: effOpacity < 1 ? effOpacity : undefined }}
              onPointerDown={(e) => startManipulation(e, el, 'move')}
              onPointerMove={(e) => handleManipulationMove(e, el)}
              onPointerUp={(e) => finishManipulation(e, el, false)}
              onPointerCancel={(e) => finishManipulation(e, el, true)}
              onLostPointerCapture={(e) => finishManipulation(e, el, false)}
            >
              {!isGhost && activeNotebook && (
                <PageScaled {...inPage}>
                  <TrackerBlock
                    el={el}
                    pageId={pageId}
                    notebook={activeNotebook}
                    width={inPage.w}
                    height={inPage.h}
                    readOnly={readOnlyMode}
                    onSetDate={(dateKey) => onUpdateElement(pageId, el.id, { dateKey }, true)}
                  />
                </PageScaled>
              )}
              {isSelected && (
                <>
                  {inDock(
                    el,
                    <div
                      className="element-floating-bar"
                      onPointerDown={(e) => e.stopPropagation()}
                    >
                      <button
                        type="button"
                        className="el-bar-btn"
                        id="btn-tracker-habits"
                        onClick={() => setTrackerDialog('habits')}
                        title="습관 목록 편집"
                      >
                        <ListTodo size={13} /> 습관
                      </button>
                      {el.trackerType === 'today' || el.trackerType === 'habit-week' ? (
                        <input
                          type="date"
                          className="el-bar-select"
                          aria-label="기록 날짜"
                          title="비워 두면 페이지에 연결된 날짜를 따라요"
                          value={el.dateKey ?? ''}
                          onChange={(e) =>
                            onUpdateElement(
                              pageId,
                              el.id,
                              { dateKey: e.target.value || undefined },
                              true,
                            )
                          }
                        />
                      ) : (
                        <input
                          type="month"
                          className="el-bar-select"
                          aria-label="표시할 달"
                          title="비워 두면 페이지에 연결된 날짜의 달을 따라요"
                          value={el.month ?? ''}
                          onChange={(e) =>
                            onUpdateElement(pageId, el.id, { month: e.target.value || undefined }, true)
                          }
                        />
                      )}
                      <button
                        type="button"
                        className="el-bar-btn"
                        onClick={() => onDuplicateElement(pageId, el)}
                        title="블록 복제"
                        aria-label="블록 복제"
                      >
                        <Copy size={13} />
                      </button>
                      <button
                        type="button"
                        className="el-bar-btn is-danger"
                        onClick={() => onDeleteElement(pageId, el.id)}
                        title="블록 삭제 (기록은 남아요)"
                        aria-label="블록 삭제"
                      >
                        <Trash2 size={13} />
                      </button>
                    </div>,
                  )}
                  <button
                    type="button"
                    className="el-handle-resize"
                    onPointerDown={(e) => startManipulation(e, el, 'resize')}
                    onPointerMove={(e) => handleManipulationMove(e, el)}
                    onPointerUp={(e) => finishManipulation(e, el, false)}
                    onPointerCancel={(e) => finishManipulation(e, el, true)}
                    onLostPointerCapture={(e) => finishManipulation(e, el, false)}
                    aria-label="크기 조절"
                  />
                </>
              )}
            </div>
          );
        }

        // TextElement (Text or Checklist)
        return (
          <div
            key={el.id}
            data-element-id={el.id}
            className={`page-el-box page-el-text ${isSelected ? 'is-selected' : ''} ${ghostClass}`}
            style={{
              ...baseStyle,
              // Background lives in .page-el-text-bg so opacity never fades the toolbar/handles
              backgroundColor: 'transparent',
              ['--el-content-opacity' as string]: effOpacity < 1 ? String(effOpacity) : undefined,
            }}
            onPointerDown={locked ? (e) => startManipulation(e, el, 'move') : undefined}
            onPointerUp={locked ? (e) => finishManipulation(e, el, false) : undefined}
            onPointerCancel={locked ? (e) => finishManipulation(e, el, true) : undefined}
            onClick={(e) => {
              if (!interactive || locked) return;
              e.stopPropagation();
              onSelectElement(el.id);
              onStartEditText(el.id);
            }}
          >
            {!isGhost && el.backgroundColor && el.backgroundColor !== 'transparent' && (
              <span
                className="page-el-text-bg"
                style={{
                  backgroundColor: el.backgroundColor,
                  opacity: effOpacity < 1 ? effOpacity : undefined,
                }}
              />
            )}
            {isSelected && locked && renderUnlockBar(el)}
            {isSelected && !locked && (
              <>
                {renderTextFormatBar(el)}
                <button
                  type="button"
                  className="el-handle-move"
                  onPointerDown={(e) => startManipulation(e, el, 'move')}
                  onPointerMove={(e) => handleManipulationMove(e, el)}
                  onPointerUp={(e) => finishManipulation(e, el, false)}
                  onPointerCancel={(e) => finishManipulation(e, el, true)}
                  onLostPointerCapture={(e) => finishManipulation(e, el, false)}
                  title="드래그하여 이동"
                  aria-label="텍스트 상자 이동"
                >
                  <Move size={11} />
                </button>
                <button
                  type="button"
                  className="el-handle-resize"
                  onPointerDown={(e) => startManipulation(e, el, 'resize')}
                  onPointerMove={(e) => handleManipulationMove(e, el)}
                  onPointerUp={(e) => finishManipulation(e, el, false)}
                  onPointerCancel={(e) => finishManipulation(e, el, true)}
                  onLostPointerCapture={(e) => finishManipulation(e, el, false)}
                  aria-label="텍스트 상자 크기 조절"
                />
              </>
            )}

            <PageScaled
              {...inPage}
              style={{
                color: el.color,
                fontFamily: getFontFamilyCss(el.fontFamily),
                fontSize: el.fontSize,
                fontWeight: el.bold ? 700 : 450,
                fontStyle: el.italic ? 'italic' : 'normal',
                textAlign: el.align,
              }}
            >
            {el.mode === 'checklist' ? (
              <div
                className="el-checklist"
                onClick={(e) => e.stopPropagation()}
                onPointerDown={locked ? undefined : (e) => e.stopPropagation()}
              >
                {el.checklist.map((item) => (
                  <div key={item.id} className="el-checklist-row">
                    <button
                      type="button"
                      className="el-checklist-toggle"
                      onPointerDown={(e) => e.stopPropagation()}
                      onClick={() => {
                        const next = el.checklist.map((c) =>
                          c.id === item.id ? { ...c, checked: !c.checked } : c,
                        );
                        onUpdateElement(pageId, el.id, { checklist: next }, true);
                      }}
                      aria-label="체크 토글"
                    >
                      <CheckSquare
                        size={Math.round(el.fontSize * 0.95 * 10) / 10}
                        color={item.checked ? '#0f766e' : el.color}
                      />
                    </button>
                    {isEditing ? (
                      <input
                        className={`el-checklist-input ${item.checked ? 'is-checked' : ''}`}
                        value={item.text}
                        onChange={(e) => {
                          const next = el.checklist.map((c) =>
                            c.id === item.id ? { ...c, text: e.target.value } : c,
                          );
                          onUpdateElement(pageId, el.id, { checklist: next }, false);
                        }}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter') {
                            e.preventDefault();
                            const next = [
                              ...el.checklist,
                              { id: createId('chk'), text: '', checked: false },
                            ];
                            onUpdateElement(pageId, el.id, { checklist: next }, true);
                          } else if (e.key === 'Backspace' && item.text === '' && el.checklist.length > 1) {
                            e.preventDefault();
                            const next = el.checklist.filter((c) => c.id !== item.id);
                            onUpdateElement(pageId, el.id, { checklist: next }, true);
                          }
                        }}
                      />
                    ) : (
                      <span
                        className={`el-checklist-label ${item.checked ? 'is-checked' : ''}`}
                      >
                        {item.text || '빈 항목'}
                      </span>
                    )}
                  </div>
                ))}

                {isEditing && (
                  <div className="el-checklist-add">
                    <input
                      className="el-checklist-input"
                      placeholder="+ 할 일 추가 (Enter)"
                      value={checklistDraft}
                      onChange={(e) => setChecklistDraft(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter' && checklistDraft.trim()) {
                          e.preventDefault();
                          const next = [
                            ...el.checklist,
                            { id: createId('chk'), text: checklistDraft.trim(), checked: false },
                          ];
                          setChecklistDraft('');
                          onUpdateElement(pageId, el.id, { checklist: next }, true);
                        }
                      }}
                    />
                  </div>
                )}
              </div>
            ) : isEditing ? (
              <textarea
                className="el-textarea"
                autoFocus
                value={el.text}
                placeholder="텍스트를 입력하세요..."
                style={{ textAlign: el.align }}
                onPointerDown={(e) => e.stopPropagation()}
                onChange={(e) =>
                  onUpdateElement(pageId, el.id, { text: e.target.value }, false)
                }
                onBlur={() => {
                  onStopEditText();
                }}
              />
            ) : (
              <div className="el-text-display">
                {el.text || '텍스트를 입력하세요...'}
              </div>
            )}
            </PageScaled>
          </div>
        );
      })}
    </div>
  );
}
