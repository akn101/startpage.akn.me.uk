import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { KEY, OWNER, authed, json } from "./helpers";

let mockAuthed = false;
vi.mock("@/lib/auth", () => ({
  NO_STORE: { "Cache-Control": "no-store, private" },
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
  it("/api/integrations/reminders requires owner auth (GET/POST/PATCH) and validates payloads", async () => {
    const { GET, POST, PATCH } = await load("@/app/api/integrations/reminders/route");
    expect((await GET(new Request("http://t/api/integrations/reminders"))).status).toBe(401);
    expect(
      (await POST(new Request("http://t/api/integrations/reminders", { method: "POST", body: JSON.stringify({ summary: "x" }) }))).status
    ).toBe(401);
    expect(
      (await PATCH(new Request("http://t/api/integrations/reminders", { method: "PATCH", body: JSON.stringify({ href: "/a", completed: true }) }))).status
    ).toBe(401);

    mockAuthed = true;
    for (const payload of [
      null,
      { summary: "x".repeat(501) },
      { summary: "ok", due: "2027-02-31" },
      { summary: "ok", priority: 1.5 },
      { summary: "ok", notes: "n".repeat(4001) },
    ]) {
      const bad = await POST(
        new Request("http://t/api/integrations/reminders", {
          method: "POST",
          body: JSON.stringify(payload),
        })
      );
      expect(bad.status).toBe(400);
      expect(bad.headers.get("cache-control")).toBe("no-store, private");
    }
    const badPatch = await PATCH(
      new Request("http://t/api/integrations/reminders", {
        method: "PATCH",
        body: "null",
      })
    );
    expect(badPatch.status).toBe(400);
    expect(badPatch.headers.get("cache-control")).toBe("no-store, private");
  });

  it("/api/integrations/people requires owner auth (GET)", async () => {
    const { GET } = await load("@/app/api/integrations/people/route");
    expect((await GET(new Request("http://t/api/integrations/people"))).status).toBe(401);
  });

  it("/api/integrations/github and /api/integrations/notion require owner auth (GET)", async () => {
    const gh = await load("@/app/api/integrations/github/route");
    const notion = await load("@/app/api/integrations/notion/route");
    expect((await gh.GET()).status).toBe(401);
    expect((await notion.GET()).status).toBe(401);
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

    // Valid key returns unconfigured shape cleanly with no-store
    const ok = await GET(authed(url));
    expect(ok.status).toBe(200);
    expect(ok.headers.get("cache-control")).toBe("no-store, private");
    expect(await ok.json()).toEqual({ reminders: [], status: "unconfigured" });

    // Rejects non-object JSON, out-of-range priority, and oversized summary/notes
    for (const payload of [
      null,
      { summary: "x".repeat(501) },
      { summary: "ok", priority: 10 },
      { summary: "ok", priority: 1.5 },
      { summary: "ok", notes: "n".repeat(4001) },
      { summary: "ok", notes: 123 },
    ]) {
      const bad = await POST(json(url, "POST", payload));
      expect(bad.status).toBe(400);
      expect(bad.headers.get("cache-control")).toBe("no-store, private");
    }
    expect((await PATCH(json(url, "PATCH", null))).status).toBe(400);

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
    expect(unconf.headers.get("cache-control")).toContain("no-store");
    expect(await unconf.json()).toMatchObject({
      birthdays: [],
      contacts: [],
      carddavStatus: "unconfigured",
      catchupStatus: "unconfigured",
      friendsStatus: "unconfigured",
      lifeConfigured: false,
    });

    process.env.CARDDAV_URL = "https://dav.example.test/addressbooks/u/contacts/";
    process.env.CALDAV_USERNAME = "u";
    process.env.CALDAV_PASSWORD = "p";
    process.env.LIFE_API_TOKEN = "dummy-life-token";
    const vcard = "BEGIN:VCARD\r\nUID:p1\r\nFN:Sam Example\r\nTEL:+44 1234 567890\r\nBDAY:1998-01-01\r\nEND:VCARD";
    vi.stubGlobal(
      "fetch",
      vi.fn(async (u: string, init: RequestInit = {}) => {
        if (String(u).includes("/people/catchup")) {
          return new Response(JSON.stringify({ error: "down" }), { status: 502 });
        }
        if (String(u).includes("/friends/locations")) {
          return new Response(JSON.stringify({ friends: [{ name: "Alex", city: "London" }] }), { status: 200 });
        }
        return new Response(
          init.method === "PROPFIND"
            ? `<d:multistatus><d:response><d:href>/addressbooks/u/contacts/</d:href><d:propstat><d:prop><d:resourcetype><d:collection/><card:addressbook/></d:resourcetype></d:prop></d:propstat></d:response></d:multistatus>`
            : `<d:multistatus><d:response><card:address-data>${vcard}</card:address-data></d:response></d:multistatus>`,
          { status: 200 }
        );
      })
    );

    const res = await GET(new Request("http://t/api/integrations/people?days=30"));
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toContain("no-store");
    const text = await res.text();
    expect(text).not.toContain("+44 1234 567890");
    expect(text).not.toContain('"tels"');
    const parsed = JSON.parse(text);
    expect(parsed.contacts[0]).toMatchObject({ uid: "p1", name: "Sam Example" });
    expect(parsed).toMatchObject({
      carddavStatus: "ok",
      catchupStatus: "error",
      friendsStatus: "ok",
      lifeConfigured: true,
    });
  });

  it("/api/integrations/life handles unconfigured gracefully, emits no-store, flags rejected slices, and validates POST kinds", async () => {
    mockAuthed = true;
    const { GET, POST } = await load("@/app/api/integrations/life/route");

    const getRes = await GET();
    expect(getRes.status).toBe(200);
    expect(getRes.headers.get("cache-control")).toContain("no-store");
    expect(await getRes.json()).toEqual({ configured: false });

    const unconfPost = await POST(
      new Request("http://t/api/integrations/life", { method: "POST", body: JSON.stringify({ kind: "water", water_ml: 250 }) })
    );
    expect(unconfPost.status).toBe(503);
    expect(unconfPost.headers.get("cache-control")).toContain("no-store");

    process.env.LIFE_API_TOKEN = "dummy-test-token";
    const badPost = await POST(
      new Request("http://t/api/integrations/life", { method: "POST", body: JSON.stringify({ kind: "unknown" }) })
    );
    expect(badPost.status).toBe(400);
    expect(badPost.headers.get("cache-control")).toContain("no-store");

    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ ok: true }), { status: 200 })));
    const okPost = await POST(
      new Request("http://t/api/integrations/life", {
        method: "POST",
        body: JSON.stringify({ kind: "pursuit", pursuit: "Latin", duration_min: 20 }),
      })
    );
    expect(okPost.status).toBe(200);
    expect(okPost.headers.get("cache-control")).toContain("no-store");
    expect(await okPost.json()).toMatchObject({ ok: true, kind: "pursuit" });

    vi.stubGlobal(
      "fetch",
      vi.fn(async (u: string) => {
        if (String(u).includes("/life/pursuits")) return Promise.reject(new Error("timeout"));
        return new Response(JSON.stringify({ ok: true }), { status: 200 });
      })
    );
    const snapRes = await GET();
    expect(snapRes.status).toBe(200);
    expect(snapRes.headers.get("cache-control")).toContain("no-store");
    const snap = await snapRes.json();
    expect(snap.pursuits).toBeNull();
    expect(snap.errors?.pursuits).toBe(true);
    expect(snap.errors?.food).toBe(false);
  });
});

