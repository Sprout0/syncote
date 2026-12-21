import 'fake-indexeddb/auto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  blobToDataUrl,
  collectAssetIds,
  computeAssetId,
  dataUrlToBlob,
  dehydratePage,
  hydratePage,
  resetAssetCachesForTests,
  type AssetRecord,
  type AssetStore,
} from '../db/pageAssets.ts';
import { SYNCOTE_SCHEMA_VERSION, type ImageElement, type PageData, type StickerElement } from '../types/schema.ts';

// In-memory Google Drive used by the sync round-trip test
const drive = vi.hoisted(() => {
  let seq = 1;
  const nodes = new Map<
    string,
    { id: string; name: string; parent?: string; mime: string; json?: string; blob?: Blob; folder?: boolean }
  >();
  const uploads: string[] = [];
  return {
    nodes,
    uploads,
    reset() {
      nodes.clear();
      uploads.length = 0;
      seq = 1;
    },
    newId() {
      return `drv_${seq++}`;
    },
  };
});

vi.mock('../sync/driveClient.ts', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../sync/driveClient.ts')>();
  const find = (name: string, parent?: string) =>
    [...drive.nodes.values()].find((n) => n.name === name && (!parent || n.parent === parent)) ?? null;
  return {
    ...actual,
    findDriveItem: async (_t: string, p: { name: string; parentId?: string }) => {
      const n = find(p.name, p.parentId);
      return n ? { id: n.id, name: n.name, mimeType: n.mime } : null;
    },
    verifyDriveItemExists: async (_t: string, id: string) => drive.nodes.has(id),
    ensureDriveFolder: async (_t: string, name: string, parentId?: string) => {
      const existing = find(name, parentId);
      if (existing) return existing.id;
      const id = drive.newId();
      drive.nodes.set(id, { id, name, parent: parentId, mime: 'folder', folder: true });
      return id;
    },
    uploadDriveJsonFile: async (
      _t: string,
      p: { fileId?: string; name: string; parentId: string; data: unknown },
    ) => {
      const id = p.fileId && drive.nodes.has(p.fileId) ? p.fileId : (find(p.name, p.parentId)?.id ?? drive.newId());
      drive.nodes.set(id, { id, name: p.name, parent: p.parentId, mime: 'application/json', json: JSON.stringify(p.data) });
      drive.uploads.push(p.name);
      return id;
    },
    uploadDriveBinaryFile: async (
      _t: string,
      p: { fileId?: string; name: string; parentId: string; blob: Blob; mimeType: string },
    ) => {
      const id = p.fileId && drive.nodes.has(p.fileId) ? p.fileId : (find(p.name, p.parentId)?.id ?? drive.newId());
      drive.nodes.set(id, { id, name: p.name, parent: p.parentId, mime: p.mimeType, blob: p.blob });
      drive.uploads.push(p.name);
      return id;
    },
    downloadDriveJsonFile: async (_t: string, id: string) => {
      const n = drive.nodes.get(id);
      if (!n?.json) throw new actual.DriveApiError('Not Found', 404);
      return JSON.parse(n.json);
    },
    downloadDriveBlobFile: async (_t: string, id: string) => {
      const n = drive.nodes.get(id);
      if (!n?.blob) throw new actual.DriveApiError('Not Found', 404);
      return n.blob;
    },
    trashDriveFile: async (_t: string, id: string) => {
      drive.nodes.delete(id);
    },
  };
});

const PNG_URL =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';

function memoryStore(): AssetStore & { map: Map<string, AssetRecord>; puts: number } {
  const map = new Map<string, AssetRecord>();
  const store = {
    map,
    puts: 0,
    getMany: async (ids: string[]) => ids.map((id) => map.get(id)),
    putIfMissing: async (rec: AssetRecord) => {
      if (!map.has(rec.id)) {
        map.set(rec.id, rec);
        store.puts += 1;
      }
    },
  };
  return store;
}

function imageEl(id: string, dataUrl = PNG_URL): ImageElement {
  return { id, kind: 'image', x: 0.1, y: 0.1, w: 0.2, h: 0.2, rotation: 0, dataUrl };
}

