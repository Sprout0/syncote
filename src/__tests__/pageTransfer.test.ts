// @vitest-environment node
// (Node's Blob is a real one that IndexedDB can store; jsdom's is not)
import 'fake-indexeddb/auto';
import { PDFDocument } from 'pdf-lib';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { deletePagesFrom, duplicateNotebook, transferPages } from '../db/pageTransfer.ts';
import { computeAssetId } from '../db/pageAssets.ts';
import {
  addStickers,
  applyRecompressedAssetsInDb,
  db,
  deleteStickers,
  loadNotebookPages,
  pruneUnusedAssets,
  savePageData,
  setStickerCategory,
} from '../db/storage.ts';
import { getPdfPieceBlob } from '../engine/pdfPieces.ts';
import { flushPendingPageSaves, useAppStore } from '../store/useAppStore.ts';
import {
  SYNCOTE_SCHEMA_VERSION,
  type NotebookMeta,
  type PageElement,
  type PageRef,
  type Stroke,
} from '../types/schema.ts';
import { movePagesWithin } from '../utils/pageOps.ts';
import { drive, saveDevice, wipeDevice } from './fakeDrive.ts';
import { linkTargets, makePdf } from './pdfHelpers.ts';

vi.mock('../sync/driveClient.ts', async (original) =>
  (await import('./fakeDrive.ts')).fakeDriveClient(await original()),
);

// Node has no canvas: a cover is the text "page:strokes"
vi.mock('../engine/pageThumbnail.ts', async (original) => ({
  ...(await original<typeof import('../engine/pageThumbnail.ts')>()),
  renderPageThumbnail: async (page: PageRef, data?: { strokes: unknown[] }) => `${page.pageId}:${data?.strokes.length ?? 0}`,
}));

const PNG = 'data:image/png;base64,iVBORw0KGgo=';
const paper = (pageId: string, extra: Partial<PageRef> = {}): PageRef => ({
  pageId,
  sourceType: 'template',
  template: 'lined',
  widthPt: 595,
  heightPt: 842,
  rotation: 0,
  ...extra,
});
const pdfPage = (pageId: string, pdfPageNumber: number): PageRef => paper(pageId, { sourceType: 'pdf', template: undefined, pdfPageNumber });
const nb = (id: string, pages: PageRef[], extra: Partial<NotebookMeta> = {}): NotebookMeta => ({
  schemaVersion: SYNCOTE_SCHEMA_VERSION,
  id,
  title: id,
  folderId: null,
  tags: [],
  favorite: false,
  isPrimaryDiary: false,
  coverColor: '#111111',
  viewMode: 'single',
  hasSourcePdf: false,
  pages,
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
  points: [{ x: 0.1, y: 0.1, p: 0.5, t: 0 }],
  bbox: [0.1, 0.1, 0.1, 0.1],
});
const el = (id: string, kind: string, extra: object = {}) =>
  ({ id, kind, x: 0, y: 0, w: 0.2, h: 0.2, rotation: 0, ...extra }) as unknown as PageElement;

const stored = async (id: string) => (await db.notebooks.get(id))!;
const ids = async (id: string) => (await stored(id)).pages.map((p) => p.pageId);
/** Everything that a transfer could change */
const everything = async () => ({
  notebooks: await db.notebooks.toArray(),
  pages: await db.pages.toArray(),
  assets: await db.assets.toArray(),
  queue: await db.syncQueue.toArray(),
  meta: await db.syncMeta.toArray(),
});
const END = { at: 'end' } as const;
const S = () => useAppStore.getState();

/** `from` (a, b, c, d) and `to` (x, y) */
beforeEach(async () => {
  await wipeDevice();
  drive.reset();
  await db.notebooks.bulkPut([
    nb('from', [paper('a'), paper('b'), paper('c'), paper('d')]),
    nb('to', [paper('x'), paper('y')]),
  ]);
});

describe('movePagesWithin', () => {
  const pages = ['a', 'b', 'c', 'd'].map((id) => paper(id));
  const order = (...args: [string[], Parameters<typeof movePagesWithin>[2]]) =>
    movePagesWithin(pages, ...args).map((p) => p.pageId).join('');

  it('원래 순서를 지키며 맨 앞, 맨 뒤, 어떤 쪽 뒤로 옮긴다', () => {
    expect(order(['d', 'b'], { at: 'start' })).toBe('bdac');
    expect(order(['a', 'c'], { at: 'end' })).toBe('bdac');
    expect(order(['a', 'd'], { at: 'after', pageId: 'b' })).toBe('badc');
    // After a page that is itself moved: stay where that page was
    expect(order(['b', 'd'], { at: 'after', pageId: 'b' })).toBe('abdc');
  });
});

