import type { ImageQualityPreset } from '../types/schema.ts';
import type { Point2D } from './lasso.ts';

export interface ImagePresetSpec {
  id: ImageQualityPreset;
  label: string;
  shortLabel: string;
  maxEdge: number;
  quality: number;
  description: string;
}

export const IMAGE_QUALITY_PRESETS: Record<ImageQualityPreset, ImagePresetSpec> = {
  saving: {
    id: 'saving',
    label: '절약',
    shortLabel: '절약 (800px)',
    maxEdge: 800,
    quality: 0.72,
    description: '사진을 많이 붙이는 다이어리에 추천 (용량 최대 절감)',
  },
  standard: {
    id: 'standard',
    label: '표준',
    shortLabel: '표준 (1200px)',
    maxEdge: 1200,
    quality: 0.82,
    description: '선명도와 용량의 균형 (기본 추천)',
  },
  high: {
    id: 'high',
    label: '고화질',
    shortLabel: '고화질 (1800px)',
    maxEdge: 1800,
    quality: 0.9,
    description: '작은 글씨가 있는 캡처·자료에 추천',
  },
};

export const STICKER_MAX_EDGE = 512;
export const STICKER_QUALITY = 0.82;
export const STICKER_SVG_PASSTHROUGH_MAX_BYTES = 64 * 1024;

export interface OptimizedImageResult {
  dataUrl: string;
  byteSize: number;
  width: number;
  height: number;
  mimeType: string;
  hasAlpha: boolean;
}

export interface CropOptimizeOptions {
  cropMode: 'rect' | 'freehand';
  rectBox: { x: number; y: number; w: number; h: number };
  freePoly: Point2D[];
  rotation: 0 | 90 | 180 | 270;
  preset: ImageQualityPreset;
}

export interface OptimizedStickerResult {
  dataUrl: string;
  aspectRatio: number;
  originalBytes: number;
  optimizedBytes: number;
  mimeType: string;
  width: number;
  height: number;
}

let cachedWebpSupport: boolean | null = null;

export function resetWebpSupportCacheForTest(): void {
  cachedWebpSupport = null;
}

export function supportsWebpEncoding(): boolean {
  if (cachedWebpSupport !== null) return cachedWebpSupport;
  if (typeof document === 'undefined') {
    cachedWebpSupport = false;
    return false;
  }
  try {
    const probe = document.createElement('canvas');
    probe.width = 2;
    probe.height = 2;
    const out = probe.toDataURL('image/webp', 0.8);
    cachedWebpSupport = typeof out === 'string' && out.startsWith('data:image/webp');
  } catch {
    cachedWebpSupport = false;
  }
  return cachedWebpSupport;
}

export function extractMimeFromDataUrl(dataUrl: string): string {
  const commaIdx = dataUrl.indexOf(',');
  if (commaIdx < 0) return 'application/octet-stream';
  const header = dataUrl.slice(0, commaIdx);
  const match = header.match(/^data:([^;]+)/i);
  return match ? match[1].toLowerCase() : 'application/octet-stream';
}

export function estimateDataUrlBytes(dataUrl: string): number {
  if (!dataUrl || typeof dataUrl !== 'string') return 0;
  const commaIdx = dataUrl.indexOf(',');
  if (commaIdx < 0) {
    return new TextEncoder().encode(dataUrl).byteLength;
  }
  const header = dataUrl.slice(0, commaIdx).toLowerCase();
  const payload = dataUrl.slice(commaIdx + 1);
  if (header.includes(';base64')) {
    const cleaned = payload.replace(/\s+/g, '');
    if (cleaned.length === 0) return 0;
    let padding = 0;
    if (cleaned.endsWith('==')) padding = 2;
    else if (cleaned.endsWith('=')) padding = 1;
    return Math.max(0, Math.floor((cleaned.length * 3) / 4) - padding);
  }
  try {
    return new TextEncoder().encode(decodeURIComponent(payload)).byteLength;
  } catch {
    return new TextEncoder().encode(payload).byteLength;
  }
}

