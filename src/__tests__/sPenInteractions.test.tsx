import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import type { PDFDocumentProxy } from 'pdfjs-dist/types/src/display/api';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { SettingsModal } from '../components/common/SettingsModal.tsx';
import { EditorToolbar } from '../components/editor/EditorToolbar.tsx';
import { EditorView } from '../components/editor/EditorView.tsx';
import { ElementsOverlay } from '../components/editor/ElementsOverlay.tsx';
import { PageCanvas } from '../components/editor/PageCanvas.tsx';
import { DEFAULT_SETTINGS } from '../db/defaults.ts';
import * as pdfLoader from '../engine/pdfLoader.ts';
import { useAppStore } from '../store/useAppStore.ts';
import { DRIVE_ROOT_FOLDER_NAME } from '../utils/appChannel.ts';
import {
  SYNCOTE_SCHEMA_VERSION,
  type ImageElement,
  type MaskingTapeElement,
  type NotebookMeta,
  type PageRef,
  type Stroke,
} from '../types/schema.ts';

vi.mock('../db/storage.ts', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../db/storage.ts')>();
  return {
    ...actual,
    saveAppSettings: vi.fn().mockResolvedValue(undefined),
    savePageData: vi.fn().mockResolvedValue({
      schemaVersion: 1,
      pageId: 'pg_spen_test',
      notebookId: 'nb_stub',
      revision: 1,
      updatedAt: 1,
      strokes: [],
    }),
  };
});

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
  type: 'pointerdown' | 'pointermove' | 'pointerup' | 'pointercancel' | 'pointerleave',
  opts: {
    pointerId?: number;
    pointerType?: string;
    button?: number;
    buttons?: number;
    pressure?: number;
    clientX?: number;
    clientY?: number;
    coalescedEvents?: { clientX: number; clientY: number; pressure?: number }[];
  },
) {
  const EventCtor = typeof PointerEvent !== 'undefined' ? PointerEvent : MouseEvent;
  const domType = type === 'pointerleave' ? 'pointerout' : type;
  const ev = new EventCtor(domType, {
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
    relatedTarget: { value: null, configurable: true },
    getCoalescedEvents: {
      value: () =>
        (opts.coalescedEvents ?? []).map((ce, idx) => ({
          clientX: ce.clientX,
          clientY: ce.clientY,
          pressure: ce.pressure ?? opts.pressure ?? 0.5,
          timeStamp: idx * 4,
        })),
      configurable: true,
    },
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
      sPenOneShotArmed: false,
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

  it('SettingsModal defaults S Pen action to off, shows updated labels, and preserves pointerdown & ctx logs', async () => {
    useAppStore.setState({ settingsTab: 'pen' });
    act(() => {
      root.render(<SettingsModal />);
    });
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });
    act(() => (container.querySelector('#btn-spen-action') as HTMLButtonElement).click());

    const selector = container.querySelector('#spen-action-selector');
    expect(selector).not.toBeNull();
    const buttons = Array.from(selector?.querySelectorAll('button strong') ?? []).map(
      (b) => b.textContent,
    );
    expect(buttons).toEqual(['끄기', '지우개 전환', '1회 지우기', '누른 채 지우기']);
    const activeBtn = selector?.querySelector('.is-active strong');
    expect(activeBtn?.textContent).toBe('끄기');

    act(() => (container.querySelector('#btn-spen-test') as HTMLButtonElement).click());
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
      tester.dispatchEvent(
        new MouseEvent('contextmenu', {
          bubbles: true,
          cancelable: true,
          button: 2,
          buttons: 2,
        }),
      );
    });

    const lastDownEl = container.querySelector('#spen-probe-last-down');
    expect(lastDownEl?.textContent).toContain('마지막 누름(down): btn=0');
    expect(container.querySelector('#spen-probe-live')?.textContent).toContain('btn=-1');
    const logText = container.querySelector('#spen-probe-log')?.textContent ?? '';
    expect(logText).toContain('down');
    expect(logText).toContain('ctx');
  });

  it('SettingsModal attaches S Pen touch/raw listeners after switching from toolbar tab and displays channel Drive folder', async () => {
    useAppStore.setState({
      settingsTab: 'toolbar',
      googleConnected: true,
      googleUser: { email: 'test@example.com' },
    });
    act(() => {
      root.render(<SettingsModal />);
    });

    expect(container.querySelector('#spen-signal-tester')).toBeNull();

    act(() => {
      (container.querySelector('#tab-settings-sync') as HTMLButtonElement).click();
    });
    expect(container.textContent).toContain(`${DRIVE_ROOT_FOLDER_NAME}/`);
    act(() => (container.querySelector('#tab-settings-pen') as HTMLButtonElement).click());
    act(() => (container.querySelector('#btn-spen-test') as HTMLButtonElement).click());
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });

    const tester = container.querySelector('#spen-signal-tester')!;
    expect(tester).not.toBeNull();

    const touchEv = new Event('touchstart', { bubbles: true, cancelable: true });
    Object.defineProperties(touchEv, {
      touches: { value: [{ identifier: 1, force: 0.25 }], configurable: true },
      changedTouches: {
        value: Object.assign([{ identifier: 1, force: 0.25, touchType: 'stylus' }], {
          item: (i: number) => (i === 0 ? { identifier: 1, force: 0.25, touchType: 'stylus' } : null),
        }),
        configurable: true,
      },
    });
    act(() => {
      tester.dispatchEvent(touchEv);
    });

    expect(container.querySelector('#spen-probe-log')?.textContent ?? '').toContain('tstart');
    act(() => {
      useAppStore.setState({
        settingsTab: null,
        googleConnected: false,
        googleUser: null,
      });
    });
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

    // 3. Releasing button cleanly (waiting >= 360ms past release grace) disarms so subsequent touch down writes a normal stroke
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
      nowVal = 3450;
      dispatchPointer(liveCanvas, 'pointerdown', {
        pointerId: 1,
        pointerType: 'pen',
        button: 0,
        buttons: 1,
        pressure: 0.5,
        clientX: 120,
        clientY: 200,
      });
      nowVal = 3490;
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

  it('PageCanvas contact-erase survives ACTION_HOVER_EXIT (pointerleave) and arming on pointerdown(p=0)', () => {
    const existingStroke: Stroke = {
      id: 'stk_leave_target',
      tool: 'fountain',
      color: '#1e293b',
      size: 4,
      opacity: 1,
      points: [
        { x: 0.25, y: 0.4, p: 0.5, t: 0 },
        { x: 0.55, y: 0.4, p: 0.5, t: 10 },
      ],
      bbox: [0.24, 0.39, 0.56, 0.41],
    };

    const eraseSpy = vi.fn();
    const commitSpy = vi.fn();
    let nowVal = 4000;
    vi.spyOn(performance, 'now').mockImplementation(() => nowVal);

    // Part A: Hover arm -> pointerleave -> pointerdown within grace window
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
    act(() => {
      dispatchPointer(liveCanvas, 'pointermove', {
        pointerId: 1,
        pointerType: 'pen',
        button: -1,
        buttons: 1,
        pressure: 0,
        clientX: 160,
        clientY: 240,
      });
      nowVal = 4050;
      dispatchPointer(liveCanvas, 'pointerleave', {
        pointerId: 1,
        pointerType: 'pen',
        button: -1,
        buttons: 0,
        pressure: 0,
        clientX: 160,
        clientY: 240,
      });
      nowVal = 4180;
      dispatchPointer(liveCanvas, 'pointerdown', {
        pointerId: 1,
        pointerType: 'pen',
        button: 0,
        buttons: 1,
        pressure: 0.4,
        clientX: 160,
        clientY: 240,
      });
      nowVal = 4210;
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
    expect(commitSpy).not.toHaveBeenCalled();

    // Part B: pointerdown(pen, buttons=1, pressure=0) arms silently, then contact move erases
    eraseSpy.mockClear();
    commitSpy.mockClear();
    nowVal = 5000;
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

    const liveCanvas2 = container.querySelector('.page-layer-active')!;
    act(() => {
      dispatchPointer(liveCanvas2, 'pointerdown', {
        pointerId: 2,
        pointerType: 'pen',
        button: 0,
        buttons: 1,
        pressure: 0,
        clientX: 160,
        clientY: 240,
      });
      nowVal = 5040;
      dispatchPointer(liveCanvas2, 'pointermove', {
        pointerId: 2,
        pointerType: 'pen',
        button: -1,
        buttons: 1,
        pressure: 0.5,
        clientX: 160,
        clientY: 240,
      });
      nowVal = 5080;
      dispatchPointer(liveCanvas2, 'pointerup', {
        pointerId: 2,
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
    expect(commitSpy).not.toHaveBeenCalled();
  });

  it('toggles Masking Tape reveal cleanly on quick tap under any active tool or palm-rejected finger', () => {
    const tapeEl: MaskingTapeElement = {
      id: 'el_tape_uni',
      kind: 'tape',
      x: 0.2,
      y: 0.2,
      w: 0.3,
      h: 0.1,
      rotation: 0,
      color: '#fde68a',
      pattern: 'solid',
      revealed: false,
    };
    const underStroke: Stroke = {
      id: 'stk_under_tape',
      tool: 'fountain',
      color: '#1e293b',
      size: 4,
      opacity: 1,
      points: [
        { x: 0.25, y: 0.25, p: 0.5, t: 0 },
        { x: 0.45, y: 0.25, p: 0.5, t: 10 },
      ],
      bbox: [0.24, 0.24, 0.46, 0.26],
    };

    const toggleSpy = vi.fn();
    const commitSpy = vi.fn();
    const eraseSpy = vi.fn();
    let nowVal = 1000;
    vi.spyOn(performance, 'now').mockImplementation(() => nowVal);

    // 1. Fountain pen tool quick tap on tape -> toggles reveal, no dot stroke
    act(() => {
      renderPageCanvasElement(root, {
        activeTool: 'fountain',
        strokes: [underStroke],
        elements: [tapeEl],
        onToggleTapeReveal: toggleSpy,
        onCommitStroke: commitSpy,
        onEraseStrokes: eraseSpy,
      });
    });

    const liveCanvas = container.querySelector('.page-layer-active')!;
    act(() => {
      dispatchPointer(liveCanvas, 'pointerdown', {
        pointerId: 1,
        pointerType: 'pen',
        button: 0,
        buttons: 1,
        pressure: 0.4,
        clientX: 140,
        clientY: 150,
      });
      nowVal = 1060;
      dispatchPointer(liveCanvas, 'pointerup', {
        pointerId: 1,
        pointerType: 'pen',
        button: 0,
        buttons: 0,
        pressure: 0,
        clientX: 140,
        clientY: 150,
      });
    });

    expect(toggleSpy).toHaveBeenCalledTimes(1);
    expect(toggleSpy).toHaveBeenLastCalledWith('pg_spen_test', 'el_tape_uni');
    expect(commitSpy).not.toHaveBeenCalled();

    // 2. Eraser tool quick tap on tape -> toggles reveal without erasing underlying stroke
    toggleSpy.mockClear();
    nowVal = 2000;
    act(() => {
      renderPageCanvasElement(root, {
        activeTool: 'eraser',
        strokes: [underStroke],
        elements: [tapeEl],
        onToggleTapeReveal: toggleSpy,
        onCommitStroke: commitSpy,
        onEraseStrokes: eraseSpy,
      });
    });

    act(() => {
      dispatchPointer(liveCanvas, 'pointerdown', {
        pointerId: 2,
        pointerType: 'pen',
        button: 0,
        buttons: 1,
        pressure: 0.4,
        clientX: 140,
        clientY: 150,
      });
      nowVal = 2060;
      dispatchPointer(liveCanvas, 'pointerup', {
        pointerId: 2,
        pointerType: 'pen',
        button: 0,
        buttons: 0,
        pressure: 0,
        clientX: 140,
        clientY: 150,
      });
    });

    expect(toggleSpy).toHaveBeenCalledTimes(1);
    expect(eraseSpy).not.toHaveBeenCalled();

    // 3. Finger quick tap on tape even with palmRejection=true -> toggles reveal cleanly
    toggleSpy.mockClear();
    nowVal = 3000;
    act(() => {
      renderPageCanvasElement(root, {
        activeTool: 'fountain',
        palmRejection: true,
        strokes: [underStroke],
        elements: [tapeEl],
        onToggleTapeReveal: toggleSpy,
        onCommitStroke: commitSpy,
      });
    });

    act(() => {
      dispatchPointer(liveCanvas, 'pointerdown', {
        pointerId: 7,
        pointerType: 'touch',
        button: 0,
        buttons: 1,
        pressure: 0.2,
        clientX: 140,
        clientY: 150,
      });
      nowVal = 3060;
      dispatchPointer(liveCanvas, 'pointerup', {
        pointerId: 7,
        pointerType: 'touch',
        button: 0,
        buttons: 0,
        pressure: 0,
        clientX: 140,
        clientY: 150,
      });
    });

    expect(toggleSpy).toHaveBeenCalledTimes(1);
    expect(toggleSpy).toHaveBeenLastCalledWith('pg_spen_test', 'el_tape_uni');
    expect(commitSpy).not.toHaveBeenCalled();
  });

  it('selects images and masking tapes on 420ms long-press via pen or palm-rejected finger', () => {
    vi.useFakeTimers();
    try {
      const imgEl: ImageElement = {
        id: 'el_img_hold',
        kind: 'image',
        x: 0.2,
        y: 0.2,
        w: 0.3,
        h: 0.3,
        rotation: 0,
        dataUrl: 'data:image/png;base64,iVBORw0KGgo=',
      };
      const tapeEl: MaskingTapeElement = {
        id: 'el_tape_hold',
        kind: 'tape',
        x: 0.2,
        y: 0.6,
        w: 0.3,
        h: 0.1,
        rotation: 0,
        color: '#fde68a',
        pattern: 'solid',
        revealed: false,
      };

      const selectSpy = vi.fn();
      const commitSpy = vi.fn();
      const toggleSpy = vi.fn();

      act(() => {
        renderPageCanvasElement(root, {
          activeTool: 'fountain',
          palmRejection: true,
          elements: [imgEl, tapeEl],
          onSelectElement: selectSpy,
          onCommitStroke: commitSpy,
          onToggleTapeReveal: toggleSpy,
        });
      });

      const liveCanvas = container.querySelector('.page-layer-active')!;

      // 1. Pen long-press on image -> selects image, lifting pen does not commit dot stroke
      act(() => {
        dispatchPointer(liveCanvas, 'pointerdown', {
          pointerId: 1,
          pointerType: 'pen',
          button: 0,
          buttons: 1,
          pressure: 0.4,
          clientX: 140,
          clientY: 200,
        });
        vi.advanceTimersByTime(450);
      });

      expect(selectSpy).toHaveBeenCalledWith('el_img_hold');
      act(() => {
        dispatchPointer(liveCanvas, 'pointerup', {
          pointerId: 1,
          pointerType: 'pen',
          button: 0,
          buttons: 0,
          pressure: 0,
          clientX: 140,
          clientY: 200,
        });
      });
      expect(commitSpy).not.toHaveBeenCalled();

      // 2. Palm-rejected finger long-press on tape -> selects tape, lift does not toggle reveal
      selectSpy.mockClear();
      act(() => {
        dispatchPointer(liveCanvas, 'pointerdown', {
          pointerId: 8,
          pointerType: 'touch',
          button: 0,
          buttons: 1,
          pressure: 0.2,
          clientX: 140,
          clientY: 390,
        });
        vi.advanceTimersByTime(450);
      });

      expect(selectSpy).toHaveBeenCalledWith('el_tape_hold');
      act(() => {
        dispatchPointer(liveCanvas, 'pointerup', {
          pointerId: 8,
          pointerType: 'touch',
          button: 0,
          buttons: 0,
          pressure: 0,
          clientX: 140,
          clientY: 390,
        });
      });
      expect(toggleSpy).not.toHaveBeenCalled();
      expect(commitSpy).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });

  it('ElementsOverlay previews resize locally and commits one history entry with preserved aspect ratio', () => {
    const imgEl: ImageElement = {
      id: 'el_img_resize',
      kind: 'image',
      x: 0.5,
      y: 0.7,
      w: 0.2,
      h: 0.2,
      rotation: 0,
      dataUrl: 'data:image/png;base64,iVBORw0KGgo=',
    };
    const updateSpy = vi.fn();

    act(() => {
      root.render(
        <ElementsOverlay
          pageId="pg_spen_test"
          cssWidth={1000}
          cssHeight={1000}
          elements={[imgEl]}
          activeTool="hand"
          readOnlyMode={false}
          editingTextId={null}
          selectedElementId="el_img_resize"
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

    const handle = container.querySelector('.el-handle-resize')!;
    expect(handle).not.toBeNull();

    act(() => {
      dispatchPointer(handle, 'pointerdown', {
        pointerId: 11,
        pointerType: 'mouse',
        button: 0,
        buttons: 1,
        clientX: 700,
        clientY: 900,
      });
      dispatchPointer(handle, 'pointermove', {
        pointerId: 11,
        pointerType: 'mouse',
        button: 0,
        buttons: 1,
        clientX: 900,
        clientY: 1100,
      });
      dispatchPointer(handle, 'pointermove', {
        pointerId: 11,
        pointerType: 'mouse',
        button: 0,
        buttons: 1,
        clientX: 1100,
        clientY: 1300,
      });
    });

    // Local preview only: no store/IndexedDB churn during drag
    expect(updateSpy).not.toHaveBeenCalled();

    act(() => {
      dispatchPointer(handle, 'pointerup', {
        pointerId: 11,
        pointerType: 'mouse',
        button: 0,
        buttons: 0,
        clientX: 1100,
        clientY: 1300,
      });
    });

    expect(updateSpy).toHaveBeenCalledTimes(1);
    const [pid, elId, patch, pushHistory] = updateSpy.mock.calls[0] as [
      string,
      string,
      { w: number; h: number },
      boolean,
    ];
    expect(pid).toBe('pg_spen_test');
    expect(elId).toBe('el_img_resize');
    expect(pushHistory).toBe(true);
    expect(patch.w).toBeCloseTo(0.3, 5);
    expect(patch.h).toBeCloseTo(0.3, 5);
    expect(0.7 + patch.h).toBeLessThanOrEqual(1.0001);
  });

  it('EditorToolbar supports direct numeric size input for pen (#input-pen-size) and eraser (#input-eraser-size)', () => {
    const notebook: NotebookMeta = {
      schemaVersion: SYNCOTE_SCHEMA_VERSION,
      id: 'nb_toolbar_sizes',
      title: 'Size Input Test',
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

    const setInputAndEnter = (input: HTMLInputElement, val: string) => {
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set;
      setter?.call(input, val);
      input.dispatchEvent(new Event('input', { bubbles: true }));
      input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    };

    act(() => {
      root.render(
        <EditorToolbar
          notebook={notebook}
          exporting={false}
          onExportPdf={() => undefined}
          onRequestImagePicker={() => undefined}
        />,
      );
    });

    // Open pen popover by clicking active fountain pen button
    const fountainBtn = container.querySelector('#btn-tool-fountain') as HTMLButtonElement;
    act(() => {
      fountainBtn.click();
    });

    const penInput = container.querySelector('#input-pen-size') as HTMLInputElement;
    expect(penInput).not.toBeNull();
    act(() => {
      setInputAndEnter(penInput, '1.3');
    });
    expect(useAppStore.getState().settings.penConfigs.fountain.size).toBe(1.3);

    // Switch to eraser then click again to open eraser popover
    const eraserBtn = container.querySelector('#btn-tool-eraser') as HTMLButtonElement;
    act(() => {
      eraserBtn.click();
    });
    act(() => {
      eraserBtn.click();
    });

    const eraserInput = container.querySelector('#input-eraser-size') as HTMLInputElement;
    expect(eraserInput).not.toBeNull();
    act(() => {
      setInputAndEnter(eraserInput, '5.5');
    });
    expect(useAppStore.getState().settings.eraserSize).toBe(5.5);
  });

  it('PageCanvas contact-erase bridges 120ms buttons=0 transition and pointerdown(p=0) when already armed', () => {
    const strokeA: Stroke = {
      id: 'stk_bridge_1',
      tool: 'fountain',
      color: '#1e293b',
      size: 4,
      opacity: 1,
      points: [
        { x: 0.25, y: 0.4, p: 0.5, t: 0 },
        { x: 0.55, y: 0.4, p: 0.5, t: 10 },
      ],
      bbox: [0.24, 0.39, 0.56, 0.41],
    };

    const eraseSpy = vi.fn();
    const commitSpy = vi.fn();
    let nowVal = 1000;
    vi.spyOn(performance, 'now').mockImplementation(() => nowVal);

    act(() => {
      renderPageCanvasElement(root, {
        strokes: [strokeA],
        eraserMode: 'stroke',
        eraserSize: 24,
        sPenButtonAction: 'contact-erase',
        onEraseStrokes: eraseSpy,
        onCommitStroke: commitSpy,
      });
    });

    const liveCanvas = container.querySelector('.page-layer-active')!;

    // Case 1: hover arm -> 120ms later buttons=0 frame -> stationary touch down still erases
    act(() => {
      dispatchPointer(liveCanvas, 'pointermove', {
        pointerId: 1,
        pointerType: 'pen',
        button: -1,
        buttons: 1,
        pressure: 0,
        clientX: 160,
        clientY: 240,
      });
      nowVal = 1040;
      dispatchPointer(liveCanvas, 'pointermove', {
        pointerId: 1,
        pointerType: 'pen',
        button: -1,
        buttons: 0,
        pressure: 0,
        clientX: 160,
        clientY: 240,
      });
      nowVal = 1160;
      dispatchPointer(liveCanvas, 'pointerdown', {
        pointerId: 1,
        pointerType: 'pen',
        button: 0,
        buttons: 1,
        pressure: 0.4,
        clientX: 160,
        clientY: 240,
      });
      nowVal = 1200;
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
    expect(commitSpy).not.toHaveBeenCalled();

    // Case 2: hover-armed -> pointerdown arrives with pressure=0 on touch-down -> enters erase immediately
    eraseSpy.mockClear();
    commitSpy.mockClear();
    nowVal = 2000;
    act(() => {
      dispatchPointer(liveCanvas, 'pointermove', {
        pointerId: 2,
        pointerType: 'pen',
        button: -1,
        buttons: 1,
        pressure: 0,
        clientX: 160,
        clientY: 240,
      });
      nowVal = 2040;
      dispatchPointer(liveCanvas, 'pointerdown', {
        pointerId: 2,
        pointerType: 'pen',
        button: 0,
        buttons: 1,
        pressure: 0,
        clientX: 160,
        clientY: 240,
      });
      nowVal = 2080;
      dispatchPointer(liveCanvas, 'pointerup', {
        pointerId: 2,
        pointerType: 'pen',
        button: 0,
        buttons: 0,
        pressure: 0,
        clientX: 160,
        clientY: 240,
      });
    });

    expect(eraseSpy).toHaveBeenCalledTimes(1);
    expect(commitSpy).not.toHaveBeenCalled();
  });

  it('PageCanvas batches coalesced eraser redraws cleanly via requestAnimationFrame', () => {
    const stroke1: Stroke = {
      id: 'stk_batch_1',
      tool: 'fountain',
      color: '#1e293b',
      size: 4,
      opacity: 1,
      points: [
        { x: 0.1, y: 0.25, p: 0.5, t: 0 },
        { x: 0.3, y: 0.25, p: 0.5, t: 10 },
      ],
      bbox: [0.09, 0.24, 0.31, 0.26],
    };
    const stroke2: Stroke = {
      id: 'stk_batch_2',
      tool: 'fountain',
      color: '#1e293b',
      size: 4,
      opacity: 1,
      points: [
        { x: 0.4, y: 0.25, p: 0.5, t: 0 },
        { x: 0.7, y: 0.25, p: 0.5, t: 10 },
      ],
      bbox: [0.39, 0.24, 0.71, 0.26],
    };

    const clearRectSpy = vi.fn();
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(() => {
      const base = createCanvas2dStub(arcSpy) as unknown as Record<string, unknown>;
      return new Proxy(base, {
        get(target, prop) {
          if (prop === 'clearRect') return clearRectSpy;
          if (prop in target) return target[prop as string];
          return () => undefined;
        },
        set(target, prop, value) {
          target[prop as string] = value;
          return true;
        },
      }) as unknown as CanvasRenderingContext2D;
    });

    const rafQueue: FrameRequestCallback[] = [];
    const rafSpy = vi
      .spyOn(window, 'requestAnimationFrame')
      .mockImplementation((cb: FrameRequestCallback) => {
        rafQueue.push(cb);
        return rafQueue.length;
      });
    vi.spyOn(window, 'cancelAnimationFrame').mockImplementation(() => undefined);

    const eraseSpy = vi.fn();
    act(() => {
      renderPageCanvasElement(root, {
        activeTool: 'eraser',
        eraserMode: 'stroke',
        eraserSize: 24,
        strokes: [stroke1, stroke2],
        onEraseStrokes: eraseSpy,
      });
    });

    clearRectSpy.mockClear();
    rafSpy.mockClear();
    rafQueue.length = 0;

    const liveCanvas = container.querySelector('.page-layer-active')!;
    act(() => {
      dispatchPointer(liveCanvas, 'pointerdown', {
        pointerId: 1,
        pointerType: 'pen',
        button: 0,
        buttons: 1,
        pressure: 0.5,
        clientX: 20,
        clientY: 40,
      });
      // One pointermove containing 4 coalesced samples hitting both strokes
      dispatchPointer(liveCanvas, 'pointermove', {
        pointerId: 1,
        pointerType: 'pen',
        button: -1,
        buttons: 1,
        pressure: 0.5,
        clientX: 240,
        clientY: 150,
        coalescedEvents: [
          { clientX: 80, clientY: 150 },
          { clientX: 120, clientY: 150 },
          { clientX: 200, clientY: 150 },
          { clientX: 240, clientY: 150 },
        ],
      });
    });

    // Should queue only 1 rAF rather than redrawing ink canvas 4 times synchronously
    expect(rafSpy).toHaveBeenCalledTimes(1);
    expect(clearRectSpy).toHaveBeenCalledTimes(2); // 2 drawEraserCursor calls (down + move), 0 ink redraws yet

    act(() => {
      const cb = rafQueue.shift();
      cb?.(16);
    });
    expect(clearRectSpy).toHaveBeenCalledTimes(3); // Ink preview redrawn once on rAF flush

    act(() => {
      dispatchPointer(liveCanvas, 'pointerup', {
        pointerId: 1,
        pointerType: 'pen',
        button: 0,
        buttons: 0,
        pressure: 0,
        clientX: 240,
        clientY: 150,
      });
    });

    expect(eraseSpy).toHaveBeenCalledTimes(1);
    expect(eraseSpy).toHaveBeenLastCalledWith('pg_spen_test', []);
  });

  it('navigates PDF hyperlinks cleanly via pen/eraser/touch long-press without element ring conflict, and 1-taps in hand mode', async () => {
    const sampleLink = {
      id: 'lnk_1',
      x: 0.2,
      y: 0.2,
      w: 0.3,
      h: 0.1,
      targetPdfPageNumber: 3,
    };
    const separateImg: ImageElement = {
      id: 'el_img_separate',
      kind: 'image',
      x: 0.2,
      y: 0.6,
      w: 0.3,
      h: 0.2,
      rotation: 0,
      dataUrl: 'data:image/png;base64,iVBORw0KGgo=',
    };

    vi.spyOn(pdfLoader, 'extractPdfLinks').mockResolvedValue([sampleLink]);
    vi.spyOn(pdfLoader, 'renderPdfPageToCanvas').mockResolvedValue(
      {} as Awaited<ReturnType<typeof pdfLoader.renderPdfPageToCanvas>>,
    );

    const navigateSpy = vi.fn();
    const holdSpy = vi.fn();
    const selectSpy = vi.fn();
    const pdfPageRef: PageRef = { ...SAMPLE_PAGE_REF, sourceType: 'pdf', pdfPageNumber: 1 };
    const fakeDoc = {} as unknown as PDFDocumentProxy;

    vi.useFakeTimers();
    try {
      // 1. Fountain pen long-press on PDF link emits kind='link' hold ring & navigates
      await act(async () => {
        renderPageCanvasElement(root, {
          pageRef: pdfPageRef,
          pdfDoc: fakeDoc,
          activeTool: 'fountain',
          palmRejection: true,
          elements: [separateImg],
          onNavigateLink: navigateSpy,
          onLinkHoldStateChange: holdSpy,
          onSelectElement: selectSpy,
        });
      });

      const liveCanvas = container.querySelector('.page-layer-active')!;
      act(() => {
        dispatchPointer(liveCanvas, 'pointerdown', {
          pointerId: 1,
          pointerType: 'pen',
          button: 0,
          buttons: 1,
          pressure: 0.4,
          clientX: 140,
          clientY: 150,
        });
        vi.advanceTimersByTime(450);
      });

      expect(holdSpy).toHaveBeenCalledWith({ x: 140, y: 150, kind: 'link' });
      expect(navigateSpy).toHaveBeenCalledWith(sampleLink, pdfPageRef.pageId);
      expect(holdSpy).toHaveBeenLastCalledWith(null);

      // Clean lift
      act(() => {
        dispatchPointer(liveCanvas, 'pointerup', {
          pointerId: 1,
          pointerType: 'pen',
          button: 0,
          buttons: 0,
          pressure: 0,
          clientX: 140,
          clientY: 150,
        });
      });

      // 2. Palm-rejected finger long-press on PDF link navigates; hold on element emits kind='element'
      navigateSpy.mockClear();
      holdSpy.mockClear();
      act(() => {
        dispatchPointer(liveCanvas, 'pointerdown', {
          pointerId: 8,
          pointerType: 'touch',
          button: 0,
          buttons: 1,
          pressure: 0.2,
          clientX: 140,
          clientY: 150,
        });
        vi.advanceTimersByTime(450);
      });
      expect(holdSpy).toHaveBeenCalledWith({ x: 140, y: 150, kind: 'link' });
      expect(navigateSpy).toHaveBeenCalledTimes(1);

      act(() => {
        dispatchPointer(liveCanvas, 'pointerup', {
          pointerId: 8,
          pointerType: 'touch',
          button: 0,
          buttons: 0,
          pressure: 0,
          clientX: 140,
          clientY: 150,
        });
      });

      // Element hold emits kind='element'
      holdSpy.mockClear();
      selectSpy.mockClear();
      act(() => {
        dispatchPointer(liveCanvas, 'pointerdown', {
          pointerId: 9,
          pointerType: 'touch',
          button: 0,
          buttons: 1,
          pressure: 0.2,
          clientX: 140,
          clientY: 400,
        });
        vi.advanceTimersByTime(450);
      });
      expect(holdSpy).toHaveBeenCalledWith({ x: 140, y: 400, kind: 'element' });
      expect(selectSpy).toHaveBeenCalledWith('el_img_separate');
      act(() => {
        dispatchPointer(liveCanvas, 'pointerup', {
          pointerId: 9,
          pointerType: 'touch',
          button: 0,
          buttons: 0,
          pressure: 0,
          clientX: 140,
          clientY: 400,
        });
      });

      // 3. Hand tool mode allows 1-tap click on .pdf-link-hotspot
      navigateSpy.mockClear();
      await act(async () => {
        renderPageCanvasElement(root, {
          pageRef: pdfPageRef,
          pdfDoc: fakeDoc,
          activeTool: 'hand',
          readOnlyMode: false,
          elements: [separateImg],
          onNavigateLink: navigateSpy,
        });
      });

      const hotspot = container.querySelector('.pdf-link-hotspot') as HTMLButtonElement;
      expect(hotspot).not.toBeNull();
      act(() => {
        hotspot.click();
      });
      expect(navigateSpy).toHaveBeenCalledWith(sampleLink, pdfPageRef.pageId);
    } finally {
      vi.useRealTimers();
    }
  });

  it('EditorView S Pen one-shot arms pill cleanly on hover, cancels on 2nd hover, and erases 1 stroke before auto-returning to pen', () => {
    const strokeA: Stroke = {
      id: 'stk_oneshot_a',
      tool: 'fountain',
      color: '#1e293b',
      size: 4,
      opacity: 1,
      points: [
        { x: 0.25, y: 0.4, p: 0.5, t: 0 },
        { x: 0.55, y: 0.4, p: 0.5, t: 10 },
      ],
      bbox: [0.24, 0.39, 0.56, 0.41],
    };
    const notebook: NotebookMeta = {
      schemaVersion: SYNCOTE_SCHEMA_VERSION,
      id: 'nb_oneshot',
      title: 'One Shot Test',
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
      settings: {
        ...DEFAULT_SETTINGS,
        sPenButtonAction: 'one-shot',
        eraserMode: 'stroke',
        eraserSize: 24,
      },
      activeTool: 'ballpoint',
      lastPenTool: 'ballpoint',
      sPenOneShotArmed: false,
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
          strokes: [strokeA],
          elements: [],
        },
      },
    });

    act(() => {
      root.render(<EditorView notebook={notebook} />);
    });

    const liveCanvas = container.querySelector('.page-layer-active') as HTMLCanvasElement;
    expect(liveCanvas).not.toBeNull();
    arcSpy.mockClear();

    // 1. Hover button press arms one-shot pill without drawing hover circle
    act(() => {
      dispatchPointer(liveCanvas, 'pointermove', {
        pointerId: 1,
        pointerType: 'pen',
        button: -1,
        buttons: 1,
        pressure: 0,
        clientX: 160,
        clientY: 240,
      });
    });

    expect(useAppStore.getState().sPenOneShotArmed).toBe(true);
    expect(container.querySelector('#spen-oneshot-pill')).not.toBeNull();
    expect(arcSpy).not.toHaveBeenCalled();

    // 2. Release & 2nd hover press cancels one-shot mode cleanly
    act(() => {
      nowVal = 1080;
      dispatchPointer(liveCanvas, 'pointermove', {
        pointerId: 1,
        pointerType: 'pen',
        button: -1,
        buttons: 0,
        pressure: 0,
        clientX: 160,
        clientY: 240,
      });
      nowVal = 1160;
      dispatchPointer(liveCanvas, 'pointermove', {
        pointerId: 1,
        pointerType: 'pen',
        button: -1,
        buttons: 1,
        pressure: 0,
        clientX: 160,
        clientY: 240,
      });
    });

    expect(useAppStore.getState().sPenOneShotArmed).toBe(false);
    expect(container.querySelector('#spen-oneshot-pill')).toBeNull();

    // 3. Re-arm, release hover button & even leave canvas (as Chrome does), then rub strokeA -> erases & auto-returns to pen
    act(() => {
      nowVal = 1220;
      dispatchPointer(liveCanvas, 'pointermove', {
        pointerId: 1,
        pointerType: 'pen',
        button: -1,
        buttons: 0,
        pressure: 0,
        clientX: 160,
        clientY: 240,
      });
      nowVal = 1300;
      dispatchPointer(liveCanvas, 'pointermove', {
        pointerId: 1,
        pointerType: 'pen',
        button: -1,
        buttons: 1,
        pressure: 0,
        clientX: 160,
        clientY: 240,
      });
      nowVal = 1380;
      dispatchPointer(liveCanvas, 'pointermove', {
        pointerId: 1,
        pointerType: 'pen',
        button: -1,
        buttons: 0,
        pressure: 0,
        clientX: 160,
        clientY: 240,
      });
      dispatchPointer(liveCanvas, 'pointerleave', {
        pointerId: 1,
        pointerType: 'pen',
        button: -1,
        buttons: 0,
        pressure: 0,
        clientX: 160,
        clientY: 240,
      });
    });

    expect(useAppStore.getState().sPenOneShotArmed).toBe(true);
    expect(container.querySelector('#spen-oneshot-pill')).not.toBeNull();

    act(() => {
      nowVal = 1900;
      dispatchPointer(liveCanvas, 'pointerdown', {
        pointerId: 2,
        pointerType: 'pen',
        button: 0,
        buttons: 1,
        pressure: 0.4,
        clientX: 160,
        clientY: 240,
      });
      nowVal = 1960;
      dispatchPointer(liveCanvas, 'pointerup', {
        pointerId: 2,
        pointerType: 'pen',
        button: 0,
        buttons: 0,
        pressure: 0,
        clientX: 160,
        clientY: 240,
      });
    });

    expect(useAppStore.getState().pagesData[SAMPLE_PAGE_REF.pageId]?.strokes).toEqual([]);
    expect(useAppStore.getState().sPenOneShotArmed).toBe(false);
    expect(useAppStore.getState().activeTool).toBe('ballpoint');
    expect(container.querySelector('#spen-oneshot-pill')).toBeNull();

    // 4. Subsequent normal pen stroke commits ink immediately
    act(() => {
      nowVal = 2100;
      dispatchPointer(liveCanvas, 'pointerdown', {
        pointerId: 3,
        pointerType: 'pen',
        button: 0,
        buttons: 1,
        pressure: 0.5,
        clientX: 120,
        clientY: 120,
      });
      nowVal = 2140;
      dispatchPointer(liveCanvas, 'pointermove', {
        pointerId: 3,
        pointerType: 'pen',
        button: -1,
        buttons: 1,
        pressure: 0.5,
        clientX: 180,
        clientY: 120,
      });
      nowVal = 2180;
      dispatchPointer(liveCanvas, 'pointerup', {
        pointerId: 3,
        pointerType: 'pen',
        button: 0,
        buttons: 0,
        pressure: 0,
        clientX: 180,
        clientY: 120,
      });
    });

    const afterStrokes = useAppStore.getState().pagesData[SAMPLE_PAGE_REF.pageId]?.strokes ?? [];
    expect(afterStrokes.length).toBe(1);
    expect(afterStrokes[0]?.tool).toBe('ballpoint');
  });

  it('PageCanvas contact-erase allows consecutive erase strokes within 80ms of pointerup', () => {
    const strokeA: Stroke = {
      id: 'stk_consec_1',
      tool: 'fountain',
      color: '#1e293b',
      size: 4,
      opacity: 1,
      points: [
        { x: 0.2, y: 0.25, p: 0.5, t: 0 },
        { x: 0.4, y: 0.25, p: 0.5, t: 10 },
      ],
      bbox: [0.19, 0.24, 0.41, 0.26],
    };
    const strokeB: Stroke = {
      id: 'stk_consec_2',
      tool: 'fountain',
      color: '#1e293b',
      size: 4,
      opacity: 1,
      points: [
        { x: 0.2, y: 0.65, p: 0.5, t: 0 },
        { x: 0.4, y: 0.65, p: 0.5, t: 10 },
      ],
      bbox: [0.19, 0.64, 0.41, 0.66],
    };

    const eraseSpy = vi.fn();
    let nowVal = 1000;
    vi.spyOn(performance, 'now').mockImplementation(() => nowVal);

    act(() => {
      renderPageCanvasElement(root, {
        strokes: [strokeA, strokeB],
        eraserMode: 'stroke',
        eraserSize: 24,
        sPenButtonAction: 'contact-erase',
        onEraseStrokes: eraseSpy,
      });
    });

    const liveCanvas = container.querySelector('.page-layer-active')!;

    // Stroke 1 erase at y=0.25 (150px)
    act(() => {
      dispatchPointer(liveCanvas, 'pointermove', {
        pointerId: 1,
        pointerType: 'pen',
        button: -1,
        buttons: 1,
        pressure: 0,
        clientX: 120,
        clientY: 150,
      });
      nowVal = 1040;
      dispatchPointer(liveCanvas, 'pointerdown', {
        pointerId: 1,
        pointerType: 'pen',
        button: 0,
        buttons: 1,
        pressure: 0.4,
        clientX: 120,
        clientY: 150,
      });
      nowVal = 1080;
      dispatchPointer(liveCanvas, 'pointerup', {
        pointerId: 1,
        pointerType: 'pen',
        button: 0,
        buttons: 0,
        pressure: 0,
        clientX: 120,
        clientY: 150,
      });
    });

    expect(eraseSpy).toHaveBeenCalledTimes(1);
    expect(eraseSpy).toHaveBeenLastCalledWith('pg_spen_test', [strokeB]);

    // Update props with remaining strokeB, then start 2nd erase stroke only 60ms after pointerup (<120ms cooldown)
    act(() => {
      renderPageCanvasElement(root, {
        strokes: [strokeB],
        eraserMode: 'stroke',
        eraserSize: 24,
        sPenButtonAction: 'contact-erase',
        onEraseStrokes: eraseSpy,
      });
    });

    act(() => {
      nowVal = 1140;
      dispatchPointer(liveCanvas, 'pointermove', {
        pointerId: 2,
        pointerType: 'pen',
        button: -1,
        buttons: 1,
        pressure: 0,
        clientX: 120,
        clientY: 390,
      });
      nowVal = 1170;
      dispatchPointer(liveCanvas, 'pointerdown', {
        pointerId: 2,
        pointerType: 'pen',
        button: 0,
        buttons: 1,
        pressure: 0.4,
        clientX: 120,
        clientY: 390,
      });
      nowVal = 1200;
      dispatchPointer(liveCanvas, 'pointerup', {
        pointerId: 2,
        pointerType: 'pen',
        button: 0,
        buttons: 0,
        pressure: 0,
        clientX: 120,
        clientY: 390,
      });
    });

    expect(eraseSpy).toHaveBeenCalledTimes(2);
    expect(eraseSpy).toHaveBeenLastCalledWith('pg_spen_test', []);
  });

  it('PageCanvas contact-erase bridges via touchstart when pointerdown is dropped while ignoring finger touches and normal pointerdown', () => {
    const strokeA: Stroke = {
      id: 'stk_touch_bridge',
      tool: 'fountain',
      color: '#1e293b',
      size: 4,
      opacity: 1,
      points: [
        { x: 0.25, y: 0.4, p: 0.5, t: 0 },
        { x: 0.55, y: 0.4, p: 0.5, t: 10 },
      ],
      bbox: [0.24, 0.39, 0.56, 0.41],
    };

    const makeTouchList = (items: Array<Record<string, unknown>>) => {
      const list: Record<string | number, unknown> = {
        length: items.length,
        item: (idx: number) => items[idx] ?? null,
      };
      items.forEach((it, idx) => {
        list[idx] = it;
      });
      return list;
    };

    const dispatchTouch = (
      target: Element,
      type: 'touchstart' | 'touchmove' | 'touchend' | 'touchcancel',
      touchesArr: Array<Record<string, unknown>>,
      changedArr: Array<Record<string, unknown>>,
    ) => {
      const ev = new Event(type, { bubbles: true, cancelable: true });
      Object.defineProperties(ev, {
        touches: { value: makeTouchList(touchesArr), configurable: true },
        changedTouches: { value: makeTouchList(changedArr), configurable: true },
      });
      target.dispatchEvent(ev);
      return ev;
    };

    const eraseSpy = vi.fn();
    let nowVal = 1000;
    vi.spyOn(performance, 'now').mockImplementation(() => nowVal);

    act(() => {
      renderPageCanvasElement(root, {
        strokes: [strokeA],
        eraserMode: 'stroke',
        eraserSize: 24,
        sPenButtonAction: 'contact-erase',
        onEraseStrokes: eraseSpy,
      });
    });

    const liveCanvas = container.querySelector('.page-layer-active')!;

    // 1. Direct finger touch while contact-erase is armed must NOT trigger touch erase
    act(() => {
      dispatchPointer(liveCanvas, 'pointermove', {
        pointerId: 1,
        pointerType: 'pen',
        button: -1,
        buttons: 1,
        pressure: 0,
        clientX: 160,
        clientY: 240,
      });
    });
    let fingerStartEv!: Event;
    act(() => {
      nowVal = 1040;
      fingerStartEv = dispatchTouch(
        liveCanvas,
        'touchstart',
        [{ identifier: 5, clientX: 160, clientY: 240, touchType: 'direct' }],
        [{ identifier: 5, clientX: 160, clientY: 240, touchType: 'direct' }],
      );
      dispatchTouch(
        liveCanvas,
        'touchend',
        [],
        [{ identifier: 5, clientX: 160, clientY: 240, touchType: 'direct' }],
      );
    });
    expect(fingerStartEv.defaultPrevented).toBe(false);
    expect(eraseSpy).not.toHaveBeenCalled();

    // 2. When Chrome drops pointerdown after hover+leave, stylus touchstart -> touchmove -> touchend erases cleanly
    let stylusStartEv!: Event;
    act(() => {
      nowVal = 1100;
      dispatchPointer(liveCanvas, 'pointermove', {
        pointerId: 2,
        pointerType: 'pen',
        button: -1,
        buttons: 1,
        pressure: 0,
        clientX: 100,
        clientY: 240,
      });
      dispatchPointer(liveCanvas, 'pointerleave', {
        pointerId: 2,
        pointerType: 'pen',
        button: -1,
        buttons: 0,
        pressure: 0,
        clientX: 100,
        clientY: 240,
      });
      nowVal = 1150;
      stylusStartEv = dispatchTouch(
        liveCanvas,
        'touchstart',
        [{ identifier: 7, clientX: 160, clientY: 240, touchType: 'stylus' }],
        [{ identifier: 7, clientX: 160, clientY: 240, touchType: 'stylus' }],
      );
      dispatchTouch(
        liveCanvas,
        'touchmove',
        [{ identifier: 7, clientX: 170, clientY: 240, touchType: 'stylus' }],
        [{ identifier: 7, clientX: 170, clientY: 240, touchType: 'stylus' }],
      );
      dispatchTouch(
        liveCanvas,
        'touchend',
        [],
        [{ identifier: 7, clientX: 170, clientY: 240, touchType: 'stylus' }],
      );
    });
    expect(stylusStartEv.defaultPrevented).toBe(true);
    expect(eraseSpy).toHaveBeenCalledTimes(1);
    expect(eraseSpy).toHaveBeenLastCalledWith('pg_spen_test', []);

    // 3. When pointerdown fires normally (e.g. Samsung Internet), subsequent touchstart stays inert (no double erase)
    eraseSpy.mockClear();
    let redundantTouchStart!: Event;
    act(() => {
      nowVal = 2000;
      dispatchPointer(liveCanvas, 'pointermove', {
        pointerId: 3,
        pointerType: 'pen',
        button: -1,
        buttons: 1,
        pressure: 0,
        clientX: 160,
        clientY: 240,
      });
      nowVal = 2040;
      dispatchPointer(liveCanvas, 'pointerdown', {
        pointerId: 3,
        pointerType: 'pen',
        button: 0,
        buttons: 1,
        pressure: 0.4,
        clientX: 160,
        clientY: 240,
      });
      redundantTouchStart = dispatchTouch(
        liveCanvas,
        'touchstart',
        [{ identifier: 8, clientX: 160, clientY: 240, touchType: 'stylus' }],
        [{ identifier: 8, clientX: 160, clientY: 240, touchType: 'stylus' }],
      );
      dispatchTouch(
        liveCanvas,
        'touchend',
        [],
        [{ identifier: 8, clientX: 160, clientY: 240, touchType: 'stylus' }],
      );
      nowVal = 2080;
      dispatchPointer(liveCanvas, 'pointerup', {
        pointerId: 3,
        pointerType: 'pen',
        button: 0,
        buttons: 0,
        pressure: 0,
        clientX: 160,
        clientY: 240,
      });
    });
    expect(redundantTouchStart.defaultPrevented).toBe(false);
    expect(eraseSpy).toHaveBeenCalledTimes(1);
  });

  it('opens ImageCropModal immediately when pasting a clipboard image in EditorView, while respecting text inputs and fresh internal lasso copies', () => {
    const landscapePage: PageRef = {
      pageId: 'pg_paste_test',
      sourceType: 'template',
      template: 'grid',
      widthPt: 1024,
      heightPt: 768,
      rotation: 0,
    };
    const notebook: NotebookMeta = {
      schemaVersion: SYNCOTE_SCHEMA_VERSION,
      id: 'nb_paste_test',
      title: 'Paste Flow Test',
      folderId: null,
      tags: [],
      favorite: false,
      isPrimaryDiary: false,
      coverColor: '#334155',
      viewMode: 'single',
      hasSourcePdf: false,
      pages: [landscapePage],
      dateMap: {},
      createdAt: 1,
      updatedAt: 1,
    };

    const sampleStroke: Stroke = {
      id: 's_clip',
      tool: 'fountain',
      color: '#1e293b',
      size: 3,
      opacity: 1,
      points: [
        { x: 0.2, y: 0.2, p: 0.5, t: 0 },
        { x: 0.3, y: 0.3, p: 0.5, t: 20 },
      ],
      bbox: [0.19, 0.19, 0.31, 0.31],
    };

    useAppStore.setState({
      settings: { ...DEFAULT_SETTINGS },
      settingsOpen: false,
      pendingCropFile: null,
      recropTarget: null,
      clipboard: null,
      readOnlyMode: true,
      activeTool: 'fountain',
      lassoSelection: {
        pageId: landscapePage.pageId,
        strokeIds: ['s_clip'],
        elementIds: [],
        bbox: [0.19, 0.19, 0.31, 0.31],
      },
      notebooks: [notebook],
      activeNotebookId: notebook.id,
      currentPageId: landscapePage.pageId,
      pagesData: {
        [landscapePage.pageId]: {
          schemaVersion: SYNCOTE_SCHEMA_VERSION,
          pageId: landscapePage.pageId,
          notebookId: notebook.id,
          revision: 1,
          updatedAt: 1,
          strokes: [sampleStroke],
          elements: [],
        },
      },
    });

    act(() => {
      root.render(<EditorView notebook={notebook} />);
    });

    const pastedPng = new File([new Uint8Array([137, 80, 78, 71])], 'screenshot.png', {
      type: 'image/png',
    });
    const makePasteEvent = (withImage: boolean, target?: HTMLElement) => {
      const ev = new Event('paste', { bubbles: true, cancelable: true }) as ClipboardEvent;
      Object.defineProperty(ev, 'clipboardData', {
        value: {
          items: withImage
            ? [{ kind: 'file', type: 'image/png', getAsFile: () => pastedPng }]
            : [],
          files: withImage ? [pastedPng] : [],
          getData: () => '',
        },
      });
      if (target) {
        act(() => {
          target.dispatchEvent(ev);
        });
      } else {
        act(() => {
          window.dispatchEvent(ev);
        });
      }
      return ev;
    };

    // 1. Pasting while typing inside an <input> must NOT hijack text paste
    const inputEl = document.createElement('input');
    document.body.appendChild(inputEl);
    inputEl.focus();
    const inputPaste = makePasteEvent(true, inputEl);
    expect(inputPaste.defaultPrevented).toBe(false);
    expect(useAppStore.getState().pendingCropFile).toBeNull();
    inputEl.remove();

    // 2. Pasting an image on canvas opens ImageCropModal immediately and exits read-only mode
    const imgPaste = makePasteEvent(true);
    expect(imgPaste.defaultPrevented).toBe(true);
    expect(useAppStore.getState().pendingCropFile).toBe(pastedPng);
    expect(useAppStore.getState().readOnlyMode).toBe(false);
    expect(document.body.textContent).toContain('이미지 자르기 및 삽입');

    // Close modal and re-select lasso before checking Lasso priority flow
    act(() => {
      useAppStore.setState({
        pendingCropFile: null,
        activeTool: 'lasso',
        lassoSelection: {
          pageId: landscapePage.pageId,
          strokeIds: ['s_clip'],
          elementIds: [],
          bbox: [0.19, 0.19, 0.31, 0.31],
        },
      });
    });

    // 3. Ctrl+C inside EditorView prioritizes internal Lasso copy on immediate paste
    expect(useAppStore.getState().pagesData[landscapePage.pageId]?.strokes).toHaveLength(1);
    act(() => {
      window.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'c', ctrlKey: true, bubbles: true, cancelable: true }),
      );
    });
    expect(useAppStore.getState().clipboard?.strokes).toHaveLength(1);
    makePasteEvent(true);
    expect(useAppStore.getState().pendingCropFile).toBeNull();
    expect(useAppStore.getState().pagesData[landscapePage.pageId]?.strokes).toHaveLength(2);

    // 4. After window regains focus (user copied an image outside app), paste opens ImageCropModal again
    act(() => {
      window.dispatchEvent(new Event('focus'));
    });
    makePasteEvent(true);
    expect(useAppStore.getState().pendingCropFile).toBe(pastedPng);
    expect(useAppStore.getState().pagesData[landscapePage.pageId]?.strokes).toHaveLength(2);
  });
});
