import { act, createElement } from 'react';
import * as ask from '../utils/askDialog.ts';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type {
  AppSettings,
  Folder,
  NotebookMeta,
  PageData,
  PageElement,
  PageRef,
  PaperTemplate,
  StickerItem,
  Stroke,
  SyncQueueEntityType,
  SyncQueueItem,
  SyncTombstones,
  TextElement,
} from '../types/schema.ts';
import { SYNCOTE_SCHEMA_VERSION } from '../types/schema.ts';
import { DRIVE_ROOT_FOLDER_NAME } from '../utils/appChannel.ts';

interface MockDbState {
  settings: AppSettings;
  folders: Folder[];
  notebooks: NotebookMeta[];
  pagesData: Map<string, PageData>;
  pdfBlobs: Map<string, Blob>;
  stickers: StickerItem[];
  syncQueue: SyncQueueItem[];
  syncMeta: Map<string, unknown>;
  tombstones: SyncTombstones;
}

const mockStore = vi.hoisted(() => {
  const defaultPen = {
    fountain: { color: '#111827', size: 2.2, opacity: 1 },
    ballpoint: { color: '#111827', size: 2, opacity: 1 },
    brush: { color: '#111827', size: 4.5, opacity: 0.9 },
    highlighter: { color: '#facc15', size: 14, opacity: 0.35 },
  };
  const emptyTombstones = (): SyncTombstones => ({
    folders: {},
    notebooks: {},
    pages: {},
    stickers: {},
  });
  const makeDefaultSettings = (): AppSettings => ({
    librarySort: 'recent',
    themeMode: 'light',
    toolbarDock: 'top',
    palmRejection: true,
    pdfNightMode: false,
    shapeSnapEnabled: true,
    scribbleEraseEnabled: true,
    showDiaryEvents: false,
    straightLineHighlighter: false,
    tapeColor: '#fef08a',
    tapePattern: 'solid',
    sPenButtonAction: 'off',
    penConfigs: { ...defaultPen },
    eraserMode: 'stroke',
    eraserSize: 16,
    highlighterOnlyEraser: false,
    zoomWindowScale: 2,
    textDefaults: {
      fontFamily: 'sans',
      fontSize: 15,
      color: '#111827',
      backgroundColor: 'transparent',
    },
    penFavorites: [],
    imageQualityPreset: 'standard',
    googleClientId: '',
    autoSyncEnabled: true,
    pageFitMode: 'page',
    toolbarLayout: [],
    recentColors: [],
  });

  const db: MockDbState = {
    settings: makeDefaultSettings(),
    folders: [],
    notebooks: [],
    pagesData: new Map(),
    pdfBlobs: new Map(),
    stickers: [],
    syncQueue: [],
    syncMeta: new Map(),
    tombstones: emptyTombstones(),
  };

  let idSeq = 1;
  const nextId = (prefix: string) => `${prefix}_${idSeq++}`;

  const enqueue = (entityType: SyncQueueEntityType, entityId: string, notebookId?: string) => {
    const id = `${entityType}:${entityId}`;
    const idx = db.syncQueue.findIndex((item) => item.id === id);
    const entry: SyncQueueItem = {
      id,
      entityType,
      entityId,
      notebookId,
      updatedAt: Date.now(),
    };
    if (idx >= 0) db.syncQueue[idx] = entry;
    else db.syncQueue.push(entry);
  };

  const reset = () => {
    db.settings = makeDefaultSettings();
    db.folders = [];
    db.notebooks = [];
    db.pagesData.clear();
    db.pdfBlobs.clear();
    db.stickers = [];
    db.syncQueue = [];
    db.syncMeta.clear();
    db.tombstones = emptyTombstones();
    idSeq = 1;
  };

  return { db, nextId, enqueue, reset, emptyTombstones };
});

