import { describe, it, expect } from "vitest";
import {
  parseVcards,
  toSafeContactSummary,
  upcomingBirthdays,
  resolveCarddavUrl,
  resolveCarddavHref,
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
    expect(resolveCarddavHref("//evil.example/steal", base)).toBeNull();
    expect(resolveCarddavHref("../secret/", base)).toBeNull();
  });
});
