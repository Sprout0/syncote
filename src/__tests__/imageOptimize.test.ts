import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { db, loadAppSettings } from '../db/storage.ts';
import {
  canvasHasTransparency,
  computeFittedNormalizedBox,
  computeSavingsPercent,
  encodeOptimizedCanvas,
  estimateDataUrlBytes,
  extractClipboardImageFile,
  extractMimeFromDataUrl,
  formatBytes,
  formatMimeBadge,
  optimizeStickerFile,
  recompressImageDataUrl,
  renderAndOptimizeCrop,
  resetWebpSupportCacheForTest,
} from '../engine/imageOptimize.ts';

function makeBase64DataUrl(mime: string, byteLength: number): string {
  const bytes = new Uint8Array(byteLength);
  for (let i = 0; i < bytes.length; i += 1) {
    bytes[i] = (i * 31) & 0xff;
  }
  let bin = '';
  for (let i = 0; i < bytes.length; i += 1) {
    bin += String.fromCharCode(bytes[i]);
  }
  return `data:${mime};base64,${btoa(bin)}`;
}

describe('imageOptimize', () => {
  beforeEach(() => {
    resetWebpSupportCacheForTest();
  });

  afterEach(() => {
    vi.restoreAllMocks();
    resetWebpSupportCacheForTest();
  });

  it('estimates bytes, formats human sizes, badges, and computes savings accurately', () => {
    const url300 = makeBase64DataUrl('image/jpeg', 300);
    expect(estimateDataUrlBytes(url300)).toBe(300);
    expect(estimateDataUrlBytes(makeBase64DataUrl('image/webp', 301))).toBe(301);
    expect(estimateDataUrlBytes(makeBase64DataUrl('image/png', 302))).toBe(302);
    expect(extractMimeFromDataUrl(url300)).toBe('image/jpeg');

    const svgUrl = `data:image/svg+xml;utf8,${encodeURIComponent('<svg></svg>')}`;
    expect(estimateDataUrlBytes(svgUrl)).toBe(11);
    expect(extractMimeFromDataUrl(svgUrl)).toBe('image/svg+xml');

    expect(formatBytes(0)).toBe('0 B');
    expect(formatBytes(512)).toBe('512 B');
    expect(formatBytes(1024 * 68.24)).toBe('68.2 KB');
    expect(formatBytes(1024 * 240)).toBe('240 KB');
    expect(formatBytes(1024 * 1024 * 2.4)).toBe('2.40 MB');

    expect(computeSavingsPercent(1000, 100)).toBe(90);
    expect(computeSavingsPercent(0, 100)).toBe(0);

    expect(formatMimeBadge('image/webp')).toBe('WEBP');
    expect(formatMimeBadge('image/jpeg')).toBe('JPEG');
    expect(formatMimeBadge('image/png')).toBe('PNG');
    expect(formatMimeBadge('image/svg+xml')).toBe('SVG');
  });

  it('detects alpha transparency cleanly from canvas ImageData', () => {
    const canvas = document.createElement('canvas');
    canvas.width = 4;
    canvas.height = 4;
    const opaqueBuffer = new Uint8ClampedArray(4 * 4 * 4).fill(255);
    const alphaBuffer = new Uint8ClampedArray(4 * 4 * 4).fill(255);
    alphaBuffer[4 * 4 + 3] = 120; // Interior pixel with alpha < 250

    let currentBuf = opaqueBuffer;
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(
      () =>
        ({
          getImageData: () => ({ data: currentBuf, width: 4, height: 4 }),
        }) as unknown as CanvasRenderingContext2D,
    );

    expect(canvasHasTransparency(canvas)).toBe(false);
    currentBuf = alphaBuffer;
    expect(canvasHasTransparency(canvas)).toBe(true);
  });

  it('picks compact WebP/JPEG when supported and falls back when WebP is unavailable', () => {
    const opaqueBuf = new Uint8ClampedArray(100 * 100 * 4).fill(255);
    let alphaMode = false;

    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(
      () =>
        ({
          getImageData: (_x: number, _y: number, w: number, h: number) => {
            const data = new Uint8ClampedArray(w * h * 4).fill(255);
            if (alphaMode) data[3] = 0;
            return { data, width: w, height: h };
          },
        }) as unknown as CanvasRenderingContext2D,
    );

    let webpEnabled = true;
    const toDataUrlSpy = vi
      .spyOn(HTMLCanvasElement.prototype, 'toDataURL')
      .mockImplementation((type?: string) => {
        if (type === 'image/webp' && webpEnabled) {
          return makeBase64DataUrl('image/webp', 120);
        }
        if (type === 'image/jpeg') {
          return makeBase64DataUrl('image/jpeg', 180);
        }
        return makeBase64DataUrl('image/png', 900);
      });

    const canvas = document.createElement('canvas');
    canvas.width = 100;
    canvas.height = 100;
    expect(opaqueBuf.length).toBe(40000);

    // WebP supported + opaque -> chooses smaller of WebP (120B) vs JPEG (180B)
    const opaqueWebp = encodeOptimizedCanvas(canvas, { quality: 0.82 });
    expect(opaqueWebp.mimeType).toBe('image/webp');
    expect(opaqueWebp.byteSize).toBe(120);
    expect(opaqueWebp.hasAlpha).toBe(false);

    // WebP supported + transparent + small -> chooses WebP (120B) over PNG (900B)
    alphaMode = true;
    const alphaWebp = encodeOptimizedCanvas(canvas, { quality: 0.82 });
    expect(alphaWebp.mimeType).toBe('image/webp');
    expect(alphaWebp.hasAlpha).toBe(true);

    // WebP unsupported -> opaque uses JPEG, transparent uses PNG
    resetWebpSupportCacheForTest();
    webpEnabled = false;
    alphaMode = false;
    const opaqueJpg = encodeOptimizedCanvas(canvas, { quality: 0.82 });
    expect(opaqueJpg.mimeType).toBe('image/jpeg');
    expect(opaqueJpg.byteSize).toBe(180);

    alphaMode = true;
    const alphaPng = encodeOptimizedCanvas(canvas, { quality: 0.82 });
    expect(alphaPng.mimeType).toBe('image/png');
    expect(alphaPng.byteSize).toBe(900);

    expect(toDataUrlSpy).toHaveBeenCalled();
  });

  it('scales cropped images per preset, swaps dims on 90/270 rotation, clips freehand with alpha, and avoids upscaling', () => {
    const drawImageCalls: Array<{ w: number; h: number }> = [];
    const createdWidths: number[] = [];

    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(function (
      this: HTMLCanvasElement,
    ) {
      createdWidths.push(this.width);
      return {
        save: vi.fn(),
        restore: vi.fn(),
        beginPath: vi.fn(),
        moveTo: vi.fn(),
        lineTo: vi.fn(),
        closePath: vi.fn(),
        clip: vi.fn(),
        translate: vi.fn(),
        rotate: vi.fn(),
        drawImage: (_img: unknown, _x: number, _y: number, w: number, h: number) => {
          drawImageCalls.push({ w, h });
        },
        getImageData: (_x: number, _y: number, w: number, h: number) => ({
          data: new Uint8ClampedArray(w * h * 4).fill(255),
          width: w,
          height: h,
        }),
      } as unknown as CanvasRenderingContext2D;
    });

    vi.spyOn(HTMLCanvasElement.prototype, 'toDataURL').mockImplementation((type?: string) => {
      if (type === 'image/webp') return makeBase64DataUrl('image/webp', 210);
      if (type === 'image/jpeg') return makeBase64DataUrl('image/jpeg', 260);
      return makeBase64DataUrl('image/png', 800);
    });

    const largeImg = { naturalWidth: 2400, naturalHeight: 1600 } as HTMLImageElement;

    const savingRes = renderAndOptimizeCrop(largeImg, {
      cropMode: 'rect',
      rectBox: { x: 0, y: 0, w: 1, h: 1 },
      freePoly: [],
      rotation: 0,
      preset: 'saving',
    });
    expect(savingRes?.width).toBe(800);
    expect(savingRes?.height).toBe(533);

    const stdRotated = renderAndOptimizeCrop(largeImg, {
      cropMode: 'rect',
      rectBox: { x: 0, y: 0, w: 1, h: 1 },
      freePoly: [],
      rotation: 90,
      preset: 'standard',
    });
    expect(stdRotated?.width).toBe(800);
    expect(stdRotated?.height).toBe(1200);

    const highRes = renderAndOptimizeCrop(largeImg, {
      cropMode: 'rect',
      rectBox: { x: 0, y: 0, w: 1, h: 1 },
      freePoly: [],
      rotation: 0,
      preset: 'high',
    });
    expect(highRes?.width).toBe(1800);
    expect(highRes?.height).toBe(1200);

    const freeRes = renderAndOptimizeCrop(largeImg, {
      cropMode: 'freehand',
      rectBox: { x: 0, y: 0, w: 1, h: 1 },
      freePoly: [
        { x: 0.25, y: 0.25 },
        { x: 0.75, y: 0.25 },
        { x: 0.5, y: 0.75 },
      ],
      rotation: 0,
      preset: 'standard',
    });
    expect(freeRes?.hasAlpha).toBe(true);
    expect(freeRes?.width).toBe(1200);
    expect(freeRes?.height).toBe(800);

    // Small image must NOT upscale beyond natural resolution
    const smallImg = { naturalWidth: 400, naturalHeight: 300 } as HTMLImageElement;
    const noUpscale = renderAndOptimizeCrop(smallImg, {
      cropMode: 'rect',
      rectBox: { x: 0, y: 0, w: 1, h: 1 },
      freePoly: [],
      rotation: 0,
      preset: 'high',
    });
    expect(noUpscale?.width).toBe(400);
    expect(noUpscale?.height).toBe(300);
    expect(drawImageCalls.length).toBe(5);
  });

  it('열 수 없는 SVG는 스티커로 만들지 않는다', async () => {
    vi.stubGlobal(
      'Image',
      class {
        onerror: (() => void) | null = null;
        set src(_v: string) {
          queueMicrotask(() => this.onerror?.());
        }
      },
    );
    await expect(optimizeStickerFile(new File(['<svg><g>'], 'broken.svg', { type: 'image/svg+xml' }))).rejects.toThrow();
    vi.unstubAllGlobals();
  });

  it('optimizes large raster stickers <= 512px and passes small SVG stickers through unmodified', async () => {
    const svgText = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 120 60"><rect width="120" height="60"/></svg>';
    const svgFile = new File([svgText], 'badge.svg', { type: 'image/svg+xml' });

    const OrigImage = globalThis.Image;
    class MockImage {
      naturalWidth = 120;
      naturalHeight = 60;
      onload: (() => void) | null = null;
      onerror: (() => void) | null = null;
      private _src = '';
      set src(val: string) {
        this._src = val;
        if (val.startsWith('blob:')) {
          this.naturalWidth = 1600;
          this.naturalHeight = 800;
        }
        queueMicrotask(() => this.onload?.());
      }
      get src() {
        return this._src;
      }
    }
    vi.stubGlobal('Image', MockImage as unknown as typeof Image);
    vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:mock-sticker');
    vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {});

    try {
      const svgOut = await optimizeStickerFile(svgFile);
      expect(svgOut.mimeType).toBe('image/svg+xml');
      expect(svgOut.dataUrl.startsWith('data:image/svg+xml')).toBe(true);
      expect(svgOut.aspectRatio).toBeCloseTo(2, 2);

      vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(
        () =>
          ({
            drawImage: vi.fn(),
            getImageData: (_x: number, _y: number, w: number, h: number) => {
              const d = new Uint8ClampedArray(w * h * 4).fill(255);
              d[3] = 0;
              return { data: d, width: w, height: h };
            },
          }) as unknown as CanvasRenderingContext2D,
      );
      vi.spyOn(HTMLCanvasElement.prototype, 'toDataURL').mockImplementation((type?: string) => {
        if (type === 'image/webp') return makeBase64DataUrl('image/webp', 350);
        return makeBase64DataUrl('image/png', 950);
      });

      const bigPngBytes = new Uint8Array(6000).fill(7);
      const rasterFile = new File([bigPngBytes], 'big_sticker.png', { type: 'image/png' });
      const rasterOut = await optimizeStickerFile(rasterFile);
      expect(rasterOut.width).toBe(512);
      expect(rasterOut.height).toBe(256);
      expect(rasterOut.aspectRatio).toBeCloseTo(2, 2);
      expect(rasterOut.optimizedBytes).toBe(350);
      expect(rasterOut.mimeType).toBe('image/webp');
    } finally {
      vi.stubGlobal('Image', OrigImage);
    }
  });

  it('normalizes imageQualityPreset safely in loadAppSettings', async () => {
    const getSpy = vi.spyOn(db.settings, 'get');

    getSpy.mockResolvedValueOnce(undefined);
    expect((await loadAppSettings()).imageQualityPreset).toBe('standard');

    getSpy.mockResolvedValueOnce({
      key: 'app_settings_v1',
      value: { imageQualityPreset: 'unknown_value' },
    });
    expect((await loadAppSettings()).imageQualityPreset).toBe('standard');

    getSpy.mockResolvedValueOnce({
      key: 'app_settings_v1',
      value: { imageQualityPreset: 'saving' },
    });
    expect((await loadAppSettings()).imageQualityPreset).toBe('saving');

    getSpy.mockResolvedValueOnce({
      key: 'app_settings_v1',
      value: { imageQualityPreset: 'high' },
    });
    expect((await loadAppSettings()).imageQualityPreset).toBe('high');
  });

  it('fits normalized boxes preserving content aspect across landscape and portrait pages', () => {
    const pages = [
      { name: 'Landscape 4:3', w: 1024, h: 768 },
      { name: 'Portrait A4', w: 595.28, h: 841.89 },
    ];
    const contents = [
      { name: '3:2 landscape', aspect: 1.5 },
      { name: '1:1 square', aspect: 1.0 },
      { name: '9:19.5 tall screenshot', aspect: 9 / 19.5 },
      { name: '4:1 banner', aspect: 4.0 },
    ];

    for (const pg of pages) {
      const pageAspect = pg.w / pg.h;
      for (const c of contents) {
        const box = computeFittedNormalizedBox({
          contentAspect: c.aspect,
          pageAspect,
          targetW: 0.36,
          maxW: 0.52,
          maxH: 0.62,
          minW: 0.06,
          minH: 0.06,
        });
        expect(box.w).toBeLessThanOrEqual(0.52 + 1e-6);
        expect(box.h).toBeLessThanOrEqual(0.62 + 1e-6);
        const renderedAspect = (box.w * pg.w) / (box.h * pg.h);
        expect(renderedAspect).toBeCloseTo(c.aspect, 3);
      }
    }
  });

  it('extracts clipboard image files from items, files, html img data URL, and plain data URL while ignoring plain text', async () => {
    const pngFile = new File([new Uint8Array([1, 2, 3])], 'clip.png', { type: 'image/png' });
    const dtItems = {
      items: [
        { kind: 'string', type: 'text/plain', getAsFile: () => null },
        { kind: 'file', type: 'image/png', getAsFile: () => pngFile },
      ],
      files: [],
    } as unknown as DataTransfer;
    expect(extractClipboardImageFile(dtItems)).toBe(pngFile);

    const jpgFile = new File([new Uint8Array([4, 5, 6])], 'photo.jpg', { type: 'image/jpeg' });
    const dtFilesOnly = {
      items: [],
      files: [jpgFile],
    } as unknown as DataTransfer;
    expect(extractClipboardImageFile(dtFilesOnly)).toBe(jpgFile);

    const b64Png = makeBase64DataUrl('image/png', 12);
    const dtHtml = {
      items: [],
      files: [],
      getData: (type: string) =>
        type === 'text/html' ? `<div><img src="${b64Png}" alt="copied" /></div>` : '',
    } as unknown as DataTransfer;
    const fromHtml = extractClipboardImageFile(dtHtml);
    expect(fromHtml).not.toBeNull();
    expect(fromHtml?.type).toBe('image/png');
    expect(fromHtml?.size).toBe(12);

    const b64Jpg = makeBase64DataUrl('image/jpeg', 10);
    const dtPlainDataUrl = {
      items: [],
      files: [],
      getData: (type: string) => (type === 'text/plain' ? b64Jpg : ''),
    } as unknown as DataTransfer;
    const fromPlain = extractClipboardImageFile(dtPlainDataUrl);
    expect(fromPlain).not.toBeNull();
    expect(fromPlain?.type).toBe('image/jpeg');
    expect(fromPlain?.size).toBe(10);

    const dtPlainText = {
      items: [],
      files: [],
      getData: (type: string) => (type === 'text/plain' ? 'just normal clipboard text' : ''),
    } as unknown as DataTransfer;
    expect(extractClipboardImageFile(dtPlainText)).toBeNull();
  });

  it('recompressImageDataUrl downscales oversized images, skips tiny savings, and preserves small SVGs', async () => {
    const svgUrl = `data:image/svg+xml;utf8,${encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg"></svg>')}`;
    const svgRes = await recompressImageDataUrl(svgUrl, 'saving');
    expect(svgRes.changed).toBe(false);
    expect(svgRes.dataUrl).toBe(svgUrl);

    const OrigImage = globalThis.Image;
    let mockW = 2400;
    let mockH = 1600;
    class MockImage {
      naturalWidth = mockW;
      naturalHeight = mockH;
      onload: (() => void) | null = null;
      onerror: (() => void) | null = null;
      set src(_val: string) {
        queueMicrotask(() => this.onload?.());
      }
    }
    vi.stubGlobal('Image', MockImage as unknown as typeof Image);
    try {
      vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(
        () =>
          ({
            drawImage: vi.fn(),
            getImageData: (_x: number, _y: number, w: number, h: number) => ({
              data: new Uint8ClampedArray(w * h * 4).fill(255),
              width: w,
              height: h,
            }),
          }) as unknown as CanvasRenderingContext2D,
      );

      let encodedBytes = 1200;
      vi.spyOn(HTMLCanvasElement.prototype, 'toDataURL').mockImplementation((type?: string) => {
        if (type === 'image/webp') return makeBase64DataUrl('image/webp', encodedBytes);
        if (type === 'image/jpeg') return makeBase64DataUrl('image/jpeg', encodedBytes + 400);
        return makeBase64DataUrl('image/png', encodedBytes + 900);
      });

      const bigUrl = makeBase64DataUrl('image/png', 10_000);
      const shrunk = await recompressImageDataUrl(bigUrl, 'saving');
      expect(shrunk.changed).toBe(true);
      expect(shrunk.width).toBe(800);
      expect(shrunk.height).toBe(533);
      expect(shrunk.optimizedBytes).toBe(1200);

      // Not downscaled and savings below 5%/1KB threshold -> skipped to avoid repeat quality loss
      mockW = 600;
      mockH = 400;
      encodedBytes = 9700;
      const skipped = await recompressImageDataUrl(bigUrl, 'standard');
      expect(skipped.changed).toBe(false);
      expect(skipped.dataUrl).toBe(bigUrl);
    } finally {
      vi.stubGlobal('Image', OrigImage);
    }
  });
});
