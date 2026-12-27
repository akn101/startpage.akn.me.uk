import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import {
  buildGridRows,
  contribCell,
  contribClass,
  extractRefNumber,
  formatRelativeAge,
  normalizeGithubError,
  parseGithubData,
  parseGithubGrid,
  safeGithubHref,
} from "@/lib/github-widget";

let mockAuthed = false;
vi.mock("@/lib/auth", () => ({
  NO_STORE: { "Cache-Control": "no-store, private" },
  requireAuth: async () =>
    mockAuthed
      ? null
      : Response.json(
          { error: "Unauthorized" },
          { status: 401, headers: { "Cache-Control": "no-store, private" } }
        ),
}));

beforeEach(() => {
  mockAuthed = false;
  delete process.env.GITHUB_TOKEN;
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("lib/github-widget helpers", () => {
  it("restricts hrefs to http/https", () => {
    expect(safeGithubHref("https://github.com/akn101/startpage")).toBe(
      "https://github.com/akn101/startpage"
    );
    expect(safeGithubHref("http://localhost:3000/repo")).toBe("http://localhost:3000/repo");
    expect(safeGithubHref("javascript:alert(1)")).toBeNull();
    expect(safeGithubHref("data:text/html,boom")).toBeNull();
    expect(safeGithubHref("not-a-url")).toBeNull();
    expect(safeGithubHref(null)).toBeNull();
  });

  it("formats relative ages without NaN or negative days", () => {
    const now = new Date("2026-12-27T12:00:00Z");
    expect(formatRelativeAge("2026-12-27T11:30:00Z", now)).toBe("today");
    expect(formatRelativeAge("2026-12-28T01:00:00Z", now)).toBe("today");
    expect(formatRelativeAge("2026-12-26T10:00:00Z", now)).toBe("1d ago");
    expect(formatRelativeAge("2026-12-20T12:00:00Z", now)).toBe("7d ago");
    expect(formatRelativeAge("2026-10-20T12:00:00Z", now)).toBe("2mo ago");
    expect(formatRelativeAge("bad-date", now)).toBe("");
    expect(formatRelativeAge("", now)).toBe("");
  });

  it("extracts positive integer PR and issue numbers", () => {
    expect(extractRefNumber("https://github.com/akn101/startpage/pull/42", "pull")).toBe(42);
    expect(extractRefNumber("https://github.com/akn101/startpage/issues/7", "issues")).toBe(7);
    expect(extractRefNumber("https://github.com/akn101/startpage/pull/0", "pull")).toBeUndefined();
    expect(extractRefNumber("https://github.com/akn101/startpage", "pull")).toBeUndefined();
  });

  it("validates GitHub payload and drops unsafe/malformed entries", () => {
    expect(parseGithubData({ error: "Unauthorized" })).toBeNull();
    expect(parseGithubData(null)).toBeNull();

    const parsed = parseGithubData({
      prs: [
        {
          title: "Fix widget",
          url: "https://github.com/akn101/startpage/pull/21",
          repo: "startpage",
          owner: "akn101",
          createdAt: "2026-12-26T10:00:00Z",
          ci: "failure",
        },
        {
          title: "Evil link",
          url: "javascript:alert(1)",
          repo: "startpage",
          owner: "akn101",
          createdAt: "2026-12-26T10:00:00Z",
        },
      ],
      reviews: [],
      issues: [],
      repos: [
        {
          name: "startpage",
          owner: "akn101",
          url: "https://github.com/akn101/startpage",
          pushedAt: "2026-12-26T10:00:00Z",
          ci: "SUCCESS",
        },
      ],
    });

    expect(parsed?.prs).toHaveLength(1);
    expect(parsed?.prs[0].ci).toBe("FAILURE");
    expect(parsed?.repos).toHaveLength(1);
  });

  it("validates contribution grid payloads and builds 7 safe rows", () => {
    expect(parseGithubGrid({ error: "Unauthorized" })).toBeNull();
    expect(parseGithubGrid({ weeks: [] })).toBeNull();

    const grid = parseGithubGrid({
      weeks: [
        { contributionDays: [{ date: "2026-12-20", contributionCount: 3 }] },
        { contributionDays: [{ date: "2026-12-27", contributionCount: 11 }] },
      ],
      totalContributions: 14,
      streak: 2,
    });
    expect(grid).not.toBeNull();
    const rows = buildGridRows(grid);
    expect(rows).toHaveLength(7);
    expect(rows[0]).toEqual([
      { date: "2026-12-20", contributionCount: 3 },
      { date: "2026-12-27", contributionCount: 11 },
    ]);
    expect(rows[1]).toEqual([null, null]);

    expect(contribCell(0)).toBe("·");
    expect(contribCell(10)).toBe("█");
    expect(contribClass(0)).toBe("gh-mini-0");
    expect(contribClass(6)).toBe("gh-mini-3");
  });

  it("normalizes HTTP error copy clearly", () => {
    expect(normalizeGithubError(401, { error: "Unauthorized" })).toBe(
      "Session expired — sign in again"
    );
    expect(normalizeGithubError(423, { error: "locked" })).toBe("Unlock PIN to view GitHub");
    expect(normalizeGithubError(502, { error: "upstream_failed" }, "Could not load")).toBe(
      "Could not load"
    );
    expect(normalizeGithubError(500, { error: "GitHub down" })).toBe("GitHub down");
  });
});

describe("GitHub API routes auth, cache headers, and upstream error handling", () => {
  it("GET /api/display/github-grid enforces 401 + no-store when unauthenticated", async () => {
    const { GET } = await import("@/app/api/display/github-grid/route");
    const res = await GET();
    expect(res.status).toBe(401);
    expect(res.headers.get("Cache-Control")).toContain("no-store");
  });

  it("GET /api/display/github-grid returns empty 200 without token and 502 on upstream failure", async () => {
    mockAuthed = true;
    const { GET } = await import("@/app/api/display/github-grid/route");

    const unconf = await GET();
    expect(unconf.status).toBe(200);
    expect(unconf.headers.get("Cache-Control")).toContain("no-store");
    expect(await unconf.json()).toEqual({ weeks: [], totalContributions: 0, streak: 0 });

    process.env.GITHUB_TOKEN = "dummy-test-token";
    vi.stubGlobal("fetch", vi.fn(async () => new Response("error", { status: 503 })));
    const fail = await GET();
    expect(fail.status).toBe(502);
    expect(fail.headers.get("Cache-Control")).toContain("no-store");

    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        new Response(
          JSON.stringify({
            data: {
              viewer: {
                contributionsCollection: {
                  contributionCalendar: {
                    totalContributions: 5,
                    weeks: [
                      {
                        contributionDays: [
                          { date: new Date().toISOString().slice(0, 10), contributionCount: 2 },
                        ],
                      },
                    ],
                  },
                },
              },
            },
          }),
          { status: 200 }
        )
      )
    );
    const ok = await GET();
    expect(ok.status).toBe(200);
    expect(ok.headers.get("Cache-Control")).toContain("no-store");
    expect(await ok.json()).toMatchObject({ totalContributions: 5, streak: 1 });
  });

  it("GET /api/integrations/github enforces 401, adds no-store, and returns 502 when both queries fail", async () => {
    const { GET } = await import("@/app/api/integrations/github/route");
    const unauth = await GET();
    expect(unauth.status).toBe(401);
    expect(unauth.headers.get("Cache-Control")).toContain("no-store");

    mockAuthed = true;
    const unconf = await GET();
    expect(unconf.status).toBe(200);
    expect(unconf.headers.get("Cache-Control")).toContain("no-store");
    expect(await unconf.json()).toEqual({ prs: [], reviews: [], issues: [], repos: [] });

    process.env.GITHUB_TOKEN = "dummy-test-token";
    vi.stubGlobal("fetch", vi.fn(async () => new Response("fail", { status: 500 })));
    const fail = await GET();
    expect(fail.status).toBe(502);
    expect(fail.headers.get("Cache-Control")).toContain("no-store");

    vi.stubGlobal(
      "fetch",
      vi.fn(async (_url: string, init?: RequestInit) => {
        const body = String(init?.body ?? "");
        if (body.includes("repositoriesContributedTo")) {
          return new Response(
            JSON.stringify({
              data: {
                viewer: {
                  repositoriesContributedTo: {
                    nodes: [
                      {
                        nameWithOwner: "akn101/startpage",
                        url: "https://github.com/akn101/startpage",
                        pushedAt: "2026-12-27T01:00:00Z",
                        defaultBranchRef: { target: { statusCheckRollup: { state: "SUCCESS" } } },
                      },
                      { nameWithOwner: "invalid", url: "", pushedAt: "" },
                    ],
                  },
                },
                org1: null,
                org2: null,
              },
            }),
            { status: 200 }
          );
        }
        return new Response(
          JSON.stringify({
            data: {
              myPRs: {
                nodes: [
                  {
                    title: "Harden GitHub widget",
                    url: "https://github.com/akn101/startpage/pull/21",
                    createdAt: "2026-12-27T02:00:00Z",
                    repository: { name: "startpage", owner: { login: "akn101" } },
                    commits: { nodes: [{ commit: { statusCheckRollup: { state: "FAILURE" } } }] },
                  },
                  null,
                ],
              },
              reviews: { nodes: [] },
              issues: { nodes: [] },
            },
          }),
          { status: 200 }
        );
      })
    );

    const ok = await GET();
    expect(ok.status).toBe(200);
    expect(ok.headers.get("Cache-Control")).toContain("no-store");
    const json = await ok.json();
    expect(json.prs).toHaveLength(1);
    expect(json.prs[0]).toMatchObject({ owner: "akn101", repo: "startpage", ci: "FAILURE" });
    expect(json.repos).toHaveLength(1);
    expect(json.repos[0]).toMatchObject({ owner: "akn101", name: "startpage", ci: "SUCCESS" });
  });
});