describe('transferPages', () => {
  it('새 쪽·필기·객체는 새 id를 받고 원래 노트의 쪽 순서를 따른다', async () => {
    await savePageData('from', 'b', [stroke('s1')], [el('t1', 'text', { text: '메모' })]);
    const { newPageIds } = await transferPages({
      sourceId: 'from', targetId: 'to', pageIds: ['c', 'b'], position: { at: 'after', pageId: 'x' }, mode: 'copy',
    });
    const [newB, newC] = newPageIds;
    expect(await ids('to')).toEqual(['x', newB, newC, 'y']);
    expect(['a', 'b', 'c', 'd']).not.toContain(newB);
    const copy = (await db.pages.get(newB))!;
    expect(copy).toMatchObject({ notebookId: 'to', revision: 1 });
    expect(copy.strokes).toHaveLength(1);
    expect(copy.strokes[0].id).not.toBe('s1');
    expect(copy.elements![0]).toMatchObject({ kind: 'text', text: '메모' });
    expect(copy.elements![0].id).not.toBe('t1');
    // The original is untouched
    expect(await ids('from')).toEqual(['a', 'b', 'c', 'd']);
    expect((await db.pages.get('b'))!.strokes[0].id).toBe('s1');
    const queued = (await db.syncQueue.toArray()).map((q) => q.id);
    expect(queued).toEqual(expect.arrayContaining(['notebook-meta:to', `page:to:${newB}`, 'index']));
  });

  it('이동하면 원래 노트에서 빠지고 삭제 기록이 남는다', async () => {
    await savePageData('from', 'b', [stroke('s1')]);
    await transferPages({ sourceId: 'from', targetId: 'to', pageIds: ['b'], position: END, mode: 'move' });
    expect(await ids('from')).toEqual(['a', 'c', 'd']);
    expect(await db.pages.get('b')).toBeUndefined();
    const queued = (await db.syncQueue.toArray()).map((q) => q.id);
    expect(queued).toContain('page-delete:from:b');
    expect(queued).not.toContain('page:from:b');
  });

  it('같은 노트 안 이동은 id를 유지하고 순서만 바꾼다', async () => {
    await savePageData('from', 'b', [stroke('s1')]);
    const { newPageIds, undo } = await transferPages({ sourceId: 'from', targetId: 'from', pageIds: ['b'], position: END, mode: 'move' });
    expect(newPageIds).toEqual(['b']);
    expect(await ids('from')).toEqual(['a', 'c', 'd', 'b']);
    expect((await db.pages.get('b'))!.strokes[0].id).toBe('s1');
    expect(await undo()).toBe(true);
    expect(await ids('from')).toEqual(['a', 'b', 'c', 'd']);
  });

  it('함께 옮긴 쪽끼리의 링크는 유지하고 남겨진 쪽을 가리키는 링크는 지운다', async () => {
    await savePageData('from', 'a', [], [
      el('t1', 'text', { linkPageId: 'b' }),
      el('t2', 'text', { linkPageId: 'd' }),
      el('l1', 'link', { linkPageId: 'b' }),
      el('l2', 'link', { linkPageId: 'd' }),
    ]);
    const { newPageIds: [newA, newB] } = await transferPages({
      sourceId: 'from', targetId: 'to', pageIds: ['a', 'b'], position: END, mode: 'copy',
    });
    const copied = (await db.pages.get(newA))!.elements!;
    // An invisible link area without a target would be of no use
    expect(copied.map((e) => [e.kind, e.linkPageId])).toEqual([['text', newB], ['text', undefined], ['link', newB]]);
  });

  it('같은 노트 안에서 복사하면 다른 쪽을 가리키는 링크도 유지한다', async () => {
    await savePageData('from', 'a', [], [el('t1', 'text', { linkPageId: 'b' }), el('t2', 'text', { linkPageId: 'd' })]);
    const { newPageIds: [newA, newB] } = await transferPages({
      sourceId: 'from', targetId: 'from', pageIds: ['a', 'b'], position: END, mode: 'copy',
    });
    expect((await db.pages.get(newA))!.elements!.map((e) => e.linkPageId)).toEqual([newB, 'd']);
  });

  it('이동하면 북마크와 날짜 연결도 옮기고, 받는 노트의 날짜가 우선이다', async () => {
    await db.notebooks.update('from', {
      pages: [paper('a', { bookmarked: true }), paper('b'), paper('c')],
      dateMap: { '2027-01-01': 'a', '2027-01-02': 'b', '2027-01-03': 'c' },
    });
    await db.notebooks.update('to', { dateMap: { '2027-01-02': 'x' } });
    const { newPageIds: [newA] } = await transferPages({ sourceId: 'from', targetId: 'to', pageIds: ['a', 'b'], position: END, mode: 'move' });
    const to = await stored('to');
    expect(to.pages.find((p) => p.pageId === newA)!.bookmarked).toBe(true);
    expect(to.dateMap).toEqual({ '2027-01-01': newA, '2027-01-02': 'x' });
    expect((await stored('from')).dateMap).toEqual({ '2027-01-03': 'c' });
  });

  it('복사는 북마크와 날짜 연결을 옮기지 않는다', async () => {
    await db.notebooks.update('from', { pages: [paper('a', { bookmarked: true }), paper('b')], dateMap: { '2027-01-01': 'a' } });
    const { newPageIds: [newA] } = await transferPages({ sourceId: 'from', targetId: 'to', pageIds: ['a'], position: END, mode: 'copy' });
    const to = await stored('to');
    expect(to.pages.find((p) => p.pageId === newA)!.bookmarked).toBeFalsy();
    expect(to.dateMap).toEqual({});
    expect((await stored('from')).dateMap).toEqual({ '2027-01-01': 'a' });
  });

  it('트래커 블록은 원래 날짜에 고정된다', async () => {
    await db.notebooks.update('from', { dateMap: { '2027-03-05': 'a' } });
    await savePageData('from', 'a', [], [
      el('k1', 'tracker', { trackerType: 'today' }),
      el('k2', 'tracker', { trackerType: 'mood-month' }),
      el('k3', 'tracker', { trackerType: 'habit-month', month: '2026-12' }),
    ]);
    const { newPageIds: [newA] } = await transferPages({ sourceId: 'from', targetId: 'to', pageIds: ['a'], position: END, mode: 'copy' });
    expect((await db.pages.get(newA))!.elements).toMatchObject([
      { trackerType: 'today', dateKey: '2027-03-05' },
      { trackerType: 'mood-month', month: '2027-03' },
      { trackerType: 'habit-month', month: '2026-12' },
    ]);
  });

  it('기본 다이어리의 저장된 적 없는 쪽도 트래커 블록과 함께 옮겨진다', async () => {
    await db.notebooks.put(nb('diary', [pdfPage('m1', 1), pdfPage('m2', 2), pdfPage('m3', 3), pdfPage('m4', 4), pdfPage('m5', 5)], {
      hasSourcePdf: true,
      diaryTemplate: { kind: 'sample-diary', year: 2027, orientation: 'landscape', layout: 'weekly' },
    }));
    await db.pdfBlobs.put({ notebookId: 'diary', blob: new Blob([await makePdf([1, 2, 3, 4, 5].map((n) => 300 + n))]), updatedAt: 1 });
    const shown = await loadNotebookPages('diary');
    const withBlocks = [...shown.keys()][0];
    const { newPageIds } = await transferPages({ sourceId: 'diary', targetId: 'to', pageIds: [withBlocks], position: END, mode: 'move' });
    const copied = (await loadNotebookPages('to')).get(newPageIds[0])!;
    expect(copied.elements!.map((e) => e.kind)).toEqual(shown.get(withBlocks)!.elements!.map((e) => e.kind));
  });

  it('모든 쪽을 이동하는 것은 막고 복사는 허용한다', async () => {
    const all = { sourceId: 'from', targetId: 'to', pageIds: ['a', 'b', 'c', 'd'], position: END };
    const before = await everything();
    await expect(transferPages({ ...all, mode: 'move' })).rejects.toThrow('최소 1개의 페이지가 필요합니다.');
    expect(await everything()).toEqual(before);
    expect((await transferPages({ ...all, mode: 'copy' })).newPageIds).toHaveLength(4);
  });

  it('사진이 있는 쪽을 옮겨도 사진이 남는다', async () => {
    await savePageData('from', 'a', [], [el('i1', 'image', { dataUrl: PNG })]);
    const { newPageIds: [newA] } = await transferPages({ sourceId: 'from', targetId: 'to', pageIds: ['a'], position: END, mode: 'move' });
    await db.assets.toCollection().modify({ createdAt: 1 });
    await pruneUnusedAssets(0);
    const [image] = (await loadNotebookPages('to')).get(newA)!.elements!;
    expect(image).toMatchObject({ kind: 'image', assetId: await computeAssetId(PNG), dataUrl: PNG });
  });

  it('저장에 실패하면 두 노트가 그대로다', async () => {
    await savePageData('from', 'a', [stroke('s1')]);
    const before = await everything();
    for (const table of [db.pages, db.notebooks, db.syncQueue]) {
      const spy = vi.spyOn(table, 'bulkPut').mockRejectedValue(new Error('QuotaExceeded'));
      await expect(
        transferPages({ sourceId: 'from', targetId: 'to', pageIds: ['a'], position: END, mode: 'move' }),
      ).rejects.toThrow();
      spy.mockRestore();
      expect(await everything()).toEqual(before);
    }
  });
});

