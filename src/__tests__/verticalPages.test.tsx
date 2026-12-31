import 'fake-indexeddb/auto';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { EditorView } from '../components/editor/EditorView.tsx';
import { DEFAULT_SETTINGS } from '../db/defaults.ts';
import * as inkRenderer from '../engine/inkRenderer.ts';
import { useAppStore } from '../store/useAppStore.ts';
import {
  SYNCOTE_SCHEMA_VERSION,
  type NotebookMeta,
  type PageData,
  type PageRef,
  type Stroke,
} from '../types/schema.ts';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

/** Lets a test say which pages are within a given distance of the screen */
class FakeObserver {
  static all: FakeObserver[] = [];
  targets = new Set<Element>();
  callback: IntersectionObserverCallback;
  options: IntersectionObserverInit;
  constructor(callback: IntersectionObserverCallback, options: IntersectionObserverInit = {}) {
    this.callback = callback;
    this.options = options;
    FakeObserver.all.push(this);
  }
  observe(el: Element) {
    this.targets.add(el);
  }
  unobserve(el: Element) {
    this.targets.delete(el);
  }
  disconnect() {
    this.targets.clear();
  }
}

const stroke = (id: string): Stroke => ({
  id,
  tool: 'ballpoint',
  color: '#000000',
  size: 2,
  opacity: 1,
  points: [
    { x: 0.1, y: 0.1, p: 0.5, t: 0 },
    { x: 0.2, y: 0.2, p: 0.5, t: 8 },
  ],
  bbox: [0.1, 0.1, 0.2, 0.2],
  updatedAt: 1,
});

const page = (id: string): PageRef => ({
  pageId: id,
  sourceType: 'template',
  template: 'lined',
  widthPt: 595,
  heightPt: 842,
  rotation: 0,
  bookmarked: false,
});

const ids = Array.from({ length: 30 }, (_, i) => `v${i}`);

const pageData = (id: string, strokes: Stroke[]): PageData => ({
  schemaVersion: SYNCOTE_SCHEMA_VERSION,
  pageId: id,
  notebookId: 'nb_vertical',
  revision: 1,
  updatedAt: 1,
  strokes,
  elements: [],
});

