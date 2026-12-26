export interface ProjectItem {
  id: string;
  name: string;
  status: string;
  color: string;
  category: string;
  is_public: boolean;
  url: string;
  source?: "notion" | "dav";
}

export interface TaskItem {
  id: string;
  title: string;
  project: string;
  priority: string;
  status: string;
  deadline: string | null;
  is_public: boolean;
  url: string;
  source?: "notion" | "dav";
}

export interface TimeSessionLite {
  project?: string | null;
  started_at?: string | null;
  duration_s?: number | null;
}

export type TimeMap = Record<string, number>;
export type FilterKey = "All" | "Work" | "Dev" | "Personal" | "Faith" | "Music";
export type UpstreamStatus = "ok" | "unconfigured" | "error";

export const FILTERS: FilterKey[] = ["All", "Work", "Dev", "Personal", "Faith", "Music"];
export const CREATE_CATEGORIES = ["Work", "Dev", "Personal", "Faith", "Music"];
export const COLORS = ["purple", "blue", "green", "orange", "red"];

export function normalizeKey(value: string | null | undefined): string {
  return (value ?? "").trim().toLowerCase();
}

export function taskKey(t: Pick<TaskItem, "id" | "source">): string {
  return `${t.source ?? "notion"}:${t.id}`;
}

export function projectKey(p: Pick<ProjectItem, "id" | "source">): string {
  return `${p.source ?? "notion"}:${p.id}`;
}

export function safeExternalHref(raw: string | null | undefined): string {
  const s = (raw ?? "").trim();
  if (!s) return "";
  try {
    const parsed = new URL(s);
    return parsed.protocol === "http:" || parsed.protocol === "https:" ? parsed.toString() : "";
  } catch {
    return "";
  }
}

export function isTaskOverdue(deadline: string | null, nowMs = Date.now()): boolean {
  if (!deadline) return false;
  const trimmed = deadline.trim();
  if (!trimmed) return false;
  const target = /^\d{4}-\d{2}-\d{2}$/.test(trimmed)
    ? new Date(`${trimmed}T23:59:59Z`)
    : new Date(trimmed);
  if (Number.isNaN(target.getTime())) return false;
  return target.getTime() < nowMs;
}

export function fmtTaskDeadline(deadline: string | null): string {
  if (!deadline) return "";
  const trimmed = deadline.trim();
  if (!trimmed) return "";
  const d = /^\d{4}-\d{2}-\d{2}$/.test(trimmed) ? new Date(`${trimmed}T00:00:00Z`) : new Date(trimmed);
  if (Number.isNaN(d.getTime())) return "";
  return d.toLocaleDateString("en-GB", { day: "numeric", month: "short" });
}

export function buildWeeklyTimeMap(sessions: TimeSessionLite[], now = new Date()): TimeMap {
  const weekStart = new Date(now);
  weekStart.setDate(weekStart.getDate() - ((weekStart.getDay() + 6) % 7));
  weekStart.setHours(0, 0, 0, 0);
  const weekStartMs = weekStart.getTime();

  const map: TimeMap = {};
  for (const sess of sessions) {
    const key = normalizeKey(sess.project);
    if (!key || !sess.started_at) continue;
    const startedMs = new Date(sess.started_at).getTime();
    if (Number.isNaN(startedMs) || startedMs < weekStartMs) continue;
    const dur = typeof sess.duration_s === "number" && Number.isFinite(sess.duration_s) ? sess.duration_s : 0;
    if (dur <= 0) continue;
    map[key] = (map[key] ?? 0) + dur;
  }
  return map;
}

export function tasksForProject(tasks: TaskItem[], projectName: string): TaskItem[] {
  const target = normalizeKey(projectName);
  if (!target) return [];
  return tasks.filter((t) => normalizeKey(t.project) === target);
}

export function filterAndSortProjects(
  projects: ProjectItem[],
  tasks: TaskItem[],
  filter: FilterKey,
  search: string,
  timeMap: TimeMap
): ProjectItem[] {
  const q = normalizeKey(search);
  return [...projects]
    .filter((proj) => {
      const cat = normalizeKey(proj.category);
      const isSchool = cat === "school";
      if (q) {
        const matchProj = normalizeKey(proj.name).includes(q) || cat.includes(q);
        if (matchProj) return true;
        return tasksForProject(tasks, proj.name).some((t) => normalizeKey(t.title).includes(q));
      }
      // Hide School items by default unless explicitly searched
      if (isSchool) return false;
      if (filter === "All") return true;
      return cat === filter.toLowerCase();
    })
    .sort((a, b) => {
      const ta = timeMap[normalizeKey(a.name)] ?? 0;
      const tb = timeMap[normalizeKey(b.name)] ?? 0;
      return ta !== tb ? tb - ta : a.name.localeCompare(b.name);
    });
}

export function getUnmatchedTasks(
  projects: ProjectItem[],
  tasks: TaskItem[],
  filter: FilterKey,
  search: string
): TaskItem[] {
  const q = normalizeKey(search);
  if (!q && filter !== "All") return [];

  const knownProjects = new Set(projects.map((p) => normalizeKey(p.name)).filter(Boolean));
  return tasks
    .filter((t) => {
      const status = t.status;
      if (status !== "In Progress" && status !== "Todo") return false;
      const projKey = normalizeKey(t.project);
      if (projKey && knownProjects.has(projKey)) return false;
      if (!q) return true;
      return normalizeKey(t.title).includes(q) || projKey.includes(q);
    })
    .sort((a, b) => {
      if (a.status === b.status) return a.title.localeCompare(b.title);
      return a.status === "In Progress" ? -1 : 1;
    });
}

export function getUpstreamWarning(
  lifeStatus: UpstreamStatus | undefined,
  notionStatus: UpstreamStatus | undefined,
  hasItems: boolean
): string | null {
  const lifeErr = lifeStatus === "error";
  const notionErr = notionStatus === "error";
  if (lifeErr && notionErr) {
    return hasItems
      ? "Project sources unavailable — showing last loaded items"
      : "Could not reach project sources";
  }
  if (lifeErr) {
    return hasItems
      ? "Life API unavailable — showing remaining projects"
      : "Could not reach Life API";
  }
  if (notionErr) {
    return hasItems
      ? "Notion unavailable — showing remaining projects"
      : "Could not reach Notion";
  }
  return null;
}
