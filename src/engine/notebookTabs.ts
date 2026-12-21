import type { NotebookMeta, PageData } from '../types/schema.ts';
import { channelStorageKey } from '../utils/appChannel.ts';

/**
 * Open-notebook tabs: which notebooks sit in the tab bar, and a small per-notebook
 * "session" (page, zoom, undo history) kept when you switch away so coming back feels
 * like you never left.
 */

export const MAX_OPEN_TABS = 8;
/** Notebooks (besides the active one) whose undo history / position are kept in memory */
export const MAX_STASHED_SESSIONS = 3;

const TABS_KEY = 'open-notebook-tabs-v1';

/** Adds a notebook tab right after `afterId` (or at the end); drops the oldest when full */
export function addTab(
  tabs: string[],
  id: string,
  afterId: string | null,
  max = MAX_OPEN_TABS,
): string[] {
  if (tabs.includes(id)) return tabs;
  const at = afterId ? tabs.indexOf(afterId) : -1;
  const next = at >= 0 ? [...tabs.slice(0, at + 1), id, ...tabs.slice(at + 1)] : [...tabs, id];
  while (next.length > max) {
    // Drop the left-most tab that is neither the new one nor the one we came from
    const victim = next.findIndex((t) => t !== id && t !== afterId);
    if (victim < 0) break;
    next.splice(victim, 1);
  }
  return next;
}

/** Removes a tab; `neighbour` is the tab to show if the closed one was active */
export function removeTab(tabs: string[], id: string): { tabs: string[]; neighbour: string | null } {
  const idx = tabs.indexOf(id);
  if (idx < 0) return { tabs, neighbour: null };
  const next = tabs.filter((t) => t !== id);
  const neighbour = next[idx] ?? next[idx - 1] ?? null;
  return { tabs: next, neighbour };
}

export function filterValidTabs(tabs: unknown, notebooks: NotebookMeta[]): string[] {
  if (!Array.isArray(tabs)) return [];
  const alive = new Set(notebooks.filter((n) => !n.trashedAt).map((n) => n.id));
  const out: string[] = [];
  for (const t of tabs) {
    if (typeof t === 'string' && alive.has(t) && !out.includes(t)) out.push(t);
  }
  return out.slice(0, MAX_OPEN_TABS);
}

export function loadStoredTabs(): unknown {
  try {
    const raw = localStorage.getItem(channelStorageKey(TABS_KEY));
    return raw ? JSON.parse(raw) : [];
  } catch {
    return [];
  }
}

export function storeTabs(tabs: string[]): void {
  try {
    localStorage.setItem(channelStorageKey(TABS_KEY), JSON.stringify(tabs));
  } catch {
    // Private mode / quota: tabs simply won't survive a reload
  }
}

/**
 * Cheap identity of a page's content. Strokes are immutable (erasing makes new ids) and
 * elements carry updatedAt, so equal signatures mean the page was not changed elsewhere
 * (e.g. by sync) and its undo history is still valid.
 */
export function pageSignature(page: PageData | undefined): string {
  if (!page) return '';
  const strokes = page.strokes.map((s) => `${s.id}:${s.updatedAt ?? ''}`).join(',');
  const elements = (page.elements ?? []).map((e) => `${e.id}:${e.updatedAt ?? ''}`).join(',');
  return `${strokes}|${elements}`;
}

export interface NotebookSession<H, L> {
  currentPageId: string | null;
  zoom: number;
  historyByPage: Record<string, H>;
  linkReturnStack: L[];
  signatures: Record<string, string>;
}

/** Tiny LRU of notebook sessions */
export class SessionStash<H, L> {
  private readonly map = new Map<string, NotebookSession<H, L>>();
  private readonly max: number;

  constructor(max = MAX_STASHED_SESSIONS) {
    this.max = max;
  }

  put(notebookId: string, session: NotebookSession<H, L>): void {
    this.map.delete(notebookId);
    this.map.set(notebookId, session);
    while (this.map.size > this.max) {
      const oldest = this.map.keys().next().value;
      if (oldest === undefined) break;
      this.map.delete(oldest);
    }
  }

  take(notebookId: string): NotebookSession<H, L> | undefined {
    const s = this.map.get(notebookId);
    this.map.delete(notebookId);
    return s;
  }

  drop(notebookId: string): void {
    this.map.delete(notebookId);
  }

  has(notebookId: string): boolean {
    return this.map.has(notebookId);
  }

  clear(): void {
    this.map.clear();
  }
}

/** Undo history that is still valid for freshly loaded pages */
export function restorableHistory<H>(
  session: { historyByPage: Record<string, H>; signatures: Record<string, string> },
  loaded: Record<string, PageData>,
): Record<string, H> {
  const out: Record<string, H> = {};
  for (const [pageId, hist] of Object.entries(session.historyByPage)) {
    if (session.signatures[pageId] === pageSignature(loaded[pageId])) out[pageId] = hist;
  }
  return out;
}

/** Keeps per-page undo history only for pages whose content signature did not change. */
export function pruneStaleHistoryByPage<H>(
  prevPages: Record<string, PageData | undefined>,
  nextPages: Record<string, PageData | undefined>,
  historyByPage: Record<string, H>,
): Record<string, H> {
  const out: Record<string, H> = {};
  for (const [pageId, hist] of Object.entries(historyByPage)) {
    if (pageSignature(prevPages[pageId]) === pageSignature(nextPages[pageId])) {
      out[pageId] = hist;
    }
  }
  return out;
}
