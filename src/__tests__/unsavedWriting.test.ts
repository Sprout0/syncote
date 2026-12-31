import 'fake-indexeddb/auto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as storage from '../db/storage.ts';
import { db, loadNotebookPages, savePageData } from '../db/storage.ts';
import { flushPendingPageSaves, resetPageSavesForTests, useAppStore } from '../store/useAppStore.ts';
import { runIncrementalSync } from '../sync/syncEngine.ts';
import type { NotebookMeta, PageData, Stroke, TextElement } from '../types/schema.ts';
import { drive, saveDevice, wipeDevice } from './fakeDrive.ts';

vi.mock('../sync/driveClient.ts', async (original) =>
  (await import('./fakeDrive.ts')).fakeDriveClient(await original()),
);

const stroke = (id: string, extra: Partial<Stroke> = {}): Stroke => ({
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
  ...extra,
});
const textBox = (id: string, text: string): TextElement =>
  ({ id, kind: 'text', mode: 'text', x: 0.1, y: 0.1, w: 0.3, h: 0.1, rotation: 0, text, fontSize: 16, color: '#000000' }) as TextElement;

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
const app = () => useAppStore.getState();
const shown = (pageId: string) => (app().pagesData[pageId]?.strokes ?? []).map((s) => s.id).sort();
const stored = async (pageId: string) => ((await db.pages.get(pageId))?.strokes ?? []).map((s) => s.id).sort();

async function openNewNotebook(): Promise<{ id: string; pageId: string }> {
  const nb = await storage.createTemplateNotebook({ title: '노트', template: 'lined' });
  useAppStore.setState((s) => ({ notebooks: [nb, ...s.notebooks] }));
  await app().openNotebook(nb.id);
  return { id: nb.id, pageId: nb.pages[0].pageId };
}

/** The app is gone from memory (killed, or the page reloaded) and is started again */
async function restartApp(): Promise<void> {
  resetPageSavesForTests();
  useAppStore.setState({ initialized: false, loading: false, activeNotebookId: null, pagesData: {}, historyByPage: {}, notebooks: [] });
  await app().initApp();
}

beforeEach(async () => {
  resetPageSavesForTests();
  await wipeDevice();
  drive.reset();
  localStorage.clear();
  useAppStore.setState({
    initialized: false, loading: false, activeNotebookId: null, pagesData: {}, historyByPage: {}, notebooks: [],
    googleConnected: false, saveProblem: null, toastMessage: null,
  });
  await app().initApp();
});
afterEach(() => {
  vi.restoreAllMocks();
});

describe('another copy of the page was saved meanwhile', () => {
  it('keeps what both tabs wrote', async () => {
    const { id, pageId } = await openNewNotebook();
    // The other tab does not know this tab's stroke
    await savePageData(id, pageId, [stroke('other', { updatedAt: 5 })], [], {});
    app().commitNewStroke(pageId, stroke('mine'));
    await flushPendingPageSaves();
    expect(await stored(pageId)).toEqual(['mine', 'other']);
    expect(shown(pageId)).toEqual(['mine', 'other']);
    app().commitNewStroke(pageId, stroke('mine2'));
    await flushPendingPageSaves();
    expect(await stored(pageId)).toEqual(['mine', 'mine2', 'other']);
  });

  it('does not bring back what was erased here or in the other tab', async () => {
    const { id, pageId } = await openNewNotebook();
    app().commitNewStroke(pageId, stroke('a'));
    app().commitNewStroke(pageId, stroke('b'));
    app().commitNewStroke(pageId, stroke('c'));
    await flushPendingPageSaves();
    const row = (await db.pages.get(pageId)) as PageData;
    // Other tab erases a; this tab erases b
    await wait(3);
    await savePageData(id, pageId, row.strokes.filter((s) => s.id !== 'a'), [], { ...row.deletedIds, a: Date.now() });
    app().replacePageStrokes(pageId, app().pagesData[pageId].strokes.filter((s) => s.id !== 'b'));
    await flushPendingPageSaves();
    expect(await stored(pageId)).toEqual(['c']);
    expect(shown(pageId)).toEqual(['c']);
  });

  it('keeps erasing a very full page possible', async () => {
    const { pageId } = await openNewNotebook();
    app().replacePageStrokes(pageId, Array.from({ length: 4500 }, (_, i) => stroke(`s${i}`, { points: [] })));
    await flushPendingPageSaves();
    app().replacePageStrokes(pageId, []);
    app().commitNewStroke(pageId, stroke('new'));
    app().commitNewStroke(pageId, stroke('new2'));
    await flushPendingPageSaves();
    expect(await stored(pageId)).toEqual(['new', 'new2']);
  });

  it('shows pages another tab saved', async () => {
    const { id, pageId } = await openNewNotebook();
    app().commitNewStroke(pageId, stroke('mine'));
    await savePageData(id, pageId, [stroke('other', { updatedAt: 5 })], [], {});
    await app().applyOtherTabChange({ notebookId: id, pageIds: [pageId] });
    expect(shown(pageId)).toEqual(['mine', 'other']);
    await flushPendingPageSaves();
    expect(await stored(pageId)).toEqual(['mine', 'other']);
  });
});