export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  if (bytes < 1024) return `${Math.round(bytes)} B`;
  const kb = bytes / 1024;
  if (kb < 1024) {
    return kb < 100 ? `${kb.toFixed(1)} KB` : `${Math.round(kb)} KB`;
  }
  const mb = kb / 1024;
  return `${mb.toFixed(2)} MB`;
}

export function computeSavingsPercent(originalBytes: number, optimizedBytes: number): number {
  if (!Number.isFinite(originalBytes) || originalBytes <= 0) return 0;
  return Math.round(((originalBytes - optimizedBytes) / originalBytes) * 100);
}

export function formatMimeBadge(mimeType: string): string {
  const lower = mimeType.toLowerCase();
  if (lower.includes('webp')) return 'WEBP';
  if (lower.includes('jpeg') || lower.includes('jpg')) return 'JPEG';
  if (lower.includes('svg')) return 'SVG';
  if (lower.includes('png')) return 'PNG';
  return lower.split('/').pop()?.toUpperCase() || 'IMG';
}

export function canvasHasTransparency(canvas: HTMLCanvasElement): boolean {
  const w = canvas.width;
  const h = canvas.height;
  if (w <= 0 || h <= 0) return false;
  try {
    const ctx = canvas.getContext('2d');
    if (!ctx || typeof ctx.getImageData !== 'function') return false;
    const imgData = ctx.getImageData(0, 0, w, h);
    const data = imgData?.data;
    if (!data || data.length < 4) return false;

    // Fast-check all 4 corners first (most clipped/transparent stickers touch corners)
    const cornerIndices = [
      3,
      (w - 1) * 4 + 3,
      ((h - 1) * w) * 4 + 3,
      (w * h - 1) * 4 + 3,
    ];
    for (const idx of cornerIndices) {
      if (idx >= 0 && idx < data.length && data[idx] < 250) {
        return true;
      }
    }

    const totalPixels = w * h;
    const stride = Math.max(1, Math.floor(totalPixels / 65536));
    for (let px = 0; px < totalPixels; px += stride) {
      if (data[px * 4 + 3] < 250) {
        return true;
      }
    }
    return false;
  } catch {
    return false;
  }
}

export function encodeOptimizedCanvas(
  canvas: HTMLCanvasElement,
  options: { quality: number; forceAlpha?: boolean },
): OptimizedImageResult {
  const hasAlpha = Boolean(options.forceAlpha) || canvasHasTransparency(canvas);
  const webpOk = supportsWebpEncoding();

  const candidates: Array<{ dataUrl: string; mimeType: string; bytes: number }> = [];
  const tryPush = (mime: string, q?: number) => {
    try {
      const url = typeof q === 'number' ? canvas.toDataURL(mime, q) : canvas.toDataURL(mime);
      if (typeof url === 'string' && url.startsWith(`data:${mime}`)) {
        candidates.push({
          dataUrl: url,
          mimeType: mime,
          bytes: estimateDataUrlBytes(url),
        });
      }
    } catch {
      // Ignore unsupported mime failure
    }
  };

  if (hasAlpha) {
    if (webpOk) {
      tryPush('image/webp', options.quality);
      // For small icons/stickers, PNG is occasionally smaller than WebP
      if (canvas.width * canvas.height <= STICKER_MAX_EDGE * STICKER_MAX_EDGE) {
        tryPush('image/png');
      }
    } else {
      tryPush('image/png');
    }
  } else {
    tryPush('image/jpeg', options.quality);
    if (webpOk) {
      tryPush('image/webp', options.quality);
    }
  }

  if (candidates.length === 0) {
    const fallbackUrl = canvas.toDataURL('image/png');
    const mimeType = extractMimeFromDataUrl(fallbackUrl);
    return {
      dataUrl: fallbackUrl,
      byteSize: estimateDataUrlBytes(fallbackUrl),
      width: canvas.width,
      height: canvas.height,
      mimeType,
      hasAlpha,
    };
  }

  candidates.sort((a, b) => a.bytes - b.bytes);
  const best = candidates[0];
  return {
    dataUrl: best.dataUrl,
    byteSize: best.bytes,
    width: canvas.width,
    height: canvas.height,
    mimeType: best.mimeType,
    hasAlpha,
  };
}

