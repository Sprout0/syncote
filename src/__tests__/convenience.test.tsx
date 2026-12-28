import 'fake-indexeddb/auto';
import { FOLDER_COLORS } from '../db/defaults.ts';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { PageNumberJump } from '../components/editor/PageNumberJump.tsx';
import { LassoSelectionOverlay } from '../components/editor/LassoSelectionOverlay.tsx';
import { LibraryView } from '../components/library/LibraryView.tsx';
import { db } from '../db/storage.ts';
import { transformSelectedItems } from '../engine/lasso.ts';
import { flushPendingPageSaves, useAppStore } from '../store/useAppStore.ts';
import { placeSelectionBar } from '../engine/selectionBar.ts';
import { sortNotebooks } from '../utils/librarySort.ts';
import { SYNCOTE_SCHEMA_VERSION, type NotebookMeta, type Stroke } from '../types/schema.ts';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const stroke = (id: string, size = 4): Stroke => ({
  id,
  tool: 'ballpoint',
  color: '#000000',
  size,
  opacity: 1,
  points: [
    { x: 0.1, y: 0.1, p: 0.5, t: 0 },
    { x: 0.2, y: 0.2, p: 0.5, t: 9 },
  ],
  bbox: [0.1, 0.1, 0.2, 0.2],
});

const nb = (id: string, extra: Partial<NotebookMeta> = {}): NotebookMeta => ({
  schemaVersion: SYNCOTE_SCHEMA_VERSION,
  id,
  title: id,
  folderId: null,
  tags: [],
  favorite: false,
  isPrimaryDiary: false,
  coverColor: '#111111',
  viewMode: 'single',
  hasSourcePdf: false,
  pages: [],
  dateMap: {},
  createdAt: 1,
  updatedAt: 1,
  ...extra,
});

const S = () => useAppStore.getState();
let host: HTMLDivElement;
let root: Root;

beforeEach(async () => {
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
  await Promise.all([
    db.notebooks.clear(),
    db.pages.clear(),
    db.folders.clear(),
    db.syncQueue.clear(),
    db.syncMeta.clear(),
  ]);
  useAppStore.setState({
    notebooks: [],
    folders: [],
    openTabIds: [],
    activeNotebookId: null,
    currentPageId: null,
    pagesData: {},
    historyByPage: {},
    libraryFilter: 'all',
    selectedFolderId: null,
    selectedTag: null,
    searchQuery: '',
  });
});

afterEach(async () => {
  act(() => root.unmount());
  host.remove();
  await flushPendingPageSaves();
});

const type = (input: HTMLInputElement, value: string) => {
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
  act(() => {
    setter.call(input, value);
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
};
const press = (input: HTMLElement, key: string) =>
  act(() => {
    input.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true }));
  });
const click = (selector: string) =>
  act(() => host.querySelector<HTMLElement>(selector)!.click());

describe('page number jump', () => {
  const open = (onJump = vi.fn()) => {
    act(() => root.render(<PageNumberJump current={3} total={398} onJump={onJump} />));
    expect(host.querySelector('#hud-page-indicator')!.textContent).toBe('3 / 398');
    click('#hud-page-indicator');
    return { onJump, input: host.querySelector<HTMLInputElement>('#input-page-jump')! };
  };

  it('goes to the typed page on Enter', () => {
    const { onJump, input } = open();
    type(input, '120');
    press(input, 'Enter');
    expect(onJump).toHaveBeenCalledExactlyOnceWith(120);
    expect(host.querySelector('#input-page-jump')).toBeNull();
  });

  it('stays inside the notebook when the number is too big', () => {
    const { onJump, input } = open();
    type(input, '9999');
    press(input, 'Enter');
    expect(onJump).toHaveBeenCalledExactlyOnceWith(398);
  });

  it('does nothing for Escape or an empty number', () => {
    const { onJump, input } = open();
    type(input, '');
    press(input, 'Enter');
    click('#hud-page-indicator');
    press(host.querySelector<HTMLInputElement>('#input-page-jump')!, 'Escape');
    expect(onJump).not.toHaveBeenCalled();
  });
});

