import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";

let mockAuthed = false;
vi.mock("@/lib/auth", () => ({
  NO_STORE: { "Cache-Control": "no-store" } as const,
  requireAuth: async () =>
    mockAuthed
      ? null
      : Response.json({ error: "Unauthorized" }, { status: 401, headers: { "Cache-Control": "no-store" } }),
  requireOwner: async () =>
    mockAuthed
      ? { uid: "owner" }
      : Response.json({ error: "Unauthorized" }, { status: 401, headers: { "Cache-Control": "no-store" } }),
  isAuthenticated: async () => mockAuthed,
}));

const load = async (p: string) => import(p);

beforeEach(() => {
  mockAuthed = false;
  delete process.env.LIFE_API_URL;
  delete process.env.LIFE_API_TOKEN;
  delete process.env.SUBSONIC_URL;
  delete process.env.SUBSONIC_USER;
  delete process.env.SUBSONIC_PASSWORD;
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("401 gating and NO_STORE on briefing, music, and subsonic routes", () => {
  it("rejects unauthenticated requests with 401 and Cache-Control: no-store", async () => {
    const briefing = await load("@/app/api/integrations/briefing/route");
    const music = await load("@/app/api/integrations/music/route");
    const subRandom = await load("@/app/api/music/subsonic/random/route");
    const subSearch = await load("@/app/api/music/subsonic/search/route");
    const subCover = await load("@/app/api/music/subsonic/cover/[id]/route");
    const subStream = await load("@/app/api/music/subsonic/stream/[id]/route");

    const responses = [
      await briefing.GET(new Request("http://t/api/integrations/briefing")),
      await music.GET(),
      await music.POST(
        new Request("http://t/api/integrations/music", {
          method: "POST",
          body: JSON.stringify({ action: "play_pause" }),
        })
      ),
      await subRandom.GET(),
      await subSearch.GET(new Request("http://t/api/music/subsonic/search?q=jazz")),
      await subCover.GET(new Request("http://t/api/music/subsonic/cover/al-1"), {
        params: Promise.resolve({ id: "al-1" }),
      }),
      await subStream.GET(new Request("http://t/api/music/subsonic/stream/tr-1"), {
        params: Promise.resolve({ id: "tr-1" }),
      }),
    ];

    for (const res of responses) {
      expect(res.status).toBe(401);
      expect(res.headers.get("cache-control")).toBe("no-store");
    }
  });
});

describe("/api/integrations/briefing", () => {
  it("validates kind strictly and degrades gracefully when unconfigured", async () => {
    mockAuthed = true;
    const { GET } = await load("@/app/api/integrations/briefing/route");

    const bad = await GET(new Request("http://t/api/integrations/briefing?kind=invalid"));
    expect(bad.status).toBe(400);
    expect(bad.headers.get("cache-control")).toBe("no-store");

    const unconf = await GET(new Request("http://t/api/integrations/briefing"));
    expect(unconf.status).toBe(200);
    expect(unconf.headers.get("cache-control")).toBe("no-store");
    expect(await unconf.json()).toEqual({
      configured: false,
      active_kind: null,
      briefing: null,
      recent: [],
    });
  });

  it("forwards valid kinds to life-api with audience=dashboard", async () => {
    mockAuthed = true;
    process.env.LIFE_API_URL = "https://life.example.test";
    process.env.LIFE_API_TOKEN = "dummy-life-token";

    let capturedUrl = "";
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string) => {
        capturedUrl = url;
        return new Response(
          JSON.stringify({
            active_kind: "morning",
            briefing: { title: "Morning brief", summary: "All green", highlights: ["Ship Lane B"] },
            recent: [],
          }),
          { status: 200 }
        );
      })
    );

    const { GET } = await load("@/app/api/integrations/briefing/route");
    const res = await GET(new Request("http://t/api/integrations/briefing?kind=morning"));
    expect(res.status).toBe(200);
    expect(capturedUrl).toBe(
      "https://life.example.test/life/briefings/latest?kind=morning&audience=dashboard"
    );
    const body = await res.json();
    expect(body).toMatchObject({
      configured: true,
      ok: true,
      active_kind: "morning",
      briefing: { title: "Morning brief" },
    });
  });

  it("returns briefing: null if upstream returns a JSON array", async () => {
    mockAuthed = true;
    process.env.LIFE_API_URL = "https://life.example.test";
    process.env.LIFE_API_TOKEN = "dummy-life-token";

    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response(JSON.stringify(["unexpected"]), { status: 200 }))
    );

    const { GET } = await load("@/app/api/integrations/briefing/route");
    const res = await GET(new Request("http://t/api/integrations/briefing?kind=weekly"));
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect(await res.json()).toMatchObject({
      configured: true,
      ok: true,
      active_kind: "weekly",
      briefing: null,
      recent: [],
    });
  });
});

