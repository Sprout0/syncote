import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { PageCanvas } from '../components/editor/PageCanvas.tsx';
import { DEFAULT_SETTINGS } from '../db/defaults.ts';
import { canLock, isLocked } from '../engine/elementLock.ts';
import { selectItemsInLasso } from '../engine/lasso.ts';
import { useAppStore } from '../store/useAppStore.ts';
import type { ActiveTool, PageElement, PageRef } from '../types/schema.ts';

vi.mock('../db/storage.ts', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../db/storage.ts')>()),
  savePageData: vi.fn().mockResolvedValue(undefined),
}));

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const PAGE: PageRef = { pageId: 'pg', kind: 'template', template: 'plain', widthPt: 400, heightPt: 600, rotation: 0 } as unknown as PageRef;
const box = { x: 0.1, y: 0.2, w: 0.5, h: 0.4, rotation: 0 };
const photo = (id: string, extra = {}): PageElement => ({ id, kind: 'image', dataUrl: 'data:image/png;base64,iVBORw0KGgo=', ...box, ...extra });
const tape = (id: string, extra = {}): PageElement => ({ id, kind: 'tape', color: '#f00', pattern: 'solid', revealed: false, ...box, ...extra });
const checklist = (id: string, extra = {}): PageElement => ({
  id, kind: 'text', mode: 'checklist', text: '', checklist: [{ id: 'c1', text: '물 사기', checked: false }],
  fontFamily: 'sans', fontSize: 16, color: '#111', backgroundColor: 'transparent', bold: false, italic: false, align: 'left', ...box, ...extra,
});
const S = () => useAppStore.getState();
const els = () => S().pagesData.pg.elements ?? [];

let host: HTMLDivElement;
let root: Root;
/** Every pointerdown that reached the page's parent, where the browser/viewport pans */
let reachedViewport: string[];

function Harness() {
  const s = useAppStore();
  const noop = () => undefined;
  return (
    <PageCanvas
      pageRef={PAGE} pdfDoc={null} cssWidth={400} cssHeight={600} zoom={1}
      readOnlyMode={s.readOnlyMode} activeTool={s.activeTool} penConfigs={DEFAULT_SETTINGS.penConfigs}
      eraserMode="stroke" eraserSize={24} highlighterOnlyEraser={false} straightLineHighlighter shapeSnapEnabled={false}
      sPenButtonAction="off" tapeColor="#f00" tapePattern="solid" textDefaults={DEFAULT_SETTINGS.textDefaults}
      palmRejection isNightInverted={false} strokes={s.pagesData.pg.strokes} elements={s.pagesData.pg.elements ?? []}
      lazyLoad={false} isCurrentPage zoomWindowOpen={false} zoomBox={{ x: 0, y: 0, w: 0.1, h: 0.1 }}
      lassoSelection={s.lassoSelection} editingTextId={s.editingTextId} selectedElementId={s.selectedElementId}
      onCommitStroke={(p, st) => s.applyPageSnapshot(p, [...S().pagesData.pg.strokes, st], els(), true)}
      onEraseStrokes={noop} onToggleSPenEraser={noop} onApplyPageSnapshot={s.applyPageSnapshot}
      onAddElement={s.addPageElement} onUpdateElement={s.updatePageElement} onDeleteElement={s.deletePageElement}
      onSetElementsLocked={s.setElementsLocked} onToggleTapeReveal={s.toggleMaskingTapeReveal}
      onSelectElement={s.setSelectedElementId} onStartEditText={s.setEditingTextId} onStopEditText={noop}
      onRecropImage={noop} onRequestImagePicker={noop} onSetLassoSelection={s.setLassoSelection} onSetClipboard={s.setClipboard}
      onSaveVectorSticker={noop} onMoveZoomBox={noop} onShowToast={noop} onNavigateLink={noop} onLinkHoldStateChange={noop}
    />
  );
}

const fire = (target: Element, type: string, x: number, y: number, pointerType = 'touch') =>
  act(() => {
    const ev = new MouseEvent(type, { bubbles: true, cancelable: true, clientX: x, clientY: y });
    Object.defineProperties(ev, {
      pointerId: { value: 1 }, pointerType: { value: pointerType }, buttons: { value: 1 }, pressure: { value: 0.5 },
      getCoalescedEvents: { value: () => [] },
    });
    target.dispatchEvent(ev);
  });
