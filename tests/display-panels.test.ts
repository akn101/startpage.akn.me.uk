import { describe, expect, it, vi } from "vitest";
import {
  ciBadge,
  extractDevGrid,
  extractMacPlayingLabel,
  extractNextAlarm,
  extractSubsonicPlayingLabel,
  fetchPanelJson,
  filterActiveProjects,
  filterOpenReminders,
  filterOpenTodos,
  formatClockTime,
  formatDisplayEventWhen,
  isDisplayAbortError,
  parseBriefPayload,
  parseDisplayEvents,
  selectNextDisplayEvent,
} from "@/lib/display-panels";
import { isReminderOverdue } from "@/lib/reminders-widget";

describe("fetchPanelJson", () => {
  it("returns ok payload on 2xx JSON", async () => {
    const fetchImpl = vi.fn(async () => new Response(JSON.stringify({ ok: true }), { status: 200 }));
    const res = await fetchPanelJson<{ ok: boolean }>("/api/test", { fetchImpl });
    expect(res).toEqual({ kind: "ok", data: { ok: true } });
    expect(fetchImpl).toHaveBeenCalledWith(
      "/api/test",
      expect.objectContaining({ cache: "no-store" })
    );
  });

  it("maps 401 and 423 to auth result", async () => {
    const f401 = vi.fn(async () => new Response("{}", { status: 401 }));
    const f423 = vi.fn(async () => new Response("{}", { status: 423 }));
    expect(await fetchPanelJson("/api/a", { fetchImpl: f401 })).toEqual({ kind: "auth", status: 401 });
    expect(await fetchPanelJson("/api/b", { fetchImpl: f423 })).toEqual({ kind: "auth", status: 423 });
  });

  it("maps non-OK statuses, bad JSON, and timeout to error", async () => {
    const f500 = vi.fn(async () => new Response("boom", { status: 500 }));
    const fBadJson = vi.fn(async () => new Response("{not-json", { status: 200 }));
    const fHang = vi.fn(
      (_url: RequestInfo | URL, init?: RequestInit) =>
        new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener("abort", () => {
            const err = new Error("Aborted");
            err.name = "AbortError";
            reject(err);
          });
        })
    );

    expect(await fetchPanelJson("/api/500", { fetchImpl: f500 })).toEqual({
      kind: "error",
      status: 500,
    });
    expect(await fetchPanelJson("/api/bad", { fetchImpl: fBadJson })).toEqual({
      kind: "error",
    });
    expect(await fetchPanelJson("/api/slow", { fetchImpl: fHang, timeoutMs: 10 })).toEqual({
      kind: "error",
      timedOut: true,
    });
  });

  it("rethrows AbortError when caller signal aborts", async () => {
    const controller = new AbortController();
    controller.abort();
    await expect(fetchPanelJson("/api/x", { signal: controller.signal })).rejects.toSatisfy(
      isDisplayAbortError
    );
  });
});

