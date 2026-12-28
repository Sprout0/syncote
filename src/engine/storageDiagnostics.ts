import { DEFAULT_STICKERS } from '../db/defaults.ts';
import { collectNotebookAssetIds, computeAssetId } from '../db/pageAssets.ts';
import {
  applyRecompressedAssetsInDb,
  db,
  listAllCustomStickers,
  localAssetStore,
  migrateInlinePageImages,
  readStorageSnapshotForDiagnostics,
} from '../db/storage.ts';
import type { ImageQualityPreset, PageElement, StickerItem } from '../types/schema.ts';
import {
  IMAGE_QUALITY_PRESETS,
  STICKER_MAX_EDGE,
  STICKER_QUALITY,
  estimateDataUrlBytes,
  recompressImageDataUrl,
  type RecompressImageOptions,
  type RecompressImageResult,
} from './imageOptimize.ts';

export interface NotebookStorageEntry {
  notebookId: string;
  title: string;
  trashed: boolean;
  pageCount: number;
  imageCount: number;
  pdfBytes: number;
  imageBytes: number;
  inkAndMetaBytes: number;
  totalBytes: number;
}

export interface StorageBreakdown {
  pdfBytes: number;
  imageAssetsBytes: number;
  orphanAssetsBytes: number;
  orphanAssetsCount: number;
  uniqueImageAssetCount: number;
  totalImageReferenceCount: number;
  customStickersBytes: number;
  customStickerCount: number;
  inkAndMetaBytes: number;
  totalBytes: number;
  notebooks: NotebookStorageEntry[];
}

export interface BatchRecompressProgress {
  done: number;
  total: number;
  optimizedCount: number;
  savedBytes: number;
}

export interface BatchRecompressReport {
  scannedCount: number;
  optimizedCount: number;
  skippedCount: number;
  failedCount: number;
  updatedPagesCount: number;
  updatedStickersCount: number;
  beforeBytes: number;
  afterBytes: number;
  savedBytes: number;
}

function estimateJsonBytes(value: unknown): number {
  try {
    return new TextEncoder().encode(JSON.stringify(value)).byteLength;
  } catch {
    return 0;
  }
}

function isImageOrImageSticker(el: PageElement): el is Extract<PageElement, { kind: 'image' } | { kind: 'sticker' }> {
  return el.kind === 'image' || (el.kind === 'sticker' && el.stickerKind === 'image');
}

function stripInlineImageBytes(el: PageElement): PageElement {
  if (!isImageOrImageSticker(el) || !el.dataUrl) return el;
  return { ...el, dataUrl: '' } as PageElement;
}

/**
 * Inspect local IndexedDB usage broken down by category and per-notebook.
 * Shared content-addressed image assets are deduplicated in global totals.
 */
