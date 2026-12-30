import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fetchWithTimeout, ServerSilentError } from '../sync/fetchWithTimeout.ts';

/** A server that sends headers after `headersAt` and then a piece of the body at each of `pieces` */
function serve(headersAt: number | null, pieces: number[] = [], ends = true) {
  let aborted = false;
  vi.stubGlobal('fetch', (_url: string, init: RequestInit) => {
    init.signal?.addEventListener('abort', () => (aborted = true));
    return new Promise<Response>((resolve, reject) => {
      init.signal?.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')));
      if (headersAt === null) return;
      setTimeout(() => {
        const body = new ReadableStream<Uint8Array>({
          start(c) {
            pieces.forEach((at, i) =>
              setTimeout(() => {
                c.enqueue(new TextEncoder().encode(String(i)));
                if (ends && i === pieces.length - 1) c.close();
              }, at),
            );
            if (ends && pieces.length === 0) c.close();
          },
        });
        resolve(new Response(body, { status: 206, headers: { 'content-type': 'text/x' } }));
      }, headersAt);
    });
  });
  return () => aborted;
}

describe('fetchWithTimeout', () => {
  beforeEach(() => vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] }));
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it('gives up on a server that never answers', async () => {
    const aborted = serve(null);
    const result = expect(fetchWithTimeout('https://example.test/')).rejects.toBeInstanceOf(ServerSilentError);
    await vi.advanceTimersByTimeAsync(31_000);
    await result;
    expect(aborted()).toBe(true);
  });

  it('gives up when a download stops halfway', async () => {
    serve(100, [100, 200], false);
    const result = expect(fetchWithTimeout('https://example.test/')).rejects.toBeInstanceOf(ServerSilentError);
    await vi.advanceTimersByTimeAsync(31_000);
    await result;
  });

  it('lets a slow download that keeps going finish', async () => {
    serve(20_000, [20_000, 40_000, 60_000, 80_000]);
    const result = fetchWithTimeout('https://example.test/');
    await vi.advanceTimersByTimeAsync(101_000);
    const res = await result;
    expect([res.status, res.ok, res.headers.get('content-type'), await res.text()]).toEqual([206, true, 'text/x', '0123']);
  });

  it('gives a big upload more time', async () => {
    serve(200_000);
    const result = fetchWithTimeout('https://example.test/', { method: 'POST', body: new Blob([new Uint8Array(8_000_000)]) });
    await vi.advanceTimersByTimeAsync(200_001);
    expect((await result).ok).toBe(true);
  });

  it('passes other failures on', async () => {
    vi.stubGlobal('fetch', async () => {
      throw new TypeError('Failed to fetch');
    });
    await expect(fetchWithTimeout('https://example.test/')).rejects.toBeInstanceOf(TypeError);
  });
});