describe('Vertical view', () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(async () => {
    FakeObserver.all = [];
    vi.stubGlobal('IntersectionObserver', FakeObserver);
    const ctx = new Proxy({}, { get: () => () => ({ data: [0, 0, 0, 0] }), set: () => true });
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(ctx as never);
    const notebook = {
      schemaVersion: SYNCOTE_SCHEMA_VERSION,
      id: 'nb_vertical',
      title: '긴 노트',
      folderId: null,
      tags: [],
      favorite: false,
      isPrimaryDiary: false,
      coverColor: '#2f6f62',
      viewMode: 'vertical',
      hasSourcePdf: false,
      pages: ids.map(page),
      dateMap: {},
      createdAt: 1,
      updatedAt: 1,
    } as unknown as NotebookMeta;
    useAppStore.setState({
      settings: { ...DEFAULT_SETTINGS },
      notebooks: [notebook],
      activeNotebookId: notebook.id,
      currentPageId: 'v0',
      activeTool: 'ballpoint',
      pagesData: Object.fromEntries(ids.map((id) => [id, pageData(id, [stroke(`s_${id}`)])])),
      historyByPage: {},
      lassoSelection: null,
      selectedElementId: null,
      editingTextId: null,
      searchHighlight: null,
      readOnlyMode: false,
    });
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
    await act(async () => root.render(<EditorView notebook={notebook} />));
  });

  afterEach(async () => {
    await act(async () => root.unmount());
    container.remove();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  /** Pages that were scrolled to, and how */
  const scrolls: string[] = [];
  const recordScrolls = () => {
    scrolls.length = 0;
    Element.prototype.scrollIntoView = function (this: HTMLElement, o) {
      scrolls.push(`${this.dataset.pageSlot} ${(o as ScrollIntoViewOptions).behavior ?? 'instant'}`);
    };
  };
  const reopen = async (currentPageId: string, viewMode = 'vertical') => {
    await act(async () => root.unmount());
    recordScrolls();
    useAppStore.setState((s) => ({ currentPageId, notebooks: s.notebooks.map((n) => ({ ...n, viewMode }) as NotebookMeta) }));
    root = createRoot(container);
    const Shown = () => <EditorView notebook={useAppStore((s) => s.notebooks[0])} />;
    await act(async () => root.render(<Shown />));
  };

  it('opens at the page last used, once', async () => {
    await reopen('v12');
    expect(scrolls).toEqual(['v12 instant']);
    // Writing on it or changing anything else does not move the view again
    await act(async () => useAppStore.setState({ zoom: 1.2 }));
    expect(scrolls).toHaveLength(1);
  });

  it('stays at the top for the first page', async () => {
    await reopen('v0');
    expect(scrolls).toEqual([]);
  });

  it('goes to the current page when the view changes to vertical', async () => {
    await reopen('v7', 'single');
    expect(scrolls).toEqual([]);
    await act(async () => useAppStore.setState((s) => ({ notebooks: s.notebooks.map((n) => ({ ...n, viewMode: 'vertical' as const })) })));
    expect(scrolls).toEqual(['v7 instant']);
  });

  it('brings a new current page into view, unless it is on the screen already', async () => {
    await reopen('v2');
    scrolls.length = 0;
    const rects = (tops: Record<string, number>) =>
      vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
        const top = tops[this.dataset.pageSlot ?? ''] ?? 0;
        return { top, bottom: top + 800, left: 0, right: 600, width: 600, height: 800, x: 0, y: top } as DOMRect;
      });
    rects({ v3: 500, v20: 9000 });
    await act(async () => useAppStore.setState({ currentPageId: 'v3' })); // e.g. written on
    expect(scrolls).toEqual([]);
    await act(async () => useAppStore.setState({ currentPageId: 'v20' })); // e.g. a page was added
    expect(scrolls).toEqual(['v20 smooth']);
    // A page just added is shown whole, even if its edge is on the screen
    scrolls.length = 0;
    rects({ v20: 0, added: 700 });
    await act(async () =>
      useAppStore.setState((s) => ({
        currentPageId: 'added',
        notebooks: s.notebooks.map((n) => ({ ...n, pages: n.pages.flatMap((p) => (p.pageId === 'v20' ? [p, page('added')] : [p])) })),
      })),
    );
    expect(scrolls).toEqual(['added smooth']);
  });

  /** Lays the pages out below each other in a screen that can change its size */
  const layOut = () => {
    let resized = () => {};
    vi.stubGlobal(
      'ResizeObserver',
      class {
        constructor(callback: () => void) {
          resized = callback;
        }
        observe() {}
        disconnect() {}
      },
    );
    const size = { w: 1180, h: 790 };
    vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockImplementation(() => size.w);
    vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockImplementation(() => size.h);
    const viewport = () => container.querySelector<HTMLElement>('.canvas-viewport')!;
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
      if (!this.dataset.pageSlot) return { top: 0, bottom: size.h, left: 0, right: size.w, width: size.w, height: size.h } as DOMRect;
      let top = -viewport().scrollTop;
      for (let el = this.previousElementSibling as HTMLElement | null; el; el = el.previousElementSibling as HTMLElement | null) {
        top += parseFloat(el.style.height);
      }
      const height = parseFloat(this.style.height);
      const width = parseFloat(this.style.width);
      return { top, bottom: top + height, left: 0, right: width, width, height } as DOMRect;
    });
    return {
      viewport,
      /** The page at the top of the screen, and how much of it is above, in % */
      atTop: () => {
        for (const slot of container.querySelectorAll<HTMLElement>('[data-page-slot]')) {
          const r = slot.getBoundingClientRect();
          if (r.bottom > 1) return `${slot.dataset.pageSlot} ${Math.round((-r.top / r.height) * 100)}`;
        }
        return '';
      },
      turn: (w: number, h: number) =>
        act(async () => {
          Object.assign(size, { w, h });
          resized();
        }),
    };
  };

  it('stays at the same place when the screen is turned or the fit changes', async () => {
    const screen = layOut();
    await reopen('v0');
    const height = () => parseFloat(container.querySelector<HTMLElement>('[data-page-slot]')!.style.height);
    const before = height();
    screen.viewport().scrollTop = before * 12.4;
    expect(screen.atTop()).toBe('v12 40');
    await screen.turn(820, 1100);
    expect(height()).not.toBe(before);
    expect(screen.atTop()).toBe('v12 40');
    await screen.turn(1180, 790);
    expect(screen.atTop()).toBe('v12 40');
    await act(async () => container.querySelector<HTMLElement>('#btn-fit-mode')!.click());
    expect(height()).not.toBe(before);
    expect(screen.atTop()).toBe('v12 40');
  });

  const drawn = () =>
    [...container.querySelectorAll('.page-frame')].map((el) => el.getAttribute('data-page-id'));

  /** Only these pages are near the screen now */
  const scrollTo = async (near: string[]) => {
    await act(async () => {
      for (const observer of FakeObserver.all) {
        const entries = [...observer.targets].flatMap((target) => {
          const id = (target as HTMLElement).dataset.pageSlot;
          return id ? [{ target, isIntersecting: near.includes(id) }] : [];
        });
        if (entries.length) observer.callback(entries as never, observer as never);
      }
    });
  };

  it('keeps room for every page but draws only the ones near the screen', async () => {
    expect(container.querySelectorAll('[data-page-slot]')).toHaveLength(30);
    expect(drawn()).toEqual(['v0']);
    await scrollTo(['v0', 'v1', 'v2']);
    expect(drawn()).toEqual(['v0', 'v1', 'v2']);
  });

  it('frees pages that scrolled far away and gives back their canvas memory', async () => {
    await scrollTo(['v0', 'v1', 'v2']);
    const canvas = container.querySelector<HTMLCanvasElement>('[data-page-id="v2"] canvas')!;
    expect(canvas.width).toBeGreaterThan(0);
    await scrollTo(['v10', 'v11']);
    expect(drawn()).toEqual(['v0', 'v10', 'v11']); // v0 is the current page
    expect(canvas.width).toBe(0);
  });

  it('keeps the page whose text is being edited or that has a selection', async () => {
    await scrollTo(['v4', 'v5']);
    const data = useAppStore.getState().pagesData;
    await act(async () =>
      useAppStore.setState({
        lassoSelection: { pageId: 'v4', strokeIds: ['s_v4'], elementIds: [], bbox: [0, 0, 1, 1] },
        editingTextId: 'txt',
        pagesData: {
          ...data,
          v5: { ...data.v5, elements: [{ id: 'txt', kind: 'link', x: 0, y: 0, w: 0.1, h: 0.1 } as never] },
        },
      }),
    );
    await scrollTo(['v20']);
    expect(drawn()).toEqual(['v0', 'v4', 'v5', 'v20']);
  });

  it('draws only the new stroke when one is added, and everything when one is removed', async () => {
    const spy = vi.spyOn(inkRenderer, 'renderStrokeToCanvas');
    const many = Array.from({ length: 50 }, (_, i) => stroke(`m${i}`));
    const setStrokes = (strokes: Stroke[]) =>
      act(async () =>
        useAppStore.setState((s) => ({ pagesData: { ...s.pagesData, v0: pageData('v0', strokes) } })),
      );
    await setStrokes(many);
    spy.mockClear();
    const added = stroke('new');
    await setStrokes([...many, added]);
    expect(spy.mock.calls.map((c) => c[1].id)).toEqual(['new']);
    spy.mockClear();
    await setStrokes([...many.slice(1), added]);
    expect(spy).toHaveBeenCalledTimes(50);
  });
});