describe("/api/integrations/music", () => {
  it("handles unconfigured GET/POST cleanly and enforces action validation", async () => {
    mockAuthed = true;
    const { GET, POST } = await load("@/app/api/integrations/music/route");

    const getUnconf = await GET();
    expect(getUnconf.status).toBe(200);
    expect(getUnconf.headers.get("cache-control")).toBe("no-store");
    expect(await getUnconf.json()).toMatchObject({
      configured: false,
      lifeConfigured: false,
      subsonicConfigured: false,
      navidromeUrl: "https://cloud.akn.me.uk/music",
    });

    const badAction = await POST(
      new Request("http://t/api/integrations/music", {
        method: "POST",
        body: JSON.stringify({ action: "delete_library" }),
      })
    );
    expect(badAction.status).toBe(400);

    const badAirplay = await POST(
      new Request("http://t/api/integrations/music", {
        method: "POST",
        body: JSON.stringify({ action: "airplay_select", target_device: "   " }),
      })
    );
    expect(badAirplay.status).toBe(400);

    const badVol = await POST(
      new Request("http://t/api/integrations/music", {
        method: "POST",
        body: JSON.stringify({ action: "volume_set", value: "loud" }),
      })
    );
    expect(badVol.status).toBe(400);

    const postUnconf = await POST(
      new Request("http://t/api/integrations/music", {
        method: "POST",
        body: JSON.stringify({ action: "play_pause" }),
      })
    );
    expect(postUnconf.status).toBe(503);
    expect(await postUnconf.json()).toEqual({
      configured: false,
      error: "Set LIFE_API_URL and LIFE_API_TOKEN in Vercel",
    });
  });

  it("clamps volume_set to 0..100, strips secret-like fields, and forwards to life-api", async () => {
    mockAuthed = true;
    process.env.LIFE_API_URL = "https://life.example.test";
    process.env.LIFE_API_TOKEN = "dummy-life-token";

    const sentBodies: Record<string, unknown>[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (_url: string, init: RequestInit = {}) => {
        if (init.method === "POST") {
          sentBodies.push(JSON.parse(String(init.body)));
          return new Response(JSON.stringify({ ok: true }), { status: 200 });
        }
        return new Response(
          JSON.stringify({
            now_playing: { title: "Nights", artist: "Frank", password: "should-strip" },
            api_token: "should-strip",
            airplay_devices: [{ name: "Office HomePod", active: true }],
          }),
          { status: 200 }
        );
      })
    );

    const { GET, POST } = await load("@/app/api/integrations/music/route");
    const getRes = await GET();
    expect(getRes.status).toBe(200);
    const getText = await getRes.text();
    expect(getText).not.toContain("should-strip");
    expect(JSON.parse(getText).life.now_playing).toMatchObject({ title: "Nights", artist: "Frank" });

    const hi = await POST(
      new Request("http://t/api/integrations/music", {
        method: "POST",
        body: JSON.stringify({ action: "volume_set", value: 185 }),
      })
    );
    expect(hi.status).toBe(200);

    const lo = await POST(
      new Request("http://t/api/integrations/music", {
        method: "POST",
        body: JSON.stringify({ action: "volume_set", value: -20 }),
      })
    );
    expect(lo.status).toBe(200);

    expect(sentBodies).toEqual([
      { action: "volume_set", value: 100 },
      { action: "volume_set", value: 0 },
    ]);
  });
});

describe("Subsonic routes and validation", () => {
  it("returns 503 when unconfigured and rejects invalid IDs with 400", async () => {
    mockAuthed = true;
    const subRandom = await load("@/app/api/music/subsonic/random/route");
    const subCover = await load("@/app/api/music/subsonic/cover/[id]/route");
    const subStream = await load("@/app/api/music/subsonic/stream/[id]/route");
    const subSearch = await load("@/app/api/music/subsonic/search/route");

    expect((await subRandom.GET()).status).toBe(503);

    process.env.SUBSONIC_URL = "https://music.example.test";
    process.env.SUBSONIC_USER = "demo";
    process.env.SUBSONIC_PASSWORD = "demo-password";

    for (const badId of ["../etc/passwd", "tr?x=1", "a/b", "bad id"]) {
      const c = await subCover.GET(new Request("http://t/api/music/subsonic/cover/x"), {
        params: Promise.resolve({ id: badId }),
      });
      const s = await subStream.GET(new Request("http://t/api/music/subsonic/stream/x"), {
        params: Promise.resolve({ id: badId }),
      });
      expect(c.status).toBe(400);
      expect(s.status).toBe(400);
    }

    const emptySearch = await subSearch.GET(new Request("http://t/api/music/subsonic/search?q=%20"));
    expect(emptySearch.status).toBe(400);
  });

  it("uses redirect:manual, rejects 302 redirects, and returns sanitized tracks", async () => {
    mockAuthed = true;
    process.env.SUBSONIC_URL = "https://music.example.test";
    process.env.SUBSONIC_USER = "demo";
    process.env.SUBSONIC_PASSWORD = "demo-password";

    let capturedInit: RequestInit | undefined;
    vi.stubGlobal(
      "fetch",
      vi.fn(async (_url: string, init: RequestInit = {}) => {
        capturedInit = init;
        return new Response(
          JSON.stringify({
            "subsonic-response": {
              status: "ok",
              randomSongs: {
                song: [{ id: "tr-1", title: "Midnight", artist: "Artist", coverArt: "al-1", duration: 210 }],
              },
            },
          }),
          { status: 200 }
        );
      })
    );

    const subRandom = await load("@/app/api/music/subsonic/random/route");
    const okRes = await subRandom.GET();
    expect(okRes.status).toBe(200);
    expect(capturedInit?.redirect).toBe("manual");
    const data = await okRes.json();
    expect(data).toEqual([
      {
        id: "tr-1",
        title: "Midnight",
        artist: "Artist",
        album: null,
        coverUrl: "/api/music/subsonic/cover/al-1",
        streamUrl: "/api/music/subsonic/stream/tr-1",
        duration: 210,
      },
    ]);

    // 302 redirect on stream should fail cleanly with 502
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response(null, { status: 302, headers: { location: "https://login.example" } }))
    );
    const subStream = await load("@/app/api/music/subsonic/stream/[id]/route");
    const redir = await subStream.GET(new Request("http://t/api/music/subsonic/stream/tr-1"), {
      params: Promise.resolve({ id: "tr-1" }),
    });
    expect(redir.status).toBe(502);
    expect(redir.headers.get("cache-control")).toBe("no-store");
  });
});
