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
