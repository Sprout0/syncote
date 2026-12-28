import { stableStringify, stampNotebookPatch, mergePageOrder } from '../engine/notebookChanges.ts';
import { cutPdfPiece, pdfPieceRecord } from '../engine/pdfPieces.ts';
import { templateElementsForPage } from '../engine/sampleDiaryLayout.ts';
import { mappedDateForPage } from '../engine/tracker.ts';
import {
  SYNCOTE_SCHEMA_VERSION,
  type NotebookMeta,
  type PageData,
  type PageElement,
  type PageRef,
  type SyncQueueItem,
} from '../types/schema.ts';
import { createId, insertPagesAt, movePagesWithin, type PagePosition } from '../utils/pageOps.ts';
import { collectAssetIds, collectNotebookAssetIds, type AssetRecord } from './pageAssets.ts';
import {
  addWholeNotebook,
  db,
  holdAssetsForUndo,
  indexQueueOp,
  loadPagesToFetch,
  loadTombstonesInCurrentTx,
  notebookMetaQueueOp,
  pageDeleteQueueOp,
  pageQueueOp,
  saveSyncTombstones,
} from './storage.ts';

/**
 * Moving, copying and deleting several pages. Each action is one database transaction, so a
 * failure (e.g. storage full) leaves every notebook as it was, and can be undone in one step.
 */

/** Its message can be shown to the user */
export class PageTransferError extends Error {}

const LAST_PAGE = '최소 1개의 페이지가 필요합니다.';

export interface TransferResult {
  /** In notebook order */
  newPageIds: string[];
  /** false (nothing changed): the pages were changed since, or a notebook is gone */
  undo: () => Promise<boolean>;
}

const tables = () => [db.notebooks, db.pages, db.assets, db.syncQueue, db.syncMeta];

const withPatch = (nb: NotebookMeta, patch: Partial<NotebookMeta>, now: number): NotebookMeta => ({
  ...nb,
  ...stampNotebookPatch(nb, patch, now),
  updatedAt: now,
});

const without = (dateMap: Record<string, string>, pageIds: Set<string>) =>
  Object.fromEntries(Object.entries(dateMap).filter(([, id]) => !pageIds.has(id)));

/** What a notebook loses when pages are taken out, kept for undo */
interface TakenPages {
  notebookId: string;
  pageIds: Set<string>;
  /** All pages before */
  before: PageRef[];
  dates: Record<string, string>;
  rows: PageData[];
}

// The next two run inside a transaction and write everything except the notebook itself

async function takePages(nb: NotebookMeta, pageIds: Set<string>, now: number): Promise<{ taken: TakenPages; nb: NotebookMeta }> {
  const pages = nb.pages.filter((p) => !pageIds.has(p.pageId));
  if (pages.length === 0) throw new PageTransferError(LAST_PAGE);
  const ids = nb.pages.map((p) => p.pageId).filter((id) => pageIds.has(id));
  const rows = (await db.pages.bulkGet(ids)).filter((r): r is PageData => Boolean(r));
  await db.pages.bulkDelete(ids);
  const taken = nb.pages.filter((p) => pageIds.has(p.pageId));
  holdAssetsForUndo([...rows.flatMap(collectAssetIds), ...collectNotebookAssetIds({ pages: taken })]);

  const tombstones = await loadTombstonesInCurrentTx();
  for (const id of ids) tombstones.pages[id] = { notebookId: nb.id, deletedAt: now };
  await saveSyncTombstones(tombstones);
  await db.syncQueue.bulkDelete(ids.map((id) => pageQueueOp(nb.id, id, now).id));
  await db.syncQueue.bulkPut(ids.map((id) => pageDeleteQueueOp(nb.id, id, now)));

  const first = nb.pages.findIndex((p) => pageIds.has(p.pageId));
  const lastOpenedGone = !nb.lastOpenedPageId || pageIds.has(nb.lastOpenedPageId);
  return {
    taken: {
      notebookId: nb.id,
      pageIds: new Set(ids),
      before: nb.pages,
      dates: Object.fromEntries(Object.entries(nb.dateMap).filter(([, id]) => pageIds.has(id))),
      rows,
    },
    nb: withPatch(
      nb,
      {
        pages,
        dateMap: without(nb.dateMap, pageIds),
        ...(lastOpenedGone ? { lastOpenedPageId: pages[Math.min(first, pages.length - 1)].pageId } : {}),
      },
      now,
    ),
  };
}

