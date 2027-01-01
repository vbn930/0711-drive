import type { FetchLike } from './loader.ts';

/** The 56-chunk tour plus its building, station and ground assets is about 23 MiB decoded. */
export const SESSION_ASSET_CACHE_BYTES = 32 * 1024 * 1024;

interface Download {
  body: Blob | null;
  init: ResponseInit;
}

interface PendingDownload {
  controller: AbortController;
  result: Promise<Download>;
  readers: number;
}

/** Cache complete asset GET bodies. Every reader gets its own consumable response. */
export function createSessionAssetCache(
  transport: FetchLike,
  capacity = SESSION_ASSET_CACHE_BYTES,
) {
  const cached = new Map<string, Download>();
  const pending = new Map<string, PendingDownload>();
  const distinct = new Map<string, number>();
  const lifetime = new AbortController();
  let bytes = 0;
  let distinctBytes = 0;

  function remember(url: string, download: Download): void {
    const size = download.body?.size ?? 0;
    if (download.init.status !== 200 || size === 0 || size > capacity) return;
    if (!distinct.has(url)) {
      distinct.set(url, size);
      distinctBytes += size;
    }
    for (const [oldUrl, old] of cached) {
      if (bytes + size <= capacity) break;
      bytes -= old.body!.size;
      cached.delete(oldUrl);
    }
    cached.set(url, download);
    bytes += size;
  }

  function start(url: string): PendingDownload {
    const controller = new AbortController();
    const { signal } = controller;
    const request: PendingDownload = {
      controller,
      readers: 0,
      result: Promise.resolve().then(async () => {
        signal.throwIfAborted();
        const response = await transport(url, { signal });
        const download: Download = {
          body: response.body === null ? null : await response.blob(),
          init: { status: response.status, statusText: response.statusText, headers: response.headers },
        };
        signal.throwIfAborted();
        remember(url, download);
        return download;
      }).finally(() => {
        if (pending.get(url) === request) pending.delete(url);
      }),
    };
    pending.set(url, request);
    return request;
  }

  const fetchAsset: FetchLike = async (url, init) => {
    lifetime.signal.throwIfAborted();
    const caller = init?.signal;
    caller?.throwIfAborted();
    // Other fetch options can change the response for the same URL.
    if (init && Object.keys(init).some((key) => key !== 'signal')) return transport(url, init);

    const hit = cached.get(url);
    if (hit) {
      cached.delete(url);
      cached.set(url, hit);
      return new Response(hit.body, hit.init);
    }

    const request = pending.get(url) ?? start(url);
    const { signal } = request.controller;
    request.readers++;
    let active = true;
    const release = () => {
      if (!active) return;
      active = false;
      request.readers--;
      if (request.readers === 0 && pending.get(url) === request) {
        pending.delete(url);
        request.controller.abort();
      }
    };
    let onCallerAbort: (() => void) | undefined;
    let onDownloadAbort: (() => void) | undefined;
    try {
      const download = await new Promise<Download>((resolve, reject) => {
        onCallerAbort = () => {
          reject(caller?.reason);
          release();
        };
        onDownloadAbort = () => reject(signal.reason);
        caller?.addEventListener('abort', onCallerAbort, { once: true });
        signal.addEventListener('abort', onDownloadAbort, { once: true });
        void request.result.then(resolve, reject);
      });
      caller?.throwIfAborted();
      signal.throwIfAborted();
      return new Response(download.body, download.init);
    } finally {
      if (onCallerAbort) caller?.removeEventListener('abort', onCallerAbort);
      if (onDownloadAbort) signal.removeEventListener('abort', onDownloadAbort);
      release();
    }
  };

  return {
    fetch: fetchAsset,
    get sizeBytes() { return bytes; },
    get distinctBytes() { return distinctBytes; },
    assetSizes(): { url: string; bytes: number }[] {
      return [...distinct].map(([url, size]) => ({ url, bytes: size }));
    },
    dispose() {
      lifetime.abort();
      for (const request of pending.values()) request.controller.abort();
      pending.clear();
      cached.clear();
      distinct.clear();
      bytes = 0;
      distinctBytes = 0;
    },
  };
}