describe('PDF pages', () => {
  beforeEach(async () => {
    await db.notebooks.update('from', { hasSourcePdf: true, pages: [pdfPage('a', 1), paper('b'), pdfPage('c', 3), pdfPage('d', 2)] });
    const source = await makePdf([310, 320, 330], [[1, 3], [1, 2], [3, 1]]);
    await db.pdfBlobs.put({ notebookId: 'from', blob: new Blob([source], { type: 'application/pdf' }), updatedAt: 1 });
  });
  const move = (pageIds: string[], sourceId = 'from', targetId = 'to') =>
    transferPages({ sourceId, targetId, pageIds, position: END, mode: 'move' });

  it('고른 쪽만 담은 조각 하나를 만들고, 쪽들이 그 안을 가리킨다', async () => {
    await move(['a', 'b', 'c']);
    const [a, b, c] = (await stored('to')).pages.slice(2);
    expect([a.pdfPageNumber, c.pdfPageNumber]).toEqual([1, 2]);
    expect(a.pdfAssetId).toBeTruthy();
    expect(c.pdfAssetId).toBe(a.pdfAssetId);
    expect(b.pdfAssetId).toBeUndefined();
    const piece = (await getPdfPieceBlob(a.pdfAssetId!))!;
    const doc = await PDFDocument.load(await piece.arrayBuffer());
    expect(doc.getPages().map((p) => p.getWidth())).toEqual([310, 330]);
    expect(await linkTargets(piece)).toEqual([[2], [1]]);
  });

  it('조각을 쓰는 쪽을 다시 옮기면 같은 조각을 쓴다', async () => {
    await db.notebooks.put(nb('third', [paper('z')]));
    const { newPageIds } = await move(['a', 'c']);
    const pieceId = (await stored('to')).pages[2].pdfAssetId;
    await move([newPageIds[1]], 'to', 'third');
    expect((await stored('third')).pages[1]).toMatchObject({ pdfAssetId: pieceId, pdfPageNumber: 2 });
    expect(await db.assets.count()).toBe(1);
  });

  it('같은 노트 안에서 복사하면 조각을 만들지 않는다', async () => {
    await transferPages({ sourceId: 'from', targetId: 'from', pageIds: ['c'], position: END, mode: 'copy' });
    expect((await stored('from')).pages[4]).toMatchObject({ sourceType: 'pdf', pdfPageNumber: 3 });
    expect(await db.assets.count()).toBe(0);
  });

  it('쪽을 뽑아낼 수 없는 PDF는 통째로 조각이 된다', async () => {
    await db.pdfBlobs.put({ notebookId: 'from', blob: new Blob(['%PDF-1.7 locked']), updatedAt: 1 });
    await move(['c']);
    const page = (await stored('to')).pages[2];
    expect(page.pdfPageNumber).toBe(3);
    expect(await (await getPdfPieceBlob(page.pdfAssetId!))!.text()).toBe('%PDF-1.7 locked');
  });

  it('원본 PDF가 이 기기에 없으면 아무것도 옮기지 않는다', async () => {
    await db.pdfBlobs.clear();
    const before = await everything();
    await expect(move(['a'])).rejects.toThrow('원본 PDF');
    expect(await everything()).toEqual(before);
  });
});