describe('lasso extras', () => {
  it('changes the thickness of the selected ink only, without moving it', () => {
    const res = transformSelectedItems([stroke('a', 4), stroke('b', 4)], [], new Set(['a']), new Set(), {
      strokeSizeFactor: 1.25,
    });
    expect(res.strokes.map((s) => s.size)).toEqual([5, 4]);
    expect(res.strokes[0].points[1].x).toBeCloseTo(0.2, 9);
    expect(res.strokes[0].points[1].y).toBeCloseTo(0.2, 9);
  });

  const renderOverlay = (props: Partial<Parameters<typeof LassoSelectionOverlay>[0]> = {}) => {
    const noop = () => {};
    act(() =>
      root.render(
        <LassoSelectionOverlay
          activePath={[]}
          selection={{ pageId: 'p', strokeIds: ['a'], elementIds: [], bbox: [0.1, 0.1, 0.2, 0.2] }}
          cssWidth={100}
          cssHeight={100}
          onTransformStart={noop}
          onTransformEnd={noop}
          onTranslate={noop}
          onScale={noop}
          onRotate={noop}
          onRecolor={noop}
          onCopy={noop}
          onCut={noop}
          onStrokeThickness={noop}
          onSaveAsSticker={noop}
          onDelete={noop}
          {...props}
        />,
      ),
    );
  };

  it('offers cut, thinner and thicker', () => {
    const onCut = vi.fn();
    const onStrokeThickness = vi.fn();
    renderOverlay({ onCut, onStrokeThickness });
    click('#btn-lasso-cut');
    click('#btn-lasso-thicker');
    click('#btn-lasso-thinner');
    expect(onCut).toHaveBeenCalledOnce();
    expect(onStrokeThickness.mock.calls[0][0]).toBeGreaterThan(1);
    // One step up and one step down cancel out
    expect(onStrokeThickness.mock.calls[0][0] * onStrokeThickness.mock.calls[1][0]).toBeCloseTo(1);
  });

  it('offers recent colours, and a custom colour once the picker closes', () => {
    const onRecolor = vi.fn();
    renderOverlay({ onRecolor, recentColors: ['#abcdef'] });
    click('#btn-lasso-recolor');
    const custom = host.querySelector<HTMLInputElement>('#input-lasso-custom-color')!;
    type(custom, '#123456');
    expect(onRecolor).not.toHaveBeenCalled();
    act(() => {
      custom.dispatchEvent(new Event('change', { bubbles: true }));
    });
    expect(onRecolor).toHaveBeenLastCalledWith('#123456');
    if (!host.querySelector('[aria-label="최근 색 #abcdef"]')) click('#btn-lasso-recolor');
    click('[aria-label="최근 색 #abcdef"]');
    expect(onRecolor).toHaveBeenLastCalledWith('#abcdef');
  });
});

describe('library', () => {
  const list = [
    nb('b', { title: '나 노트 10', createdAt: 3, updatedAt: 10 }),
    nb('a', { title: '가 노트', createdAt: 1, updatedAt: 20 }),
    nb('c', { title: '나 노트 2', createdAt: 2, updatedAt: 30 }),
  ];

  it('sorts by last change, name (numbers in order) or creation', () => {
    const ids = (by: Parameters<typeof sortNotebooks>[1]) => sortNotebooks(list, by).map((n) => n.id);
    expect(ids('recent')).toEqual(['c', 'a', 'b']);
    expect(ids('title')).toEqual(['a', 'c', 'b']);
    expect(ids('created')).toEqual(['b', 'c', 'a']);
  });

  it('shows the notebooks in the chosen order', () => {
    useAppStore.setState({ notebooks: list });
    act(() => root.render(<LibraryView />));
    const titles = () => [...host.querySelectorAll('.notebook-card')].map((c) => c.textContent);
    expect(titles()[0]).toContain('나 노트 2');
    const select = host.querySelector<HTMLSelectElement>('#select-library-sort')!;
    act(() => {
      select.value = 'title';
      select.dispatchEvent(new Event('change', { bubbles: true }));
    });
    expect(titles()[0]).toContain('가 노트');
    expect(S().settings.librarySort).toBe('title');
    act(() => S().setLibrarySort('recent'));
  });

  it('renames a folder in place, and keeps the name when it is left empty', async () => {
    await act(async () => S().addFolder('수업'));
    act(() => root.render(<LibraryView />));
    click('[aria-label="수업 폴더 이름·색 변경"]');
    const input = host.querySelector<HTMLInputElement>('.folder-rename-input')!;
    type(input, '2학기 수업');
    press(input, 'Enter');
    await vi.waitFor(async () => expect((await db.folders.toArray())[0].name).toBe('2학기 수업'));
    await vi.waitFor(() => expect(S().folders[0].name).toBe('2학기 수업'));

    await act(async () => S().editFolderName(S().folders[0].id, '   '));
    expect(S().folders[0].name).toBe('2학기 수업');
  });

  it("gives a folder a colour from the same editor; '기본' removes it", async () => {
    await act(async () => S().addFolder('여행'));
    await db.folders.toCollection().modify({ updatedAt: 1 });
    await db.syncQueue.clear();
    act(() => root.render(<LibraryView />));
    click('[aria-label="여행 폴더 이름·색 변경"]');
    expect(host.querySelectorAll('.folder-color-row button')).toHaveLength(9);
    click('[aria-label="폴더 색 파랑"]');
    const saved = async () => (await db.folders.toArray())[0];
    await vi.waitFor(async () => expect((await saved()).color).toBe(FOLDER_COLORS.find((c) => c.name === '파랑')!.hex));
    expect((await saved()).updatedAt).toBeGreaterThan(1);
    expect((await db.syncQueue.toArray()).map((q) => q.id)).toEqual(['index']);
    // Still editing, so the name can be typed too; the sidebar icon has the colour afterwards
    press(host.querySelector<HTMLInputElement>('.folder-rename-input')!, 'Escape');
    await vi.waitFor(() =>
      expect(host.querySelector('.sidebar-nav-item .lucide-folder[fill]:not([fill="none"])')).toBeTruthy(),
    );
    click('[aria-label="여행 폴더 이름·색 변경"]');
    click('[aria-label="폴더 색 기본"]');
    await vi.waitFor(async () => expect('color' in (await saved())).toBe(false));
    await vi.waitFor(() => expect(S().folders[0].color).toBeUndefined());
  });
});