vi.mock('../db/storage.ts', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../db/storage.ts')>();
  return {
    ...actual,
    createEmptyTombstones: () => mockStore.emptyTombstones(),
    loadAppSettings: async () => mockStore.db.settings,
    saveAppSettings: async (settings: AppSettings) => {
      mockStore.db.settings = settings;
    },
    listFolders: async () => mockStore.db.folders.slice(),
    createFolder: async (name: string) => {
      const now = Date.now();
      const folder: Folder = {
        id: mockStore.nextId('fld'),
        name: name.trim() || '새 폴더',
        parentId: null,
        createdAt: now,
        updatedAt: now,
      };
      mockStore.db.folders.push(folder);
      mockStore.enqueue('index', 'index');
      return folder;
    },
    renameFolder: async (folderId: string, name: string) => {
      mockStore.db.folders = mockStore.db.folders.map((f) =>
        f.id === folderId ? { ...f, name: name.trim(), updatedAt: Date.now() } : f,
      );
      mockStore.enqueue('index', 'index');
    },
    deleteFolder: async (folderId: string) => {
      mockStore.db.folders = mockStore.db.folders.filter((f) => f.id !== folderId);
      mockStore.db.notebooks = mockStore.db.notebooks.map((nb) =>
        nb.folderId === folderId ? { ...nb, folderId: null, updatedAt: Date.now() } : nb,
      );
      mockStore.db.tombstones.folders[folderId] = Date.now();
      mockStore.enqueue('index', 'index');
    },
    listStickers: async () => mockStore.db.stickers.slice(),
    listAllCustomStickers: async () =>
      mockStore.db.stickers.filter((s) => !s.id.startsWith('stk_builtin_')),
    listNotebooks: async () =>
      mockStore.db.notebooks.slice().sort((a, b) => b.updatedAt - a.updatedAt),
    getNotebookMeta: async (id: string) =>
      mockStore.db.notebooks.find((n) => n.id === id),
    getNotebookPdfBlob: async (id: string) => mockStore.db.pdfBlobs.get(id),
    hasNotebookPdfBlob: async (id: string) => mockStore.db.pdfBlobs.has(id),
    createTemplateNotebook: async (params: {
      title: string;
      template: PaperTemplate;
      folderId?: string | null;
      coverColor?: string;
      isPrimaryDiary?: boolean;
      tags?: string[];
    }) => {
      const now = Date.now();
      const nbId = mockStore.nextId('nb');
      const pgId = mockStore.nextId('pg');
      const nb: NotebookMeta = {
        schemaVersion: SYNCOTE_SCHEMA_VERSION,
        id: nbId,
        title: params.title,
        folderId: params.folderId ?? null,
        tags: params.tags ?? [],
        favorite: false,
        isPrimaryDiary: Boolean(params.isPrimaryDiary),
        coverColor: params.coverColor ?? '#1e293b',
        hasSourcePdf: false,
        viewMode: 'single',
        pages: [
          {
            pageId: pgId,
            sourceType: 'template',
            template: params.template,
            widthPt: 595.28,
            heightPt: 841.89,
            rotation: 0,
          },
        ],
        dateMap: {},
        lastOpenedPageId: pgId,
        createdAt: now,
        updatedAt: now,
      };
      mockStore.db.notebooks.push(nb);
      mockStore.db.pagesData.set(pgId, {
        schemaVersion: SYNCOTE_SCHEMA_VERSION,
        pageId: pgId,
        notebookId: nbId,
        revision: 1,
        updatedAt: now,
        strokes: [],
        elements: [],
      });
      mockStore.enqueue('notebook-meta', nbId, nbId);
      mockStore.enqueue('page', pgId, nbId);
      return nb;
    },
    createSampleDiaryNotebook: async (folderId: string | null) => {
      const now = Date.now();
      const nbId = mockStore.nextId('nb');
      const pgId = mockStore.nextId('pg');
      const nb: NotebookMeta = {
        schemaVersion: SYNCOTE_SCHEMA_VERSION,
        id: nbId,
        title: '샘플 다이어리',
        folderId,
        tags: [],
        favorite: false,
        isPrimaryDiary: true,
        coverColor: '#1e293b',
        hasSourcePdf: true,
        viewMode: 'single',
        pages: [
          {
            pageId: pgId,
            sourceType: 'pdf',
            pdfPageNumber: 1,
            widthPt: 595.28,
            heightPt: 841.89,
            rotation: 0,
          },
        ],
        dateMap: {},
        lastOpenedPageId: pgId,
        createdAt: now,
        updatedAt: now,
      };
      mockStore.db.notebooks.push(nb);
      mockStore.enqueue('notebook-meta', nbId, nbId);
      return nb;
    },
    loadNotebookPages: async (notebookId: string) => {
      const map = new Map<string, PageData>();
      for (const [k, v] of mockStore.db.pagesData.entries()) {
        if (v.notebookId === notebookId) map.set(k, v);
      }
      return map;
    },
    listAllPagesForNotebook: async (notebookId: string) => {
      const list: PageData[] = [];
      for (const v of mockStore.db.pagesData.values()) {
        if (v.notebookId === notebookId) list.push(v);
      }
      return list;
    },
    savePageData: async (
      notebookId: string,
      pageId: string,
      strokes: Stroke[],
      elements: PageElement[] = [],
    ) => {
      const prev = mockStore.db.pagesData.get(pageId);
      const saved: PageData = {
        schemaVersion: SYNCOTE_SCHEMA_VERSION,
        pageId,
        notebookId,
        revision: (prev?.revision ?? 0) + 1,
        updatedAt: Date.now(),
        strokes,
        elements,
      };
      mockStore.db.pagesData.set(pageId, saved);
      mockStore.enqueue('page', pageId, notebookId);
      return saved;
    },
    deletePageData: async (pageId: string, notebookId?: string) => {
      const existing = mockStore.db.pagesData.get(pageId);
      const nbId = notebookId ?? existing?.notebookId;
      mockStore.db.pagesData.delete(pageId);
      if (nbId) {
        mockStore.db.tombstones.pages[pageId] = {
          notebookId: nbId,
          deletedAt: Date.now(),
        };
        mockStore.enqueue('page-delete', pageId, nbId);
      }
    },
    updateNotebookMeta: async (
      notebookId: string,
      patchOrFn: Partial<NotebookMeta> | ((cur: NotebookMeta) => Partial<NotebookMeta>),
    ) => {
      const nb = mockStore.db.notebooks.find((n) => n.id === notebookId);
      if (!nb) return null;
      const patch = typeof patchOrFn === 'function' ? patchOrFn(nb) : patchOrFn;
      const updated: NotebookMeta = {
        ...nb,
        ...stampNotebookPatch(nb, patch, Date.now()),
        updatedAt: Date.now(),
      };
      mockStore.db.notebooks = mockStore.db.notebooks.map((n) =>
        n.id === notebookId ? updated : n,
      );
      mockStore.enqueue('notebook-meta', notebookId, notebookId);
      return updated;
    },
    setPrimaryDiary: async (notebookId: string) => {
      mockStore.db.notebooks = mockStore.db.notebooks.map((n) => ({
        ...n,
        isPrimaryDiary: n.id === notebookId,
        updatedAt: n.id === notebookId || n.isPrimaryDiary ? Date.now() : n.updatedAt,
      }));
      mockStore.enqueue('notebook-meta', notebookId, notebookId);
    },
    deleteNotebook: async (notebookId: string) => {
      mockStore.db.notebooks = mockStore.db.notebooks.filter((n) => n.id !== notebookId);
      mockStore.db.pdfBlobs.delete(notebookId);
      for (const [k, v] of mockStore.db.pagesData.entries()) {
        if (v.notebookId === notebookId) mockStore.db.pagesData.delete(k);
      }
      mockStore.db.tombstones.notebooks[notebookId] = Date.now();
      mockStore.enqueue('notebook-delete', notebookId, notebookId);
    },
    listSyncQueue: async () => mockStore.db.syncQueue.slice(),
    countSyncQueue: async () => mockStore.db.syncQueue.length,
    removeSyncQueueItems: async (ids: string[]) => {
      const setIds = new Set(ids);
      mockStore.db.syncQueue = mockStore.db.syncQueue.filter((item) => !setIds.has(item.id));
    },
    getSyncMeta: async <T,>(key: string) => mockStore.db.syncMeta.get(key) as T | undefined,
    setSyncMeta: async <T,>(key: string, value: T) => {
      mockStore.db.syncMeta.set(key, value);
    },
    deleteSyncMeta: async (key: string) => {
      mockStore.db.syncMeta.delete(key);
    },
    loadSyncTombstones: async () => mockStore.db.tombstones,
    updateSyncTombstones: async (update: (current: SyncTombstones) => SyncTombstones) =>
      (mockStore.db.tombstones = update(mockStore.db.tombstones)),
    loadPagesToFetch: async () => [],
    savePagesToFetch: async () => undefined,
    saveSyncTombstones: async (tombstones: SyncTombstones) => {
      mockStore.db.tombstones = tombstones;
    },
    applyRemoteFolders: async (folders: Folder[]) => {
      mockStore.db.folders = folders;
    },
    applyRemoteNotebookMeta: async (nb: NotebookMeta) => {
      const idx = mockStore.db.notebooks.findIndex((n) => n.id === nb.id);
      if (idx >= 0) mockStore.db.notebooks[idx] = nb;
      else mockStore.db.notebooks.push(nb);
    },
    applyRemotePdfBlob: async (notebookId: string, blob: Blob) => {
      mockStore.db.pdfBlobs.set(notebookId, blob);
    },
    applyRemotePageData: async (page: PageData) => {
      mockStore.db.pagesData.set(page.pageId, page);
    },
    applyRemoteCustomSticker: async (sticker: StickerItem) => {
      const idx = mockStore.db.stickers.findIndex((s) => s.id === sticker.id);
      if (idx >= 0) mockStore.db.stickers[idx] = sticker;
      else mockStore.db.stickers.push(sticker);
      return true;
    },
    applyRemoteDeleteNotebook: async (notebookId: string) => {
      mockStore.db.notebooks = mockStore.db.notebooks.filter((n) => n.id !== notebookId);
      mockStore.db.pdfBlobs.delete(notebookId);
      for (const [k, v] of mockStore.db.pagesData.entries()) {
        if (v.notebookId === notebookId) mockStore.db.pagesData.delete(k);
      }
    },
    applyRemoteDeletePage: async (pageId: string) => {
      mockStore.db.pagesData.delete(pageId);
    },
    applyRemoteDeleteSticker: async (stickerId: string) => {
      mockStore.db.stickers = mockStore.db.stickers.filter((s) => s.id !== stickerId);
    },
    clearAllSyncState: async () => {
      mockStore.db.syncQueue = [];
      mockStore.db.syncMeta.clear();
      mockStore.db.tombstones = mockStore.emptyTombstones();
    },
  };
});