describe('되돌리기', () => {
  it('이동을 되돌리면 쪽·필기·순서·날짜가 돌아온다', async () => {
    await savePageData('from', 'b', [stroke('s1')]);
    await db.notebooks.update('from', { dateMap: { '2027-01-02': 'b' } });
    const { undo } = await transferPages({ sourceId: 'from', targetId: 'to', pageIds: ['b', 'd'], position: { at: 'start' }, mode: 'move' });
    expect(await undo()).toBe(true);
    expect(await ids('from')).toEqual(['a', 'b', 'c', 'd']);
    expect(await ids('to')).toEqual(['x', 'y']);
    expect((await stored('from')).dateMap).toEqual({ '2027-01-02': 'b' });
    expect((await stored('to')).dateMap).toEqual({});
    expect((await db.pages.get('b'))!.strokes[0].id).toBe('s1');
    expect(await db.pages.where('notebookId').equals('to').count()).toBe(0);
  });

  it('복사도 되돌릴 수 있다', async () => {
    const { undo } = await transferPages({ sourceId: 'from', targetId: 'to', pageIds: ['b'], position: END, mode: 'copy' });
    expect(await undo()).toBe(true);
    expect(await ids('to')).toEqual(['x', 'y']);
    expect(await ids('from')).toEqual(['a', 'b', 'c', 'd']);
  });

  it('옮긴 사본이 수정됐으면 되돌리지 않고 아무것도 바꾸지 않는다', async () => {
    const { undo, newPageIds } = await transferPages({ sourceId: 'from', targetId: 'to', pageIds: ['b'], position: END, mode: 'move' });
    await savePageData('to', newPageIds[0], [stroke('later')]);
    const before = await everything();
    expect(await undo()).toBe(false);
    expect(await everything()).toEqual(before);
  });

  it('원래 노트가 휴지통에 있으면 되돌리지 않는다', async () => {
    const { undo } = await transferPages({ sourceId: 'from', targetId: 'to', pageIds: ['b'], position: END, mode: 'move' });
    await db.notebooks.update('from', { trashedAt: 5 });
    expect(await undo()).toBe(false);
    expect(await ids('to')).toHaveLength(3);
  });

  it('그 사이 원래 노트에서 바뀐 것은 유지한다', async () => {
    const { undo } = await transferPages({ sourceId: 'from', targetId: 'to', pageIds: ['b', 'c'], position: END, mode: 'move' });
    await db.notebooks.update('from', { pages: [paper('d'), paper('new'), paper('a')] });
    expect(await undo()).toBe(true);
    expect((await ids('from')).sort()).toEqual(['a', 'b', 'c', 'd', 'new']);
  });
});

describe('여러 쪽 삭제', () => {
  it('한 번에 지우고 한 번에 되돌린다', async () => {
    await savePageData('from', 'c', [stroke('s1')]);
    await db.notebooks.update('from', { dateMap: { '2027-01-02': 'c' } });
    const { undo } = (await deletePagesFrom('from', ['b', 'c']))!;
    expect(await ids('from')).toEqual(['a', 'd']);
    expect((await stored('from')).dateMap).toEqual({});
    expect(await db.pages.get('c')).toBeUndefined();
    expect(await undo()).toBe(true);
    expect(await ids('from')).toEqual(['a', 'b', 'c', 'd']);
    expect((await stored('from')).dateMap).toEqual({ '2027-01-02': 'c' });
    expect((await db.pages.get('c'))!.strokes).toHaveLength(1);
  });

  it('전부 지우는 것은 막는다', async () => {
    await expect(deletePagesFrom('from', ['a', 'b', 'c', 'd'])).rejects.toThrow('최소 1개의 페이지가 필요합니다.');
    expect(await ids('from')).toHaveLength(4);
  });
});

describe('이미지 정리와 되돌리기', () => {
  const pictureIn = async (id: string) =>
    ((await loadNotebookPages('from')).get(id)?.elements?.[0] as { dataUrl?: string } | undefined)?.dataUrl;
  afterEach(() => {
    vi.useRealTimers();
  });

  it('쪽을 지우고 이미지를 정리한 뒤 되돌려도 사진과 PDF 조각이 남는다', async () => {
    await savePageData('from', 'c', [], [el('i', 'image', { dataUrl: PNG })]);
    await db.assets.put({ id: 'piece', dataUrl: 'data:application/pdf;base64,AA==', byteLength: 1, createdAt: 1 } as never);
    await db.notebooks.update('from', {
      pages: (await stored('from')).pages.map((p) => (p.pageId === 'd' ? { ...pdfPage('d', 1), pdfAssetId: 'piece' } : p)),
    });
    const { undo } = (await deletePagesFrom('from', ['c', 'd']))!;
    await pruneUnusedAssets(0);
    expect(await undo()).toBe(true);
    expect(await pictureIn('c')).toBe(PNG);
    expect(await db.assets.get('piece')).toBeDefined();
  });

  it('되돌릴 수 없게 된 뒤에는 정리한다', async () => {
    await savePageData('from', 'c', [], [el('i', 'image', { dataUrl: PNG })]);
    await deletePagesFrom('from', ['c']);
    vi.useFakeTimers({ toFake: ['Date'], now: Date.now() + 5 * 60_000 });
    expect(await pruneUnusedAssets(0)).toBe(1);
  });

  it('쪽을 지우고 사진 용량을 줄인 뒤 되돌려도 사진이 남는다', async () => {
    await savePageData('from', 'c', [], [el('i', 'image', { dataUrl: PNG })]);
    const id = await computeAssetId(PNG);
    const { undo } = (await deletePagesFrom('from', ['c']))!;
    await applyRecompressedAssetsInDb({ replacements: new Map([[id, 'smaller']]), updatedStickers: [] });
    expect(await undo()).toBe(true);
    expect(await pictureIn('c')).toBe(PNG);
  });
});