const drag = (target: Element, dx: number, pointerType?: string) => {
  fire(target, 'pointerdown', 100, 200, pointerType);
  for (let i = 1; i <= 5; i++) fire(target, 'pointermove', 100 + (dx * i) / 5, 200, pointerType);
  fire(target, 'pointerup', 100 + dx, 200, pointerType);
};
const boxOf = (id: string) => host.querySelector<HTMLElement>(`[data-element-id="${id}"]`)!;
const byLabel = (label: string) => host.querySelector<HTMLButtonElement>(`[aria-label="${label}"]`);
const click = (el: Element) => act(() => void el.dispatchEvent(new MouseEvent('click', { bubbles: true })));

function show(elements: PageElement[], activeTool: ActiveTool = 'hand') {
  act(() => {
    useAppStore.setState({
      activeNotebookId: 'nb', currentPageId: 'pg', activeTool, readOnlyMode: false, historyByPage: {},
      selectedElementId: null, editingTextId: null, lassoSelection: null, clipboard: null,
      pagesData: { pg: { schemaVersion: 1, pageId: 'pg', notebookId: 'nb', revision: 1, updatedAt: 1, strokes: [], elements } },
    });
    root.render(<Harness />);
  });
}

beforeEach(() => {
  reachedViewport = [];
  host = document.createElement('div');
  host.addEventListener('pointerdown', (e) => reachedViewport.push((e.target as Element).className));
  document.body.appendChild(host);
  const inner = host.appendChild(document.createElement('div'));
  root = createRoot(inner);
  const noop = () => undefined;
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(
    () => new Proxy({} as Record<string, unknown>, { get: (t, p) => (p in t ? t[p as string] : noop), set: (t, p, v) => { t[p as string] = v; return true; } }) as unknown as CanvasRenderingContext2D,
  );
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(
    () => ({ left: 0, top: 0, width: 400, height: 600, right: 400, bottom: 600, x: 0, y: 0, toJSON: () => ({}) }) as DOMRect,
  );
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.restoreAllMocks();
});

