import 'fake-indexeddb/auto';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../engine/inkRenderer.ts', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../engine/inkRenderer.ts')>();
  return {
    ...actual,
    renderStrokeToCanvas: vi.fn((ctx: { __log?: string[] }, stroke: { id: string }) => {
      ctx.__log?.push(`stroke:${stroke.id}`);
    }),
  };
});

import { useAppStore } from '../store/useAppStore.ts';
import { PageDrawer } from '../components/editor/PageDrawer.tsx';
import { PageThumbnailGrid, THUMB_LONG_PRESS_MS } from '../components/editor/PageThumbnailGrid.tsx';
import {
  drawPageContent,
  getCachedThumbnail,
  requestThumbnail,
  resetThumbnailCacheForTests,
  subscribeThumbnails,
  thumbnailKey,
  thumbnailSize,
} from '../engine/pageThumbnail.ts';
import {
  SYNCOTE_SCHEMA_VERSION,
  type MaskingTapeElement,
  type NotebookMeta,
  type PageData,
  type PageRef,
  type Stroke,
} from '../types/schema.ts';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const page = (pageId: string, patch: Partial<PageRef> = {}): PageRef => ({
  pageId,
  sourceType: 'template',
  template: 'lined',
  widthPt: 600,
  heightPt: 800,
  rotation: 0,
  ...patch,
});

const stroke = (id: string): Stroke => ({
  id,
  tool: 'ballpoint',
  color: '#000',
  size: 2,
  opacity: 1,
  points: [{ x: 0.1, y: 0.1, p: 0.5, t: 0 }],
  bbox: [0.1, 0.1, 0.1, 0.1],
});

const tape = (id: string, color: string, belowInk = false): MaskingTapeElement => ({
  id,
  kind: 'tape',
  x: 0.1,
  y: 0.1,
  w: 0.2,
  h: 0.05,
  rotation: 0,
  color,
  pattern: 'solid',
  revealed: false,
  belowInk,
});

const data = (pageId: string, strokes: Stroke[], elements: PageData['elements'] = []): PageData => ({
  schemaVersion: SYNCOTE_SCHEMA_VERSION,
  pageId,
  notebookId: 'nb',
  revision: 1,
  updatedAt: 1,
  strokes,
  elements,
});

/** Minimal 2D context that records what gets painted */
function recordingContext(): CanvasRenderingContext2D & { __log: string[] } {
  const log: string[] = [];
  const state: Record<string, unknown> = { __log: log };
  return new Proxy(state, {
    get(target, prop: string) {
      if (prop in target) return target[prop];
      if (prop === 'fillRect') return () => log.push(`fill:${String(target.fillStyle)}`);
      return () => undefined;
    },
    set(target, prop: string, value) {
      target[prop] = value;
      return true;
    },
  }) as unknown as CanvasRenderingContext2D & { __log: string[] };
}

const noDoc = () => null;

describe('thumbnail rendering', () => {
  it('paints below-ink elements, then ink, then above-ink elements; skips link areas', async () => {
    const ctx = recordingContext();
    await drawPageContent(
      ctx,
      data('p', [stroke('s1')], [
        tape('top', '#ff0000'),
        tape('under', '#0000ff', true),
        { id: 'lnk', kind: 'link', x: 0, y: 0, w: 0.5, h: 0.5, rotation: 0, linkPageId: 'x' },
      ]),
      200,
      266,
    );
    expect(ctx.__log).toEqual(['fill:#0000ff', 'stroke:s1', 'fill:#ff0000']);
  });

  it('size follows page rotation; key follows content', () => {
    expect(thumbnailSize(page('a'), 120)).toEqual({ w: 120, h: 160 });
    expect(thumbnailSize(page('a', { rotation: 90 }), 120)).toEqual({ w: 120, h: 90 });
    const k1 = thumbnailKey(page('a'), data('a', [stroke('s1')]), false);
    const k2 = thumbnailKey(page('a'), data('a', [stroke('s1'), stroke('s2')]), false);
    const k3 = thumbnailKey(page('a', { template: 'grid' }), data('a', [stroke('s1')]), false);
    expect(new Set([k1, k2, k3]).size).toBe(3);
  });
});

