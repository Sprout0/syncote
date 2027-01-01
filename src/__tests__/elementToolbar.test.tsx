import 'fake-indexeddb/auto';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { EditorToolbar } from '../components/editor/EditorToolbar.tsx';
import { ElementsOverlay } from '../components/editor/ElementsOverlay.tsx';
import { DEFAULT_SETTINGS } from '../db/defaults.ts';
import { placeSelectionBar, rotatedBounds, visiblePagePart } from '../engine/selectionBar.ts';
import { newTextSize, stepTextSize, textSizePx } from '../engine/textSize.ts';
import { useAppStore } from '../store/useAppStore.ts';
import type { NotebookMeta, PageElement } from '../types/schema.ts';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const S = () => useAppStore.getState();
const PNG = 'data:image/png;base64,iVBORw0KGgo=';
const photo = (extra = {}): PageElement => ({ id: 'a', kind: 'image', dataUrl: PNG, x: 0.6, y: 0.5, w: 0.3, h: 0.2, rotation: 0, ...extra });
const text = (extra = {}): PageElement => ({
  id: 't', kind: 'text', mode: 'text', text: '글', checklist: [], fontFamily: 'sans', fontSize: 18, color: '#111',
  backgroundColor: 'transparent', bold: false, italic: false, align: 'left', x: 0.6, y: 0.5, w: 0.3, h: 0.1, rotation: 0, ...extra,
});

let host: HTMLDivElement;
let root: Root;
beforeEach(() => {
  host = document.body.appendChild(document.createElement('div'));
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.restoreAllMocks();
});

const $ = <T extends HTMLElement = HTMLElement>(s: string) => host.querySelector<T>(s)!;
const click = (el: Element) => act(() => void el.dispatchEvent(new MouseEvent('click', { bubbles: true })));

function openPage(elements: PageElement[], state = {}) {
  act(() =>
    useAppStore.setState({
      activeNotebookId: 'nb', currentPageId: 'pg', activeTool: 'hand', readOnlyMode: false, historyByPage: {},
      selectedElementId: null, editingTextId: null,
      pagesData: {
        pg: { schemaVersion: 1, pageId: 'pg', notebookId: 'nb', revision: 1, updatedAt: 1, strokes: [], elements },
        other: { schemaVersion: 1, pageId: 'other', notebookId: 'nb', revision: 1, updatedAt: 1, strokes: [], elements: [] },
      },
      ...state,
    }),
  );
}
function Page({ width = 400 }: { width?: number }) {
  const s = useAppStore();
  const noop = () => undefined;
  return (
    <div className="page-frame">
      <ElementsOverlay
        pageId="pg" cssWidth={width} cssHeight={600} elements={s.pagesData.pg.elements ?? []} activeTool="hand" readOnlyMode={false}
        editingTextId={s.editingTextId} selectedElementId={s.selectedElementId} onSelectElement={s.setSelectedElementId}
        onStartEditText={s.setEditingTextId} onStopEditText={noop} onUpdateElement={s.updatePageElement}
        onDeleteElement={s.deletePageElement} onToggleTapeReveal={noop} onRecropImage={noop} onDuplicateElement={noop}
      />
    </div>
  );
}

