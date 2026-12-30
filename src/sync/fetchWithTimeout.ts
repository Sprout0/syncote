/** Longest silence before a request is given up */
const SILENCE_MS = 30_000;
/** Nothing is heard during an upload, so it gets time for its size: 200 kbit/s at the least */
const SLOWEST_UPLOAD_BYTES_PER_MS = 25;

export class ServerSilentError extends Error {
  constructor() {
    super('서버가 응답하지 않습니다.');
    this.name = 'ServerSilentError';
  }
}

function bodySize(body: BodyInit | null | undefined): number {
  if (typeof body === 'string') return body.length * 2;
  return body instanceof Blob ? body.size : 0;
}

/**
 * `fetch` that does not wait for ever: a request nobody answers, or a download that stops halfway,
 * fails after a while. A slow download may take as long as it needs while something keeps arriving.
 */
export async function fetchWithTimeout(url: string, init: RequestInit = {}): Promise<Response> {
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  /** `work`, unless it takes longer than `ms` */
  const within = async <T>(ms: number, work: Promise<T>): Promise<T> => {
    try {
      return await Promise.race([
        work,
        new Promise<never>((_, reject) => {
          timer = setTimeout(() => {
            reject(new ServerSilentError());
            controller.abort();
          }, ms);
        }),
      ]);
    } finally {
      clearTimeout(timer);
    }
  };

  const patience = SILENCE_MS + bodySize(init.body) / SLOWEST_UPLOAD_BYTES_PER_MS;
  const res = await within(patience, fetch(url, { ...init, signal: controller.signal }));
  const reader = res.body?.getReader?.();
  if (!reader) return res;

  const pieces: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await within(SILENCE_MS, reader.read());
    if (done) break;
    pieces.push(value);
    size += value.length;
  }
  const body = new Uint8Array(size);
  let at = 0;
  for (const piece of pieces) {
    body.set(piece, at);
    at += piece.length;
  }
  // 204 and the like must not have a body
  return new Response(size ? body : null, { status: res.status, statusText: res.statusText, headers: res.headers });
}