describe('thumbnail cache and queue', () => {
  beforeEach(() => resetThumbnailCacheForTests());

  it('renders each page once per content, two at a time, and notifies', async () => {
    const resolvers: (() => void)[] = [];
    const renderer = vi.fn(
      (p: PageRef) =>
        new Promise<string | null>((resolve) => resolvers.push(() => resolve(`url:${p.pageId}`))),
    );
    const notified = vi.fn();
    const unsub = subscribeThumbnails(notified);
    const pages = ['a', 'b', 'c'].map((id) => page(id));
    for (const p of pages) requestThumbnail(p, undefined, null, renderer);
    requestThumbnail(pages[0], undefined, null, renderer); // duplicate
    expect(renderer).toHaveBeenCalledTimes(2);

    await act(async () => {
      resolvers[0]();
      await Promise.resolve();
      await new Promise((r) => setTimeout(r, 0));
    });
    expect(renderer).toHaveBeenCalledTimes(3);
    const key = thumbnailKey(pages[0], undefined, false);
    expect(getCachedThumbnail('a', key)).toEqual({ url: 'url:a', fresh: true });
    expect(notified).toHaveBeenCalled();

    // Same content again: served from cache
    requestThumbnail(pages[0], undefined, null, renderer);
    expect(renderer).toHaveBeenCalledTimes(3);
    // Changed content: old preview still shown (not fresh) until the new one is drawn
    expect(getCachedThumbnail('a', 'other-key')).toEqual({ url: 'url:a', fresh: false });
    unsub();
  });
});

describe('page preview grid', () => {
  let container: HTMLDivElement;
  let root: Root;
  const pages = ['p1', 'p2', 'p3', 'p4'].map((id) => page(id));
  const notebook = {
    schemaVersion: SYNCOTE_SCHEMA_VERSION,
    id: 'nb',
    title: 'grid',
    pages,
    dateMap: { '2026-03-05': 'p2' },
  } as unknown as NotebookMeta;

  beforeEach(() => {
    vi.useFakeTimers();
    resetThumbnailCacheForTests();
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
  });
  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    vi.useRealTimers();
  });

  const render = (onJump = vi.fn(), onMove = vi.fn()) => {
    act(() =>
      root.render(
        <PageThumbnailGrid
          notebook={notebook}
          docFor={noDoc}
          pagesData={{}}
          currentPageId="p1"
          onJumpToPageId={onJump}
          onMovePage={onMove}
        />,
      ),
    );
    return { onJump, onMove };
  };

  const cell = (i: number) =>
    container.querySelector<HTMLButtonElement>(`[data-grid-index="${i}"]`)!;
  const pointer = (el: Element, type: string, x: number, y: number) =>
    act(() => {
      el.dispatchEvent(
        new PointerEvent(type, { bubbles: true, clientX: x, clientY: y, pointerId: 7, button: 0 }),
      );
    });

  it('shows every page with number, date and current marker; a tap opens the page', () => {
    const { onJump, onMove } = render();
    expect(container.querySelectorAll('.thumb-cell')).toHaveLength(4);
    expect(cell(0).classList.contains('is-current')).toBe(true);
    expect(cell(1).textContent).toContain('03/05');
    pointer(cell(2), 'pointerdown', 10, 10);
    pointer(cell(2), 'pointerup', 10, 10);
    expect(onJump).toHaveBeenCalledWith('p3');
    expect(onMove).not.toHaveBeenCalled();
  });

  it('long-press then drag onto another page reorders', () => {
    const { onJump, onMove } = render();
    const original = document.elementFromPoint;
    document.elementFromPoint = () => cell(2);
    try {
      pointer(cell(0), 'pointerdown', 10, 10);
      act(() => {
        vi.advanceTimersByTime(THUMB_LONG_PRESS_MS + 10);
      });
      expect(container.querySelector('.thumb-drag-ghost')).not.toBeNull();
      expect(cell(0).classList.contains('is-drag-source')).toBe(true);
      pointer(cell(0), 'pointermove', 200, 120);
      expect(cell(2).classList.contains('is-drop-target')).toBe(true);
      expect(container.querySelector('.thumb-drag-badge')?.textContent).toBe('1 → 3');
      pointer(cell(0), 'pointerup', 200, 120);
    } finally {
      document.elementFromPoint = original;
    }
    expect(onMove).toHaveBeenCalledWith(0, 2);
    expect(onJump).not.toHaveBeenCalled();
    expect(container.querySelector('.thumb-drag-ghost')).toBeNull();
  });

  it('moving before the long-press is a scroll: no drag, no jump', () => {
    const { onJump, onMove } = render();
    pointer(cell(1), 'pointerdown', 10, 10);
    pointer(cell(1), 'pointermove', 10, 40);
    act(() => {
      vi.advanceTimersByTime(THUMB_LONG_PRESS_MS + 10);
    });
    pointer(cell(1), 'pointerup', 10, 40);
    expect(container.querySelector('.thumb-drag-ghost')).toBeNull();
    expect(onMove).not.toHaveBeenCalled();
    expect(onJump).not.toHaveBeenCalled();
  });

  it('closing the drawer mid-press leaves no timer behind', () => {
    render();
    pointer(cell(0), 'pointerdown', 10, 10);
    expect(vi.getTimerCount()).toBeGreaterThan(0);
    act(() => root.unmount());
    expect(vi.getTimerCount()).toBe(0);
    root = createRoot(container);
  });
});

