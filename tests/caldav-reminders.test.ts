import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import {
  parseVtodoMultistatus,
  parseVtodoCalendars,
  serializeVtodo,
  applyVtodoCompletion,
  resolveCaldavHref,
  normalizeReminderDue,
  validateCreateReminderInput,
  validateToggleReminderInput,
  fetchReminders,
  createReminder,
  toggleReminder,
} from "@/lib/caldav";

beforeEach(() => {
  process.env.CALDAV_URL = "https://cloud.example.test/remote.php/dav/calendars/user/";
  process.env.CALDAV_REMINDERS_URL = "https://cloud.example.test/remote.php/dav/calendars/user/tasks/";
  process.env.CALDAV_USERNAME = "user";
  process.env.CALDAV_PASSWORD = "app-password-placeholder";
});

afterEach(() => {
  delete process.env.CALDAV_URL;
  delete process.env.CALDAV_REMINDERS_URL;
  delete process.env.CALDAV_USERNAME;
  delete process.env.CALDAV_PASSWORD;
  vi.unstubAllGlobals();
});

describe("CalDAV VTODO parsing & serialization", () => {
  it("parses multistatus VTODO XML with unfolding, escaping, and ignores nested VALARM fields", () => {
    const ics = [
      "BEGIN:VCALENDAR",
      "VERSION:2.0",
      "BEGIN:VTODO",
      "UID:todo-1",
      "SUMMARY:Buy milk\\, eggs\\; and",
      " bread",
      "DESCRIPTION:Line 1\\nLine 2 &amp; more",
      "DUE;VALUE=DATE:20270105",
      "PRIORITY:2",
      "STATUS:NEEDS-ACTION",
      "BEGIN:VALARM",
      "SUMMARY:Alarm title must be ignored",
      "DESCRIPTION:Alarm desc must be ignored",
      "TRIGGER:-PT15M",
      "END:VALARM",
      "END:VTODO",
      "END:VCALENDAR",
    ].join("\r\n");

    const xml = `<?xml version="1.0"?>
<d:multistatus xmlns:d="DAV:" xmlns:c="urn:ietf:params:xml:ns:caldav">
  <d:response>
    <d:href>/remote.php/dav/calendars/user/tasks/todo-1.ics</d:href>
    <d:propstat>
      <d:prop>
        <d:getetag>"etag-abc"</d:getetag>
        <c:calendar-data>${ics}</c:calendar-data>
      </d:prop>
    </d:propstat>
  </d:response>
</d:multistatus>`;

    const items = parseVtodoMultistatus(
      xml,
      "https://cloud.example.test/remote.php/dav/calendars/user/tasks/"
    );
    expect(items).toHaveLength(1);
    expect(items[0]).toMatchObject({
      uid: "todo-1",
      href: "/remote.php/dav/calendars/user/tasks/todo-1.ics",
      etag: '"etag-abc"',
      summary: "Buy milk, eggs; andbread",
      notes: "Line 1\nLine 2 & more",
      due: "2027-01-05",
      priority: 2,
      completed: false,
    });
  });

  it("treats STATUS:COMPLETED or PERCENT-COMPLETE:100 as completed", () => {
    const xml = `<d:multistatus>
      <d:response>
        <d:href>/remote.php/dav/calendars/user/tasks/done.ics</d:href>
        <c:calendar-data>BEGIN:VCALENDAR\r\nBEGIN:VTODO\r\nUID:d1\r\nSUMMARY:Done item\r\nPERCENT-COMPLETE:100\r\nEND:VTODO\r\nEND:VCALENDAR</c:calendar-data>
      </d:response>
    </d:multistatus>`;
    const items = parseVtodoMultistatus(xml, "https://cloud.example.test/remote.php/dav/calendars/user/tasks/");
    expect(items[0].completed).toBe(true);
  });

  it("serializes RFC 5545 VTODO with CRLF and escaped text", () => {
    const ics = serializeVtodo({
      uid: "uuid-123",
      summary: "Check A, B; C\\D",
      due: "2026-12-31",
      priority: 1,
      notes: "Line one\nLine two",
      now: new Date("2026-12-25T10:00:00Z"),
    });
    expect(ics).toContain("\r\n");
    expect(ics).toContain("UID:uuid-123\r\n");
    expect(ics).toContain("DTSTAMP:20261225T100000Z\r\n");
    expect(ics).toContain("SUMMARY:Check A\\, B\\; C\\\\D\r\n");
    expect(ics).toContain("DUE;VALUE=DATE:20261231\r\n");
    expect(ics).toContain("PRIORITY:1\r\n");
    expect(ics).toContain("DESCRIPTION:Line one\\nLine two\r\n");
    expect(ics).toContain("STATUS:NEEDS-ACTION\r\n");
    expect(ics).toContain("PERCENT-COMPLETE:0\r\n");
  });

  it("toggles completion status cleanly while preserving RRULE and VALARM", () => {
    const original = [
      "BEGIN:VCALENDAR",
      "VERSION:2.0",
      "BEGIN:VTODO",
      "UID:r1",
      "SUMMARY:Weekly review",
      "RRULE:FREQ=WEEKLY",
      "STATUS:NEEDS-ACTION",
      "PERCENT-COMPLETE:0",
      "BEGIN:VALARM",
      "ACTION:DISPLAY",
      "END:VALARM",
      "END:VTODO",
      "END:VCALENDAR",
    ].join("\r\n");

    const now = new Date("2026-12-25T12:00:00Z");
    const done = applyVtodoCompletion(original, true, now);
    expect(done).toContain("STATUS:COMPLETED\r\n");
    expect(done).toContain("PERCENT-COMPLETE:100\r\n");
    expect(done).toContain("COMPLETED:20261225T120000Z\r\n");
    expect(done).toContain("RRULE:FREQ=WEEKLY\r\n");
    expect(done).toContain("BEGIN:VALARM\r\n");
    expect(done).not.toContain("STATUS:NEEDS-ACTION");

    const reopened = applyVtodoCompletion(done, false, now);
    expect(reopened).toContain("STATUS:NEEDS-ACTION\r\n");
    expect(reopened).toContain("PERCENT-COMPLETE:0\r\n");
    expect(reopened).not.toContain("COMPLETED:20261225T120000Z");
    expect(reopened).not.toContain("STATUS:COMPLETED");
  });
});

