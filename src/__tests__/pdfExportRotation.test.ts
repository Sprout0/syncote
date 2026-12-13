import { PDFDocument, PDFPage } from 'pdf-lib';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  exportNotebookToPdf,
  getSvgOriginAndRotation,
  mapDisplayedPointToPdf,
  placeRotatedBoxInPdf,
  type PdfPageFrame,
} from '../engine/pdfExport.ts';
import { SYNCOTE_SCHEMA_VERSION, type NotebookMeta, type PageData } from '../types/schema.ts';

const BOX = { x: 12, y: 30, width: 600, height: 800 }; // crop box NOT at the origin on purpose

function frameFor(rotation: number): PdfPageFrame {
  const swapped = rotation === 90 || rotation === 270;
  return {
    widthPt: swapped ? BOX.height : BOX.width,
    heightPt: swapped ? BOX.width : BOX.height,
    box: BOX,
    rotation,
  };
}

/** What pdf-lib's drawSvgPath does with {x, y, rotate}: translate → rotate (CCW) → flip y */
function strokeTransform(frame: PdfPageFrame, u: number, v: number) {
  const o = getSvgOriginAndRotation(frame.box, frame.rotation);
  const rad = (o.rotate.angle * Math.PI) / 180;
  const px = u;
  const py = -v;
  return {
    x: o.x + px * Math.cos(rad) - py * Math.sin(rad),
    y: o.y + px * Math.sin(rad) + py * Math.cos(rad),
  };
}

/** Inverse of mapDisplayedPointToPdf, i.e. how a viewer shows a /Rotate'd page */
function pdfToDisplayed(frame: PdfPageFrame, x: number, y: number) {
  const { box } = frame;
  switch (frame.rotation) {
    case 90:
      return { u: y - box.y, v: x - box.x };
    case 180:
      return { u: box.x + box.width - x, v: y - box.y };
    case 270:
      return { u: box.y + box.height - y, v: box.x + box.width - x };
    default:
      return { u: x - box.x, v: box.y + box.height - y };
  }
}

function sortPts(pts: { u: number; v: number }[]) {
  return pts
    .map((p) => ({ u: Math.round(p.u * 1000) / 1000, v: Math.round(p.v * 1000) / 1000 }))
    .sort((a, b) => a.u - b.u || a.v - b.v);
}

describe('pdfExport rotation-aware element placement', () => {
  afterEach(() => vi.restoreAllMocks());

  for (const rotation of [0, 90, 180, 270]) {
    it(`elements use exactly the same transform as handwriting at /Rotate ${rotation}`, () => {
      const frame = frameFor(rotation);
      for (const [u, v] of [
        [0, 0],
        [frame.widthPt, 0],
        [37, 250],
        [frame.widthPt, frame.heightPt],
      ]) {
        const a = mapDisplayedPointToPdf(frame, u, v);
        const b = strokeTransform(frame, u, v);
        expect(a.x).toBeCloseTo(b.x, 6);
        expect(a.y).toBeCloseTo(b.y, 6);
      }
    });

    for (const cssRot of [0, 30, -90]) {
      it(`rotated box (css ${cssRot}°) lands on the displayed rectangle at /Rotate ${rotation}`, () => {
        const frame = frameFor(rotation);
        const cu = 150;
        const cv = 220;
        const w = 120;
        const h = 60;
        const p = placeRotatedBoxInPdf(frame, cu, cv, w, h, cssRot);
        const rad = (p.rotateDeg * Math.PI) / 180;
        const wx = Math.cos(rad) * w;
        const wy = Math.sin(rad) * w;
        const hx = -Math.sin(rad) * h;
        const hy = Math.cos(rad) * h;
        const drawn = [
          { x: p.x, y: p.y },
          { x: p.x + wx, y: p.y + wy },
          { x: p.x + wx + hx, y: p.y + wy + hy },
          { x: p.x + hx, y: p.y + hy },
        ].map((c) => pdfToDisplayed(frame, c.x, c.y));

        // Expected: CSS rotate(cssRot deg) around the center in y-down screen space
        const r = (cssRot * Math.PI) / 180;
        const expected = [
          [-w / 2, -h / 2],
          [w / 2, -h / 2],
          [w / 2, h / 2],
          [-w / 2, h / 2],
        ].map(([dx, dy]) => ({
          u: cu + dx * Math.cos(r) - dy * Math.sin(r),
          v: cv + dx * Math.sin(r) + dy * Math.cos(r),
        }));
        expect(sortPts(drawn)).toEqual(sortPts(expected));
      });
    }
  }

  it('exports a rotated source PDF page with elements placed through the rotation frame', async () => {
    const src = await PDFDocument.create();
    src.addPage([400, 600]);
    const srcBytes = await src.save();

    const rects: { x: number; y: number; width?: number; height?: number; rotate?: number }[] = [];
    const orig = PDFPage.prototype.drawRectangle;
    vi.spyOn(PDFPage.prototype, 'drawRectangle').mockImplementation(function (this: PDFPage, o = {}) {
      rects.push({ x: o.x ?? 0, y: o.y ?? 0, width: o.width, height: o.height, rotate: o.rotate?.angle });
      return orig.call(this, o);
    });

    const notebook: NotebookMeta = {
      schemaVersion: SYNCOTE_SCHEMA_VERSION,
      id: 'nb_rot',
      title: 'rot',
      folderId: null,
      tags: [],
      favorite: false,
      isPrimaryDiary: false,
      coverColor: '#000000',
      viewMode: 'single',
      hasSourcePdf: true,
      pages: [
        { pageId: 'p1', sourceType: 'pdf', pdfPageNumber: 1, widthPt: 400, heightPt: 600, rotation: 90 },
      ],
      dateMap: {},
      createdAt: 1,
      updatedAt: 1,
    };
    const page: PageData = {
      schemaVersion: SYNCOTE_SCHEMA_VERSION,
      pageId: 'p1',
      notebookId: 'nb_rot',
      revision: 1,
      updatedAt: 1,
      strokes: [],
      // displayed page is 600 × 400 (landscape): tape at the displayed top-left corner
      elements: [
        { id: 't', kind: 'tape', x: 0, y: 0, w: 0.5, h: 0.1, rotation: 0, color: '#ff0000', pattern: 'solid', revealed: false },
      ],
    };
    const out = await exportNotebookToPdf(notebook, srcBytes, new Map([['p1', page]]));
    const doc = await PDFDocument.load(out);
    expect(doc.getPage(0).getRotation().angle).toBe(90);

    expect(rects).toHaveLength(1);
    // /Rotate 90: displayed top-left ↔ unrotated bottom-left; the 300×40 tape is drawn rotated
    // 90° CCW from anchor (40, 0) so it covers x∈[0,40], y∈[0,300] of the unrotated page
    expect(rects[0].rotate).toBe(90);
    expect(rects[0].x).toBeCloseTo(40, 4);
    expect(rects[0].y).toBeCloseTo(0, 4);
    expect(rects[0].width).toBeCloseTo(300, 4);
    expect(rects[0].height).toBeCloseTo(40, 4);
  });
});