describe('selecting several pages', () => {
  let container: HTMLDivElement;
  let root: Root;
  const nbOf = (id: string, pageIds: string[], extra: Partial<NotebookMeta> = {}) =>
    ({
      schemaVersion: SYNCOTE_SCHEMA_VERSION,
      id,
      title: id,
      folderId: null,
      pages: pageIds.map((pageId) => ({
        pageId, sourceType: 'template', template: 'lined', widthPt: 600, heightPt: 800, rotation: 0,
      })),
      dateMap: {},
      ...extra,
    }) as unknown as NotebookMeta;
  const mine = nbOf('내 노트', ['p1', 'p2', 'p3']);
  const other = nbOf('다른 노트', ['q1', 'q2']);
  const transfer = vi.fn(async (_p: unknown) => true);
  const remove = vi.fn(async (_ids: string[]) => undefined);
  const jump = vi.fn();
  const original = useAppStore.getState();

  const render = (notebook = mine) =>
    act(() =>
      root.render(
        <PageDrawer notebook={notebook} docFor={noDoc} outline={[]} onJumpToPageId={jump} onJumpToPdfPageNumber={vi.fn()} />,
      ),
    );
  const $ = <T extends HTMLElement = HTMLButtonElement>(selector: string) => container.querySelector<T>(selector)!;
  const click = (selector: string) => act(() => $(selector).click());
  const cell = (i: number) => $(`[data-grid-index="${i}"]`);
  const press = (i: number, holdMs = 0) => {
    const fire = (type: string) =>
      act(() => {
        cell(i).dispatchEvent(new PointerEvent(type, { bubbles: true, clientX: 10, clientY: 10, pointerId: 7, button: 0 }));
      });
    fire('pointerdown');
    if (holdMs) act(() => vi.advanceTimersByTime(holdMs));
    fire('pointerup');
  };
  const chosen = () => [0, 1, 2].filter((i) => cell(i)?.getAttribute('aria-pressed') === 'true');

  beforeEach(() => {
    vi.useFakeTimers();
    vi.clearAllMocks();
    resetThumbnailCacheForTests();
    useAppStore.setState({
      notebooks: [mine, other, nbOf('버린 노트', ['t1'], { trashedAt: 5 })],
      folders: [],
      activeNotebookId: mine.id,
      currentPageId: 'p1',
      pagesData: {},
      transferSelectedPages: transfer,
      deletePages: remove,
    });
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
    render();
    click('#btn-page-view-grid');
    click('#btn-select-pages');
  });
  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    vi.useRealTimers();
    useAppStore.setState({ transferSelectedPages: original.transferSelectedPages, deletePages: original.deletePages });
  });

  it('선택 중 누르면 이동하지 않고 체크된다', () => {
    press(1);
    press(2);
    expect(chosen()).toEqual([1, 2]);
    // The page on screen has the same outline as a chosen one: not shown while choosing
    expect(cell(0).classList.contains('is-current')).toBe(false);
    expect($('.page-select-count').textContent).toBe('2쪽 선택');
    press(1);
    expect(chosen()).toEqual([2]);
    expect(jump).not.toHaveBeenCalled();
    click('#btn-select-cancel');
    press(1);
    expect(jump).toHaveBeenCalledWith('p2');
  });

  it('선택 중에는 끌기가 시작되지 않는다', () => {
    press(0, THUMB_LONG_PRESS_MS + 10);
    expect(container.querySelector('.thumb-drag-ghost')).toBeNull();
    expect(chosen()).toEqual([0]);
  });

  it('키보드로도 고를 수 있다', () => {
    act(() => {
      cell(1).dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
    });
    expect(chosen()).toEqual([1]);
    expect(jump).not.toHaveBeenCalled();
  });

  it('전부 선택하면 이동·삭제가 꺼지고 복사는 켜져 있다', () => {
    const disabled = () => ['move', 'copy', 'delete'].filter((a) => $(`#btn-select-${a}`).disabled);
    expect(disabled()).toEqual(['move', 'copy', 'delete']);
    press(0);
    expect(disabled()).toEqual([]);
    click('#btn-select-all');
    expect(chosen()).toEqual([0, 1, 2]);
    expect(disabled()).toEqual(['move', 'delete']);
  });

  it('노트를 바꾸면 선택이 풀린다', () => {
    press(0);
    render(other);
    expect(container.querySelector('.page-select-count')).toBeNull();
    render(mine);
    expect(chosen()).toEqual([]);
  });

  it('삭제하면 고른 쪽을 한 번에 지우고 선택을 끝낸다', async () => {
    press(2);
    press(0);
    await act(async () => $('#btn-select-delete').click());
    expect(remove).toHaveBeenCalledWith(['p1', 'p3']);
    expect(container.querySelector('.page-select-count')).toBeNull();
  });

  it('노트와 위치를 골라 옮긴다 (휴지통 노트는 나오지 않는다)', async () => {
    press(0);
    press(1);
    click('#btn-select-move');
    const rows = () => [...container.querySelectorAll('.transfer-row')].map((r) => r.querySelector('.page-link-row-label')!.textContent);
    expect(rows()).toEqual(['내 노트', '다른 노트']);
    expect($('.transfer-row').textContent).toContain('이 노트');
    expect($('#btn-transfer-run').disabled).toBe(true);
    act(() => container.querySelectorAll<HTMLButtonElement>('.transfer-row')[1].click());
    click('#transfer-at-after');
    const input = $<HTMLInputElement>('#input-transfer-after');
    act(() => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, '1');
      input.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await act(async () => $('#btn-transfer-run').click());
    expect(transfer).toHaveBeenCalledWith({
      targetId: '다른 노트', pageIds: ['p1', 'p2'], position: { at: 'after', pageId: 'q1' }, mode: 'move',
    });
    expect(container.querySelector('#page-transfer')).toBeNull();
    expect(container.querySelector('.page-select-count')).toBeNull();
  });

  it('실패하면 창과 선택을 그대로 둔다', async () => {
    transfer.mockResolvedValueOnce(false);
    press(0);
    click('#btn-select-copy');
    act(() => container.querySelectorAll<HTMLButtonElement>('.transfer-row')[1].click());
    await act(async () => $('#btn-transfer-run').click());
    expect(transfer).toHaveBeenCalledWith({ targetId: '다른 노트', pageIds: ['p1'], position: { at: 'end' }, mode: 'copy' });
    expect(container.querySelector('#page-transfer')).not.toBeNull();
    expect(chosen()).toEqual([0]);
  });

  it('옮기는 동안에는 창이 닫히지 않는다', async () => {
    let finish = (_ok: boolean) => {};
    transfer.mockImplementationOnce(() => new Promise((r) => (finish = r)));
    press(0);
    click('#btn-select-move');
    act(() => container.querySelectorAll<HTMLButtonElement>('.transfer-row')[1].click());
    click('#btn-transfer-run');
    click('.modal-backdrop');
    click('#page-transfer [aria-label="닫기"]');
    act(() => {
      $('#page-transfer').dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    });
    expect(container.querySelector('#page-transfer')).not.toBeNull();
    await act(async () => finish(true));
    expect(container.querySelector('#page-transfer')).toBeNull();
  });

  it('트래커 블록이 있는 쪽은 다른 노트로 보내기 전에 기록이 따라가지 않는다고 알린다', () => {
    act(() =>
      useAppStore.setState({
        pagesData: { p1: { pageId: 'p1', strokes: [], elements: [{ id: 'k', kind: 'tracker', trackerType: 'today' }] } as unknown as PageData },
      }),
    );
    press(0);
    click('#btn-select-move');
    expect(container.querySelector('.transfer-note')).toBeNull();
    act(() => container.querySelectorAll<HTMLButtonElement>('.transfer-row')[1].click());
    expect($('.transfer-note').textContent).toContain('기록');
    act(() => container.querySelectorAll<HTMLButtonElement>('.transfer-row')[0].click());
    expect(container.querySelector('.transfer-note')).toBeNull();
  });
});

