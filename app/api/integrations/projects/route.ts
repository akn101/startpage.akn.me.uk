import { NO_STORE, requireAuth } from "@/lib/auth";
import {
  fetchTasksResult,
  getNotionEnv,
  isNotionTasksConfigured,
  isPlainObject,
  isSafeNotionId,
  notionFetch,
  validateProjectInput,
  validateTaskInput,
  VALID_STATUSES,
} from "@/lib/notion-tasks";
import { fetchLifeProjects, isLifeConfigured, lifePatch, lifePost, type LifeResult } from "@/lib/life-api";

export const dynamic = "force-dynamic";
export const revalidate = 0;

interface UnifiedProject {
  id: string;
  name: string;
  status: string;
  color: string;
  category: string;
  is_public: boolean;
  url: string;
  source: "notion" | "dav";
}

interface UnifiedTask {
  id: string;
  title: string;
  project: string;
  priority: string;
  status: string;
  deadline: string | null;
  is_public: boolean;
  url: string;
  source: "notion" | "dav";
}

const VALID_COLORS = new Set(["purple", "blue", "green", "orange", "red"]);

function normalizeStatus(raw: unknown): string {
  const s = typeof raw === "string" ? raw.trim().toLowerCase() : "";
  if (s === "done" || s === "completed" || s === "complete") return "Done";
  if (s === "in progress" || s === "in_progress" || s === "doing" || s === "active") return "In Progress";
  return "Todo";
}

function normalizeLifeProjects(payload: unknown): { projects: UnifiedProject[]; tasks: UnifiedTask[] } {
  const projects: UnifiedProject[] = [];
  const tasks: UnifiedTask[] = [];

  const rec = isPlainObject(payload) ? payload : null;
  const rawProjects = Array.isArray(payload)
    ? payload
    : rec && Array.isArray(rec.projects)
      ? rec.projects
      : rec && Array.isArray(rec.items)
        ? rec.items
        : [];
  const rawTasks = rec && Array.isArray(rec.tasks) ? rec.tasks : [];

  for (const item of rawProjects) {
    if (!isPlainObject(item)) continue;
    const p = item;
    const name = String(p.name ?? p.title ?? "").trim();
    if (!name) continue;
    const id = String(p.id ?? p.slug ?? p.uid ?? `dav-${name.toLowerCase().replace(/\s+/g, "-")}`);
    const rawColor = String(p.color ?? "blue").toLowerCase();
    projects.push({
      id,
      name,
      status: String(p.status ?? "Active"),
      color: VALID_COLORS.has(rawColor) ? rawColor : "blue",
      category: String(p.category ?? "Work"),
      is_public: false,
      url: typeof p.url === "string" ? p.url : "",
      source: "dav",
    });

    if (Array.isArray(p.tasks)) {
      for (const nested of p.tasks) {
        if (!isPlainObject(nested)) continue;
        const t = nested;
        const title = String(t.title ?? t.summary ?? t.name ?? "").trim();
        if (!title) continue;
        tasks.push({
          id: String(t.id ?? t.uid ?? `dav-task-${name}-${title}`),
          title,
          project: name,
          priority: String(t.priority ?? "Medium"),
          status: normalizeStatus(t.status),
          deadline: typeof t.deadline === "string" ? t.deadline : typeof t.due === "string" ? t.due : null,
          is_public: false,
          url: typeof t.url === "string" ? t.url : "",
          source: "dav",
        });
      }
    }
  }

  for (const item of rawTasks) {
    if (!isPlainObject(item)) continue;
    const t = item;
    const title = String(t.title ?? t.summary ?? t.name ?? "").trim();
    if (!title) continue;
    tasks.push({
      id: String(t.id ?? t.uid ?? `dav-task-${title}`),
      title,
      project: String(t.project ?? t.project_name ?? ""),
      priority: String(t.priority ?? "Medium"),
      status: normalizeStatus(t.status),
      deadline: typeof t.deadline === "string" ? t.deadline : typeof t.due === "string" ? t.due : null,
      is_public: false,
      url: typeof t.url === "string" ? t.url : "",
      source: "dav",
    });
  }

  return { projects, tasks };
}

