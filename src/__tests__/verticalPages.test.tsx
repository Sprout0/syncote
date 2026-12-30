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
