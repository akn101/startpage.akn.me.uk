import { describe, it, expect, vi, afterEach } from "vitest";
import {
  formatReminderDue,
  isReminderOverdue,
  normalizeReminderError,
  priorityBadge,
  reminderKey,
  sortReminders,
  upsertReminder,
  type Reminder,
} from "@/lib/reminders-widget";

function mkReminder(overrides: Partial<Reminder> = {}): Reminder {
  return {
    uid: "rem-1",
    href: "/remote.php/dav/calendars/user/tasks/rem-1.ics",
    etag: '"v1"',
    calendarUrl: "https://cloud.example.test/remote.php/dav/calendars/user/tasks/",
    summary: "Call dentist",
    due: null,
    priority: 5,
    completed: false,
    notes: null,
    ...overrides,
  };
}

afterEach(() => {
  vi.resetModules();
  vi.doUnmock("@/lib/auth");
  vi.doUnmock("@/lib/caldav");
});

describe("reminders-widget helpers", () => {
  it("maps CalDAV priority ranges to badges and falls back cleanly", () => {
    expect(priorityBadge(1)).toEqual({ label: "High", cls: "prio-high" });
    expect(priorityBadge(3)).toEqual({ label: "High", cls: "prio-high" });
    expect(priorityBadge(5)).toEqual({ label: "Med", cls: "prio-med" });
    expect(priorityBadge(9)).toEqual({ label: "Low", cls: "prio-low" });
    expect(priorityBadge(0)).toBeNull();
    expect(priorityBadge(10)).toBeNull();
  });

  it("formats date-only due values relative to calendar days and rejects invalid dates", () => {
    const now = new Date(2026, 11, 26, 15, 0, 0);
    expect(formatReminderDue("2026-12-26", now)).toBe("Today");
    expect(formatReminderDue("2026-12-27", now)).toBe("Tomorrow");
    expect(formatReminderDue("2026-12-25", now)).toBe("Yesterday");
    expect(formatReminderDue("2027-01-05", now)).toBe("5 Jan");
    expect(formatReminderDue("2026-02-30", now)).toBe("");
    expect(formatReminderDue("invalid", now)).toBe("");
    expect(formatReminderDue(null, now)).toBe("");
  });

  it("formats timed due values with local HH:MM for nearby days", () => {
    const now = new Date(2026, 11, 26, 9, 0, 0);
    const todayLater = new Date(2026, 11, 26, 16, 30, 0);
    const tomorrowMorning = new Date(2026, 11, 27, 8, 15, 0);
    const futureDay = new Date(2027, 0, 10, 11, 0, 0);

    const t1 = todayLater.toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" });
    const t2 = tomorrowMorning.toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" });
    const fStr = futureDay.toLocaleDateString("en-GB", { day: "numeric", month: "short" });

    expect(formatReminderDue(todayLater.toISOString(), now)).toBe(`Today ${t1}`);
    expect(formatReminderDue(tomorrowMorning.toISOString(), now)).toBe(`Tomorrow ${t2}`);
    expect(formatReminderDue(futureDay.toISOString(), now)).toBe(fStr);
  });

  it("evaluates overdue accurately for date-only end-of-day UTC, timed ISO, and invalid values", () => {
    const midday = new Date("2026-12-26T12:00:00Z");
    expect(isReminderOverdue("2026-12-25", midday)).toBe(true);
    expect(isReminderOverdue("2026-12-26", midday)).toBe(false);
    expect(isReminderOverdue("2026-12-26T10:00:00Z", midday)).toBe(true);
    expect(isReminderOverdue("2026-12-26T14:00:00Z", midday)).toBe(false);
    expect(isReminderOverdue("2026-02-30", midday)).toBe(false);
    expect(isReminderOverdue(null, midday)).toBe(false);
  });

  it("sorts reminders by completion, due timestamp, priority, and summary", () => {
    const sorted = sortReminders([
      mkReminder({ uid: "done", href: "/done.ics", summary: "Done", due: "2026-12-20", completed: true }),
      mkReminder({ uid: "undated-low", href: "/ul.ics", summary: "Zulu", due: null, priority: 9 }),
      mkReminder({ uid: "undated-none", href: "/un.ics", summary: "Alpha", due: null, priority: 0 }),
      mkReminder({ uid: "undated-high", href: "/uh.ics", summary: "Beta", due: null, priority: 1 }),
      mkReminder({ uid: "later", href: "/later.ics", summary: "Later", due: "2026-12-30", priority: 1 }),
      mkReminder({ uid: "sooner", href: "/sooner.ics", summary: "Sooner", due: "2026-12-27", priority: 9 }),
    ]);

    expect(sorted.map((r) => r.uid)).toEqual([
      "sooner",
      "later",
      "undated-high",
      "undated-low",
      "undated-none",
      "done",
    ]);
  });

  it("upsertReminder replaces matching href without duplicates and keeps sorted order", () => {
    const existing = [
      mkReminder({ uid: "a", href: "/a.ics", summary: "Alpha", due: "2026-12-28", priority: 5 }),
      mkReminder({ uid: "b", href: "/b.ics", summary: "Beta", due: "2026-12-30", priority: 5 }),
    ];

    const inserted = upsertReminder(
      existing,
      mkReminder({ uid: "c", href: "/c.ics", summary: "Urgent", due: "2026-12-27", priority: 1 })
    );
    expect(inserted.map((r) => r.uid)).toEqual(["c", "a", "b"]);

    const updated = upsertReminder(
      inserted,
      mkReminder({ uid: "b", href: "/b.ics", summary: "Beta updated", due: "2026-12-26", priority: 2 })
    );
    expect(updated).toHaveLength(3);
    expect(updated.map((r) => r.uid)).toEqual(["b", "c", "a"]);
    expect(updated[0].summary).toBe("Beta updated");
    expect(reminderKey(updated[0])).toBe("/b.ics");
  });

  it("normalizes 401, 409, API error payloads, and fallback messages", () => {
    expect(normalizeReminderError(401, { error: "Unauthorized" })).toBe("Session expired — sign in again");
    expect(normalizeReminderError(409, { error: "ETag mismatch" })).toBe("Reminder changed elsewhere — refreshing");
    expect(normalizeReminderError(502, { error: "CalDAV PUT failed (503)" })).toBe("CalDAV PUT failed (503)");
    expect(normalizeReminderError(500, null, "Update failed")).toBe("Update failed");
  });

  it("sets Cache-Control: no-store on /api/integrations/reminders GET/POST/PATCH responses", async () => {
    vi.doMock("@/lib/auth", () => ({
      NO_STORE: { "Cache-Control": "no-store" },
      requireAuth: async () => null,
    }));
    vi.doMock("@/lib/caldav", async () => {
      const actual = await vi.importActual<typeof import("@/lib/caldav")>("@/lib/caldav");
      return {
        ...actual,
        fetchReminders: async () => ({ status: 200, body: { reminders: [], status: "ok" } }),
        createReminder: async () => ({ ok: true, status: 201, reminder: mkReminder() }),
        toggleReminder: async () => ({ ok: true, status: 200, reminder: mkReminder({ completed: true }) }),
      };
    });

    const route = await import("@/app/api/integrations/reminders/route");
    const getRes = await route.GET(new Request("http://t/api/integrations/reminders"));
    expect(getRes.status).toBe(200);
    expect(getRes.headers.get("Cache-Control")).toBe("no-store");

    const postRes = await route.POST(
      new Request("http://t/api/integrations/reminders", {
        method: "POST",
        body: JSON.stringify({ summary: "Test" }),
      })
    );
    expect(postRes.status).toBe(201);
    expect(postRes.headers.get("Cache-Control")).toBe("no-store");

    const patchRes = await route.PATCH(
      new Request("http://t/api/integrations/reminders", {
        method: "PATCH",
        body: JSON.stringify({ href: "/remote.php/dav/calendars/user/tasks/rem-1.ics", completed: true }),
      })
    );
    expect(patchRes.status).toBe(200);
    expect(patchRes.headers.get("Cache-Control")).toBe("no-store");
  });
});
