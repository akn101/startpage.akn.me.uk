export interface HNStory {
  id: number;
  title: string;
  url?: string;
  score: number;
  by: string;
  descendants: number;
  time: number;
}

export interface HNFeedResult {
  stories: HNStory[];
  fetchedAt: number;
  partialError: boolean;
  fromCache: boolean;
}

export interface ThoughtItem {
  text: string;
  location?: string;
}

export const HN_API_BASE = "https://hacker-news.firebaseio.com/v0";
export const HN_ITEM_BASE = "https://news.ycombinator.com/item?id=";
export const HN_STORY_LIMIT = 8;
export const HN_CACHE_TTL_MS = 5 * 60 * 1000;
export const HN_PARTIAL_CACHE_TTL_MS = 60 * 1000;
export const FEED_TIMEOUT_MS = 6000;
export const THOUGHTS_API_URL = "https://thoughts.akn.me.uk/api/thoughts";
const MAX_THOUGHT_LOCATION_LEN = 80;

type FetchFn = typeof fetch;

class FeedTimeoutError extends Error {
  constructor(timeoutMs: number) {
    super(`Timed out after ${timeoutMs}ms`);
    this.name = "FeedTimeoutError";
  }
}

class FeedHttpError extends Error {
  status: number;
  constructor(status: number) {
    super(`HTTP ${status}`);
    this.name = "FeedHttpError";
    this.status = status;
  }
}

function makeAbortError(): Error {
  const err = new Error("Aborted");
  err.name = "AbortError";
  return err;
}

export function isAbortError(err: unknown): boolean {
  return err instanceof Error && err.name === "AbortError";
}

function raceWithAbort<T>(promise: Promise<T>, signal?: AbortSignal): Promise<T> {
  if (!signal) return promise;
  if (signal.aborted) return Promise.reject(makeAbortError());
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => {
      cleanup();
      reject(makeAbortError());
    };
    const cleanup = () => {
      signal.removeEventListener("abort", onAbort);
    };
    signal.addEventListener("abort", onAbort, { once: true });
    promise.then(
      (value) => {
        cleanup();
        resolve(value);
      },
      (err) => {
        cleanup();
        reject(err);
      }
    );
  });
}

async function fetchJsonWithTimeout(
  url: string,
  fetchImpl: FetchFn,
  signal?: AbortSignal,
  timeoutMs = FEED_TIMEOUT_MS
): Promise<unknown> {
  if (signal?.aborted) throw makeAbortError();

  const controller = new AbortController();
  let timedOut = false;
  const onCallerAbort = () => controller.abort();
  signal?.addEventListener("abort", onCallerAbort, { once: true });
  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, timeoutMs);

  try {
    const res = await fetchImpl(url, {
      signal: controller.signal,
      cache: "no-store",
    });
    if (!res.ok) throw new FeedHttpError(res.status);
    return await res.json();
  } catch (err) {
    if (timedOut) throw new FeedTimeoutError(timeoutMs);
    if (signal?.aborted) throw makeAbortError();
    throw err;
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener("abort", onCallerAbort);
  }
}

export function safeExternalHttpUrl(raw: unknown): string | undefined {
  if (typeof raw !== "string") return undefined;
  const trimmed = raw.trim();
  if (!trimmed || trimmed.startsWith("//")) return undefined;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
      return undefined;
    }
    return parsed.toString();
  } catch {
    return undefined;
  }
}

export function safeHnUrl(raw: unknown, id: number): string {
  const external = safeExternalHttpUrl(raw);
  if (external) return external;
  if (Number.isSafeInteger(id) && id > 0) return `${HN_ITEM_BASE}${id}`;
  return "https://news.ycombinator.com";
}

export function extractHnDomain(url?: string): string {
  const safe = safeExternalHttpUrl(url);
  if (!safe) return "news.ycombinator.com";
  try {
    return new URL(safe).hostname.replace(/^www\./i, "");
  } catch {
    return "news.ycombinator.com";
  }
}

export function formatHnTimeAgo(unixSec: number, nowMs = Date.now(), compact = false): string {
  if (!Number.isFinite(unixSec) || unixSec <= 0) return "";
  const elapsedSec = Math.max(0, nowMs / 1000 - unixSec);
  const hours = Math.floor(elapsedSec / 3600);
  if (hours < 1) return compact ? "<1h" : "< 1h";
  if (hours < 24) return `${hours}h`;
  return `${Math.floor(hours / 24)}d`;
}

