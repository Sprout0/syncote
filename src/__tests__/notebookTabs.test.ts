import 'fake-indexeddb/auto';
import { beforeEach, describe, expect, it } from 'vitest';
import { db, loadNotebookPages, savePageData } from '../db/storage.ts';
import {
  SessionStash,
  addTab,
  filterValidTabs,
  pageSignature,
  pruneStaleHistoryByPage,
  removeTab,
  restorableHistory,
} from '../engine/notebookTabs.ts';
import { resetNotebookSessionsForTests, useAppStore } from '../store/useAppStore.ts';
import { SYNCOTE_SCHEMA_VERSION, type NotebookMeta, type Stroke } from '../types/schema.ts';

const nbMeta = (id: string, pageIds: string[], extra: Partial<NotebookMeta> = {}): NotebookMeta =>
  ({
    schemaVersion: SYNCOTE_SCHEMA_VERSION,
    id,
    title: `노트 ${id}`,
    folderId: null,
    tags: [],
    favorite: false,
    isPrimaryDiary: false,
    coverColor: '#336699',
    viewMode: 'single',
    hasSourcePdf: false,
    pages: pageIds.map((pageId) => ({
      pageId,
      sourceType: 'template',
      template: 'lined',
      widthPt: 595,
      heightPt: 842,
      rotation: 0,
    })),
    dateMap: {},
    createdAt: 1,
    updatedAt: 1,
    ...extra,
  }) as NotebookMeta;

const stroke = (id: string): Stroke => ({
  id,
  tool: 'ballpoint',
  color: '#000000',
  size: 2,
  opacity: 1,
  points: [
    { x: 0.1, y: 0.1, p: 0.5, t: 0 },
    { x: 0.2, y: 0.2, p: 0.5, t: 10 },
  ],
  bbox: [0.1, 0.1, 0.2, 0.2],
});

describe('tab list helpers', () => {
  it('adds after the current tab, ignores duplicates and caps the count', () => {
    expect(addTab([], 'a', null)).toEqual(['a']);
    expect(addTab(['a', 'b'], 'c', 'a')).toEqual(['a', 'c', 'b']);
    expect(addTab(['a', 'b'], 'b', 'a')).toEqual(['a', 'b']);
    // Full: oldest tab that is neither the new one nor the source is dropped
    expect(addTab(['a', 'b', 'c'], 'd', 'a', 3)).toEqual(['a', 'd', 'c']);
  });

  it('removes a tab and names the neighbour to show next', () => {
    expect(removeTab(['a', 'b', 'c'], 'b')).toEqual({ tabs: ['a', 'c'], neighbour: 'c' });
    expect(removeTab(['a', 'b', 'c'], 'c')).toEqual({ tabs: ['a', 'b'], neighbour: 'b' });
    expect(removeTab(['a'], 'a')).toEqual({ tabs: [], neighbour: null });
    expect(removeTab(['a'], 'x')).toEqual({ tabs: ['a'], neighbour: null });
  });

  it('keeps only live notebooks from stored tabs', () => {
    const notebooks = [nbMeta('a', []), nbMeta('b', [], { trashedAt: 5 })];
    expect(filterValidTabs(['a', 'b', 'gone', 'a', 7], notebooks)).toEqual(['a']);
    expect(filterValidTabs('junk', notebooks)).toEqual([]);
  });

  it('LRU stash keeps the most recent sessions', () => {
    const stash = new SessionStash<number, string>(2);
    const s = (n: number) => ({
      currentPageId: `p${n}`,
      zoom: 1,
      historyByPage: {},
      linkReturnStack: [],
      signatures: {},
    });
    stash.put('a', s(1));
    stash.put('b', s(2));
    stash.put('c', s(3));
    expect(stash.has('a')).toBe(false);
    expect(stash.take('b')?.currentPageId).toBe('p2');
    expect(stash.has('b')).toBe(false);
  });

  it('restores undo history only for unchanged pages', () => {
    const page = (ids: string[]) => ({
      schemaVersion: SYNCOTE_SCHEMA_VERSION,
      pageId: 'p',
      notebookId: 'n',
      revision: 1,
      updatedAt: 1,
      strokes: ids.map(stroke),
    });
    const session = {
      historyByPage: { p1: 'h1', p2: 'h2' },
      signatures: { p1: pageSignature(page(['s1'])), p2: pageSignature(page(['s2'])) },
    };
    const restored = restorableHistory(session, { p1: page(['s1']), p2: page(['s2', 'x']) });
    expect(restored).toEqual({ p1: 'h1' });
  });

  it('prunes undo history for pages whose content changed or disappeared during sync', () => {
    const page = (ids: string[]) => ({
      schemaVersion: SYNCOTE_SCHEMA_VERSION,
      pageId: 'p',
      notebookId: 'n',
      revision: 1,
      updatedAt: 1,
      strokes: ids.map(stroke),
    });
    const prev = { p1: page(['s1']), p2: page(['s2']), p3: page(['s3']) };
    const next = { p1: page(['s1']), p2: page(['s2', 'remote']) };
    expect(pruneStaleHistoryByPage(prev, next, { p1: 'h1', p2: 'h2', p3: 'h3' })).toEqual({
      p1: 'h1',
    });
  });
});