describe('writing while a sync runs', () => {
  const connect = () => {
    localStorage.setItem(
      'syncote_google_session_v1',
      JSON.stringify({ accessToken: 't', expiresAt: Date.now() + 3e6, clientId: '', user: { email: 'a@example.com', name: 'A' } }),
    );
    useAppStore.setState({ googleConnected: true, googleSessionExpired: false });
  };

  it('keeps a stroke written while the notebook is read again', async () => {
    const { pageId } = await openNewNotebook();
    connect();
    const real = db.pages.where.bind(db.pages);
    vi.spyOn(db.pages, 'where').mockImplementation(((key: string) => {
      const clause = real(key);
      const equals = clause.equals.bind(clause);
      clause.equals = ((v: string) => {
        const found = equals(v);
        const toArray = found.toArray.bind(found);
        // Reading many written pages takes longer than the save delay
        found.toArray = (() => toArray().then(async (rows) => (await wait(450), rows))) as typeof found.toArray;
        return found;
      }) as typeof clause.equals;
      return clause;
    }) as typeof db.pages.where);
    const running = app().syncNow({ silent: true });
    // Until the sync is over, one stroke after the other
    let n = 0;
    let done = false;
    void running.then(() => (done = true));
    while (!done) {
      app().commitNewStroke(pageId, stroke(`w${(n += 1)}`));
      await wait(320);
    }
    expect(await running).toBe(true);
    vi.restoreAllMocks();
    expect(shown(pageId)).toHaveLength(n);
    app().commitNewStroke(pageId, stroke('after'));
    await flushPendingPageSaves();
    expect(await stored(pageId)).toHaveLength(n + 1);
  }, 20000);

  it('keeps a stroke saved while the newer page is downloaded', async () => {
    const { id, pageId } = await openNewNotebook();
    app().commitNewStroke(pageId, stroke('first'));
    await flushPendingPageSaves();
    await runIncrementalSync('t');
    const here = await saveDevice();
    // The other device adds a stroke
    const row = (await db.pages.get(pageId)) as PageData;
    await wait(3);
    await savePageData(id, pageId, [...row.strokes, stroke('there', { updatedAt: Date.now() })], [], {});
    await runIncrementalSync('t');
    await here.load();

    await app().openNotebook(id);
    drive.onTransfer = async (name) => {
      if (name !== `${pageId}.json`) return;
      drive.onTransfer = null;
      app().commitNewStroke(pageId, stroke('here'));
      await flushPendingPageSaves();
    };
    await runIncrementalSync('t');
    expect(await stored(pageId)).toEqual(['first', 'here', 'there']);
    await runIncrementalSync('t');
    const file = [...drive.nodes.values()].find((n) => n.name === `${pageId}.json`);
    expect((JSON.parse(file!.json!) as PageData).strokes.map((s) => s.id).sort()).toEqual(['first', 'here', 'there']);
  });
});

