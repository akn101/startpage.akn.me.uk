import { describe, it, expect, beforeEach, vi } from "vitest";
import { NextRequest } from "next/server";
import {
  MAX_NOTIFY_BODY_LEN,
  MAX_NOTIFY_TITLE_LEN,
  appendVisibleToasts,
  collectNewNotifications,
  parseNotificationsResponse,
  parseSinceParam,
  validateNotifyInput,
} from "@/lib/notifications";
import { fake, mockDb } from "./helpers";

let mockAuthed = false;
vi.mock("@/lib/auth", () => ({
  NO_STORE: { "Cache-Control": "no-store, private" },
  requireAuth: async () =>
    mockAuthed
      ? null
      : Response.json(
          { error: "Unauthorized" },
          { status: 401, headers: { "Cache-Control": "no-store, private" } }
        ),
}));

mockDb();
const load = async (p: string) => import(p);

beforeEach(() => {
  mockAuthed = false;
  fake.tables = {};
  fake.failNext = null;
  process.env.NOTIFY_API_KEY = "dummy-notify-test-key";
});

describe("lib/notifications helpers", () => {
  it("validates since parameter strictly", () => {
    const now = 1_767_000_000_000;
    expect(parseSinceParam(null, now)).toEqual({ ok: true, sinceMs: null });
    expect(parseSinceParam("", now)).toEqual({ ok: true, sinceMs: null });
    expect(parseSinceParam(String(now - 5000), now)).toEqual({ ok: true, sinceMs: now - 5000 });
    expect(parseSinceParam(String(now + 60_000), now)).toEqual({ ok: true, sinceMs: now + 60_000 });

    for (const bad of [" ", "0x10", "1.5", "-1", "abc", String(now + 60_001), "99999999999999999999"]) {
      expect(parseSinceParam(bad, now).ok).toBe(false);
    }
  });

  it("validates notify input payloads and normalizes source", () => {
    expect(validateNotifyInput(null).ok).toBe(false);
    expect(validateNotifyInput([]).ok).toBe(false);
    expect(validateNotifyInput({ title: "  ", body: "ok" }).ok).toBe(false);
    expect(validateNotifyInput({ title: "ok", body: "" }).ok).toBe(false);
    expect(validateNotifyInput({ title: "t".repeat(MAX_NOTIFY_TITLE_LEN + 1), body: "ok" }).ok).toBe(false);
    expect(validateNotifyInput({ title: "ok", body: "b".repeat(MAX_NOTIFY_BODY_LEN + 1) }).ok).toBe(false);
    expect(
      validateNotifyInput({ title: "  Auracare  ", body: "  AuraCast ready  ", source: "unknown" })
    ).toEqual({
      ok: true,
      title: "Auracare",
      body: "AuraCast ready",
      source: "other",
    });
    expect(
      validateNotifyInput({ title: "Build", body: "Green", source: "openclaw" })
    ).toEqual({
      ok: true,
      title: "Build",
      body: "Green",
      source: "openclaw",
    });
  });

  it("parses valid notification rows and skips malformed entries", () => {
    const parsed = parseNotificationsResponse({
      notifications: [
        null,
        { id: "  ", title: "x", body: "y", created_at: "2026-12-30T15:00:00Z" },
        { id: "n1", title: " ", body: " ", created_at: "2026-12-30T15:00:00Z" },
        { id: "n2", title: "Bad date", body: "Skip", created_at: "not-a-date" },
        {
          id: "n3",
          title: "Deploy",
          body: "Live",
          source: "mystery",
          created_at: "2026-12-30T15:00:05.000Z",
        },
      ],
    });
    expect(parsed).toEqual([
      {
        id: "n3",
        title: "Deploy",
        body: "Live",
        source: "other",
        timestamp: Date.parse("2026-12-30T15:00:05.000Z"),
      },
    ]);
    expect(parseNotificationsResponse(null)).toEqual([]);
    expect(parseNotificationsResponse({ notifications: "bad" })).toEqual([]);
  });

  it("advances cursor monotonically and bounds seen IDs", () => {
    const seen = new Set<string>();
    const base = Date.parse("2026-12-30T15:00:00.000Z");
    const items = [
      { id: "a", title: "A", body: "1", source: "other" as const, timestamp: base + 1000 },
      { id: "b", title: "B", body: "2", source: "openclaw" as const, timestamp: base + 2000 },
      { id: "c", title: "C", body: "3", source: "android" as const, timestamp: base + 1500 },
    ];
    const first = collectNewNotifications(items, seen, base, 2);
    expect(first.fresh.map((i) => i.id)).toEqual(["a", "b", "c"]);
    expect(first.nextLastSeenMs).toBe(base + 2000);
    expect(Array.from(seen)).toEqual(["b", "c"]);

    const second = collectNewNotifications([items[1]], seen, first.nextLastSeenMs, 2);
    expect(second.fresh).toEqual([]);
    expect(second.nextLastSeenMs).toBe(base + 2000);
  });

  it("deduplicates and caps visible toasts with evicted IDs", () => {
    const mk = (id: string) => ({
      id,
      title: id,
      body: "msg",
      source: "other" as const,
      timestamp: 1,
    });
    const res = appendVisibleToasts(
      [mk("1"), mk("2")],
      [mk("2"), mk("3"), mk("4")],
      3
    );
    expect(res.next.map((t) => t.id)).toEqual(["2", "3", "4"]);
    expect(res.evictedIds).toEqual(["1"]);
  });
});