export function renderAndOptimizeCrop(
  img: HTMLImageElement,
  options: CropOptimizeOptions,
): OptimizedImageResult | null {
  const natW = img.naturalWidth;
  const natH = img.naturalHeight;
  if (natW <= 0 || natH <= 0 || typeof document === 'undefined') return null;

  const isSwap = options.rotation === 90 || options.rotation === 270;
  const rawW = isSwap ? natH : natW;
  const rawH = isSwap ? natW : natH;

  const isFreehand = options.cropMode === 'freehand' && options.freePoly.length >= 3;
  let minX = 0;
  let minY = 0;
  let maxX = 1;
  let maxY = 1;

  if (isFreehand) {
    minX = 1;
    minY = 1;
    maxX = 0;
    maxY = 0;
    for (const p of options.freePoly) {
      const px = Math.max(0, Math.min(1, p.x));
      const py = Math.max(0, Math.min(1, p.y));
      if (px < minX) minX = px;
      if (py < minY) minY = py;
      if (px > maxX) maxX = px;
      if (py > maxY) maxY = py;
    }
    if (maxX - minX < 0.01) {
      maxX = Math.min(1, minX + 0.02);
    }
    if (maxY - minY < 0.01) {
      maxY = Math.min(1, minY + 0.02);
    }
  } else {
    minX = Math.max(0, Math.min(0.98, options.rectBox.x));
    minY = Math.max(0, Math.min(0.98, options.rectBox.y));
    maxX = Math.max(minX + 0.02, Math.min(1, options.rectBox.x + options.rectBox.w));
    maxY = Math.max(minY + 0.02, Math.min(1, options.rectBox.y + options.rectBox.h));
  }

  const rawCropW = Math.max(1, (maxX - minX) * rawW);
  const rawCropH = Math.max(1, (maxY - minY) * rawH);
  const spec = IMAGE_QUALITY_PRESETS[options.preset];
  const outScale = Math.min(1, spec.maxEdge / Math.max(rawCropW, rawCropH));

  const outW = Math.max(16, Math.round(rawCropW * outScale));
  const outH = Math.max(16, Math.round(rawCropH * outScale));

  const outCanvas = document.createElement('canvas');
  outCanvas.width = outW;
  outCanvas.height = outH;
  const octx = outCanvas.getContext('2d');
  if (!octx) return null;

  const scaledFullW = rawW * outScale;
  const scaledFullH = rawH * outScale;
  const offsetX = minX * scaledFullW;
  const offsetY = minY * scaledFullH;

  octx.save();
  if (isFreehand) {
    octx.beginPath();
    octx.moveTo(
      options.freePoly[0].x * scaledFullW - offsetX,
      options.freePoly[0].y * scaledFullH - offsetY,
    );
    for (let i = 1; i < options.freePoly.length; i += 1) {
      octx.lineTo(
        options.freePoly[i].x * scaledFullW - offsetX,
        options.freePoly[i].y * scaledFullH - offsetY,
      );
    }
    octx.closePath();
    octx.clip();
  }

  octx.translate(-offsetX + scaledFullW / 2, -offsetY + scaledFullH / 2);
  octx.rotate((options.rotation * Math.PI) / 180);
  const drawW = isSwap ? scaledFullH : scaledFullW;
  const drawH = isSwap ? scaledFullW : scaledFullH;
  octx.drawImage(img, -drawW / 2, -drawH / 2, drawW, drawH);
  octx.restore();

  return encodeOptimizedCanvas(outCanvas, {
    quality: spec.quality,
    forceAlpha: isFreehand,
  });
}

