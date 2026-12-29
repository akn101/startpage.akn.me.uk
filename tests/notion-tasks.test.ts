import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import {
  fetchTasksPayload,
  fetchTasksResult,
  isSafeNotionId,
  isValidDeadline,
  safeNotionHref,
  validateProjectInput,
  validateTaskInput,
} from "@/lib/notion-tasks";

let mockAuthed = false;
let mockAdmin = false;

vi.mock("@/lib/auth", () => ({
  NO_STORE: { "Cache-Control": "no-store, private" },
  requireAuth: async () =>
    mockAuthed
      ? null
      : Response.json({ error: "Unauthorized" }, { status: 401, headers: { "Cache-Control": "no-store, private" } }),
  isAuthenticated: async () => mockAuthed,
  isAdmin: async () => mockAdmin,
}));

const setNotionEnv = () => {
  process.env.NOTION_TOKEN = "dummy-notion-token";
  process.env.NOTION_DATABASE_ID_PROJECTS = "proj-db-1";
  process.env.NOTION_DATABASE_ID_TASKS = "task-db-1";
  process.env.NOTION_DATABASE_ID = "single-db-1";
};

const clearNotionEnv = () => {
  delete process.env.NOTION_TOKEN;
  delete process.env.NOTION_DATABASE_ID_PROJECTS;
  delete process.env.NOTION_DATABASE_ID_TASKS;
  delete process.env.NOTION_DATABASE_ID;
  delete process.env.LIFE_API_TOKEN;
};

