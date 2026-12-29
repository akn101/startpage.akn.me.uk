import { describe, it, expect, beforeEach, vi } from "vitest";
import { FakeDb } from "./fake-db";
import {
  normalizePhotoError,
  normalizeStoragePath,
  parsePhotosPayload,
  resolvePhotoRows,
  safePhotoUrl,
  stepPhotoIndex,
} from "@/lib/photos";
import {
  MAX_SEARCH_QUERY_LENGTH,
  dedupeSearchQueries,
  parseSearchHistory,
  prependUniqueSearchQuery,
  validateSearchQuery,
} from "@/lib/searches";

const mockDb = new FakeDb();
let mockAuthed = false;
let mockUid: string | null = null;
let mockSignResult: {
  data: Array<{ path: string | null; signedUrl: string | null }> | null;
  error: { message: string } | null;
} | "throw" = { data: [], error: null };
let capturedSignedPaths: string[] = [];

const storageMock = {
  from: () => ({
    createSignedUrls: async (paths: string[], _expiresIn: number) => {
      capturedSignedPaths = [...paths];
      if (mockSignResult === "throw") throw new Error("storage boom");
      return mockSignResult;
    },
  }),
};

vi.mock("@/lib/supabase-server", () => ({
  db: Object.assign(mockDb, { storage: storageMock }),
}));

vi.mock("@/lib/auth", () => ({
  NO_STORE: { "Cache-Control": "no-store, private" } as const,
  isAuthenticated: async () => mockAuthed,
  getUid: async () => mockUid,
  requireUid: async () =>
    mockUid
      ? { uid: mockUid }
      : Response.json(
          { error: "Unauthorized" },
          { status: 401, headers: { "Cache-Control": "no-store, private" } },
        ),
}));

const loadPhotosRoute = async () => import("@/app/api/data/photos/route");
const loadSearchesRoute = async () => import("@/app/api/data/searches/route");

beforeEach(() => {
  mockDb.tables = {};
  mockDb.failNext = null;
  mockAuthed = false;
  mockUid = null;
  mockSignResult = { data: [], error: null };
  capturedSignedPaths = [];
});

describe("lib/photos helpers", () => {
  it("validates http/https URLs and rejects unsafe schemes", () => {
    expect(safePhotoUrl("https://cdn.example.com/a.jpg?sig=1&exp=2")).toBe(
      "https://cdn.example.com/a.jpg?sig=1&exp=2",
    );
    expect(safePhotoUrl("http://localhost:3000/test.png")).toBe("http://localhost:3000/test.png");
    expect(safePhotoUrl("javascript:alert(1)")).toBeNull();
    expect(safePhotoUrl("data:image/svg+xml,<svg/>")).toBeNull();
    expect(safePhotoUrl("//evil.example.com/x.png")).toBeNull();
    expect(safePhotoUrl("folder/pic.jpg")).toBeNull();
    expect(safePhotoUrl("https://example.com/\nfoo")).toBeNull();
  });

  it("accepts only safe relative storage paths", () => {
    expect(normalizeStoragePath("trips/london-2026.jpg")).toBe("trips/london-2026.jpg");
    expect(normalizeStoragePath("  photo.webp  ")).toBe("photo.webp");
    expect(normalizeStoragePath("javascript:alert(1)")).toBeNull();
    expect(normalizeStoragePath("https://example.com/a.jpg")).toBeNull();
    expect(normalizeStoragePath("//evil.example.com/a.jpg")).toBeNull();
    expect(normalizeStoragePath("/abs/path.jpg")).toBeNull();
    expect(normalizeStoragePath("../secret.jpg")).toBeNull();
    expect(normalizeStoragePath("trips/../secret.jpg")).toBeNull();
    expect(normalizeStoragePath("trips\\secret.jpg")).toBeNull();
  });

  it("resolves rows against signed URLs and drops unsigned or unsafe entries", () => {
    const resolved = resolvePhotoRows(
      [
        { id: "1", url: "https://cdn.example.com/public.jpg", caption: "  London  ", is_public: true },
        { id: "2", url: "private/cat.jpg", caption: "", is_public: false },
        { id: "3", url: "private/missing.jpg", is_public: false },
        { id: "4", url: "javascript:alert(1)", is_public: true },
        { id: "", url: "https://cdn.example.com/no-id.jpg" },
      ],
      {
        "private/cat.jpg": "https://storage.example.com/signed/cat.jpg?token=abc",
      },
    );
    expect(resolved).toEqual([
      { id: "1", url: "https://cdn.example.com/public.jpg", caption: "London", is_public: true },
      {
        id: "2",
        url: "https://storage.example.com/signed/cat.jpg?token=abc",
        is_public: false,
      },
    ]);
  });

  it("parses API payloads, wraps indices, and normalizes errors", () => {
    expect(parsePhotosPayload(null)).toBeNull();
    expect(parsePhotosPayload({ photos: "bad" })).toBeNull();
    expect(
      parsePhotosPayload({
        photos: [
          { id: "a", url: "https://cdn.example.com/1.jpg" },
          { id: "b", url: "javascript:void(0)" },
        ],
        signingError: true,
      }),
    ).toEqual({
      photos: [{ id: "a", url: "https://cdn.example.com/1.jpg" }],
      signingError: true,
    });

    expect(stepPhotoIndex(0, -1, 3)).toBe(2);
    expect(stepPhotoIndex(2, 1, 3)).toBe(0);
    expect(stepPhotoIndex(5, 0, 2)).toBe(1);
    expect(stepPhotoIndex(2, 1, 0)).toBe(0);

    expect(normalizePhotoError(401, null)).toBe("Sign in to load photos");
    expect(normalizePhotoError(423, null)).toBe("Unlock PIN to load photos");
    expect(normalizePhotoError(500, { error: "DB offline" })).toBe("DB offline");
    expect(normalizePhotoError(502, null)).toBe("HTTP 502");
  });
});

