import 'fake-indexeddb/auto';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { ElementsOverlay } from '../components/editor/ElementsOverlay.tsx';
import { buildStrokeOutline } from '../engine/inkRenderer.ts';
import { renderPaperTemplateToCanvas } from '../engine/paperTemplates.ts';
import { useAppStore } from '../store/useAppStore.ts';
import type { NotebookMeta, PageElement, PenKind } from '../types/schema.ts';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const box = { x: 0.1, y: 0.1, w: 0.4, h: 0.2, rotation: 0 };
const text = {
  ...box, kind: 'text' as const, mode: 'text' as const, text: '오늘 한 일', checklist: [], fontFamily: 'sans' as const, fontSize: 18,
  color: '#111', backgroundColor: 'transparent', bold: false, italic: false, align: 'left' as const,
};
const ELEMENTS: PageElement[] = [
  { ...box, id: 'today', kind: 'tracker', trackerType: 'today', dateKey: '2027-01-05' },
  { ...box, id: 'week', kind: 'tracker', trackerType: 'habit-week', dateKey: '2027-01-05' },
  { ...box, id: 'habits', kind: 'tracker', trackerType: 'habit-month', month: '2027-01' },
  { ...box, id: 'moods', kind: 'tracker', trackerType: 'mood-month', month: '2027-01' },
  { ...text, id: 'text' },
  { ...text, id: 'list', mode: 'checklist', checklist: [{ id: 'c', text: '우유', checked: true }] },
  { ...box, id: 'tape', kind: 'tape', color: '#fda4af', pattern: 'solid', revealed: false },
  { ...box, id: 'waiting', kind: 'image', dataUrl: '', assetId: 'as_1' },
];
const notebook = {
  id: 'nb', title: '노트', pages: [{ pageId: 'pg' }],
  tracker: { habits: ['물', '독서', '운동'].map((name, order) => ({ id: `h${order}`, name, order, color: '#2563eb', updatedAt: 1 })), entries: {} },
} as unknown as NotebookMeta;

let host: HTMLDivElement;
let root: Root;
beforeEach(() => {
  host = document.body.appendChild(document.createElement('div'));
  root = createRoot(host);
  useAppStore.setState({ notebooks: [notebook], activeNotebookId: 'nb' });
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
});

function showAt(width: number) {
  const noop = () => undefined;
  act(() =>
    root.render(
      <ElementsOverlay
        pageId="pg" cssWidth={width} cssHeight={width * 1.4} elements={ELEMENTS} activeTool="hand" readOnlyMode={false}
        editingTextId={null} selectedElementId={null} onSelectElement={noop} onStartEditText={noop} onStopEditText={noop}
        onUpdateElement={noop} onDeleteElement={noop} onToggleTapeReveal={noop} onRecropImage={noop} onDuplicateElement={noop}
      />,
    ),
  );
  return Object.fromEntries(
    ELEMENTS.map(({ id }) => {
      const content = host.querySelector<HTMLElement>(`[data-element-id="${id}"] > .page-scaled`);
      const scale = Number(content?.style.transform.match(/scale\(([\d.]+)\)/)?.[1]);
      content?.style.removeProperty('transform');
      return [id, { scale, html: content?.outerHTML }];
    }),
  );
}

describe('페이지 위의 것은 확대해도 페이지와 같은 비율이다', () => {
  it('습관·기분 블록, 글상자, 체크리스트, 테이프 표시, 대기 안내는 배치가 그대로고 배율만 바뀐다', () => {
    const small = showAt(250);
    const large = showAt(1500);
    for (const { id } of ELEMENTS) {
      expect(small[id].html, id).toBeTruthy();
      expect(large[id].html, id).toBe(small[id].html);
      expect([small[id].scale, large[id].scale], id).toEqual([0.25, 1.5]);
    }
  });

  it.each<PenKind>(['fountain', 'brush', 'ballpoint', 'highlighter'])('%s 획의 모양이 같다', (tool) => {
    const points = Array.from({ length: 20 }, (_, i) => ({ x: 0.1 + i * 0.01, y: 0.2 + Math.sin(i / 3) * 0.02, p: 0.5, t: i * 8 }));
    const shape = (w: number) => buildStrokeOutline({ tool, size: 6, points }, w, w * 1.4).map(([x, y]) => [x / w, y / w]);
    const [small, large] = [shape(300), shape(1800)];
    expect(small).toHaveLength(large.length);
    // 0.1 of 1000 page units: the library itself keeps a point at least 0.01px wide
    small.forEach((p, i) => expect(Math.hypot(p[0] - large[i][0], p[1] - large[i][1])).toBeLessThan(1e-4));
  });

  it.each(['lined', 'grid', 'dot', 'cornell'] as const)('%s 속지의 선 굵기가 같다', (template) => {
    const thickness = (w: number, legible?: boolean) => {
      const seen = new Set<number>();
      const ctx = new Proxy({} as Record<string, unknown>, {
        get: (_t, prop) => (...args: number[]) => void (prop === 'arc' && seen.add(args[2])),
        set: (_t, prop, v) => (prop === 'lineWidth' && seen.add(v as number), true),
      }) as unknown as CanvasRenderingContext2D;
      renderPaperTemplateToCanvas(ctx, template, w, w * 1.4, undefined, legible);
      return [...seen];
    };
    const [small, large] = [thickness(250), thickness(1500)];
    expect(small.length).toBeGreaterThan(0);
    small.forEach((v, i) => expect(v / 250).toBeCloseTo(large[i] / 1500, 8));
    // Small previews keep lines that can be seen
    expect(Math.min(...thickness(120, true))).toBeGreaterThanOrEqual(0.5);
  });
});
