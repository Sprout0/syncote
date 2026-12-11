import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { SettingsModal } from '../components/common/SettingsModal.tsx';
import { EditorView } from '../components/editor/EditorView.tsx';
import { PageCanvas } from '../components/editor/PageCanvas.tsx';
import { DEFAULT_SETTINGS } from '../db/defaults.ts';
import { useAppStore } from '../store/useAppStore.ts';
import {
  SYNCOTE_SCHEMA_VERSION,
  type NotebookMeta,
  type PageRef,
  type Stroke,
} from '../types/schema.ts';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

function createCanvas2dStub(arcSpy?: ReturnType<typeof vi.fn>): CanvasRenderingContext2D {
  const noop = () => undefined;
  const stub = new Proxy(
    {
      canvas: null,
      fillStyle: '#000000',
      strokeStyle: '#000000',
      lineWidth: 1,
      lineCap: 'round',
      lineJoin: 'round',
      globalAlpha: 1,
      globalCompositeOperation: 'source-over',
      arc: arcSpy ?? noop,
    } as Record<string, unknown>,
    {
      get(target, prop) {
        if (prop in target) return target[prop as string];
        return noop;
      },
      set(target, prop, value) {
        target[prop as string] = value;
        return true;
      },
    },
  );
  return stub as unknown as CanvasRenderingContext2D;
}

function dispatchPointer(
  target: Element,
  type: 'pointerdown' | 'pointermove' | 'pointerup' | 'pointercancel',
  opts: {
    pointerId?: number;
    pointerType?: string;
    button?: number;
    buttons?: number;
    pressure?: number;
    clientX?: number;
    clientY?: number;
  },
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
    button: { value: opts.button ?? 0, configurable: true },
    buttons: { value: opts.buttons ?? 0, configurable: true },
    pressure: { value: opts.pressure ?? 0, configurable: true },
    getCoalescedEvents: { value: () => [], configurable: true },
  });
  target.dispatchEvent(ev);
}

const SAMPLE_PAGE_REF: PageRef = {
  pageId: 'pg_spen_test',
  sourceType: 'template',
  template: 'blank',
  widthPt: 595.28,
  heightPt: 841.89,
  rotation: 0,
};

