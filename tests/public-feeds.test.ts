import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  clearHnCache,
  extractHnDomain,
  fetchThoughts,
  fetchTopHnStories,
  formatHnTimeAgo,
  isAbortError,
  normalizeFeedError,
  parseHnIds,
  parseHnStory,
  parseThoughtsPayload,
  safeExternalHttpUrl,
  safeHnUrl,
  HN_CACHE_TTL_MS,
  HN_PARTIAL_CACHE_TTL_MS,
} from "@/lib/public-feeds";

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

describe("public-feeds URL, domain, and time helpers", () => {
  it("allows only http/https external URLs and falls back safely for HN items", () => {
    expect(safeExternalHttpUrl("  https://example.com/post?a=1 ")).toBe(
      "https://example.com/post?a=1"
    );
    expect(safeExternalHttpUrl("http://news.example.org")).toBe("http://news.example.org/");
    expect(safeExternalHttpUrl("javascript:alert(1)")).toBeUndefined();
    expect(safeExternalHttpUrl("data:text/html,hi")).toBeUndefined();
    expect(safeExternalHttpUrl("//evil.example/x")).toBeUndefined();
    expect(safeExternalHttpUrl("not-a-url")).toBeUndefined();

    expect(safeHnUrl("javascript:alert(1)", 42)).toBe("https://news.ycombinator.com/item?id=42");
    expect(safeHnUrl(undefined, 99)).toBe("https://news.ycombinator.com/item?id=99");
    expect(safeHnUrl(undefined, -1)).toBe("https://news.ycombinator.com");
  });

  it("extracts normalized hostnames without www prefix", () => {
    expect(extractHnDomain("https://www.bbc.co.uk/news")).toBe("bbc.co.uk");
    expect(extractHnDomain("https://blog.example.com/a")).toBe("blog.example.com");
    expect(extractHnDomain(undefined)).toBe("news.ycombinator.com");
    expect(extractHnDomain("javascript:void(0)")).toBe("news.ycombinator.com");
  });

  it("formats Unix ages safely including future and invalid timestamps", () => {
    const nowMs = 1_800_000_000_000;
    const nowSec = nowMs / 1000;
    expect(formatHnTimeAgo(nowSec + 600, nowMs)).toBe("< 1h");
    expect(formatHnTimeAgo(nowSec + 600, nowMs, true)).toBe("<1h");
    expect(formatHnTimeAgo(nowSec - 3 * 3600, nowMs)).toBe("3h");
    expect(formatHnTimeAgo(nowSec - 49 * 3600, nowMs)).toBe("2d");
    expect(formatHnTimeAgo(0, nowMs)).toBe("");
    expect(formatHnTimeAgo(Number.NaN, nowMs)).toBe("");
  });
});