import { DEFAULT_SETTINGS, DEFAULT_STICKERS } from '../db/defaults.ts';
import { LibraryView } from '../components/library/LibraryView.tsx';
import { SettingsModal } from '../components/common/SettingsModal.tsx';
import { CalendarDrawer } from '../components/editor/CalendarDrawer.tsx';
import { useAppStore } from '../store/useAppStore.ts';
import {
  buildCalendarChecklistItems,
  clearCachedCalendarEvents,
  createCalendarEvent,
  listCalendarEventsForDate,
  loadCachedCalendarEvents,
  saveCachedCalendarEvents,
} from '../sync/calendarClient.ts';
import {
  mergeFolders,
  mergeNotebookMeta,
  mergePageData,
  mergeTombstones,
} from '../sync/conflictMerge.ts';
import { revokeGoogleToken, saveGoogleSession } from '../sync/googleAuth.ts';
import { runIncrementalSync } from '../sync/syncEngine.ts';
import { stampNotebookPatch } from '../engine/notebookChanges.ts';
import { deletePageData, updateNotebookMeta } from '../db/storage.ts';
import {
  TRASH_RETENTION_MS,
  getTrashRemainingDays,
  sanitizeExternalUrl,
} from '../utils/pageOps.ts';

interface FakeDriveNode {
  id: string;
  name: string;
  mimeType: string;
  parents: string[];
  trashed: boolean;
  textContent?: string;
  binaryContent?: Uint8Array;
}

function createFakeDriveServer() {
  let seq = 1;
  const nodes = new Map<string, FakeDriveNode>();
  const uploadsByName: Record<string, number> = {};

  const recordUpload = (name: string) => {
    uploadsByName[name] = (uploadsByName[name] ?? 0) + 1;
  };

  const findByNameAndParent = (name: string, parentId?: string) => {
    for (const node of nodes.values()) {
      if (node.trashed) continue;
      if (node.name !== name) continue;
      if (parentId && !node.parents.includes(parentId)) continue;
      return node;
    }
    return null;
  };

  const upsertJsonAtPath = (
    name: string,
    parentId: string,
    data: unknown,
  ): FakeDriveNode => {
    const existing = findByNameAndParent(name, parentId);
    const textContent = JSON.stringify(data);
    if (existing) {
      existing.textContent = textContent;
      return existing;
    }
    const id = `drv_${seq++}`;
    const node: FakeDriveNode = {
      id,
      name,
      mimeType: 'application/json',
      parents: [parentId],
      trashed: false,
      textContent,
    };
    nodes.set(id, node);
    return node;
  };

  const readJson = <T,>(node: FakeDriveNode): T => {
    return JSON.parse(node.textContent || '{}') as T;
  };

  const fetchMock = async (
    input: RequestInfo | URL,
    init?: RequestInit,
  ): Promise<Response> => {
    const rawUrl = typeof input === 'string' ? input : input.toString();
    const url = new URL(rawUrl);
    const method = (init?.method || 'GET').toUpperCase();

    // Drive Upload API
    if (url.hostname === 'www.googleapis.com' && url.pathname.startsWith('/upload/drive/v3/files')) {
      const pathParts = url.pathname.split('/').filter(Boolean);
      if (method === 'PATCH' && pathParts.length === 5) {
        const fileId = decodeURIComponent(pathParts[4]);
        const node = nodes.get(fileId);
        if (!node || node.trashed) {
          return new Response(JSON.stringify({ error: { message: 'Not Found' } }), { status: 404 });
        }
        if (typeof init?.body === 'string') {
          node.textContent = init.body;
        } else if (init?.body instanceof Blob) {
          node.binaryContent = new Uint8Array(await init.body.arrayBuffer());
        }
        recordUpload(node.name);
        return new Response(JSON.stringify({ id: node.id }), { status: 200 });
      }

      if (method === 'POST') {
        const headers = new Headers(init?.headers);
        const contentType = headers.get('content-type') || '';
        const bMatch = /boundary=([^;]+)/.exec(contentType);
        const boundary = bMatch ? bMatch[1].trim() : '';

        let rawText = '';
        let rawBytes = new Uint8Array();
        if (typeof init?.body === 'string') {
          rawText = init.body;
        } else if (init?.body instanceof Blob) {
          rawBytes = new Uint8Array(await init.body.arrayBuffer());
          rawText = new TextDecoder().decode(rawBytes);
        }

        const delim = `--${boundary}`;
        const sections = rawText.split(delim);
        // sections[1] is metadata part, sections[2] is content part
        const metaSection = sections[1] || '';
        const metaBodyIdx = metaSection.indexOf('\r\n\r\n');
        const metaJsonStr = metaBodyIdx >= 0 ? metaSection.slice(metaBodyIdx + 4).trim() : '{}';
        const meta = JSON.parse(metaJsonStr) as {
          name: string;
          parents?: string[];
          mimeType?: string;
        };

        const id = `drv_${seq++}`;
        const isBinary = meta.mimeType === 'application/pdf';
        if (isBinary) {
          const dataSection = sections[2] || '';
          const payloadHeaderEnd = dataSection.indexOf('\r\n\r\n');
          const contentSlice =
            payloadHeaderEnd >= 0
              ? dataSection.slice(payloadHeaderEnd + 4).replace(/\r\n$/, '')
              : '';
          nodes.set(id, {
            id,
            name: meta.name,
            mimeType: meta.mimeType || 'application/octet-stream',
            parents: meta.parents ?? [],
            trashed: false,
            binaryContent: new TextEncoder().encode(contentSlice),
          });
        } else {
          const dataSection = sections[2] || '';
          const payloadHeaderEnd = dataSection.indexOf('\r\n\r\n');
          const jsonText =
            payloadHeaderEnd >= 0
              ? dataSection.slice(payloadHeaderEnd + 4).replace(/\r\n$/, '')
              : '{}';
          nodes.set(id, {
            id,
            name: meta.name,
            mimeType: meta.mimeType || 'application/json',
            parents: meta.parents ?? [],
            trashed: false,
            textContent: jsonText,
          });
        }
        recordUpload(meta.name);
        return new Response(JSON.stringify({ id }), { status: 200 });
      }
    }

    // Drive Files Metadata & Download API
    if (url.hostname === 'www.googleapis.com' && url.pathname.startsWith('/drive/v3/files')) {
      const pathParts = url.pathname.split('/').filter(Boolean);

      if (pathParts.length === 3 && method === 'GET') {
        const q = url.searchParams.get('q') || '';
        const nameMatch = /name = '([^']+)'/.exec(q);
        const parentMatch = /'([^']+)' in parents/.exec(q);
        const mimeMatch = /mimeType = '([^']+)'/.exec(q);

        const list = Array.from(nodes.values()).filter((n) => {
          if (n.trashed) return false;
          if (nameMatch && n.name !== nameMatch[1]) return false;
          if (parentMatch && !n.parents.includes(parentMatch[1])) return false;
          if (mimeMatch && n.mimeType !== mimeMatch[1]) return false;
          return true;
        });

        return new Response(
          JSON.stringify({
            files: list.map((n) => ({
              id: n.id,
              name: n.name,
              mimeType: n.mimeType,
              trashed: n.trashed,
            })),
          }),
          { status: 200 },
        );
      }

      if (pathParts.length === 3 && method === 'POST') {
        const body = JSON.parse(String(init?.body || '{}')) as {
          name: string;
          mimeType: string;
          parents?: string[];
        };
        const id = `drv_${seq++}`;
        nodes.set(id, {
          id,
          name: body.name,
          mimeType: body.mimeType,
          parents: body.parents ?? [],
          trashed: false,
        });
        return new Response(JSON.stringify({ id }), { status: 200 });
      }

      if (pathParts.length === 4) {
        const fileId = decodeURIComponent(pathParts[3]);
        const node = nodes.get(fileId);
        if (!node) {
          return new Response(JSON.stringify({ error: { message: 'Not Found' } }), { status: 404 });
        }
        if (method === 'PATCH') {
          const patch = JSON.parse(String(init?.body || '{}')) as { trashed?: boolean };
          if (typeof patch.trashed === 'boolean') node.trashed = patch.trashed;
          return new Response(JSON.stringify({ id: node.id, trashed: node.trashed }), {
            status: 200,
          });
        }
        if (method === 'GET' && url.searchParams.get('alt') === 'media') {
          if (node.trashed) {
            return new Response(JSON.stringify({ error: { message: 'Gone' } }), { status: 404 });
          }
          if (node.binaryContent) {
            const copy = new Uint8Array(node.binaryContent);
            return new Response(copy.buffer, {
              status: 200,
              headers: { 'Content-Type': node.mimeType },
            });
          }
          return new Response(node.textContent || '{}', {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
          });
        }
        if (method === 'GET') {
          return new Response(JSON.stringify({ id: node.id, trashed: node.trashed }), {
            status: 200,
          });
        }
      }
    }

    return new Response(JSON.stringify({ error: { message: 'Unhandled endpoint' } }), {
      status: 404,
    });
  };

  return {
    nodes,
    uploadsByName,
    findByNameAndParent,
    upsertJsonAtPath,
    readJson,
    fetchMock,
  };
}