function pageWith(elements: PageData['elements'], pageId = 'pg_a', notebookId = 'nb_a'): PageData {
  return {
    schemaVersion: SYNCOTE_SCHEMA_VERSION,
    pageId,
    notebookId,
    revision: 1,
    updatedAt: Date.now(),
    strokes: [],
    elements,
  };
}

describe('pageAssets (pure)', () => {
  beforeEach(() => resetAssetCachesForTests());

  it('dehydrates images to content-addressed assets, deduplicating identical images', async () => {
    const store = memoryStore();
    const sticker: StickerElement = {
      id: 'st',
      kind: 'sticker',
      x: 0,
      y: 0,
      w: 0.1,
      h: 0.1,
      rotation: 0,
      stickerKind: 'image',
      dataUrl: PNG_URL,
    };
    const page = pageWith([imageEl('e1'), imageEl('e2'), sticker]);
    const out = await dehydratePage(page, store);
    const assetId = await computeAssetId(PNG_URL);

    expect(store.map.size).toBe(1);
    expect(store.puts).toBe(1);
    for (const el of out.elements ?? []) {
      expect((el as ImageElement).dataUrl).toBe('');
      expect((el as ImageElement).assetId).toBe(assetId);
    }
    expect(JSON.stringify(out)).not.toContain('base64');
    expect(collectAssetIds(out)).toEqual([assetId]);
    // original (in-memory) page untouched
    expect((page.elements![0] as ImageElement).dataUrl).toBe(PNG_URL);
  });

  it('hydrates back, leaves unknown assets empty, and is a no-op for text-only pages', async () => {
    const store = memoryStore();
    const dehydrated = await dehydratePage(pageWith([imageEl('e1')]), store);
    const hydrated = await hydratePage(dehydrated, store);
    expect((hydrated.elements![0] as ImageElement).dataUrl).toBe(PNG_URL);

    const missing = await hydratePage(
      pageWith([{ ...imageEl('e9', ''), assetId: 'as_unknown' }]),
      memoryStore(),
    );
    expect((missing.elements![0] as ImageElement).dataUrl).toBe('');

    const plain = pageWith([]);
    expect(await dehydratePage(plain, store)).toBe(plain);
  });

  it('converts dataUrl ⇄ Blob losslessly', async () => {
    const blob = dataUrlToBlob(PNG_URL)!;
    expect(blob.type).toBe('image/png');
    expect(await blobToDataUrl(blob)).toBe(PNG_URL);
  });
});

