/** One completed HTTP request observed during the budgets tour. */
export interface AssetTransfer {
  url: string;
  /** `requestfinished` fired; aborted or failed requests stay false. */
  completed: boolean;
  /** HTTP status; 304 carries headers only. */
  status: number;
  /** Response body bytes that crossed the network; 0 for 304, cache and aborts. */
  bodyBytes: number;
  /** Served from the browser cache without a network body. */
  fromCache?: boolean;
}

export function isWorldAssetUrl(raw: string, origin?: string): boolean {
  try {
    const url = new URL(raw);
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return false;
    if (origin && url.origin !== origin) return false;
    return url.pathname.startsWith('/world/');
  } catch {
    return false;
  }
}

/** World asset URLs whose complete response body crossed the network more than once. */
export function repeatedWorldAssetTransfers(
  transfers: readonly AssetTransfer[],
  origin?: string,
): string[] {
  const counts = new Map<string, number>();
  for (const transfer of transfers) {
    if (!transfer.completed || transfer.fromCache) continue;
    if (transfer.status !== 200 || !(transfer.bodyBytes > 0)) continue;
    if (!isWorldAssetUrl(transfer.url, origin)) continue;
    counts.set(transfer.url, (counts.get(transfer.url) ?? 0) + 1);
  }
  return [...counts].filter(([, count]) => count > 1).map(([url]) => url);
}
