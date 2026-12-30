import { describe, expect, it } from "vitest";
import {
  extractErrorMessage,
  matchContacts,
  normalizePaletteActionError,
  normalizePaletteUrl,
  parseAlarmCommand,
  parseSafeContacts,
  parseWaterCommand,
  safeHostname,
  shouldSuppressPaletteFilter,
  type PaletteFilterFlags,
} from "@/lib/command-palette";

const EMPTY_FLAGS: PaletteFilterFlags = {
  isBrief: false,
  isMind: false,
  isTodo: false,
  isRemind: false,
  isPursuit: false,
  isFood: false,
  isWater: false,
  isRecord: false,
  isAlarm: false,
  isDim: false,
  isBright: false,
  isCamera: false,
  isDisplay: false,
  isLogin: false,
  isLogout: false,
  isClear: false,
  isJustSlash: false,
};

describe("command-palette helpers", () => {
  it("normalizes safe http(s) URLs and bare domains while rejecting unsafe schemes", () => {
    expect(normalizePaletteUrl("https://startpage.akn.me.uk/display")).toBe("https://startpage.akn.me.uk/display");
    expect(normalizePaletteUrl("http://localhost:3000/test")).toBe("http://localhost:3000/test");
    expect(normalizePaletteUrl("akn.me.uk")).toBe("https://akn.me.uk/");
    expect(normalizePaletteUrl("github.com/akn101")).toBe("https://github.com/akn101");
    expect(normalizePaletteUrl("example.com:8443/path")).toBe("https://example.com:8443/path");

    expect(normalizePaletteUrl("")).toBeNull();
    expect(normalizePaletteUrl("not a url")).toBeNull();
    expect(normalizePaletteUrl("javascript:alert(1)")).toBeNull();
    expect(normalizePaletteUrl("data:text/html,<script>")).toBeNull();
    expect(normalizePaletteUrl("https://foo..bar")).toBeNull();
    expect(normalizePaletteUrl("https://")).toBeNull();
    expect(normalizePaletteUrl("akn.me.uk\nfoo")).toBeNull();
  });

  it("extracts hostnames safely without throwing", () => {
    expect(safeHostname("https://mail.google.com/mail")).toBe("mail.google.com");
    expect(safeHostname("not-a-valid-url")).toBe("not-a-valid-url");
  });

  it("parses /alarm commands with strict HH:MM validation", () => {
    expect(parseAlarmCommand("/alarm 7:30 tea")).toEqual({ time: "07:30", label: "tea" });
    expect(parseAlarmCommand("/alarm 23:59")).toEqual({ time: "23:59", label: "" });
    expect(parseAlarmCommand("/alarm 24:00 nope")).toBeNull();
    expect(parseAlarmCommand("/alarm 07:60 nope")).toBeNull();
    expect(parseAlarmCommand("/alarm tomorrow")).toBeNull();
  });

  it("parses /water amounts in ml and litres within bounds", () => {
    expect(parseWaterCommand("/water")).toBe(250);
    expect(parseWaterCommand("/water 500")).toBe(500);
    expect(parseWaterCommand("/water 0.5l")).toBe(500);
    expect(parseWaterCommand("/water 1.25 L")).toBe(1250);
    expect(parseWaterCommand("/water 0")).toBeNull();
    expect(parseWaterCommand("/water 5001")).toBeNull();
    expect(parseWaterCommand("/water 6l")).toBeNull();
    expect(parseWaterCommand("/water lots")).toBeNull();
  });

  it("parses safe contact summaries and drops phone/unexpected fields", () => {
    const parsed = parseSafeContacts([
      null,
      { name: "  " },
      {
        uid: "c1",
        name: " Alice Smith ",
        org: " Auracare ",
        emails: [" alice@example.com ", 42, ""],
        birthday: "1999-05-12",
        phones: ["REDACTED"],
        phone: "REDACTED",
      },
      { name: "Bob", emails: "bad" },
    ]);
    expect(parsed).toEqual([
      {
        uid: "c1",
        name: "Alice Smith",
        org: "Auracare",
        emails: ["alice@example.com"],
        birthday: "1999-05-12",
      },
      { name: "Bob", emails: [] },
    ]);
    expect(matchContacts(parsed, "auracare")).toHaveLength(1);
    expect(matchContacts(parsed, "alice@")).toHaveLength(1);
    expect(matchContacts(parsed, " ")).toEqual([]);
  });

  it("suppresses cmdk fuzzy filtering for all command modes including /bright", () => {
    expect(shouldSuppressPaletteFilter(EMPTY_FLAGS)).toBe(false);
    expect(shouldSuppressPaletteFilter({ ...EMPTY_FLAGS, isBright: true })).toBe(true);
    expect(shouldSuppressPaletteFilter({ ...EMPTY_FLAGS, isMind: true })).toBe(true);
    expect(shouldSuppressPaletteFilter({ ...EMPTY_FLAGS, isRemind: true })).toBe(true);
  });

  it("normalizes API and network errors without leaking raw objects", () => {
    expect(normalizePaletteActionError("Reminder", 401)).toBe("Session expired — sign in again at /access.");
    expect(normalizePaletteActionError("Mind note", 423)).toBe(
      "Locked — open the Mind panel and enter your PIN, then try again."
    );
    expect(normalizePaletteActionError("Pursuit", 503, { error: "Life API not configured" })).toBe(
      "Life API not configured"
    );
    expect(normalizePaletteActionError("Food", 500, { error: "Upstream  down" })).toBe("Food: Upstream down");
    expect(normalizePaletteActionError("Water", 502)).toBe("Water failed (HTTP 502).");
    expect(normalizePaletteActionError("Reminder")).toBe("Reminder failed — check your connection and try again.");
    expect(extractErrorMessage({ error: "x".repeat(200) })?.length).toBe(160);
    expect(extractErrorMessage(["bad"])).toBeUndefined();
  });
});
