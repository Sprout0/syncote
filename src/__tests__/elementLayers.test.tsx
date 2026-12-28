import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { PDFPage } from 'pdf-lib';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ElementsOverlay } from '../components/editor/ElementsOverlay.tsx';
import { PageCanvas } from '../components/editor/PageCanvas.tsx';
import { DEFAULT_SETTINGS } from '../db/defaults.ts';
import {
  canMoveElement,
  clampElementOpacity,
  getElementOpacity,
  moveElementInStack,
  moveElementsToEdge,
  normalizeElementOrder,
  setElementBelowInk,
  setElementsBelowInk,
  setElementsOpacity,
} from '../engine/elementOrder.ts';
import { computeStrokeBBox } from '../engine/inkRenderer.ts';
import { findHitElementAtPoint } from '../engine/lasso.ts';
import { exportNotebookToPdf } from '../engine/pdfExport.ts';
import { useAppStore } from '../store/useAppStore.ts';
import {
  SYNCOTE_SCHEMA_VERSION,
  type ImageElement,
  type MaskingTapeElement,
  type NotebookMeta,
  type PageData,
  type PageElement,
  type PageRef,
  type StickerElement,
  type Stroke,
} from '../types/schema.ts';

vi.mock('../db/storage.ts', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../db/storage.ts')>();
  return {
    ...actual,
    saveAppSettings: vi.fn().mockResolvedValue(undefined),
    savePageData: vi.fn().mockResolvedValue(undefined),
  };
});

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

function img(id: string, extra: Partial<ImageElement> = {}): ImageElement {
  return {
    id,
    kind: 'image',
    x: 0.1,
    y: 0.1,
    w: 0.3,
    h: 0.3,
    rotation: 0,
    dataUrl: 'data:image/png;base64,iVBORw0KGgo=',
    ...extra,
  };
}

function tape(id: string, color: string, extra: Partial<MaskingTapeElement> = {}): MaskingTapeElement {
  return {
    id,
    kind: 'tape',
    x: 0.2,
    y: 0.2,
    w: 0.4,
    h: 0.05,
    rotation: 0,
    color,
    pattern: 'solid',
    revealed: false,
    ...extra,
  };
}

const ids = (els: PageElement[]) => els.map((e) => `${e.id}${e.belowInk ? '(below)' : ''}`);

describe('elementOrder: unified z-stack with the handwriting layer', () => {
  const a = img('a');
  const b = img('b');
  const c = img('c', { belowInk: true });

  it('normalizes below-ink elements first while keeping relative order', () => {
    expect(ids(normalizeElementOrder([a, c, b]))).toEqual(['c(below)', 'a', 'b']);
  });

  it('moving backward from the bottom of the above group crosses under the handwriting', () => {
    const next = moveElementInStack([a, b], 'a', 'backward');
    expect(ids(next)).toEqual(['a(below)', 'b']);
    // one more step forward brings it back above the ink
    expect(ids(moveElementInStack(next, 'a', 'forward'))).toEqual(['a', 'b']);
  });

  it('forward / backward swap neighbours inside the same layer', () => {
    expect(ids(moveElementInStack([a, b], 'b', 'backward'))).toEqual(['b', 'a']);
    expect(ids(moveElementInStack([a, b], 'a', 'forward'))).toEqual(['b', 'a']);
  });

  it('front / back jump to the extremes of the whole stack', () => {
    expect(ids(moveElementInStack([c, a, b], 'c', 'front'))).toEqual(['a', 'b', 'c']);
    expect(ids(moveElementInStack([c, a, b], 'b', 'back'))).toEqual(['b(below)', 'c(below)', 'a']);
  });

  it('returns the same array when the move is impossible or the id is unknown', () => {
    const arr = [c, a, b];
    expect(moveElementInStack(arr, 'b', 'forward')).toBe(arr);
    expect(moveElementInStack(arr, 'c', 'backward')).toBe(arr);
    expect(moveElementInStack(arr, 'zzz', 'forward')).toBe(arr);
  });

  it('setElementBelowInk places the element right under / right over the ink', () => {
    const d = img('d', { belowInk: true });
    expect(ids(setElementBelowInk([d, a, b], 'b', true))).toEqual(['d(below)', 'b(below)', 'a']);
    expect(ids(setElementBelowInk([d, c, a], 'd', false))).toEqual(['c(below)', 'd', 'a']);
    // the flag is removed (not set to false) when coming back above
    const back = setElementBelowInk([d], 'd', false)[0];
    expect('belowInk' in back).toBe(false);
  });

  it('canMoveElement reflects the stack edges (ink layer counts as a slot)', () => {
    expect(canMoveElement([a], 'a', 'backward')).toBe(true);
    expect(canMoveElement([a], 'a', 'forward')).toBe(false);
    expect(canMoveElement([c], 'c', 'backward')).toBe(false);
    expect(canMoveElement([c], 'c', 'forward')).toBe(true);
  });

  it('opacity helpers default to 1 and clamp to [0.1, 1]', () => {
    expect(getElementOpacity(a)).toBe(1);
    expect(getElementOpacity(img('x', { opacity: 0.456 }))).toBe(0.46);
    expect(clampElementOpacity(0)).toBe(0.1);
    expect(clampElementOpacity(5)).toBe(1);
    expect(clampElementOpacity(Number.NaN)).toBe(1);
  });

  it('hit testing prefers above-ink elements over below-ink ones regardless of array order', () => {
    const under = img('under', { belowInk: true });
    const over = img('over');
    // deliberately non-normalized array (e.g. pasted below-ink element appended at the end)
    expect(findHitElementAtPoint([over, under], 0.2, 0.2)?.id).toBe('over');
  });
});

