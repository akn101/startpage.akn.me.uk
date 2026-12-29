export const NOTION_VERSION = "2022-06-28";
export const NOTION_TIMEOUT_MS = 6000;

export const VALID_COLORS = new Set(["purple", "blue", "green", "orange", "red"]);
export const VALID_STATUSES = new Set([
  "Todo",
  "In Progress",
  "Done",
  "Active",
  "Paused",
  "Archived",
]);

export interface NotionProject {
  id: string;
  name: string;
  status: string;
  color: string;
  category: string;
  keywords: string;
  is_public: boolean;
  url: string;
}

export interface NotionTask {
  id: string;
  title: string;
  project: string;
  priority: string;
  status: string;
  deadline: string | null;
  is_public: boolean;
  url: string;
}

export interface TasksResult {
  projects: NotionProject[];
  tasks: NotionTask[];
  status: "ok" | "unconfigured" | "error";
}

export function getNotionEnv() {
  return {
    token: process.env.NOTION_TOKEN?.trim() ?? "",
    projectsDb: process.env.NOTION_DATABASE_ID_PROJECTS?.trim() ?? "",
    tasksDb: process.env.NOTION_DATABASE_ID_TASKS?.trim() ?? "",
  };
}

export function isNotionTasksConfigured(): boolean {
  const { token, projectsDb, tasksDb } = getNotionEnv();
  return Boolean(token && projectsDb && tasksDb);
}

export function safeNotionHref(raw: unknown): string {
  if (typeof raw !== "string") return "";
  const trimmed = raw.trim();
  if (!trimmed) return "";
  try {
    const parsed = new URL(trimmed);
    return parsed.protocol === "http:" || parsed.protocol === "https:" ? parsed.toString() : "";
  } catch {
    return "";
  }
}

export function isSafeNotionId(raw: unknown): raw is string {
  if (typeof raw !== "string") return false;
  const id = raw.trim();
  if (!id || id.length > 128) return false;
  if (id.includes("/") || id.includes("\\") || id.includes("..") || id.includes("?") || id.includes("#")) {
    return false;
  }
  return !/\s/.test(id);
}

export function isPlainObject(v: unknown): v is Record<string, unknown> {
  return Boolean(v && typeof v === "object" && !Array.isArray(v));
}

export function isValidDeadline(raw: string): boolean {
  const s = raw.trim();
  if (/^\d{4}-\d{2}-\d{2}$/.test(s)) {
    const [y, m, d] = s.split("-").map(Number);
    const dt = new Date(Date.UTC(y, m - 1, d));
    return dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d;
  }
  return !Number.isNaN(Date.parse(s));
}

export function validateProjectInput(data: unknown):
  | { name: string; status: string; color: string; category: string; is_public: boolean }
  | { error: string } {
  if (!isPlainObject(data)) return { error: "data object is required" };
  const name = typeof data.name === "string" ? data.name.trim() : "";
  if (!name || name.length > 160) return { error: "Project name is required (1-160 chars)" };
  const category = typeof data.category === "string" ? data.category.trim().slice(0, 48) : "";
  const colorRaw = typeof data.color === "string" ? data.color.trim().toLowerCase() : "purple";
  const color = VALID_COLORS.has(colorRaw) ? colorRaw : "purple";
  const status = typeof data.status === "string" && VALID_STATUSES.has(data.status.trim())
    ? data.status.trim()
    : "Active";
  return { name, status, color, category, is_public: Boolean(data.is_public) };
}

export function validateTaskInput(data: unknown):
  | {
      title: string;
      status: string;
      priority: string;
      project: string;
      deadline: string | null;
      is_public: boolean;
    }
  | { error: string } {
  if (!isPlainObject(data)) return { error: "data object is required" };
  const title = typeof data.title === "string" ? data.title.trim() : "";
  if (!title || title.length > 240) return { error: "Task title is required (1-240 chars)" };
  const project = typeof data.project === "string" ? data.project.trim().slice(0, 160) : "";
  const priority = typeof data.priority === "string" && data.priority.trim()
    ? data.priority.trim().slice(0, 32)
    : "Medium";
  const status = typeof data.status === "string" && VALID_STATUSES.has(data.status.trim())
    ? data.status.trim()
    : "Todo";
  let deadline: string | null = null;
  if (data.deadline != null && data.deadline !== "") {
    if (typeof data.deadline !== "string" || !isValidDeadline(data.deadline)) {
      return { error: "deadline must be a valid YYYY-MM-DD or ISO-8601 date" };
    }
    deadline = data.deadline.trim();
  }
  return { title, status, priority, project, deadline, is_public: Boolean(data.is_public) };
}