function setReactInputValue(input: HTMLInputElement, value: string): void {
  const nativeSetter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set;
  nativeSetter?.call(input, value);
  input.dispatchEvent(new Event('input', { bubbles: true }));
  input.dispatchEvent(new Event('change', { bubbles: true }));
}

async function waitForCondition(predicate: () => boolean, timeoutMs = 1500): Promise<void> {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    if (predicate()) return;
    await act(async () => {
      await new Promise((r) => setTimeout(r, 15));
    });
  }
  expect(predicate()).toBe(true);
}

const tick = () => new Promise((r) => setTimeout(r, 5));

/** Two devices = two copies of the local database sharing one (fake) Drive */
function setupTwoDevices() {
  const drive = createFakeDriveServer();
  vi.stubGlobal('fetch', drive.fetchMock as unknown as typeof fetch);
  const devices: Record<string, typeof mockStore.db> = {};
  const on = (name: string) => {
    if (!devices[name]) {
      mockStore.reset();
      devices[name] = { ...mockStore.db, pagesData: new Map(), pdfBlobs: new Map(), syncMeta: new Map() };
    }
    Object.assign(mockStore.db, devices[name]);
  };
  const leave = (name: string) => {
    devices[name] = { ...mockStore.db };
  };
  const sync = async (name: string) => {
    on(name);
    const res = await runIncrementalSync('tok_test');
    leave(name);
    return res;
  };
  return { devices, on, leave, sync };
}