describe('elementOrder: lasso group operations', () => {
  const a = img('a', { belowInk: true });
  const b = img('b');
  const c = img('c');
  const d = img('d');

  it('setElementsBelowInk moves a group under / over the ink keeping relative order', () => {
    expect(ids(setElementsBelowInk([a, b, c, d], new Set(['d', 'b']), true))).toEqual([
      'a(below)',
      'b(below)',
      'd(below)',
      'c',
    ]);
    expect(ids(setElementsBelowInk([a, b], new Set(['a']), false))).toEqual(['a', 'b']);
  });

  it('moveElementsToEdge jumps to the front (above ink) or back (below ink)', () => {
    expect(ids(moveElementsToEdge([a, b, c, d], new Set(['a', 'c']), 'front'))).toEqual([
      'b',
      'd',
      'a',
      'c',
    ]);
    expect(ids(moveElementsToEdge([a, b, c, d], new Set(['c', 'd']), 'back'))).toEqual([
      'c(below)',
      'd(below)',
      'a(below)',
      'b',
    ]);
  });

  it('setElementsOpacity clamps, drops the field at 100% and keeps identity when unchanged', () => {
    const arr = [img('x', { opacity: 0.5 }), img('y')];
    const half = setElementsOpacity(arr, new Set(['y']), 0.5);
    expect(half[1].opacity).toBe(0.5);
    expect(setElementsOpacity(half, new Set(['x', 'y']), 0.5)).toBe(half);
    const full = setElementsOpacity(half, new Set(['x']), 1);
    expect('opacity' in full[0]).toBe(false);
    expect(setElementsOpacity(arr, new Set(['y']), 0.01)[1].opacity).toBe(0.1);
  });
});

