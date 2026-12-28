import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import {
  MAX_SESSION_DURATION_S,
  MAX_SESSION_LABEL,
  formatDuration,
  normalizeDurationSeconds,
  normalizeSessionError,
  parseTrackerSession,
  parseTrackerSessions,
  validateSessionLabel,
  validateSessionPayload,
} from "@/lib/time-tracker";

type Row = Record<string, any>;

function createSessionsDb() {
  const tables: Record<string, Row[]> = {};
  const recorded: { table: string; op: string; filters: { col: string; val: unknown }[] }[] = [];
  let failNext: string | null = null;

  class InlineQuery {
    private op = "select";
    private filters: ((r: Row) => boolean)[] = [];
    private filterLog: { col: string; val: unknown }[] = [];
    private payload: any = null;
    private returning = false;
    private one = false;

    constructor(private table: string) {}
    select() { this.returning = true; return this; }
    order() { return this; }
    limit() { return this; }
    insert(p: any) { this.op = "insert"; this.payload = p; return this; }
    eq(col: string, val: unknown) {
      this.filterLog.push({ col, val });
      this.filters.push((r) => r[col] === val);
      return this;
    }
    single() { this.one = true; return this; }
    then(ok?: (v: any) => any, bad?: (e: any) => any) {
      return Promise.resolve(this.run()).then(ok, bad);
    }
    private run() {
      recorded.push({ table: this.table, op: this.op, filters: this.filterLog });
      if (failNext) {
        const msg = failNext;
        failNext = null;
        return { data: null, error: { message: msg } };
      }
      const rows = (tables[this.table] ??= []);
      const hit = (r: Row) => this.filters.every((f) => f(r));
      let out: Row[] = [];
      if (this.op === "select") out = rows.filter(hit);
      if (this.op === "insert") {
        const row = { id: `s-${rows.length + 1}`, ...this.payload };
        rows.push(row);
        out = [row];
      }
      const data = this.returning || this.op === "select" ? (this.one ? out[0] ?? null : out) : null;
      return { data, error: null };
    }
  }

  return {
    db: { from: (t: string) => new InlineQuery(t) },
    seed: (t: string, rows: Row[]) => { tables[t] = rows.map((r) => ({ ...r })); },
    rows: (t: string) => tables[t] ?? [],
    recorded,
    setFailNext: (msg: string | null) => { failNext = msg; },
    reset: () => {
      for (const k of Object.keys(tables)) delete tables[k];
      recorded.length = 0;
      failNext = null;
    },
  };
}

const mockDbState = createSessionsDb();
let mockUid: string | null = null;
let mockBedrockReply = "Slate";
let mockBedrockCalls = 0;

vi.mock("@/lib/supabase-server", () => ({ db: mockDbState.db }));
vi.mock("@/lib/auth", () => ({
  NO_STORE: { "Cache-Control": "no-store, private" } as const,
  getUid: async () => mockUid,
  requireUid: async () =>
    mockUid
      ? { uid: mockUid }
      : Response.json({ error: "Unauthorized" }, { status: 401, headers: { "Cache-Control": "no-store, private" } }),
}));
vi.mock("@anthropic-ai/bedrock-sdk", () => ({
  default: class MockAnthropicBedrock {
    messages = {
      create: async () => {
        mockBedrockCalls += 1;
        return { content: [{ type: "text", text: mockBedrockReply }] };
      },
    };
  },
}));

const loadRoute = async () => import("@/app/api/data/sessions/route");