describe('locked objects', () => {
  it('only pictures, stickers, text and tape can be locked', () => {
    expect([photo('a'), tape('t'), checklist('c')].every(canLock)).toBe(true);
    expect(canLock({ id: 'l', kind: 'link', linkPageId: 'x', ...box } as PageElement)).toBe(false);
    expect(isLocked(photo('a'))).toBe(false);
    expect(isLocked(photo('a', { locked: true }))).toBe(true);
  });

  it('the lasso skips them', () => {
    const all = [{ x: 0, y: 0 }, { x: 1, y: 0 }, { x: 1, y: 1 }, { x: 0, y: 1 }];
    expect(selectItemsInLasso(all, [], [photo('locked', { locked: true }), photo('free')]).elementIds).toEqual(['free']);
  });

  it('dragging one with the hand tool leaves it in place and lets the page pan', () => {
    show([photo('a', { locked: true })]);
    drag(boxOf('a'), 80);
    expect(els()[0].x).toBe(0.1);
    expect(S().selectedElementId).toBeNull();
    expect(reachedViewport).toHaveLength(1);
    expect(boxOf('a').classList.contains('is-locked')).toBe(true);
    // The same drag moves it once unlocked, and does not pan
    act(() => S().setElementsLocked('pg', ['a'], false));
    drag(boxOf('a'), 80);
    expect(els()[0].x).toBeCloseTo(0.3);
    expect(reachedViewport).toHaveLength(1);
  });

  it('a hand tap offers only unlocking; a second tap hides it', () => {
    show([photo('a', { locked: true })]);
    drag(boxOf('a'), 0);
    expect(byLabel('잠금 해제')).toBeTruthy();
    expect(host.querySelectorAll('.element-floating-bar button')).toHaveLength(1);
    expect(host.querySelector('.el-handle-resize, .el-handle-rotate')).toBeNull();
    drag(boxOf('a'), 0);
    expect(byLabel('잠금 해제')).toBeNull();
    drag(boxOf('a'), 0);
    click(byLabel('잠금 해제')!);
    expect(isLocked(els()[0])).toBe(false);
    expect(byLabel('삭제') ?? host.querySelector('[title="삭제"]')).toBeTruthy();
  });

  it('locking from the bar can be undone and redone', () => {
    show([photo('a'), photo('b')]);
    act(() => S().setSelectedElementId('a'));
    click(byLabel('잠그기')!);
    expect(els().map(isLocked)).toEqual([true, false]);
    act(() => S().undo('pg'));
    expect(els().map(isLocked)).toEqual([false, false]);
    act(() => S().redo('pg'));
    expect(els().map(isLocked)).toEqual([true, false]);
  });

  it('locking an edited text box ends editing', () => {
    show([checklist('c')]);
    act(() => useAppStore.setState({ selectedElementId: 'c', editingTextId: 'c' }));
    click(byLabel('잠그기')!);
    expect(S().editingTextId).toBeNull();
    expect(host.querySelector('.el-checklist-input')).toBeNull();
  });

  it('a lasso selection is locked in one step and let go', () => {
    show([photo('a'), tape('t')], 'lasso');
    act(() => S().setLassoSelection({ pageId: 'pg', strokeIds: [], elementIds: ['a', 't'], bbox: [0.1, 0.2, 0.6, 0.6] }));
    click(host.querySelector('#btn-lasso-lock')!);
    expect(els().every(isLocked)).toBe(true);
    expect(S().lassoSelection).toBeNull();
    act(() => S().undo('pg'));
    expect(els().some(isLocked)).toBe(false);
  });

  it('locked tape still opens and closes by tapping', () => {
    show([tape('t', { locked: true })]);
    drag(boxOf('t'), 0);
    expect(els()[0]).toMatchObject({ revealed: true, locked: true });
    drag(boxOf('t'), 80);
    expect(els()[0]).toMatchObject({ revealed: true, x: 0.1 });
    drag(boxOf('t'), 0);
    expect(els()[0]).toMatchObject({ revealed: false });
  });

  it('a locked checklist can still be ticked, and its text not edited', () => {
    show([checklist('c', { locked: true })]);
    click(byLabel('체크 토글')!);
    expect(els()[0]).toMatchObject({ checklist: [{ checked: true }], locked: true });
    drag(boxOf('c').querySelector('.el-checklist-label')!, 0);
    click(boxOf('c').querySelector('.el-checklist-label')!);
    expect(byLabel('잠금 해제')).toBeTruthy();
    expect(S().editingTextId).toBeNull();
  });

  it('the pen writes over a locked picture, even while its unlock bar shows', () => {
    vi.useFakeTimers();
    try {
      show([photo('a', { locked: true })], 'fountain');
      act(() => S().setSelectedElementId('a'));
      expect(boxOf('a').style.pointerEvents).toBe('none');
      expect(host.querySelector<HTMLElement>('.element-floating-bar')!.parentElement!.style.pointerEvents).toBe('auto');
      const canvas = host.querySelector('.page-layer-active')!;
      fire(canvas, 'pointerdown', 100, 200, 'pen');
      act(() => void vi.advanceTimersByTime(2000)); // a resting pen must not select it
      expect(S().selectedElementId).toBeNull();
      for (let i = 1; i <= 5; i++) fire(canvas, 'pointermove', 100 + i * 10, 200, 'pen');
      fire(canvas, 'pointerup', 150, 200, 'pen');
      expect(S().pagesData.pg.strokes).toHaveLength(1);
      // A finger held on it does offer unlocking
      fire(canvas, 'pointerdown', 100, 200, 'touch');
      act(() => void vi.advanceTimersByTime(2000));
      expect(S().selectedElementId).toBe('a');
    } finally {
      vi.useRealTimers();
    }
  });

  it('locking puts pictures and text under the ink, so writing on them shows; tape keeps covering', () => {
    show([photo('a'), checklist('c'), tape('t'), photo('b')], 'fountain');
    act(() => S().setElementsLocked('pg', ['a', 'c', 't'], true));
    expect(host.querySelector('.is-below-ink [data-element-id="a"] img')).toBeTruthy();
    expect(host.querySelector('.is-above-ink [data-element-id="a"]')).toBeNull();
    expect(Object.fromEntries(els().map((e) => [e.id, e.belowInk === true]))).toEqual({ a: true, c: true, t: false, b: false });
    act(() => S().undo('pg'));
    expect(els().map((e) => [e.id, isLocked(e), e.belowInk === true])).toEqual(
      ['a', 'c', 't', 'b'].map((id) => [id, false, false]),
    );
  });

  it('a finger held on a locked picture under the ink offers unlocking, and the pen still passes', () => {
    vi.useFakeTimers();
    try {
      show([photo('a', { locked: true, belowInk: true })], 'fountain');
      fire(host.querySelector('.page-layer-active')!, 'pointerdown', 100, 200, 'touch');
      act(() => void vi.advanceTimersByTime(2000));
      expect(byLabel('잠금 해제')).toBeTruthy();
      expect(host.querySelector<HTMLElement>('.is-above-ink [data-element-id="a"]')!.style.pointerEvents).toBe('none');
    } finally {
      vi.useRealTimers();
    }
  });

  it('the matching insert tool does not grab a locked object', () => {
    show([photo('a', { locked: true })], 'image');
    expect(boxOf('a').style.pointerEvents).toBe('none');
  });

  it('pasted copies are not locked', () => {
    show([photo('a', { locked: true })]);
    act(() => {
      S().setClipboard({ strokes: [], elements: els() });
      S().pasteClipboardToPage('pg');
    });
    expect(els().map(isLocked)).toEqual([true, false]);
  });
});
