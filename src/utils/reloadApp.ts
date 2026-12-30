import { flushPendingPageSaves, useAppStore } from '../store/useAppStore.ts';
import { channelStorageKey } from './appChannel.ts';

/** Only for this tab, and gone when it is closed */
const REOPEN_KEY = channelStorageKey('syncote_reopen_notebook');

export function rememberOpenNotebook(notebookId: string | null): void {
  try {
    if (notebookId) sessionStorage.setItem(REOPEN_KEY, notebookId);
    else sessionStorage.removeItem(REOPEN_KEY);
  } catch {
    // The library is shown instead
  }
}

export function takeRememberedNotebook(): string | null {
  try {
    const id = sessionStorage.getItem(REOPEN_KEY);
    sessionStorage.removeItem(REOPEN_KEY);
    return id;
  } catch {
    return null;
  }
}

/** Starts the app again on purpose: everything is saved first, and the open notebook opens again */
export async function reloadApp(): Promise<void> {
  rememberOpenNotebook(useAppStore.getState().activeNotebookId);
  // What cannot be saved now is in the unsaved journal
  await Promise.race([
    flushPendingPageSaves().catch(() => undefined),
    new Promise((resolve) => setTimeout(resolve, 3000)),
  ]);
  window.location.reload();
}
