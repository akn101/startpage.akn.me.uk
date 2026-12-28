import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import {
  MAX_DELETE_IDS,
  MAX_TODO_TEXT,
  buildTodoRows,
  getBondsWarning,
  normalizeTodoError,
  parseBondsTodos,
  parseTodoItems,
  pruneBondsDone,
  rollbackBondsDone,
  validateMigrateSuggestions,
  validateTodoIds,
  validateTodoText,
} from "@/lib/todos-widget";

type Row = Record<string, any>;

function createInlineDb() {
  const tables: Record<string, Row[]> = {};
  const recorded: { table: string; op: string; filters: { kind: string; col: string; val: unknown }[] }[] = [];
  let failDelete: string | null = null;

  class InlineQuery {
    private op = "select";
    private filters: ((r: Row) => boolean)[] = [];
    private filterLog: { kind: string; col: string; val: unknown }[] = [];
    private payload: any = null;
    private returning = false;
    private one = false;

    constructor(private table: string) {}
    select() { this.returning = true; return this; }
    order() { return this; }
    insert(p: any) { this.op = "insert"; this.payload = p; return this; }
    update(p: any) { this.op = "update"; this.payload = p; return this; }
    delete() { this.op = "delete"; return this; }
    eq(col: string, val: unknown) {
      this.filterLog.push({ kind: "eq", col, val });
      this.filters.push((r) => r[col] === val);
      return this;
    }
    in(col: string, vals: unknown[]) {
      this.filterLog.push({ kind: "in", col, val: vals });
      this.filters.push((r) => vals.includes(r[col]));
      return this;
    }
    single() { this.one = true; return this; }
    then(ok?: (v: any) => any, bad?: (e: any) => any) {
      return Promise.resolve(this.run()).then(ok, bad);
    }
    private run() {
      recorded.push({ table: this.table, op: this.op, filters: this.filterLog });
      const rows = (tables[this.table] ??= []);
      const hit = (r: Row) => this.filters.every((f) => f(r));
      if (this.op === "delete" && failDelete) {
        const msg = failDelete;
        failDelete = null;
        return { data: null, error: { message: msg } };
      }
      let out: Row[] = [];
      if (this.op === "select") out = rows.filter(hit);
      if (this.op === "insert") {
        const r = { id: `t-${rows.length + 1}`, ...this.payload };
        rows.push(r);
        out = [r];
      }
      if (this.op === "update") {
        out = rows.filter(hit);
        out.forEach((r) => Object.assign(r, this.payload));
      }
      if (this.op === "delete") {
        out = rows.filter(hit);
        tables[this.table] = rows.filter((r) => !out.includes(r));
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
    reset: () => {
      for (const k of Object.keys(tables)) delete tables[k];
      recorded.length = 0;
      failDelete = null;
    },
    setFailDelete: (msg: string | null) => { failDelete = msg; },
  };
}

const mockDbState = createInlineDb();
let mockUid: string | null = null;
let mockOwnerLocked = false;
let mockBondsConfigured = false;
let mockBondsTickFail = false;

vi.mock("@/lib/supabase-server", () => ({ db: mockDbState.db }));
vi.mock("@/lib/auth", () => ({
  NO_STORE: { "Cache-Control": "no-store, private" } as const,
  getUid: async () => mockUid,
  requireUid: async () =>
    mockUid
      ? { uid: mockUid }
      : Response.json({ error: "Unauthorized" }, { status: 401, headers: { "Cache-Control": "no-store, private" } }),
  requireOwner: async () => {
    if (!mockUid) {
      return Response.json({ error: "Unauthorized" }, { status: 401, headers: { "Cache-Control": "no-store, private" } });
    }
    if (mockOwnerLocked) {
      return Response.json({ error: "pin_required", scope: "private" }, { status: 423, headers: { "Cache-Control": "no-store, private" } });
    }
    return { uid: mockUid };
  },
}));
vi.mock("@/lib/bonds", () => ({
  bondsConfigured: () => mockBondsConfigured,
  bondsSnapshot: async () => ({ tasks: [{ id: 1, label: "Call Alex", due_at: null, people: ["Alex"] }], error: false }),
  setBondsTaskDone: async () => {
    if (mockBondsTickFail) throw new Error("bonds down");
  },
}));

const load = async (p: string) => import(p);

beforeEach(() => {
  mockDbState.reset();
  mockUid = null;
  mockOwnerLocked = false;
  mockBondsConfigured = false;
  mockBondsTickFail = false;
  delete process.env.NOTION_TOKEN;
  delete process.env.NOTION_DATABASE_ID_PROJECTS;
  delete process.env.NOTION_DATABASE_ID_TASKS;
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("lib/todos-widget helpers", () => {
  it("validates todo text and ids strictly", () => {
    expect(validateTodoText("  Ship PR  ")).toEqual({ ok: true, text: "Ship PR" });
    expect(validateTodoText("   ").ok).toBe(false);
    expect(validateTodoText(123).ok).toBe(false);
    expect(validateTodoText("x".repeat(MAX_TODO_TEXT + 1)).ok).toBe(false);

    expect(validateTodoIds([" a ", "b", "a"])).toEqual({ ok: true, ids: ["a", "b"] });
    expect(validateTodoIds([]).ok).toBe(false);
    expect(validateTodoIds("a").ok).toBe(false);
    expect(validateTodoIds([1]).ok).toBe(false);
    expect(validateTodoIds([""]).ok).toBe(false);
    expect(validateTodoIds(Array.from({ length: MAX_DELETE_IDS + 1 }, (_, i) => `id-${i}`)).ok).toBe(false);
  });

  it("sanitizes migrate suggestions, todo rows, and bonds rows", () => {
    expect(
      validateMigrateSuggestions([
        { todoId: "1", todoText: "Fix CI", project: "Slate" },
        { todoId: "1", todoText: "Duplicate", project: "Other" },
        { todoId: "2", todoText: "Review notes", project: "null" },
        { todoId: "", todoText: "Missing id", project: "Slate" },
        null,
      ]),
    ).toEqual([
      { todoId: "1", todoText: "Fix CI", project: "Slate" },
      { todoId: "2", todoText: "Review notes", project: null },
    ]);

    expect(parseTodoItems([{ id: "t1", text: "One", done: false, is_public: true }, { id: "bad", text: 42 }])).toEqual([
      { id: "t1", text: "One", done: false, is_public: true, updated_at: null },
    ]);
    expect(
      parseBondsTodos([
        { id: 7, label: "Check in", due_at: null, people: ["Sam", 42] },
        { id: "bad", label: "Nope" },
      ]),
    ).toEqual([{ id: 7, label: "Check in", due_at: null, people: ["Sam"] }]);
  });

  it("formats warnings, errors, rollback state, pruning, and row order", () => {
    expect(getBondsWarning(true, "ignored")).toBe("Bonds locked — enter PIN");
    expect(getBondsWarning(false, "Bonds unavailable")).toBe("Bonds unavailable");
    expect(getBondsWarning(false, null)).toBeNull();

    expect(normalizeTodoError(401)).toBe("Sign in to edit todos");
    expect(normalizeTodoError(423)).toBe("Unlock PIN to update Bonds");
    expect(normalizeTodoError(502, { error: "Upstream down" })).toBe("Upstream down");
    expect(normalizeTodoError(500, null)).toBe("HTTP 500");

    const init = new Set(["bonds:1"]);
    const undoneFailRollback = rollbackBondsDone(init, "bonds:1", true);
    expect(undoneFailRollback.has("bonds:1")).toBe(true);
    const doneFailRollback = rollbackBondsDone(new Set(["bonds:2"]), "bonds:2", false);
    expect(doneFailRollback.has("bonds:2")).toBe(false);

    const pruned = pruneBondsDone(new Set(["bonds:1", "bonds:9"]), [{ id: 1, label: "A", due_at: null, people: [] }]);
    expect([...pruned]).toEqual(["bonds:1"]);

    const rows = buildTodoRows(
      [
        { id: "t1", text: "Done local", done: true, is_public: false },
        { id: "t2", text: "Open local", done: false, is_public: false },
      ],
      [
        { id: 1, label: "Open bond", due_at: null, people: [] },
        { id: 2, label: "Done bond", due_at: null, people: [] },
      ],
      new Set(["bonds:2"]),
    );
    expect(rows.map((r) => r.id)).toEqual(["t2", "bonds:1", "t1", "bonds:2"]);
  });
});

describe("/api/data/todos hardening", () => {
  it("enforces 401 + no-store on writes and keeps GET public-only when signed out", async () => {
    mockDbState.seed("todos", [
      { id: "pub", text: "Public", done: false, is_public: true, user_id: "owner" },
      { id: "priv", text: "Private", done: false, is_public: false, user_id: "owner" },
    ]);
    const route = await load("@/app/api/data/todos/route");

    const getRes = await route.GET();
    expect(getRes.status).toBe(200);
    expect(getRes.headers.get("cache-control")).toBe("no-store, private");
    const getBody = await getRes.json();
    expect(getBody.todos.map((t: Row) => t.id)).toEqual(["pub"]);
    expect(getBody.bonds).toBeUndefined();

    for (const res of [
      await route.POST(new Request("http://t/api/data/todos", { method: "POST", body: JSON.stringify({ text: "x" }) })),
      await route.PATCH(new Request("http://t/api/data/todos", { method: "PATCH", body: JSON.stringify({ id: "pub", done: true }) })),
      await route.DELETE(new Request("http://t/api/data/todos", { method: "DELETE", body: JSON.stringify({ ids: ["pub"] }) })),
    ]) {
      expect(res.status).toBe(401);
      expect(res.headers.get("cache-control")).toBe("no-store, private");
    }
  });

  it("validates payloads, scopes writes to uid, and handles Bonds lock/errors with no-store", async () => {
    mockUid = "owner";
    mockBondsConfigured = true;
    const route = await load("@/app/api/data/todos/route");

    expect((await route.POST(new Request("http://t/api/data/todos", { method: "POST", body: "{" }))).status).toBe(400);
    expect((await route.POST(new Request("http://t/api/data/todos", { method: "POST", body: JSON.stringify({ text: "   " }) }))).status).toBe(400);
    const created = await route.POST(
      new Request("http://t/api/data/todos", { method: "POST", body: JSON.stringify({ text: "  Read docs  " }) }),
    );
    expect(created.status).toBe(200);
    expect(created.headers.get("cache-control")).toBe("no-store, private");
    expect((await created.json()).todo).toMatchObject({ text: "Read docs", done: false });

    const createdId = mockDbState.rows("todos")[0].id;
    expect((await route.PATCH(new Request("http://t/api/data/todos", { method: "PATCH", body: JSON.stringify({ id: createdId }) }))).status).toBe(400);
    expect((await route.PATCH(new Request("http://t/api/data/todos", { method: "PATCH", body: JSON.stringify({ id: createdId, done: "yes" }) }))).status).toBe(400);
    const patched = await route.PATCH(
      new Request("http://t/api/data/todos", { method: "PATCH", body: JSON.stringify({ id: createdId, done: true }) }),
    );
    expect(patched.status).toBe(200);
    expect(patched.headers.get("cache-control")).toBe("no-store, private");

    mockOwnerLocked = true;
    const lockedRes = await route.PATCH(
      new Request("http://t/api/data/todos", { method: "PATCH", body: JSON.stringify({ id: "bonds:1", done: true }) }),
    );
    expect(lockedRes.status).toBe(423);
    expect(lockedRes.headers.get("cache-control")).toBe("no-store, private");

    mockOwnerLocked = false;
    mockBondsTickFail = true;
    const bondFail = await route.PATCH(
      new Request("http://t/api/data/todos", { method: "PATCH", body: JSON.stringify({ id: "bonds:1", done: false }) }),
    );
    expect(bondFail.status).toBe(502);
    expect(bondFail.headers.get("cache-control")).toBe("no-store, private");

    expect((await route.DELETE(new Request("http://t/api/data/todos", { method: "DELETE", body: JSON.stringify({ ids: [] }) }))).status).toBe(400);
    const delRes = await route.DELETE(
      new Request("http://t/api/data/todos", { method: "DELETE", body: JSON.stringify({ ids: [createdId] }) }),
    );
    expect(delRes.status).toBe(200);
    expect(delRes.headers.get("cache-control")).toBe("no-store, private");
    expect(mockDbState.rows("todos")).toHaveLength(0);
  });
});

describe("/api/data/todos/migrate hardening", () => {
  it("enforces 401 + no-store and scopes analyze to owner", async () => {
    const { POST } = await load("@/app/api/data/todos/migrate/route");
    const unauth = await POST(
      new Request("http://t/api/data/todos/migrate", { method: "POST", body: JSON.stringify({ analyze: true }) }),
    );
    expect(unauth.status).toBe(401);
    expect(unauth.headers.get("cache-control")).toBe("no-store, private");

    mockUid = "owner";
    mockDbState.seed("todos", [
      { id: "m1", text: "Mine", done: false, user_id: "owner" },
      { id: "m2", text: "Done mine", done: true, user_id: "owner" },
      { id: "f1", text: "Foreign", done: false, user_id: "other" },
    ]);

    const analyzeRes = await POST(
      new Request("http://t/api/data/todos/migrate", { method: "POST", body: JSON.stringify({ analyze: true }) }),
    );
    expect(analyzeRes.status).toBe(200);
    expect(analyzeRes.headers.get("cache-control")).toBe("no-store, private");
    const body = await analyzeRes.json();
    expect(body.suggestions.map((s: Row) => s.todoId)).toEqual(["m1"]);
  });

  it("refuses to delete todos when Notion is unconfigured or fails, and supports partial success", async () => {
    mockUid = "owner";
    mockDbState.seed("todos", [
      { id: "m1", text: "Ok task", done: false, user_id: "owner" },
      { id: "m2", text: "Fail task", done: false, user_id: "owner" },
      { id: "f1", text: "Foreign task", done: false, user_id: "other" },
    ]);
    const { POST } = await load("@/app/api/data/todos/migrate/route");
    const suggestions = [
      { todoId: "m1", todoText: "Ok task", project: "Slate" },
      { todoId: "m2", todoText: "Fail task", project: "Slate" },
      { todoId: "f1", todoText: "Foreign task", project: "Slate" },
    ];

    // Unconfigured -> 503, zero deletions
    const unconf = await POST(
      new Request("http://t/api/data/todos/migrate", {
        method: "POST",
        body: JSON.stringify({ confirm: true, suggestions }),
      }),
    );
    expect(unconf.status).toBe(503);
    expect(unconf.headers.get("cache-control")).toBe("no-store, private");
    expect(mockDbState.rows("todos")).toHaveLength(3);

    process.env.NOTION_TOKEN = "dummy-notion-token";
    process.env.NOTION_DATABASE_ID_TASKS = "db-tasks";

    // Foreign-only target -> 404, Notion never called
    const fetchSpy = vi.fn(async () => new Response(JSON.stringify({ id: "p1" }), { status: 200 }));
    vi.stubGlobal("fetch", fetchSpy);
    const foreign = await POST(
      new Request("http://t/api/data/todos/migrate", {
        method: "POST",
        body: JSON.stringify({ confirm: true, suggestions: [{ todoId: "f1", todoText: "Foreign", project: "Slate" }] }),
      }),
    );
    expect(foreign.status).toBe(404);
    expect(fetchSpy).not.toHaveBeenCalled();

    // Partial success: m1 succeeds, m2 returns 500, f1 ignored
    vi.stubGlobal(
      "fetch",
      vi.fn(async (_url: string, init: RequestInit = {}) => {
        const body = String(init.body ?? "");
        if (body.includes("Fail task")) return new Response("err", { status: 500 });
        return new Response(JSON.stringify({ id: "notion-1" }), { status: 200 });
      }),
    );
    const partial = await POST(
      new Request("http://t/api/data/todos/migrate", {
        method: "POST",
        body: JSON.stringify({ confirm: true, suggestions }),
      }),
    );
    expect(partial.status).toBe(200);
    expect(partial.headers.get("cache-control")).toBe("no-store, private");
    const partialBody = await partial.json();
    expect(partialBody.moved).toBe(1);
    expect(partialBody.movedIds).toEqual(["m1"]);
    expect(partialBody.failedIds).toEqual(["m2", "f1"]);
    expect(mockDbState.rows("todos").map((r) => r.id)).toEqual(["m2", "f1"]);

    // Total failure -> 502, m2 preserved
    vi.stubGlobal("fetch", vi.fn(async () => new Response("err", { status: 500 })));
    const allFail = await POST(
      new Request("http://t/api/data/todos/migrate", {
        method: "POST",
        body: JSON.stringify({ confirm: true, suggestions: [{ todoId: "m2", todoText: "Fail task", project: "Slate" }] }),
      }),
    );
    expect(allFail.status).toBe(502);
    expect(mockDbState.rows("todos").map((r) => r.id)).toEqual(["m2", "f1"]);

    // DB delete failure -> 500, m2 preserved
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ id: "notion-2" }), { status: 200 })));
    mockDbState.setFailDelete("db unavailable");
    const delFail = await POST(
      new Request("http://t/api/data/todos/migrate", {
        method: "POST",
        body: JSON.stringify({ confirm: true, suggestions: [{ todoId: "m2", todoText: "Fail task", project: "Slate" }] }),
      }),
    );
    expect(delFail.status).toBe(500);
    expect(mockDbState.rows("todos").map((r) => r.id)).toEqual(["m2", "f1"]);
  });
});