describe('Milestone 3: conflictMerge, Drive incremental sync, Google Calendar & UI', () => {
  let container: HTMLDivElement | null = null;
  let root: Root | null = null;

  beforeEach(() => {
    (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    mockStore.reset();
    if (typeof localStorage !== 'undefined') {
      localStorage.clear();
    }
    useAppStore.setState({
      initialized: true,
      loading: false,
      folders: [],
      notebooks: [],
      stickers: [],
      activeNotebookId: null,
      currentPageId: null,
      pagesData: {},
      historyByPage: {},
      calendarDrawerOpen: false,
      pageDrawerOpen: false,
      stickerDrawerOpen: false,
      settingsOpen: false,
      googleUser: null,
      googleConnected: false,
      googleSessionExpired: false,
      syncStatus: 'idle',
      pendingSyncCount: 0,
      lastSyncedAt: null,
      lastSyncSummary: null,
      syncError: null,
    });
  });

  afterEach(() => {
    if (root) {
      act(() => {
        root?.unmount();
      });
      root = null;
    }
    if (container) {
      container.remove();
      container = null;
    }
    vi.restoreAllMocks();
  });

  it('merges concurrent offline page strokes and elements without dropping either device work', () => {
    const strokeA: Stroke = {
      id: 'stk_device_a',
      tool: 'fountain',
      color: '#111827',
      size: 2,
      opacity: 1,
      points: [{ x: 0.1, y: 0.1, p: 0.5, t: 0 }],
      bbox: [0.1, 0.1, 0.2, 0.2],
      updatedAt: 2000,
    };
    const strokeB: Stroke = {
      id: 'stk_device_b',
      tool: 'ballpoint',
      color: '#2563eb',
      size: 2,
      opacity: 1,
      points: [{ x: 0.5, y: 0.5, p: 0.6, t: 0 }],
      bbox: [0.5, 0.5, 0.6, 0.6],
      updatedAt: 2500,
    };
    const textA: TextElement = {
      id: 'el_a',
      kind: 'text',
      x: 0.1,
      y: 0.2,
      w: 0.3,
      h: 0.1,
      rotation: 0,
      mode: 'text',
      text: '기기 A 메모',
      checklist: [],
      fontFamily: DEFAULT_SETTINGS.textDefaults.fontFamily,
      fontSize: 15,
      color: '#111827',
      backgroundColor: 'transparent',
      bold: false,
      italic: false,
      align: 'left',
      updatedAt: 2000,
    };
    const textB: TextElement = {
      ...textA,
      id: 'el_b',
      text: '기기 B 일정',
      updatedAt: 2600,
    };

    const localPage: PageData = {
      schemaVersion: SYNCOTE_SCHEMA_VERSION,
      pageId: 'pg_1',
      notebookId: 'nb_1',
      revision: 4,
      updatedAt: 2000,
      strokes: [strokeA],
      elements: [textA],
    };
    const remotePage: PageData = {
      schemaVersion: SYNCOTE_SCHEMA_VERSION,
      pageId: 'pg_1',
      notebookId: 'nb_1',
      revision: 5,
      updatedAt: 2600,
      strokes: [strokeB],
      elements: [textB],
    };

    const res = mergePageData(localPage, remotePage, 1000);
    expect(res.hadConflict).toBe(true);
    expect(res.outcome).toBe('merged');
    expect(res.merged.revision).toBe(6);
    expect(res.merged.strokes.map((s) => s.id)).toEqual(['stk_device_a', 'stk_device_b']);
    expect(res.merged.elements?.map((e) => e.id)).toEqual(['el_a', 'el_b']);
  });

  it('merges notebook metadata, folders, and tombstones deterministically', () => {
    const pg1: PageRef = {
      pageId: 'pg_1',
      sourceType: 'template',
      template: 'blank',
      widthPt: 595,
      heightPt: 842,
      rotation: 0,
    };
    const pg2: PageRef = { ...pg1, pageId: 'pg_2' };
    const pgDeleted: PageRef = { ...pg1, pageId: 'pg_del' };

    const baseNb: NotebookMeta = {
      schemaVersion: SYNCOTE_SCHEMA_VERSION,
      id: 'nb_1',
      title: '이전 제목',
      folderId: null,
      tags: ['diary'],
      favorite: false,
      isPrimaryDiary: true,
      coverColor: '#1e293b',
      hasSourcePdf: false,
      viewMode: 'single',
      pages: [pg1, pgDeleted],
      dateMap: { '2026-12-10': 'pg_1', '2026-12-11': 'pg_del' },
      createdAt: 1000,
      updatedAt: 2000,
    };

    const remoteNb: NotebookMeta = {
      ...baseNb,
      title: '새 다이어리',
      pages: [pg1, pg2],
      dateMap: { '2026-12-12': 'pg_2' },
      updatedAt: 3000,
    };

    const merged = mergeNotebookMeta(baseNb, remoteNb, {
      pg_del: { notebookId: 'nb_1', deletedAt: 2500 },
    });
    expect(merged.title).toBe('새 다이어리');
    expect(merged.pages.map((p) => p.pageId)).toEqual(['pg_1', 'pg_2']);
    expect(merged.dateMap).toEqual({ '2026-12-10': 'pg_1', '2026-12-12': 'pg_2' });

    const tombstones = mergeTombstones(
      { folders: { f_old: 1500 }, notebooks: {}, pages: {}, stickers: {} },
      { folders: { f_old: 1200 }, notebooks: { nb_x: 5000 }, pages: {}, stickers: {} },
    );
    const mergedFolders = mergeFolders(
      [{ id: 'f_old', name: 'A', parentId: null, createdAt: 500, updatedAt: 1000 }],
      [{ id: 'f_new', name: 'B', parentId: null, createdAt: 600, updatedAt: 2000 }],
      tombstones,
    );
    expect(mergedFolders.map((f) => f.id)).toEqual(['f_new']);
  });

  it('performs initial Drive upload, incremental page-only sync without re-uploading PDF, offline conflict merge, and tombstone delete', async () => {
    const drive = createFakeDriveServer();
    vi.stubGlobal('fetch', drive.fetchMock as unknown as typeof fetch);

    // 1. Seed a PDF notebook with 2 pages and 1 custom sticker
    const nbId = 'nb_pdf_1';
    const baseTime = 10_000;
    const nb: NotebookMeta = {
      schemaVersion: SYNCOTE_SCHEMA_VERSION,
      id: nbId,
      title: 'PDF 플래너',
      folderId: null,
      tags: ['planner'],
      favorite: false,
      isPrimaryDiary: true,
      coverColor: '#1e293b',
      hasSourcePdf: true,
      viewMode: 'single',
      pages: [
        {
          pageId: 'pg_1',
          sourceType: 'pdf',
          pdfPageNumber: 1,
          widthPt: 595.28,
          heightPt: 841.89,
          rotation: 0,
        },
        {
          pageId: 'pg_2',
          sourceType: 'pdf',
          pdfPageNumber: 2,
          widthPt: 595.28,
          heightPt: 841.89,
          rotation: 0,
        },
      ],
      dateMap: { '2026-12-12': 'pg_1' },
      lastOpenedPageId: 'pg_1',
      createdAt: baseTime,
      updatedAt: baseTime,
    };
    mockStore.db.notebooks.push(nb);
    mockStore.db.pdfBlobs.set(nbId, new Blob(['%PDF-1.4 fake binary'], { type: 'application/pdf' }));
    mockStore.db.pagesData.set('pg_1', {
      schemaVersion: SYNCOTE_SCHEMA_VERSION,
      pageId: 'pg_1',
      notebookId: nbId,
      revision: 1,
      updatedAt: baseTime,
      strokes: [],
      elements: [],
    });
    mockStore.db.pagesData.set('pg_2', {
      schemaVersion: SYNCOTE_SCHEMA_VERSION,
      pageId: 'pg_2',
      notebookId: nbId,
      revision: 1,
      updatedAt: baseTime,
      strokes: [],
      elements: [],
    });
    mockStore.db.stickers.push({
      id: 'stk_custom_1',
      name: '내 별',
      category: DEFAULT_STICKERS[0].category,
      kind: 'strokes',
      aspectRatio: 1,
      strokes: [],
      createdAt: baseTime,
    });
    mockStore.enqueue('index', 'index');
    mockStore.enqueue('notebook-meta', nbId, nbId);
    mockStore.enqueue('notebook-pdf', nbId, nbId);
    mockStore.enqueue('page', 'pg_1', nbId);
    mockStore.enqueue('page', 'pg_2', nbId);
    mockStore.enqueue('sticker', 'stk_custom_1');

    const res1 = await runIncrementalSync('tok_test');
    expect(res1.uploadedCount).toBeGreaterThanOrEqual(6);
    expect(mockStore.db.syncQueue).toHaveLength(0);
    expect(drive.uploadsByName['source.pdf']).toBe(1);
    expect(drive.uploadsByName['pg_1.json']).toBe(1);
    expect(drive.uploadsByName['pg_2.json']).toBe(1);
    expect(drive.uploadsByName['syncote-index.json']).toBe(1);

    // 2. Edit ONLY pg_1 locally -> PDF and pg_2 must NOT be re-uploaded
    const localStroke: Stroke = {
      id: 'stk_local_edit',
      tool: 'fountain',
      color: '#111827',
      size: 2,
      opacity: 1,
      points: [{ x: 0.2, y: 0.2, p: 0.5, t: 0 }],
      bbox: [0.2, 0.2, 0.3, 0.3],
      updatedAt: baseTime + 5000,
    };
    const prevPg1 = mockStore.db.pagesData.get('pg_1')!;
    mockStore.db.pagesData.set('pg_1', {
      ...prevPg1,
      revision: 2,
      updatedAt: baseTime + 5000,
      strokes: [localStroke],
    });
    mockStore.enqueue('page', 'pg_1', nbId);

    await runIncrementalSync('tok_test');
    expect(drive.uploadsByName['source.pdf']).toBe(1);
    expect(drive.uploadsByName['pg_2.json']).toBe(1);
    expect(drive.uploadsByName['pg_1.json']).toBe(2);

    // 3. Concurrent offline conflict on pg_1 (local adds stk_off_a while another device wrote stk_off_b remotely)
    const rootNode = drive.findByNameAndParent(DRIVE_ROOT_FOLDER_NAME)!;
    const nbRoot = drive.findByNameAndParent('notebooks', rootNode.id)!;
    const nbFolder = drive.findByNameAndParent(nbId, nbRoot.id)!;
    const pagesFolder = drive.findByNameAndParent('pages', nbFolder.id)!;
    const pg1Node = drive.findByNameAndParent('pg_1.json', pagesFolder.id)!;
    const idxNode = drive.findByNameAndParent('syncote-index.json', rootNode.id)!;

    const remotePg1Data = drive.readJson<PageData>(pg1Node);
    const conflictRemoteTime = Date.now() + 20_000;
    const conflictLocalTime = Date.now() + 21_000;

    drive.upsertJsonAtPath('pg_1.json', pagesFolder.id, {
      ...remotePg1Data,
      revision: 3,
      updatedAt: conflictRemoteTime,
      strokes: [
        ...remotePg1Data.strokes,
        {
          id: 'stk_off_b',
          tool: 'ballpoint',
          color: '#dc2626',
          size: 2,
          opacity: 1,
          points: [{ x: 0.4, y: 0.4, p: 0.5, t: 0 }],
          bbox: [0.4, 0.4, 0.5, 0.5],
          updatedAt: conflictRemoteTime,
        },
      ],
    });
    const remoteIndexData = drive.readJson<{
      notebooks: Record<string, { pages: Record<string, { revision: number; updatedAt: number }> }>;
      updatedAt: number;
    }>(idxNode);
    remoteIndexData.notebooks[nbId].pages.pg_1 = {
      revision: 3,
      updatedAt: conflictRemoteTime,
    };
    remoteIndexData.updatedAt = conflictRemoteTime;
    idxNode.textContent = JSON.stringify(remoteIndexData);

    const localPg1BeforeConflict = mockStore.db.pagesData.get('pg_1')!;
    mockStore.db.pagesData.set('pg_1', {
      ...localPg1BeforeConflict,
      revision: 3,
      updatedAt: conflictLocalTime,
      strokes: [
        ...localPg1BeforeConflict.strokes,
        {
          id: 'stk_off_a',
          tool: 'fountain',
          color: '#111827',
          size: 2,
          opacity: 1,
          points: [{ x: 0.7, y: 0.7, p: 0.5, t: 0 }],
          bbox: [0.7, 0.7, 0.8, 0.8],
          updatedAt: conflictLocalTime,
        },
      ],
    });
    mockStore.enqueue('page', 'pg_1', nbId);

    const resConflict = await runIncrementalSync('tok_test');
    expect(resConflict.mergedConflicts).toBe(1);
    const localAfter = mockStore.db.pagesData.get('pg_1')!;
    const remoteAfter = drive.readJson<PageData>(pg1Node);
    expect(localAfter.strokes.map((s) => s.id)).toEqual([
      'stk_local_edit',
      'stk_off_a',
      'stk_off_b',
    ]);
    expect(remoteAfter.strokes.map((s) => s.id)).toEqual([
      'stk_local_edit',
      'stk_off_a',
      'stk_off_b',
    ]);

    // 4. Remote notebook tombstone removes local notebook
    const idxNow = drive.readJson<{
      notebooks: Record<string, unknown>;
      tombstones: SyncTombstones;
      updatedAt: number;
    }>(idxNode);
    delete idxNow.notebooks[nbId];
    idxNow.tombstones.notebooks[nbId] = Date.now() + 50_000;
    idxNow.updatedAt = Date.now() + 50_000;
    idxNode.textContent = JSON.stringify(idxNow);

    const resDelete = await runIncrementalSync('tok_test');
    expect(resDelete.deletedCount).toBeGreaterThanOrEqual(1);
    expect(mockStore.db.notebooks.find((n) => n.id === nbId)).toBeUndefined();
  });

  it('brings two devices to the same notebook info after both changed it offline', async () => {
    const { devices, on, leave, sync } = setupTwoDevices();
    const nbOf = (name: string) => devices[name].notebooks.find((n) => n.id === 'nb_two')!;
    const ref = (pageId: string): PageRef => ({
      pageId,
      sourceType: 'template',
      template: 'lined',
      widthPt: 595,
      heightPt: 842,
      rotation: 0,
    });

    on('A');
    mockStore.db.notebooks = [
      {
        schemaVersion: SYNCOTE_SCHEMA_VERSION,
        id: 'nb_two',
        title: '원래 제목',
        folderId: null,
        tags: [],
        favorite: false,
        isPrimaryDiary: false,
        coverColor: '#111111',
        hasSourcePdf: false,
        viewMode: 'single',
        pages: [ref('p1'), ref('p2'), ref('p3')],
        dateMap: {},
        createdAt: 1000,
        updatedAt: 1000,
      },
    ];
    mockStore.enqueue('notebook-meta', 'nb_two', 'nb_two');
    leave('A');
    await sync('A');
    await sync('B');
    expect(nbOf('B').title).toBe('원래 제목');

    // A: rename, insert a page after p1, delete p2 — and syncs
    await tick();
    on('A');
    await deletePageData('p2', 'nb_two');
    await updateNotebookMeta('nb_two', { title: '바꾼 제목', pages: [ref('p1'), ref('new'), ref('p3')] });
    leave('A');
    await sync('A');
    // B has not downloaded that yet and only bookmarks a page and turns to it
    await tick();
    on('B');
    await updateNotebookMeta('nb_two', (n) => ({
      pages: n.pages.map((p) => (p.pageId === 'p3' ? { ...p, bookmarked: true } : p)),
      lastOpenedPageId: 'p3',
    }));
    leave('B');
    await sync('B');
    await sync('A');

    for (const name of ['A', 'B']) {
      expect(nbOf(name).title).toBe('바꾼 제목');
      expect(nbOf(name).pages.map((p) => p.pageId + (p.bookmarked ? '*' : ''))).toEqual(['p1', 'new', 'p3*']);
    }
    // Settled: nothing keeps bouncing between the devices
    const settled = [await sync('B'), await sync('A')];
    expect(settled.map((r) => r.uploadedCount)).toEqual([0, 0]);
  });

  it('carries a sticker category change to the other device; the later change wins', async () => {
    const { devices, on, leave, sync } = setupTwoDevices();
    const categoryOn = (name: string) => devices[name].stickers.find((s) => s.id === 'stk_mine')?.category;
    const recategorize = (name: string, category: string) => {
      on(name);
      mockStore.db.stickers = mockStore.db.stickers.map((s) =>
        s.id === 'stk_mine' ? { ...s, category, updatedAt: Date.now() } : s,
      );
      mockStore.enqueue('sticker', 'stk_mine');
      leave(name);
    };
    on('A');
    mockStore.db.stickers = [
      { id: 'stk_mine', name: '별', category: '내 스티커', kind: 'image', dataUrl: 'data:image/png;base64,AA==', aspectRatio: 1, createdAt: 1000 },
    ];
    mockStore.enqueue('sticker', 'stk_mine');
    leave('A');
    await sync('A');
    await sync('B');
    expect(categoryOn('B')).toBe('내 스티커');

    await tick();
    recategorize('A', '봄');
    await sync('A');
    await sync('B');
    expect(categoryOn('B')).toBe('봄');

    // Both change it offline, B later; A syncs first, then the older change must not win
    await tick();
    recategorize('A', '여름');
    await tick();
    recategorize('B', '가을');
    await sync('A');
    await sync('B');
    await sync('A');
    expect([categoryOn('A'), categoryOn('B')]).toEqual(['가을', '가을']);

    // Same again, but the later change is synced first
    await tick();
    recategorize('B', '겨울');
    await tick();
    recategorize('A', '새해');
    await sync('A');
    await sync('B');
    expect([categoryOn('A'), categoryOn('B')]).toEqual(['새해', '새해']);

    const settled = [await sync('A'), await sync('B'), await sync('A')];
    expect(settled.map((r) => r.uploadedCount + r.downloadedCount)).toEqual([0, 0, 0]);
  });

  it('carries a folder colour to the other device', async () => {
    const { devices, on, leave, sync } = setupTwoDevices();
    on('A');
    mockStore.db.folders = [{ id: 'f1', name: '여행', parentId: null, createdAt: 1000, updatedAt: 1000 }];
    leave('A');
    await sync('A');
    await sync('B');
    on('A');
    mockStore.db.folders = [{ ...mockStore.db.folders[0], color: '#4a86d8', updatedAt: 2000 }];
    leave('A');
    await sync('A');
    await sync('B');
    expect(devices.B.folders).toEqual([expect.objectContaining({ id: 'f1', color: '#4a86d8' })]);
  });

  it('sorts and caches Google Calendar events, formats checklists, and uses exclusive all-day end date', async () => {
    let postedBody: Record<string, unknown> | null = null;
    vi.stubGlobal('fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
      const rawUrl = typeof input === 'string' ? input : input.toString();
      const method = (init?.method || 'GET').toUpperCase();
      if (rawUrl.includes('/calendar/v3/calendars/primary/events') && method === 'GET') {
        return new Response(
          JSON.stringify({
            items: [
              {
                id: 'ev_timed',
                summary: '디자인 리뷰',
                start: { dateTime: '2026-12-12T09:30:00+09:00' },
                end: { dateTime: '2026-12-12T10:30:00+09:00' },
              },
              {
                id: 'ev_all_day',
                summary: '마감일',
                start: { date: '2026-12-12' },
                end: { date: '2026-12-13' },
              },
            ],
          }),
          { status: 200 },
        );
      }
      if (rawUrl.includes('/calendar/v3/calendars/primary/events') && method === 'POST') {
        postedBody = JSON.parse(String(init?.body || '{}')) as Record<string, unknown>;
        return new Response(
          JSON.stringify({
            id: 'ev_created',
            summary: '연말 마감',
            start: { date: '2026-12-31' },
            end: { date: '2027-01-01' },
          }),
          { status: 200 },
        );
      }
      return new Response('{}', { status: 404 });
    });

    const events = await listCalendarEventsForDate('tok_cal', '2026-12-12');
    expect(events.map((e) => e.id)).toEqual(['ev_all_day', 'ev_timed']);
    expect(loadCachedCalendarEvents('2026-12-12')?.map((e) => e.id)).toEqual([
      'ev_all_day',
      'ev_timed',
    ]);

    const checklist = buildCalendarChecklistItems(events);
    expect(checklist).toHaveLength(2);
    expect(checklist[0].text).toBe('[종일] 마감일');
    expect(checklist[1].text).toContain('디자인 리뷰');
    expect(checklist[0].checked).toBe(false);

    const created = await createCalendarEvent('tok_cal', {
      dateKey: '2026-12-31',
      summary: '연말 마감',
      allDay: true,
    });
    expect(created.id).toBe('ev_created');
    expect(postedBody).toMatchObject({
      summary: '연말 마감',
      start: { date: '2026-12-31' },
      end: { date: '2027-01-01' },
    });
  });

  it('renders Google sync UI in SettingsModal and LibraryView, and inserts Calendar events into active page', async () => {
    const mountEl = (element: ReturnType<typeof createElement>) => {
      if (root) {
        act(() => {
          root?.unmount();
        });
      }
      if (!container) {
        container = document.createElement('div');
        document.body.appendChild(container);
      }
      root = createRoot(container);
      act(() => {
        root?.render(element);
      });
      return container;
    };

    // 1. LibraryView sync pill opens SettingsModal when disconnected
    const libEl = mountEl(createElement(LibraryView));
    const libSyncBtn = libEl.querySelector('#btn-library-sync') as HTMLButtonElement;
    expect(libSyncBtn).toBeTruthy();
    expect(libSyncBtn.getAttribute('aria-label')).toBe('동기화 상태: 연결 안 됨');
    act(() => {
      libSyncBtn.click();
    });
    expect(useAppStore.getState().settingsOpen).toBe(true);
    expect(useAppStore.getState().settingsTab).toBe('sync');

    // 2. SettingsModal persists Google Client ID and toggles auto-sync
    const settingsEl = mountEl(createElement(SettingsModal));
    const clientInput = settingsEl.querySelector('#input-google-client-id') as HTMLInputElement;
    expect(clientInput).toBeTruthy();
    act(() => {
      setReactInputValue(clientInput, '  demo-client-id.apps.googleusercontent.com  ');
    });
    expect(useAppStore.getState().settings.googleClientId).toBe(
      'demo-client-id.apps.googleusercontent.com',
    );

    const connectBtn = settingsEl.querySelector('#btn-google-connect') as HTMLButtonElement;
    expect(connectBtn.disabled).toBe(false);

    const autoSyncChk = settingsEl.querySelector('#chk-auto-sync') as HTMLInputElement;
    expect(autoSyncChk.checked).toBe(true);
    act(() => {
      autoSyncChk.click();
    });
    expect(useAppStore.getState().settings.autoSyncEnabled).toBe(false);

    // 3. CalendarDrawer shows disconnected CTA first
    const nb: NotebookMeta = {
      schemaVersion: SYNCOTE_SCHEMA_VERSION,
      id: 'nb_ui',
      title: '다이어리',
      folderId: null,
      tags: [],
      favorite: false,
      isPrimaryDiary: true,
      coverColor: '#1e293b',
      hasSourcePdf: false,
      viewMode: 'single',
      pages: [
        {
          pageId: 'pg_ui_1',
          sourceType: 'template',
          template: 'lined',
          widthPt: 595,
          heightPt: 842,
          rotation: 0,
        },
      ],
      dateMap: { '2026-12-12': 'pg_ui_1' },
      createdAt: 1000,
      updatedAt: 1000,
    };
    mockStore.db.notebooks.push(nb);
    mockStore.db.pagesData.set('pg_ui_1', {
      schemaVersion: SYNCOTE_SCHEMA_VERSION,
      pageId: 'pg_ui_1',
      notebookId: 'nb_ui',
      revision: 1,
      updatedAt: 1000,
      strokes: [],
      elements: [],
    });

    act(() => {
      if (root) {
        root.unmount();
        root = null;
      }
      useAppStore.setState({
        notebooks: [nb],
        activeNotebookId: 'nb_ui',
        currentPageId: 'pg_ui_1',
        pagesData: {
          pg_ui_1: mockStore.db.pagesData.get('pg_ui_1')!,
        },
        settingsOpen: false,
        calendarDrawerOpen: true,
        googleConnected: false,
      });
    });

    const calDisconnectedEl = mountEl(
      createElement(CalendarDrawer, {
        notebook: nb,
        currentPageId: 'pg_ui_1',
        onJumpToPageId: vi.fn(),
      }),
    );
    await act(async () => {
      await Promise.resolve();
    });
    const ctaBtn = calDisconnectedEl.querySelector('#btn-calendar-open-settings') as HTMLButtonElement;
    expect(ctaBtn).toBeTruthy();
    act(() => {
      ctaBtn.click();
    });
    expect(useAppStore.getState().settingsOpen).toBe(true);

    // 4. Connected CalendarDrawer loads events and inserts checklist onto page
    saveGoogleSession({
      accessToken: 'valid_cal_tok',
      expiresAt: Date.now() + 3600_000,
      user: { email: 'user@example.com' },
      clientId: 'demo-client',
    });
    vi.stubGlobal('fetch', async () =>
      new Response(
        JSON.stringify({
          items: [
            {
              id: 'ev_ui_1',
              summary: '주간 스프린트 회의',
              start: { dateTime: '2026-12-12T14:00:00+09:00' },
              end: { dateTime: '2026-12-12T15:00:00+09:00' },
            },
          ],
        }),
        { status: 200 },
      ),
    );
    act(() => {
      if (root) {
        root.unmount();
        root = null;
      }
      useAppStore.setState({
        googleConnected: true,
        googleSessionExpired: false,
        googleUser: { email: 'user@example.com' },
      });
    });

    const calConnectedEl = mountEl(
      createElement(CalendarDrawer, {
        notebook: nb,
        currentPageId: 'pg_ui_1',
        onJumpToPageId: vi.fn(),
      }),
    );

    await waitForCondition(() =>
      Boolean(calConnectedEl.textContent?.includes('주간 스프린트 회의')),
    );
    await act(async () => {
      await Promise.resolve();
    });

    const insertBtn = calConnectedEl.querySelector('#btn-calendar-insert-all') as HTMLButtonElement;
    expect(insertBtn).toBeTruthy();
    act(() => {
      insertBtn.click();
    });

    const els = useAppStore.getState().pagesData.pg_ui_1?.elements ?? [];
    expect(els).toHaveLength(1);
    const added = els[0] as TextElement;
    expect(added.kind).toBe('text');
    expect(added.mode).toBe('checklist');
    expect(added.checklist[0].text).toContain('주간 스프린트 회의');
  });

  it('revokes OAuth token via HTTPS fallback, clears calendar cache on disconnect, and sanitizes external URLs', async () => {
    const fetchCalls: { url: string; method: string; body?: string }[] = [];
    vi.stubGlobal('fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input.toString();
      fetchCalls.push({
        url,
        method: (init?.method || 'GET').toUpperCase(),
        body: typeof init?.body === 'string' ? init.body : undefined,
      });
      return new Response('', { status: 200 });
    });

    await revokeGoogleToken('tok_revoke_1');
    expect(fetchCalls).toHaveLength(1);
    expect(fetchCalls[0]).toMatchObject({
      url: 'https://oauth2.googleapis.com/revoke',
      method: 'POST',
      body: 'token=tok_revoke_1',
    });

    saveGoogleSession({
      accessToken: 'tok_disconnect_2',
      expiresAt: Date.now() + 3600_000,
      user: { email: 'user@example.com' },
      clientId: 'demo-client',
    });
    saveCachedCalendarEvents('2026-12-12', [
      {
        id: 'ev_cached',
        summary: '임시 일정',
        start: '2026-12-12',
        end: '2026-12-13',
        allDay: true,
      },
    ]);
    expect(loadCachedCalendarEvents('2026-12-12')).toHaveLength(1);

    await useAppStore.getState().disconnectGoogleAccount({ revoke: true });
    expect(loadCachedCalendarEvents('2026-12-12')).toBeNull();
    expect(fetchCalls).toHaveLength(2);
    expect(fetchCalls[1].body).toBe('token=tok_disconnect_2');

    clearCachedCalendarEvents();
    expect(sanitizeExternalUrl('https://calendar.google.com/event?eid=1')).toBe(
      'https://calendar.google.com/event?eid=1',
    );
    expect(sanitizeExternalUrl('http://example.com/path')).toBe('http://example.com/path');
    expect(sanitizeExternalUrl('javascript:alert(1)')).toBeNull();
    expect(sanitizeExternalUrl('data:text/html,<script>alert(1)</script>')).toBeNull();
    expect(sanitizeExternalUrl('file:///etc/passwd')).toBeNull();
    expect(sanitizeExternalUrl('   ')).toBeNull();
  });

  it('supports notebook Trash, restore, permanent delete, emptyTrash, 30-day auto-purge, and LibraryView UI', async () => {
    const now = Date.now();
    expect(getTrashRemainingDays(now, now)).toBe(30);
    expect(getTrashRemainingDays(now - 10 * 24 * 60 * 60 * 1000, now)).toBe(20);
    expect(getTrashRemainingDays(now - TRASH_RETENTION_MS, now)).toBe(0);

    // 1. Auto-purge expired trashed notebook during initApp
    const expiredNb: NotebookMeta = {
      schemaVersion: SYNCOTE_SCHEMA_VERSION,
      id: 'nb_expired',
      title: '만료된 노트',
      folderId: null,
      tags: [],
      favorite: false,
      isPrimaryDiary: false,
      coverColor: '#1e293b',
      hasSourcePdf: false,
      viewMode: 'single',
      pages: [],
      dateMap: {},
      trashedAt: now - TRASH_RETENTION_MS - 5000,
      createdAt: now - 40 * 24 * 60 * 60 * 1000,
      updatedAt: now - TRASH_RETENTION_MS - 5000,
    };
    const keepNb: NotebookMeta = {
      ...expiredNb,
      id: 'nb_keep',
      title: '보관중인 노트',
      folderId: 'fld_deleted',
      isPrimaryDiary: true,
      favorite: true,
      tags: ['diary'],
      trashedAt: now - 2 * 24 * 60 * 60 * 1000,
      createdAt: now - 5 * 24 * 60 * 60 * 1000,
      updatedAt: now - 2 * 24 * 60 * 60 * 1000,
    };
    const activeNb: NotebookMeta = {
      ...expiredNb,
      id: 'nb_active',
      title: '활성 다이어리',
      isPrimaryDiary: true,
      trashedAt: null,
      pages: [
        {
          pageId: 'pg_act_1',
          sourceType: 'template',
          template: 'lined',
          widthPt: 595,
          heightPt: 842,
          rotation: 0,
        },
      ],
      createdAt: now - 1000,
      updatedAt: now - 1000,
    };
    mockStore.db.notebooks.push(expiredNb, keepNb, activeNb);
    mockStore.db.pagesData.set('pg_act_1', {
      schemaVersion: SYNCOTE_SCHEMA_VERSION,
      pageId: 'pg_act_1',
      notebookId: 'nb_active',
      revision: 1,
      updatedAt: now - 1000,
      strokes: [],
      elements: [],
    });

    await act(async () => {
      useAppStore.setState({ initialized: false, loading: false });
      await useAppStore.getState().initApp();
    });

    expect(useAppStore.getState().notebooks.map((n) => n.id)).toEqual(['nb_active', 'nb_keep']);
    expect(mockStore.db.tombstones.notebooks.nb_expired).toBeTypeOf('number');

    // 2. trashNotebook blocks openNotebook and clears isPrimaryDiary; restoreNotebook drops stale folderId
    await useAppStore.getState().openNotebook('nb_active', 'pg_act_1');
    expect(useAppStore.getState().activeNotebookId).toBe('nb_active');

    await useAppStore.getState().trashNotebook('nb_active');
    expect(useAppStore.getState().activeNotebookId).toBeNull();
    const trashedActive = useAppStore.getState().notebooks.find((n) => n.id === 'nb_active')!;
    expect(trashedActive.trashedAt).toBeTypeOf('number');
    expect(trashedActive.isPrimaryDiary).toBe(false);

    await useAppStore.getState().openNotebook('nb_active');
    expect(useAppStore.getState().activeNotebookId).toBeNull();

    // Sync merge preserves trashedAt from newer side
    const syncedTrash = mergeNotebookMeta(
      { ...activeNb, trashedAt: null, updatedAt: now },
      trashedActive,
      {},
    );
    expect(syncedTrash.trashedAt).toBe(trashedActive.trashedAt);

    await useAppStore.getState().restoreNotebook('nb_keep');
    const restoredKeep = useAppStore.getState().notebooks.find((n) => n.id === 'nb_keep')!;
    expect(restoredKeep.trashedAt).toBeNull();
    expect(restoredKeep.folderId).toBeNull();

    // 3. LibraryView UI: Trash nav item, remaining-days badge, restore, and emptyTrash
    act(() => {
      useAppStore.setState({
        libraryFilter: 'all',
        selectedFolderId: null,
        selectedTag: null,
        searchQuery: '',
      });
    });

    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
    act(() => {
      root?.render(createElement(LibraryView));
    });

    const trashNav = container.querySelector('#btn-nav-trash') as HTMLButtonElement;
    expect(trashNav).toBeTruthy();
    expect(trashNav.textContent).toContain('1');

    act(() => {
      trashNav.click();
    });

    expect(container.querySelector('.trash-banner')).toBeTruthy();
    expect(container.textContent).toContain('활성 다이어리');
    expect(container.textContent).toContain('30일 후 영구 삭제');

    const restoreBtn = container.querySelector('.btn-trash-restore') as HTMLButtonElement;
    expect(restoreBtn).toBeTruthy();
    await act(async () => {
      restoreBtn.click();
      await Promise.resolve();
    });
    expect(useAppStore.getState().notebooks.find((n) => n.id === 'nb_active')?.trashedAt).toBeNull();
    expect(container.textContent).toContain('휴지통이 비어 있습니다');

    // Trash both notebooks and verify emptyTrash button removes all trashed items permanently
    await act(async () => {
      await useAppStore.getState().trashNotebook('nb_active');
      await useAppStore.getState().trashNotebook('nb_keep');
    });

    vi.spyOn(ask, 'askConfirm').mockResolvedValue(true);
    const emptyBtn = container.querySelector('#btn-empty-trash') as HTMLButtonElement;
    expect(emptyBtn).toBeTruthy();
    await act(async () => {
      emptyBtn.click();
      await Promise.resolve();
    });

    expect(useAppStore.getState().notebooks).toHaveLength(0);
    expect(mockStore.db.tombstones.notebooks.nb_active).toBeTypeOf('number');
    expect(mockStore.db.tombstones.notebooks.nb_keep).toBeTypeOf('number');
  });
});