describe('the app ends right after writing', () => {
  it('has the last stroke, text and erasing after a restart', async () => {
    const { id, pageId } = await openNewNotebook();
    app().commitNewStroke(pageId, stroke('old'));
    app().commitNewStroke(pageId, stroke('erased'));
    await flushPendingPageSaves();
    app().commitNewStroke(pageId, stroke('last'));
    app().replacePageStrokes(pageId, app().pagesData[pageId].strokes.filter((s) => s.id !== 'erased'));
    app().addPageElement(pageId, textBox('t', '마지막'));
    app().updatePageElement(pageId, 't', { text: '마지막 글' });
    await restartApp();
    const page = (await loadNotebookPages(id)).get(pageId)!;
    expect(page.strokes.map((s) => s.id)).toEqual(['old', 'last']);
    expect(page.elements?.map((e) => (e as TextElement).text)).toEqual(['마지막 글']);
    expect((await db.syncQueue.toArray()).some((q) => q.entityType === 'page' && q.entityId === pageId)).toBe(true);
  });

  it('leaves nothing behind once it is saved', async () => {
    const { pageId } = await openNewNotebook();
    app().commitNewStroke(pageId, stroke('a'));
    expect(Object.keys(localStorage).some((k) => k.includes('unsaved'))).toBe(true);
    await flushPendingPageSaves();
    expect(Object.keys(localStorage).some((k) => k.includes('unsaved'))).toBe(false);
  });

  it('keeps the built-in blocks of a diary page', async () => {
    const plain = await storage.createTemplateNotebook({ title: '다이어리', template: 'lined' });
    const nb: NotebookMeta = {
      ...plain,
      diaryTemplate: { kind: 'sample-diary', year: 2027, orientation: 'landscape', layout: 'weekly' },
      pages: Array.from({ length: 40 }, (_, i) => ({ ...plain.pages[0], pageId: `d${i}`, sourceType: 'pdf', pdfPageNumber: i + 1 })),
    };
    await db.notebooks.put(nb);
    useAppStore.setState((s) => ({ notebooks: [nb, ...s.notebooks] }));
    await app().openNotebook(nb.id);
    const pageId = Object.values(app().pagesData).find((p) => p.elements?.length)!.pageId;
    const blocks = app().pagesData[pageId].elements!.map((e) => e.id);
    app().commitNewStroke(pageId, stroke('a'));
    await restartApp();
    const page = (await loadNotebookPages(nb.id)).get(pageId)!;
    expect(page.strokes.map((s) => s.id)).toEqual(['a']);
    expect(page.elements?.map((e) => e.id)).toEqual(blocks);
  });

  it('ignores a page that is gone', async () => {
    const { id, pageId } = await openNewNotebook();
    app().commitNewStroke(pageId, stroke('a'));
    await storage.deleteNotebook(id);
    await restartApp();
    expect(await db.pages.get(pageId)).toBeUndefined();
    expect(Object.keys(localStorage).some((k) => k.includes('unsaved'))).toBe(false);
  });
});

describe('saving fails', () => {
  const full = () => vi.spyOn(db.pages, 'put').mockRejectedValue(new DOMException('full', 'QuotaExceededError'));

  it('says so, keeps the writing, and saves it once there is room', async () => {
    const { id, pageId } = await openNewNotebook();
    full();
    app().commitNewStroke(pageId, stroke('a'));
    expect(await flushPendingPageSaves()).toBe(false);
    expect(app().saveProblem).toBe('full');
    // Closing and opening the notebook must not hide it
    app().closeEditor();
    await app().openNotebook(id);
    expect(shown(pageId)).toEqual(['a']);
    vi.restoreAllMocks();
    expect(await app().retryFailedSaves()).toBe(true);
    expect(app().saveProblem).toBeNull();
    expect(await stored(pageId)).toEqual(['a']);
  });

  it('tries again by itself', async () => {
    const { pageId } = await openNewNotebook();
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
      full();
      app().commitNewStroke(pageId, stroke('a'));
      await flushPendingPageSaves();
      expect(app().saveProblem).toBe('full');
      vi.restoreAllMocks();
      await vi.advanceTimersByTimeAsync(6000);
    } finally {
      vi.useRealTimers();
    }
    await vi.waitFor(() => expect(app().saveProblem).toBeNull());
    expect(await stored(pageId)).toEqual(['a']);
  });

  it('names other errors differently', async () => {
    const { pageId } = await openNewNotebook();
    vi.spyOn(db.pages, 'put').mockRejectedValue(new Error('x'));
    app().commitNewStroke(pageId, stroke('a'));
    await flushPendingPageSaves();
    expect(app().saveProblem).toBe('failed');
  });
});

