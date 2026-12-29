import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import {
  FILTERS,
  buildWeeklyTimeMap,
  filterAndSortProjects,
  fmtTaskDeadline,
  getUnmatchedTasks,
  getUpstreamWarning,
  isTaskOverdue,
  safeExternalHref,
  taskKey,
  tasksForProject,
  type ProjectItem,
  type TaskItem,
} from "@/lib/project-tracker";

let mockAuthed = false;
vi.mock("@/lib/auth", () => ({
  NO_STORE: { "Cache-Control": "no-store, private" },
  requireAuth: async () =>
    mockAuthed ? null : Response.json({ error: "Unauthorized" }, { status: 401, headers: { "Cache-Control": "no-store, private" } }),
  isAuthenticated: async () => mockAuthed,
}));

const projects: ProjectItem[] = [
  { id: "1", name: "Slate", status: "Active", color: "blue", category: "Work", is_public: false, url: "https://example.test/slate", source: "dav" },
  { id: "2", name: "Arabic Study", status: "Active", color: "green", category: "Faith", is_public: false, url: "", source: "dav" },
  { id: "3", name: "Piano", status: "Active", color: "purple", category: "Music", is_public: false, url: "", source: "notion" },
  { id: "4", name: "Revision", status: "Active", color: "orange", category: "School", is_public: false, url: "", source: "notion" },
];

const tasks: TaskItem[] = [
  { id: "t1", title: "Ship Bento", project: "slate ", priority: "High", status: "In Progress", deadline: null, is_public: false, url: "", source: "dav" },
  { id: "t2", title: "Mock paper", project: "Revision", priority: "Medium", status: "Todo", deadline: null, is_public: false, url: "", source: "notion" },
  { id: "t3", title: "Call supplier", project: "", priority: "Medium", status: "Todo", deadline: null, is_public: false, url: "", source: "dav" },
  { id: "t4", title: "Check invoice", project: "Archived Ops", priority: "High", status: "In Progress", deadline: null, is_public: false, url: "", source: "notion" },
  { id: "t5", title: "Old done item", project: "", priority: "Low", status: "Done", deadline: null, is_public: false, url: "", source: "notion" },
];

