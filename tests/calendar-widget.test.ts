import { describe, it, expect } from "vitest";
import {
  calendarDayDiff,
  eventKey,
  formatDayGroupLabel,
  formatEventTimeRange,
  groupCalendarEvents,
  safeJoinHref,
  type CalEvent,
} from "@/lib/calendar-widget";

function mkEvent(overrides: Partial<CalEvent> = {}): CalEvent {
  return {
    uid: "ev-1",
    summary: "Sync",
    start: "2026-12-26T10:00:00",
    end: "2026-12-26T11:00:00",
    allDay: false,
    ...overrides,
  };
}

describe("calendar-widget helpers", () => {
  it("safeJoinHref allows only http/https URLs and trims valid values", () => {
    expect(safeJoinHref("  https://meet.google.com/abc-defg-hij  ")).toBe(
      "https://meet.google.com/abc-defg-hij"
    );
    expect(safeJoinHref("http://example.test/call")).toBe("http://example.test/call");
    expect(safeJoinHref("javascript:alert(1)")).toBe("");
    expect(safeJoinHref("data:text/html,<script>alert(1)</script>")).toBe("");
    expect(safeJoinHref("not-a-url")).toBe("");
    expect(safeJoinHref("")).toBe("");
    expect(safeJoinHref(null)).toBe("");
    expect(safeJoinHref(undefined)).toBe("");
  });

  it("eventKey distinguishes recurring instances sharing the same UID", () => {
    const a = eventKey({ uid: "standup", start: "2026-12-26T09:00:00Z" });
    const b = eventKey({ uid: "standup", start: "2026-12-27T09:00:00Z" });
    expect(a).not.toBe(b);
    expect(a).toBe("standup::2026-12-26T09:00:00Z");
  });

  it("calendarDayDiff and formatDayGroupLabel handle calendar midnight boundaries accurately", () => {
    // Late local night: 23:30 on 26 Dec; event is 9h later at 08:30 on 27 Dec.
    // Raw ms rounding (9h / 24h = 0.375 -> 0) previously mislabelled this as the weekday or wrong day.
    const lateNight = new Date(2026, 11, 26, 23, 30, 0);
    const sameDay = mkEvent({ start: new Date(2026, 11, 26, 23, 45, 0).toISOString() });
    const nextMorning = mkEvent({ start: new Date(2026, 11, 27, 8, 30, 0).toISOString() });
    const yesterday = mkEvent({ start: new Date(2026, 11, 25, 20, 0, 0).toISOString() });
    const nextWeekSameWeekday = mkEvent({ start: new Date(2027, 0, 2, 10, 0, 0).toISOString() });

    expect(calendarDayDiff(sameDay, lateNight)).toBe(0);
    expect(formatDayGroupLabel(sameDay, lateNight)).toEqual({ key: "2026-12-26", label: "today" });

    expect(calendarDayDiff(nextMorning, lateNight)).toBe(1);
    expect(formatDayGroupLabel(nextMorning, lateNight)).toEqual({
      key: "2026-12-27",
      label: "tomorrow",
    });

    expect(calendarDayDiff(yesterday, lateNight)).toBe(-1);
    expect(formatDayGroupLabel(yesterday, lateNight)).toEqual({
      key: "2026-12-25",
      label: "yesterday",
    });

    const weekLabel = formatDayGroupLabel(nextWeekSameWeekday, lateNight);
    expect(weekLabel.key).toBe("2027-01-02");
    expect(weekLabel.label).toContain("2");
    expect(weekLabel.label).toContain("Jan");
    expect(weekLabel.label).toContain("Sat");
  });

  it("treats all-day events by UTC calendar date and handles invalid dates cleanly", () => {
    const now = new Date(2026, 11, 26, 12, 0, 0);
    const allDayToday = mkEvent({ start: "2026-12-26T00:00:00.000Z", allDay: true });
    const allDayTomorrow = mkEvent({ start: "2026-12-27", allDay: true });
    const invalidAllDay = mkEvent({ start: "2026-02-30", allDay: true });
    const invalidTimed = mkEvent({ start: "not-a-date", allDay: false });

    expect(calendarDayDiff(allDayToday, now)).toBe(0);
    expect(formatDayGroupLabel(allDayTomorrow, now)).toEqual({
      key: "2026-12-27",
      label: "tomorrow",
    });
    expect(calendarDayDiff(invalidAllDay, now)).toBeNull();
    expect(formatDayGroupLabel(invalidAllDay, now)).toEqual({ key: "unknown", label: "upcoming" });
    expect(calendarDayDiff(invalidTimed, now)).toBeNull();
    expect(formatDayGroupLabel(invalidTimed, now)).toEqual({ key: "unknown", label: "upcoming" });
  });

  it("groupCalendarEvents merges same-day events including non-adjacent items and keeps week-apart weekdays distinct", () => {
    const now = new Date(2026, 11, 26, 9, 0, 0);
    const events: CalEvent[] = [
      mkEvent({ uid: "a", start: new Date(2026, 11, 26, 10, 0).toISOString() }),
      mkEvent({ uid: "b", start: new Date(2026, 11, 28, 12, 0).toISOString() }),
      mkEvent({ uid: "c", start: new Date(2026, 11, 26, 15, 0).toISOString() }),
      mkEvent({ uid: "d", start: new Date(2027, 0, 2, 10, 0).toISOString() }),
    ];

    const groups = groupCalendarEvents(events, now);
    expect(groups.map((g) => g.key)).toEqual(["2026-12-26", "2026-12-28", "2027-01-02"]);
    expect(groups[0].items.map((e) => e.uid)).toEqual(["a", "c"]);
    expect(groups[1].items.map((e) => e.uid)).toEqual(["b"]);
    expect(groups[2].items.map((e) => e.uid)).toEqual(["d"]);
  });

  it("formatEventTimeRange formats all-day, same-day ranges, open/multi-day ends, and invalid starts", () => {
    expect(formatEventTimeRange(mkEvent({ allDay: true }))).toBe("All day");

    const start = new Date(2026, 11, 26, 10, 0, 0);
    const endSameDay = new Date(2026, 11, 26, 11, 30, 0);
    const endNextDay = new Date(2026, 11, 27, 11, 30, 0);
    const expectedStart = start.toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" });
    const expectedEnd = endSameDay.toLocaleTimeString("en-GB", {
      hour: "2-digit",
      minute: "2-digit",
    });

    expect(
      formatEventTimeRange(mkEvent({ start: start.toISOString(), end: endSameDay.toISOString() }))
    ).toBe(`${expectedStart} – ${expectedEnd}`);
    expect(
      formatEventTimeRange(mkEvent({ start: start.toISOString(), end: start.toISOString() }))
    ).toBe(expectedStart);
    expect(
      formatEventTimeRange(mkEvent({ start: start.toISOString(), end: endNextDay.toISOString() }))
    ).toBe(expectedStart);
    expect(formatEventTimeRange(mkEvent({ start: start.toISOString(), end: "" }))).toBe(
      expectedStart
    );
    expect(formatEventTimeRange(mkEvent({ start: "invalid-start", end: "" }))).toBe("");
  });
});