async function putPagesBack(nb: NotebookMeta, taken: TakenPages): Promise<NotebookMeta> {
  const tombstones = await loadTombstonesInCurrentTx();
  // Later than the deletion (it may be synced already), so other devices bring the pages back too
  let now = Date.now();
  for (const id of taken.pageIds) {
    now = Math.max(now, (tombstones.pages[id]?.deletedAt ?? 0) + 1);
    delete tombstones.pages[id];
  }
  await saveSyncTombstones(tombstones);
  await db.syncQueue.bulkDelete([...taken.pageIds].map((id) => pageDeleteQueueOp(nb.id, id, now).id));
  await db.pages.bulkPut(taken.rows.map((r) => ({ ...r, revision: r.revision + 1, updatedAt: now })));
  await db.syncQueue.bulkPut(taken.rows.map((r) => pageQueueOp(nb.id, r.pageId, now)));

  const here = new Set(nb.pages.map((p) => p.pageId));
  const back = taken.before
    .filter((p) => here.has(p.pageId) || taken.pageIds.has(p.pageId))
    .map((p) => (taken.pageIds.has(p.pageId) ? { ...p, changedAt: now } : p));
  return withPatch(
    nb,
    {
      pages: mergePageOrder(nb.pages, back),
      dateMap: { ...taken.dates, ...nb.dateMap },
      lastOpenedPageId: back.find((p) => taken.pageIds.has(p.pageId))?.pageId ?? nb.lastOpenedPageId,
    },
    now,
  );
}

async function saveNotebooks(notebooks: NotebookMeta[]): Promise<void> {
  await db.notebooks.bulkPut(notebooks);
  await db.syncQueue.bulkPut([
    ...notebooks.map((nb) => notebookMetaQueueOp(nb.id, nb.updatedAt)),
    indexQueueOp(Date.now()),
  ]);
}

async function usableNotebook(id: string): Promise<NotebookMeta | null> {
  const nb = await db.notebooks.get(id);
  return nb && !nb.trashedAt ? nb : null;
}

/** null: none of the pages is in the notebook (any more) */
export async function deletePagesFrom(
  notebookId: string,
  pageIds: string[],
): Promise<{ undo: () => Promise<boolean> } | null> {
  const wanted = new Set(pageIds);
  return db.transaction('rw', tables(), async () => {
    const nb = await db.notebooks.get(notebookId);
    if (!nb?.pages.some((p) => wanted.has(p.pageId))) return null;
    const { taken, nb: next } = await takePages(nb, wanted, Date.now());
    await saveNotebooks([next]);
    return {
      undo: () =>
        db.transaction('rw', tables(), async () => {
          const cur = await usableNotebook(notebookId);
          if (!cur) return false;
          await saveNotebooks([await putPagesBack(cur, taken)]);
          return true;
        }),
    };
  });
}

/** Element for a page copy: own id, links inside the copy, tracker blocks fixed to their date */
function copyElement(
  el: PageElement,
  mappedDate: string | null,
  linkTarget: (pageId: string) => string | undefined,
): PageElement | null {
  const { linkPageId, ...rest } = el;
  const target = linkPageId ? linkTarget(linkPageId) : undefined;
  if (el.kind === 'link' && !target) return null;
  const copy = { ...rest, id: createId('el'), ...(target ? { linkPageId: target } : {}) } as PageElement;
  if (copy.kind === 'tracker' && mappedDate) {
    if (copy.trackerType === 'today' || copy.trackerType === 'habit-week') copy.dateKey ??= mappedDate;
    else copy.month ??= mappedDate.slice(0, 7);
  }
  return copy;
}

/**
 * Page contents under new page ids.
 * @param linkTarget new target of a link; undefined removes the link
 */
async function copyRows(
  source: NotebookMeta,
  refs: PageRef[],
  newIds: Map<string, string>,
  targetId: string,
  linkTarget: (pageId: string) => string | undefined,
  now: number,
): Promise<PageData[]> {
  const rows = await db.pages.bulkGet(refs.map((p) => p.pageId));
  // Looks blank, but its ink is still on Drive (a sync stopped halfway)
  const toFetch = new Set(await loadPagesToFetch(source.id));
  if (refs.some((ref, i) => !rows[i] && toFetch.has(ref.pageId))) {
    throw new PageTransferError('아직 내려받지 못한 쪽이 있습니다. 동기화한 뒤 다시 시도해 주세요.');
  }
  return refs.flatMap((ref, i): PageData[] => {
    // Default diary: a page never saved shows blocks that are worked out from the diary
    const elements =
      rows[i]?.elements ??
      (!rows[i] && source.diaryTemplate ? templateElementsForPage(source.diaryTemplate, ref) : []);
    if (!rows[i] && elements.length === 0) return [];
    const mappedDate = mappedDateForPage(source, ref.pageId);
    return [
      {
        schemaVersion: SYNCOTE_SCHEMA_VERSION,
        pageId: newIds.get(ref.pageId)!,
        notebookId: targetId,
        revision: 1,
        updatedAt: now,
        strokes: (rows[i]?.strokes ?? []).map((s) => ({ ...s, id: createId('stk') })),
        elements: elements.flatMap((el) => copyElement(el, mappedDate, linkTarget) ?? []),
      },
    ];
  });
}