export async function GET() {
  const denied = await requireAuth();
  if (denied) return denied;

  const lifeOn = isLifeConfigured();
  const [notionRes, lifeRes] = await Promise.allSettled([
    fetchTasksResult(true),
    lifeOn ? fetchLifeProjects() : Promise.resolve<LifeResult>({ configured: false, ok: false }),
  ]);

  const notionStatus: "ok" | "unconfigured" | "error" =
    notionRes.status === "fulfilled" ? notionRes.value.status : "error";
  const notionData =
    notionRes.status === "fulfilled" ? notionRes.value : { projects: [], tasks: [] };

  const notionProjects: UnifiedProject[] = (notionData.projects ?? []).map(
    (p: Omit<UnifiedProject, "source">) => ({ ...p, source: "notion" as const })
  );
  const notionTasks: UnifiedTask[] = (notionData.tasks ?? []).map(
    (t: Omit<UnifiedTask, "source">) => ({ ...t, source: "notion" as const })
  );

  let lifeStatus: "ok" | "unconfigured" | "error" = lifeOn ? "error" : "unconfigured";
  let davProjects: UnifiedProject[] = [];
  let davTasks: UnifiedTask[] = [];

  if (lifeOn && lifeRes.status === "fulfilled" && lifeRes.value.ok) {
    lifeStatus = "ok";
    const parsed = normalizeLifeProjects(lifeRes.value.data);
    davProjects = parsed.projects;
    davTasks = parsed.tasks;
  }

  // Merge projects (deduplicating exact case-insensitive name, preferring DAV source tag when present)
  const projectMap = new Map<string, UnifiedProject>();
  for (const p of notionProjects) {
    projectMap.set(p.name.trim().toLowerCase(), p);
  }
  for (const p of davProjects) {
    const key = p.name.trim().toLowerCase();
    const existing = projectMap.get(key);
    if (existing) {
      projectMap.set(key, {
        ...existing,
        color: p.color || existing.color,
        category: p.category || existing.category,
        status: p.status || existing.status,
        source: "dav",
      });
    } else {
      projectMap.set(key, p);
    }
  }

  const seenTasks = new Set<string>();
  const tasks: UnifiedTask[] = [];
  for (const t of [...davTasks, ...notionTasks]) {
    const key = `${t.source}:${t.id}`;
    if (seenTasks.has(key)) continue;
    seenTasks.add(key);
    tasks.push(t);
  }

  return Response.json(
    {
      projects: Array.from(projectMap.values()),
      tasks,
      lifeConfigured: lifeOn,
      lifeStatus,
      notionStatus,
    },
    { headers: NO_STORE }
  );
}

export async function POST(req: Request) {
  const denied = await requireAuth();
  if (denied) return denied;

  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return Response.json({ error: "Invalid JSON" }, { status: 400, headers: NO_STORE });
  }
  if (!isPlainObject(body)) {
    return Response.json({ error: "Invalid JSON" }, { status: 400, headers: NO_STORE });
  }

  const type = body.type === "project" || body.type === "task" ? body.type : null;
  if (!type || !isPlainObject(body.data)) {
    return Response.json(
      { error: "type ('project' | 'task') and data object are required" },
      { status: 400, headers: NO_STORE }
    );
  }

  const { projectsDb, tasksDb } = getNotionEnv();

  if (type === "project") {
    const parsed = validateProjectInput(body.data);
    if ("error" in parsed) {
      return Response.json({ error: parsed.error }, { status: 400, headers: NO_STORE });
    }
    const category = parsed.category || "Work";

    if (isLifeConfigured()) {
      const res = await lifePost<{ id?: string; project?: { id?: string } }>("/life/projects", {
        type: "project",
        name: parsed.name,
        category,
        color: parsed.color,
        status: parsed.status,
        sync_caldav: true,
      });
      if (!res.ok) {
        return Response.json(
          { error: res.error ?? "Life API create project failed" },
          { status: res.status && res.status >= 400 && res.status < 500 ? res.status : 502, headers: NO_STORE }
        );
      }
      const id = res.data?.id ?? res.data?.project?.id ?? `dav-${Date.now()}`;
      return Response.json({ id, source: "dav", sync_caldav: true }, { headers: NO_STORE });
    }

    if (!isNotionTasksConfigured()) {
      return Response.json(
        { configured: false, error: "Set LIFE_API_TOKEN or Notion credentials to create projects" },
        { status: 503, headers: NO_STORE }
      );
    }

    let createRes: Response;
    try {
      createRes = await notionFetch("/pages", {
        parent: { database_id: projectsDb },
        properties: {
          Name: { title: [{ text: { content: parsed.name } }] },
          Status: { select: { name: parsed.status } },
          Color: { select: { name: parsed.color } },
          is_public: { checkbox: parsed.is_public },
          ...(category ? { Category: { select: { name: category } } } : {}),
        },
      }, "POST");
    } catch {
      return Response.json({ error: "Notion request failed" }, { status: 502, headers: NO_STORE });
    }

    if (!createRes.ok) {
      return Response.json(
        { error: `Notion returned ${createRes.status}` },
        { status: 502, headers: NO_STORE }
      );
    }
    const created = (await createRes.json().catch(() => null)) as { id?: string; url?: string } | null;
    if (!created || typeof created.id !== "string") {
      return Response.json({ error: "Invalid Notion response" }, { status: 502, headers: NO_STORE });
    }
    return Response.json({ id: created.id, url: created.url ?? "", source: "notion" }, { headers: NO_STORE });
  }

  // type === "task"
  const parsed = validateTaskInput(body.data);
  if ("error" in parsed) {
    return Response.json({ error: parsed.error }, { status: 400, headers: NO_STORE });
  }

  if (isLifeConfigured()) {
    const res = await lifePost<{ id?: string; task?: { id?: string } }>("/life/projects", {
      type: "task",
      title: parsed.title,
      project: parsed.project,
      priority: parsed.priority,
      status: parsed.status,
      ...(parsed.deadline ? { deadline: parsed.deadline } : {}),
      sync_caldav: true,
    });
    if (!res.ok) {
      return Response.json(
        { error: res.error ?? "Life API create task failed" },
        { status: res.status && res.status >= 400 && res.status < 500 ? res.status : 502, headers: NO_STORE }
      );
    }
    const id = res.data?.id ?? res.data?.task?.id ?? `dav-task-${Date.now()}`;
    return Response.json({ id, source: "dav", sync_caldav: true }, { headers: NO_STORE });
  }

  if (!isNotionTasksConfigured()) {
    return Response.json(
      { configured: false, error: "Set LIFE_API_TOKEN or Notion credentials to create tasks" },
      { status: 503, headers: NO_STORE }
    );
  }

  let createRes: Response;
  try {
    createRes = await notionFetch("/pages", {
      parent: { database_id: tasksDb },
      properties: {
        Title: { title: [{ text: { content: parsed.title } }] },
        Status: { select: { name: parsed.status } },
        Priority: { select: { name: parsed.priority } },
        Project: { rich_text: [{ text: { content: parsed.project } }] },
        is_public: { checkbox: parsed.is_public },
        ...(parsed.deadline ? { Deadline: { date: { start: parsed.deadline } } } : {}),
      },
    }, "POST");
  } catch {
    return Response.json({ error: "Notion request failed" }, { status: 502, headers: NO_STORE });
  }

  if (!createRes.ok) {
    return Response.json(
      { error: `Notion returned ${createRes.status}` },
      { status: 502, headers: NO_STORE }
    );
  }
  const created = (await createRes.json().catch(() => null)) as { id?: string; url?: string } | null;
  if (!created || typeof created.id !== "string") {
    return Response.json({ error: "Invalid Notion response" }, { status: 502, headers: NO_STORE });
  }
  return Response.json({ id: created.id, url: created.url ?? "", source: "notion" }, { headers: NO_STORE });
}