beforeEach(() => {
  mockAuthed = false;
  delete process.env.LIFE_API_TOKEN;
  delete process.env.NOTION_TOKEN;
  delete process.env.NOTION_DATABASE_ID_PROJECTS;
  delete process.env.NOTION_DATABASE_ID_TASKS;
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("project-tracker helpers", () => {
  it("exposes Faith and Music filter pills and builds source-scoped task keys", () => {
    expect(FILTERS).toEqual(["All", "Work", "Dev", "Personal", "Faith", "Music"]);
    expect(taskKey({ id: "same", source: "dav" })).not.toBe(taskKey({ id: "same", source: "notion" }));
  });

  it("restricts external URLs to http/https", () => {
    expect(safeExternalHref("https://github.com/akn101/startpage.akn.me.uk")).toBe(
      "https://github.com/akn101/startpage.akn.me.uk"
    );
    expect(safeExternalHref("http://example.test/a")).toBe("http://example.test/a");
    expect(safeExternalHref("javascript:alert(1)")).toBe("");
    expect(safeExternalHref("data:text/html,hi")).toBe("");
    expect(safeExternalHref("not-a-url")).toBe("");
    expect(safeExternalHref("")).toBe("");
  });

  it("treats date-only deadlines as due at end of day UTC and ignores invalid dates", () => {
    const midday = Date.parse("2026-12-26T12:00:00Z");
    expect(isTaskOverdue("2026-12-26", midday)).toBe(false);
    expect(isTaskOverdue("2026-12-25", midday)).toBe(true);
    expect(isTaskOverdue("2026-12-26T09:00:00Z", midday)).toBe(true);
    expect(isTaskOverdue("invalid-date", midday)).toBe(false);
    expect(isTaskOverdue(null, midday)).toBe(false);
    expect(fmtTaskDeadline("2026-12-26")).toBe("26 Dec");
    expect(fmtTaskDeadline("invalid-date")).toBe("");
  });

  it("aggregates weekly focus time case-insensitively and ignores invalid/old sessions", () => {
    const now = new Date("2026-12-26T09:00:00Z"); // Saturday (week starts Mon 2026-12-21)
    const map = buildWeeklyTimeMap(
      [
        { project: "Slate", started_at: "2026-12-22T10:00:00Z", duration_s: 1200 },
        { project: " slate ", started_at: "2026-12-25T15:00:00Z", duration_s: 600 },
        { project: "Slate", started_at: "2026-12-19T10:00:00Z", duration_s: 900 }, // previous week
        { project: "Piano", started_at: "not-a-date", duration_s: 300 },
        { project: "Piano", started_at: "2026-12-24T10:00:00Z", duration_s: -50 },
        { project: "", started_at: "2026-12-24T10:00:00Z", duration_s: 100 },
      ],
      now
    );
    expect(map).toEqual({ slate: 1800 });
  });

  it("matches tasks case-insensitively, filters Faith/Music, hides School unless searched, and sorts by weekly time", () => {
    expect(tasksForProject(tasks, "Slate").map((t) => t.id)).toEqual(["t1"]);

    expect(filterAndSortProjects(projects, tasks, "All", "", { piano: 1000 }).map((p) => p.name)).toEqual([
      "Piano",
      "Arabic Study",
      "Slate",
    ]);
    expect(filterAndSortProjects(projects, tasks, "Faith", "", {}).map((p) => p.name)).toEqual(["Arabic Study"]);
    expect(filterAndSortProjects(projects, tasks, "Music", "", {}).map((p) => p.name)).toEqual(["Piano"]);
    expect(filterAndSortProjects(projects, tasks, "All", "bento", {}).map((p) => p.name)).toEqual(["Slate"]);
    expect(filterAndSortProjects(projects, tasks, "All", "mock", {}).map((p) => p.name)).toEqual(["Revision"]);
  });

  it("surfaces unmatched active tasks without duplicating matched or hidden School tasks", () => {
    expect(getUnmatchedTasks(projects, tasks, "All", "").map((t) => t.id)).toEqual(["t4", "t3"]);
    expect(getUnmatchedTasks(projects, tasks, "Work", "").map((t) => t.id)).toEqual([]);
    expect(getUnmatchedTasks(projects, tasks, "Work", "invoice").map((t) => t.id)).toEqual(["t4"]);
    expect(getUnmatchedTasks(projects, tasks, "All", "mock")).toEqual([]);
  });

  it("formats upstream partial and full outage warnings", () => {
    expect(getUpstreamWarning("ok", "ok", false)).toBeNull();
    expect(getUpstreamWarning("unconfigured", "unconfigured", false)).toBeNull();
    expect(getUpstreamWarning("error", "ok", true)).toBe("Life API unavailable — showing remaining projects");
    expect(getUpstreamWarning("error", "unconfigured", false)).toBe("Could not reach Life API");
    expect(getUpstreamWarning("ok", "error", true)).toBe("Notion unavailable — showing remaining projects");
    expect(getUpstreamWarning("ok", "error", false)).toBe("Could not reach Notion");
    expect(getUpstreamWarning("error", "error", false)).toBe("Could not reach project sources");
    expect(getUpstreamWarning("error", "error", true)).toBe("Project sources unavailable — showing last loaded items");
  });
});

describe("/api/integrations/projects GET resilience and cache headers", () => {
  it("returns no-store header and reports lifeStatus=error when Life API fails", async () => {
    mockAuthed = true;
    process.env.LIFE_API_TOKEN = "dummy-life-token";
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response(JSON.stringify({ error: "boom" }), { status: 502 }))
    );

    const { GET } = await import("@/app/api/integrations/projects/route");
    const res = await GET();
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe("no-store, private");
    expect(await res.json()).toMatchObject({
      projects: [],
      tasks: [],
      lifeConfigured: true,
      lifeStatus: "error",
      notionStatus: "unconfigured",
    });
  });
});
