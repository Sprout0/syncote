import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { SettingsModal } from '../components/common/SettingsModal.tsx';
import { PageCanvas } from '../components/editor/PageCanvas.tsx';
import { DEFAULT_SETTINGS } from '../db/defaults.ts';
import type { PageRef, Stroke } from '../types/schema.ts';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

function createCanvas2dStub(): CanvasRenderingContext2D {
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
      sPenButtonAction="auto"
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

describe('S Pen Settings diagnostics and PageCanvas pointer integration', () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);

    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(() => createCanvas2dStub());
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

  it('SettingsModal renders S Pen action selector and preserves pointerdown button in #spen-signal-tester', () => {
    act(() => {
      root.render(<SettingsModal />);
    });

    const selector = container.querySelector('#spen-action-selector');
    expect(selector).not.toBeNull();
    const activeBtn = selector?.querySelector('.segmented-btn.is-active');
    expect(activeBtn?.textContent).toBe('자동');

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

  it('PageCanvas toggles Pen <-> Eraser on quick S Pen hover button click', () => {
    const toggleSpy = vi.fn();
    let nowVal = 1000;
    vi.spyOn(performance, 'now').mockImplementation(() => nowVal);

    act(() => {
      renderPageCanvasElement(root, {
        sPenButtonAction: 'auto',
        onToggleSPenEraser: toggleSpy,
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
        clientX: 200,
        clientY: 150,
      });
      nowVal = 1150;
      dispatchPointer(liveCanvas, 'pointermove', {
        pointerId: 1,
        pointerType: 'pen',
        button: -1,
        buttons: 0,
        pressure: 0,
        clientX: 202,
        clientY: 151,
      });
    });

    expect(toggleSpy).toHaveBeenCalledTimes(1);
  });

  it('PageCanvas supports S Pen hover drag erase and hover-to-contact erase bridge', () => {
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
        sPenButtonAction: 'auto',
        onEraseStrokes: eraseSpy,
        onCommitStroke: commitSpy,
      });
    });

    const liveCanvas = container.querySelector('.page-layer-active')!;

    // 1. Hover drag erase across y=240 (0.4 * 600)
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
      nowVal = 2120;
      dispatchPointer(liveCanvas, 'pointermove', {
        pointerId: 1,
        pointerType: 'pen',
        button: -1,
        buttons: 0,
        pressure: 0,
        clientX: 220,
        clientY: 240,
      });
    });

    expect(eraseSpy).toHaveBeenCalledTimes(1);
    expect(eraseSpy).toHaveBeenLastCalledWith('pg_spen_test', []);

    // 2. Hover-to-contact bridge: hover button frame -> touch down on glass
    eraseSpy.mockClear();
    commitSpy.mockClear();
    nowVal = 3000;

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
      nowVal = 3040;
      dispatchPointer(liveCanvas, 'pointerdown', {
        pointerId: 1,
        pointerType: 'pen',
        button: 0,
        buttons: 1,
        pressure: 0.4,
        clientX: 160,
        clientY: 240,
      });
      nowVal = 3090;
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
  });
});
