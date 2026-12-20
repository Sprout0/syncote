import 'fake-indexeddb/auto';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { EditorToolbar } from '../components/editor/EditorToolbar.tsx';
import { DEFAULT_SETTINGS } from '../db/defaults.ts';
import {
  boxPointToContainedImagePixel,
  pickTopColor,
  pointInRotatedBox,
  pushRecentColor,
  rgbToHex,
} from '../engine/colorSampling.ts';
import { db, loadAppSettings } from '../db/storage.ts';
import { useAppStore } from '../store/useAppStore.ts';
import { SYNCOTE_SCHEMA_VERSION, type NotebookMeta } from '../types/schema.ts';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

vi.mock('../db/storage.ts', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../db/storage.ts')>();
  return { ...actual, saveAppSettings: vi.fn(async () => {}) };
});

describe('colour sampling helpers', () => {
  it('formats rgb as lowercase hex and clamps', () => {
    expect(rgbToHex(255, 0, 128)).toBe('#ff0080');
    expect(rgbToHex(-5, 300, 15.6)).toBe('#00ff10');
  });

  it('picks the topmost layer that is opaque enough', () => {
    const ink = { r: 10, g: 20, b: 30, a: 255 };
    const faint = { r: 200, g: 0, b: 0, a: 10 };
    const page = { r: 255, g: 255, b: 255, a: 255 };
    expect(pickTopColor([null, ink, page])).toBe('#0a141e');
    expect(pickTopColor([faint, page])).toBe('#ffffff');
    expect(pickTopColor([faint, null])).toBeNull();
  });

  it('locates a point in an unrotated and a rotated box', () => {
    const box = { left: 100, top: 100, width: 200, height: 100, rotation: 0 };
    expect(pointInRotatedBox(150, 125, box)).toEqual({ u: 0.25, v: 0.25 });
    expect(pointInRotatedBox(99, 150, box)).toBeNull();

    // Rotated 90° clockwise about its centre (200,150): the box now spans x 150..250, y 50..250
    const rot = { ...box, rotation: 90 };
    expect(pointInRotatedBox(110, 150, rot)).toBeNull();
    const top = pointInRotatedBox(200, 60, rot);
    expect(top).not.toBeNull();
    // Screen-top of a 90° rotated box is its local left edge
    expect(top!.u).toBeCloseTo(0.05, 5);
    expect(top!.v).toBeCloseTo(0.5, 5);
  });

  it('maps into a letterboxed (object-fit: contain) image', () => {
    // 200×100 box, 100×100 image → drawn 100×100 centred, 50px margins left/right
    expect(boxPointToContainedImagePixel(0.1, 0.5, 200, 100, 100, 100)).toBeNull();
    const px = boxPointToContainedImagePixel(0.5, 0.5, 200, 100, 100, 100);
    expect(px).toEqual({ x: 50, y: 50 });
    // Image twice the resolution of its drawn size
    expect(boxPointToContainedImagePixel(0.5, 0.5, 200, 100, 400, 400)).toEqual({ x: 200, y: 200 });
  });

  it('keeps recent colours unique, newest first, capped', () => {
    let list: string[] = [];
    for (const c of ['#111111', '#222222', '#333333']) list = pushRecentColor(list, c);
    expect(list).toEqual(['#333333', '#222222', '#111111']);
    list = pushRecentColor(list, '#111111');
    expect(list).toEqual(['#111111', '#333333', '#222222']);
    expect(pushRecentColor(list, 'red')).toBe(list);
    expect(pushRecentColor(list, '#ABCDEF')[0]).toBe('#abcdef');
    let many: string[] = [];
    for (let i = 0; i < 12; i += 1) many = pushRecentColor(many, `#0000${i.toString(16).padStart(2, '0')}`);
    expect(many).toHaveLength(8);
    expect(many[0]).toBe('#00000b');
  });

  it('drops malformed saved recent colours on load', async () => {
    await db.settings.put({
      key: 'app_settings_v1',
      value: {
        ...DEFAULT_SETTINGS,
        recentColors: ['#123456', 'red', 7, '#ABCDEF', '#1234'],
      },
    } as never);
    const settings = await loadAppSettings();
    expect(settings.recentColors).toEqual(['#123456', '#ABCDEF']);
    await db.settings.delete('app_settings_v1');
    expect((await loadAppSettings()).recentColors).toEqual([]);
  });
});

describe('eyedropper and recent colours in the pen popover', () => {
  let container: HTMLDivElement;
  let root: Root;
  const notebook = {
    schemaVersion: SYNCOTE_SCHEMA_VERSION,
    id: 'nb_color',
    title: '색 테스트',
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
  } as unknown as NotebookMeta;

  beforeEach(() => {
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
    useAppStore.setState({
      settings: { ...DEFAULT_SETTINGS, recentColors: ['#123456', '#abcdef'] },
      activeTool: 'ballpoint',
      readOnlyMode: false,
      eyedropperTarget: null,
    });
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
  });

  const openPenPopover = () => {
    act(() =>
      root.render(
        <EditorToolbar
          notebook={notebook}
          exporting={false}
          onExportPdf={() => undefined}
          onRequestImagePicker={() => undefined}
        />,
      ),
    );
    act(() => {
      container.querySelector<HTMLButtonElement>('#btn-tool-ballpoint')!.click();
    });
  };

  it('shows recent colours and applies one to the active pen', () => {
    openPenPopover();
    const recent = container.querySelector<HTMLButtonElement>('[aria-label="최근 색 #abcdef"]');
    expect(recent).not.toBeNull();
    act(() => recent!.click());
    expect(useAppStore.getState().settings.penConfigs.ballpoint.color).toBe('#abcdef');
  });

  it('arms the eyedropper for the active pen and applies a picked colour', () => {
    openPenPopover();
    act(() => container.querySelector<HTMLButtonElement>('#btn-eyedropper')!.click());
    expect(useAppStore.getState().eyedropperTarget).toBe('ballpoint');

    act(() => useAppStore.getState().applyEyedropperColor('#ff8800'));
    const s = useAppStore.getState();
    expect(s.eyedropperTarget).toBeNull();
    expect(s.settings.penConfigs.ballpoint.color).toBe('#ff8800');
    expect(s.settings.recentColors[0]).toBe('#ff8800');
  });

  it('records a colour chosen in the custom picker', () => {
    openPenPopover();
    const input = container.querySelector<HTMLInputElement>('#input-pen-custom-color')!;
    act(() => {
      input.value = '#00aa11';
      input.dispatchEvent(new Event('change', { bubbles: true }));
    });
    expect(useAppStore.getState().settings.recentColors[0]).toBe('#00aa11');
  });

  it('read-only mode disarms the eyedropper', () => {
    useAppStore.setState({ eyedropperTarget: 'fountain' });
    act(() => useAppStore.getState().setReadOnlyMode(true));
    expect(useAppStore.getState().eyedropperTarget).toBeNull();
    act(() => useAppStore.getState().setReadOnlyMode(false));
  });
});
