import 'fake-indexeddb/auto';
import * as ask from '../utils/askDialog.ts';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { StorageStatusCard } from '../components/common/StorageStatusCard.tsx';
import { computeAssetId, resetAssetCachesForTests } from '../db/pageAssets.ts';
import {
  addStickers,
  createTemplateNotebook,
  db,
  listSyncQueue,
  loadNotebookPages,
  putAssetRecord,
  savePageData,
} from '../db/storage.ts';
import * as imageOptimize from '../engine/imageOptimize.ts';
import { inspectStorageBreakdown, recompressStoredImages } from '../engine/storageDiagnostics.ts';
import { useAppStore } from '../store/useAppStore.ts';
import { SYNCOTE_SCHEMA_VERSION, type ImageElement, type StickerItem } from '../types/schema.ts';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

function makeDataUrl(byteSize: number, seed: number, mime = 'image/png'): string {
  const bytes = new Uint8Array(byteSize);
  for (let i = 0; i < byteSize; i += 1) {
    bytes[i] = (i * 17 + seed) & 0xff;
  }
  let bin = '';
  const CHUNK = 0x8000;
  for (let i = 0; i < bytes.length; i += CHUNK) {
    bin += String.fromCharCode(...bytes.subarray(i, i + CHUNK));
  }
  return `data:${mime};base64,${btoa(bin)}`;
}

async function flush(times = 6) {
  for (let i = 0; i < times; i += 1) {
    await act(async () => {
      await new Promise((r) => setTimeout(r, 5));
    });
  }
}

