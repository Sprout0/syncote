import 'fake-indexeddb/auto';
import { beforeEach, describe, expect, it } from 'vitest';
import {
  addStickers,
  db,
  deleteStickers,
  listStickers,
  loadSyncTombstones,
  setStickerCategory,
} from '../db/storage.ts';
import type { StickerItem } from '../types/schema.ts';

const sticker = (id: string, extra: Partial<StickerItem> = {}): StickerItem => ({
  id,
  name: id,
  category: '내 스티커',
  kind: 'image',
  dataUrl: 'data:image/png;base64,iVBORw0KGgo=',
  aspectRatio: 1,
  createdAt: 1000,
  ...extra,
});
const queueIds = async () => (await db.syncQueue.toArray()).map((q) => q.id).sort();

beforeEach(async () => {
  await Promise.all(db.tables.map((t) => t.clear()));
});

describe('several stickers at once', () => {
  it('adds them all and queues each for sync', async () => {
    await addStickers([sticker('a'), sticker('b')]);
    expect((await listStickers()).map((s) => s.id)).toEqual(expect.arrayContaining(['a', 'b']));
    expect(await queueIds()).toEqual(['index', 'sticker:a', 'sticker:b']);
  });

  it('stamps a category change and queues it, leaving other stickers alone', async () => {
    await addStickers([sticker('a'), sticker('b')]);
    await db.syncQueue.clear();
    const changed = await setStickerCategory(['a', 'stk_builtin_star'], ' 봄 ');
    expect(changed.map((s) => [s.id, s.category])).toEqual([['a', '봄']]);
    expect((await db.stickers.get('a'))?.updatedAt).toBeGreaterThan(1000);
    expect((await db.stickers.get('b'))?.updatedAt).toBeUndefined();
    expect(await queueIds()).toEqual(['index', 'sticker:a']);
  });

  it('leaves a deletion record for every deleted sticker', async () => {
    await addStickers([sticker('a'), sticker('b'), sticker('c')]);
    await deleteStickers(['a', 'b']);
    expect((await db.stickers.toArray()).map((s) => s.id)).toEqual(['c']);
    expect(Object.keys((await loadSyncTombstones()).stickers).sort()).toEqual(['a', 'b']);
    expect(await queueIds()).toEqual(['index', 'sticker-delete:a', 'sticker-delete:b', 'sticker:c']);
  });
});