describe('노트 복제', () => {
  const HABITS = { habits: [{ id: 'h1', name: '물', color: '#000', order: 0, updatedAt: 1 }], entries: { '2027-01-01|h:h1': { v: 1, t: 1 } } };
  beforeEach(async () => {
    await db.notebooks.put(
      nb('book', [pdfPage('p1', 1), paper('p2', { bookmarked: true, changedAt: 5 })], {
        title: '일기', folderId: 'f1', tags: ['집'], coverColor: '#abcdef', thumbnailDataUrl: PNG, viewMode: 'spread',
        favorite: true, isPrimaryDiary: true, isQuickMemo: true, hasSourcePdf: true, tracker: HABITS,
        dateMap: { '2027-01-02': 'p2' }, lastOpenedPageId: 'p2',
      }),
    );
    await db.pdfBlobs.put({ notebookId: 'book', blob: new Blob(['%PDF 원본']), updatedAt: 1 });
    await savePageData('book', 'p1', [stroke('s1')], [
      el('t1', 'text', { linkPageId: 'p2' }),
      el('i1', 'image', { dataUrl: PNG }),
      el('k1', 'tracker', { trackerType: 'today' }),
    ]);
  });

  it('사본의 필기를 바꿔도 원본은 그대로다', async () => {
    const copy = await duplicateNotebook('book');
    const [c1] = copy.pages.map((p) => p.pageId);
    expect((await db.pages.get(c1))!.strokes).toHaveLength(1);
    await savePageData(copy.id, c1, []);
    expect((await db.pages.get('p1'))!.strokes).toHaveLength(1);
    expect(await ids('book')).toEqual(['p1', 'p2']);
  });

  it('제목·폴더·태그·표지·트래커 기록·원본 PDF를 가져온다', async () => {
    const copy = await duplicateNotebook('book');
    expect(await stored(copy.id)).toMatchObject({
      title: '일기 사본', folderId: 'f1', tags: ['집'], coverColor: '#abcdef', thumbnailDataUrl: PNG,
      viewMode: 'spread', hasSourcePdf: true, tracker: HABITS,
    });
    expect(copy.pages).toMatchObject([{ sourceType: 'pdf', pdfPageNumber: 1 }, { bookmarked: true }]);
    expect(await (await db.pdfBlobs.get(copy.id))!.blob.text()).toBe('%PDF 원본');
    const queued = (await db.syncQueue.toArray()).map((q) => q.id);
    expect(queued).toEqual(
      expect.arrayContaining([`notebook-meta:${copy.id}`, `notebook-pdf:${copy.id}`, `page:${copy.id}:${copy.pages[0].pageId}`]),
    );
  });

  it('링크와 날짜 연결이 사본의 쪽을 가리킨다', async () => {
    const copy = await duplicateNotebook('book');
    const [c1, c2] = copy.pages.map((p) => p.pageId);
    expect(['p1', 'p2']).not.toContain(c2);
    expect(copy.dateMap).toEqual({ '2027-01-02': c2 });
    expect(copy.lastOpenedPageId).toBe(c2);
    const elements = (await loadNotebookPages(copy.id)).get(c1)!.elements!;
    expect(elements).toMatchObject([{ linkPageId: c2 }, { dataUrl: PNG }, { trackerType: 'today' }]);
    // Its date still comes from the calendar links, like in the original
    expect(elements[2]).not.toHaveProperty('dateKey');
  });

  it('대표 다이어리와 빠른 메모 표시는 빠진다', async () => {
    const copy = await stored((await duplicateNotebook('book')).id);
    expect([copy.isPrimaryDiary, copy.favorite, Boolean(copy.isQuickMemo)]).toEqual([false, false, false]);
    expect((await stored('book')).isPrimaryDiary).toBe(true);
  });

  it("사본의 사본은 '사본 2'다", async () => {
    const first = await duplicateNotebook('book');
    const second = await duplicateNotebook(first.id);
    expect([first.title, second.title]).toEqual(['일기 사본', '일기 사본 2']);
    expect((await duplicateNotebook('book')).title).toBe('일기 사본 3');
  });

  it('원본 PDF가 이 기기에 없으면 복제하지 않는다', async () => {
    await db.pdfBlobs.clear();
    await expect(duplicateNotebook('book')).rejects.toThrow('원본 PDF');
    expect(await db.notebooks.count()).toBe(3);
  });

  it('방금 쓴 획도 사본에 들어간다', async () => {
    useAppStore.setState({
      notebooks: await db.notebooks.toArray(), activeNotebookId: 'book', currentPageId: 'p2', pagesData: {}, historyByPage: {},
    });
    S().commitNewStroke('p2', stroke('fresh'));
    await S().duplicateNotebook('book');
    const copy = S().notebooks.find((n) => n.title === '일기 사본')!;
    expect((await db.pages.get(copy.pages[1].pageId))!.strokes).toHaveLength(1);
    expect(S().activeNotebookId).toBe('book');
  });
});

