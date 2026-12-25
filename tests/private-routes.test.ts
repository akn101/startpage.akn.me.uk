import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { KEY, OWNER, authed, json } from "./helpers";

let mockAuthed = false;
vi.mock("@/lib/auth", () => ({
  requireAuth: async () =>
    mockAuthed ? null : Response.json({ error: "Unauthorized" }, { status: 401 }),
  isAuthenticated: async () => mockAuthed,
}));

const load = async (p: string) => import(p);

beforeEach(() => {
  mockAuthed = false;
  process.env.AKNCLIENT_API_KEY = KEY;
  process.env.STARTPAGE_OWNER_UID = OWNER;
  delete process.env.CALDAV_URL;
  delete process.env.CALDAV_REMINDERS_URL;
  delete process.env.CARDDAV_URL;
  delete process.env.LIFE_API_TOKEN;
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("401 enforcement on new private routes", () => {
  it("/api/integrations/reminders requires owner auth (GET/POST/PATCH)", async () => {
    const { GET, POST, PATCH } = await load("@/app/api/integrations/reminders/route");
    expect((await GET(new Request("http://t/api/integrations/reminders"))).status).toBe(401);
    expect(
      (await POST(new Request("http://t/api/integrations/reminders", { method: "POST", body: JSON.stringify({ summary: "x" }) }))).status
    ).toBe(401);
    expect(
      (await PATCH(new Request("http://t/api/integrations/reminders", { method: "PATCH", body: JSON.stringify({ href: "/a", completed: true }) }))).status
    ).toBe(401);
  });

  it("/api/integrations/people requires owner auth (GET)", async () => {
    const { GET } = await load("@/app/api/integrations/people/route");
    expect((await GET(new Request("http://t/api/integrations/people"))).status).toBe(401);
  });

  it("/api/integrations/life requires owner auth (GET/POST)", async () => {
    const { GET, POST } = await load("@/app/api/integrations/life/route");
    expect((await GET()).status).toBe(401);
    expect(
      (await POST(new Request("http://t/api/integrations/life", { method: "POST", body: JSON.stringify({ kind: "water", water_ml: 250 }) }))).status
    ).toBe(401);
  });

  it("/api/aknclient/reminders requires AKNCLIENT_API_KEY (GET/POST/PATCH) and 503 if unset", async () => {
    const { GET, POST, PATCH } = await load("@/app/api/aknclient/reminders/route");
    const url = "/api/aknclient/reminders";
    const noKey = (m = "GET", body?: unknown) =>
      new Request(`http://t${url}`, { method: m, body: body ? JSON.stringify(body) : undefined });
    const badKey = (m = "GET", body?: unknown) =>
      new Request(`http://t${url}`, {
        method: m,
        headers: { authorization: "Bearer wrong" },
        body: body ? JSON.stringify(body) : undefined,
      });

    expect((await GET(noKey())).status).toBe(401);
    expect((await GET(badKey())).status).toBe(401);
    expect((await POST(noKey("POST", { summary: "x" }))).status).toBe(401);
    expect((await POST(badKey("POST", { summary: "x" }))).status).toBe(401);
    expect((await PATCH(noKey("PATCH", { href: "/a", completed: true }))).status).toBe(401);
    expect((await PATCH(badKey("PATCH", { href: "/a", completed: true }))).status).toBe(401);

    // Valid key returns unconfigured shape cleanly
    const ok = await GET(authed(url));
    expect(ok.status).toBe(200);
    expect(await ok.json()).toEqual({ reminders: [], status: "unconfigured" });

    // Missing env var -> 503
    delete process.env.AKNCLIENT_API_KEY;
    expect((await GET(json(url, "GET", undefined))).status).toBe(503);
  });
});

describe("authenticated behaviour of people and life proxies", () => {
  it("/api/integrations/people degrades cleanly when unconfigured and omits raw phones when configured", async () => {
    mockAuthed = true;
    const { GET } = await load("@/app/api/integrations/people/route");
    const unconf = await GET(new Request("http://t/api/integrations/people"));
    expect(unconf.status).toBe(200);
    expect(await unconf.json()).toMatchObject({
      birthdays: [],
      contacts: [],
      carddavStatus: "unconfigured",
      lifeConfigured: false,
    });

    process.env.CARDDAV_URL = "https://dav.example.test/addressbooks/u/contacts/";
    process.env.CALDAV_USERNAME = "u";
    process.env.CALDAV_PASSWORD = "p";
    const vcard = "BEGIN:VCARD\r\nUID:p1\r\nFN:Sam Example\r\nTEL:+44 1234 567890\r\nBDAY:1998-01-01\r\nEND:VCARD";
    vi.stubGlobal(
      "fetch",
      vi.fn(async (_u: string, init: RequestInit = {}) =>
        new Response(
          init.method === "PROPFIND"
            ? `<d:multistatus><d:response><d:href>/addressbooks/u/contacts/</d:href><d:propstat><d:prop><d:resourcetype><d:collection/><card:addressbook/></d:resourcetype></d:prop></d:propstat></d:response></d:multistatus>`
            : `<d:multistatus><d:response><card:address-data>${vcard}</card:address-data></d:response></d:multistatus>`,
          { status: 200 }
        )
      )
    );

    const res = await GET(new Request("http://t/api/integrations/people?days=30"));
    expect(res.status).toBe(200);
    const text = await res.text();
    expect(text).not.toContain("+44 1234 567890");
    expect(text).not.toContain('"tels"');
    expect(JSON.parse(text).contacts[0]).toMatchObject({ uid: "p1", name: "Sam Example" });
  });

  it("/api/integrations/life handles unconfigured gracefully and validates POST kinds", async () => {
    mockAuthed = true;
    const { GET, POST } = await load("@/app/api/integrations/life/route");

    const getRes = await GET();
    expect(getRes.status).toBe(200);
    expect(await getRes.json()).toEqual({ configured: false });

    const unconfPost = await POST(
      new Request("http://t/api/integrations/life", { method: "POST", body: JSON.stringify({ kind: "water", water_ml: 250 }) })
    );
    expect(unconfPost.status).toBe(503);

    process.env.LIFE_API_TOKEN = "dummy-test-token";
    const badPost = await POST(
      new Request("http://t/api/integrations/life", { method: "POST", body: JSON.stringify({ kind: "unknown" }) })
    );
    expect(badPost.status).toBe(400);

    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ ok: true }), { status: 200 })));
    const okPost = await POST(
      new Request("http://t/api/integrations/life", {
        method: "POST",
        body: JSON.stringify({ kind: "pursuit", pursuit: "Latin", duration_min: 20 }),
      })
    );
    expect(okPost.status).toBe(200);
    expect(await okPost.json()).toMatchObject({ ok: true, kind: "pursuit" });
  });
});