export async function inspectStorageBreakdown(): Promise<StorageBreakdown | null> {
  const snapshot = await readStorageSnapshotForDiagnostics();
  if (!snapshot) return null;

  const builtinStickerIds = new Set(DEFAULT_STICKERS.map((s) => s.id));
  const pdfSizeByNb = new Map<string, number>();
  let pdfBytes = 0;
  for (const pdf of snapshot.pdfBlobs) {
    pdfSizeByNb.set(pdf.notebookId, (pdfSizeByNb.get(pdf.notebookId) ?? 0) + pdf.size);
    pdfBytes += pdf.size;
  }

  const assetSizeById = new Map<string, number>();
  for (const asset of snapshot.assets) {
    assetSizeById.set(asset.id, estimateDataUrlBytes(asset.dataUrl));
  }

  const pagesByNb = new Map<string, typeof snapshot.pages>();
  for (const page of snapshot.pages) {
    const list = pagesByNb.get(page.notebookId);
    if (list) list.push(page);
    else pagesByNb.set(page.notebookId, [page]);
  }

  const globalReferencedAssetIds = new Set<string>();
  const pdfPieceIds = new Set(snapshot.notebooks.flatMap((nb) => collectNotebookAssetIds(nb)));
  let totalInlineImageBytes = 0;
  let totalImageReferenceCount = 0;
  let totalInkAndMetaBytes = estimateJsonBytes(snapshot.folders);

  const notebooks: NotebookStorageEntry[] = snapshot.notebooks.map((nb) => {
    const nbPages = pagesByNb.get(nb.id) ?? [];
    const nbUniqueAssetIds = new Set<string>();
    let nbInlineImageBytes = 0;
    let nbImageCount = 0;
    let nbInkBytes = estimateJsonBytes(nb);

    for (const page of nbPages) {
      const elements = Array.isArray(page.elements) ? page.elements : [];
      const strippedElements: PageElement[] = [];
      for (const el of elements) {
        if (isImageOrImageSticker(el)) {
          nbImageCount += 1;
          totalImageReferenceCount += 1;
          if (el.assetId) {
            nbUniqueAssetIds.add(el.assetId);
            globalReferencedAssetIds.add(el.assetId);
          } else if (el.dataUrl) {
            const bytes = estimateDataUrlBytes(el.dataUrl);
            nbInlineImageBytes += bytes;
            totalInlineImageBytes += bytes;
          }
        }
        strippedElements.push(stripInlineImageBytes(el));
      }
      nbInkBytes += estimateJsonBytes({ ...page, elements: strippedElements });
    }

    let nbAssetBytes = 0;
    for (const id of nbUniqueAssetIds) {
      nbAssetBytes += assetSizeById.get(id) ?? 0;
    }
    let nbPdfBytes = pdfSizeByNb.get(nb.id) ?? 0;
    for (const id of collectNotebookAssetIds(nb)) nbPdfBytes += assetSizeById.get(id) ?? 0;
    const nbImageBytes = nbAssetBytes + nbInlineImageBytes;
    totalInkAndMetaBytes += nbInkBytes;

    return {
      notebookId: nb.id,
      title: nb.title,
      trashed: Boolean(nb.trashedAt),
      pageCount: nb.pages.length,
      imageCount: nbImageCount,
      pdfBytes: nbPdfBytes,
      imageBytes: nbImageBytes,
      inkAndMetaBytes: nbInkBytes,
      totalBytes: nbPdfBytes + nbImageBytes + nbInkBytes,
    };
  });

  // Account for any orphaned page rows whose notebook meta was already deleted
  const knownNbIds = new Set(snapshot.notebooks.map((n) => n.id));
  for (const page of snapshot.pages) {
    if (knownNbIds.has(page.notebookId)) continue;
    const elements = Array.isArray(page.elements) ? page.elements : [];
    const strippedElements: PageElement[] = [];
    for (const el of elements) {
      if (isImageOrImageSticker(el)) {
        totalImageReferenceCount += 1;
        if (el.assetId) {
          globalReferencedAssetIds.add(el.assetId);
        } else if (el.dataUrl) {
          totalInlineImageBytes += estimateDataUrlBytes(el.dataUrl);
        }
      }
      strippedElements.push(stripInlineImageBytes(el));
    }
    totalInkAndMetaBytes += estimateJsonBytes({ ...page, elements: strippedElements });
  }

  let imageAssetsBytes = totalInlineImageBytes;
  let orphanAssetsBytes = 0;
  let orphanAssetsCount = 0;
  for (const asset of snapshot.assets) {
    const size = assetSizeById.get(asset.id) ?? 0;
    if (pdfPieceIds.has(asset.id)) {
      pdfBytes += size;
    } else if (globalReferencedAssetIds.has(asset.id)) {
      imageAssetsBytes += size;
    } else {
      orphanAssetsCount += 1;
      orphanAssetsBytes += size;
    }
  }

  const customStickers = snapshot.stickers.filter((s) => !builtinStickerIds.has(s.id));
  let customStickersBytes = 0;
  for (const stk of customStickers) {
    if (stk.kind === 'image' && stk.dataUrl) {
      customStickersBytes +=
        estimateDataUrlBytes(stk.dataUrl) + estimateJsonBytes({ ...stk, dataUrl: '' });
    } else {
      customStickersBytes += estimateJsonBytes(stk);
    }
  }

  notebooks.sort((a, b) => b.totalBytes - a.totalBytes || a.title.localeCompare(b.title, 'ko'));

  const totalBytes =
    pdfBytes + imageAssetsBytes + orphanAssetsBytes + customStickersBytes + totalInkAndMetaBytes;

  return {
    pdfBytes,
    imageAssetsBytes,
    orphanAssetsBytes,
    orphanAssetsCount,
    uniqueImageAssetCount: globalReferencedAssetIds.size,
    totalImageReferenceCount,
    customStickersBytes,
    customStickerCount: customStickers.length,
    inkAndMetaBytes: totalInkAndMetaBytes,
    totalBytes,
    notebooks,
  };
}

/**
 * Recompress all existing stored page image assets (deduplicated) and custom image stickers
 * to the chosen quality preset. Runs atomically for DB updates and removes replaced old assets.
 */
