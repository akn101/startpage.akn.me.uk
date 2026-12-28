import { describe, it, expect, beforeEach, vi } from "vitest";
import { FakeDb } from "./fake-db";
import {
  MAX_ALARM_LABEL,
  alarmFiredKey,
  formatAlarmCountdown,
  getNextAlarm,
  normalizeAlarmError,
  normalizeAlarmTime,
  parseAlarmEntries,
  pruneFiredKeys,
  upsertAlarm,
  validateCreateAlarmPayload,
  validateDeleteAlarmPayload,
  validateUpdateAlarmPayload,
} from "@/lib/alarms";

const mockDb = new FakeDb();
let mockUid: string | null = null;

vi.mock("@/lib/supabase-server", () => ({ db: mockDb }));
vi.mock("@/lib/auth", () => ({
  NO_STORE: { "Cache-Control": "no-store, private" } as const,
  requireUid: async () =>
    mockUid
      ? { uid: mockUid }
      : Response.json({ error: "Unauthorized" }, { status: 401, headers: { "Cache-Control": "no-store, private" } }),
}));

const loadRoute = async () => import("@/app/api/data/alarms/route");

beforeEach(() => {
  mockDb.tables = {};
  mockDb.failNext = null;
  mockUid = null;
});

describe("lib/alarms helpers", () => {
  it("normalizes valid 24-hour times and rejects invalid values", () => {
    expect(normalizeAlarmTime("7:05")).toBe("07:05");
    expect(normalizeAlarmTime(" 23:59 ")).toBe("23:59");
    expect(normalizeAlarmTime("00:00")).toBe("00:00");
    expect(normalizeAlarmTime("07:30:00")).toBeNull();
    expect(normalizeAlarmTime("07:30:00", { allowSeconds: true })).toBe("07:30");
    expect(normalizeAlarmTime("24:00")).toBeNull();
    expect(normalizeAlarmTime("25:10")).toBeNull();
    expect(normalizeAlarmTime("08:60")).toBeNull();
    expect(normalizeAlarmTime("not-a-time")).toBeNull();
    expect(normalizeAlarmTime(730)).toBeNull();
  });

  it("validates create, update, and delete payloads strictly", () => {
    expect(validateCreateAlarmPayload({ time: "7:30", label: "  Wake up  " })).toEqual({
      ok: true,
      payload: { time: "07:30", label: "Wake up" },
    });
    expect(validateCreateAlarmPayload({ time: "07:30" })).toEqual({
      ok: true,
      payload: { time: "07:30", label: "" },
    });
    expect(validateCreateAlarmPayload({ time: "25:99" }).ok).toBe(false);
    expect(validateCreateAlarmPayload({ time: "07:30", label: 123 }).ok).toBe(false);
    expect(validateCreateAlarmPayload({ time: "07:30", label: "x".repeat(MAX_ALARM_LABEL + 1) }).ok).toBe(false);
    expect(validateCreateAlarmPayload(null).ok).toBe(false);
    expect(validateCreateAlarmPayload([]).ok).toBe(false);

    expect(validateUpdateAlarmPayload({ id: " a1 ", enabled: false })).toEqual({
      ok: true,
      payload: { id: "a1", enabled: false },
    });
    expect(validateUpdateAlarmPayload({ id: "", enabled: true }).ok).toBe(false);
    expect(validateUpdateAlarmPayload({ id: "a1", enabled: "yes" }).ok).toBe(false);

    expect(validateDeleteAlarmPayload({ id: " a1 " })).toEqual({ ok: true, payload: { id: "a1" } });
    expect(validateDeleteAlarmPayload({ id: "   " }).ok).toBe(false);
  });

  it("parses, sorts, and upserts alarm records safely", () => {
    const parsed = parseAlarmEntries([
      { id: "b", time: "17:00:00", label: "Tea", enabled: true },
      { id: "bad", time: "99:00", label: "Broken", enabled: true },
      null,
      { id: "a", time: "07:30", label: "  Morning  ", enabled: false },
    ]);
    expect(parsed).toEqual([
      { id: "a", time: "07:30", label: "Morning", enabled: false },
      { id: "b", time: "17:00", label: "Tea", enabled: true },
    ]);
    expect(upsertAlarm(parsed, { id: "a", time: "06:45", label: "Early", enabled: true })[0]).toEqual({
      id: "a",
      time: "06:45",
      label: "Early",
      enabled: true,
    });
  });

  it("picks the chronologically next enabled alarm and formats countdowns", () => {
    const alarms = [
      { id: "1", time: "07:30", label: "Morning", enabled: true },
      { id: "2", time: "14:00", label: "Disabled", enabled: false },
      { id: "3", time: "17:00", label: "Evening", enabled: true },
    ];
    const midDay = new Date(2026, 11, 28, 15, 0, 0);
    expect(getNextAlarm(alarms, midDay)).toEqual({
      alarm: alarms[2],
      minutesUntil: 120,
      tomorrow: false,
    });
    expect(formatAlarmCountdown(120, false)).toBe("in 2h");
    expect(formatAlarmCountdown(125, false)).toBe("in 2h 5m");
    expect(formatAlarmCountdown(45, false)).toBe("in 45m");

    const lateNight = new Date(2026, 11, 28, 23, 50, 0);
    expect(getNextAlarm([{ id: "x", time: "00:10", label: "", enabled: true }], lateNight)).toEqual({
      alarm: { id: "x", time: "00:10", label: "", enabled: true },
      minutesUntil: 20,
      tomorrow: true,
    });
    expect(formatAlarmCountdown(20, true)).toBe("in 20m");

    const afterLast = new Date(2026, 11, 28, 18, 0, 0);
    const wrapped = getNextAlarm(alarms, afterLast);
    expect(wrapped?.alarm.id).toBe("1");
    expect(wrapped?.tomorrow).toBe(true);
    expect(formatAlarmCountdown(wrapped!.minutesUntil, true)).toBe("tomorrow");

    expect(getNextAlarm([{ id: "off", time: "09:00", label: "", enabled: false }], midDay)).toBeNull();
  });

  it("prunes fired keys safely for UUID alarm IDs containing hyphens", () => {
    const keys = new Set<string>([
      alarmFiredKey("123e4567-e89b-12d3-a456-426614174000", "07:30"),
      alarmFiredKey("123e4567-e89b-12d3-a456-426614174000", "07:31"),
    ]);
    pruneFiredKeys(keys, "07:31");
    expect([...keys]).toEqual(["123e4567-e89b-12d3-a456-426614174000::07:31"]);
  });

  it("normalizes HTTP error messages cleanly", () => {
    expect(normalizeAlarmError(401, null, "load")).toBe("Sign in to load alarms");
    expect(normalizeAlarmError(423, null, "update")).toBe("Unlock PIN to manage alarms");
    expect(normalizeAlarmError(404, null, "delete")).toBe("Alarm no longer exists");
    expect(normalizeAlarmError(500, { error: "DB offline" }, "save")).toBe("DB offline");
    expect(normalizeAlarmError(502, null, "load")).toBe("HTTP 502");
  });
});

