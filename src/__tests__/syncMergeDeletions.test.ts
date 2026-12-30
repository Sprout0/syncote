import { describe, expect, it, vi } from 'vitest';
import {
  DELETED_ID_RETENTION_MS,
  MAX_DELETED_IDS_PER_PAGE,
  mergeDeletedIds,
  pruneDeletedIds,
  stampPageChanges,
} from '../engine/pageChanges.ts';
import { mergePageData } from '../sync/conflictMerge.ts';
import { useAppStore } from '../store/useAppStore.ts';
import { SYNCOTE_SCHEMA_VERSION, type ImageElement, type PageData, type Stroke } from '../types/schema.ts';

vi.mock('../db/storage.ts', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../db/storage.ts')>();
  return { ...actual, savePageData: vi.fn().mockResolvedValue(undefined) };
});

function st(id: string, updatedAt?: number): Stroke {
  return {
    id,
    tool: 'ballpoint',
    color: '#000',
    size: 3,
    opacity: 1,
    points: [{ x: 0.1, y: 0.1, p: 0.5, t: 0 }],
    bbox: [0.1, 0.1, 0.1, 0.1],
    ...(updatedAt !== undefined ? { updatedAt } : {}),
  };
}

function im(id: string, x: number, updatedAt?: number): ImageElement {
  return {
    id,
    kind: 'image',
    x,
    y: 0,
    w: 0.1,
    h: 0.1,
    rotation: 0,
    dataUrl: 'data:,',
    ...(updatedAt !== undefined ? { updatedAt } : {}),
  };
}

function page(
  strokes: Stroke[],
  elements: ImageElement[],
  updatedAt: number,
  deletedIds?: Record<string, number>,
): PageData {
  return {
    schemaVersion: SYNCOTE_SCHEMA_VERSION,
    pageId: 'pg',
    notebookId: 'nb',
    revision: 1,
    updatedAt,
    strokes,
    elements,
    ...(deletedIds ? { deletedIds } : {}),
  };
}

const ids = (items: { id: string }[]) => items.map((i) => i.id).sort();

describe('stampPageChanges', () => {
  it('stamps new and modified items, keeps untouched references, records deletions', () => {
    const a = st('a', 1);
    const b = st('b', 1);
    const prev = { strokes: [a, b], elements: [] };
    const bMoved = { ...b, points: [{ x: 0.5, y: 0.5, p: 0.5, t: 0 }] };
    const c = st('c');
    const out = stampPageChanges(prev, [bMoved, c], [], 1000);
    expect(out.strokes[0].updatedAt).toBe(1000);
    expect(out.strokes[1].updatedAt).toBe(1000);
    expect(out.deletedIds).toEqual({ a: 1000 });

    const again = stampPageChanges({ ...out }, out.strokes, [], 2000);
    expect(again.strokes[0]).toBe(out.strokes[0]);
    expect(again.strokes[1]).toBe(out.strokes[1]);
  });

  it('an item restored by undo drops its deletion record and becomes newer than it', () => {
    const a = st('a', 1);
    const afterDelete = stampPageChanges({ strokes: [a], elements: [] }, [], [], 1000);
    expect(afterDelete.deletedIds).toEqual({ a: 1000 });
    const restored = stampPageChanges({ ...afterDelete }, [a], [], 2000);
    expect(restored.deletedIds).toEqual({});
    expect(restored.strokes[0].updatedAt).toBe(2000);
  });

  it('prunes old records and caps their number', () => {
    const now = 10 * DELETED_ID_RETENTION_MS;
    expect(pruneDeletedIds({ old: now - DELETED_ID_RETENTION_MS - 1, fresh: now - 5 }, now)).toEqual({
      fresh: now - 5,
    });
    const many: Record<string, number> = {};
    for (let i = 0; i < MAX_DELETED_IDS_PER_PAGE + 10; i++) many[`id${i}`] = now - 120_000 - i;
    const pruned = pruneDeletedIds(many, now);
    expect(Object.keys(pruned)).toHaveLength(MAX_DELETED_IDS_PER_PAGE);
    expect(pruned.id0).toBe(now - 120_000); // newest kept
    // Just erased, perhaps not saved yet: all kept
    const recent = Object.fromEntries(Object.keys(many).map((id) => [id, now - 1000]));
    expect(Object.keys(pruneDeletedIds(recent, now))).toHaveLength(MAX_DELETED_IDS_PER_PAGE + 10);
    expect(mergeDeletedIds({ x: 5 }, { x: 9, y: 1 }, 10)).toEqual({ x: 9, y: 1 });
  });
});