beforeEach(() => {
  mockDbState.reset();
  mockUid = null;
  mockBedrockReply = "Slate";
  mockBedrockCalls = 0;
  delete process.env.AWS_ACCESS_KEY_ID;
  delete process.env.AWS_SECRET_ACCESS_KEY;
  delete process.env.NOTION_TOKEN;
  delete process.env.NOTION_DATABASE_ID_PROJECTS;
  delete process.env.NOTION_DATABASE_ID_ASSIGNMENTS;
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("lib/time-tracker helpers", () => {
  it("formats valid durations and guards invalid/negative inputs", () => {
    expect(formatDuration(0)).toBe("00:00");
    expect(formatDuration(65.9)).toBe("01:05");
    expect(formatDuration(3661)).toBe("1:01:01");
    expect(formatDuration(-15)).toBe("00:00");
    expect(formatDuration(Number.NaN)).toBe("00:00");
    expect(formatDuration(Number.POSITIVE_INFINITY)).toBe("00:00");
    expect(normalizeDurationSeconds(null)).toBe(0);
    expect(normalizeDurationSeconds(-4)).toBe(0);
    expect(normalizeDurationSeconds(12.6)).toBe(13);
  });

  it("validates session labels and payloads strictly", () => {
    expect(validateSessionLabel("  Ship fix  ")).toEqual({ ok: true, label: "Ship fix" });
    expect(validateSessionLabel("   ").ok).toBe(false);
    expect(validateSessionLabel("x".repeat(MAX_SESSION_LABEL + 1)).ok).toBe(false);
    expect(validateSessionLabel(42).ok).toBe(false);

    const valid = {
      label: "  Review PR  ",
      started_at: "2026-12-28T09:00:00Z",
      ended_at: "2026-12-28T09:10:00Z",
      duration_s: 599.6,
    };
    expect(validateSessionPayload(valid)).toEqual({
      ok: true,
      payload: {
        label: "Review PR",
        started_at: "2026-12-28T09:00:00.000Z",
        ended_at: "2026-12-28T09:10:00.000Z",
        duration_s: 600,
      },
    });

    expect(validateSessionPayload(null).ok).toBe(false);
    expect(validateSessionPayload([]).ok).toBe(false);
    expect(validateSessionPayload({ ...valid, started_at: "bad-date" }).ok).toBe(false);
    expect(validateSessionPayload({ ...valid, ended_at: "2026-12-28T08:59:59Z" }).ok).toBe(false);
    expect(validateSessionPayload({ ...valid, duration_s: -1 }).ok).toBe(false);
    expect(validateSessionPayload({ ...valid, duration_s: Number.NaN }).ok).toBe(false);
    expect(validateSessionPayload({ ...valid, duration_s: MAX_SESSION_DURATION_S + 1 }).ok).toBe(false);
  });

  it("parses tracker sessions safely and normalizes errors", () => {
    expect(
      parseTrackerSession({ id: "s1", label: "Deep work", duration_s: null, project: "  Slate  ", started_at: "2026-12-28T09:00:00Z" }),
    ).toEqual({
      id: "s1",
      label: "Deep work",
      duration_s: 0,
      project: "Slate",
      started_at: "2026-12-28T09:00:00Z",
    });
    expect(parseTrackerSession({ id: "", label: "Bad", duration_s: 10 })).toBeNull();
    expect(parseTrackerSessions([{ id: "a", label: "One", duration_s: 30 }, null, { id: "b" }])).toHaveLength(1);

    expect(normalizeSessionError(401, null, "save")).toBe("Sign in to save timer");
    expect(normalizeSessionError(401, null, "load")).toBe("Sign in to load timers");
    expect(normalizeSessionError(423, null, "save")).toBe("Unlock PIN to save timer");
    expect(normalizeSessionError(500, { error: "DB down" }, "save")).toBe("DB down");
    expect(normalizeSessionError(502, null, "load")).toBe("HTTP 502");
  });
});

describe("/api/data/sessions hardening", () => {
  it("keeps GET public-only when signed out, emits no-store, and sanitizes durations", async () => {
    mockDbState.seed("time_sessions", [
      { id: "pub", label: "Public", duration_s: null, project: "Slate", is_public: true, user_id: "owner" },
      { id: "priv", label: "Private", duration_s: 120, project: null, is_public: false, user_id: "owner" },
    ]);
    const { GET } = await loadRoute();
    const res = await GET();
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe("no-store, private");
    const body = await res.json();
    expect(body.sessions).toHaveLength(1);
    expect(body.sessions[0]).toMatchObject({ id: "pub", duration_s: 0 });
  });

  it("scopes GET to authenticated user and returns 500 + no-store on DB error", async () => {
    mockUid = "owner";
    mockDbState.seed("time_sessions", [
      { id: "mine", label: "Mine", duration_s: 90, is_public: false, user_id: "owner" },
      { id: "other", label: "Other", duration_s: 60, is_public: true, user_id: "someone-else" },
    ]);
    const { GET } = await loadRoute();
    const okRes = await GET();
    expect(okRes.status).toBe(200);
    expect(okRes.headers.get("cache-control")).toBe("no-store, private");
    expect((await okRes.json()).sessions.map((s: Row) => s.id)).toEqual(["mine"]);

    mockDbState.setFailNext("db offline");
    const errRes = await GET();
    expect(errRes.status).toBe(500);
    expect(errRes.headers.get("cache-control")).toBe("no-store, private");
  });

  it("enforces 401 + no-store on POST when signed out", async () => {
    const { POST } = await loadRoute();
    const res = await POST(
      new Request("http://t/api/data/sessions", {
        method: "POST",
        body: JSON.stringify({
          label: "Blocked",
          started_at: "2026-12-28T09:00:00Z",
          ended_at: "2026-12-28T09:05:00Z",
          duration_s: 300,
        }),
      }),
    );
    expect(res.status).toBe(401);
    expect(res.headers.get("cache-control")).toBe("no-store, private");
    expect(mockDbState.rows("time_sessions")).toHaveLength(0);
  });

  it("validates POST payloads and skips Bedrock when AWS creds are unset", async () => {
    mockUid = "owner";
    const { POST } = await loadRoute();

    const badJson = await POST(new Request("http://t/api/data/sessions", { method: "POST", body: "{" }));
    expect(badJson.status).toBe(400);
    expect(badJson.headers.get("cache-control")).toBe("no-store, private");

    const badPayload = await POST(
      new Request("http://t/api/data/sessions", {
        method: "POST",
        body: JSON.stringify({
          label: "   ",
          started_at: "2026-12-28T09:00:00Z",
          ended_at: "2026-12-28T09:05:00Z",
          duration_s: 300,
        }),
      }),
    );
    expect(badPayload.status).toBe(400);
    expect(badPayload.headers.get("cache-control")).toBe("no-store, private");

    const badOrder = await POST(
      new Request("http://t/api/data/sessions", {
        method: "POST",
        body: JSON.stringify({
          label: "Time travel",
          started_at: "2026-12-28T10:00:00Z",
          ended_at: "2026-12-28T09:00:00Z",
          duration_s: 60,
        }),
      }),
    );
    expect(badOrder.status).toBe(400);

    const ok = await POST(
      new Request("http://t/api/data/sessions", {
        method: "POST",
        body: JSON.stringify({
          label: "  Docs pass  ",
          started_at: "2026-12-28T09:00:00Z",
          ended_at: "2026-12-28T09:05:00Z",
          duration_s: 300.4,
        }),
      }),
    );
    expect(ok.status).toBe(200);
    expect(ok.headers.get("cache-control")).toBe("no-store, private");
    expect((await ok.json()).session).toMatchObject({ label: "Docs pass", duration_s: 300 });
    expect(mockBedrockCalls).toBe(0);
    expect(mockDbState.rows("time_sessions")[0]).toMatchObject({ user_id: "owner", label: "Docs pass", duration_s: 300 });
  });

  it("accepts only exact Notion project names from Bedrock and tolerates failures", async () => {
    mockUid = "owner";
    process.env.AWS_ACCESS_KEY_ID = "dummy-aws-key";
    process.env.AWS_SECRET_ACCESS_KEY = "dummy-aws-secret";
    process.env.NOTION_TOKEN = "dummy-notion-token";
    process.env.NOTION_DATABASE_ID_PROJECTS = "proj-db";
    process.env.NOTION_DATABASE_ID_ASSIGNMENTS = "assign-db";

    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string) => {
        if (url.includes("proj-db")) {
          return new Response(
            JSON.stringify({ results: [{ properties: { Name: { title: [{ plain_text: "Slate" }] } } }] }),
            { status: 200 },
          );
        }
        return new Response(JSON.stringify({ results: [] }), { status: 200 });
      }),
    );

    const { POST } = await loadRoute();
    mockBedrockReply = "slate";
    const matched = await POST(
      new Request("http://t/api/data/sessions", {
        method: "POST",
        body: JSON.stringify({
          label: "Fix Startpage",
          started_at: "2026-12-28T09:00:00Z",
          ended_at: "2026-12-28T09:15:00Z",
          duration_s: 900,
        }),
      }),
    );
    expect(matched.status).toBe(200);
    expect((await matched.json()).session).toMatchObject({ project: "Slate" });
    expect(mockBedrockCalls).toBe(1);

    mockBedrockReply = "Hallucinated Project";
    const ignored = await POST(
      new Request("http://t/api/data/sessions", {
        method: "POST",
        body: JSON.stringify({
          label: "Random",
          started_at: "2026-12-28T09:20:00Z",
          ended_at: "2026-12-28T09:25:00Z",
          duration_s: 300,
        }),
      }),
    );
    expect(ignored.status).toBe(200);
    expect((await ignored.json()).session.project).toBeUndefined();

    mockDbState.setFailNext("insert failed");
    const dbErr = await POST(
      new Request("http://t/api/data/sessions", {
        method: "POST",
        body: JSON.stringify({
          label: "Fail save",
          started_at: "2026-12-28T09:30:00Z",
          ended_at: "2026-12-28T09:35:00Z",
          duration_s: 300,
        }),
      }),
    );
    expect(dbErr.status).toBe(500);
    expect(dbErr.headers.get("cache-control")).toBe("no-store, private");
  });
});
