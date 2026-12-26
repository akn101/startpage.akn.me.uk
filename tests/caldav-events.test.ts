import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { parseIcalDate, parseIcsBlock, fetchCalendarPayload } from "@/lib/caldav";

let mockAuthed = false;
vi.mock("@/lib/auth", () => ({
  NO_STORE: { "Cache-Control": "no-store" },
  requireAuth: async () =>
    mockAuthed ? null : Response.json({ error: "Unauthorized" }, { status: 401 }),
}));

beforeEach(() => {
  mockAuthed = false;
  process.env.CALDAV_URL = "https://cloud.example.test/remote.php/dav/calendars/user/";
  process.env.CALDAV_USERNAME = "user";
  process.env.CALDAV_PASSWORD = "app-password-placeholder";
});

afterEach(() => {
  delete process.env.CALDAV_URL;
  delete process.env.CALDAV_USERNAME;
  delete process.env.CALDAV_PASSWORD;
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe("CalDAV VEVENT date and ICS parsing", () => {
  it("converts TZID local timestamps to accurate UTC ISO across zones and DST", () => {
    // Asia/Shanghai (UTC+8, no DST)
    expect(parseIcalDate("20261226T090000", "TZID=Asia/Shanghai")).toEqual({
      iso: "2026-12-26T01:00:00.000Z",
      allDay: false,
    });
    // Europe/London summer BST (UTC+1)
    expect(parseIcalDate("20260715T103000", 'TZID="Europe/London"')).toEqual({
      iso: "2026-07-15T09:30:00.000Z",
      allDay: false,
    });
    // Europe/London winter GMT (UTC+0)
    expect(parseIcalDate("20261226T103000", "TZID=Europe/London")).toEqual({
      iso: "2026-12-26T10:30:00.000Z",
      allDay: false,
    });
    // America/New_York winter EST (UTC-5)
    expect(parseIcalDate("20261226T090000", "TZID=America/New_York")).toEqual({
      iso: "2026-12-26T14:00:00.000Z",
      allDay: false,
    });
    // VALUE=DATE all-day event
    expect(parseIcalDate("20261228", "VALUE=DATE")).toEqual({
      iso: "2026-12-28T00:00:00.000Z",
      allDay: true,
    });
    // Malformed values return null rather than substituting current time
    expect(parseIcalDate("not-a-date")).toBeNull();
    expect(parseIcalDate("")).toBeNull();
  });

  it("handles property parameters, LF unfolding, escaping, nested VALARM, and safe joinUrl", () => {
    const ics = [
      "BEGIN:VCALENDAR",
      "VERSION:2.0",
      "BEGIN:VEVENT",
      "UID:ev-1",
      "SUMMARY;LANGUAGE=en:Sync\\, review\\; &",
      " plan",
      "LOCATION;ALTREP=\"https://maps.example\":Room A\\; Floor 2",
      "DTSTART;TZID=Asia/Shanghai:20261226T170000",
      "DTEND;TZID=Asia/Shanghai:20261226T180000",
      "DESCRIPTION:Join https://meet.google.com/abc-defg-hij\\nNotes here",
      "BEGIN:VALARM",
      "SUMMARY:Alarm summary must be ignored",
      "TRIGGER:-PT10M",
      "END:VALARM",
      "END:VEVENT",
      "END:VCALENDAR",
    ].join("\n");

    const ev = parseIcsBlock(ics);
    expect(ev).toEqual({
      uid: "ev-1",
      summary: "Sync, review; &plan",
      location: "Room A; Floor 2",
      start: "2026-12-26T09:00:00.000Z",
      end: "2026-12-26T10:00:00.000Z",
      allDay: false,
      joinUrl: "https://meet.google.com/abc-defg-hij",
    });
  });

  it("skips CANCELLED events and strips unsafe non-http(s) URL properties", () => {
    const cancelled = [
      "BEGIN:VCALENDAR",
      "BEGIN:VEVENT",
      "UID:ev-cancel",
      "SUMMARY:Cancelled sync",
      "STATUS:CANCELLED",
      "DTSTART:20261226T120000Z",
      "END:VEVENT",
      "END:VCALENDAR",
    ].join("\r\n");
    expect(parseIcsBlock(cancelled)).toBeNull();

    const unsafeUrl = [
      "BEGIN:VCALENDAR",
      "BEGIN:VEVENT",
      "UID:ev-unsafe",
      "SUMMARY:Check link",
      "URL:javascript:alert(1)",
      "DTSTART:20261226T120000Z",
      "END:VEVENT",
      "END:VCALENDAR",
    ].join("\r\n");
    expect(parseIcsBlock(unsafeUrl)?.joinUrl).toBeUndefined();
  });
});

describe("CalDAV discovery, deduplication, timeouts, and route auth", () => {
  it("queries only VEVENT-capable calendar collections on the configured origin and deduplicates UIDs", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-12-26T03:00:00Z"));

    const calls: { url: string; method: string; hasSignal: boolean }[] = [];
    const sharedIcs = [
      "BEGIN:VCALENDAR",
      "BEGIN:VEVENT",
      "UID:shared-1",
      "SUMMARY:Design &amp; build",
      "DTSTART;TZID=Europe/London:20261226T100000",
      "DTEND;TZID=Europe/London:20261226T110000",
      "END:VEVENT",
      "END:VCALENDAR",
    ].join("\r\n");

    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string, init: RequestInit = {}) => {
        calls.push({ url: String(url), method: init.method ?? "GET", hasSignal: Boolean(init.signal) });
        if (init.method === "PROPFIND") {
          return new Response(
            `<d:multistatus xmlns:d="DAV:" xmlns:c="urn:ietf:params:xml:ns:caldav">
              <d:response>
                <d:href>/remote.php/dav/calendars/user/</d:href>
                <d:propstat><d:prop><d:resourcetype><d:collection/></d:resourcetype></d:prop></d:propstat>
              </d:response>
              <d:response>
                <d:href>/remote.php/dav/calendars/user/inbox/</d:href>
                <d:propstat><d:prop><d:resourcetype><d:collection/><c:schedule-inbox/></d:resourcetype></d:prop></d:propstat>
              </d:response>
              <d:response>
                <d:href>/remote.php/dav/calendars/user/tasks/</d:href>
                <d:propstat><d:prop><d:resourcetype><d:collection/><c:calendar/></d:resourcetype><c:supported-calendar-component-set><c:comp name="VTODO"/></c:supported-calendar-component-set></d:prop></d:propstat>
              </d:response>
              <d:response>
                <d:href>https://evil.example/remote.php/dav/calendars/user/steal/</d:href>
                <d:propstat><d:prop><d:resourcetype><d:collection/><c:calendar/></d:resourcetype><c:supported-calendar-component-set><c:comp name="VEVENT"/></c:supported-calendar-component-set></d:prop></d:propstat>
              </d:response>
              <d:response>
                <d:href>/remote.php/dav/calendars/user/personal/</d:href>
                <d:propstat><d:prop><d:resourcetype><d:collection/><c:calendar/></d:resourcetype><c:supported-calendar-component-set><c:comp name="VEVENT"/></c:supported-calendar-component-set></d:prop></d:propstat>
              </d:response>
              <d:response>
                <d:href>/remote.php/dav/calendars/user/work/</d:href>
                <d:propstat><d:prop><d:resourcetype><d:collection/><c:calendar/></d:resourcetype></d:prop></d:propstat>
                <d:propstat><d:prop><c:supported-calendar-component-set/></d:prop><d:status>HTTP/1.1 404 Not Found</d:status></d:propstat>
              </d:response>
            </d:multistatus>`,
            { status: 200 }
          );
        }
        return new Response(
          `<d:multistatus><d:response><c:calendar-data><![CDATA[${sharedIcs}]]></c:calendar-data></d:response></d:multistatus>`,
          { status: 200 }
        );
      })
    );

    const res = await fetchCalendarPayload({ days: 7, limit: 10 });
    expect(res.status).toBe(200);
    expect(res.body.status).toBe("ok");

    // Every outbound request carries an AbortSignal timeout
    expect(calls.every((c) => c.hasSignal)).toBe(true);

    const reported = calls.filter((c) => c.method === "REPORT").map((c) => c.url);
    expect(reported).toEqual([
      "https://cloud.example.test/remote.php/dav/calendars/user/personal/",
      "https://cloud.example.test/remote.php/dav/calendars/user/work/",
    ]);

    const events = res.body.events as { uid: string; summary: string; start: string }[];
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({
      uid: "shared-1",
      summary: "Design & build",
      start: "2026-12-26T10:00:00.000Z",
    });
  });

  it("enforces HTTP 401 on GET /api/integrations/calendar when unauthenticated", async () => {
    const { GET } = await import("@/app/api/integrations/calendar/route");
    const denied = await GET();
    expect(denied.status).toBe(401);

    mockAuthed = true;
    delete process.env.CALDAV_URL;
    const ok = await GET();
    expect(ok.status).toBe(200);
    expect(ok.headers.get("cache-control")).toBe("no-store");
    expect(await ok.json()).toEqual({ events: [], status: "unconfigured" });
  });
});