export async function recompressStoredImages(options: {
  preset: ImageQualityPreset;
  includeStickers?: boolean;
  onProgress?: (p: BatchRecompressProgress) => void;
  compressFn?: (
    dataUrl: string,
    preset: ImageQualityPreset,
    opts?: RecompressImageOptions,
  ) => Promise<RecompressImageResult>;
}): Promise<BatchRecompressReport> {
  const { preset, includeStickers = true, onProgress } = options;
  const compress = options.compressFn ?? recompressImageDataUrl;
  const spec = IMAGE_QUALITY_PRESETS[preset];

  // Move any legacy inline images into the asset store first for deduplicated processing
  await migrateInlinePageImages();

  const pages = await db.pages.toArray();
  const referencedIds = new Set<string>();
  const usedAsRegularImage = new Set<string>();

  for (const page of pages) {
    const elements = Array.isArray(page.elements) ? page.elements : [];
    for (const el of elements) {
      if (!isImageOrImageSticker(el) || !el.assetId) continue;
      referencedIds.add(el.assetId);
      if (el.kind === 'image') usedAsRegularImage.add(el.assetId);
    }
  }

  const assetRecords = referencedIds.size > 0 ? await db.assets.bulkGet([...referencedIds]) : [];
  const targets = assetRecords.filter((rec): rec is NonNullable<typeof rec> => Boolean(rec?.dataUrl));
  const stickerTargets = includeStickers
    ? (await listAllCustomStickers()).filter((s) => s.kind === 'image' && Boolean(s.dataUrl))
    : [];

  const total = targets.length + stickerTargets.length;
  let done = 0;
  let optimizedCount = 0;
  let skippedCount = 0;
  let failedCount = 0;
  let beforeBytes = 0;
  let afterBytes = 0;
  let savedBytes = 0;

  onProgress?.({ done: 0, total, optimizedCount: 0, savedBytes: 0 });

  const now = Date.now();
  const replacements = new Map<string, string>();
  const updatedStickers: StickerItem[] = [];

  for (const asset of targets) {
    const stickerOnly = !usedAsRegularImage.has(asset.id);
    const origBytes = estimateDataUrlBytes(asset.dataUrl);
    beforeBytes += origBytes;
    try {
      const res = await compress(
        asset.dataUrl,
        preset,
        stickerOnly
          ? {
              maxEdgeOverride: Math.min(spec.maxEdge, STICKER_MAX_EDGE),
              qualityOverride: Math.min(spec.quality, STICKER_QUALITY),
            }
          : undefined,
      );
      if (res.changed) {
        const newId = await computeAssetId(res.dataUrl);
        if (newId !== asset.id) {
          await localAssetStore.putIfMissing({
            id: newId,
            dataUrl: res.dataUrl,
            createdAt: now,
          });
          replacements.set(asset.id, newId);
          optimizedCount += 1;
          afterBytes += res.optimizedBytes;
          savedBytes += Math.max(0, origBytes - res.optimizedBytes);
        } else {
          skippedCount += 1;
          afterBytes += origBytes;
        }
      } else {
        skippedCount += 1;
        afterBytes += origBytes;
      }
    } catch {
      failedCount += 1;
      afterBytes += origBytes;
    }

    done += 1;
    onProgress?.({ done, total, optimizedCount, savedBytes });
    if (total > 1) {
      await new Promise((r) => setTimeout(r, 0));
    }
  }

  for (const stk of stickerTargets) {
    const rawUrl = stk.dataUrl!;
    const origBytes = estimateDataUrlBytes(rawUrl);
    beforeBytes += origBytes;
    try {
      const res = await compress(rawUrl, preset, {
        maxEdgeOverride: Math.min(spec.maxEdge, STICKER_MAX_EDGE),
        qualityOverride: Math.min(spec.quality, STICKER_QUALITY),
      });
      if (res.changed) {
        updatedStickers.push({ ...stk, dataUrl: res.dataUrl });
        optimizedCount += 1;
        afterBytes += res.optimizedBytes;
        savedBytes += Math.max(0, origBytes - res.optimizedBytes);
      } else {
        skippedCount += 1;
        afterBytes += origBytes;
      }
    } catch {
      failedCount += 1;
      afterBytes += origBytes;
    }

    done += 1;
    onProgress?.({ done, total, optimizedCount, savedBytes });
    if (total > 1) {
      await new Promise((r) => setTimeout(r, 0));
    }
  }

  let updatedPagesCount = 0;
  let updatedStickersCount = 0;
  if (replacements.size > 0 || updatedStickers.length > 0) {
    const applied = await applyRecompressedAssetsInDb({
      replacements,
      updatedStickers,
      now,
    });
    updatedPagesCount = applied.updatedPagesCount;
    updatedStickersCount = applied.updatedStickersCount;
  }

  return {
    scannedCount: total,
    optimizedCount,
    skippedCount,
    failedCount,
    updatedPagesCount,
    updatedStickersCount,
    beforeBytes,
    afterBytes,
    savedBytes,
  };
}
