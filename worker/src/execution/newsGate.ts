export interface NewsEvent {
  currency: string;
  impact: "LOW" | "MEDIUM" | "HIGH";
  timeUtc: string;
  title: string;
}

export interface NewsStatus {
  healthy: boolean;
  blackoutActive: boolean;
  reason?: string;
}

export function extractSymbolCurrencies(symbol: string): string[] {
  const clean = symbol.replace(/[^A-Z]/gi, "").toUpperCase();
  if (clean.length >= 6) return [clean.slice(0, 3), clean.slice(3, 6)];
  return clean ? [clean] : [];
}

export async function checkNewsGate(params: {
  symbol: string;
  fetchFeed: () => Promise<{ fetchedAtMs: number; events: NewsEvent[] }>;
  nowMs?: number;
  maxFeedAgeMs?: number;
  windowBeforeMs?: number;
  windowAfterMs?: number;
}): Promise<NewsStatus> {
  const now = params.nowMs ?? Date.now();
  const maxFeedAgeMs = params.maxFeedAgeMs ?? 15 * 60_000;
  const beforeMs = params.windowBeforeMs ?? 15 * 60_000;
  const afterMs = params.windowAfterMs ?? 15 * 60_000;

  let feed: { fetchedAtMs: number; events: NewsEvent[] };
  try {
    feed = await params.fetchFeed();
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : String(err);
    return { healthy: false, blackoutActive: false, reason: `News fetch failed: ${message}` };
  }

  if (!feed || !Number.isFinite(feed.fetchedAtMs) ||
      now - feed.fetchedAtMs < 0 || now - feed.fetchedAtMs > maxFeedAgeMs ||
      !Array.isArray(feed.events)) {
    return { healthy: false, blackoutActive: false, reason: "News feed is stale or invalid" };
  }

  const currencies = new Set(extractSymbolCurrencies(params.symbol));
  const blocking = feed.events.find((ev) => {
    if (!ev || ev.impact !== "HIGH" || typeof ev.currency !== "string") return false;
    if (currencies.size > 0 && !currencies.has(ev.currency.toUpperCase())) return false;
    const evTime = Date.parse(ev.timeUtc);
    return Number.isFinite(evTime) && now >= evTime - beforeMs && now <= evTime + afterMs;
  });

  if (blocking) {
    return {
      healthy: true,
      blackoutActive: true,
      reason: `High-impact ${blocking.currency} event: ${blocking.title}`,
    };
  }

  return { healthy: true, blackoutActive: false };
}
