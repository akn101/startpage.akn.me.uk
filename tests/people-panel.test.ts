import { describe, it, expect, vi, afterEach } from "vitest";
import {
  MOMENTUM_PEOPLE_TABS,
  extractPeopleArray,
  filterPeoplePayload,
  formatBirthdayDate,
  formatBirthdayRelative,
  formatCatchupRow,
  formatContactSubtitle,
  formatFriendRow,
  getMomentumPeopleTabLabel,
  getPeopleEmptyErrorMessage,
  getPeopleWarning,
  isPeoplePayload,
  normalizePeopleError,
  resolveMomentumPeopleHeader,
  resolveMomentumPeopleTabKey,
  type PeoplePayload,
} from "@/lib/people-panel";

function mkPayload(overrides: Partial<PeoplePayload> = {}): PeoplePayload {
  return {
    birthdays: [
      { uid: "b1", name: "Ada Lovelace", org: "Analytical Engines", birthday: "1815-12-28", nextDate: "2026-12-28", daysUntil: 1, turnsAge: 211 },
      { uid: "b2", name: "Grace Hopper", birthday: "--01-05", nextDate: "2027-01-05", daysUntil: 9, turnsAge: null },
    ],
    contacts: [
      { uid: "c1", name: "Ada Lovelace", org: "Analytical Engines", emails: ["ada@example.test"], birthday: "1815-12-28" },
      { uid: "c2", name: "Alan Turing", org: "Bletchley", emails: ["alan@example.test"], note: "Met in London" },
      { uid: "c3", name: "Linus Example", emails: ["linus@example.test"] },
    ],
    friends: {
      locations: [
        { id: "f1", name: "Sam", city: "London" },
        { id: "f2", name: "Maya", area: { nested: true } },
      ],
    },
    catchups: {
      people: [
        { id: "k1", name: "Noah", days_since: 21.8 },
        { id: "k2", name: "Zoe", note: "Coffee next week", days_since: 10 },
      ],
    },
    carddavStatus: "ok",
    catchupStatus: "ok",
    friendsStatus: "ok",
    lifeConfigured: true,
    ...overrides,
  };
}

afterEach(() => {
  vi.resetModules();
  vi.doUnmock("@/lib/auth");
  vi.doUnmock("@/lib/carddav");
  vi.doUnmock("@/lib/life-api");
  vi.unstubAllGlobals();
});