describe('library cover update', () => {
  it('saves the cover without undoing a newer in-memory change', async () => {
    const { db } = await import('../db/storage.ts');
    const { useAppStore } = await import('../store/useAppStore.ts');
    const nb = {
      schemaVersion: SYNCOTE_SCHEMA_VERSION,
      id: 'nb_cover',
      title: '저장된 제목',
      folderId: null,
      tags: [],
      favorite: false,
      isPrimaryDiary: false,
      coverColor: '#333333',
      viewMode: 'single',
      hasSourcePdf: false,
      pages: [],
      dateMap: {},
      createdAt: 1,
      updatedAt: 1,
    } as NotebookMeta;
    await db.notebooks.put(nb);
    // In memory a newer edit is already showing (its own save is still on the way)
    useAppStore.setState({ notebooks: [{ ...nb, title: '방금 바꾼 제목' }] });
    await useAppStore.getState().setNotebookThumbnail('nb_cover', 'data:image/jpeg;base64,AAAA');
    const mem = useAppStore.getState().notebooks[0];
    expect(mem.thumbnailDataUrl).toBe('data:image/jpeg;base64,AAAA');
    expect(mem.title).toBe('방금 바꾼 제목');
    expect((await db.notebooks.get('nb_cover'))?.thumbnailDataUrl).toBe('data:image/jpeg;base64,AAAA');
  });
});