beforeEach(() => {
  mockAuthed = false;
  mockAdmin = false;
  clearNotionEnv();
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("lib/notion-tasks helpers", () => {
  it("validates Notion URLs, IDs, and deadlines strictly", () => {
    expect(safeNotionHref("https://www.notion.so/page-1")).toBe("https://www.notion.so/page-1");
    expect(safeNotionHref("http://example.test/x")).toBe("http://example.test/x");
    expect(safeNotionHref("javascript:alert(1)")).toBe("");
    expect(safeNotionHref("//evil.example/x")).toBe("");
    expect(safeNotionHref("not a url")).toBe("");

    expect(isSafeNotionId("abc-123_def")).toBe(true);
    expect(isSafeNotionId("")).toBe(false);
    expect(isSafeNotionId("../evil")).toBe(false);
    expect(isSafeNotionId("a/b")).toBe(false);
    expect(isSafeNotionId("id with spaces")).toBe(false);
    expect(isSafeNotionId("id?foo=bar")).toBe(false);

    expect(isValidDeadline("2026-12-29")).toBe(true);
    expect(isValidDeadline("2024-02-29")).toBe(true);
    expect(isValidDeadline("2026-02-29")).toBe(false);
    expect(isValidDeadline("2026-12-29T10:30:00Z")).toBe(true);
    expect(isValidDeadline("not-a-date")).toBe(false);
  });

  it("validates project and task create payloads", () => {
    expect(validateProjectInput(null)).toEqual({ error: "data object is required" });
    expect(validateProjectInput({ name: "  " })).toEqual({
      error: "Project name is required (1-160 chars)",
    });
    expect(validateProjectInput({ name: " Slate ", color: "ORANGE", status: "Active", category: "Work" })).toEqual({
      name: "Slate",
      color: "orange",
      status: "Active",
      category: "Work",
      is_public: false,
    });
    expect(validateProjectInput({ name: "Slate", color: "neon", status: "Weird" })).toMatchObject({
      color: "purple",
      status: "Active",
    });

    expect(validateTaskInput({ title: "Ship fix", deadline: "2026-02-31" })).toEqual({
      error: "deadline must be a valid YYYY-MM-DD or ISO-8601 date",
    });
    expect(validateTaskInput({ title: " Ship fix ", project: "Slate", deadline: "2026-12-30" })).toEqual({
      title: "Ship fix",
      project: "Slate",
      priority: "Medium",
      status: "Todo",
      deadline: "2026-12-30",
      is_public: false,
    });
  });

  it("returns unconfigured when env is missing and error on HTTP failure while preserving valid slices", async () => {
    expect(await fetchTasksResult(true)).toEqual({
      projects: [],
      tasks: [],
      status: "unconfigured",
    });

    setNotionEnv();
    const fetchSpy = vi.fn(async (u: string, _init?: RequestInit) => {
      if (String(u).includes("/proj-db-1/")) {
        return new Response(
          JSON.stringify({
            results: [
              {
                id: "p1",
                url: "javascript:alert(1)",
                properties: {
                  Name: { title: [{ plain_text: "Auracare" }, { plain_text: " Portal" }] },
                  Status: { status: { name: "Active" } },
                  Color: { select: { name: "blue" } },
                  Category: { select: { name: "Work" } },
                  is_public: { checkbox: false },
                },
              },
            ],
          }),
          { status: 200 }
        );
      }
      return new Response(JSON.stringify({ message: "rate limited" }), { status: 429 });
    });
    vi.stubGlobal("fetch", fetchSpy);

    const partial = await fetchTasksResult(true);
    expect(partial.status).toBe("error");
    expect(partial.tasks).toEqual([]);
    expect(partial.projects).toEqual([
      {
        id: "p1",
        name: "Auracare Portal",
        status: "Active",
        color: "blue",
        category: "Work",
        keywords: "",
        is_public: false,
        url: "",
      },
    ]);

    const firstInit = fetchSpy.mock.calls[0]?.[1] as RequestInit | undefined;
    expect(firstInit?.cache).toBe("no-store");
    expect(firstInit?.signal).toBeDefined();

    // fetchTasksPayload still returns strictly { projects, tasks }
    const payload = await fetchTasksPayload(false);
    expect(Object.keys(payload).sort()).toEqual(["projects", "tasks"]);
    expect(payload.projects).toEqual([]);
  });
});

describe("/api/tasks route hardening", () => {
  it("enforces HTTP 401 with no-store on GET, POST, and PATCH", async () => {
    const { GET, POST, PATCH } = await import("@/app/api/tasks/route");
    const getRes = await GET();
    expect(getRes.status).toBe(401);
    expect(getRes.headers.get("cache-control")).toBe("no-store, private");

    const postRes = await POST(
      new Request("http://t/api/tasks", { method: "POST", body: JSON.stringify({ type: "task", data: { title: "x" } }) })
    );
    expect(postRes.status).toBe(401);
    expect(postRes.headers.get("cache-control")).toBe("no-store, private");

    const patchRes = await PATCH(
      new Request("http://t/api/tasks", { method: "PATCH", body: JSON.stringify({ id: "p1", properties: {} }) })
    );
    expect(patchRes.status).toBe(401);
    expect(patchRes.headers.get("cache-control")).toBe("no-store, private");
  });

  it("handles Notion outage (502), invalid JSON (400), missing config (503), and removes dead preflight GET", async () => {
    mockAuthed = true;
    mockAdmin = true;
    const { GET, POST, PATCH } = await import("@/app/api/tasks/route");

    const unconfPost = await POST(
      new Request("http://t/api/tasks", { method: "POST", body: JSON.stringify({ type: "task", data: { title: "Test" } }) })
    );
    expect(unconfPost.status).toBe(503);
    expect(unconfPost.headers.get("cache-control")).toBe("no-store, private");

    const badJson = await POST(new Request("http://t/api/tasks", { method: "POST", body: "{broken" }));
    expect(badJson.status).toBe(400);
    expect(badJson.headers.get("cache-control")).toBe("no-store, private");

    const badId = await PATCH(
      new Request("http://t/api/tasks", { method: "PATCH", body: JSON.stringify({ id: "../evil", properties: {} }) })
    );
    expect(badId.status).toBe(400);
    expect(badId.headers.get("cache-control")).toBe("no-store, private");

    setNotionEnv();
    const fetchSpy = vi.fn(async (_u: string, init?: RequestInit) => {
      if (init?.method === "GET") {
        throw new Error("Should not issue dead GET /databases/{id} preflight");
      }
      return new Response(JSON.stringify({ id: "created-1" }), { status: 200 });
    });
    vi.stubGlobal("fetch", fetchSpy);

    const createdProj = await POST(
      new Request("http://t/api/tasks", {
        method: "POST",
        body: JSON.stringify({ type: "project", data: { name: "AuraCast" } }),
      })
    );
    expect(createdProj.status).toBe(200);
    expect(createdProj.headers.get("cache-control")).toBe("no-store, private");
    expect(await createdProj.json()).toEqual({ id: "created-1" });
    expect(fetchSpy).toHaveBeenCalledTimes(1);

    vi.stubGlobal("fetch", vi.fn(async () => new Response("down", { status: 500 })));
    const errGet = await GET();
    expect(errGet.status).toBe(502);
    expect(errGet.headers.get("cache-control")).toBe("no-store, private");
    expect(await errGet.json()).toMatchObject({ projects: [], tasks: [], error: "Could not reach Notion" });

    const errPatch = await PATCH(
      new Request("http://t/api/tasks", {
        method: "PATCH",
        body: JSON.stringify({ id: "page-1", properties: { Status: { select: { name: "Done" } } } }),
      })
    );
    expect(errPatch.status).toBe(502);
    expect(errPatch.headers.get("cache-control")).toBe("no-store, private");
  });
});

describe("/api/integrations/notion and /api/integrations/projects hardening", () => {
  it("reports notionStatus=error on /api/integrations/projects when Notion returns HTTP 500 and emits no-store, private on POST/PATCH", async () => {
    mockAuthed = true;
    setNotionEnv();
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ error: "fail" }), { status: 500 })));

    const { GET, POST, PATCH } = await import("@/app/api/integrations/projects/route");
    const getRes = await GET();
    expect(getRes.status).toBe(200);
    expect(getRes.headers.get("cache-control")).toBe("no-store, private");
    expect(await getRes.json()).toMatchObject({
      projects: [],
      tasks: [],
      notionStatus: "error",
    });

    const badPatch = await PATCH(
      new Request("http://t/api/integrations/projects", {
        method: "PATCH",
        body: JSON.stringify({ id: "a/b", status: "Done", source: "notion" }),
      })
    );
    expect(badPatch.status).toBe(400);
    expect(badPatch.headers.get("cache-control")).toBe("no-store, private");

    const badPost = await POST(
      new Request("http://t/api/integrations/projects", {
        method: "POST",
        body: JSON.stringify({ type: "task", data: { title: "Bad date", deadline: "2026-02-30" } }),
      })
    );
    expect(badPost.status).toBe(400);
    expect(badPost.headers.get("cache-control")).toBe("no-store, private");
  });

  it("hardens GET /api/integrations/notion with no-store, joined titles, safe URLs, and 502 on upstream failure", async () => {
    const { GET } = await import("@/app/api/integrations/notion/route");
    const unauth = await GET();
    expect(unauth.status).toBe(401);
    expect(unauth.headers.get("cache-control")).toBe("no-store, private");

    mockAuthed = true;
    const unconf = await GET();
    expect(unconf.status).toBe(200);
    expect(unconf.headers.get("cache-control")).toBe("no-store, private");
    expect(await unconf.json()).toEqual({ tasks: [], status: "unconfigured" });

    setNotionEnv();
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        new Response(
          JSON.stringify({
            results: [
              {
                id: "n1",
                url: "https://notion.so/n1",
                properties: {
                  Name: { title: [{ plain_text: "Ship " }, { plain_text: "AuraCast" }] },
                  Status: { status: { name: "In Progress" } },
                },
              },
              {
                id: "n2",
                url: "javascript:alert(1)",
                properties: {
                  Title: { title: [{ plain_text: "Unsafe link" }] },
                  状態: { select: { name: "Todo" } },
                },
              },
            ],
          }),
          { status: 200 }
        )
      )
    );

    const ok = await GET();
    expect(ok.status).toBe(200);
    expect(ok.headers.get("cache-control")).toBe("no-store, private");
    expect(await ok.json()).toEqual({
      status: "ok",
      tasks: [
        { id: "n1", title: "Ship AuraCast", url: "https://notion.so/n1", status: "In Progress" },
        { id: "n2", title: "Unsafe link", url: "", status: "Todo" },
      ],
    });

    vi.stubGlobal("fetch", vi.fn(async () => new Response("err", { status: 503 })));
    const fail = await GET();
    expect(fail.status).toBe(502);
    expect(fail.headers.get("cache-control")).toBe("no-store, private");
    expect(await fail.json()).toMatchObject({ tasks: [], status: "error" });
  });
});