describe('storage + sync with separated image assets (fake IndexedDB)', () => {
  let storage: typeof import('../db/storage.ts');
  let sync: typeof import('../sync/syncEngine.ts');

  beforeEach(async () => {
    resetAssetCachesForTests();
    drive.reset();
    storage = await import('../db/storage.ts');
    sync = await import('../sync/syncEngine.ts');
    await Promise.all(storage.db.tables.map((t) => t.clear()));
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('stores pages by reference and loads them with images restored', async () => {
    await storage.savePageData('nb_a', 'pg_a', [], [imageEl('e1')]);
    const raw = await storage.db.pages.get('pg_a');
    expect(((raw)!.elements![0] as ImageElement).dataUrl).toBe('');
    expect(await storage.db.assets.count()).toBe(1);

    const loaded = await storage.loadNotebookPages('nb_a');
    expect(((loaded.get('pg_a'))!.elements![0] as ImageElement).dataUrl).toBe(PNG_URL);
  });

  it('migrates legacy inline pages without bumping revision, and prunes unreferenced assets', async () => {
    const legacy = pageWith([imageEl('e1')]);
    await storage.db.pages.put(legacy);
    expect(await storage.migrateInlinePageImages()).toBe(1);
    const after = await storage.db.pages.get('pg_a');
    expect(after?.revision).toBe(legacy.revision);
    expect(((after)!.elements![0] as ImageElement).assetId).toBeTruthy();

    await storage.putAssetRecord({ id: 'as_orphan', dataUrl: PNG_URL, createdAt: 1 });
    expect(await storage.pruneUnusedAssets(0)).toBe(1);
    expect(await storage.db.assets.get('as_orphan')).toBeUndefined();
    expect(await storage.db.assets.count()).toBe(1); // referenced asset kept
  });

  it('device A uploads the image once; device B downloads the page and the image', async () => {
    // ---- Device A: notebook with an image on its first page
    const nb = await storage.createTemplateNotebook({ title: '이미지 노트', template: 'blank' });
    const pageId = nb.pages[0].pageId;
    await storage.savePageData(nb.id, pageId, [], [imageEl('e1'), imageEl('e2')]);
    await sync.runIncrementalSync('token');

    const assetId = await computeAssetId(PNG_URL);
    const assetUploads = drive.uploads.filter((n) => n === assetId);
    expect(assetUploads).toHaveLength(1);
    const pageNode = [...drive.nodes.values()].find((n) => n.name === `${pageId}.json`);
    expect(pageNode?.json).toBeTruthy();
    expect(pageNode?.json).not.toContain('base64');
    expect(pageNode?.json).toContain(assetId);

    // A second edit re-uploads the page JSON but not the image
    await storage.savePageData(nb.id, pageId, [], [imageEl('e1')]);
    await sync.runIncrementalSync('token');
    expect(drive.uploads.filter((n) => n === assetId)).toHaveLength(1);

    // ---- Device B: empty local database, same Drive
    await Promise.all(storage.db.tables.map((t) => t.clear()));
    resetAssetCachesForTests();
    await sync.runIncrementalSync('token');

    const pages = await storage.loadNotebookPages(nb.id);
    const el = pages.get(pageId)?.elements![0] as ImageElement;
    expect(el.assetId).toBe(assetId);
    expect(el.dataUrl).toBe(PNG_URL);
  });

  it('re-uploads image assets when Drive folder is reset or switched to a new root folder', async () => {
    const nb = await storage.createTemplateNotebook({ title: '초기화 테스트', template: 'blank' });
    const pageId = nb.pages[0].pageId;
    await storage.savePageData(nb.id, pageId, [], [imageEl('e1')]);
    await sync.runIncrementalSync('token');

    const assetId = await computeAssetId(PNG_URL);
    expect(drive.uploads.filter((n) => n === assetId)).toHaveLength(1);

    // Simulate Drive reset / switching Google account: remote nodes gone, local syncMeta remains
    drive.nodes.clear();
    drive.uploads.length = 0;

    await sync.runIncrementalSync('token');
    expect(drive.uploads.filter((n) => n === assetId)).toHaveLength(1);

    // Clean Device B downloads the page and hydrates the image from the new root folder
    await Promise.all(storage.db.tables.map((t) => t.clear()));
    resetAssetCachesForTests();
    await sync.runIncrementalSync('token');

    const pages = await storage.loadNotebookPages(nb.id);
    const el = pages.get(pageId)?.elements![0] as ImageElement;
    expect(el.assetId).toBe(assetId);
    expect(el.dataUrl).toBe(PNG_URL);
  });

  it('syncNow prunes tabs for remotely deleted notebooks and drops stale undo history on active page', async () => {
    const { useAppStore } = await import('../store/useAppStore.ts');
    const { saveGoogleSession } = await import('../sync/googleAuth.ts');
    localStorage.clear();
    saveGoogleSession({
      accessToken: 'tok_sync_test',
      expiresAt: Date.now() + 3600_000,
      user: { email: 'user@example.com' },
      clientId: 'cid',
    });

    const nbA = await storage.createTemplateNotebook({ title: '노트 A', template: 'blank' });
    const nbB = await storage.createTemplateNotebook({ title: '노트 B', template: 'blank' });
    const pgA = nbA.pages[0].pageId;
    await sync.runIncrementalSync('token');

    useAppStore.setState({
      notebooks: [nbA, nbB],
      openTabIds: [nbA.id, nbB.id],
      activeNotebookId: nbA.id,
      currentPageId: pgA,
      pagesData: Object.fromEntries(await storage.loadNotebookPages(nbA.id)),
      historyByPage: {},
      googleConnected: true,
      googleSessionExpired: false,
    });
    // Record a local stroke so pgA has undo history
    useAppStore.getState().applyPageSnapshot(
      pgA,
      [
        {
          id: 'stk_local',
          tool: 'ballpoint',
          color: '#000000',
          size: 2,
          opacity: 1,
          points: [
            { x: 0.1, y: 0.1, p: 0.5, t: 0 },
            { x: 0.2, y: 0.2, p: 0.5, t: 10 },
          ],
          bbox: [0.1, 0.1, 0.2, 0.2],
        },
      ],
      [],
      true,
    );
    expect(useAppStore.getState().canUndo(pgA)).toBe(true);

    // Flush the local edit & simulate remote deletion of nbB + remote update on pgA
    await storage.savePageData(nbA.id, pgA, useAppStore.getState().pagesData[pgA].strokes, []);
    const indexNode = [...drive.nodes.values()].find((n) => n.name === 'syncote-index.json')!;
    const idxData = JSON.parse(indexNode.json!);
    idxData.tombstones.notebooks[nbB.id] = Date.now() + 1000;
    const remoteTs = Date.now() + 5000;
    const pgANode = [...drive.nodes.values()].find((n) => n.name === `${pgA}.json`)!;
    if (pgANode) {
      const pgAData = JSON.parse(pgANode.json!);
      pgAData.updatedAt = remoteTs;
      pgAData.revision += 2;
      pgAData.strokes = [
        ...pgAData.strokes,
        {
          id: 'stk_remote',
          tool: 'ballpoint',
          color: '#ff0000',
          size: 2,
          opacity: 1,
          points: [
            { x: 0.3, y: 0.3, p: 0.5, t: 0 },
            { x: 0.4, y: 0.4, p: 0.5, t: 10 },
          ],
          bbox: [0.3, 0.3, 0.4, 0.4],
          updatedAt: remoteTs,
        },
      ];
      pgANode.json = JSON.stringify(pgAData);
      idxData.notebooks[nbA.id].pages[pgA] = {
        revision: pgAData.revision,
        updatedAt: remoteTs,
      };
    } else {
      // First upload of pgA didn't exist yet? Create remote copy in Drive
      const nbARec = await storage.getSyncMeta<{ pagesFolderId?: string; folderId: string }>(
        `nb_sync:${nbA.id}`,
      );
      if (nbARec?.pagesFolderId) {
        const id = drive.newId();
        const remotePg = {
          schemaVersion: SYNCOTE_SCHEMA_VERSION,
          pageId: pgA,
          notebookId: nbA.id,
          revision: 5,
          updatedAt: remoteTs,
          strokes: [
            {
              id: 'stk_remote',
              tool: 'ballpoint',
              color: '#ff0000',
              size: 2,
              opacity: 1,
              points: [
                { x: 0.3, y: 0.3, p: 0.5, t: 0 },
                { x: 0.4, y: 0.4, p: 0.5, t: 10 },
              ],
              bbox: [0.3, 0.3, 0.4, 0.4],
              updatedAt: remoteTs,
            },
          ],
          elements: [],
        };
        drive.nodes.set(id, {
          id,
          name: `${pgA}.json`,
          parent: nbARec.pagesFolderId,
          mime: 'application/json',
          json: JSON.stringify(remotePg),
        });
        idxData.notebooks[nbA.id].pages[pgA] = { revision: 5, updatedAt: remoteTs };
      }
    }
    indexNode.json = JSON.stringify(idxData);

    await useAppStore.getState().syncNow({ silent: true });

    expect(useAppStore.getState().openTabIds).toEqual([nbA.id]);
    expect(useAppStore.getState().pagesData[pgA].strokes.some((s) => s.id === 'stk_remote')).toBe(
      true,
    );
    expect(useAppStore.getState().canUndo(pgA)).toBe(false);
  });
});