export async function PATCH(req: Request) {
  const denied = await requireAuth();
  if (denied) return denied;

  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return Response.json({ error: "Invalid JSON" }, { status: 400, headers: NO_STORE });
  }
  if (!isPlainObject(body)) {
    return Response.json({ error: "Invalid JSON" }, { status: 400, headers: NO_STORE });
  }

  const rawId = typeof body.id === "string" ? body.id.trim() : "";
  const status = typeof body.status === "string" ? body.status.trim() : "";
  const source = body.source === "dav" ? "dav" : body.source === "notion" ? "notion" : null;

  if (!rawId || !status || !VALID_STATUSES.has(status)) {
    return Response.json({ error: "Valid id and status are required" }, { status: 400, headers: NO_STORE });
  }

  if (source === "dav" || (!source && isLifeConfigured())) {
    const res = await lifePatch("/life/projects", { id: rawId, status, sync_caldav: true });
    if (!res.ok) {
      return Response.json(
        { error: res.error ?? "Life API task update failed" },
        { status: res.status && res.status >= 400 && res.status < 500 ? res.status : 502, headers: NO_STORE }
      );
    }
    return Response.json({ ok: true, id: rawId, status, source: "dav" }, { headers: NO_STORE });
  }

  if (!isSafeNotionId(rawId)) {
    return Response.json({ error: "Valid id is required" }, { status: 400, headers: NO_STORE });
  }

  if (!isNotionTasksConfigured()) {
    return Response.json(
      { configured: false, error: "Notion credentials not configured" },
      { status: 503, headers: NO_STORE }
    );
  }

  let res: Response;
  try {
    res = await notionFetch(
      `/pages/${encodeURIComponent(rawId)}`,
      { properties: { Status: { select: { name: status } } } },
      "PATCH"
    );
  } catch {
    return Response.json({ error: "Notion request failed" }, { status: 502, headers: NO_STORE });
  }

  if (!res.ok) {
    return Response.json(
      { error: `Notion returned ${res.status}` },
      { status: 502, headers: NO_STORE }
    );
  }
  const updated = (await res.json().catch(() => null)) as { id?: string } | null;
  return Response.json(
    { ok: true, id: updated?.id ?? rawId, status, source: "notion" },
    { headers: NO_STORE }
  );
}