describe("/api/notifications/recent", () => {
  it("enforces 401 and emits no-store, private across all statuses", async () => {
    const { GET } = await load("@/app/api/notifications/recent/route");

    const unauth = await GET(new NextRequest("http://t/api/notifications/recent"));
    expect(unauth.status).toBe(401);
    expect(unauth.headers.get("cache-control")).toBe("no-store, private");

    mockAuthed = true;
    const badWhitespace = await GET(new NextRequest("http://t/api/notifications/recent?since=%20"));
    expect(badWhitespace.status).toBe(400);
    expect(badWhitespace.headers.get("cache-control")).toBe("no-store, private");

    const badHex = await GET(new NextRequest("http://t/api/notifications/recent?since=0x10"));
    expect(badHex.status).toBe(400);
    expect(badHex.headers.get("cache-control")).toBe("no-store, private");

    const base = Date.now() - 10_000;
    fake.seed("notifications", [
      { id: "old", title: "Old", body: "skip", source: "other", created_at: new Date(base - 1000).toISOString() },
      { id: "new", title: "New", body: "show", source: "aknclient", created_at: new Date(base + 1000).toISOString() },
    ]);

    const ok = await GET(new NextRequest(`http://t/api/notifications/recent?since=${base}`));
    expect(ok.status).toBe(200);
    expect(ok.headers.get("cache-control")).toBe("no-store, private");
    const json = await ok.json();
    expect(json.notifications.map((n: { id: string }) => n.id)).toEqual(["new"]);

    fake.failNext = "db offline";
    const err = await GET(new NextRequest("http://t/api/notifications/recent"));
    expect(err.status).toBe(500);
    expect(err.headers.get("cache-control")).toBe("no-store, private");
  });
});

describe("/api/notify", () => {
  it("enforces key auth, strict validation, and no-store, private headers", async () => {
    const { POST } = await load("@/app/api/notify/route");
    const req = (body: string, key?: string) =>
      new NextRequest("http://t/api/notify", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          ...(key ? { "x-api-key": key } : {}),
        },
        body,
      });

    const unauth = await POST(req(JSON.stringify({ title: "Hi", body: "There" })));
    expect(unauth.status).toBe(401);
    expect(unauth.headers.get("cache-control")).toBe("no-store, private");

    for (const badBody of [
      "null",
      "[]",
      "{bad",
      JSON.stringify({ title: "   ", body: "ok" }),
      JSON.stringify({ title: "ok", body: "b".repeat(MAX_NOTIFY_BODY_LEN + 1) }),
    ]) {
      const bad = await POST(req(badBody, "dummy-notify-test-key"));
      expect(bad.status).toBe(400);
      expect(bad.headers.get("cache-control")).toBe("no-store, private");
    }

    const ok = await POST(
      req(JSON.stringify({ title: "  Ping ", body: "  Pong ", source: "weird" }), "dummy-notify-test-key")
    );
    expect(ok.status).toBe(200);
    expect(ok.headers.get("cache-control")).toBe("no-store, private");
    expect(fake.rows("notifications")[0]).toMatchObject({
      title: "Ping",
      body: "Pong",
      source: "other",
    });

    fake.failNext = "insert failed";
    const fail = await POST(
      req(JSON.stringify({ title: "Ping", body: "Pong" }), "dummy-notify-test-key")
    );
    expect(fail.status).toBe(500);
    expect(fail.headers.get("cache-control")).toBe("no-store, private");
  });
});
