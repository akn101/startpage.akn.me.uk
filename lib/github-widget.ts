export type CIState = "SUCCESS" | "FAILURE" | "ERROR" | "PENDING" | null;

export interface GitHubItem {
  title: string;
  url: string;
  repo: string;
  owner: string;
  createdAt: string;
  ci?: CIState;
}

export interface GitHubRepo {
  name: string;
  owner: string;
  url: string;
  pushedAt: string;
  ci?: CIState;
}

export interface GitHubData {
  prs: GitHubItem[];
  reviews: GitHubItem[];
  issues: GitHubItem[];
  repos: GitHubRepo[];
}

export interface ContribDay {
  date: string;
  contributionCount: number;
}

export interface ContribWeek {
  contributionDays: ContribDay[];
}

export interface GitHubGridData {
  weeks: ContribWeek[];
  totalContributions: number;
  streak: number;
}

export type FixState = {
  status: "sending" | "sent" | "error" | "unconfigured";
  tip?: string;
};

export const EMPTY_GITHUB_DATA: GitHubData = {
  prs: [],
  reviews: [],
  issues: [],
  repos: [],
};

const MS_PER_DAY = 86_400_000;
const VALID_CI_STATES = new Set<Exclude<CIState, null>>([
  "SUCCESS",
  "FAILURE",
  "ERROR",
  "PENDING",
]);

function normalizeCi(raw: unknown): CIState {
  if (typeof raw !== "string") return null;
  const upper = raw.toUpperCase() as Exclude<CIState, null>;
  return VALID_CI_STATES.has(upper) ? upper : null;
}

export function safeGithubHref(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== "https:" && parsed.protocol !== "http:") return null;
    return parsed.toString();
  } catch {
    return null;
  }
}

export function extractRefNumber(url: string, segment: "pull" | "issues"): number | undefined {
  const match = new RegExp(`/${segment}/(\\d+)`).exec(url);
  if (!match) return undefined;
  const n = Number(match[1]);
  return Number.isInteger(n) && n > 0 ? n : undefined;
}

export function formatRelativeAge(iso: string, now = new Date()): string {
  if (!iso || typeof iso !== "string") return "";
  const ts = Date.parse(iso);
  if (Number.isNaN(ts)) return "";
  const diffDays = Math.floor((now.getTime() - ts) / MS_PER_DAY);
  if (diffDays <= 0) return "today";
  if (diffDays === 1) return "1d ago";
  if (diffDays < 30) return `${diffDays}d ago`;
  return `${Math.floor(diffDays / 30)}mo ago`;
}

function parseItemList(raw: unknown): GitHubItem[] {
  if (!Array.isArray(raw)) return [];
  const items: GitHubItem[] = [];
  for (const entry of raw) {
    if (!entry || typeof entry !== "object") continue;
    const obj = entry as Record<string, unknown>;
    const title = typeof obj.title === "string" ? obj.title.trim() : "";
    const url = safeGithubHref(obj.url);
    const repo = typeof obj.repo === "string" ? obj.repo.trim() : "";
    const owner = typeof obj.owner === "string" ? obj.owner.trim() : "";
    const createdAt = typeof obj.createdAt === "string" ? obj.createdAt : "";
    if (!title || !url || !repo || !owner) continue;
    items.push({ title, url, repo, owner, createdAt, ci: normalizeCi(obj.ci) });
  }
  return items;
}

function parseRepoList(raw: unknown): GitHubRepo[] {
  if (!Array.isArray(raw)) return [];
  const repos: GitHubRepo[] = [];
  for (const entry of raw) {
    if (!entry || typeof entry !== "object") continue;
    const obj = entry as Record<string, unknown>;
    const name = typeof obj.name === "string" ? obj.name.trim() : "";
    const owner = typeof obj.owner === "string" ? obj.owner.trim() : "";
    const url = safeGithubHref(obj.url);
    const pushedAt = typeof obj.pushedAt === "string" ? obj.pushedAt : "";
    if (!name || !owner || !url) continue;
    repos.push({ name, owner, url, pushedAt, ci: normalizeCi(obj.ci) });
  }
  return repos;
}

export function parseGithubData(raw: unknown): GitHubData | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const obj = raw as Record<string, unknown>;
  const hasAnyList =
    Array.isArray(obj.prs) ||
    Array.isArray(obj.reviews) ||
    Array.isArray(obj.issues) ||
    Array.isArray(obj.repos);
  if (!hasAnyList) return null;
  return {
    prs: parseItemList(obj.prs),
    reviews: parseItemList(obj.reviews),
    issues: parseItemList(obj.issues),
    repos: parseRepoList(obj.repos),
  };
}

export function parseGithubGrid(raw: unknown): GitHubGridData | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const obj = raw as Record<string, unknown>;
  if (
    !Array.isArray(obj.weeks) ||
    typeof obj.totalContributions !== "number" ||
    !Number.isFinite(obj.totalContributions) ||
    typeof obj.streak !== "number" ||
    !Number.isFinite(obj.streak)
  ) {
    return null;
  }

  const weeks: ContribWeek[] = [];
  for (const week of obj.weeks) {
    if (!week || typeof week !== "object") continue;
    const rawDays = (week as { contributionDays?: unknown }).contributionDays;
    if (!Array.isArray(rawDays)) {
      weeks.push({ contributionDays: [] });
      continue;
    }
    const contributionDays: ContribDay[] = rawDays
      .filter(
        (d): d is ContribDay =>
          Boolean(d) &&
          typeof d === "object" &&
          typeof (d as ContribDay).date === "string" &&
          typeof (d as ContribDay).contributionCount === "number" &&
          Number.isFinite((d as ContribDay).contributionCount)
      )
      .map((d) => ({ date: d.date, contributionCount: d.contributionCount }));
    weeks.push({ contributionDays });
  }

  return {
    weeks,
    totalContributions: Math.max(0, Math.round(obj.totalContributions)),
    streak: Math.max(0, Math.round(obj.streak)),
  };
}

export function buildGridRows(grid: GitHubGridData | null): (ContribDay | null)[][] {
  const rows: (ContribDay | null)[][] = Array.from({ length: 7 }, () => []);
  if (!grid?.weeks) return rows;
  for (const week of grid.weeks) {
    const days = Array.isArray(week.contributionDays) ? week.contributionDays : [];
    for (let d = 0; d < 7; d++) {
      rows[d].push(days[d] ?? null);
    }
  }
  return rows;
}

export function contribCell(n: number): string {
  if (n <= 0) return "·";
  if (n <= 2) return "░";
  if (n <= 5) return "▒";
  if (n <= 9) return "▓";
  return "█";
}

export function contribClass(n: number): string {
  if (n <= 0) return "gh-mini-0";
  if (n <= 2) return "gh-mini-1";
  if (n <= 5) return "gh-mini-2";
  if (n <= 9) return "gh-mini-3";
  return "gh-mini-4";
}

export function normalizeGithubError(
  status: number,
  payload: unknown,
  fallback = "Could not load GitHub"
): string {
  if (status === 401) return "Session expired — sign in again";
  if (status === 423) return "Unlock PIN to view GitHub";
  if (payload && typeof payload === "object" && "error" in payload) {
    const err = (payload as { error?: unknown }).error;
    if (typeof err === "string" && err.trim() && err !== "upstream_failed") {
      return err.trim();
    }
  }
  return fallback;
}