describe('store: tool restore after image insert & element layer actions', () => {
  const PAGE_ID = 'pg_layers';
  const NB_ID = 'nb_layers';

  beforeEach(() => {
    useAppStore.setState({
      settings: { ...DEFAULT_SETTINGS },
      activeTool: 'fountain',
      lastPenTool: 'fountain',
      toolBeforeImage: null,
      readOnlyMode: false,
      activeNotebookId: NB_ID,
      historyByPage: {},
      pagesData: {
        [PAGE_ID]: {
          schemaVersion: SYNCOTE_SCHEMA_VERSION,
          pageId: PAGE_ID,
          notebookId: NB_ID,
          revision: 1,
          updatedAt: 1,
          strokes: [],
          elements: [img('one'), img('two')],
        },
      },
    });
  });

  it('returns to the pen that was in use before the image tool', () => {
    const s = useAppStore.getState();
    s.setActiveTool('ballpoint');
    s.setActiveTool('image');
    expect(useAppStore.getState().toolBeforeImage).toBe('ballpoint');
    useAppStore.getState().restoreToolAfterImageInsert();
    expect(useAppStore.getState().activeTool).toBe('ballpoint');
    expect(useAppStore.getState().toolBeforeImage).toBeNull();
  });

  it('returns to a non-pen tool too (e.g. eraser, highlighter)', () => {
    useAppStore.getState().setActiveTool('eraser');
    useAppStore.getState().setActiveTool('image');
    useAppStore.getState().setActiveTool('image'); // re-clicking keeps the original tool
    useAppStore.getState().restoreToolAfterImageInsert();
    expect(useAppStore.getState().activeTool).toBe('eraser');
  });

  it('falls back to the last pen and does nothing when the image tool is not active', () => {
    useAppStore.setState({ activeTool: 'image', toolBeforeImage: null, lastPenTool: 'brush' });
    useAppStore.getState().restoreToolAfterImageInsert();
    expect(useAppStore.getState().activeTool).toBe('brush');

    useAppStore.setState({ activeTool: 'lasso' });
    useAppStore.getState().restoreToolAfterImageInsert();
    expect(useAppStore.getState().activeTool).toBe('lasso');
  });

  it('reorder / below-ink actions are undoable', () => {
    useAppStore.getState().setPageElementBelowInk(PAGE_ID, 'two', true);
    let els = useAppStore.getState().pagesData[PAGE_ID].elements ?? [];
    expect(ids(els)).toEqual(['two(below)', 'one']);

    useAppStore.getState().reorderPageElement(PAGE_ID, 'one', 'backward');
    els = useAppStore.getState().pagesData[PAGE_ID].elements ?? [];
    expect(ids(els)).toEqual(['two(below)', 'one(below)']);

    useAppStore.getState().undo(PAGE_ID);
    els = useAppStore.getState().pagesData[PAGE_ID].elements ?? [];
    expect(ids(els)).toEqual(['two(below)', 'one']);

    useAppStore.getState().undo(PAGE_ID);
    els = useAppStore.getState().pagesData[PAGE_ID].elements ?? [];
    expect(ids(els)).toEqual(['one', 'two']);
  });

  it('no-op layer changes do not create history entries', () => {
    useAppStore.getState().setPageElementBelowInk(PAGE_ID, 'one', false);
    useAppStore.getState().reorderPageElement(PAGE_ID, 'two', 'forward');
    expect(useAppStore.getState().historyByPage[PAGE_ID]?.past.length ?? 0).toBe(0);
  });
});

const PAGE_REF: PageRef = {
  pageId: 'pg_layers_canvas',
  sourceType: 'template',
  template: 'blank',
  widthPt: 595.28,
  heightPt: 841.89,
  rotation: 0,
};

function renderPageCanvas(
  root: Root,
  overrides: Partial<React.ComponentProps<typeof PageCanvas>> = {},
) {
  root.render(
    <PageCanvas
      pageRef={PAGE_REF}
      pdfDoc={null}
      cssWidth={400}
      cssHeight={600}
      zoom={1}
      readOnlyMode={false}
      activeTool="fountain"
      penConfigs={DEFAULT_SETTINGS.penConfigs}
      eraserMode="stroke"
      eraserSize={24}
      highlighterOnlyEraser={false}
      straightLineHighlighter={true}
      shapeSnapEnabled={false}
      sPenButtonAction="off"
      tapeColor={DEFAULT_SETTINGS.tapeColor}
      tapePattern={DEFAULT_SETTINGS.tapePattern}
      textDefaults={DEFAULT_SETTINGS.textDefaults}
      palmRejection={true}
      isNightInverted={false}
      strokes={[]}
      elements={[]}
      lazyLoad={false}
      isCurrentPage={true}
      zoomWindowOpen={false}
      zoomBox={{ x: 0.08, y: 0.16, w: 0.34, h: 0.14 }}
      lassoSelection={null}
      editingTextId={null}
      selectedElementId={null}
      onCommitStroke={() => undefined}
      onEraseStrokes={() => undefined}
      onToggleSPenEraser={() => undefined}
      onApplyPageSnapshot={() => undefined}
      onAddElement={() => undefined}
      onUpdateElement={() => undefined}
      onDeleteElement={() => undefined}
      onToggleTapeReveal={() => undefined}
      onSelectElement={() => undefined}
      onStartEditText={() => undefined}
      onStopEditText={() => undefined}
      onRecropImage={() => undefined}
      onRequestImagePicker={() => undefined}
      onSetLassoSelection={() => undefined}
      onSetClipboard={() => undefined}
      onSaveVectorSticker={() => undefined}
      onMoveZoomBox={() => undefined}
      onShowToast={() => undefined}
      onNavigateLink={() => undefined}
      onLinkHoldStateChange={() => undefined}
      {...overrides}
    />,
  );
}