describe('객체 도구줄 자리', () => {
  const page = { width: 460, height: 650 };
  const bar = { width: 420, height: 60 };

  it('화면에 보이는 부분 안에 놓는다', () => {
    // Page zoomed in: 100..900 of 1000 px are on screen, the top 300 px are scrolled away
    const visible = { left: 100, top: 300, right: 900, bottom: 800 };
    const at = placeSelectionBar({ left: 700, top: 320, right: 800, bottom: 400 }, bar, { width: 1000, height: 1400 }, { visible });
    expect(at.left + bar.width).toBeLessThanOrEqual(900);
    expect(at.top).toBeGreaterThanOrEqual(400);
    // The selection is below the visible part
    const far = placeSelectionBar({ left: 100, top: 1200, right: 200, bottom: 1300 }, bar, { width: 1000, height: 1400 }, { visible });
    expect(far.top + bar.height).toBeLessThanOrEqual(800);
  });

  it('회전 손잡이가 없으면 더 가까이 놓는다', () => {
    const box = { left: 10, top: 200, right: 100, bottom: 260 };
    expect(placeSelectionBar(box, bar, page, { gapAbove: 14 }).top).toBe(126);
    expect(placeSelectionBar(box, bar, page).top).toBe(106);
  });

  it('종이에서 화면에 보이는 부분을 구하고, 알 수 없으면 종이 전체로 본다', () => {
    const rect = (left: number, top: number, right: number, bottom: number) => ({ left, top, right, bottom });
    expect(visiblePagePart(rect(-50, 100, 950, 1500), rect(0, 80, 800, 700), 60)).toEqual(rect(50, 0, 850, 540));
    expect(visiblePagePart(rect(0, 0, 400, 600), rect(0, 0, 0, 0), 60)).toEqual(rect(0, 0, 400, 600));
  });

  it('돌린 사진은 돌아간 테두리를 기준으로 한다', () => {
    const b = rotatedBounds({ x: 100, y: 100, w: 200, h: 100 }, 90);
    expect([b.left, b.top, b.right, b.bottom].map(Math.round)).toEqual([150, 50, 250, 250]);
  });

  it.each([
    ['사진', photo({ rotation: 45 })],
    ['글상자', text()],
    ['잠긴 사진', photo({ locked: true, rotation: 45 })],
  ])('%s 도구줄은 종이 안에 놓이고 함께 돌아가지 않는다', (_name, el) => {
    vi.spyOn(HTMLElement.prototype, 'offsetWidth', 'get').mockReturnValue(300);
    vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockReturnValue(40);
    openPage([el], { selectedElementId: el.id });
    act(() => root.render(<Page />));
    const toolbar = $('.element-floating-bar');
    expect(toolbar.closest('.page-el-box')).toBeNull();
    const dock = toolbar.parentElement!;
    expect(parseFloat(dock.style.left) + 300).toBeLessThanOrEqual(400);
    expect(parseFloat(dock.style.left)).toBeGreaterThanOrEqual(0);
    // Using it does not press the object under it
    act(() => void toolbar.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true })));
    expect(S().selectedElementId).toBe(el.id);
  });
});

describe('회전 손잡이', () => {
  const below = (extra: object) => {
    openPage([photo(extra)], { selectedElementId: 'a' });
    act(() => root.render(<Page />));
    return $('.el-handle-rotate').classList.contains('is-below');
  };

  it('사진이 종이 맨 위에 붙어 있으면 아래쪽에 나온다', () => {
    expect(below({ y: 0 })).toBe(true);
    expect(below({ y: 0.5 })).toBe(false);
    // Upside down at the bottom of the page: its top points off the page
    expect(below({ y: 0.8, rotation: 180 })).toBe(true);
  });

  it('위아래가 모두 종이 밖이면 위쪽 그대로다', () => {
    expect(below({ y: 0, h: 1 })).toBe(false);
  });
});

describe('글자 크기', () => {
  it('종이 너비에 비례하고 화면에서 11px 아래로도 작아진다', () => {
    expect(textSizePx(18, 1000)).toBe(18);
    expect(textSizePx(18, 400)).toBeCloseTo(7.2);
    expect(textSizePx(5, 800)).toBe(4);
  });

  it('작은 크기에서는 1씩 바뀌고 5에서 48 사이에 머문다', () => {
    expect(stepTextSize(18, -1)).toBe(16);
    expect(stepTextSize(13, -1)).toBe(12);
    expect(stepTextSize(12, -1)).toBe(11);
    expect(stepTextSize(5, -1)).toBe(5);
    expect(stepTextSize(12, 1)).toBe(13);
    expect(stepTextSize(47, 1)).toBe(48);
  });

  it('새 글상자는 작은 화면에서도 처음에는 읽을 수 있는 크기다', () => {
    expect(newTextSize(18, 1000)).toBe(18);
    expect(textSizePx(newTextSize(18, 400), 400)).toBeGreaterThanOrEqual(11);
    expect(newTextSize(18, 100)).toBe(48);
    expect(newTextSize(18, 0)).toBe(18);
  });

  it('일정 글상자를 A-로 계속 줄이면 화면의 글자도 줄어든다', () => {
    openPage([text({ mode: 'checklist', checklist: [{ id: 'c', text: '회의', checked: false }], fontSize: 12 })], { selectedElementId: 't' });
    act(() => root.render(<Page width={800} />));
    const size = () => parseFloat($('.page-el-text > .page-scaled').style.fontSize);
    const icon = () => Number($('.el-checklist-toggle svg').getAttribute('width'));
    const [size0, icon0] = [size(), icon()];
    for (let i = 0; i < 5; i += 1) click($('[title="글자 작게"]'));
    expect(size()).toBe(7); // on a page 1000 wide
    expect(size()).toBeLessThan(size0);
    expect(icon()).toBeLessThan(icon0);
    expect($('.el-font-size').textContent).toBe('7');
    for (let i = 0; i < 5; i += 1) click($('[title="글자 작게"]'));
    expect($<HTMLButtonElement>('[title="글자 작게"]').disabled).toBe(true);
  });
});