async function sourcePdf(notebookId: string): Promise<Blob> {
  const pdf = await db.pdfBlobs.get(notebookId);
  if (pdf) return pdf.blob;
  throw new PageTransferError('이 노트의 원본 PDF가 아직 이 기기에 없습니다. 동기화한 뒤 다시 시도해 주세요.');
}

/** The source-PDF pages among `pageIds` as a PDF piece; null if there are none */
async function pieceFor(
  source: NotebookMeta,
  pageIds: Set<string>,
): Promise<{ record: AssetRecord; pageNumberInPiece: (n: number) => number } | null> {
  const numbers = source.pages
    .filter((p) => pageIds.has(p.pageId) && p.sourceType === 'pdf' && !p.pdfAssetId)
    .flatMap((p) => p.pdfPageNumber ?? []);
  if (numbers.length === 0) return null;
  const { piece, pageNumberInPiece } = await cutPdfPiece(await sourcePdf(source.id), numbers);
  return { record: await pdfPieceRecord(piece), pageNumberInPiece };
}

/** Changes the page order only; pages keep their ids */
async function reorder(notebookId: string, pageIds: string[], position: PagePosition): Promise<TransferResult> {
  return db.transaction('rw', tables(), async () => {
    const nb = await db.notebooks.get(notebookId);
    if (!nb) throw new PageTransferError('노트를 찾지 못했습니다.');
    const before = nb.pages.map((p) => p.pageId);
    const pages = movePagesWithin(nb.pages, pageIds, position);
    const after = pages.map((p) => p.pageId);
    await saveNotebooks([withPatch(nb, { pages }, Date.now())]);
    return {
      newPageIds: after.filter((id) => pageIds.includes(id)),
      undo: () =>
        db.transaction('rw', tables(), async () => {
          const cur = await usableNotebook(notebookId);
          if (!cur || cur.pages.map((p) => p.pageId).join() !== after.join()) return false;
          const byId = new Map(cur.pages.map((p) => [p.pageId, p]));
          await saveNotebooks([withPatch(cur, { pages: before.map((id) => byId.get(id)!) }, Date.now())]);
          return true;
        }),
    };
  });
}

/**
 * Moves or copies pages to a place in another (or the same) notebook, in their notebook order.
 * Bookmarks and calendar dates move along, but are not copied.
 * @param params.saveInk writes ink that is not in the database yet; called when everything else is ready
 */