describe('열려 있는 노트에서', () => {
  const open = async (id = 'from') => {
    useAppStore.setState({
      notebooks: await db.notebooks.toArray(),
      activeNotebookId: id,
      currentPageId: (await stored(id)).pages[0].pageId,
      pagesData: Object.fromEntries(await loadNotebookPages(id)),
      historyByPage: {},
      toastAction: null,
      toastMessage: null,
    });
  };
  const shown = (id: string) => S().notebooks.find((n) => n.id === id)!.pages.map((p) => p.pageId);

  it('방금 쓴 획도 옮겨진다', async () => {
    await open();
    S().commitNewStroke('a', stroke('fresh'));
    await S().transferSelectedPages({ targetId: 'to', pageIds: ['a'], position: END, mode: 'move' });
    const copied = (await db.pages.get((await ids('to'))[2]))!;
    expect(copied.strokes).toHaveLength(1);
    // The delayed save of the old page must not bring it back
    await new Promise((r) => setTimeout(r, 400));
    expect(await db.pages.get('a')).toBeUndefined();
    expect(shown('from')).toEqual(['b', 'c', 'd']);
    expect(shown('to')).toHaveLength(3);
    expect(S().currentPageId).toBe('b');
    expect(S().pagesData.a).toBeUndefined();
  });

  it('이동의 되돌리기 버튼은 필기까지 화면에 되돌린다', async () => {
    await open();
    S().commitNewStroke('a', stroke('fresh'));
    await S().transferSelectedPages({ targetId: 'to', pageIds: ['a'], position: END, mode: 'move' });
    expect(S().toastAction?.label).toBe('되돌리기');
    S().toastAction!.run();
    await expect.poll(() => shown('from')).toEqual(['a', 'b', 'c', 'd']);
    expect(shown('to')).toEqual(['x', 'y']);
    await expect.poll(() => S().pagesData.a?.strokes.map((s) => s.id)).toEqual(['fresh']);
  });

  it('맨 앞에 쪽을 넣으면 받는 노트의 표지를 다시 그리고, 되돌리면 표지도 돌아온다', async () => {
    await savePageData('from', 'b', [stroke('s1'), stroke('s2')]);
    await open();
    await S().transferSelectedPages({ targetId: 'to', pageIds: ['b'], position: { at: 'start' }, mode: 'move' });
    const [first] = await ids('to');
    await expect.poll(async () => (await stored('to')).thumbnailDataUrl).toBe(`${first}:2`);
    // The screen follows the database a moment later
    await expect.poll(() => S().notebooks.find((n) => n.id === 'to')!.thumbnailDataUrl).toBe(`${first}:2`);
    S().toastAction!.run();
    await expect.poll(async () => (await stored('to')).thumbnailDataUrl).toBe('x:0');
  });

  it('뒤에 넣거나 배경 PDF가 아직 없으면 표지를 그대로 둔다', async () => {
    await db.notebooks.update('to', { thumbnailDataUrl: 'old' });
    await open();
    await S().transferSelectedPages({ targetId: 'to', pageIds: ['b'], position: END, mode: 'copy' });
    await db.notebooks.update('from', {
      pages: (await stored('from')).pages.map((p) => (p.pageId === 'c' ? { ...pdfPage('c', 1), pdfAssetId: 'missing' } : p)),
    });
    await S().transferSelectedPages({ targetId: 'to', pageIds: ['c'], position: { at: 'start' }, mode: 'copy' });
    await new Promise((r) => setTimeout(r, 150));
    expect((await stored('to')).thumbnailDataUrl).toBe('old');
  });

  it('복사는 되돌리기 없이 끝났다고만 알린다', async () => {
    await open();
    await S().transferSelectedPages({ targetId: 'to', pageIds: ['a', 'b'], position: END, mode: 'copy' });
    expect(S().toastMessage).toContain('2쪽을');
    expect(S().toastAction).toBeNull();
  });

  it('같은 노트에 복사한 쪽의 필기가 바로 보인다', async () => {
    await savePageData('from', 'a', [stroke('s1')], [el('i1', 'image', { dataUrl: PNG })]);
    await open();
    await S().transferSelectedPages({ targetId: 'from', pageIds: ['a'], position: END, mode: 'copy' });
    const copy = S().pagesData[shown('from')[4]];
    expect(copy.strokes).toHaveLength(1);
    expect(copy.elements![0]).toMatchObject({ dataUrl: PNG });
  });

  it('쓴 것을 저장하지 못했으면 옮기지 않는다', async () => {
    await open();
    S().commitNewStroke('a', stroke('fresh'));
    const spy = vi.spyOn(db.pages, 'put').mockRejectedValue(new Error('QuotaExceeded'));
    expect(await S().transferSelectedPages({ targetId: 'to', pageIds: ['a'], position: END, mode: 'move' })).toBe(false);
    spy.mockRestore();
    expect(await ids('from')).toHaveLength(4);
    expect(S().pagesData.a.strokes).toHaveLength(1);
    expect(S().toastMessage).toContain('못했습니다');
  });

  it('저장에 실패한 획은 다시 시도하면 함께 옮겨진다', async () => {
    await open();
    S().commitNewStroke('a', stroke('fresh'));
    const spy = vi.spyOn(db.pages, 'put').mockRejectedValue(new Error('QuotaExceeded'));
    const move = () => S().transferSelectedPages({ targetId: 'to', pageIds: ['a'], position: END, mode: 'move' });
    expect(await move()).toBe(false);
    expect(await move()).toBe(false);
    spy.mockRestore();
    expect(await move()).toBe(true);
    expect((await db.pages.get((await ids('to'))[2]))?.strokes).toHaveLength(1);
  });

  it('자동 저장에 실패한 획도 옮길 때 다시 저장한다', async () => {
    await open();
    const spy = vi.spyOn(db.pages, 'put').mockRejectedValue(new Error('QuotaExceeded'));
    S().commitNewStroke('a', stroke('fresh'));
    await new Promise((r) => setTimeout(r, 350));
    spy.mockRestore();
    expect(await S().transferSelectedPages({ targetId: 'to', pageIds: ['a'], position: END, mode: 'move' })).toBe(true);
    expect((await db.pages.get((await ids('to'))[2]))?.strokes).toHaveLength(1);
  });

  it('늦게 실패한 옛 저장이 더 새로운 필기를 덮지 않는다', async () => {
    await open();
    let fail = (_e: Error) => {};
    const spy = vi.spyOn(db.pages, 'put').mockImplementationOnce((() => new Promise((_, no) => (fail = no))) as never);
    S().commitNewStroke('a', stroke('one'));
    await expect.poll(() => spy.mock.calls.length).toBe(1);
    S().commitNewStroke('a', stroke('two'));
    fail(new Error('QuotaExceeded'));
    await new Promise((r) => setTimeout(r, 350));
    spy.mockRestore();
    await flushPendingPageSaves();
    expect((await db.pages.get('a'))!.strokes.map((s) => s.id)).toEqual(['one', 'two']);
  });

  it('옮기는 동안 쓴 획도 함께 옮겨진다', async () => {
    await db.notebooks.update('from', { hasSourcePdf: true, pages: [pdfPage('a', 1), paper('b')] });
    await db.pdfBlobs.put({ notebookId: 'from', blob: new Blob([await makePdf([310, 320], [[1, 2]])]), updatedAt: 1 });
    await open();
    const get = db.pdfBlobs.get.bind(db.pdfBlobs);
    const spy = vi.spyOn(db.pdfBlobs, 'get').mockImplementationOnce(((id: string) => {
      S().commitNewStroke('a', stroke('late'));
      return get(id);
    }) as never);
    await S().transferSelectedPages({ targetId: 'to', pageIds: ['a'], position: END, mode: 'move' });
    expect(spy).toHaveBeenCalled();
    spy.mockRestore();
    expect((await db.pages.get((await ids('to'))[2]))?.strokes).toHaveLength(1);
  });

  it('여러 쪽을 지우면 남은 쪽이 보이고, 한 번에 되돌린다', async () => {
    await open();
    S().commitNewStroke('b', stroke('fresh'));
    await S().deletePages(['a', 'b']);
    expect(shown('from')).toEqual(['c', 'd']);
    expect(S().currentPageId).toBe('c');
    S().toastAction!.run();
    await expect.poll(() => shown('from')).toEqual(['a', 'b', 'c', 'd']);
    await expect.poll(() => S().pagesData.b?.strokes).toHaveLength(1);
  });
});