describe('quick memo', () => {
  const memo = () => S().notebooks.find((n) => n.isQuickMemo && !n.trashedAt)!;

  it('makes the memo notebook once, then adds one page per memo', async () => {
    await S().openQuickMemo();
    const first = S().currentPageId!;
    expect(memo().title).toBe('빠른 메모');
    expect(memo().pages).toMatchObject([{ pageId: first, template: 'lined', widthPt: 595.28 }]);
    S().commitNewStroke(first, stroke('s1'));
    S().closeEditor();

    await S().openQuickMemo();
    expect(S().notebooks).toHaveLength(1);
    expect(memo().pages.map((p) => p.pageId)).toEqual([first, S().currentPageId]);
    expect(S().currentPageId).not.toBe(first);
  });

  it('removes the new page again when nothing was written on it', async () => {
    await S().openQuickMemo();
    const first = S().currentPageId!;
    S().commitNewStroke(first, stroke('s1'));
    S().closeEditor();
    await S().openQuickMemo();
    S().closeEditor();
    await vi.waitFor(() => expect(memo().pages.map((p) => p.pageId)).toEqual([first]));
    // Opening right after closing must not land on the page being removed
    await S().openQuickMemo();
    S().closeEditor();
    await S().openQuickMemo();
    expect(memo().pages.map((p) => p.pageId)).toEqual([first, S().currentPageId]);
    expect((await db.notebooks.get(memo().id))!.pages).toHaveLength(2);
  });

  it('uses a page left blank last time instead of adding another', async () => {
    await S().openQuickMemo();
    const first = S().currentPageId;
    S().closeEditor();
    await S().openQuickMemo();
    expect(memo().pages.map((p) => p.pageId)).toEqual([first]);
  });

  it('starts a new memo notebook when the old one is in the trash', async () => {
    await S().openQuickMemo();
    const old = memo().id;
    await S().trashNotebook(old);
    await S().openQuickMemo();
    expect(memo().id).not.toBe(old);
    expect(S().activeNotebookId).toBe(memo().id);
  });
});

describe('lasso toolbar position', () => {
  const page = { width: 460, height: 650 };
  const bar = { width: 420, height: 34 };
  const inside = (p: { left: number; top: number }) =>
    p.left >= 0 && p.left + bar.width <= page.width && p.top >= 0 && p.top + bar.height <= page.height;

  it('sits above the selection, moved left so its last buttons stay on the page', () => {
    const p = placeSelectionBar({ left: 80, top: 150, right: 230, bottom: 170 }, bar, page);
    expect(p.top + bar.height).toBeLessThan(150);
    expect(inside(p)).toBe(true);
  });

  it('goes below a selection at the top, and stays on the page for a full-page selection', () => {
    const below = placeSelectionBar({ left: 0, top: 10, right: 100, bottom: 60 }, bar, page);
    expect(below.top).toBeGreaterThan(60);
    expect(inside(placeSelectionBar({ left: 0, top: 0, right: 460, bottom: 650 }, bar, page))).toBe(true);
  });
});