export async function transferPages(params: {
  sourceId: string;
  targetId: string;
  pageIds: string[];
  position: PagePosition;
  mode: 'copy' | 'move';
  saveInk?: () => Promise<void>;
}): Promise<TransferResult> {
  const { sourceId, targetId, position, mode } = params;
  const sameNotebook = sourceId === targetId;
  if (sameNotebook && mode === 'move') return reorder(targetId, params.pageIds, position);

  const wanted = new Set(params.pageIds);
  const sourceNow = await db.notebooks.get(sourceId);
  if (!sourceNow) throw new PageTransferError('노트를 찾지 못했습니다.');
  // Stops before the PDF work
  if (mode === 'move' && sourceNow.pages.every((p) => wanted.has(p.pageId))) throw new PageTransferError(LAST_PAGE);
  // Outside the transaction (it takes a while); page numbers of a page never change
  const piece = sameNotebook ? null : await pieceFor(sourceNow, wanted);
  await params.saveInk?.();

  return db.transaction('rw', tables(), async () => {
    const [source, target] = await Promise.all([db.notebooks.get(sourceId), usableNotebook(targetId)]);
    const refs = source?.pages.filter((p) => wanted.has(p.pageId)) ?? [];
    if (!source || !target || refs.length === 0) throw new PageTransferError('노트나 페이지를 찾지 못했습니다.');
    const now = Date.now();
    const newIds = new Map(refs.map((p) => [p.pageId, createId('pg')]));

    const newRefs = refs.map(({ changedAt: _changedAt, ...ref }): PageRef => ({
      ...ref,
      pageId: newIds.get(ref.pageId)!,
      bookmarked: mode === 'move' && Boolean(ref.bookmarked),
      ...(piece && ref.sourceType === 'pdf' && !ref.pdfAssetId && ref.pdfPageNumber
        ? { pdfAssetId: piece.record.id, pdfPageNumber: piece.pageNumberInPiece(ref.pdfPageNumber) }
        : {}),
    }));
    const rows = await copyRows(
      source,
      refs,
      newIds,
      targetId,
      (id) => newIds.get(id) ?? (sameNotebook ? id : undefined),
      now,
    );
    if (piece && !(await db.assets.get(piece.record.id))) await db.assets.put(piece.record);
    await db.pages.bulkPut(rows);
    await db.syncQueue.bulkPut(rows.map((r): SyncQueueItem => pageQueueOp(targetId, r.pageId, now)));

    const out = mode === 'move' ? await takePages(source, wanted, now) : null;
    const dates = Object.fromEntries(Object.entries(out?.taken.dates ?? {}).map(([d, id]) => [d, newIds.get(id)!]));
    const nextTarget = withPatch(
      target,
      {
        pages: insertPagesAt(target.pages, newRefs, position),
        ...(out ? { dateMap: { ...dates, ...target.dateMap } } : {}),
      },
      now,
    );
    await saveNotebooks(out ? [nextTarget, out.nb] : [nextTarget]);

    const added = new Set(newRefs.map((p) => p.pageId));
    const undo = () =>
      db.transaction('rw', tables(), async () => {
        const [from, to] = [out ? await usableNotebook(sourceId) : null, await usableNotebook(targetId)];
        if (!to || (out && !from) || to.pages.length <= added.size) return false;
        const refsNow = new Map(to.pages.map((p) => [p.pageId, p]));
        const rowsNow = new Map((await db.pages.bulkGet([...added])).flatMap((r) => (r ? [[r.pageId, r]] : [])));
        const unchanged =
          newRefs.every((p) => stableStringify(refsNow.get(p.pageId)) === stableStringify(p)) &&
          rowsNow.size === rows.length &&
          rows.every((r) => rowsNow.get(r.pageId)?.updatedAt === r.updatedAt && rowsNow.get(r.pageId)?.revision === 1);
        if (!unchanged) return false;
        const { nb: nextTo } = await takePages(to, added, Date.now());
        await saveNotebooks([nextTo, ...(out && from ? [await putPagesBack(from, out.taken)] : [])]);
        return true;
      });
    return { newPageIds: newRefs.map((p) => p.pageId), undo };
  });
}

/** 일기 → 일기 사본 → 일기 사본 2 … (also when a copy is copied) */
function copyTitle(title: string, taken: Set<string>): string {
  const base = `${title.replace(/ 사본( \d+)?$/, '')} 사본`;
  let name = base;
  for (let n = 2; taken.has(name); n += 1) name = `${base} ${n}`;
  return name;
}

/** A separate notebook with the same pages, ink, dates and tracker records */
export async function duplicateNotebook(notebookId: string): Promise<NotebookMeta> {
  const source = await usableNotebook(notebookId);
  if (!source) throw new PageTransferError('노트를 찾지 못했습니다.');
  const pdf = source.hasSourcePdf ? await sourcePdf(notebookId) : null;
  const id = createId('nb');
  const newIds = new Map(source.pages.map((p) => [p.pageId, createId('pg')]));
  const now = Date.now();
  // Pages stay on their dates in the copy, so nothing has to be fixed in tracker blocks, and
  // pages of the default diary that were never saved can stay unsaved
  const rows = await copyRows(
    { ...source, dateMap: {}, diaryTemplate: undefined },
    source.pages,
    newIds,
    id,
    (pageId) => newIds.get(pageId),
    now,
  );
  const { changedAt: _c, isQuickMemo: _q, trashedAt: _t, ...rest } = source;
  const copy: NotebookMeta = {
    ...rest,
    id,
    title: copyTitle(source.title, new Set((await db.notebooks.toArray()).map((n) => n.title))),
    favorite: false,
    isPrimaryDiary: false,
    pages: source.pages.map(({ changedAt: _changedAt, ...p }) => ({ ...p, pageId: newIds.get(p.pageId)! })),
    dateMap: Object.fromEntries(
      Object.entries(source.dateMap).flatMap(([date, pageId]) => {
        const newId = newIds.get(pageId);
        return newId ? [[date, newId]] : [];
      }),
    ),
    lastOpenedPageId: newIds.get(source.lastOpenedPageId ?? ''),
    createdAt: now,
    updatedAt: now,
  };
  await addWholeNotebook(copy, rows, [], pdf);
  return copy;
}