describe('두 기기', () => {
  const sync = async () => (await import('../sync/syncEngine.ts')).runIncrementalSync('token');
  const count = async () => {
    const all = (await db.notebooks.toArray()).flatMap((n) => n.pages.map((p) => p.pageId));
    const texts = (await db.pages.toArray()).flatMap((p) => (p.elements ?? []).map((e) => (e as { text?: string }).text));
    return { pages: all.length, moved: texts.filter((t) => t === '옮길 쪽').length };
  };

  it('A에서 옮긴 쪽이 B에서 한 번만 보인다', async () => {
    await savePageData('from', 'b', [], [el('t1', 'text', { text: '옮길 쪽' })]);
    await sync();
    const a = await saveDevice();
    await wipeDevice();
    await sync();
    expect(await count()).toEqual({ pages: 6, moved: 1 });
    const b = await saveDevice();

    await a.load();
    await transferPages({ sourceId: 'from', targetId: 'to', pageIds: ['b'], position: END, mode: 'move' });
    await sync();
    await b.load();
    await sync();
    expect(await count()).toEqual({ pages: 6, moved: 1 });
    expect(await ids('to')).toHaveLength(3);
  });

  it('동기화된 뒤에 되돌려도 두 기기에 한 번만 보인다', async () => {
    await savePageData('from', 'b', [], [el('t1', 'text', { text: '옮길 쪽' })]);
    const { undo } = await transferPages({ sourceId: 'from', targetId: 'to', pageIds: ['b'], position: END, mode: 'move' });
    await sync();
    const a = await saveDevice();
    await wipeDevice();
    await sync();
    const b = await saveDevice();

    await a.load();
    expect(await undo()).toBe(true);
    await sync();
    await b.load();
    await sync();
    expect(await count()).toEqual({ pages: 6, moved: 1 });
    expect(await ids('from')).toEqual(['a', 'b', 'c', 'd']);
    expect(await ids('to')).toEqual(['x', 'y']);
  });

  const move = () => transferPages({ sourceId: 'from', targetId: 'to', pageIds: ['b'], position: END, mode: 'move' });
  const inkOf = async (id: string) => (await db.pages.get(id))?.strokes.map((x) => x.id) ?? null;
  /** Two devices with the same notebooks; page b has one stroke. Afterwards B is loaded */
  const twoDevices = async () => {
    await savePageData('from', 'b', [stroke('old')]);
    await sync();
    const a = await saveDevice();
    await wipeDevice();
    await sync();
    return { a, b: await saveDevice() };
  };

  it('B가 오프라인에서 쓴 필기는 A가 그 쪽을 옮겨도 남는다', async () => {
    const { a } = await twoDevices();
    await savePageData('from', 'b', [stroke('old'), stroke('fromB')]);
    const b = await saveDevice();
    await a.load();
    await new Promise((r) => setTimeout(r, 5));
    await move();
    await sync();
    const a2 = await saveDevice();
    await b.load();
    await sync();
    expect(await inkOf('b')).toEqual(['old', 'fromB']);
    expect(await ids('from')).toEqual(['a', 'b', 'c', 'd']);
    expect(await ids('to')).toHaveLength(3);
    await a2.load();
    await sync();
    expect(await inkOf('b')).toEqual(['old', 'fromB']);
    expect(await ids('from')).toEqual(['a', 'b', 'c', 'd']);
  });

  it('A가 아직 받지 않은 B의 필기는 A가 그 쪽을 옮겨도 남는다', async () => {
    const { a } = await twoDevices();
    await savePageData('from', 'b', [stroke('old'), stroke('fromB')]);
    await sync();
    const b = await saveDevice();
    await a.load();
    await new Promise((r) => setTimeout(r, 5));
    await move();
    await sync();
    expect(await inkOf('b')).toEqual(['old', 'fromB']);
    expect(await ids('from')).toEqual(['a', 'b', 'c', 'd']);
    await sync();
    expect(await inkOf('b')).toEqual(['old', 'fromB']);
    await b.load();
    await sync();
    expect(await inkOf('b')).toEqual(['old', 'fromB']);
    expect(await ids('from')).toEqual(['a', 'b', 'c', 'd']);
    expect(await ids('to')).toHaveLength(3);
  });

  it('내려받다 끊겨도 받지 않은 필기를 다음 동기화에서 되찾는다', async () => {
    const { a } = await twoDevices();
    await savePageData('from', 'b', [stroke('old'), stroke('fromB')]);
    await sync();
    await a.load();
    await move();
    for (const name of ['meta.json', 'b.json']) {
      drive.onTransfer = (n) => {
        if (n === name) throw new Error('offline');
      };
      await expect(sync()).rejects.toThrow('offline');
    }
    drive.onTransfer = null;
    await sync();
    expect(await inkOf('b')).toEqual(['old', 'fromB']);
    expect(await ids('from')).toEqual(['a', 'b', 'c', 'd']);
  });

  /** Another device changed sticker s; this device does something while downloading it */
  const stickerSync = async (meanwhile: () => Promise<unknown>) => {
    const s = { id: 's', name: 's', category: '처음', kind: 'image' as const, dataUrl: PNG, aspectRatio: 1, createdAt: 1000 };
    await addStickers([s]);
    await sync();
    const mine = await saveDevice();
    await setStickerCategory(['s'], '다른 기기');
    await sync();
    await mine.load();
    drive.onTransfer = async (name) => {
      if (name !== 's.json') return;
      drive.onTransfer = null;
      await new Promise((r) => setTimeout(r, 5));
      await meanwhile();
    };
    await sync();
    expect(drive.onTransfer).toBeNull();
  };

  it('동기화 도중 바꾼 스티커 분류가 덮이지 않는다', async () => {
    await stickerSync(() => setStickerCategory(['s'], '방금 바꿈'));
    expect((await db.stickers.get('s'))?.category).toBe('방금 바꿈');
    await sync();
    await wipeDevice();
    await sync();
    expect((await db.stickers.get('s'))?.category).toBe('방금 바꿈');
  });

  it('동기화 도중 지운 스티커가 되살아나지 않는다', async () => {
    await stickerSync(() => deleteStickers(['s']));
    expect(await db.stickers.get('s')).toBeUndefined();
    await sync();
    expect(await db.stickers.get('s')).toBeUndefined();
  });

  it('동기화하는 동안 쓴 뒤 바로 지운 쪽은 다시 나타나지 않는다', async () => {
    await savePageData('from', 'b', [stroke('old')]);
    drive.onTransfer = async (name) => {
      if (name !== 'c.json' && name !== 'syncote-index.json') return;
      drive.onTransfer = null;
      await savePageData('from', 'b', [stroke('old'), stroke('mine')]);
    };
    await sync();
    expect(await inkOf('b')).toEqual(['old', 'mine']);
    await deletePagesFrom('from', ['b']);
    await sync();
    await sync();
    expect(await ids('from')).toEqual(['a', 'c', 'd']);
    expect(await inkOf('b')).toBeNull();
  });

  it.each(['syncote-index.json', 'meta.json', 'x.json'])('동기화 도중(%s) 옮긴 쪽이 되살아나지 않는다', async (when) => {
    const { a, b } = await twoDevices();
    await savePageData('to', 'x', [stroke('fromB')]);
    await sync();
    await a.load();
    await savePageData('to', 'x', [stroke('fromA')]);
    let moved = false;
    drive.onTransfer = async (name) => {
      if (moved || name !== when) return;
      moved = true;
      await move();
    };
    await sync();
    expect(moved).toBe(true);
    expect(await ids('from')).toEqual(['a', 'c', 'd']);
    await sync();
    expect(await ids('from')).toEqual(['a', 'c', 'd']);
    expect(await ids('to')).toHaveLength(3);
    await b.load();
    await sync();
    expect(await ids('from')).toEqual(['a', 'c', 'd']);
    expect(await ids('to')).toHaveLength(3);
    expect(await inkOf('b')).toBeNull();
  });

  it('아직 내려받지 못한 쪽은 옮기거나 복제하지 않는다', async () => {
    await savePageData('from', 'b', [stroke('old')]);
    await sync();
    await wipeDevice();
    drive.onTransfer = (name) => {
      if (name === 'b.json') throw new Error('offline');
    };
    await expect(sync()).rejects.toThrow('offline');
    expect(await ids('from')).toHaveLength(4);
    if (!(await db.notebooks.get('to'))) await db.notebooks.put(nb('to', [paper('x'), paper('y')]));
    await expect(move()).rejects.toThrow('내려받지');
    await expect(duplicateNotebook('from')).rejects.toThrow('내려받지');
    expect(await ids('from')).toHaveLength(4);
    drive.onTransfer = null;
    await sync();
    await move();
    expect(await inkOf((await ids('to'))[2])).toHaveLength(1);
  });
});