function readFileAsDataUrl(file: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result === 'string') {
        resolve(reader.result);
      } else {
        reject(new Error('Failed to read file as data URL'));
      }
    };
    reader.onerror = () => reject(reader.error ?? new Error('File read error'));
    reader.readAsDataURL(file);
  });
}

function loadImageFromSrc(src: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error('Image load failed'));
    img.src = src;
  });
}

export async function optimizeStickerFile(file: File): Promise<OptimizedStickerResult> {
  const originalBytes = file.size;
  const isSvg =
    file.type === 'image/svg+xml' || file.name.toLowerCase().endsWith('.svg');

  if (isSvg && file.size <= STICKER_SVG_PASSTHROUGH_MAX_BYTES) {
    const svgDataUrl = await readFileAsDataUrl(file);
    let aspectRatio = 1;
    let width = STICKER_MAX_EDGE;
    let height = STICKER_MAX_EDGE;
    try {
      const img = await loadImageFromSrc(svgDataUrl);
      if (img.naturalWidth > 0 && img.naturalHeight > 0) {
        width = img.naturalWidth;
        height = img.naturalHeight;
        aspectRatio = width / height;
      }
    } catch {
      // Keep default 1:1 aspect ratio if SVG Intrinsic dims absent
    }
    return {
      dataUrl: svgDataUrl,
      aspectRatio,
      originalBytes,
      optimizedBytes: estimateDataUrlBytes(svgDataUrl),
      mimeType: 'image/svg+xml',
      width,
      height,
    };
  }

  let objectUrl: string | null = null;
  let fallbackDataUrl: string | null = null;
  try {
    let img: HTMLImageElement;
    if (typeof URL !== 'undefined' && typeof URL.createObjectURL === 'function') {
      objectUrl = URL.createObjectURL(file);
      img = await loadImageFromSrc(objectUrl);
    } else {
      fallbackDataUrl = await readFileAsDataUrl(file);
      img = await loadImageFromSrc(fallbackDataUrl);
    }

    const natW = Math.max(16, img.naturalWidth || STICKER_MAX_EDGE);
    const natH = Math.max(16, img.naturalHeight || STICKER_MAX_EDGE);
    const scale = Math.min(1, STICKER_MAX_EDGE / Math.max(natW, natH));
    const targetW = Math.max(16, Math.round(natW * scale));
    const targetH = Math.max(16, Math.round(natH * scale));
    const aspectRatio = targetW / targetH;

    const canvas = document.createElement('canvas');
    canvas.width = targetW;
    canvas.height = targetH;
    const ctx = canvas.getContext('2d');
    if (!ctx) {
      const dataUrl = fallbackDataUrl ?? (await readFileAsDataUrl(file));
      const mime = extractMimeFromDataUrl(dataUrl);
      return {
        dataUrl,
        aspectRatio,
        originalBytes,
        optimizedBytes: estimateDataUrlBytes(dataUrl),
        mimeType: mime,
        width: natW,
        height: natH,
      };
    }

    ctx.drawImage(img, 0, 0, targetW, targetH);
    const encoded = encodeOptimizedCanvas(canvas, { quality: STICKER_QUALITY });

    const keepOriginalTypes = ['image/webp', 'image/jpeg', 'image/png'];
    if (
      scale === 1 &&
      keepOriginalTypes.includes(file.type) &&
      originalBytes > 0 &&
      originalBytes < encoded.byteSize
    ) {
      const origUrl = fallbackDataUrl ?? (await readFileAsDataUrl(file));
      return {
        dataUrl: origUrl,
        aspectRatio,
        originalBytes,
        optimizedBytes: estimateDataUrlBytes(origUrl),
        mimeType: file.type,
        width: natW,
        height: natH,
      };
    }

    return {
      dataUrl: encoded.dataUrl,
      aspectRatio,
      originalBytes,
      optimizedBytes: encoded.byteSize,
      mimeType: encoded.mimeType,
      width: encoded.width,
      height: encoded.height,
    };
  } finally {
    if (objectUrl && typeof URL !== 'undefined' && typeof URL.revokeObjectURL === 'function') {
      URL.revokeObjectURL(objectUrl);
    }
  }
}

