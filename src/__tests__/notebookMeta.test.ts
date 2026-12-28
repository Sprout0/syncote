import 'fake-indexeddb/auto';
import { beforeEach, describe, expect, it } from 'vitest';
import { db, updateNotebookMeta } from '../db/storage.ts';
import { flushPendingPageSaves, useAppStore } from '../store/useAppStore.ts';
import { mergeNotebookMeta } from '../sync/conflictMerge.ts';
import { habitKey, isHabitDone, getTracker } from '../engine/tracker.ts';
import {
  SYNCOTE_SCHEMA_VERSION,
  type NotebookMeta,
  type PageRef,
  type Stroke,
} from '../types/schema.ts';

const pg = (pageId: string, extra: Partial<PageRef> = {}): PageRef => ({
  pageId,
  sourceType: 'template',
  template: 'lined',
  widthPt: 595,
  heightPt: 842,
  rotation: 0,
  ...extra,
});

const nb = (extra: Partial<NotebookMeta> = {}): NotebookMeta => ({
  schemaVersion: SYNCOTE_SCHEMA_VERSION,
  id: 'nb1',
  title: '원래 제목',
  folderId: null,
  tags: [],
  favorite: false,
  isPrimaryDiary: false,
  coverColor: '#111111',
  viewMode: 'single',
  hasSourcePdf: false,
  pages: [pg('p1'), pg('p2'), pg('p3')],
  dateMap: {},
  createdAt: 1,
  updatedAt: 1000,
  ...extra,
});

const stroke = (id: string): Stroke => ({
  id,
  tool: 'ballpoint',
  color: '#000000',
  size: 3,
  opacity: 1,
  points: [
    { x: 0.1, y: 0.1, p: 0.5, t: 0 },
    { x: 0.2, y: 0.2, p: 0.5, t: 9 },
  ],
  bbox: [0.1, 0.1, 0.2, 0.2],
});

const S = () => useAppStore.getState();
const current = () => S().notebooks.find((n) => n.id === 'nb1')!;
const stored = async () => (await db.notebooks.get('nb1'))!;
const ids = (n: NotebookMeta) => n.pages.map((p) => p.pageId);

async function openNb(meta = nb()): Promise<void> {
  await Promise.all([db.notebooks.clear(), db.pages.clear(), db.syncQueue.clear(), db.syncMeta.clear()]);
  await db.notebooks.put(meta);
  useAppStore.setState({
    notebooks: [meta],
    activeNotebookId: 'nb1',
    currentPageId: meta.pages[0].pageId,
    pagesData: {},
    historyByPage: {},
    toastAction: null,
    toastMessage: null,
  });
}

/** Applies a change the way a device does (through storage), starting from `from` at time `at` */
async function changedOnDevice(
  from: NotebookMeta,
  at: number,
  patch: Partial<NotebookMeta>,
): Promise<NotebookMeta> {
  await db.notebooks.put(from);
  const realNow = Date.now;
  Date.now = () => at;
  try {
    return (await updateNotebookMeta(from.id, patch))!;
  } finally {
    Date.now = realNow;
  }
}

describe('notebook info changed on two devices', () => {
  beforeEach(() => openNb());

  it('keeps a rename, tags and favourite when the other device only turned a page later', async () => {
    const a = await changedOnDevice(nb(), 2000, { title: '바꾼 제목', tags: ['시험'], favorite: true });
    const b = await changedOnDevice(nb(), 3000, { lastOpenedPageId: 'p3' });
    for (const merged of [mergeNotebookMeta(a, b, {}), mergeNotebookMeta(b, a, {})]) {
      expect(merged).toMatchObject({ title: '바꾼 제목', tags: ['시험'], favorite: true, lastOpenedPageId: 'p3' });
      // Newer than both sides, so the device that lacked the rename downloads it
      expect(merged.updatedAt).toBeGreaterThan(3000);
    }
  });

  it('lets the later of two renames win', async () => {
    const a = await changedOnDevice(nb(), 2000, { title: 'A' });
    const b = await changedOnDevice(nb(), 3000, { title: 'B' });
    const a2 = await changedOnDevice(a, 4000, { lastOpenedPageId: 'p2' });
    expect(mergeNotebookMeta(a2, b, {}).title).toBe('B');
  });

  it('does not report a change when merging a notebook with its own merge result', async () => {
    const a = await changedOnDevice(nb(), 2000, { title: 'A', dateMap: { '2027-01-01': 'p1' } });
    const b = await changedOnDevice(nb(), 3000, { dateMap: { '2027-01-02': 'p2' } });
    const merged = mergeNotebookMeta(a, b, {});
    expect(mergeNotebookMeta(b, merged, {})).toEqual(merged);
    expect(mergeNotebookMeta(a, merged, {})).toEqual(merged);
  });

  it('keeps bookmarks made on both devices', async () => {
    const a = await changedOnDevice(nb(), 2000, {
      pages: [pg('p1'), pg('p2', { bookmarked: true }), pg('p3')],
    });
    const b = await changedOnDevice(nb(), 3000, {
      pages: [pg('p1'), pg('p2'), pg('p3', { bookmarked: true })],
    });
    const merged = mergeNotebookMeta(a, b, {});
    expect(merged.pages.filter((p) => p.bookmarked).map((p) => p.pageId)).toEqual(['p2', 'p3']);
  });

  it('keeps an inserted page where it was inserted', async () => {
    const a = await changedOnDevice(nb(), 2000, { pages: [pg('p1'), pg('new'), pg('p2'), pg('p3')] });
    const b = await changedOnDevice(nb(), 3000, { lastOpenedPageId: 'p3' });
    expect(ids(mergeNotebookMeta(a, b, {}))).toEqual(['p1', 'new', 'p2', 'p3']);
  });

  it('keeps pages inserted on both devices in place', async () => {
    const a = await changedOnDevice(nb(), 2000, { pages: [pg('p1'), pg('a1'), pg('a2'), pg('p2'), pg('p3')] });
    const b = await changedOnDevice(nb(), 3000, { pages: [pg('b0'), pg('p1'), pg('p2'), pg('p3')] });
    expect(ids(mergeNotebookMeta(a, b, {}))).toEqual(['b0', 'p1', 'a1', 'a2', 'p2', 'p3']);
    expect(ids(mergeNotebookMeta(b, a, {}))).toEqual(['b0', 'p1', 'a1', 'a2', 'p2', 'p3']);
  });

  it('does not bring a deleted page back when the other device only turned a page later', async () => {
    const a = await changedOnDevice(nb(), 2000, { pages: [pg('p1'), pg('p3')] });
    const b = await changedOnDevice(nb(), 3000, { lastOpenedPageId: 'p3' });
    const tomb = { p2: { notebookId: 'nb1', deletedAt: 2000 } };
    expect(ids(mergeNotebookMeta(a, b, tomb))).toEqual(['p1', 'p3']);
  });

  it('keeps a deleted page that the other device wrote on afterwards', async () => {
    const a = await changedOnDevice(nb(), 2000, { pages: [pg('p1'), pg('p3')] });
    const b = await changedOnDevice(nb(), 3000, { lastOpenedPageId: 'p2' });
    const tomb = { p2: { notebookId: 'nb1', deletedAt: 2000 } };
    expect(ids(mergeNotebookMeta(a, b, tomb, (id) => (id === 'p2' ? 3000 : 0)))).toEqual(['p1', 'p2', 'p3']);
  });
});