describe('빈 글상자', () => {
  const ids = () => (S().pagesData.pg.elements ?? []).map((e) => e.id);
  const addEmpty = (extra = {}) => {
    openPage([]);
    S().addPageElement('pg', text({ text: '', ...extra }));
    S().setSelectedElementId('t');
    S().setEditingTextId('t');
  };

  it('아무것도 쓰지 않고 나가면 남지 않고, 되돌리기 단계도 남지 않는다', () => {
    addEmpty();
    S().setSelectedElementId(null);
    S().setEditingTextId(null);
    expect(ids()).toEqual([]);
    expect(S().historyByPage.pg.past).toHaveLength(0);
  });

  it('글꼴을 고르느라 입력만 멈춘 동안에는 남아 있다', () => {
    addEmpty();
    S().setEditingTextId(null);
    expect(ids()).toEqual(['t']);
  });

  it('다른 쪽으로 넘어가도 정리하고, 보던 쪽은 그대로다', () => {
    addEmpty();
    S().setCurrentPageId('other');
    expect(ids()).toEqual([]);
    expect(S().currentPageId).toBe('other');
  });

  it('노트를 닫을 때도 정리한다', () => {
    addEmpty();
    const saved: string[][] = [];
    const stop = useAppStore.subscribe((s) => void (s.pagesData.pg && saved.push((s.pagesData.pg.elements ?? []).map((e) => e.id))));
    S().closeEditor();
    stop();
    expect(saved.at(-1)).toEqual([]);
  });

  it.each([
    ['글이 있으면', { text: '글' }],
    ['배경색이 있으면', { backgroundColor: '#fef3c7' }],
    ['링크가 있으면', { linkPageId: 'other' }],
    ['체크리스트면', { mode: 'checklist', checklist: [{ id: 'c', text: '', checked: false }] }],
  ])('%s 그대로 둔다', (_name, extra) => {
    addEmpty(extra);
    S().setSelectedElementId(null);
    S().setEditingTextId(null);
    expect(ids()).toEqual(['t']);
  });

  it('쓰던 글을 모두 지우고 나가면 되돌리기로 글을 되찾을 수 있다', () => {
    openPage([]);
    S().addPageElement('pg', text({ text: '글' }));
    S().updatePageElement('pg', 't', { bold: true }, true);
    S().setEditingTextId('t');
    S().updatePageElement('pg', 't', { text: '' });
    S().setEditingTextId(null);
    expect(ids()).toEqual([]);
    S().undo();
    expect((S().pagesData.pg.elements?.[0] as { text?: string } | undefined)?.text).toBe('글');
  });
});

it('휴대폰에서도 펜 설정 창이 화면 안에 있다', () => {
  vi.stubGlobal('innerWidth', 390);
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue({ left: 350, right: 380, top: 40, bottom: 70, width: 30, height: 30, x: 350, y: 40, toJSON: () => ({}) });
  act(() => useAppStore.setState({ settings: DEFAULT_SETTINGS, activeTool: 'ballpoint', readOnlyMode: false }));
  const nb = { id: 'nb', title: 'n', pages: [], dateMap: {}, viewMode: 'single' } as unknown as NotebookMeta;
  act(() => root.render(<EditorToolbar notebook={nb} exporting={false} onExportPdf={() => {}} onRequestImagePicker={() => {}} />));
  click($('#btn-tool-ballpoint'));
  // 288px wide (editor.css .tool-popover)
  expect(parseFloat(document.querySelector<HTMLElement>('.tool-popover')!.style.left) + 288).toBeLessThanOrEqual(390);
  vi.unstubAllGlobals();
});
