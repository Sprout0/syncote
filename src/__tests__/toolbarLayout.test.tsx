import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { EditorToolbar } from '../components/editor/EditorToolbar.tsx';
import { SettingsModal } from '../components/common/SettingsModal.tsx';
import { DEFAULT_SETTINGS } from '../db/defaults.ts';
import {
  DEFAULT_TOOLBAR_LAYOUT,
  TOOLBAR_ITEM_DEFS,
  moveToolbarItem,
  nextOverflowCandidate,
  normalizeToolbarLayout,
  setToolbarItemOnBar,
  type ToolbarItemId,
} from '../engine/toolbarLayout.ts';
import { useAppStore } from '../store/useAppStore.ts';
import { SYNCOTE_SCHEMA_VERSION, type NotebookMeta } from '../types/schema.ts';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

vi.mock('../db/storage.ts', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../db/storage.ts')>();
  return { ...actual, saveAppSettings: vi.fn(async () => {}) };
});

const ids = (layout: { id: ToolbarItemId }[]) => layout.map((e) => e.id);

describe('toolbar layout model', () => {
  it('fills in a complete default layout from nothing or from garbage', () => {
    expect(normalizeToolbarLayout(undefined)).toEqual(DEFAULT_TOOLBAR_LAYOUT);
    expect(normalizeToolbarLayout([{ id: 'nope' }, null, 3])).toEqual(DEFAULT_TOOLBAR_LAYOUT);
    expect(DEFAULT_TOOLBAR_LAYOUT).toHaveLength(TOOLBAR_ITEM_DEFS.length);
  });

  it('keeps a saved order, removes duplicates and slots new items next to their neighbour', () => {
    const saved = [
      { id: 'calendar', onBar: false },
      { id: 'pens', onBar: false }, // required: forced back on
      { id: 'calendar', onBar: true }, // duplicate
      { id: 'eraser', onBar: true },
    ];
    const out = normalizeToolbarLayout(saved);
    // Saved order kept (calendar before pens before eraser), saved choice kept, pens forced on
    const order = ids(out);
    expect(order.indexOf('calendar')).toBeLessThan(order.indexOf('pens'));
    expect(order.indexOf('pens')).toBeLessThan(order.indexOf('eraser'));
    expect(out.find((e) => e.id === 'calendar')?.onBar).toBe(false);
    expect(out.find((e) => e.id === 'pens')?.onBar).toBe(true);
    expect(new Set(ids(out)).size).toBe(TOOLBAR_ITEM_DEFS.length);
    // 'lasso' follows 'eraser' in the defaults, so it lands right after it
    expect(ids(out).indexOf('lasso')).toBe(ids(out).indexOf('eraser') + 1);
  });

  it('toggles and reorders items; required items cannot be hidden', () => {
    let layout = setToolbarItemOnBar(DEFAULT_TOOLBAR_LAYOUT, 'text', true);
    expect(layout.find((e) => e.id === 'text')?.onBar).toBe(true);
    layout = setToolbarItemOnBar(layout, 'pens', false);
    expect(layout.find((e) => e.id === 'pens')?.onBar).toBe(true);
    const moved = moveToolbarItem(layout, 'eraser', -1);
    expect(ids(moved).indexOf('eraser')).toBe(ids(layout).indexOf('eraser') - 1);
    expect(moveToolbarItem(layout, ids(layout)[0], -1)).toBe(layout);
  });

  it('overflows the least important items first and never the pens or eraser', () => {
    const bar: ToolbarItemId[] = ['undoRedo', 'pens', 'eraser', 'theme', 'calendar', 'sync'];
    const order: ToolbarItemId[] = [];
    const done = new Set<ToolbarItemId>();
    for (;;) {
      const next = nextOverflowCandidate(bar, done);
      if (!next) break;
      order.push(next);
      done.add(next);
    }
    expect(order).toEqual(['theme', 'sync', 'calendar', 'undoRedo']);
  });
});

