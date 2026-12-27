import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import {
  parseVcards,
  splitVcardLine,
  toSafeContactSummary,
  upcomingBirthdays,
  resolveCarddavUrl,
  resolveCarddavHref,
  fetchContactsPayload,
} from "@/lib/carddav";

describe("CardDAV vCard parsing", () => {
  it("unfolds folded lines, parses grouped fields, escapes, and omits year for 1604/--MM-DD", () => {
    const vcf = [
      "BEGIN:VCARD",
      "VERSION:4.0",
      "UID:c-1",
      "FN:Ada",
      " Lovelace",
      "ORG:Analytical Engines Ltd;London",
      "EMAIL;TYPE=WORK:ada@example.test",
      "item1.TEL;TYPE=CELL:+44 0000 000000",
      "item1.BDAY;VALUE=DATE:1815-12-10",
      "NOTE:First line\\nSecond\\, third\\; end",
      "END:VCARD",
      "BEGIN:VCARD",
      "VERSION:3.0",
      "UID:c-2",
      "FN:Grace Hopper",
      "BDAY;X-APPLE-OMIT-YEAR=1604:1604-01-05",
      "END:VCARD",
      "BEGIN:VCARD",
      "VERSION:4.0",
      "UID:c-3",
      "FN:Alan Turing",
      "BDAY:--06-23",
      "END:VCARD",
    ].join("\r\n");

    const cards = parseVcards(vcf);
    expect(cards).toHaveLength(3);
    expect(cards[0]).toMatchObject({
      uid: "c-1",
      name: "AdaLovelace",
      org: "Analytical Engines Ltd · London",
      emails: ["ada@example.test"],
      tels: ["+44 0000 000000"],
      birthday: "1815-12-10",
      note: "First line\nSecond, third; end",
    });
    expect(cards[1].birthday).toBe("--01-05");
    expect(cards[2].birthday).toBe("--06-23");

    // Safe summary strips raw phone numbers
    const safe = toSafeContactSummary(cards[0]);
    expect(safe).not.toHaveProperty("tels");
    expect(JSON.stringify(safe)).not.toContain("+44 0000 000000");
  });

  it("splits vCard lines outside quoted parameters and rejects invalid birthday calendar dates", () => {
    expect(splitVcardLine('NOTE;ALTREP="https://example.test/note":Hello: world')).toEqual([
      'NOTE;ALTREP="https://example.test/note"',
      "Hello: world",
    ]);

    const vcf = [
      "BEGIN:VCARD",
      "VERSION:4.0",
      "UID:quoted",
      "FN:Quoted Note",
      'NOTE;ALTREP="https://example.test/n":Keep: colon',
      "BDAY:2024-02-29",
      "END:VCARD",
      "BEGIN:VCARD",
      "VERSION:4.0",
      "UID:bad-feb31",
      "FN:Bad Feb31",
      "BDAY:2000-02-31",
      "END:VCARD",
      "BEGIN:VCARD",
      "VERSION:4.0",
      "UID:bad-nonleap",
      "FN:Bad NonLeap",
      "BDAY:2026-02-29",
      "END:VCARD",
      "BEGIN:VCARD",
      "VERSION:4.0",
      "UID:bad-partial",
      "FN:Bad Partial",
      "BDAY:--02-30",
      "END:VCARD",
      "BEGIN:VCARD",
      "VERSION:4.0",
      "UID:ok-partial-leap",
      "FN:Ok Partial Leap",
      "BDAY:--02-29",
      "END:VCARD",
    ].join("\r\n");

    const cards = parseVcards(vcf);
    expect(cards.find((c) => c.uid === "quoted")).toMatchObject({
      note: "Keep: colon",
      birthday: "2024-02-29",
    });
    expect(cards.find((c) => c.uid === "bad-feb31")?.birthday).toBeUndefined();
    expect(cards.find((c) => c.uid === "bad-nonleap")?.birthday).toBeUndefined();
    expect(cards.find((c) => c.uid === "bad-partial")?.birthday).toBeUndefined();
    expect(cards.find((c) => c.uid === "ok-partial-leap")?.birthday).toBe("--02-29");
  });
});

describe("upcomingBirthdays", () => {
  it("handles year boundary (Dec -> Jan), today, unknown birth year, and window filtering", () => {
    const contacts = [
      { uid: "a", name: "Jan Early", emails: [], tels: [], birthday: "1996-01-03" },
      { uid: "b", name: "Today Person", emails: [], tels: [], birthday: "2000-12-25" },
      { uid: "c", name: "No Year NYE", emails: [], tels: [], birthday: "--12-31" },
      { uid: "d", name: "Too Far", emails: [], tels: [], birthday: "1990-02-15" },
      { uid: "e", name: "Just Passed", emails: [], tels: [], birthday: "1992-12-20" },
    ];

    const now = new Date("2026-12-25T18:00:00Z");
    const list = upcomingBirthdays(contacts, 30, now);

    expect(list.map((b) => b.name)).toEqual(["Today Person", "No Year NYE", "Jan Early"]);
    expect(list[0]).toMatchObject({ nextDate: "2026-12-25", daysUntil: 0, turnsAge: 26 });
    expect(list[1]).toMatchObject({ nextDate: "2026-12-31", daysUntil: 6, turnsAge: null });
    expect(list[2]).toMatchObject({ nextDate: "2027-01-03", daysUntil: 9, turnsAge: 31 });
  });

  it("handles Feb 29 birthdays in non-leap years as Feb 28", () => {
    const contacts = [{ uid: "leap", name: "Leap Friend", emails: [], tels: [], birthday: "2000-02-29" }];
    const now = new Date("2027-02-20T00:00:00Z");
    const list = upcomingBirthdays(contacts, 15, now);
    expect(list).toHaveLength(1);
    expect(list[0]).toMatchObject({ nextDate: "2027-02-28", daysUntil: 8, turnsAge: 27 });
  });
});

