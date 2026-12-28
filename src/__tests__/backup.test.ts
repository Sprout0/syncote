// @vitest-environment node
// (Node's Blob is a real one that IndexedDB can store and slice; jsdom's is not)
import 'fake-indexeddb/auto';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createBackup, readBackup, restoreBackup, summarizeBackup } from '../db/backup.ts';
import { db, deleteNotebook, listNotebooks, loadAppSettings, loadNotebookPages, saveAppSettings, savePageData } from '../db/storage.ts';
import { resetAssetCachesForTests } from '../db/pageAssets.ts';
import { saveCachedCalendarEvents, saveCachedMonthEvents } from '../sync/calendarClient.ts';
import { DEFAULT_SETTINGS } from '../db/defaults.ts';
import { SYNCOTE_SCHEMA_VERSION, type NotebookMeta, type PageElement, type PageRef, type Stroke } from '../types/schema.ts';

const PNG = 'data:image/png;base64,iVBORw0KGgo=';
const ref = (pageId: string): PageRef => ({
  pageId,
  sourceType: 'template',
  template: 'lined',
  widthPt: 595,
  heightPt: 842,
  rotation: 0,
});
const nb = (id: string, extra: Partial<NotebookMeta> = {}): NotebookMeta => ({
  schemaVersion: SYNCOTE_SCHEMA_VERSION,
  id,
  title: '수업 노트',
  folderId: 'f1',
  tags: ['학교'],
  favorite: true,
  isPrimaryDiary: true,
  coverColor: '#111111',
  viewMode: 'single',
  hasSourcePdf: true,
  pages: [ref('p1'), ref('p2')],
  dateMap: { '2027-01-01': 'p2' },
  lastOpenedPageId: 'p2',
  createdAt: 1000,
  updatedAt: 2000,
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
const image = { id: 'img', kind: 'image', x: 0, y: 0, w: 0.2, h: 0.2, dataUrl: PNG, linkPageId: 'p2' } as unknown as PageElement;

const wipe = async () => {
  await Promise.all(db.tables.map((t) => t.clear()));
  resetAssetCachesForTests();
};

async function fillDevice(): Promise<void> {
  await db.folders.put({ id: 'f1', name: '학교', parentId: null, createdAt: 1, updatedAt: 1 });
  await db.notebooks.put(nb('nb1'));
  await db.pdfBlobs.put({ notebookId: 'nb1', blob: new Blob(['%PDF-1.7 원본'], { type: 'application/pdf' }), updatedAt: 1 });
  await savePageData('nb1', 'p1', [stroke('s1')], [image]);
  await db.stickers.put({ id: 'stk_mine', name: '별', category: '내 스티커', kind: 'image', dataUrl: PNG, aspectRatio: 1, createdAt: 1 });
}

const backupFile = async () => readBackup((await createBackup()).blob);
const queueIds = async () => (await db.syncQueue.toArray()).map((q) => q.id);

beforeEach(async () => {
  await wipe();
  await fillDevice();
});

describe('backup file', () => {
  it('brings everything back on an empty device', async () => {
    const backup = await backupFile();
    await wipe();
    expect(await restoreBackup(backup, { copyExisting: false, settings: false })).toEqual({ added: 1, copied: 0, skipped: 0 });

    const [restored] = await listNotebooks();
    const { updatedAt, ...rest } = restored;
    const { updatedAt: _old, ...original } = nb('nb1');
    expect(rest).toEqual(original);
    // Newer than a deletion another device may have recorded, so syncing does not remove it again
    expect(updatedAt).toBeGreaterThan(2000);
    const page = (await loadNotebookPages('nb1')).get('p1')!;
    expect(page.strokes.map((s) => s.id)).toEqual(['s1']);
    expect(page.elements![0]).toMatchObject({ dataUrl: PNG, linkPageId: 'p2' });
    const pdf = (await db.pdfBlobs.get('nb1'))!.blob;
    expect(await pdf.text()).toBe('%PDF-1.7 원본');
    expect(pdf.type).toBe('application/pdf');
    expect((await db.folders.toArray()).map((f) => f.name)).toEqual(['학교']);
    expect((await db.stickers.toArray()).map((s) => s.name)).toEqual(['별']);
    // Goes to Drive on the next sync
    expect(await queueIds()).toEqual(expect.arrayContaining(['notebook-meta:nb1', 'notebook-pdf:nb1', 'page:nb1:p1']));
  });

  it('Google 일정은 백업 파일에 들어가지 않는다', async () => {
    const stored = new Map<string, string>();
    vi.stubGlobal('localStorage', {
      getItem: (k: string) => stored.get(k) ?? null,
      setItem: (k: string, v: string) => void stored.set(k, v),
      removeItem: (k: string) => void stored.delete(k),
    });
    const event = { id: 'e', summary: 'secret-event', start: '2027-01-05', end: '2027-01-06', allDay: true };
    saveCachedMonthEvents('2027-01', [event]);
    saveCachedCalendarEvents('2027-01-05', [event]);
    await saveAppSettings({ ...DEFAULT_SETTINGS, showDiaryEvents: true });
    expect(JSON.stringify([...stored])).toContain('secret-event');
    const { blob } = await createBackup();
    expect(await blob.text()).not.toContain('secret-event');
    expect(JSON.stringify(await Promise.all(db.tables.map((t) => t.toArray())))).not.toContain('secret-event');
    vi.unstubAllGlobals();
  });

  it('never overwrites a notebook that is still here', async () => {
    const backup = await backupFile();
    await savePageData('nb1', 'p1', [stroke('s1'), stroke('later')], []);
    expect(await summarizeBackup(backup)).toMatchObject({ notebooks: 1, existing: 1 });
    expect(await restoreBackup(backup, { copyExisting: false, settings: false })).toEqual({ added: 0, copied: 0, skipped: 1 });
    expect((await loadNotebookPages('nb1')).get('p1')!.strokes).toHaveLength(2);
  });

  it('can add the backup version as a separate copy whose links stay inside the copy', async () => {
    const backup = await backupFile();
    await savePageData('nb1', 'p1', [], []);
    expect(await restoreBackup(backup, { copyExisting: true, settings: false })).toEqual({ added: 0, copied: 1, skipped: 0 });
    const copy = (await listNotebooks()).find((n) => n.id !== 'nb1')!;
    expect(copy.title).toBe('수업 노트 (백업)');
    expect(copy.isPrimaryDiary).toBe(false);
    const [c1, c2] = copy.pages.map((p) => p.pageId);
    expect([c1, c2]).not.toContain('p1');
    expect(copy.dateMap).toEqual({ '2027-01-01': c2 });
    expect(copy.lastOpenedPageId).toBe(c2);
    const page = (await loadNotebookPages(copy.id)).get(c1)!;
    expect(page.strokes).toHaveLength(1);
    expect(page.elements![0]).toMatchObject({ dataUrl: PNG, linkPageId: c2 });
    expect(await (await db.pdfBlobs.get(copy.id))!.blob.text()).toBe('%PDF-1.7 원본');
    expect((await loadNotebookPages('nb1')).get('p1')!.strokes).toHaveLength(0);
  });

  it('brings back a notebook deleted on this device under a new id, so the deletion record cannot remove it', async () => {
    const backup = await backupFile();
    await deleteNotebook('nb1');
    expect(await restoreBackup(backup, { copyExisting: false, settings: false })).toEqual({ added: 1, copied: 0, skipped: 0 });
    const [restored] = await listNotebooks();
    expect(restored.id).not.toBe('nb1');
    expect(restored.title).toBe('수업 노트');
  });

  it('gives trashed notebooks their 30 days again', async () => {
    await db.notebooks.update('nb1', { trashedAt: 5 });
    const backup = await backupFile();
    await wipe();
    await restoreBackup(backup, { copyExisting: false, settings: false });
    expect((await listNotebooks())[0].trashedAt).toBeGreaterThan(Date.now() - 60_000);
  });

  it('restores settings only when asked, keeping this device’s Google connection ID', async () => {
    await saveAppSettings({ ...DEFAULT_SETTINGS, palmRejection: true, googleClientId: 'from-backup' });
    const backup = await backupFile();
    await wipe();
    await saveAppSettings({ ...DEFAULT_SETTINGS, googleClientId: 'here' });
    await restoreBackup(backup, { copyExisting: false, settings: false });
    expect((await loadAppSettings()).palmRejection).toBe(false);
    await restoreBackup(backup, { copyExisting: false, settings: true });
    expect(await loadAppSettings()).toMatchObject({ palmRejection: true, googleClientId: 'here' });
  });

  it('refuses other files and incomplete backups before changing anything', async () => {
    await expect(readBackup(new Blob(['%PDF-1.7 hello']))).rejects.toThrow('Syncote 백업 파일이 아닙니다');
    const { blob } = await createBackup();
    await expect(readBackup(blob.slice(0, blob.size - 3))).rejects.toThrow('손상');
  });
});