describe('quick actions in a row', () => {
  beforeEach(() => openNb());

  it('keeps both bookmarks when they overlap', async () => {
    await Promise.all([S().togglePageBookmark('p1'), S().togglePageBookmark('p2')]);
    expect((await stored()).pages.map((p) => Boolean(p.bookmarked))).toEqual([true, true, false]);
    expect(current().pages.map((p) => Boolean(p.bookmarked))).toEqual([true, true, false]);
  });

  it('keeps a habit tick made while a rename is being saved', async () => {
    const key = habitKey('2027-01-01', 'h1');
    await Promise.all([S().renameNotebook('nb1', '새 제목'), S().setTrackerEntry('nb1', key, 1)]);
    expect(current().title).toBe('새 제목');
    expect(isHabitDone(getTracker(current()), '2027-01-01', 'h1')).toBe(true);
    expect((await stored()).title).toBe('새 제목');
  });
});

describe('deleting a page', () => {
  beforeEach(() => openNb(nb({ dateMap: { '2027-01-01': 'p2', '2027-01-02': 'p3' } })));

  it('leaves no page data or date link behind, even right after writing', async () => {
    S().commitNewStroke('p2', stroke('s1'));
    await S().deletePage('p2');
    await new Promise((r) => setTimeout(r, 400));
    expect(await db.pages.get('p2')).toBeUndefined();
    const queued = (await db.syncQueue.toArray()).filter((q) => q.entityId === 'p2').map((q) => q.entityType);
    expect(queued).toEqual(['page-delete']);
    expect(current().dateMap).toEqual({ '2027-01-02': 'p3' });
  });

  it('offers undo that brings back the page, its handwriting, place and date', async () => {
    S().commitNewStroke('p2', stroke('s1'));
    await flushPendingPageSaves();
    await S().deletePage('p2');
    expect(ids(current())).toEqual(['p1', 'p3']);
    expect(S().toastAction?.label).toBe('되돌리기');

    S().toastAction!.run();
    await expect.poll(() => ids(current())).toEqual(['p1', 'p2', 'p3']);
    expect(S().currentPageId).toBe('p2');
    expect(S().pagesData.p2.strokes.map((s) => s.id)).toEqual(['s1']);
    expect((await db.pages.get('p2'))!.strokes.map((s) => s.id)).toEqual(['s1']);
    expect((await stored()).dateMap['2027-01-01']).toBe('p2');
    const queued = (await db.syncQueue.toArray()).filter((q) => q.entityId === 'p2').map((q) => q.entityType);
    expect(queued).toEqual(['page']);
  });

  it('stays restored on every device even if the deletion was already synced', async () => {
    await S().deletePage('p2');
    const deletedAt = Date.now();
    await new Promise((r) => setTimeout(r, 5));
    S().toastAction!.run();
    await expect.poll(() => ids(current())).toContain('p2');
    const tomb = { p2: { notebookId: 'nb1', deletedAt } };
    const other = nb({ pages: [pg('p1'), pg('p3')], updatedAt: deletedAt });
    expect(ids(mergeNotebookMeta(other, await stored(), tomb))).toEqual(['p1', 'p2', 'p3']);
  });
});

describe('deleting pages quickly one after the other', () => {
  it('always leaves one page', async () => {
    await openNb(nb({ pages: [pg('p1'), pg('p2')] }));
    await Promise.all([S().deletePage('p1'), S().deletePage('p2')]);
    expect(ids(await stored())).toEqual(['p2']);
    expect(S().currentPageId).toBe('p2');
  });
});