export function parseHnIds(raw: unknown, limit = HN_STORY_LIMIT): number[] {
  if (!Array.isArray(raw) || limit <= 0) return [];
  const seen = new Set<number>();
  const ids: number[] = [];
  for (const entry of raw) {
    if (typeof entry !== "number" || !Number.isSafeInteger(entry) || entry <= 0) continue;
    if (seen.has(entry)) continue;
    seen.add(entry);
    ids.push(entry);
    if (ids.length >= limit) break;
  }
  return ids;
}

export function parseHnStory(raw: unknown): HNStory | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const obj = raw as Record<string, unknown>;
  if (obj.deleted === true || obj.dead === true) return null;

  const id = obj.id;
  if (typeof id !== "number" || !Number.isSafeInteger(id) || id <= 0) return null;

  const title = typeof obj.title === "string" ? obj.title.trim() : "";
  if (!title) return null;

  const score =
    typeof obj.score === "number" && Number.isFinite(obj.score) && obj.score >= 0
      ? Math.floor(obj.score)
      : 0;
  const descendants =
    typeof obj.descendants === "number" &&
    Number.isFinite(obj.descendants) &&
    obj.descendants >= 0
      ? Math.floor(obj.descendants)
      : 0;
  const time = typeof obj.time === "number" && Number.isFinite(obj.time) && obj.time > 0 ? obj.time : 0;
  const by = typeof obj.by === "string" ? obj.by.trim() : "";
  const url = safeExternalHttpUrl(obj.url);

  return { id, title, url, score, by, descendants, time };
}

interface HnCacheEntry {
  stories: HNStory[];
  fetchedAt: number;
  partialError: boolean;
  limit: number;
}

let hnCache: HnCacheEntry | null = null;
const hnInFlight = new Map<number, Promise<Omit<HNFeedResult, "fromCache">>>();

export function clearHnCache(): void {
  hnCache = null;
  hnInFlight.clear();
}

function cloneStories(stories: HNStory[]): HNStory[] {
  return stories.map((story) => ({ ...story }));
}

async function loadHnUncached(
  limit: number,
  fetchImpl: FetchFn,
  nowMs: number,
  timeoutMs: number,
  signal?: AbortSignal
): Promise<Omit<HNFeedResult, "fromCache">> {
  const rawIds = await fetchJsonWithTimeout(
    `${HN_API_BASE}/topstories.json`,
    fetchImpl,
    signal,
    timeoutMs
  );
  if (!Array.isArray(rawIds)) {
    throw new Error("Invalid Hacker News top stories payload");
  }

  const topIds = parseHnIds(rawIds, limit);
  if (topIds.length === 0) {
    return { stories: [], fetchedAt: nowMs, partialError: false };
  }

  const settled = await Promise.allSettled(
    topIds.map((id) =>
      fetchJsonWithTimeout(`${HN_API_BASE}/item/${id}.json`, fetchImpl, signal, timeoutMs)
    )
  );
  if (signal?.aborted) throw makeAbortError();

  const stories: HNStory[] = [];
  let failedCount = 0;

  for (const item of settled) {
    if (item.status === "rejected") {
      failedCount += 1;
      continue;
    }
    const parsed = parseHnStory(item.value);
    if (parsed) stories.push(parsed);
  }

  if (stories.length === 0 && failedCount > 0) {
    throw new Error("Failed to load Hacker News stories");
  }

  return {
    stories,
    fetchedAt: nowMs,
    partialError: failedCount > 0,
  };
}

export interface FetchHnOptions {
  signal?: AbortSignal;
  force?: boolean;
  fetchImpl?: FetchFn;
  nowMs?: number;
  limit?: number;
  timeoutMs?: number;
}