export function notionFetch(
  path: string,
  body?: object,
  method: "GET" | "POST" | "PATCH" = body ? "POST" : "GET"
) {
  return fetch(`https://api.notion.com/v1${path}`, {
    method,
    headers: {
      Authorization: `Bearer ${getNotionEnv().token}`,
      "Notion-Version": NOTION_VERSION,
      "Content-Type": "application/json",
    },
    body: body ? JSON.stringify(body) : undefined,
    cache: "no-store",
    signal: AbortSignal.timeout(NOTION_TIMEOUT_MS),
  });
}

function joinPlainText(items: unknown): string {
  if (!Array.isArray(items)) return "";
  return items
    .map((t) => (isPlainObject(t) && typeof t.plain_text === "string" ? t.plain_text : ""))
    .join("");
}

function getTitle(properties: Record<string, unknown>, key: string): string {
  const prop = properties[key];
  return isPlainObject(prop) ? joinPlainText(prop.title) : "";
}

function getSelect(properties: Record<string, unknown>, key: string): string {
  const prop = properties[key];
  if (!isPlainObject(prop)) return "";
  if (isPlainObject(prop.select) && typeof prop.select.name === "string") return prop.select.name;
  if (isPlainObject(prop.status) && typeof prop.status.name === "string") return prop.status.name;
  return "";
}

function getCheckbox(properties: Record<string, unknown>, key: string): boolean {
  const prop = properties[key];
  return isPlainObject(prop) && typeof prop.checkbox === "boolean" ? prop.checkbox : false;
}

function getDate(properties: Record<string, unknown>, key: string): string | null {
  const prop = properties[key];
  if (!isPlainObject(prop) || !isPlainObject(prop.date)) return null;
  return typeof prop.date.start === "string" ? prop.date.start : null;
}

function getRichText(properties: Record<string, unknown>, key: string): string {
  const prop = properties[key];
  return isPlainObject(prop) ? joinPlainText(prop.rich_text) : "";
}

async function readNotionResults(res: Response): Promise<Record<string, unknown>[] | null> {
  if (!res.ok) return null;
  try {
    const data = (await res.json()) as { results?: unknown };
    if (!isPlainObject(data) || !Array.isArray(data.results)) return null;
    return data.results.filter(isPlainObject);
  } catch {
    return null;
  }
}

/** Shared by /api/tasks, /api/integrations/projects, and /api/aknclient/tasks. */
export async function fetchTasksResult(authed: boolean): Promise<TasksResult> {
  const { token, projectsDb, tasksDb } = getNotionEnv();
  if (!token || !projectsDb || !tasksDb) {
    return { projects: [], tasks: [], status: "unconfigured" };
  }

  const [projSettled, taskSettled] = await Promise.allSettled([
    notionFetch(`/databases/${encodeURIComponent(projectsDb)}/query`, {
      filter: { property: "Status", select: { does_not_equal: "Done" } },
      sorts: [{ property: "Status", direction: "ascending" }],
    }),
    notionFetch(`/databases/${encodeURIComponent(tasksDb)}/query`, {
      filter: { property: "Status", select: { does_not_equal: "Done" } },
      sorts: [{ property: "Priority", direction: "ascending" }],
    }),
  ]);

  const projResults = projSettled.status === "fulfilled"
    ? await readNotionResults(projSettled.value)
    : null;
  const taskResults = taskSettled.status === "fulfilled"
    ? await readNotionResults(taskSettled.value)
    : null;

  const status: TasksResult["status"] =
    projResults !== null && taskResults !== null ? "ok" : "error";

  const allProjects: NotionProject[] = (projResults ?? [])
    .filter((p) => typeof p.id === "string" && isPlainObject(p.properties))
    .map((p) => {
      const properties = p.properties as Record<string, unknown>;
      return {
        id: p.id as string,
        name: getTitle(properties, "Name"),
        status: getSelect(properties, "Status"),
        color: getSelect(properties, "Color"),
        category: getSelect(properties, "Category"),
        keywords: getRichText(properties, "Keywords"),
        is_public: getCheckbox(properties, "is_public"),
        url: safeNotionHref(p.url),
      };
    });

  const allTasks: NotionTask[] = (taskResults ?? [])
    .filter((t) => typeof t.id === "string" && isPlainObject(t.properties))
    .map((t) => {
      const properties = t.properties as Record<string, unknown>;
      return {
        id: t.id as string,
        title: getTitle(properties, "Title"),
        project: getRichText(properties, "Project"),
        priority: getSelect(properties, "Priority"),
        status: getSelect(properties, "Status"),
        deadline: getDate(properties, "Deadline"),
        is_public: getCheckbox(properties, "is_public"),
        url: safeNotionHref(t.url),
      };
    });

  const projects = authed ? allProjects : allProjects.filter((p) => p.is_public);
  const tasks = authed ? allTasks : allTasks.filter((t) => t.is_public);

  return { projects, tasks, status };
}

/** Shared by GET /api/aknclient/tasks (preserves exact { projects, tasks } shape). */
export async function fetchTasksPayload(authed: boolean) {
  const { projects, tasks } = await fetchTasksResult(authed);
  return { projects, tasks };
}