describe('storageDiagnostics & batch image recompression', () => {
  let container: HTMLDivElement;
  let root: Root | null = null;

  beforeEach(async () => {
    resetAssetCachesForTests();
    await Promise.all(db.tables.map((t) => t.clear()));
    container = document.createElement('div');
    document.body.appendChild(container);
    Object.defineProperty(navigator, 'storage', {
      value: {
        persisted: vi.fn().mockResolvedValue(true),
        estimate: vi.fn().mockResolvedValue({ usage: 100_000, quota: 10_000_000 }),
      },
      configurable: true,
    });
    useAppStore.setState({
      activeNotebookId: null,
      currentPageId: null,
      pagesData: {},
      historyByPage: {},
      notebooks: [],
      stickers: [],
      googleConnected: false,
    });
  });

  afterEach(() => {
    if (root) {
      act(() => root?.unmount());
      root = null;
    }
    container.remove();
    vi.restoreAllMocks();
  });

  it('computes accurate deduplicated storage breakdown and sorts notebooks largest-first', async () => {
    const sharedImg = makeDataUrl(4096, 1, 'image/jpeg');
    const secondImg = makeDataUrl(2048, 2, 'image/jpeg');
    const orphanImg = makeDataUrl(3000, 3, 'image/png');
    const stickerImg = makeDataUrl(1500, 4, 'image/webp');

    const nbSmall = await createTemplateNotebook({ title: '작은 노트', template: 'blank' });
    const nbBig = await createTemplateNotebook({ title: '큰 PDF 노트', template: 'blank' });
    await db.notebooks.update(nbSmall.id, { trashedAt: Date.now() });
    const pdfBlob = new Blob([new Uint8Array(8192)], { type: 'application/pdf' });
    await db.pdfBlobs.put({
      notebookId: nbBig.id,
      blob: pdfBlob,
      updatedAt: Date.now(),
    });
    // Node structuredClone inside fake-indexeddb drops jsdom Blob internals (size -> undefined).
    vi.spyOn(db.pdfBlobs, 'toArray').mockResolvedValue([
      { notebookId: nbBig.id, blob: pdfBlob, updatedAt: Date.now() },
    ]);

    const elShared1: ImageElement = {
      id: 'img_1',
      kind: 'image',
      x: 0.1,
      y: 0.1,
      w: 0.2,
      h: 0.2,
      rotation: 0,
      dataUrl: sharedImg,
    };
    const elShared2: ImageElement = { ...elShared1, id: 'img_2' };
    const elSecond: ImageElement = { ...elShared1, id: 'img_3', dataUrl: secondImg };

    await savePageData(nbBig.id, nbBig.pages[0].pageId, [], [elShared1, elSecond]);
    await savePageData(nbSmall.id, nbSmall.pages[0].pageId, [], [elShared2]);
    await putAssetRecord({ id: 'as_orphan_diag', dataUrl: orphanImg, createdAt: 1 });

    const customSticker: StickerItem = {
      id: 'stk_custom_diag',
      name: '내 스티커',
      category: '내 스티커',
      kind: 'image',
      dataUrl: stickerImg,
      aspectRatio: 1,
      createdAt: Date.now(),
    };
    await addStickers([customSticker]);

    const breakdown = await inspectStorageBreakdown();
    expect(breakdown).not.toBeNull();
    expect(breakdown!.pdfBytes).toBe(8192);
    // Shared image counted once globally despite being used in 2 notebooks (3 element refs total)
    expect(breakdown!.uniqueImageAssetCount).toBe(2);
    expect(breakdown!.totalImageReferenceCount).toBe(3);
    expect(breakdown!.imageAssetsBytes).toBe(4096 + 2048);
    expect(breakdown!.orphanAssetsCount).toBe(1);
    expect(breakdown!.orphanAssetsBytes).toBe(3000);
    expect(breakdown!.customStickerCount).toBe(1);
    expect(breakdown!.customStickersBytes).toBeGreaterThanOrEqual(1500);
    expect(breakdown!.notebooks[0].title).toBe('큰 PDF 노트');
    expect(breakdown!.notebooks[0].pdfBytes).toBe(8192);
    expect(breakdown!.notebooks[0].imageBytes).toBe(4096 + 2048);
    expect(breakdown!.notebooks[1].title).toBe('작은 노트');
    expect(breakdown!.notebooks[1].trashed).toBe(true);
    expect(breakdown!.notebooks[1].imageBytes).toBe(4096);
    expect(breakdown!.totalBytes).toBe(
      breakdown!.pdfBytes +
        breakdown!.imageAssetsBytes +
        breakdown!.orphanAssetsBytes +
        breakdown!.customStickersBytes +
        breakdown!.inkAndMetaBytes,
    );
  });

  it('recompressStoredImages atomically replaces assets, updates stickers/syncQueue, skips small ones, and removes orphans', async () => {
    const bigImg = makeDataUrl(6000, 11, 'image/png');
    const bigCompressed = makeDataUrl(2000, 12, 'image/webp');
    const smallImg = makeDataUrl(1200, 13, 'image/webp');
    const bigSticker = makeDataUrl(5000, 14, 'image/png');
    const bigStickerCompressed = makeDataUrl(1400, 15, 'image/webp');

    const nb = await createTemplateNotebook({ title: '압축 테스트', template: 'blank' });
    const pageId = nb.pages[0].pageId;
    await savePageData(
      nb.id,
      pageId,
      [],
      [
        {
          id: 'el_big',
          kind: 'image',
          x: 0.1,
          y: 0.1,
          w: 0.3,
          h: 0.3,
          rotation: 0,
          dataUrl: bigImg,
        },
        {
          id: 'el_small',
          kind: 'image',
          x: 0.5,
          y: 0.1,
          w: 0.2,
          h: 0.2,
          rotation: 0,
          dataUrl: smallImg,
        },
      ],
    );
    await addStickers([{
      id: 'stk_big',
      name: '큰 스티커',
      category: '내 스티커',
      kind: 'image',
      dataUrl: bigSticker,
      aspectRatio: 1,
      createdAt: 100,
    }]);
    await db.syncQueue.clear();

    const oldBigId = await computeAssetId(bigImg);
    const newBigId = await computeAssetId(bigCompressed);
    const smallId = await computeAssetId(smallImg);

    const report = await recompressStoredImages({
      preset: 'saving',
      includeStickers: true,
      compressFn: async (url) => {
        if (url === bigImg) {
          return {
            changed: true,
            dataUrl: bigCompressed,
            originalBytes: 6000,
            optimizedBytes: 2000,
            mimeType: 'image/webp',
          };
        }
        if (url === bigSticker) {
          return {
            changed: true,
            dataUrl: bigStickerCompressed,
            originalBytes: 5000,
            optimizedBytes: 1400,
            mimeType: 'image/webp',
          };
        }
        return {
          changed: false,
          dataUrl: url,
          originalBytes: 1200,
          optimizedBytes: 1200,
          mimeType: 'image/webp',
        };
      },
    });

    expect(report.scannedCount).toBe(3);
    expect(report.optimizedCount).toBe(2);
    expect(report.skippedCount).toBe(1);
    expect(report.failedCount).toBe(0);
    expect(report.updatedPagesCount).toBe(1);
    expect(report.updatedStickersCount).toBe(1);
    expect(report.savedBytes).toBe(7600);

    expect(await db.assets.get(oldBigId)).toBeUndefined();
    expect(await db.assets.get(newBigId)).toBeTruthy();
    expect(await db.assets.get(smallId)).toBeTruthy();

    const loaded = await loadNotebookPages(nb.id);
    const elems = loaded.get(pageId)!.elements! as ImageElement[];
    expect(elems.find((e) => e.id === 'el_big')?.dataUrl).toBe(bigCompressed);
    expect(elems.find((e) => e.id === 'el_small')?.dataUrl).toBe(smallImg);

    const updatedStk = await db.stickers.get('stk_big');
    expect(updatedStk?.dataUrl).toBe(bigStickerCompressed);

    const queue = await listSyncQueue();
    expect(queue.some((q) => q.entityType === 'page' && q.entityId === pageId)).toBe(true);
    expect(queue.some((q) => q.entityType === 'sticker' && q.entityId === 'stk_big')).toBe(true);
    expect(queue.some((q) => q.entityType === 'index')).toBe(true);
  });

  it('store recompressExistingImages refreshes active open page and prunes stale undo history', async () => {
    const bigImg = makeDataUrl(5000, 21, 'image/png');
    const slimImg = makeDataUrl(1500, 22, 'image/webp');
    vi.spyOn(imageOptimize, 'recompressImageDataUrl').mockResolvedValue({
      changed: true,
      dataUrl: slimImg,
      originalBytes: 5000,
      optimizedBytes: 1500,
      mimeType: 'image/webp',
    });

    const nb = await createTemplateNotebook({ title: '열린 노트', template: 'blank' });
    const pageId = nb.pages[0].pageId;
    await savePageData(nb.id, pageId, [], [
      { id: 'img_open', kind: 'image', x: 0, y: 0, w: 0.3, h: 0.3, rotation: 0, dataUrl: bigImg },
    ]);
    const initialPages = Object.fromEntries(await loadNotebookPages(nb.id));
    useAppStore.setState({
      notebooks: [nb],
      activeNotebookId: nb.id,
      currentPageId: pageId,
      pagesData: initialPages,
      historyByPage: {
        [pageId]: {
          past: [{ strokes: [], elements: [] }],
          future: [],
        },
      },
    });

    const report = await useAppStore.getState().recompressExistingImages('saving');
    expect(report.optimizedCount).toBe(1);
    expect((useAppStore.getState().pagesData[pageId].elements![0] as ImageElement).dataUrl).toBe(
      slimImg,
    );
    expect(useAppStore.getState().canUndo(pageId)).toBe(false);
  });

  it('StorageStatusCard renders breakdown, prunes orphans, and runs batch optimization UI', async () => {
    const bigImg = makeDataUrl(4500, 31, 'image/png');
    const slimImg = makeDataUrl(1200, 32, 'image/webp');
    const orphanImg = makeDataUrl(2200, 33, 'image/png');

    vi.spyOn(imageOptimize, 'recompressImageDataUrl').mockResolvedValue({
      changed: true,
      dataUrl: slimImg,
      originalBytes: 4500,
      optimizedBytes: 1200,
      mimeType: 'image/webp',
    });
    vi.spyOn(ask, 'askConfirm').mockResolvedValue(true);

    const nb = await createTemplateNotebook({ title: 'UI 테스트 노트', template: 'blank' });
    await db.pdfBlobs.put({
      notebookId: nb.id,
      blob: new Blob([new Uint8Array(2048)], { type: 'application/pdf' }),
      updatedAt: Date.now(),
    });
    await savePageData(nb.id, nb.pages[0].pageId, [], [
      { id: 'ui_img', kind: 'image', x: 0, y: 0, w: 0.3, h: 0.3, rotation: 0, dataUrl: bigImg },
    ]);
    await putAssetRecord({ id: 'as_ui_orphan', dataUrl: orphanImg, createdAt: 1 });
    // Ensure schemaVersion check keeps TS happy for type import
    expect(SYNCOTE_SCHEMA_VERSION).toBe(1);

    root = createRoot(container);
    act(() => root?.render(<StorageStatusCard />));
    await flush(8);

    expect(container.querySelector('#storage-breakdown')).not.toBeNull();
    expect(container.textContent).toContain('PDF 원본');
    expect(container.textContent).toContain('UI 테스트 노트');
    const pruneBtn = container.querySelector('#btn-prune-orphan-assets') as HTMLButtonElement;
    expect(pruneBtn).not.toBeNull();

    await act(async () => {
      pruneBtn.click();
    });
    await flush(8);
    expect(await db.assets.get('as_ui_orphan')).toBeUndefined();
    expect(container.querySelector('#btn-prune-orphan-assets')).toBeNull();

    const batchBtn = container.querySelector('#btn-batch-optimize-images') as HTMLButtonElement;
    expect(batchBtn.disabled).toBe(false);
    await act(async () => {
      batchBtn.click();
    });
    await flush(10);

    const resultEl = container.querySelector('#batch-optimize-result');
    expect(resultEl?.textContent).toContain('이미지 1개 경량화 완료');
    expect(resultEl?.textContent).toContain('절감');
  });
});