function dispatchPointer(
  target: Element,
  type: 'pointerdown' | 'pointermove' | 'pointerup',
  opts: { pointerId?: number; pointerType?: string; clientX?: number; clientY?: number; buttons?: number },
) {
  const EventCtor = typeof PointerEvent !== 'undefined' ? PointerEvent : MouseEvent;
  const ev = new EventCtor(type, {
    bubbles: true,
    cancelable: true,
    clientX: opts.clientX ?? 0,
    clientY: opts.clientY ?? 0,
  });
  Object.defineProperties(ev, {
    pointerId: { value: opts.pointerId ?? 1, configurable: true },
    pointerType: { value: opts.pointerType ?? 'pen', configurable: true },
    button: { value: 0, configurable: true },
    buttons: { value: opts.buttons ?? 1, configurable: true },
    pressure: { value: 0.5, configurable: true },
    getCoalescedEvents: { value: () => [], configurable: true },
  });
  target.dispatchEvent(ev);
}

describe('PageCanvas / ElementsOverlay layering UI', () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
    const noop = () => undefined;
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(
      () =>
        new Proxy({} as Record<string, unknown>, {
          get: (t, p) => (p in t ? t[p as string] : noop),
          set: (t, p, v) => {
            t[p as string] = v;
            return true;
          },
        }) as unknown as CanvasRenderingContext2D,
    );
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(
      () =>
        ({
          left: 0,
          top: 0,
          width: 400,
          height: 600,
          right: 400,
          bottom: 600,
          x: 0,
          y: 0,
          toJSON: () => ({}),
        }) as DOMRect,
    );
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    vi.restoreAllMocks();
  });

  it('paints below-ink elements between the page background and the ink canvases', () => {
    act(() => {
      renderPageCanvas(root, {
        elements: [img('under', { belowInk: true, opacity: 0.5 }), img('over')],
      });
    });

    const stack = container.querySelector('.page-visual-stack')!;
    const children = Array.from(stack.children);
    const belowLayer = stack.querySelector('.page-elements-layer.is-below-ink')!;
    expect(belowLayer).not.toBeNull();
    // order: bg canvas → below layer → ink canvas → live canvas
    expect(children.map((c) => c.tagName)).toEqual(['CANVAS', 'DIV', 'CANVAS', 'CANVAS']);
    expect(children[1]).toBe(belowLayer);
    expect(belowLayer.querySelector('[data-element-id="under"] img')).not.toBeNull();
    expect((belowLayer.querySelector('[data-element-id="under"] img') as HTMLElement).style.opacity).toBe('0.5');
    expect(belowLayer.querySelector('[data-element-id="over"]')).toBeNull();

    const aboveLayer = container.querySelector('.page-elements-layer.is-above-ink')!;
    expect(aboveLayer.parentElement?.classList.contains('page-frame')).toBe(true);
    expect(aboveLayer.querySelector('[data-element-id="over"]')).not.toBeNull();
    // not selected + pen tool: no interactive frame above the ink for the below-ink image
    expect(aboveLayer.querySelector('[data-element-id="under"]')).toBeNull();
  });

  it('pen strokes started over a below-ink image are committed as handwriting', () => {
    const commitSpy = vi.fn();
    act(() => {
      renderPageCanvas(root, {
        elements: [img('under', { belowInk: true, x: 0, y: 0, w: 1, h: 1 })],
        onCommitStroke: commitSpy,
      });
    });
    const live = container.querySelector('.page-layer-active')!;
    act(() => {
      dispatchPointer(live, 'pointerdown', { clientX: 100, clientY: 100 });
      dispatchPointer(live, 'pointermove', { clientX: 160, clientY: 140 });
      dispatchPointer(live, 'pointermove', { clientX: 220, clientY: 180 });
      dispatchPointer(live, 'pointerup', { clientX: 220, clientY: 180, buttons: 0 });
    });
    expect(commitSpy).toHaveBeenCalledTimes(1);
  });

  it('below-ink elements: a still pen keeps writing, finger and mouse long-press still select', () => {
    vi.useFakeTimers();
    try {
      const selectSpy = vi.fn();
      const commitSpy = vi.fn();
      const els = [img('under', { belowInk: true, x: 0, y: 0, w: 1, h: 1 })];
      act(() => {
        renderPageCanvas(root, {
          elements: els,
          onSelectElement: selectSpy,
          onCommitStroke: commitSpy,
          palmRejection: true,
        });
      });
      const live = container.querySelector('.page-layer-active')!;

      // 1. Pen held still for 600ms over the below-ink image → no selection, dot stroke committed
      act(() => {
        dispatchPointer(live, 'pointerdown', { pointerId: 1, pointerType: 'pen', clientX: 100, clientY: 100 });
      });
      act(() => {
        vi.advanceTimersByTime(600);
      });
      act(() => {
        dispatchPointer(live, 'pointerup', { pointerId: 1, pointerType: 'pen', clientX: 100, clientY: 100, buttons: 0 });
      });
      expect(selectSpy).not.toHaveBeenCalledWith('under');
      expect(commitSpy).toHaveBeenCalledTimes(1);

      // 2. Palm-rejected finger long-press → selects
      act(() => {
        dispatchPointer(live, 'pointerdown', { pointerId: 2, pointerType: 'touch', clientX: 120, clientY: 120 });
      });
      act(() => {
        vi.advanceTimersByTime(600);
      });
      act(() => {
        dispatchPointer(live, 'pointerup', { pointerId: 2, pointerType: 'touch', clientX: 120, clientY: 120, buttons: 0 });
      });
      expect(selectSpy).toHaveBeenCalledWith('under');

      // 3. Mouse long-press (PC has no finger) → selects
      selectSpy.mockClear();
      act(() => {
        dispatchPointer(live, 'pointerdown', { pointerId: 3, pointerType: 'mouse', clientX: 140, clientY: 140 });
      });
      act(() => {
        vi.advanceTimersByTime(600);
      });
      act(() => {
        dispatchPointer(live, 'pointerup', { pointerId: 3, pointerType: 'mouse', clientX: 140, clientY: 140, buttons: 0 });
      });
      expect(selectSpy).toHaveBeenCalledWith('under');
      expect(commitSpy).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it('above-ink elements are still long-press selectable with the pen', () => {
    vi.useFakeTimers();
    try {
      const selectSpy = vi.fn();
      act(() => {
        renderPageCanvas(root, {
          elements: [img('over', { x: 0, y: 0, w: 1, h: 1 })],
          onSelectElement: selectSpy,
        });
      });
      const live = container.querySelector('.page-layer-active')!;
      act(() => {
        dispatchPointer(live, 'pointerdown', { pointerId: 1, pointerType: 'pen', clientX: 100, clientY: 100 });
      });
      act(() => {
        vi.advanceTimersByTime(600);
      });
      expect(selectSpy).toHaveBeenCalledWith('over');
    } finally {
      vi.useRealTimers();
    }
  });

  it('a selected below-ink element gets an invisible interactive frame with layer controls above the ink', () => {
    const belowSpy = vi.fn();
    const reorderSpy = vi.fn();
    act(() => {
      renderPageCanvas(root, {
        elements: [img('under', { belowInk: true }), img('over')],
        selectedElementId: 'under',
        onSetElementBelowInk: belowSpy,
        onReorderElement: reorderSpy,
      });
    });
    const aboveLayer = container.querySelector('.page-elements-layer.is-above-ink')!;
    const ghost = aboveLayer.querySelector('[data-element-id="under"]')!;
    expect(ghost.classList.contains('is-ghost')).toBe(true);
    expect(ghost.querySelector('img')).toBeNull();
    // the real pixels stay in the below layer
    expect(container.querySelector('.is-below-ink [data-element-id="under"] img')).not.toBeNull();

    const toggle = aboveLayer.querySelector('.el-layer-toggle') as HTMLButtonElement;
    expect(toggle.textContent).toContain('필기 아래');
    act(() => toggle.click());
    expect(belowSpy).toHaveBeenCalledWith(PAGE_REF.pageId, 'under', false);

    const backBtn = aboveLayer.querySelector('[aria-label="뒤로 보내기"]') as HTMLButtonElement;
    const fwdBtn = aboveLayer.querySelector('[aria-label="앞으로 가져오기"]') as HTMLButtonElement;
    expect(backBtn.disabled).toBe(true); // already bottom-most
    expect(fwdBtn.disabled).toBe(false);
    act(() => fwdBtn.click());
    expect(reorderSpy).toHaveBeenCalledWith(PAGE_REF.pageId, 'under', 'forward');
  });

  it('lasso selection with elements offers layer / edge / group opacity tools', () => {
    const snapSpy = vi.fn();
    const els = [img('p1'), img('p2'), img('p3', { belowInk: true })];
    act(() => {
      renderPageCanvas(root, {
        elements: els,
        lassoSelection: {
          pageId: PAGE_REF.pageId,
          strokeIds: [],
          elementIds: ['p1', 'p2'],
          bbox: [0.1, 0.1, 0.4, 0.4],
        },
        onApplyPageSnapshot: snapSpy,
      });
    });

    const layerBtn = container.querySelector('#btn-lasso-layer') as HTMLButtonElement;
    expect(layerBtn.textContent).toContain('필기 아래로');
    act(() => layerBtn.click());
    expect(ids(snapSpy.mock.calls[0][2])).toEqual(['p3(below)', 'p1(below)', 'p2(below)']);
    expect(snapSpy.mock.calls[0][3]).toBe(true);

    act(() => (container.querySelector('#btn-lasso-back') as HTMLButtonElement).click());
    expect(ids(snapSpy.mock.calls[1][2])).toEqual(['p1(below)', 'p2(below)', 'p3(below)']);

    // group opacity: two slider moves → first pushes history, second does not
    act(() => (container.querySelector('#btn-lasso-opacity') as HTMLButtonElement).click());
    const range = container.querySelector('#lasso-opacity-range') as HTMLInputElement;
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
    act(() => {
      setter.call(range, '60');
      range.dispatchEvent(new Event('input', { bubbles: true }));
    });
    act(() => {
      setter.call(range, '50');
      range.dispatchEvent(new Event('input', { bubbles: true }));
    });
    const opacityCalls = snapSpy.mock.calls.slice(2);
    expect(opacityCalls).toHaveLength(2);
    expect(opacityCalls[0][3]).toBe(true);
    expect(opacityCalls[1][3]).toBe(false);
    expect(opacityCalls[1][2].filter((e: PageElement) => e.opacity === 0.5).map((e: PageElement) => e.id)).toEqual(['p1', 'p2']);

    // gesture end → next change pushes history again
    act(() => {
      range.dispatchEvent(new Event('pointerup', { bubbles: true }));
    });
    act(() => {
      setter.call(range, '30');
      range.dispatchEvent(new Event('input', { bubbles: true }));
    });
    expect(snapSpy.mock.calls.at(-1)?.[3]).toBe(true);
  });

  it('strokes-only lasso selection hides the element layer tools', () => {
    act(() => {
      renderPageCanvas(root, {
        elements: [img('p1')],
        lassoSelection: {
          pageId: PAGE_REF.pageId,
          strokeIds: ['s1'],
          elementIds: [],
          bbox: [0.1, 0.1, 0.4, 0.4],
        },
      });
    });
    expect(container.querySelector('#btn-lasso-layer')).toBeNull();
    expect(container.querySelector('#btn-lasso-opacity')).toBeNull();
    expect(container.querySelector('#btn-lasso-copy')).not.toBeNull();
  });

  it('opacity slider previews live and commits a single history update on release', () => {
    const updateSpy = vi.fn();
    act(() => {
      root.render(
        <ElementsOverlay
          pageId="pg_x"
          cssWidth={400}
          cssHeight={600}
          elements={[img('pic')]}
          activeTool="fountain"
          readOnlyMode={false}
          editingTextId={null}
          selectedElementId="pic"
          onSelectElement={() => undefined}
          onStartEditText={() => undefined}
          onStopEditText={() => undefined}
          onUpdateElement={updateSpy}
          onDeleteElement={() => undefined}
          onToggleTapeReveal={() => undefined}
          onRecropImage={() => undefined}
          onDuplicateElement={() => undefined}
        />,
      );
    });
    const range = container.querySelector('.el-opacity-range') as HTMLInputElement;
    expect(range.value).toBe('100');

    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
    act(() => {
      setter.call(range, '40');
      range.dispatchEvent(new Event('input', { bubbles: true }));
    });
    expect((container.querySelector('.page-el-media') as HTMLElement).style.opacity).toBe('0.4');
    expect(container.querySelector('.el-opacity-value')?.textContent).toBe('40%');
    expect(updateSpy).not.toHaveBeenCalled();

    act(() => {
      range.dispatchEvent(new Event('pointerup', { bubbles: true }));
    });
    expect(updateSpy).toHaveBeenCalledTimes(1);
    expect(updateSpy).toHaveBeenCalledWith('pg_x', 'pic', { opacity: 0.4 }, true);
  });

  it('text opacity fades background + text but never the toolbar', () => {
    const textEl: PageElement = {
      id: 'txt',
      kind: 'text',
      x: 0.1,
      y: 0.1,
      w: 0.4,
      h: 0.1,
      rotation: 0,
      mode: 'text',
      text: '안녕',
      checklist: [],
      fontFamily: 'sans',
      fontSize: 16,
      color: '#111111',
      backgroundColor: '#fff3a3',
      bold: false,
      italic: false,
      align: 'left',
      opacity: 0.3,
    };
    act(() => {
      root.render(
        <ElementsOverlay
          pageId="pg_x"
          cssWidth={400}
          cssHeight={600}
          elements={[textEl]}
          activeTool="fountain"
          readOnlyMode={false}
          editingTextId={null}
          selectedElementId="txt"
          onSelectElement={() => undefined}
          onStartEditText={() => undefined}
          onStopEditText={() => undefined}
          onUpdateElement={() => undefined}
          onDeleteElement={() => undefined}
          onToggleTapeReveal={() => undefined}
          onRecropImage={() => undefined}
          onDuplicateElement={() => undefined}
        />,
      );
    });
    const box = container.querySelector('[data-element-id="txt"]') as HTMLElement;
    expect(box.style.backgroundColor).toBe('transparent');
    expect(box.style.opacity).toBe('');
    expect(box.style.getPropertyValue('--el-content-opacity')).toBe('0.3');
    const bg = box.querySelector('.page-el-text-bg') as HTMLElement;
    expect(bg.style.opacity).toBe('0.3');
    // text toolbar now has the opacity slider too
    expect((container.querySelector('.el-opacity-range') as HTMLInputElement).value).toBe('30');
  });

  it('masking tape opacity multiplies with the revealed state on its fill', () => {
    act(() => {
      root.render(
        <ElementsOverlay
          pageId="pg_x"
          cssWidth={400}
          cssHeight={600}
          elements={[tape('t1', '#ff0000', { opacity: 0.5, revealed: true })]}
          activeTool="fountain"
          readOnlyMode={false}
          editingTextId={null}
          selectedElementId={null}
          onSelectElement={() => undefined}
          onStartEditText={() => undefined}
          onStopEditText={() => undefined}
          onUpdateElement={() => undefined}
          onDeleteElement={() => undefined}
          onToggleTapeReveal={() => undefined}
          onRecropImage={() => undefined}
          onDuplicateElement={() => undefined}
        />,
      );
    });
    const fill = container.querySelector('.page-el-tape-fill') as HTMLElement;
    expect(Number(fill.style.opacity)).toBeCloseTo(0.11, 5);
  });

  it('shows sync placeholder for an unhydrated image sticker instead of empty SVG', () => {
    const missingSticker: StickerElement = {
      id: 'stk_pending',
      kind: 'sticker',
      x: 0.1,
      y: 0.1,
      w: 0.2,
      h: 0.2,
      rotation: 0,
      stickerKind: 'image',
      assetId: 'as_pending',
      dataUrl: '',
    };
    act(() => {
      root.render(
        <ElementsOverlay
          pageId="pg_x"
          cssWidth={400}
          cssHeight={600}
          elements={[missingSticker]}
          activeTool="fountain"
          readOnlyMode={false}
          editingTextId={null}
          selectedElementId={null}
          onSelectElement={() => undefined}
          onStartEditText={() => undefined}
          onStopEditText={() => undefined}
          onUpdateElement={() => undefined}
          onDeleteElement={() => undefined}
          onToggleTapeReveal={() => undefined}
          onRecropImage={() => undefined}
          onDuplicateElement={() => undefined}
        />,
      );
    });
    const box = container.querySelector('[data-element-id="stk_pending"]') as HTMLElement;
    expect(box.querySelector('.page-el-missing')?.textContent).toContain('이미지 동기화 대기 중');
    expect(box.querySelector('svg')).toBeNull();
  });
});

describe('pdfExport paint order follows the editor layers', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('draws below-ink elements before strokes and above-ink elements after, with opacity', async () => {
    const calls: string[] = [];
    const opacities: Record<string, number | undefined> = {};
    const origRect = PDFPage.prototype.drawRectangle;
    const origPath = PDFPage.prototype.drawSvgPath;
    vi.spyOn(PDFPage.prototype, 'drawRectangle').mockImplementation(function (
      this: PDFPage,
      opts = {},
    ) {
      const c = opts.color as { red: number; green: number; blue: number } | undefined;
      if (c && c.red === 1 && c.green === 0 && c.blue === 0) {
        calls.push('below-tape');
        opacities.below = opts.opacity;
      } else if (c && c.red === 0 && c.green === 0 && c.blue === 1) {
        calls.push('above-tape');
        opacities.above = opts.opacity;
      }
      return origRect.call(this, opts);
    });
    vi.spyOn(PDFPage.prototype, 'drawSvgPath').mockImplementation(function (
      this: PDFPage,
      path,
      opts = {},
    ) {
      calls.push('stroke');
      return origPath.call(this, path, opts);
    });

    const points = [
      { x: 0.1, y: 0.1, p: 0.5, t: 0 },
      { x: 0.4, y: 0.4, p: 0.5, t: 10 },
    ];
    const stroke: Stroke = {
      id: 'st1',
      tool: 'ballpoint',
      color: '#000000',
      size: 4,
      opacity: 1,
      points,
      bbox: computeStrokeBBox(points, 4),
    };
    const page: PageData = {
      schemaVersion: SYNCOTE_SCHEMA_VERSION,
      pageId: 'pg_pdf',
      notebookId: 'nb_pdf',
      revision: 1,
      updatedAt: 1,
      strokes: [stroke],
      // stored in "wrong" array order on purpose: layer flag decides paint order
      elements: [
        tape('blue', '#0000ff'),
        tape('red', '#ff0000', { belowInk: true, opacity: 0.5 }),
      ],
    };
    const notebook: NotebookMeta = {
      schemaVersion: SYNCOTE_SCHEMA_VERSION,
      id: 'nb_pdf',
      title: 'layers',
      folderId: null,
      tags: [],
      favorite: false,
      isPrimaryDiary: false,
      coverColor: '#000000',
      viewMode: 'single',
      hasSourcePdf: false,
      pages: [
        {
          pageId: 'pg_pdf',
          sourceType: 'template',
          template: 'blank',
          widthPt: 595.28,
          heightPt: 841.89,
          rotation: 0,
        },
      ],
      dateMap: {},
      createdAt: 1,
      updatedAt: 1,
    };

    const bytes = await exportNotebookToPdf(notebook, null, new Map([['pg_pdf', page]]));
    expect(bytes.byteLength).toBeGreaterThan(0);
    expect(calls).toEqual(['below-tape', 'stroke', 'above-tape']);
    expect(opacities.below).toBe(0.5);
    expect(opacities.above).toBe(1);
  });
});