describe("display formatting and selection helpers", () => {
  it("formats clock times safely and rejects invalid values", () => {
    expect(formatClockTime("not-a-date")).toBe("");
    expect(formatClockTime(null)).toBe("");
    expect(formatClockTime("2026-12-31T09:05:00Z")).toMatch(/^\d{2}:\d{2}$/);
  });

  it("formats calendar events without dangling separators and picks upcoming events", () => {
    const now = new Date("2026-12-31T12:00:00");
    expect(
      formatDisplayEventWhen(
        { start: "2026-12-31", end: "2026-12-31", allDay: true },
        now
      )
    ).toBe("Today · All day");
    expect(
      formatDisplayEventWhen({ start: "invalid", end: "invalid", allDay: false }, now)
    ).toBe("");

    const selected = selectNextDisplayEvent(
      {
        events: [
          { uid: "past", summary: "Yesterday all-day", start: "2026-12-30", end: "2026-12-30", allDay: true },
          { uid: "next", summary: "Tomorrow standup", start: "2027-01-01T09:00:00", end: "2027-01-01T09:30:00", allDay: false },
        ],
      },
      now
    );
    expect(selected?.uid).toBe("next");
  });

  it("deduplicates calendar events by uid and start", () => {
    const events = parseDisplayEvents({
      events: [
        { uid: "1", summary: "Sync", start: "2026-12-31T10:00:00Z", end: "2026-12-31T10:30:00Z", allDay: false },
        { uid: "1", summary: "Sync dup", start: "2026-12-31T10:00:00Z", end: "2026-12-31T10:30:00Z", allDay: false },
        { uid: "1", summary: "Sync recurring", start: "2027-01-01T10:00:00Z", end: "2027-01-01T10:30:00Z", allDay: false },
      ],
    });
    expect(events).toHaveLength(2);
    expect(events[0].summary).toBe("Sync");
    expect(events[1].summary).toBe("Sync recurring");
  });

  it("parses brief, alarms, and playing labels safely", () => {
    expect(parseBriefPayload({ title: "Morning", summary: "Focus on AuraCast", generatedAt: "bad" })).toEqual({
      title: "Morning",
      text: "Focus on AuraCast",
      timeLabel: "",
    });
    expect(parseBriefPayload([])).toBeNull();

    expect(
      extractNextAlarm({
        alarms: [
          { id: "a", time: "09:00", label: "Late", enabled: true },
          { id: "b", time: "06:30", label: "Disabled", enabled: false },
          { id: "c", time: "07:15", label: "Wake", enabled: true },
          { id: "bad", time: "nope", label: "Bad", enabled: true },
        ],
      })
    ).toEqual({ id: "c", time: "07:15", label: "Wake", enabled: true });

    expect(
      extractMacPlayingLabel({ playing: true, track: { title: "Track", artist: "Artist" } })
    ).toBe("Track — Artist");
    expect(extractMacPlayingLabel({ playing: false, title: "Track" })).toBeNull();
    expect(
      extractSubsonicPlayingLabel({ subsonic: { nowPlaying: [{ title: "Air", artist: "Auracare" }] } })
    ).toBe("Air — Auracare");
  });

  it("filters projects, reminders (without flagging date-only due-today overdue), and todos", () => {
    const projects = filterActiveProjects({
      projects: [
        { id: "1", name: "Slate", status: "Active", category: "Work" },
        { id: "2", name: "Old", status: "Done", category: "Archive" },
        { id: "3", name: "   " },
      ],
    });
    expect(projects).toEqual([{ id: "1", name: "Slate", status: "Active", category: "Work" }]);

    const reminders = filterOpenReminders({
      reminders: [
        { uid: "done", summary: "Finished", completed: true },
        { uid: "today", summary: "Today task", due: "2026-12-31", priority: 5, completed: false },
        { uid: "high", summary: "Urgent task", due: "2026-12-31", priority: 1, completed: false },
      ],
    });
    expect(reminders.map((r) => r.uid)).toEqual(["high", "today"]);
    expect(isReminderOverdue(reminders[0].due, new Date("2026-12-31T18:00:00Z"))).toBe(false);

    const todos = filterOpenTodos({
      todos: [
        { id: "1", text: "Ship PR", done: false },
        { id: "2", text: "Done item", done: true },
        { id: "3", text: "", done: false },
      ],
    });
    expect(todos).toEqual([{ id: "1", text: "Ship PR", done: false }]);
  });

  it("flattens GitHub grid via shared parser and formats CI badges", () => {
    const grid = extractDevGrid({
      totalContributions: 12,
      streak: 4,
      weeks: [
        {
          contributionDays: [
            { date: "2026-12-30", contributionCount: 3 },
            { date: "2026-12-31", contributionCount: 9 },
          ],
        },
      ],
    });
    expect(grid?.total).toBe(12);
    expect(grid?.streak).toBe(4);
    expect(grid?.days).toHaveLength(7);
    expect(grid?.days[0]).toEqual({ date: "2026-12-30", contributionCount: 3 });
    expect(grid?.days[2]).toBeNull();
    expect(extractDevGrid({ totalContributions: Number.NaN, streak: 0, weeks: [] })).toBeNull();

    expect(ciBadge("SUCCESS")).toEqual({ text: "PASS", solid: false });
    expect(ciBadge("failure")).toEqual({ text: "FAIL", solid: true });
    expect(ciBadge("in_progress")).toEqual({ text: "RUN", solid: false });
    expect(ciBadge(null)).toEqual({ text: "OPEN", solid: false });
  });
});