describe('mergePageData with concurrent offline edits', () => {
  const T = Date.now() - 3_600_000; // realistic recent timestamps
  const lastSync = T + 100;

  it('a stroke erased on one device does not come back from the other device', () => {
    // Device A erased stroke "a" at T + 200; device B (offline) added stroke "c" at T + 300
    const local = page([st('b', T + 50)], [], T + 200, { a: T + 200 });
    const remote = page([st('a', T + 50), st('b', T + 50), st('c', T + 300)], [], T + 300);
    const res = mergePageData(local, remote, lastSync);
    expect(res.outcome).toBe('merged');
    expect(ids(res.merged.strokes)).toEqual(['b', 'c']);
    expect(res.merged.deletedIds).toEqual({ a: T + 200 });
  });

  it('legacy items without updatedAt lose against a deletion record', () => {
    const local = page([], [], T + 200, { old: T + 200 });
    const remote = page([st('old'), st('new', T + 300)], [], T + 300);
    expect(ids(mergePageData(local, remote, lastSync).merged.strokes)).toEqual(['new']);
  });

  it('an item edited after the other device deleted it survives (edit wins)', () => {
    const local = page([], [], T + 200, { img: T + 200 });
    const remote = page([], [im('img', 0.5, T + 250)], T + 250);
    expect(ids(mergePageData(local, remote, lastSync).merged.elements ?? [])).toEqual(['img']);
  });

  it('edits to different elements on the same page are both kept; same element → newest wins', () => {
    const local = page([], [im('e1', 0.9, T + 210), im('e2', 0.0, T + 50)], T + 210);
    const remote = page([], [im('e1', 0.0, T + 50), im('e2', 0.7, T + 220)], T + 220);
    const merged = mergePageData(local, remote, lastSync).merged.elements as ImageElement[];
    expect(merged.find((e) => e.id === 'e1')?.x).toBe(0.9);
    expect(merged.find((e) => e.id === 'e2')?.x).toBe(0.7);
  });

  it('deletion records travel with a one-sided winner', () => {
    const local = page([st('b', T + 150)], [], T + 150, { a: T + 150 });
    const remote = page([st('b', T + 50)], [], T + 90, { z: T + 80 });
    const res = mergePageData(local, remote, lastSync);
    expect(res.outcome).toBe('local');
    expect(res.merged.deletedIds).toEqual({ a: T + 150, z: T + 80 });
  });
});

describe('store integration', () => {
  it('erase + undo produce deletion records and fresh timestamps in page data', () => {
    useAppStore.setState({
      activeNotebookId: 'nb',
      historyByPage: {},
      pagesData: { pg: page([st('a', 1), st('b', 1)], [], 1) },
    });
    const s = useAppStore.getState();
    s.replacePageStrokes('pg', [st('b', 1)], true);
    let pg = useAppStore.getState().pagesData.pg;
    expect(Object.keys(pg.deletedIds ?? {})).toEqual(['a']);

    useAppStore.getState().undo('pg');
    pg = useAppStore.getState().pagesData.pg;
    expect(pg.deletedIds).toEqual({});
    const restored = pg.strokes.find((x) => x.id === 'a');
    expect(restored?.updatedAt).toBeGreaterThan(1);
  });
});