export async function fetchTopHnStories(opts: FetchHnOptions = {}): Promise<HNFeedResult> {
  const {
    signal,
    force = false,
    fetchImpl = fetch,
    nowMs = Date.now(),
    limit = HN_STORY_LIMIT,
    timeoutMs = FEED_TIMEOUT_MS,
  } = opts;

  if (signal?.aborted) throw makeAbortError();

  if (!force && hnCache && hnCache.limit >= limit) {
    const ttl = hnCache.partialError ? HN_PARTIAL_CACHE_TTL_MS : HN_CACHE_TTL_MS;
    if (nowMs - hnCache.fetchedAt < ttl) {
      return {
        stories: cloneStories(hnCache.stories.slice(0, limit)),
        fetchedAt: hnCache.fetchedAt,
        partialError: hnCache.partialError,
        fromCache: true,
      };
    }
  }

  // Only share in-flight requests for the default global fetch so tests/custom fetchImpl stay isolated.
  const canShare = !force && fetchImpl === fetch;
  if (!canShare) {
    const result = await loadHnUncached(limit, fetchImpl, nowMs, timeoutMs, signal);
    if (result.stories.length > 0 || !result.partialError) {
      hnCache = {
        stories: cloneStories(result.stories),
        fetchedAt: result.fetchedAt,
        partialError: result.partialError,
        limit,
      };
    }
    return {
      stories: cloneStories(result.stories),
      fetchedAt: result.fetchedAt,
      partialError: result.partialError,
      fromCache: false,
    };
  }

  let shared = hnInFlight.get(limit);
  if (!shared) {
    let task: Promise<Omit<HNFeedResult, "fromCache">> | null = null;
    task = (async () => {
      try {
        const result = await loadHnUncached(limit, fetchImpl, nowMs, timeoutMs);
        if (result.stories.length > 0 || !result.partialError) {
          hnCache = {
            stories: cloneStories(result.stories),
            fetchedAt: result.fetchedAt,
            partialError: result.partialError,
            limit,
          };
        }
        return result;
      } finally {
        if (task && hnInFlight.get(limit) === task) hnInFlight.delete(limit);
      }
    })();

    hnInFlight.set(limit, task);
    shared = task;
  }

  const result = await raceWithAbort(shared, signal);
  return {
    stories: cloneStories(result.stories),
    fetchedAt: result.fetchedAt,
    partialError: result.partialError,
    fromCache: false,
  };
}

export function parseThoughtsPayload(raw: unknown): ThoughtItem[] {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    throw new Error("Invalid thoughts payload");
  }
  const obj = raw as Record<string, unknown>;
  const hasItems = Array.isArray(obj.items);
  const hasThoughts = Array.isArray(obj.thoughts);
  if (!hasItems && !hasThoughts) {
    throw new Error("Invalid thoughts payload");
  }

  if (hasItems) {
    const parsedItems: ThoughtItem[] = [];
    for (const entry of obj.items as unknown[]) {
      if (!entry || typeof entry !== "object" || Array.isArray(entry)) continue;
      const item = entry as Record<string, unknown>;
      const text = typeof item.text === "string" ? item.text.trim() : "";
      if (!text) continue;
      const rawLoc = typeof item.location === "string" ? item.location.trim() : "";
      const location = rawLoc ? rawLoc.slice(0, MAX_THOUGHT_LOCATION_LEN) : undefined;
      parsedItems.push(location ? { text, location } : { text });
    }
    if (parsedItems.length > 0) return parsedItems;
  }

  if (hasThoughts) {
    const parsedThoughts: ThoughtItem[] = [];
    for (const entry of obj.thoughts as unknown[]) {
      if (typeof entry !== "string") continue;
      const text = entry.trim();
      if (!text) continue;
      parsedThoughts.push({ text });
    }
    return parsedThoughts;
  }

  return [];
}

export interface FetchThoughtsOptions {
  signal?: AbortSignal;
  fetchImpl?: FetchFn;
  timeoutMs?: number;
}

export async function fetchThoughts(opts: FetchThoughtsOptions = {}): Promise<ThoughtItem[]> {
  const { signal, fetchImpl = fetch, timeoutMs = FEED_TIMEOUT_MS } = opts;
  const raw = await fetchJsonWithTimeout(THOUGHTS_API_URL, fetchImpl, signal, timeoutMs);
  return parseThoughtsPayload(raw);
}

export function normalizeFeedError(
  label: string,
  err: unknown,
  hasCachedData: boolean
): string {
  const suffix = hasCachedData ? " — showing saved" : "";
  if (err instanceof FeedTimeoutError) {
    return `${label} timed out${suffix}`;
  }
  if (err instanceof FeedHttpError) {
    return `${label} unavailable (${err.status})${suffix}`;
  }
  return `Couldn't reach ${label}${suffix}`;
}
