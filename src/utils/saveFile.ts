/** Turns a title into a file name that every OS accepts */
export function safeFileName(title: string, fallback = 'syncote-note'): string {
  return (title.trim() || fallback).replace(/[\\/:*?"<>|]+/g, '_');
}

/** Saves a file to the device's downloads */
export function downloadFile(blob: Blob, fileName: string): void {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = fileName;
  document.body.appendChild(a);
  a.click();
  a.remove();
  // Large files are still being written when click() returns
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
}

export function canShareFiles(): boolean {
  if (typeof navigator === 'undefined' || !navigator.canShare) return false;
  try {
    return navigator.canShare({ files: [new File([''], 'a.pdf', { type: 'application/pdf' })] });
  } catch {
    return false;
  }
}

/**
 * Opens the system share sheet. 'needs-tap': making the files took so long that the browser no
 * longer counts it as the user's tap; calling again right from a tap works.
 */
export async function shareFiles(files: File[]): Promise<'shared' | 'cancelled' | 'needs-tap'> {
  try {
    await navigator.share({ files });
    return 'shared';
  } catch (err) {
    const name = (err as { name?: string } | null)?.name;
    if (name === 'AbortError') return 'cancelled';
    if (name === 'NotAllowedError') return 'needs-tap';
    throw err;
  }
}