describe("CalDAV SSRF protection & mutation helpers", () => {
  it("allows only configured CalDAV origin and rejects SSRF payloads", () => {
    expect(resolveCaldavHref("/remote.php/dav/calendars/user/tasks/a.ics")).toBe(
      "https://cloud.example.test/remote.php/dav/calendars/user/tasks/a.ics"
    );
    expect(resolveCaldavHref("https://cloud.example.test/remote.php/dav/calendars/user/tasks/a.ics")).toBe(
      "https://cloud.example.test/remote.php/dav/calendars/user/tasks/a.ics"
    );

    // Rejections
    expect(resolveCaldavHref("https://evil.example/steal")).toBeNull();
    expect(resolveCaldavHref("http://169.254.169.254/latest/meta-data/")).toBeNull();
    expect(resolveCaldavHref("//evil.example/a.ics")).toBeNull();
    expect(resolveCaldavHref("https://cloud.example.test@evil.example/a.ics")).toBeNull();
    expect(resolveCaldavHref("/remote.php/dav/../../etc/passwd")).toBeNull();
    expect(resolveCaldavHref("/remote.php/dav/%2e%2e/etc/passwd")).toBeNull();
    expect(resolveCaldavHref("/remote.php/dav/%2E%2E/etc/passwd")).toBeNull();
    expect(resolveCaldavHref("/remote.php/dav/\\evil")).toBeNull();
    expect(resolveCaldavHref("/remote.php/dav/%5cevil")).toBeNull();
    expect(resolveCaldavHref("/remote.php/dav/%E0%A4%A")).toBeNull();
    expect(resolveCaldavHref("javascript:alert(1)")).toBeNull();
    expect(resolveCaldavHref("/ok\r\nX-Injected: true")).toBeNull();
  });

  it("toggleReminder rejects foreign href without issuing fetch", async () => {
    const fetchSpy = vi.fn();
    vi.stubGlobal("fetch", fetchSpy);

    const res = await toggleReminder({ href: "https://evil.example/item.ics", completed: true });
    expect(res.ok).toBe(false);
    expect(res.status).toBe(400);
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("toggleReminder GETs existing VTODO and PUTs back with If-Match", async () => {
    const calls: { url: string; method: string; headers: Record<string, string>; body?: string }[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string, init: RequestInit = {}) => {
        calls.push({
          url,
          method: init.method ?? "GET",
          headers: (init.headers as Record<string, string>) ?? {},
          body: init.body as string | undefined,
        });
        if ((init.method ?? "GET") === "GET") {
          return new Response(
            "BEGIN:VCALENDAR\r\nBEGIN:VTODO\r\nUID:t1\r\nSUMMARY:Call dentist\r\nSTATUS:NEEDS-ACTION\r\nEND:VTODO\r\nEND:VCALENDAR\r\n",
            { status: 200, headers: { etag: '"v1"' } }
          );
        }
        return new Response(null, { status: 204, headers: { etag: '"v2"' } });
      })
    );

    const res = await toggleReminder({
      href: "/remote.php/dav/calendars/user/tasks/t1.ics",
      etag: '"v1"',
      completed: true,
    });
    expect(res.ok).toBe(true);
    expect(res.reminder).toMatchObject({ uid: "t1", completed: true, etag: '"v2"' });
    expect(calls).toHaveLength(2);
    expect(calls[1].method).toBe("PUT");
    expect(calls[1].headers["If-Match"]).toBe('"v1"');
    expect(calls[1].body).toContain("STATUS:COMPLETED");
  });

  it("createReminder rejects foreign calendarUrl and writes valid VTODO with If-None-Match", async () => {
    const fetchSpy = vi.fn(async () => new Response("", { status: 201, headers: { etag: '"new"' } }));
    vi.stubGlobal("fetch", fetchSpy);

    const bad = await createReminder({ summary: "Test", calendarUrl: "https://evil.example/tasks/" });
    expect(bad.ok).toBe(false);
    expect(bad.status).toBe(400);
    expect(fetchSpy).not.toHaveBeenCalled();

    const good = await createReminder({ summary: "Book train", due: "2026-12-30", priority: 2 });
    expect(good.ok).toBe(true);
    expect(good.status).toBe(201);
    expect(good.reminder?.summary).toBe("Book train");
    expect(good.reminder?.due).toBe("2026-12-30");
    expect(fetchSpy).toHaveBeenCalledTimes(1);
    const [, init] = fetchSpy.mock.calls[0] as unknown as [string, RequestInit];
    expect(init.method).toBe("PUT");
    expect((init.headers as Record<string, string>)["If-None-Match"]).toBe("*");
  });

  it("fetchReminders ignores cross-origin PROPFIND hrefs", async () => {
    const calledUrls: string[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string, init: RequestInit = {}) => {
        calledUrls.push(String(url));
        if (init.method === "PROPFIND") {
          return new Response(
            `<d:multistatus>
              <d:response><d:href>https://evil.example/cal/</d:href><d:propstat><d:prop><d:resourcetype><d:collection/><c:calendar/></d:resourcetype><c:supported-calendar-component-set><c:comp name="VTODO"/></c:supported-calendar-component-set></d:prop></d:propstat></d:response>
              <d:response><d:href>/remote.php/dav/calendars/user/tasks/</d:href><d:propstat><d:prop><d:resourcetype><d:collection/><c:calendar/></d:resourcetype><c:supported-calendar-component-set><c:comp name="VTODO"/></c:supported-calendar-component-set></d:prop></d:propstat></d:response>
            </d:multistatus>`,
            { status: 200 }
          );
        }
        return new Response(
          `<d:multistatus><d:response><d:href>/remote.php/dav/calendars/user/tasks/r1.ics</d:href><d:propstat><d:prop><d:getetag>"e1"</d:getetag><c:calendar-data>BEGIN:VCALENDAR\r\nBEGIN:VTODO\r\nUID:r1\r\nSUMMARY:Safe task\r\nSTATUS:NEEDS-ACTION\r\nEND:VTODO\r\nEND:VCALENDAR</c:calendar-data></d:prop></d:propstat></d:response></d:multistatus>`,
          { status: 200 }
        );
      })
    );

    const res = await fetchReminders();
    expect(res.status).toBe(200);
    expect(res.body.status).toBe("ok");
    expect(res.body.reminders.map((r) => r.summary)).toEqual(["Safe task"]);
    expect(calledUrls.some((u) => u.includes("evil.example"))).toBe(false);
    expect(calledUrls).toContain("https://cloud.example.test/remote.php/dav/calendars/user/tasks/");
  });

  it("converts TZID DUE timestamps to UTC, rejects impossible dates, skips CANCELLED, and decodes CDATA", () => {
    const icsHk = [
      "BEGIN:VCALENDAR",
      "BEGIN:VTODO",
      "UID:tz-hk",
      "SUMMARY:HK call",
      "DUE;TZID=Asia/Hong_Kong:20270102T090000",
      "END:VTODO",
      "END:VCALENDAR",
    ].join("\r\n");
    const icsBst = [
      "BEGIN:VCALENDAR",
      "BEGIN:VTODO",
      "UID:tz-bst",
      "SUMMARY:London summer check",
      "DUE;TZID=Europe/London:20270701T090000",
      "END:VTODO",
      "END:VCALENDAR",
    ].join("\r\n");
    const icsBadDates = [
      "BEGIN:VCALENDAR",
      "BEGIN:VTODO",
      "UID:bad-date",
      "SUMMARY:Invalid due",
      "DUE;VALUE=DATE:20270231",
      "END:VTODO",
      "END:VCALENDAR",
    ].join("\r\n");
    const icsBadDt = [
      "BEGIN:VCALENDAR",
      "BEGIN:VTODO",
      "UID:bad-dt",
      "SUMMARY:Invalid datetime due",
      "DUE:20270231T090000Z",
      "END:VTODO",
      "END:VCALENDAR",
    ].join("\r\n");
    const icsCancelled = [
      "BEGIN:VCALENDAR",
      "BEGIN:VTODO",
      "UID:cancelled",
      "SUMMARY:Cancelled task",
      "STATUS:CANCELLED",
      "END:VTODO",
      "END:VCALENDAR",
    ].join("\r\n");

    const xml = `<d:multistatus>
      <d:response><d:href><![CDATA[/remote.php/dav/calendars/user/tasks/tz-hk.ics]]></d:href><d:getetag><![CDATA["hk-1"]]></d:getetag><c:calendar-data>${icsHk}</c:calendar-data></d:response>
      <d:response><d:href>/remote.php/dav/calendars/user/tasks/tz-bst.ics</d:href><c:calendar-data>${icsBst}</c:calendar-data></d:response>
      <d:response><d:href>/remote.php/dav/calendars/user/tasks/bad-date.ics</d:href><c:calendar-data>${icsBadDates}</c:calendar-data></d:response>
      <d:response><d:href>/remote.php/dav/calendars/user/tasks/bad-dt.ics</d:href><c:calendar-data>${icsBadDt}</c:calendar-data></d:response>
      <d:response><d:href>/remote.php/dav/calendars/user/tasks/cancelled.ics</d:href><c:calendar-data>${icsCancelled}</c:calendar-data></d:response>
    </d:multistatus>`;

    const items = parseVtodoMultistatus(
      xml,
      "https://cloud.example.test/remote.php/dav/calendars/user/tasks/"
    );
    expect(items.map((i) => i.uid)).toEqual(["tz-hk", "tz-bst", "bad-date", "bad-dt"]);
    expect(items[0]).toMatchObject({
      href: "/remote.php/dav/calendars/user/tasks/tz-hk.ics",
      etag: '"hk-1"',
      due: "2027-01-02T01:00:00.000Z",
    });
    expect(items[1].due).toBe("2027-07-01T08:00:00.000Z");
    expect(items[2].due).toBeNull();
    expect(items[3].due).toBeNull();
  });

  it("drops STATUS lines with quoted colons in parameters during applyVtodoCompletion", () => {
    const ics = [
      "BEGIN:VCALENDAR",
      "BEGIN:VTODO",
      "UID:q1",
      "SUMMARY:Quoted status",
      'STATUS;X-SRC="https://example.test:8443":NEEDS-ACTION',
      "END:VTODO",
      "END:VCALENDAR",
    ].join("\r\n");

    const updated = applyVtodoCompletion(ics, true, new Date("2027-01-02T03:00:00Z"));
    expect(updated).not.toContain("X-SRC");
    expect(updated).toContain("STATUS:COMPLETED\r\n");
  });

  it("parseVtodoCalendars inspects resourcetype and comp names instead of raw response text", () => {
    const xml = `<d:multistatus>
      <d:response>
        <d:href>/remote.php/dav/calendars/user/inbox/</d:href>
        <d:propstat><d:prop>
          <d:displayname>My calendar inbox</d:displayname>
          <d:resourcetype><d:collection/><c:schedule-inbox/></d:resourcetype>
        </d:prop></d:propstat>
      </d:response>
      <d:response>
        <d:href>/remote.php/dav/calendars/user/events-only/</d:href>
        <d:propstat><d:prop>
          <d:resourcetype><d:collection/><c:calendar/></d:resourcetype>
          <c:supported-calendar-component-set><c:comp name="VEVENT"/></c:supported-calendar-component-set>
        </d:prop></d:propstat>
      </d:response>
      <d:response>
        <d:href><![CDATA[/remote.php/dav/calendars/user/tasks/]]></d:href>
        <d:propstat><d:prop>
          <d:resourcetype><d:collection/><c:calendar/></d:resourcetype>
          <c:supported-calendar-component-set><c:comp name="VTODO"/></c:supported-calendar-component-set>
        </d:prop></d:propstat>
      </d:response>
      <d:response>
        <d:href>/remote.php/dav/calendars/user/unrestricted/</d:href>
        <d:propstat><d:prop>
          <d:resourcetype><d:collection/><c:calendar/></d:resourcetype>
          <c:supported-calendar-component-set/>
        </d:prop></d:propstat>
      </d:response>
    </d:multistatus>`;

    expect(parseVtodoCalendars(xml)).toEqual([
      "https://cloud.example.test/remote.php/dav/calendars/user/tasks/",
      "https://cloud.example.test/remote.php/dav/calendars/user/unrestricted/",
    ]);
  });

  it("sorts date-only due-today after timed reminders on the same UTC day", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async (_url: string, init: RequestInit = {}) => {
        if (init.method === "PROPFIND") {
          return new Response(
            `<d:multistatus><d:response><d:href>/remote.php/dav/calendars/user/tasks/</d:href><d:propstat><d:prop><d:resourcetype><d:collection/><c:calendar/></d:resourcetype><c:supported-calendar-component-set><c:comp name="VTODO"/></c:supported-calendar-component-set></d:prop></d:propstat></d:response></d:multistatus>`,
            { status: 200 }
          );
        }
        return new Response(
          `<d:multistatus>
            <d:response><d:href>/remote.php/dav/calendars/user/tasks/a.ics</d:href><c:calendar-data>BEGIN:VCALENDAR\r\nBEGIN:VTODO\r\nUID:a\r\nSUMMARY:Date only\r\nDUE;VALUE=DATE:20270102\r\nEND:VTODO\r\nEND:VCALENDAR</c:calendar-data></d:response>
            <d:response><d:href>/remote.php/dav/calendars/user/tasks/b.ics</d:href><c:calendar-data>BEGIN:VCALENDAR\r\nBEGIN:VTODO\r\nUID:b\r\nSUMMARY:Morning timed\r\nDUE:20270102T090000Z\r\nEND:VTODO\r\nEND:VCALENDAR</c:calendar-data></d:response>
          </d:multistatus>`,
          { status: 200 }
        );
      })
    );

    const res = await fetchReminders();
    expect(res.body.reminders.map((r) => r.uid)).toEqual(["b", "a"]);
  });

  it("validates reminder due dates and mutation payloads before issuing CalDAV writes", async () => {
    expect(normalizeReminderDue("2027-02-28")).toBe("2027-02-28");
    expect(normalizeReminderDue("2024-02-29")).toBe("2024-02-29");
    expect(normalizeReminderDue("2027-02-31")).toBeNull();
    expect(normalizeReminderDue("20270229")).toBeNull();
    expect(normalizeReminderDue("2027-01-02T09:30:00+08:00")).toBe("2027-01-02T01:30:00.000Z");
    expect(normalizeReminderDue("2027-01-02T25:00:00Z")).toBeNull();
    expect(normalizeReminderDue("not-a-date")).toBeNull();

    expect(validateCreateReminderInput(null).ok).toBe(false);
    expect(validateCreateReminderInput({ summary: "ok", due: "2027-02-31" }).ok).toBe(false);
    expect(validateCreateReminderInput({ summary: "ok", due: "" }).ok).toBe(true);
    expect(validateCreateReminderInput({ summary: "ok", priority: 1.5 }).ok).toBe(false);
    expect(validateCreateReminderInput({ summary: "ok", notes: "n".repeat(4001) }).ok).toBe(false);
    expect(validateToggleReminderInput(null).ok).toBe(false);
    expect(validateToggleReminderInput({ href: "/a.ics", completed: true, etag: 123 }).ok).toBe(false);

    const fetchSpy = vi.fn();
    vi.stubGlobal("fetch", fetchSpy);
    const bad = await createReminder({ summary: "Bad due", due: "2027-02-31" });
    expect(bad.ok).toBe(false);
    expect(bad.status).toBe(400);
    expect(fetchSpy).not.toHaveBeenCalled();
  });
});