describe("people-panel helpers", () => {
  it("formats birthday dates strictly in UTC and rejects invalid calendar dates", () => {
    expect(formatBirthdayDate("2026-12-28")).toBe("28 Dec");
    expect(formatBirthdayDate("2027-01-05")).toBe("5 Jan");
    expect(formatBirthdayDate("2026-02-30")).toBe("");
    expect(formatBirthdayDate("invalid")).toBe("");

    expect(formatBirthdayRelative(0)).toBe("today");
    expect(formatBirthdayRelative(1)).toBe("tomorrow");
    expect(formatBirthdayRelative(9)).toBe("in 9d");
  });

  it("extracts arrays safely and never renders objects as [object Object]", () => {
    expect(extractPeopleArray([{ name: "A" }, null, "x"], "items")).toEqual([{ name: "A" }]);
    expect(extractPeopleArray({ entries: [{ name: "B" }] }, "people", "entries")).toEqual([{ name: "B" }]);
    expect(extractPeopleArray({ other: [] }, "people")).toEqual([]);

    expect(formatFriendRow({ id: 7, name: "Maya", area: { nested: true } }, 0)).toEqual({
      key: "7",
      name: "Maya",
      meta: "",
    });
    expect(formatCatchupRow({ id: "k1", name: "Noah", days_since: 21.8 }, 0)).toEqual({
      key: "k1",
      name: "Noah",
      meta: "21d ago",
      title: "Noah — 21d ago",
    });
    expect(formatContactSubtitle({ name: "Linus", emails: ["linus@example.test"] })).toBe("linus@example.test");
    expect(formatContactSubtitle({ name: "Ada", org: "Analytical Engines", emails: ["ada@example.test"] })).toBe(
      "Analytical Engines"
    );
  });

  it("filters birthdays, nearby friends, catch-ups, and directory contacts without showing contacts when idle", () => {
    const payload = mkPayload();

    const idle = filterPeoplePayload(payload, "");
    expect(idle.hasQuery).toBe(false);
    expect(idle.birthdays).toHaveLength(2);
    expect(idle.friends).toHaveLength(2);
    expect(idle.catchups).toHaveLength(2);
    expect(idle.contacts).toHaveLength(0);

    const search = filterPeoplePayload(payload, "bletchley");
    expect(search.hasQuery).toBe(true);
    expect(search.birthdays).toHaveLength(0);
    expect(search.friends).toHaveLength(0);
    expect(search.catchups).toHaveLength(0);
    expect(search.contacts.map((c) => c.name)).toEqual(["Alan Turing"]);
    expect(search.totalMatches).toBe(1);

    const noteSearch = filterPeoplePayload(payload, "coffee");
    expect(noteSearch.catchups.map((c) => c.name)).toEqual(["Zoe"]);
  });

  it("normalizes error messages, validates payload shape, and reports partial upstream warnings", () => {
    expect(normalizePeopleError(401, { error: "Unauthorized" })).toBe("Session expired — sign in again");
    expect(normalizePeopleError(423, { error: "locked" })).toBe("Unlock PIN to view people");
    expect(normalizePeopleError(502, { error: "Upstream unavailable" })).toBe("Upstream unavailable");
    expect(normalizePeopleError(500, null, "Couldn't load people")).toBe("Couldn't load people");

    expect(isPeoplePayload(mkPayload())).toBe(true);
    expect(isPeoplePayload({ error: "bad" })).toBe(false);
    expect(isPeoplePayload(null)).toBe(false);

    expect(getPeopleWarning(mkPayload())).toBeNull();
    expect(getPeopleWarning(mkPayload({ carddavStatus: "error" }))).toBe(
      "CardDAV unavailable — showing Life contacts"
    );
    expect(
      getPeopleWarning(mkPayload({ catchupStatus: "error", friendsStatus: "error" }))
    ).toBe("Unavailable: catch-ups, nearby friends");
    expect(
      getPeopleWarning(mkPayload({ carddavStatus: "error", catchupStatus: "error" }))
    ).toBe("Unavailable: CardDAV, catch-ups");
    expect(
      getPeopleWarning(mkPayload({ carddavStatus: "unconfigured", catchupStatus: "unconfigured", friendsStatus: "unconfigured" }))
    ).toBeNull();

    expect(getPeopleEmptyErrorMessage(null)).toBeNull();
    expect(getPeopleEmptyErrorMessage(mkPayload())).toBeNull();
    expect(getPeopleEmptyErrorMessage(mkPayload({ carddavStatus: "error" }))).toBe(
      "Could not reach CardDAV addressbook"
    );
    expect(
      getPeopleEmptyErrorMessage(mkPayload({ carddavStatus: "error", catchupStatus: "error" }))
    ).toBe("Unavailable: CardDAV, catch-ups");
  });

  it("handles MomentumPeopleCard tab keyboard navigation and header titles", () => {
    expect(MOMENTUM_PEOPLE_TABS).toEqual(["people", "momentum"]);
    expect(getMomentumPeopleTabLabel("people")).toBe("People");
    expect(getMomentumPeopleTabLabel("momentum")).toBe("Momentum");

    expect(resolveMomentumPeopleHeader(false, false)).toBe("Momentum");
    expect(resolveMomentumPeopleHeader(true, true)).toBe("Momentum & People");
    expect(resolveMomentumPeopleHeader(true, false)).toBe("People");

    expect(resolveMomentumPeopleTabKey("ArrowRight", "people")).toBe("momentum");
    expect(resolveMomentumPeopleTabKey("ArrowRight", "momentum")).toBe("people");
    expect(resolveMomentumPeopleTabKey("ArrowLeft", "people")).toBe("momentum");
    expect(resolveMomentumPeopleTabKey("ArrowLeft", "momentum")).toBe("people");
    expect(resolveMomentumPeopleTabKey("Home", "momentum")).toBe("people");
    expect(resolveMomentumPeopleTabKey("End", "people")).toBe("momentum");
    expect(resolveMomentumPeopleTabKey("Enter", "people")).toBeNull();
    expect(resolveMomentumPeopleTabKey("Tab", "momentum")).toBeNull();
  });

  it("sets Cache-Control: no-store, private and exposes Life statuses on /api/integrations/people", async () => {
    vi.doMock("@/lib/auth", () => ({
      NO_STORE: { "Cache-Control": "no-store, private" },
      requireAuth: async () => null,
    }));
    vi.doMock("@/lib/carddav", () => ({
      fetchContactsPayload: async () => ({ contacts: [], status: "ok" }),
      toSafeContactSummary: (c: unknown) => c,
      upcomingBirthdays: () => [],
    }));
    vi.doMock("@/lib/life-api", () => ({
      isLifeConfigured: () => true,
      fetchLifeCatchup: async () => ({ configured: true, ok: false, status: 502, error: "fail" }),
      fetchLifeFriendsLocations: async () => ({ configured: true, ok: true, status: 200, data: { friends: [] } }),
    }));

    const route = await import("@/app/api/integrations/people/route");
    const res = await route.GET(new Request("http://t/api/integrations/people?days=30"));
    expect(res.status).toBe(200);
    expect(res.headers.get("Cache-Control")).toBe("no-store, private");
    const body = await res.json();
    expect(body).toMatchObject({
      carddavStatus: "ok",
      catchupStatus: "error",
      friendsStatus: "ok",
      lifeConfigured: true,
      catchups: null,
      friends: { friends: [] },
    });
  });
});