export interface RecompressImageOptions {
  /** Override max edge (e.g. STICKER_MAX_EDGE for stickers) */
  maxEdgeOverride?: number;
  /** Override encoder quality (0..1) */
  qualityOverride?: number;
  /** Minimum relative savings (0..1) required when image is not downscaled (default 0.05 = 5%) */
  minSavingsRatio?: number;
  /** Minimum absolute byte savings required when image is not downscaled (default 1024 B) */
  minSavingsBytes?: number;
}

export interface RecompressImageResult {
  changed: boolean;
  dataUrl: string;
  originalBytes: number;
  optimizedBytes: number;
  width?: number;
  height?: number;
  mimeType: string;
}

/**
 * Re-encode an existing data URL image at the target quality preset.
 * Preserves small SVGs and skips re-encoding when savings are below the anti-churn threshold
 * (so repeated batch runs don't degrade image quality unnecessarily).
 */
export async function recompressImageDataUrl(
  dataUrl: string,
  preset: ImageQualityPreset,
  options: RecompressImageOptions = {},
): Promise<RecompressImageResult> {
  const mime = extractMimeFromDataUrl(dataUrl);
  const originalBytes = estimateDataUrlBytes(dataUrl);
  if (!dataUrl || originalBytes <= 0 || typeof document === 'undefined') {
    return {
      changed: false,
      dataUrl,
      originalBytes,
      optimizedBytes: originalBytes,
      mimeType: mime,
    };
  }

  if (mime === 'image/svg+xml' && originalBytes <= STICKER_SVG_PASSTHROUGH_MAX_BYTES) {
    return {
      changed: false,
      dataUrl,
      originalBytes,
      optimizedBytes: originalBytes,
      mimeType: mime,
    };
  }

  const img = await loadImageFromSrc(dataUrl);
  const natW = img.naturalWidth;
  const natH = img.naturalHeight;
  if (natW <= 0 || natH <= 0) {
    return {
      changed: false,
      dataUrl,
      originalBytes,
      optimizedBytes: originalBytes,
      mimeType: mime,
    };
  }

  const spec = IMAGE_QUALITY_PRESETS[preset];
  const maxEdge = options.maxEdgeOverride ?? spec.maxEdge;
  const quality = options.qualityOverride ?? spec.quality;
  const scale = Math.min(1, maxEdge / Math.max(natW, natH));
  const outW = Math.max(16, Math.round(natW * scale));
  const outH = Math.max(16, Math.round(natH * scale));

  const canvas = document.createElement('canvas');
  canvas.width = outW;
  canvas.height = outH;
  const ctx = canvas.getContext('2d');
  if (!ctx) {
    return {
      changed: false,
      dataUrl,
      originalBytes,
      optimizedBytes: originalBytes,
      width: natW,
      height: natH,
      mimeType: mime,
    };
  }

  ctx.drawImage(img, 0, 0, outW, outH);
  const encoded = encodeOptimizedCanvas(canvas, { quality });
  const saved = originalBytes - encoded.byteSize;
  const minRatio = options.minSavingsRatio ?? 0.05;
  const minBytes = options.minSavingsBytes ?? 1024;
  const shouldAccept =
    encoded.byteSize > 0 &&
    encoded.byteSize < originalBytes &&
    (scale < 1 || (saved >= minBytes && saved / originalBytes >= minRatio));

  if (!shouldAccept) {
    return {
      changed: false,
      dataUrl,
      originalBytes,
      optimizedBytes: originalBytes,
      width: natW,
      height: natH,
      mimeType: mime,
    };
  }

  return {
    changed: true,
    dataUrl: encoded.dataUrl,
    originalBytes,
    optimizedBytes: encoded.byteSize,
    width: encoded.width,
    height: encoded.height,
    mimeType: encoded.mimeType,
  };
}