describe('customisable editor toolbar', () => {
  let container: HTMLDivElement;
  let root: Root;
  const notebook: NotebookMeta = {
    schemaVersion: SYNCOTE_SCHEMA_VERSION,
    id: 'nb_tb',
    title: '툴바 테스트',
    folderId: null,
    tags: [],
    favorite: false,
    isPrimaryDiary: false,
    coverColor: '#2c3e50',
    viewMode: 'single',
    hasSourcePdf: false,
    pages: [],
    dateMap: {},
    createdAt: 1,
    updatedAt: 1,
  } as NotebookMeta;

  beforeEach(() => {
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
    useAppStore.setState({
      settings: { ...DEFAULT_SETTINGS, toolbarLayout: DEFAULT_TOOLBAR_LAYOUT },
      activeTool: 'ballpoint',
      readOnlyMode: false,
      clipboard: null,
      settingsOpen: false,
      settingsTab: 'general',
      stickerDrawerOpen: false,
    });
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
  });

  const renderToolbar = (onExportPdf = vi.fn()) => {
    act(() =>
      root.render(
        <EditorToolbar
          notebook={notebook}
          exporting={false}
          onExportPdf={onExportPdf}
          onRequestImagePicker={() => undefined}
        />,
      ),
    );
    return onExportPdf;
  };
  const $ = (sel: string) => container.querySelector(sel) as HTMLButtonElement | null;
  const click = (sel: string) => act(() => $(sel)!.click());

  it('default bar: core tools visible, insert / view / more items tucked into menus', () => {
    renderToolbar();
    for (const id of ['#btn-tool-fountain', '#btn-tool-eraser', '#btn-tool-lasso', '#btn-undo', '#btn-calendar-drawer']) {
      expect($(id), id).toBeTruthy();
    }
    for (const id of ['#btn-tool-text', '#btn-tool-image', '#btn-view-single', '#btn-export-pdf', '#btn-editor-settings']) {
      expect($(id), id).toBeNull();
    }

    click('#btn-menu-insert');
    expect($('#toolbar-menu-insert')).toBeTruthy();
    expect($('#btn-tool-text')?.textContent).toContain('텍스트');
    click('#btn-tool-text');
    expect(useAppStore.getState().activeTool).toBe('text');
    expect($('#toolbar-menu-insert')).toBeNull(); // menu closed after choosing

    click('#btn-menu-view');
    expect($('#btn-view-vertical')).toBeTruthy();
    expect($('#btn-read-only')).toBeTruthy();
  });

  it('more menu runs export and opens the toolbar editor in settings', () => {
    const onExport = renderToolbar();
    click('#btn-menu-more');
    click('#btn-export-pdf');
    expect(onExport).toHaveBeenCalledTimes(1);

    click('#btn-menu-more');
    click('#btn-edit-toolbar');
    expect(useAppStore.getState().settingsOpen).toBe(true);
    expect(useAppStore.getState().settingsTab).toBe('toolbar');
  });

  it('tape chosen from the menu opens its settings when chosen again', () => {
    renderToolbar();
    click('#btn-menu-insert');
    click('#btn-tool-tape');
    expect(useAppStore.getState().activeTool).toBe('tape');
    click('#btn-menu-insert');
    click('#btn-tool-tape');
    expect(container.textContent).toContain('암기');
  });

  it('settings toolbar tab puts an item on the bar and the toolbar follows', () => {
    renderToolbar();
    expect($('#btn-tool-text')).toBeNull();

    const settingsHost = document.createElement('div');
    document.body.appendChild(settingsHost);
    const settingsRoot = createRoot(settingsHost);
    act(() => useAppStore.getState().openSettingsTab('toolbar'));
    act(() => settingsRoot.render(<SettingsModal />));
    expect(settingsHost.querySelector('#toolbar-settings-panel')).toBeTruthy();

    const textToggle = settingsHost.querySelector(
      '[data-item="text"] input[type="checkbox"]',
    ) as HTMLInputElement;
    expect(textToggle.checked).toBe(false);
    act(() => textToggle.click());
    expect(useAppStore.getState().settings.toolbarLayout.find((e) => e.id === 'text')?.onBar).toBe(true);
    expect($('#btn-tool-text')).toBeTruthy();

    // Pens can never be hidden
    const pensToggle = settingsHost.querySelector(
      '[data-item="pens"] input[type="checkbox"]',
    ) as HTMLInputElement;
    expect(pensToggle.disabled).toBe(true);

    // Reorder: move calendar one step forward
    const before = useAppStore.getState().settings.toolbarLayout.map((e) => e.id);
    act(() => (settingsHost.querySelector('[aria-label="캘린더 앞으로"]') as HTMLButtonElement).click());
    const after = useAppStore.getState().settings.toolbarLayout.map((e) => e.id);
    expect(after.indexOf('calendar')).toBe(before.indexOf('calendar') - 1);

    // Reset
    act(() => (settingsHost.querySelector('#btn-toolbar-reset') as HTMLButtonElement).click());
    expect(useAppStore.getState().settings.toolbarLayout).toEqual(DEFAULT_TOOLBAR_LAYOUT);
    expect($('#btn-tool-text')).toBeNull();

    // General tab still holds the existing settings
    act(() => (settingsHost.querySelector('#tab-settings-general') as HTMLButtonElement).click());
    expect(settingsHost.textContent).toContain('화면 테마');
    act(() => settingsRoot.unmount());
    settingsHost.remove();
  });
});