describe("/api/data/alarms route hardening", () => {
  it("enforces 401 + no-store on GET/POST/PUT/DELETE when signed out", async () => {
    const { GET, POST, PUT, DELETE } = await loadRoute();
    for (const res of [
      await GET(),
      await POST(new Request("http://t/api/data/alarms", { method: "POST", body: JSON.stringify({ time: "07:30" }) })),
      await PUT(new Request("http://t/api/data/alarms", { method: "PUT", body: JSON.stringify({ id: "a1", enabled: false }) })),
      await DELETE(new Request("http://t/api/data/alarms", { method: "DELETE", body: JSON.stringify({ id: "a1" }) })),
    ]) {
      expect(res.status).toBe(401);
      expect(res.headers.get("cache-control")).toBe("no-store, private");
    }
  });

  it("validates malformed JSON and invalid fields with 400 + no-store", async () => {
    mockUid = "owner";
    const { POST, PUT, DELETE } = await loadRoute();

    const badJsonPost = await POST(new Request("http://t/api/data/alarms", { method: "POST", body: "{" }));
    expect(badJsonPost.status).toBe(400);
    expect(badJsonPost.headers.get("cache-control")).toBe("no-store, private");

    const badTime = await POST(
      new Request("http://t/api/data/alarms", { method: "POST", body: JSON.stringify({ time: "25:99", label: "Nope" }) }),
    );
    expect(badTime.status).toBe(400);
    expect(badTime.headers.get("cache-control")).toBe("no-store, private");

    const badPut = await PUT(
      new Request("http://t/api/data/alarms", { method: "PUT", body: JSON.stringify({ id: "a1", enabled: "yes" }) }),
    );
    expect(badPut.status).toBe(400);
    expect(badPut.headers.get("cache-control")).toBe("no-store, private");

    const badDel = await DELETE(
      new Request("http://t/api/data/alarms", { method: "DELETE", body: JSON.stringify({ id: "" }) }),
    );
    expect(badDel.status).toBe(400);
    expect(badDel.headers.get("cache-control")).toBe("no-store, private");
  });

  it("scopes CRUD strictly to the signed-in user, normalizes times, and returns 404 for missing/foreign IDs", async () => {
    mockUid = "owner";
    mockDb.seed("alarms", [
      { id: "other-1", time: "06:00:00", label: "Other", enabled: true, user_id: "someone-else" },
      { id: "mine-late", time: "17:30:00", label: "Evening", enabled: true, user_id: "owner" },
    ]);
    const { GET, POST, PUT, DELETE } = await loadRoute();

    const getRes = await GET();
    expect(getRes.status).toBe(200);
    expect(getRes.headers.get("cache-control")).toBe("no-store, private");
    expect((await getRes.json()).alarms).toEqual([
      { id: "mine-late", time: "17:30", label: "Evening", enabled: true },
    ]);

    const postRes = await POST(
      new Request("http://t/api/data/alarms", {
        method: "POST",
        body: JSON.stringify({ time: "7:05", label: "  Train  " }),
      }),
    );
    expect(postRes.status).toBe(200);
    expect(postRes.headers.get("cache-control")).toBe("no-store, private");
    const created = (await postRes.json()).alarm;
    expect(created).toMatchObject({ time: "07:05", label: "Train" });

    const foreignPut = await PUT(
      new Request("http://t/api/data/alarms", {
        method: "PUT",
        body: JSON.stringify({ id: "other-1", enabled: false }),
      }),
    );
    expect(foreignPut.status).toBe(404);
    expect(foreignPut.headers.get("cache-control")).toBe("no-store, private");

    const okPut = await PUT(
      new Request("http://t/api/data/alarms", {
        method: "PUT",
        body: JSON.stringify({ id: "mine-late", enabled: false }),
      }),
    );
    expect(okPut.status).toBe(200);
    expect(okPut.headers.get("cache-control")).toBe("no-store, private");
    expect((await okPut.json())).toMatchObject({ ok: true, alarm: { id: "mine-late", enabled: false } });

    const foreignDel = await DELETE(
      new Request("http://t/api/data/alarms", {
        method: "DELETE",
        body: JSON.stringify({ id: "other-1" }),
      }),
    );
    expect(foreignDel.status).toBe(404);
    expect(foreignDel.headers.get("cache-control")).toBe("no-store, private");

    const okDel = await DELETE(
      new Request("http://t/api/data/alarms", {
        method: "DELETE",
        body: JSON.stringify({ id: "mine-late" }),
      }),
    );
    expect(okDel.status).toBe(200);
    expect(okDel.headers.get("cache-control")).toBe("no-store, private");
    expect(mockDb.rows("alarms").map((r) => r.id)).toContain("other-1");
    expect(mockDb.rows("alarms").map((r) => r.id)).not.toContain("mine-late");

    mockDb.failNext = "db offline";
    const errRes = await GET();
    expect(errRes.status).toBe(500);
    expect(errRes.headers.get("cache-control")).toBe("no-store, private");
  });
});