describe('switching notebooks with tabs', () => {
  beforeEach(async () => {
    resetNotebookSessionsForTests();
    localStorage.clear();
    await db.pages.clear();
    await db.notebooks.clear();
    const a = nbMeta('nb_a', ['a1', 'a2']);
    const b = nbMeta('nb_b', ['b1']);
    const c = nbMeta('nb_c', ['c1']);
    await db.notebooks.bulkPut([a, b, c]);
    await savePageData('nb_a', 'a1', []);
    await savePageData('nb_a', 'a2', []);
    await savePageData('nb_b', 'b1', []);
    await savePageData('nb_c', 'c1', []);
    useAppStore.setState({
      notebooks: [a, b, c],
      activeNotebookId: null,
      currentPageId: null,
      pagesData: {},
      historyByPage: {},
      openTabIds: [],
      zoom: 1,
    });
  });

  it('keeps edits, page and undo history of the notebook you come back to', async () => {
    const store = useAppStore.getState;
    await store().openNotebook('nb_a');
    store().setCurrentPageId('a2');
    store().applyPageSnapshot('a2', [stroke('s1')], [], true);
    store().setZoom(1.5);

    await store().openNotebook('nb_b');
    expect(store().openTabIds).toEqual(['nb_a', 'nb_b']);
    // The pending (debounced) save was flushed before switching
    const saved = await loadNotebookPages('nb_a');
    expect(saved.get('a2')?.strokes.map((s) => s.id)).toEqual(['s1']);

    await store().openNotebook('nb_a');
    expect(store().currentPageId).toBe('a2');
    expect(store().zoom).toBe(1.5);
    expect(store().pagesData.a2.strokes.map((s) => s.id)).toEqual(['s1']);
    expect(store().canUndo('a2')).toBe(true);
    store().undo('a2');
    expect(store().pagesData.a2.strokes).toEqual([]);
  });

  it('drops undo history for a page that changed while away (e.g. sync)', async () => {
    const store = useAppStore.getState;
    await store().openNotebook('nb_a');
    store().applyPageSnapshot('a1', [stroke('s1')], [], true);
    await store().openNotebook('nb_b');
    // Another device's version arrives for a1
    await savePageData('nb_a', 'a1', [stroke('s1'), stroke('remote')]);
    await store().openNotebook('nb_a');
    expect(store().pagesData.a1.strokes.map((s) => s.id)).toEqual(['s1', 'remote']);
    expect(store().canUndo('a1')).toBe(false);
  });

  it('closing the active tab opens its neighbour; closing the last returns to the library', async () => {
    const store = useAppStore.getState;
    await store().openNotebook('nb_a');
    await store().openNotebook('nb_b');
    await store().openNotebook('nb_c');
    expect(store().openTabIds).toEqual(['nb_a', 'nb_b', 'nb_c']);

    await store().closeNotebookTab('nb_c');
    expect(store().activeNotebookId).toBe('nb_b');
    await store().closeNotebookTab('nb_a');
    expect(store().activeNotebookId).toBe('nb_b');
    expect(store().openTabIds).toEqual(['nb_b']);
    await store().closeNotebookTab('nb_b');
    expect(store().activeNotebookId).toBeNull();
    expect(store().openTabIds).toEqual([]);
  });

  it('fast taps: the notebook tapped last wins, armed tools are reset', async () => {
    const store = useAppStore.getState;
    await store().openNotebook('nb_a');
    useAppStore.setState({ eyedropperTarget: 'ballpoint' });
    const first = store().openNotebook('nb_b');
    const second = store().openNotebook('nb_c');
    await Promise.all([first, second]);
    expect(store().activeNotebookId).toBe('nb_c');
    expect(Object.keys(store().pagesData)).toEqual(['c1']);
    expect(store().eyedropperTarget).toBeNull();
  });

  it('going back to the library cancels a notebook that is still loading', async () => {
    const store = useAppStore.getState;
    await store().openNotebook('nb_a');
    const pending = store().openNotebook('nb_b');
    store().closeEditor();
    await pending;
    expect(store().activeNotebookId).toBeNull();
  });

  it('trashing a notebook removes its tab and tabs survive a reload', async () => {
    const store = useAppStore.getState;
    await store().openNotebook('nb_a');
    await store().openNotebook('nb_b');
    expect(JSON.parse(Object.values(localStorage).find((v) => v.includes('nb_b')) ?? '[]')).toEqual([
      'nb_a',
      'nb_b',
    ]);
    await store().trashNotebook('nb_a');
    expect(store().openTabIds).toEqual(['nb_b']);
  });
});
