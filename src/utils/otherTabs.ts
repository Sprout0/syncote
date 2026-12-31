import { channelStorageKey } from './appChannel.ts';

/** Tells other tabs of the app that something was saved, so they do not show an old version */
export interface TabChange {
  /** Without it, the library: notebooks or folders were added, removed or changed */
  notebookId?: string;
  /** Pages whose contents changed; without it, the notebook itself (its pages, title, …) */
  pageIds?: string[];
}

let channel: BroadcastChannel | null | undefined;

function getChannel(): BroadcastChannel | null {
  if (channel === undefined) {
    channel =
      typeof BroadcastChannel === 'undefined' ? null : new BroadcastChannel(channelStorageKey('syncote_changes'));
  }
  return channel;
}

export function tellOtherTabs(change: TabChange): void {
  getChannel()?.postMessage(change);
}

export function onOtherTabChange(handle: (change: TabChange) => void): () => void {
  const ch = getChannel();
  if (!ch) return () => undefined;
  const listener = (e: MessageEvent<TabChange>) => handle(e.data);
  ch.addEventListener('message', listener);
  return () => ch.removeEventListener('message', listener);
}