export interface FitNormalizedBoxParams {
  contentAspect: number;
  pageAspect: number;
  targetW: number;
  maxW: number;
  maxH: number;
  minW?: number;
  minH?: number;
}

/**
 * Compute normalized [w, h] box on a page with given pageAspect (widthPt / heightPt)
 * such that rendered physical width / height strictly matches contentAspect.
 */
export function computeFittedNormalizedBox(params: FitNormalizedBoxParams): { w: number; h: number } {
  const safeContent =
    Number.isFinite(params.contentAspect) && params.contentAspect > 0 ? params.contentAspect : 1;
  const safePage =
    Number.isFinite(params.pageAspect) && params.pageAspect > 0 ? params.pageAspect : 0.707;
  const maxW = Math.max(0.02, Math.min(1, params.maxW));
  const maxH = Math.max(0.02, Math.min(1, params.maxH));
  const minW = Math.min(maxW, Math.max(0.005, params.minW ?? 0.03));
  const minH = Math.min(maxH, Math.max(0.005, params.minH ?? 0.03));

  const normHOverW = safePage / safeContent;
  let w = Math.min(maxW, Math.max(0.01, params.targetW));
  let h = w * normHOverW;

  if (h > maxH) {
    const k = maxH / h;
    w *= k;
    h *= k;
  }
  if (w > maxW) {
    const k = maxW / w;
    w *= k;
    h *= k;
  }

  if (w < minW || h < minH) {
    const needFactor = Math.max(minW / Math.max(1e-6, w), minH / Math.max(1e-6, h));
    const capFactor = Math.min(maxW / Math.max(1e-6, w), maxH / Math.max(1e-6, h));
    const applied = Math.max(1, Math.min(needFactor, capFactor));
    w *= applied;
    h *= applied;
  }

  return { w, h };
}

function dataImageUrlToFile(dataUrl: string): File | null {
  const trimmed = dataUrl.trim();
  const match = trimmed.match(/^data:(image\/[a-z0-9.+-]+);base64,([a-z0-9+/=\s]+)$/i);
  if (!match) return null;
  const mime = match[1].toLowerCase();
  const rawBase64 = match[2].replace(/\s+/g, '');
  try {
    const bin = atob(rawBase64);
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i += 1) {
      bytes[i] = bin.charCodeAt(i);
    }
    const ext = mime.includes('jpeg') || mime.includes('jpg')
      ? 'jpg'
      : mime.includes('webp')
        ? 'webp'
        : mime.includes('gif')
          ? 'gif'
          : 'png';
    return new File([bytes], `pasted-image.${ext}`, { type: mime });
  } catch {
    return null;
  }
}

export function extractClipboardImageFile(clipboardData: DataTransfer | null): File | null {
  if (!clipboardData) return null;

  const items = clipboardData.items;
  if (items) {
    for (let i = 0; i < items.length; i += 1) {
      const item = items[i];
      if (item.kind === 'file' && item.type.toLowerCase().startsWith('image/')) {
        const f = item.getAsFile();
        if (f) return f;
      }
    }
  }

  const files = clipboardData.files;
  if (files) {
    for (let i = 0; i < files.length; i += 1) {
      const f = files[i];
      if (
        f.type.toLowerCase().startsWith('image/') ||
        /\.(png|jpe?g|webp|gif|bmp|svg)$/i.test(f.name)
      ) {
        return f;
      }
    }
  }

  if (typeof clipboardData.getData === 'function') {
    const html = clipboardData.getData('text/html') ?? '';
    const htmlMatch = html.match(/<img[^>]+src=["'](data:image\/[^"']+)["']/i);
    if (htmlMatch?.[1]) {
      const parsed = dataImageUrlToFile(htmlMatch[1]);
      if (parsed) return parsed;
    }

    const plain = (clipboardData.getData('text/plain') ?? '').trim();
    if (plain.startsWith('data:image/')) {
      const parsed = dataImageUrlToFile(plain);
      if (parsed) return parsed;
    }
  }

  return null;
}