describe("Hacker News parsing and fetching", () => {
  beforeEach(() => {
    clearHnCache();
    vi.restoreAllMocks();
  });

  it("deduplicates and validates HN ID lists", () => {
    expect(parseHnIds([10, 10, -5, 1.5, "20", 20, 30, 40], 3)).toEqual([10, 20, 30]);
    expect(parseHnIds({ bad: true })).toEqual([]);
  });

  it("parses valid stories and rejects deleted, dead, malformed, or unsafe items", () => {
    expect(
      parseHnStory({
        id: 1,
        title: "  Show HN: Auracare notes  ",
        url: "https://example.com/auracare",
        score: 120.7,
        by: " akn ",
        descendants: 34,
        time: 1_799_990_000,
      })
    ).toEqual({
      id: 1,
      title: "Show HN: Auracare notes",
      url: "https://example.com/auracare",
      score: 120,
      by: "akn",
      descendants: 34,
      time: 1_799_990_000,
    });

    expect(
      parseHnStory({
        id: 2,
        title: "Unsafe link",
        url: "javascript:alert(1)",
        score: -10,
        descendants: Number.NaN,
      })
    ).toEqual({
      id: 2,
      title: "Unsafe link",
      url: undefined,
      score: 0,
      by: "",
      descendants: 0,
      time: 0,
    });

    expect(parseHnStory({ id: 3, title: "Deleted", deleted: true })).toBeNull();
    expect(parseHnStory({ id: 4, title: "Dead", dead: true })).toBeNull();
    expect(parseHnStory({ id: 5, title: "   " })).toBeNull();
    expect(parseHnStory(null)).toBeNull();
  });

  it("caches successful fetches, bypasses on force, and deduplicates default global fetch", async () => {
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = String(input);
      if (url.endsWith("/topstories.json")) return jsonResponse([101, 102]);
      if (url.endsWith("/item/101.json")) {
        return jsonResponse({
          id: 101,
          title: "Story 101",
          url: "https://example.com/101",
          score: 50,
          by: "alice",
          descendants: 5,
          time: 1_799_990_000,
        });
      }
      if (url.endsWith("/item/102.json")) {
        return jsonResponse({
          id: 102,
          title: "Story 102",
          score: 12,
          by: "bob",
          descendants: 1,
          time: 1_799_990_100,
        });
      }
      return jsonResponse({}, 404);
    });

    const t0 = 1_800_000_000_000;
    const [a, b] = await Promise.all([
      fetchTopHnStories({ nowMs: t0 }),
      fetchTopHnStories({ nowMs: t0 }),
    ]);

    expect(a.stories).toHaveLength(2);
    expect(b.stories).toHaveLength(2);
    expect(a.fromCache).toBe(false);
    expect(b.fromCache).toBe(false);
    expect(fetchSpy).toHaveBeenCalledTimes(3);

    const cached = await fetchTopHnStories({ nowMs: t0 + HN_CACHE_TTL_MS - 1000 });
    expect(cached.fromCache).toBe(true);
    expect(fetchSpy).toHaveBeenCalledTimes(3);

    const forced = await fetchTopHnStories({ nowMs: t0 + 1000, force: true });
    expect(forced.fromCache).toBe(false);
    expect(fetchSpy).toHaveBeenCalledTimes(6);
  });

  it("handles partial item failures gracefully with shorter cache TTL", async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.endsWith("/topstories.json")) return jsonResponse([1, 2]);
      if (url.endsWith("/item/1.json")) {
        return jsonResponse({ id: 1, title: "Surviving story", score: 10, time: 1_799_990_000 });
      }
      return jsonResponse({ error: "boom" }, 500);
    }) as unknown as typeof fetch;

    const t0 = 1_800_000_000_000;
    const first = await fetchTopHnStories({ fetchImpl: fetchMock, nowMs: t0 });
    expect(first.stories.map((s) => s.id)).toEqual([1]);
    expect(first.partialError).toBe(true);

    const withinShortTtl = await fetchTopHnStories({
      fetchImpl: fetchMock,
      nowMs: t0 + HN_PARTIAL_CACHE_TTL_MS - 1000,
    });
    expect(withinShortTtl.fromCache).toBe(true);

    const afterShortTtl = await fetchTopHnStories({
      fetchImpl: fetchMock,
      nowMs: t0 + HN_PARTIAL_CACHE_TTL_MS + 1000,
    });
    expect(afterShortTtl.fromCache).toBe(false);
  });

  it("throws when topstories fails or all items fail", async () => {
    const badIds = vi.fn(async () => jsonResponse({}, 503)) as unknown as typeof fetch;
    await expect(fetchTopHnStories({ fetchImpl: badIds })).rejects.toThrow("HTTP 503");

    const allBadItems = vi.fn(async (input: RequestInfo | URL) => {
      if (String(input).endsWith("/topstories.json")) return jsonResponse([1, 2]);
      return jsonResponse({}, 502);
    }) as unknown as typeof fetch;
    await expect(fetchTopHnStories({ fetchImpl: allBadItems })).rejects.toThrow(
      "Failed to load Hacker News stories"
    );
  });

  it("aborts cleanly when caller AbortSignal fires", async () => {
    const controller = new AbortController();
    const fetchMock = vi.fn(
      (_url: RequestInfo | URL, init?: RequestInit) =>
        new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener("abort", () => {
            const abortErr = new Error("Aborted");
            abortErr.name = "AbortError";
            reject(abortErr);
          });
        })
    ) as unknown as typeof fetch;

    const promise = fetchTopHnStories({
      fetchImpl: fetchMock,
      signal: controller.signal,
      timeoutMs: 1000,
    });
    controller.abort();
    await expect(promise).rejects.toSatisfy(isAbortError);
  });
});

describe("Thoughts parsing, fetching, and error wording", () => {
  it("prefers structured items with trimmed locations and falls back to thoughts strings", () => {
    expect(
      parseThoughtsPayload({
        items: [
          { text: "  Hello AuraCast  ", location: "  London, UK  " },
          { text: "   ", location: "Ignored" },
          { text: "No location", location: "   " },
        ],
        thoughts: ["Fallback"],
      })
    ).toEqual([
      { text: "Hello AuraCast", location: "London, UK" },
      { text: "No location" },
    ]);

    expect(
      parseThoughtsPayload({
        items: [{ text: "" }],
        thoughts: ["  First note ", 123, "", "Second note"],
      })
    ).toEqual([{ text: "First note" }, { text: "Second note" }]);

    expect(parseThoughtsPayload({ thoughts: [] })).toEqual([]);
    expect(() => parseThoughtsPayload([])).toThrow("Invalid thoughts payload");
    expect(() => parseThoughtsPayload({ unexpected: true })).toThrow("Invalid thoughts payload");
  });

  it("fetches thoughts with res.ok validation and surfaces HTTP/timeout errors clearly", async () => {
    const okFetch = vi.fn(async () =>
      jsonResponse({ items: [{ text: "Note", location: "Hong Kong" }] })
    ) as unknown as typeof fetch;
    await expect(fetchThoughts({ fetchImpl: okFetch })).resolves.toEqual([
      { text: "Note", location: "Hong Kong" },
    ]);

    const failFetch = vi.fn(async () => jsonResponse({}, 502)) as unknown as typeof fetch;
    await expect(fetchThoughts({ fetchImpl: failFetch })).rejects.toSatisfy((err: unknown) =>
      normalizeFeedError("Thoughts", err, true).includes("502")
    );

    const slowFetch = vi.fn(
      (_url: RequestInfo | URL, init?: RequestInit) =>
        new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener("abort", () => {
            const abortErr = new Error("Aborted");
            abortErr.name = "AbortError";
            reject(abortErr);
          });
        })
    ) as unknown as typeof fetch;
    await expect(fetchThoughts({ fetchImpl: slowFetch, timeoutMs: 15 })).rejects.toSatisfy(
      (err: unknown) =>
        normalizeFeedError("Thoughts", err, false) === "Thoughts timed out"
    );
  });
});