describe('a page with a lot of writing', () => {
  const full = Array.from({ length: 700 }, (_, i) =>
    stroke(`f${i}`, { updatedAt: 1, points: Array.from({ length: 20 }, (_, k) => ({ x: k / 40, y: 0.5, p: 0.5, t: k })) }),
  );
  const open = async () => {
    const { id, pageId } = await openNewNotebook();
    await savePageData(id, pageId, full, [], {});
    await app().openNotebook(id);
    useAppStore.setState({ activeNotebookId: null });
    await app().openNotebook(id);
    expect(shown(pageId)).toHaveLength(700);
    return pageId;
  };

  it('is written to the database in a pause, and safe until then', async () => {
    const pageId = await open();
    app().commitNewStroke(pageId, stroke('one'));
    await wait(450);
    app().commitNewStroke(pageId, stroke('two'));
    await wait(450);
    expect(await stored(pageId)).toHaveLength(700);
    await restartApp();
    expect(await stored(pageId)).toEqual(expect.arrayContaining(['one', 'two']));
    expect(await stored(pageId)).toHaveLength(702);
  });

  it('is written after the pause without any restart', async () => {
    const pageId = await open();
    app().commitNewStroke(pageId, stroke('one'));
    await wait(1500);
    expect(await stored(pageId)).toHaveLength(701);
  });

  it('is written soon when the change is too big to be kept safe otherwise', async () => {
    const pageId = await open();
    app().commitNewStroke(pageId, stroke('huge', { points: Array.from({ length: 4100 }, (_, k) => ({ x: k / 5000, y: 0.5, p: 0.5, t: k })) }));
    await wait(700);
    expect(await stored(pageId)).toHaveLength(701);
  });
});

describe('other tabs hear about', () => {
  /** What another tab is told while `work` runs */
  const told = async (work: () => Promise<unknown>) => {
    const other = new BroadcastChannel('syncote_changes');
    const seen: unknown[] = [];
    other.onmessage = (e) => seen.push(e.data);
    await work();
    await wait(60);
    other.close();
    return seen.filter((c) => !(c as { pageIds?: string[] }).pageIds).length > 0;
  };

  it('new, copied and deleted notebooks', async () => {
    expect(await told(() => app().createNewNotebook({ title: '새 노트', template: 'lined', coverColor: '#2f6f62', folderId: null, tags: [] }))).toBe(true);
    const id = app().notebooks[0].id;
    expect(await told(() => app().duplicateNotebook(id))).toBe(true);
    await app().trashNotebook(id);
    expect(await told(() => app().emptyTrash())).toBe(true);
  });

  it('folders', async () => {
    expect(await told(() => app().addFolder('폴더'))).toBe(true);
    const { id } = app().folders[0];
    expect(await told(() => app().editFolderName(id, '새 이름'))).toBe(true);
    expect(await told(() => app().setFolderColor(id, '#2f6f62'))).toBe(true);
    expect(await told(() => app().removeFolder(id))).toBe(true);
  });

  it('a restored backup', async () => {
    expect(await told(() => app().reloadLibrary())).toBe(true);
  });

  it('and show it without opening anything else', async () => {
    const { id, pageId } = await openNewNotebook();
    app().commitNewStroke(pageId, stroke('mine'));
    await storage.createTemplateNotebook({ title: '다른 탭의 노트', template: 'lined' });
    await app().applyOtherTabChange({});
    expect(app().notebooks.map((n) => n.title)).toContain('다른 탭의 노트');
    expect(app().activeNotebookId).toBe(id);
    expect(shown(pageId)).toEqual(['mine']);
  });
});