describe("lib/searches helpers", () => {
  it("validates query type, emptiness, control chars, and length bounds", () => {
    expect(validateSearchQuery("  cloudflare dns  ")).toEqual({
      ok: true,
      query: "cloudflare dns",
    });
    expect(validateSearchQuery("").ok).toBe(false);
    expect(validateSearchQuery("   ").ok).toBe(false);
    expect(validateSearchQuery(42).ok).toBe(false);
    expect(validateSearchQuery("hello\u0000world").ok).toBe(false);
    expect(validateSearchQuery("a".repeat(MAX_SEARCH_QUERY_LENGTH + 1)).ok).toBe(false);
    expect(validateSearchQuery("a".repeat(MAX_SEARCH_QUERY_LENGTH)).ok).toBe(true);
  });

  it("parses history, deduplicates case-insensitively, and prepends unique items", () => {
    const history = parseSearchHistory([
      { query: "Slate Docs", created_at: "2026-12-29T01:00:00Z" },
      { query: "   " },
      { query: "slate docs", created_at: "2026-12-28T01:00:00Z" },
      { query: "Weather Radar", created_at: "2026-12-27T01:00:00Z" },
      null,
    ]);
    expect(history).toEqual([
      { query: "Slate Docs", created_at: "2026-12-29T01:00:00Z" },
      { query: "slate docs", created_at: "2026-12-28T01:00:00Z" },
      { query: "Weather Radar", created_at: "2026-12-27T01:00:00Z" },
    ]);
    expect(dedupeSearchQueries(history)).toEqual(["Slate Docs", "Weather Radar"]);
    expect(prependUniqueSearchQuery(["Slate Docs", "Weather Radar"], "weather radar")).toEqual([
      "weather radar",
      "Slate Docs",
    ]);
    expect(prependUniqueSearchQuery(["Slate Docs"], "   ")).toEqual(["Slate Docs"]);
  });
});

describe("/api/data/photos route hardening", () => {
  it("filters to public photos when signed out and always emits no-store", async () => {
    mockDb.seed("photos", [
      { id: "pub", url: "https://cdn.example.com/pub.jpg", caption: "Public", is_public: true, active: true },
      { id: "priv", url: "private/secret.jpg", caption: "Private", is_public: false, active: true },
      { id: "off", url: "https://cdn.example.com/off.jpg", caption: "Off", is_public: true, active: false },
      { id: "bad", url: "javascript:alert(1)", caption: "Bad", is_public: true, active: true },
    ]);
    const { GET } = await loadPhotosRoute();
    const res = await GET();
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe("no-store, private");
    expect(capturedSignedPaths).toEqual([]);
    expect(await res.json()).toEqual({
      photos: [{ id: "pub", url: "https://cdn.example.com/pub.jpg", caption: "Public", is_public: true }],
    });
  });

  it("deduplicates storage paths, signs private photos, and drops unsigned paths cleanly", async () => {
    mockAuthed = true;
    mockDb.seed("photos", [
      { id: "p1", url: "private/a.jpg", caption: "A", is_public: false, active: true },
      { id: "p2", url: "private/a.jpg", caption: "A dup", is_public: false, active: true },
      { id: "p3", url: "private/missing.jpg", caption: "Missing", is_public: false, active: true },
      { id: "p4", url: "../traversal.jpg", caption: "Nope", is_public: false, active: true },
    ]);
    mockSignResult = {
      data: [{ path: "private/a.jpg", signedUrl: "https://storage.example.com/a.jpg?tok=1" }],
      error: null,
    };

    const { GET } = await loadPhotosRoute();
    const res = await GET();
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe("no-store, private");
    expect(capturedSignedPaths).toEqual(["private/a.jpg", "private/missing.jpg"]);
    expect(await res.json()).toEqual({
      photos: [
        { id: "p1", url: "https://storage.example.com/a.jpg?tok=1", caption: "A", is_public: false },
        { id: "p2", url: "https://storage.example.com/a.jpg?tok=1", caption: "A dup", is_public: false },
      ],
      signingError: true,
    });
  });

  it("handles signing exceptions and DB errors with no-store headers", async () => {
    mockAuthed = true;
    mockDb.seed("photos", [
      { id: "pub", url: "https://cdn.example.com/pub.jpg", is_public: true, active: true },
      { id: "priv", url: "private/b.jpg", is_public: false, active: true },
    ]);
    mockSignResult = "throw";

    const { GET } = await loadPhotosRoute();
    const partial = await GET();
    expect(partial.status).toBe(200);
    expect(partial.headers.get("cache-control")).toBe("no-store, private");
    expect(await partial.json()).toEqual({
      photos: [{ id: "pub", url: "https://cdn.example.com/pub.jpg", is_public: true }],
      signingError: true,
    });

    mockDb.failNext = "db offline";
    const errRes = await GET();
    expect(errRes.status).toBe(500);
    expect(errRes.headers.get("cache-control")).toBe("no-store, private");
  });
});

