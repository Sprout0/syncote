import { describe, expect, it } from 'vitest';
import { computeStrokeBBox } from '../engine/inkRenderer.ts';
import {
  createVectorStickerFromStrokes,
  isPointInPolygon,
  selectItemsInLasso,
  transformSelectedItems,
} from '../engine/lasso.ts';
import { recognizeShape } from '../engine/shapeRecognition.ts';
import type { ImageElement, StickerElement, Stroke, StrokePoint, TextElement } from '../types/schema.ts';

function makeLinePoints(x0: number, y0: number, x1: number, y1: number, steps = 12): StrokePoint[] {
  const pts: StrokePoint[] = [];
  for (let i = 0; i <= steps; i += 1) {
    const t = i / steps;
    pts.push({
      x: x0 + (x1 - x0) * t,
      y: y0 + (y1 - y0) * t + (i % 2 === 0 ? 0.001 : -0.001),
      p: 0.5,
      t: i * 16,
    });
  }
  return pts;
}

describe('shapeRecognition & lasso', () => {
  it('recognizes straight lines and snaps horizontal angles cleanly', () => {
    const pts = makeLinePoints(0.1, 0.5, 0.8, 0.52);
    const res = recognizeShape(pts, 0.707);
    expect(res).not.toBeNull();
    expect(res?.kind).toBe('line');
    expect(res?.labelKo).toBe('직선');
    expect(Math.abs(res!.points[res!.points.length - 1].y - 0.5)).toBeLessThan(0.01);
  });

  it('recognizes circles on A4 aspect ratio without distortion', () => {
    const aspect = 0.707;
    const pts: StrokePoint[] = [];
    const r = 0.14;
    for (let i = 0; i <= 40; i += 1) {
      const a = (i / 40) * Math.PI * 2;
      pts.push({
        x: 0.5 + (Math.cos(a) * r) / aspect,
        y: 0.5 + Math.sin(a) * r,
        p: 0.5,
        t: i * 15,
      });
    }
    const res = recognizeShape(pts, aspect);
    expect(res).not.toBeNull();
    expect(res?.kind).toBe('circle');
  });

  it('recognizes rectangles from closed 4-corner loops', () => {
    const pts: StrokePoint[] = [
      ...makeLinePoints(0.2, 0.2, 0.6, 0.2, 6),
      ...makeLinePoints(0.6, 0.2, 0.6, 0.5, 6),
      ...makeLinePoints(0.6, 0.5, 0.2, 0.5, 6),
      ...makeLinePoints(0.2, 0.5, 0.2, 0.2, 6),
    ];
    const res = recognizeShape(pts, 1);
    expect(res).not.toBeNull();
    expect(res?.kind).toBe('rectangle');
  });

  it('recognizes arrows with shaft and arrowhead', () => {
    const pts: StrokePoint[] = [
      ...makeLinePoints(0.15, 0.5, 0.65, 0.5, 10),
      ...makeLinePoints(0.65, 0.5, 0.58, 0.46, 4),
      ...makeLinePoints(0.58, 0.46, 0.65, 0.5, 3),
      ...makeLinePoints(0.65, 0.5, 0.58, 0.54, 4),
    ];
    const res = recognizeShape(pts, 1);
    expect(res).not.toBeNull();
    expect(res?.kind).toBe('arrow');
  });

  it('selects strokes & elements inside lasso polygon, transforms them, and converts strokes to sticker', () => {
    const poly = [
      { x: 0.1, y: 0.1 },
      { x: 0.6, y: 0.1 },
      { x: 0.6, y: 0.6 },
      { x: 0.1, y: 0.6 },
    ];
    expect(isPointInPolygon(0.3, 0.3, poly)).toBe(true);
    expect(isPointInPolygon(0.8, 0.8, poly)).toBe(false);

    const pts = makeLinePoints(0.2, 0.2, 0.4, 0.4, 6);
    const strokeInside: Stroke = {
      id: 'stk_in',
      tool: 'fountain',
      color: '#1e293b',
      size: 4,
      opacity: 1,
      points: pts,
      bbox: computeStrokeBBox(pts, 4),
    };
    const strokeOut: Stroke = {
      id: 'stk_out',
      tool: 'fountain',
      color: '#1e293b',
      size: 4,
      opacity: 1,
      points: makeLinePoints(0.7, 0.7, 0.9, 0.9, 4),
      bbox: [0.68, 0.68, 0.92, 0.92],
    };
    const textEl: TextElement = {
      id: 'el_txt',
      kind: 'text',
      x: 0.2,
      y: 0.3,
      w: 0.2,
      h: 0.1,
      rotation: 0,
      mode: 'text',
      text: '메모',
      checklist: [],
      fontFamily: 'sans',
      fontSize: 16,
      color: '#1e293b',
      backgroundColor: 'transparent',
      bold: false,
      italic: false,
      align: 'left',
    };

    const picked = selectItemsInLasso(poly, [strokeInside, strokeOut], [textEl]);
    expect(picked.strokeIds).toEqual(['stk_in']);
    expect(picked.elementIds).toEqual(['el_txt']);

    const moved = transformSelectedItems(
      [strokeInside, strokeOut],
      [textEl],
      new Set(picked.strokeIds),
      new Set(picked.elementIds),
      { dx: 0.1, dy: 0.05, recolorHex: '#9f1239' },
    );
    expect(moved.strokes[0].color).toBe('#9f1239');
    expect(moved.strokes[0].points[0].x).toBeCloseTo(0.3, 4);
    expect(moved.strokes[1].points[0].x).toBeCloseTo(0.7, 4);
    expect((moved.elements[0] as TextElement).color).toBe('#9f1239');
    expect(moved.elements[0].x).toBeCloseTo(0.3, 4);

    const sticker = createVectorStickerFromStrokes([strokeInside], '내 별표', 0.707);
    expect(sticker).not.toBeNull();
    expect(sticker?.kind).toBe('strokes');
    expect(sticker?.strokes).toHaveLength(1);
    expect(sticker!.strokes![0].points[0].x).toBeGreaterThanOrEqual(0);
    expect(sticker!.strokes![0].points[0].x).toBeLessThanOrEqual(1);
  });

  it('scales image and sticker elements uniformly during lasso transform to avoid distortion', () => {
    const imgEl: ImageElement = {
      id: 'img_lasso',
      kind: 'image',
      x: 0.2,
      y: 0.2,
      w: 0.3,
      h: 0.4,
      rotation: 0,
      dataUrl: 'data:image/png;base64,AA==',
    };
    const stkEl: StickerElement = {
      id: 'stk_lasso',
      kind: 'sticker',
      x: 0.5,
      y: 0.5,
      w: 0.16,
      h: 0.12,
      rotation: 0,
      stickerKind: 'image',
      dataUrl: 'data:image/png;base64,AA==',
    };

    const res = transformSelectedItems(
      [],
      [imgEl, stkEl],
      new Set(),
      new Set(['img_lasso', 'stk_lasso']),
      { scaleX: 1.8, scaleY: 1.2, originX: 0.4, originY: 0.4 },
    );

    const outImg = res.elements[0] as ImageElement;
    const outStk = res.elements[1] as StickerElement;
    expect(outImg.w / outImg.h).toBeCloseTo(0.3 / 0.4, 4);
    expect(outStk.w / outStk.h).toBeCloseTo(0.16 / 0.12, 4);
  });
});