describe("unified projects and github-autofix routes", () => {
  it("/api/integrations/projects requires owner auth (GET/POST/PATCH)", async () => {
    const { GET, POST, PATCH } = await load("@/app/api/integrations/projects/route");
    expect((await GET()).status).toBe(401);
    expect(
      (
        await POST(
          new Request("http://t/api/integrations/projects", {
            method: "POST",
            body: JSON.stringify({ type: "project", data: { name: "Demo" } }),
          })
        )
      ).status
    ).toBe(401);
    expect(
      (
        await PATCH(
          new Request("http://t/api/integrations/projects", {
            method: "PATCH",
            body: JSON.stringify({ id: "t1", status: "Done" }),
          })
        )
      ).status
    ).toBe(401);
  });

  it("/api/integrations/projects merges life-api /life/projects and forwards sync_caldav", async () => {
    mockAuthed = true;
    process.env.LIFE_API_TOKEN = "dummy-life-token";
    delete process.env.NOTION_TOKEN;

    const captured: { url: string; method?: string; body?: unknown }[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (u: string, init: RequestInit = {}) => {
        captured.push({
          url: u,
          method: init.method,
          body: init.body ? JSON.parse(String(init.body)) : undefined,
        });
        if (init.method === "POST") {
          return new Response(JSON.stringify({ id: "dav-p2" }), { status: 200 });
        }
        if (init.method === "PATCH") {
          return new Response(JSON.stringify({ ok: true }), { status: 200 });
        }
        return new Response(
          JSON.stringify({
            projects: [
              {
                id: "dav-p1",
                name: "Slate",
                category: "Work",
                color: "blue",
                status: "Active",
                tasks: [{ id: "dt1", title: "Ship Bento", status: "In Progress" }],
              },
            ],
          }),
          { status: 200 }
        );
      })
    );

    const { GET, POST, PATCH } = await load("@/app/api/integrations/projects/route");
    const getRes = await GET();
    expect(getRes.status).toBe(200);
    const data = await getRes.json();
    expect(data.lifeStatus).toBe("ok");
    expect(data.projects[0]).toMatchObject({ id: "dav-p1", name: "Slate", source: "dav" });
    expect(data.tasks[0]).toMatchObject({ id: "dt1", title: "Ship Bento", source: "dav" });

    const postRes = await POST(
      new Request("http://t/api/integrations/projects", {
        method: "POST",
        body: JSON.stringify({ type: "task", data: { title: "Verify DAV", project: "Slate" } }),
      })
    );
    expect(postRes.status).toBe(200);
    expect(captured.find((c) => c.method === "POST")?.body).toMatchObject({
      type: "task",
      title: "Verify DAV",
      project: "Slate",
      sync_caldav: true,
    });

    const patchRes = await PATCH(
      new Request("http://t/api/integrations/projects", {
        method: "PATCH",
        body: JSON.stringify({ id: "dt1", status: "Done", source: "dav" }),
      })
    );
    expect(patchRes.status).toBe(200);
    expect(captured.find((c) => c.method === "PATCH")?.body).toMatchObject({
      id: "dt1",
      status: "Done",
      sync_caldav: true,
    });
  });

  it("/api/integrations/github-autofix enforces 401, repo regex, 503 unconfigured, and handoff dispatch", async () => {
    const { POST } = await load("@/app/api/integrations/github-autofix/route");
    const valid = {
      repo: "aknhq/startpage",
      title: "CI build failed",
      url: "https://github.com/aknhq/startpage/pull/10",
      pr: 10,
      kind: "prs",
    };

    expect(
      (await POST(new Request("http://t/api/integrations/github-autofix", { method: "POST", body: JSON.stringify(valid) }))).status
    ).toBe(401);

    mockAuthed = true;
    // Invalid repo strings
    for (const badRepo of ["no-slash", "a/b/c", "../evil", "owner/name;rm -rf /", ""]) {
      const r = await POST(
        new Request("http://t/api/integrations/github-autofix", {
          method: "POST",
          body: JSON.stringify({ ...valid, repo: badRepo }),
        })
      );
      expect(r.status).toBe(400);
    }

    // Non-object JSON -> clean 400 with no-store, private
    const nonObj = await POST(
      new Request("http://t/api/integrations/github-autofix", {
        method: "POST",
        body: "null",
      })
    );
    expect(nonObj.status).toBe(400);
    expect(nonObj.headers.get("cache-control")).toBe("no-store, private");

    // Unsafe URL scheme
    const badUrl = await POST(
      new Request("http://t/api/integrations/github-autofix", {
        method: "POST",
        body: JSON.stringify({ ...valid, url: "javascript:alert(1)" }),
      })
    );
    expect(badUrl.status).toBe(400);
    expect(badUrl.headers.get("cache-control")).toBe("no-store, private");

    // Unconfigured -> clean 503
    const unconf = await POST(
      new Request("http://t/api/integrations/github-autofix", {
        method: "POST",
        body: JSON.stringify(valid),
      })
    );
    expect(unconf.status).toBe(503);
    expect(unconf.headers.get("cache-control")).toBe("no-store, private");
    expect(await unconf.json()).toMatchObject({
      configured: false,
      error: "Set LIFE_API_URL and LIFE_API_TOKEN in Vercel to dispatch to Aria",
    });

    // Configured -> posts handoff to Aria
    process.env.LIFE_API_TOKEN = "dummy-life-token";
    let sent: { url: string; body: Record<string, unknown> } | null = null;
    vi.stubGlobal(
      "fetch",
      vi.fn(async (u: string, init: RequestInit = {}) => {
        sent = { url: u, body: JSON.parse(String(init.body)) };
        return new Response(JSON.stringify({ id: "h-123" }), { status: 200 });
      })
    );

    const ok = await POST(
      new Request("http://t/api/integrations/github-autofix", {
        method: "POST",
        body: JSON.stringify(valid),
      })
    );
    expect(ok.status).toBe(200);
    expect(ok.headers.get("cache-control")).toBe("no-store, private");
    expect(sent).not.toBeNull();
    expect(sent!.url).toMatch(/\/handoffs$/);
    expect(sent!.body).toMatchObject({
      from_agent: "user",
      to_agent: "aria",
      priority: "normal",
      wake: true,
    });
  });
});