describe("/api/data/searches route hardening", () => {
  it("returns empty array with no-store on signed-out GET and enforces 401 on signed-out POST", async () => {
    const { GET, POST } = await loadSearchesRoute();
    const getRes = await GET();
    expect(getRes.status).toBe(200);
    expect(getRes.headers.get("cache-control")).toBe("no-store, private");
    expect(await getRes.json()).toEqual({ searches: [] });

    const postRes = await POST(
      new Request("http://t/api/data/searches", {
        method: "POST",
        body: JSON.stringify({ query: "test" }),
      }),
    );
    expect(postRes.status).toBe(401);
    expect(postRes.headers.get("cache-control")).toBe("no-store, private");
  });

  it("validates malformed JSON, non-object bodies, and invalid queries with 400 + no-store", async () => {
    mockUid = "owner";
    const { POST } = await loadSearchesRoute();

    for (const body of ["{", "[]", JSON.stringify({ query: "   " }), JSON.stringify({ query: 123 })]) {
      const res = await POST(new Request("http://t/api/data/searches", { method: "POST", body }));
      expect(res.status).toBe(400);
      expect(res.headers.get("cache-control")).toBe("no-store, private");
    }

    const tooLong = await POST(
      new Request("http://t/api/data/searches", {
        method: "POST",
        body: JSON.stringify({ query: "x".repeat(MAX_SEARCH_QUERY_LENGTH + 1) }),
      }),
    );
    expect(tooLong.status).toBe(400);
    expect(tooLong.headers.get("cache-control")).toBe("no-store, private");
  });

  it("scopes GET/POST to the signed-in user and surfaces DB errors instead of faking success", async () => {
    mockUid = "owner";
    mockDb.seed("searches", [
      { query: "other-user-query", created_at: "2026-12-29T01:00:00Z", user_id: "someone-else" },
      { query: "Vitest docs", created_at: "2026-12-29T02:00:00Z", user_id: "owner" },
    ]);
    const { GET, POST } = await loadSearchesRoute();

    const getRes = await GET();
    expect(getRes.status).toBe(200);
    expect(getRes.headers.get("cache-control")).toBe("no-store, private");
    expect(await getRes.json()).toEqual({
      searches: [{ query: "Vitest docs", created_at: "2026-12-29T02:00:00Z" }],
    });

    const okPost = await POST(
      new Request("http://t/api/data/searches", {
        method: "POST",
        body: JSON.stringify({ query: "  Next.js caching  " }),
      }),
    );
    expect(okPost.status).toBe(200);
    expect(okPost.headers.get("cache-control")).toBe("no-store, private");
    expect(await okPost.json()).toEqual({ ok: true, query: "Next.js caching" });
    expect(mockDb.rows("searches").filter((r) => r.user_id === "owner").map((r) => r.query)).toContain(
      "Next.js caching",
    );

    mockDb.failNext = "select failed";
    const getErr = await GET();
    expect(getErr.status).toBe(500);
    expect(getErr.headers.get("cache-control")).toBe("no-store, private");

    mockDb.failNext = "insert failed";
    const postErr = await POST(
      new Request("http://t/api/data/searches", {
        method: "POST",
        body: JSON.stringify({ query: "retry me" }),
      }),
    );
    expect(postErr.status).toBe(500);
    expect(postErr.headers.get("cache-control")).toBe("no-store, private");
  });
});
