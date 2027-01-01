import 'fake-indexeddb/auto';
import * as ask from '../utils/askDialog.ts';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { StickerDrawer } from '../components/editor/StickerDrawer.tsx';
import { db, listStickers } from '../db/storage.ts';
import { useAppStore } from '../store/useAppStore.ts';
import type { StickerItem } from '../types/schema.ts';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const PNG = 'data:image/png;base64,iVBORw0KGgo=';
// jsdom cannot decode images: the real optimizer is covered by imageOptimize.test.ts
vi.mock('../engine/imageOptimize.ts', async (original) => ({
  ...(await original<typeof import('../engine/imageOptimize.ts')>()),
  optimizeStickerFile: async (file: File) => {
    if (file.name.startsWith('깨진')) throw new Error('cannot decode');
    return { dataUrl: PNG, aspectRatio: 1, originalBytes: 100, optimizedBytes: 50, mimeType: 'image/png', width: 9, height: 9 };
  },
}));

const sticker = (id: string, category = '내 스티커', createdAt = 1000): StickerItem => ({
  id,
  name: id,
  category,
  kind: 'image',
  dataUrl: PNG,
  aspectRatio: 1,
  createdAt,
});
const S = () => useAppStore.getState();
let host: HTMLDivElement;
let root: Root;

const button = (label: string) =>
  [...host.querySelectorAll('button')].find(
    (b) => b.textContent?.trim() === label || b.getAttribute('aria-label') === label,
  ) as HTMLButtonElement;
const click = (label: string) => act(async () => button(label).click());
const tile = (id: string) => host.querySelector<HTMLButtonElement>(`[data-sticker-id="${id}"]`)!;
const tapTile = (id: string) => act(async () => tile(id).click());
const settle = () => act(async () => void (await new Promise((r) => setTimeout(r, 30))));
const pick = async (...names: string[]) => {
  const input = host.querySelector<HTMLInputElement>('input[type="file"]')!;
  Object.defineProperty(input, 'files', {
    configurable: true,
    value: names.map((n) => new File(['x'], n, { type: 'image/png' })),
  });
  await act(async () => void input.dispatchEvent(new Event('change', { bubbles: true })));
  await settle();
};
const moveTo = async (value: string) => {
  const select = host.querySelector<HTMLSelectElement>('select')!;
  await act(async () => {
    select.value = value;
    select.dispatchEvent(new Event('change', { bubbles: true }));
  });
  await settle();
};
const mine = async () =>
  (await listStickers()).filter((s) => !s.id.startsWith('stk_builtin_')).map((s) => `${s.category}/${s.name}`);

beforeEach(async () => {
  await Promise.all(db.tables.map((t) => t.clear()));
  await db.stickers.bulkPut([sticker('a', '봄', 3), sticker('b', '봄', 2), sticker('c', '내 스티커', 1)]);
  useAppStore.setState({ stickers: await listStickers(), toastMessage: null, stickerDrawerOpen: true });
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
  await act(async () => root.render(<StickerDrawer currentPageId="p1" />));
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.restoreAllMocks();
});

describe('sticker book', () => {
  it('adds the readable files of a selection, in the order picked, and says how many failed', async () => {
    expect(host.querySelector<HTMLInputElement>('input[type="file"]')!.multiple).toBe(true);
    await pick('하나.png', '깨진.png', '둘.png');
    expect(await mine()).toEqual(['내 스티커/하나', '내 스티커/둘', '봄/a', '봄/b', '내 스티커/c']);
    expect(S().stickers.slice(0, 2).map((s) => s.name)).toEqual(['하나', '둘']);
    expect(S().toastMessage).toBe('스티커 2개를 추가했습니다. 1개는 열 수 없었습니다.');
  });

  it('adds to the open category, but not to a built-in one', async () => {
    await click('봄');
    await pick('꽃.png');
    await click('기본 다이어리');
    await pick('점.png');
    expect(await mine()).toEqual(expect.arrayContaining(['봄/꽃', '내 스티커/점']));
  });

  it('moves selected stickers to a new category and leaves select mode', async () => {
    vi.spyOn(ask, 'askText').mockResolvedValue('여행');
    await click('선택');
    await tapTile('a');
    await tapTile('c');
    expect(host.textContent).toContain('2개 선택');
    await moveTo('__new__');
    expect((await mine()).sort()).toEqual(['봄/b', '여행/a', '여행/c']);
    expect(button('여행')).toBeTruthy();
    expect(button('선택')).toBeTruthy();
  });

  it('tapping in select mode never places a sticker, and built-in ones cannot be selected', async () => {
    const place = vi.fn();
    useAppStore.setState({ placeStickerOnPage: place });
    await click('선택');
    await tapTile('a');
    await tapTile('stk_builtin_star');
    expect(place).not.toHaveBeenCalled();
    expect(host.textContent).toContain('1개 선택');
    expect(tile('stk_builtin_star').disabled).toBe(true);
  });

  it('deletes selected stickers only after confirming', async () => {
    const confirm = vi.spyOn(ask, 'askConfirm').mockResolvedValue(false);
    await click('선택');
    await tapTile('a');
    await tapTile('b');
    await click('삭제');
    await settle();
    expect(confirm.mock.calls[0][0].message).toContain('이미 페이지에 붙인 스티커는 그대로 남습니다');
    expect(await mine()).toHaveLength(3);
    confirm.mockResolvedValue(true);
    await click('삭제');
    await settle();
    expect(await mine()).toEqual(['내 스티커/c']);
  });

  it('renames an own category; reserved names are refused', async () => {
    const prompt = vi.spyOn(ask, 'askText').mockResolvedValue('전체');
    await click('봄');
    await click('분류 이름 변경');
    await settle();
    expect(S().toastMessage).toBe("'전체'은(는) 분류 이름으로 쓸 수 없습니다.");
    prompt.mockResolvedValue('봄꽃');
    await click('분류 이름 변경');
    await settle();
    expect((await mine()).sort()).toEqual(['내 스티커/c', '봄꽃/a', '봄꽃/b']);
    // Still showing the renamed category
    expect(tile('a')).toBeTruthy();
    expect(tile('c')).toBeNull();
    await click('기본 다이어리');
    expect(button('분류 이름 변경')).toBeUndefined();
  });

  it('asks before a new name joins two categories', async () => {
    vi.spyOn(ask, 'askText').mockResolvedValue('내 스티커');
    const confirm = vi.spyOn(ask, 'askConfirm').mockResolvedValue(false);
    await click('봄');
    await click('분류 이름 변경');
    await settle();
    expect(confirm.mock.calls[0][0].message).toContain("'내 스티커' 분류가 이미 있습니다");
    expect((await mine()).sort()).toEqual(['내 스티커/c', '봄/a', '봄/b']);
    confirm.mockResolvedValue(true);
    await click('분류 이름 변경');
    await settle();
    expect((await mine()).sort()).toEqual(['내 스티커/a', '내 스티커/b', '내 스티커/c']);
  });

  it('drops the selection when another category is opened', async () => {
    await click('선택');
    await tapTile('a');
    await click('내 스티커');
    expect(host.textContent).toContain('0개 선택');
  });
});
