import type { NotebookMeta, PageData, PageElement } from '../types/schema.ts';

/**
 * Image assets separated from page JSON.
 *
 * In memory (store / UI) image & image-sticker elements carry their `dataUrl` as before.
 * When a page is persisted (IndexedDB) or uploaded (Drive) it is "dehydrated": the image
 * bytes move to a content-addressed asset (`assetId` = hash of the dataUrl) and the element
 * keeps only `assetId` with an empty `dataUrl`. Loading "hydrates" the page back.
 *
 * Pages written by older versions (inline dataUrl, no assetId) are still read as-is.
 */

export interface AssetRecord {
  id: string;
  dataUrl: string;
  createdAt: number;
}

export interface AssetStore {
  getMany: (ids: string[]) => Promise<(AssetRecord | undefined)[]>;
  /** Insert when missing (assets are immutable: same id ⇒ same bytes) */
  putIfMissing: (record: AssetRecord) => Promise<void>;
}

const ASSET_ID_PREFIX = 'as_';
const MAX_CACHE_ENTRIES = 400;

/** dataUrl string → assetId. V8 caches string hashes, so repeated lookups are cheap. */
const assetIdByDataUrl = new Map<string, string>();
/** assetIds known to be persisted in the local asset store during this session */
const persistedAssetIds = new Set<string>();

function rememberAsset(dataUrl: string, id: string): void {
  if (assetIdByDataUrl.size >= MAX_CACHE_ENTRIES) {
    const oldest = assetIdByDataUrl.keys().next().value;
    if (oldest !== undefined) assetIdByDataUrl.delete(oldest);
  }
  assetIdByDataUrl.set(dataUrl, id);
}

/** Call when assets were deleted from the store (garbage collection). */
export function forgetAssetIds(ids: Iterable<string>): void {
  const gone = new Set(ids);
  for (const id of gone) persistedAssetIds.delete(id);
  for (const [url, id] of assetIdByDataUrl) {
    if (gone.has(id)) assetIdByDataUrl.delete(url);
  }
}

export function resetAssetCachesForTests(): void {
  assetIdByDataUrl.clear();
  persistedAssetIds.clear();
}

function toHex(buf: ArrayBuffer): string {
  return Array.from(new Uint8Array(buf), (b) => b.toString(16).padStart(2, '0')).join('');
}

/** Content-addressed id: identical images (duplicates, copy/paste, other devices) share one asset. */
export async function computeAssetId(dataUrl: string): Promise<string> {
  const cached = assetIdByDataUrl.get(dataUrl);
  if (cached) return cached;
  const bytes = new TextEncoder().encode(dataUrl);
  const digest = await globalThis.crypto.subtle.digest('SHA-256', bytes);
  const id = ASSET_ID_PREFIX + toHex(digest).slice(0, 32);
  rememberAsset(dataUrl, id);
  return id;
}

type AssetCapable = Extract<PageElement, { kind: 'image' } | { kind: 'sticker' }>;

function isAssetCapable(el: PageElement): el is AssetCapable {
  return el.kind === 'image' || (el.kind === 'sticker' && el.stickerKind === 'image');
}

/** Asset ids referenced by a page (dehydrated or hydrated). */
export function collectAssetIds(page: Pick<PageData, 'elements'>): string[] {
  const out = new Set<string>();
  for (const el of page.elements ?? []) {
    if (isAssetCapable(el) && el.assetId) out.add(el.assetId);
  }
  return [...out];
}

/** Asset ids of the PDF pieces that a notebook's pages show (see pdfPieces.ts). */
export function collectNotebookAssetIds(nb: Pick<NotebookMeta, 'pages'>): string[] {
  return [...new Set(nb.pages.flatMap((p) => (p.pdfAssetId ? [p.pdfAssetId] : [])))];
}

export function pageHasInlineImages(page: Pick<PageData, 'elements'>): boolean {
  return (page.elements ?? []).some((el) => isAssetCapable(el) && Boolean(el.dataUrl));
}

/**
 * Move inline image bytes into the asset store; returns a page whose image elements only carry
 * `assetId`. Returns the same object when nothing had to change.
 */
export async function dehydratePage(page: PageData, store: AssetStore): Promise<PageData> {
  const elements = page.elements ?? [];
  if (!pageHasInlineImages(page)) return page;

  const now = Date.now();
  const nextElements: PageElement[] = [];
  for (const el of elements) {
    if (!isAssetCapable(el) || !el.dataUrl) {
      nextElements.push(el);
      continue;
    }
    const id = await computeAssetId(el.dataUrl);
    if (!persistedAssetIds.has(id)) {
      await store.putIfMissing({ id, dataUrl: el.dataUrl, createdAt: now });
      persistedAssetIds.add(id);
    }
    nextElements.push({ ...el, assetId: id, dataUrl: '' } as PageElement);
  }
  return { ...page, elements: nextElements };
}

/**
 * Restore `dataUrl` for elements stored by reference. Elements whose asset is not available
 * yet (e.g. still downloading from Drive) keep an empty dataUrl; the UI shows a placeholder.
 */
export async function hydratePage(page: PageData, store: AssetStore): Promise<PageData> {
  const elements = page.elements ?? [];
  const needed = elements.filter(
    (el): el is AssetCapable => isAssetCapable(el) && !el.dataUrl && Boolean(el.assetId),
  );
  if (needed.length === 0) return page.elements ? page : { ...page, elements };

  const ids = [...new Set(needed.map((el) => el.assetId as string))];
  const records = await store.getMany(ids);
  const byId = new Map<string, string>();
  records.forEach((rec, i) => {
    if (rec?.dataUrl) {
      byId.set(ids[i], rec.dataUrl);
      rememberAsset(rec.dataUrl, ids[i]);
      persistedAssetIds.add(ids[i]);
    }
  });
  if (byId.size === 0) return page.elements ? page : { ...page, elements };

  return {
    ...page,
    elements: elements.map((el) => {
      if (!isAssetCapable(el) || el.dataUrl || !el.assetId) return el;
      const url = byId.get(el.assetId);
      return url ? ({ ...el, dataUrl: url } as PageElement) : el;
    }),
  };
}

/** Those of the given asset ids that the store does not have. */
export async function findMissingAssetIds(ids: string[], store: AssetStore): Promise<string[]> {
  if (ids.length === 0) return [];
  const recs = await store.getMany(ids);
  return ids.filter((_, i) => !recs[i]);
}

// ---------------------------------------------------------------------------
// dataUrl ⇄ Blob (Drive upload/download of assets)
// ---------------------------------------------------------------------------

export function dataUrlToBlob(dataUrl: string): Blob | null {
  const comma = dataUrl.indexOf(',');
  if (comma < 0) return null;
  const header = dataUrl.slice(0, comma);
  const payload = dataUrl.slice(comma + 1);
  const mime = header.match(/^data:([^;,]+)/i)?.[1] ?? 'application/octet-stream';
  if (header.includes(';base64')) {
    const bin = atob(payload);
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i += 1) bytes[i] = bin.charCodeAt(i);
    return new Blob([bytes], { type: mime });
  }
  return new Blob([decodeURIComponent(payload)], { type: mime });
}

export async function blobToDataUrl(blob: Blob, fallbackMime = 'image/png'): Promise<string> {
  const bytes = new Uint8Array(await blob.arrayBuffer());
  let bin = '';
  const CHUNK = 0x8000;
  for (let i = 0; i < bytes.length; i += CHUNK) {
    bin += String.fromCharCode(...bytes.subarray(i, i + CHUNK));
  }
  return `data:${blob.type || fallbackMime};base64,${btoa(bin)}`;
}