function renderPageCanvasElement(
  root: Root,
  overrides: Partial<React.ComponentProps<typeof PageCanvas>> = {},
) {
  root.render(
    <PageCanvas
      pageRef={SAMPLE_PAGE_REF}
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

describe('S Pen Settings diagnostics and PageCanvas/EditorView pointer integration', () => {
  let container: HTMLDivElement;
  let root: Root;
  let arcSpy: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
    arcSpy = vi.fn();

    useAppStore.setState({
      settings: { ...DEFAULT_SETTINGS },
      activeTool: 'fountain',
      lastPenTool: 'fountain',
      readOnlyMode: false,
    });

    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(() =>
      createCanvas2dStub(arcSpy),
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
    act(() => {
      root.unmount();
    });
    container.remove();
    vi.restoreAllMocks();
  });

  it('SettingsModal defaults S Pen action to off, shows updated labels, and preserves pointerdown button', () => {
    act(() => {
      root.render(<SettingsModal />);
    });

    const selector = container.querySelector('#spen-action-selector');
    expect(selector).not.toBeNull();
    const buttons = Array.from(selector?.querySelectorAll('button') ?? []).map(
      (b) => b.textContent,
    );
    expect(buttons).toEqual(['끄기', '지우개 전환', '누른 채 지우기']);
    const activeBtn = selector?.querySelector('.segmented-btn.is-active');
    expect(activeBtn?.textContent).toBe('끄기');

    const tester = container.querySelector('#spen-signal-tester')!;
    expect(tester).not.toBeNull();

    // Hover button signal: buttons=1, pressure=0, button=-1
    act(() => {
      dispatchPointer(tester, 'pointermove', {
        pointerId: 10,
        pointerType: 'pen',
        button: -1,
        buttons: 1,
        pressure: 0,
      });
    });

    const liveEl = container.querySelector('#spen-probe-live');
    expect(liveEl?.textContent).toContain('호버 지우개 버튼 감지됨 ✓');
    expect(liveEl?.textContent).toContain('p=0.00');

    // Touch down (btn=0) followed by move (btn=-1): lastDown must preserve btn=0
    act(() => {
      dispatchPointer(tester, 'pointerdown', {
        pointerId: 10,
        pointerType: 'pen',
        button: 0,
        buttons: 1,
        pressure: 0.4,
      });
      dispatchPointer(tester, 'pointermove', {
        pointerId: 10,
        pointerType: 'pen',
        button: -1,
        buttons: 1,
        pressure: 0.4,
      });
    });

    const lastDownEl = container.querySelector('#spen-probe-last-down');
    expect(lastDownEl?.textContent).toContain('마지막 누름(down): btn=0');
    expect(container.querySelector('#spen-probe-live')?.textContent).toContain('btn=-1');
    expect(container.querySelector('#spen-probe-log')?.textContent).toContain('down');
  });

  it('toggleEraserWithSPen strictly alternates between eraser and most recent PenKind', () => {
    const store = useAppStore.getState();
    store.setActiveTool('ballpoint');
    store.setActiveTool('lasso');

    store.toggleEraserWithSPen();
    expect(useAppStore.getState().activeTool).toBe('eraser');

    store.toggleEraserWithSPen();
    expect(useAppStore.getState().activeTool).toBe('ballpoint');
  });

  it('PageCanvas protects active S Pen stroke from palm/finger touch interruption', () => {
    const commitSpy = vi.fn();

    act(() => {
      renderPageCanvasElement(root, {
        palmRejection: true,
        onCommitStroke: commitSpy,
      });
    });

    const liveCanvas = container.querySelector('.page-layer-active')!;
    expect(liveCanvas).not.toBeNull();

    act(() => {
      dispatchPointer(liveCanvas, 'pointerdown', {
        pointerId: 1,
        pointerType: 'pen',
        button: 0,
        buttons: 1,
        pressure: 0.5,
        clientX: 120,
        clientY: 240,
      });
      dispatchPointer(liveCanvas, 'pointermove', {
        pointerId: 1,
        pointerType: 'pen',
        button: -1,
        buttons: 1,
        pressure: 0.5,
        clientX: 160,
        clientY: 240,
      });
      // Stray palm touch during active S Pen stroke must be ignored
      dispatchPointer(liveCanvas, 'pointerdown', {
        pointerId: 99,
        pointerType: 'touch',
        button: 0,
        buttons: 1,
        pressure: 0.1,
        clientX: 260,
        clientY: 360,
      });
      dispatchPointer(liveCanvas, 'pointermove', {
        pointerId: 1,
        pointerType: 'pen',
        button: -1,
        buttons: 1,
        pressure: 0.5,
        clientX: 220,
        clientY: 240,
      });
      dispatchPointer(liveCanvas, 'pointerup', {
        pointerId: 1,
        pointerType: 'pen',
        button: 0,
        buttons: 0,
        pressure: 0,
        clientX: 220,
        clientY: 240,
      });
    });

    expect(commitSpy).toHaveBeenCalledTimes(1);
    const committedStroke = commitSpy.mock.calls[0][1] as Stroke;
    expect(committedStroke.points.length).toBeGreaterThanOrEqual(3);
  });

  it('PageCanvas ignores hover buttons when off and toggles on press without drawing any hover ring in toggle mode', () => {
    const toggleSpy = vi.fn();
    const eraseSpy = vi.fn();
    const existingStroke: Stroke = {
      id: 'stk_keep',
      tool: 'fountain',
      color: '#1e293b',
      size: 4,
      opacity: 1,
      points: [
        { x: 0.3, y: 0.25, p: 0.5, t: 0 },
        { x: 0.6, y: 0.25, p: 0.5, t: 10 },
      ],
      bbox: [0.29, 0.24, 0.61, 0.26],
    };
    let nowVal = 1000;
    vi.spyOn(performance, 'now').mockImplementation(() => nowVal);

    // 1. Default 'off' mode ignores hover buttons completely
    act(() => {
      renderPageCanvasElement(root, {
        strokes: [existingStroke],
        sPenButtonAction: 'off',
        onToggleSPenEraser: toggleSpy,
        onEraseStrokes: eraseSpy,
      });
    });

    const liveCanvas = container.querySelector('.page-layer-active')!;
    act(() => {
      dispatchPointer(liveCanvas, 'pointermove', {
        pointerId: 1,
        pointerType: 'pen',
        button: -1,
        buttons: 1,
        pressure: 0,
        clientX: 160,
        clientY: 150,
      });
      nowVal = 1120;
      dispatchPointer(liveCanvas, 'pointermove', {
        pointerId: 1,
        pointerType: 'pen',
        button: -1,
        buttons: 0,
        pressure: 0,
        clientX: 160,
        clientY: 150,
      });
    });

    expect(toggleSpy).not.toHaveBeenCalled();
    expect(eraseSpy).not.toHaveBeenCalled();
    expect(arcSpy).not.toHaveBeenCalled();

    // 2. 'toggle' toggles immediately on rising edge without drawing a hover circle
    act(() => {
      renderPageCanvasElement(root, {
        strokes: [existingStroke],
        sPenButtonAction: 'toggle',
        onToggleSPenEraser: toggleSpy,
        onEraseStrokes: eraseSpy,
      });
    });

    arcSpy.mockClear();
    nowVal = 2000;
    act(() => {
      dispatchPointer(liveCanvas, 'pointermove', {
        pointerId: 1,
        pointerType: 'pen',
        button: -1,
        buttons: 1,
        pressure: 0,
        clientX: 200,
        clientY: 150,
      });
      nowVal = 2060;
      dispatchPointer(liveCanvas, 'pointermove', {
        pointerId: 1,
        pointerType: 'pen',
        button: -1,
        buttons: 1,
        pressure: 0,
        clientX: 220,
        clientY: 150,
      });
    });

    expect(toggleSpy).toHaveBeenCalledTimes(1);
    expect(eraseSpy).not.toHaveBeenCalled();
    expect(arcSpy).not.toHaveBeenCalled();

    // Release re-arms, next press toggles again
    act(() => {
      nowVal = 2120;
      dispatchPointer(liveCanvas, 'pointermove', {
        pointerId: 1,
        pointerType: 'pen',
        button: -1,
        buttons: 0,
        pressure: 0,
        clientX: 220,
        clientY: 150,
      });
      nowVal = 2200;
      dispatchPointer(liveCanvas, 'pointermove', {
        pointerId: 1,
        pointerType: 'pen',
        button: -1,
        buttons: 1,
        pressure: 0,
        clientX: 220,
        clientY: 150,
      });
    });

    expect(toggleSpy).toHaveBeenCalledTimes(2);
    expect(arcSpy).not.toHaveBeenCalled();
  });

  it('PageCanvas contact-erase never erases or draws a circle while hovering, and only erases on glass contact', () => {
    const existingStroke: Stroke = {
      id: 'stk_target',
      tool: 'fountain',
      color: '#1e293b',
      size: 4,
      opacity: 1,
      points: [
        { x: 0.25, y: 0.4, p: 0.5, t: 0 },
        { x: 0.4, y: 0.4, p: 0.5, t: 10 },
        { x: 0.55, y: 0.4, p: 0.5, t: 20 },
      ],
      bbox: [0.24, 0.39, 0.56, 0.41],
    };

    const eraseSpy = vi.fn();
    const commitSpy = vi.fn();
    let nowVal = 2000;
    vi.spyOn(performance, 'now').mockImplementation(() => nowVal);

    act(() => {
      renderPageCanvasElement(root, {
        strokes: [existingStroke],
        eraserMode: 'stroke',
        eraserSize: 24,
        sPenButtonAction: 'contact-erase',
        onEraseStrokes: eraseSpy,
        onCommitStroke: commitSpy,
      });
    });

    const liveCanvas = container.querySelector('.page-layer-active')!;
    arcSpy.mockClear();

    // 1. Hovering across stroke with button held (pressure=0) must NOT erase and must NOT draw hover circle
    act(() => {
      dispatchPointer(liveCanvas, 'pointermove', {
        pointerId: 1,
        pointerType: 'pen',
        button: -1,
        buttons: 1,
        pressure: 0,
        clientX: 100,
        clientY: 240,
      });
      nowVal = 2040;
      dispatchPointer(liveCanvas, 'pointermove', {
        pointerId: 1,
        pointerType: 'pen',
        button: -1,
        buttons: 1,
        pressure: 0,
        clientX: 160,
        clientY: 240,
      });
      nowVal = 2080;
      dispatchPointer(liveCanvas, 'pointermove', {
        pointerId: 1,
        pointerType: 'pen',
        button: -1,
        buttons: 1,
        pressure: 0,
        clientX: 220,
        clientY: 240,
      });
    });

    expect(eraseSpy).not.toHaveBeenCalled();
    expect(arcSpy).not.toHaveBeenCalled();

    // 2. Touching down on the glass while button armed (contact-erase) DOES erase & show active ring during contact
    act(() => {
      nowVal = 2120;
      dispatchPointer(liveCanvas, 'pointerdown', {
        pointerId: 1,
        pointerType: 'pen',
        button: 0,
        buttons: 1,
        pressure: 0.4,
        clientX: 160,
        clientY: 240,
      });
      nowVal = 2160;
      dispatchPointer(liveCanvas, 'pointerup', {
        pointerId: 1,
        pointerType: 'pen',
        button: 0,
        buttons: 0,
        pressure: 0,
        clientX: 160,
        clientY: 240,
      });
    });

    expect(eraseSpy).toHaveBeenCalledTimes(1);
    expect(eraseSpy).toHaveBeenLastCalledWith('pg_spen_test', []);
    expect(arcSpy).toHaveBeenCalled();
    expect(commitSpy).not.toHaveBeenCalled();

    // 3. Releasing button in hover disarms cleanly so subsequent touch down writes a normal stroke
    eraseSpy.mockClear();
    commitSpy.mockClear();
    arcSpy.mockClear();
    nowVal = 3000;

    act(() => {
      dispatchPointer(liveCanvas, 'pointermove', {
        pointerId: 1,
        pointerType: 'pen',
        button: -1,
        buttons: 1,
        pressure: 0,
        clientX: 120,
        clientY: 200,
      });
      nowVal = 3040;
      dispatchPointer(liveCanvas, 'pointermove', {
        pointerId: 1,
        pointerType: 'pen',
        button: -1,
        buttons: 0,
        pressure: 0,
        clientX: 120,
        clientY: 200,
      });
      nowVal = 3090;
      dispatchPointer(liveCanvas, 'pointerdown', {
        pointerId: 1,
        pointerType: 'pen',
        button: 0,
        buttons: 1,
        pressure: 0.5,
        clientX: 120,
        clientY: 200,
      });
      nowVal = 3130;
      dispatchPointer(liveCanvas, 'pointerup', {
        pointerId: 1,
        pointerType: 'pen',
        button: 0,
        buttons: 0,
        pressure: 0,
        clientX: 120,
        clientY: 200,
      });
    });

    expect(eraseSpy).not.toHaveBeenCalled();
    expect(commitSpy).toHaveBeenCalledTimes(1);
    expect(arcSpy).not.toHaveBeenCalled();
  });

  it('EditorView never scrolls viewport on S Pen drag or resting palm while pen hovers, yet pans on 1-finger touch', () => {
    const notebook: NotebookMeta = {
      schemaVersion: SYNCOTE_SCHEMA_VERSION,
      id: 'nb_view_isolation',
      title: 'Pen Scroll Test',
      folderId: null,
      tags: [],
      favorite: false,
      isPrimaryDiary: false,
      coverColor: '#2c3e50',
      viewMode: 'single',
      hasSourcePdf: false,
      pages: [SAMPLE_PAGE_REF],
      dateMap: {},
      createdAt: 1,
      updatedAt: 1,
    };

    let nowVal = 1000;
    vi.spyOn(performance, 'now').mockImplementation(() => nowVal);

    useAppStore.setState({
      settings: { ...DEFAULT_SETTINGS, palmRejection: true, sPenButtonAction: 'off' },
      activeTool: 'fountain',
      lastPenTool: 'fountain',
      readOnlyMode: false,
      notebooks: [notebook],
      activeNotebookId: notebook.id,
      currentPageId: SAMPLE_PAGE_REF.pageId,
      pagesData: {
        [SAMPLE_PAGE_REF.pageId]: {
          schemaVersion: SYNCOTE_SCHEMA_VERSION,
          pageId: SAMPLE_PAGE_REF.pageId,
          notebookId: notebook.id,
          revision: 1,
          updatedAt: 1,
          strokes: [],
          elements: [],
        },
      },
    });

    act(() => {
      root.render(<EditorView notebook={notebook} />);
    });

    const viewport = container.querySelector('.canvas-viewport') as HTMLDivElement;
    const liveCanvas = container.querySelector('.page-layer-active') as HTMLCanvasElement;
    expect(viewport).not.toBeNull();
    expect(liveCanvas).not.toBeNull();

    // 1. Writing with S Pen (pointerType='pen') must NOT scroll viewport
    viewport.scrollTop = 200;
    viewport.scrollLeft = 100;

    act(() => {
      dispatchPointer(liveCanvas, 'pointerdown', {
        pointerId: 1,
        pointerType: 'pen',
        button: 0,
        buttons: 1,
        pressure: 0.5,
        clientX: 150,
        clientY: 200,
      });
      nowVal = 1020;
      dispatchPointer(liveCanvas, 'pointermove', {
        pointerId: 1,
        pointerType: 'pen',
        button: -1,
        buttons: 1,
        pressure: 0.5,
        clientX: 190,
        clientY: 250,
      });
      nowVal = 1050;
      dispatchPointer(liveCanvas, 'pointerup', {
        pointerId: 1,
        pointerType: 'pen',
        button: 0,
        buttons: 0,
        pressure: 0,
        clientX: 190,
        clientY: 250,
      });
    });

    expect(viewport.scrollTop).toBe(200);
    expect(viewport.scrollLeft).toBe(100);

    // 2. When pen is away (>300ms), 1-finger touch DOES pan viewport
    nowVal = 1450;
    act(() => {
      dispatchPointer(viewport, 'pointerdown', {
        pointerId: 2,
        pointerType: 'touch',
        button: 0,
        buttons: 1,
        pressure: 0.2,
        clientX: 150,
        clientY: 200,
      });
      nowVal = 1480;
      dispatchPointer(viewport, 'pointermove', {
        pointerId: 2,
        pointerType: 'touch',
        button: -1,
        buttons: 1,
        pressure: 0.2,
        clientX: 180,
        clientY: 240,
      });
      nowVal = 1510;
      dispatchPointer(viewport, 'pointerup', {
        pointerId: 2,
        pointerType: 'touch',
        button: 0,
        buttons: 0,
        pressure: 0,
        clientX: 180,
        clientY: 240,
      });
    });

    expect(viewport.scrollLeft).toBe(70);
    expect(viewport.scrollTop).toBe(160);

    // 3. Resting palm (touch) while S Pen is hovering nearby (<300ms) must NOT scroll viewport
    viewport.scrollLeft = 100;
    viewport.scrollTop = 200;
    nowVal = 2000;

    act(() => {
      dispatchPointer(liveCanvas, 'pointermove', {
        pointerId: 1,
        pointerType: 'pen',
        button: -1,
        buttons: 0,
        pressure: 0,
        clientX: 160,
        clientY: 200,
      });
      nowVal = 2050;
      dispatchPointer(viewport, 'pointerdown', {
        pointerId: 3,
        pointerType: 'touch',
        button: 0,
        buttons: 1,
        pressure: 0.2,
        clientX: 150,
        clientY: 200,
      });
      nowVal = 2090;
      dispatchPointer(viewport, 'pointermove', {
        pointerId: 3,
        pointerType: 'touch',
        button: -1,
        buttons: 1,
        pressure: 0.2,
        clientX: 180,
        clientY: 240,
      });
      nowVal = 2120;
      dispatchPointer(viewport, 'pointerup', {
        pointerId: 3,
        pointerType: 'touch',
        button: 0,
        buttons: 0,
        pressure: 0,
        clientX: 180,
        clientY: 240,
      });
    });

    expect(viewport.scrollLeft).toBe(100);
    expect(viewport.scrollTop).toBe(200);
  });
});