describe("Nextcloud CardDAV URL derivation", () => {
  beforeEach(() => {
    process.env.CARDDAV_URL = "https://dav.example.test/addressbooks/u/contacts/";
    process.env.CALDAV_USERNAME = "u";
    process.env.CALDAV_PASSWORD = "p";
  });

  afterEach(() => {
    delete process.env.CARDDAV_URL;
    delete process.env.CALDAV_USERNAME;
    delete process.env.CALDAV_PASSWORD;
    vi.unstubAllGlobals();
  });

  it("derives Nextcloud contacts URL from CALDAV_URL origin + CALDAV_USERNAME", () => {
    expect(
      resolveCarddavUrl({
        caldavUrl: "https://cloud.akn.me.uk/remote.php/dav/calendars/akn/personal/",
        caldavUsername: "akn",
      })
    ).toBe("https://cloud.akn.me.uk/remote.php/dav/addressbooks/users/akn/contacts/");
  });

  it("falls back to username 'akn' when CALDAV_USERNAME is empty", () => {
    expect(
      resolveCarddavUrl({
        caldavUrl: "https://cloud.akn.me.uk/remote.php/dav/calendars/personal/",
        caldavUsername: "",
      })
    ).toBe("https://cloud.akn.me.uk/remote.php/dav/addressbooks/users/akn/contacts/");
  });

  it("preserves explicit CARDDAV_URL override and rejects unsafe schemes/userinfo", () => {
    expect(
      resolveCarddavUrl({
        carddavUrl: "https://dav.custom.test/addressbooks/me/friends/",
        caldavUrl: "https://cloud.akn.me.uk/remote.php/dav/calendars/akn/",
        caldavUsername: "akn",
      })
    ).toBe("https://dav.custom.test/addressbooks/me/friends/");

    expect(
      resolveCarddavUrl({
        carddavUrl: "https://user:pass@cloud.akn.me.uk/remote.php/dav/addressbooks/users/akn/contacts/",
      })
    ).toBe("");

    expect(resolveCarddavUrl({ caldavUrl: "file:///etc/passwd" })).toBe("");
    expect(resolveCarddavUrl({})).toBe("");
  });

  it("enforces same-origin and blocks traversal in resolveCarddavHref", () => {
    const base = "https://cloud.akn.me.uk/remote.php/dav/addressbooks/users/akn/contacts/";
    expect(resolveCarddavHref("/remote.php/dav/addressbooks/users/akn/contacts/", base)).toBe(base);
    expect(resolveCarddavHref("https://evil.example/steal", base)).toBeNull();
    expect(resolveCarddavHref("http://169.254.169.254/latest/meta-data/", base)).toBeNull();
    expect(resolveCarddavHref("//evil.example/steal", base)).toBeNull();
    expect(resolveCarddavHref("https://u:p@cloud.akn.me.uk/addressbooks/", base)).toBeNull();
    expect(resolveCarddavHref("../secret/", base)).toBeNull();
    expect(resolveCarddavHref("/remote.php/dav/%2e%2e/secret/", base)).toBeNull();
    expect(resolveCarddavHref("/remote.php/dav/%2E%2E/secret/", base)).toBeNull();
    expect(resolveCarddavHref("/remote.php/dav/\\evil", base)).toBeNull();
    expect(resolveCarddavHref("/remote.php/dav/%5cevil", base)).toBeNull();
    expect(resolveCarddavHref("/remote.php/dav/%E0%A4%A", base)).toBeNull();
    expect(resolveCarddavHref("javascript:alert(1)", base)).toBeNull();
    expect(resolveCarddavHref("/ok\r\nX-Injected: true", base)).toBeNull();
  });

  it("fetchContactsPayload ignores cross-origin PROPFIND hrefs", async () => {
    const calledUrls: string[] = [];
    const vcard = "BEGIN:VCARD\r\nUID:p1\r\nFN:Sam Example\r\nEND:VCARD";
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string, init: RequestInit = {}) => {
        calledUrls.push(String(url));
        if (init.method === "PROPFIND") {
          return new Response(
            `<d:multistatus>
              <d:response><d:href>https://evil.example/steal/</d:href><d:propstat><d:prop><d:resourcetype><d:collection/><card:addressbook/></d:resourcetype></d:prop></d:propstat></d:response>
              <d:response><d:href>/addressbooks/u/contacts/</d:href><d:propstat><d:prop><d:resourcetype><d:collection/><card:addressbook/></d:resourcetype></d:prop></d:propstat></d:response>
            </d:multistatus>`,
            { status: 200 }
          );
        }
        return new Response(
          `<d:multistatus><d:response><card:address-data>${vcard}</card:address-data></d:response></d:multistatus>`,
          { status: 200 }
        );
      })
    );

    const res = await fetchContactsPayload();
    expect(res.status).toBe("ok");
    expect(res.contacts).toHaveLength(1);
    expect(res.contacts[0].name).toBe("Sam Example");
    expect(calledUrls.some((u) => u.includes("evil.example"))).toBe(false);
    expect(calledUrls).toContain("https://dav.example.test/addressbooks/u/contacts/");
  });
});
