import { requireAuth } from "@/lib/auth";
import { fetchTasksPayload } from "@/lib/notion-tasks";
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
const VALID_STATUSES = new Set(["Todo", "In Progress", "Done", "Active", "Paused", "Archived"]);

function notionConfigured(): boolean {
  return Boolean(
    process.env.NOTION_TOKEN &&
      process.env.NOTION_DATABASE_ID_PROJECTS &&
      process.env.NOTION_DATABASE_ID_TASKS
  );
}

function asRecord(v: unknown): Record<string, unknown> | null {
  return v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : null;
}

function normalizeStatus(raw: unknown): string {
  const s = typeof raw === "string" ? raw.trim().toLowerCase() : "";
  if (s === "done" || s === "completed" || s === "complete") return "Done";
  if (s === "in progress" || s === "in_progress" || s === "doing" || s === "active") return "In Progress";
  return "Todo";
}

function normalizeLifeProjects(payload: unknown): { projects: UnifiedProject[]; tasks: UnifiedTask[] } {
  const projects: UnifiedProject[] = [];
  const tasks: UnifiedTask[] = [];

  const rec = asRecord(payload);
  const rawProjects = Array.isArray(payload)
    ? payload
    : rec && Array.isArray(rec.projects)
      ? rec.projects
      : rec && Array.isArray(rec.items)
        ? rec.items
        : [];
  const rawTasks = rec && Array.isArray(rec.tasks) ? rec.tasks : [];

  for (const item of rawProjects) {
    const p = asRecord(item);
    if (!p) continue;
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
        const t = asRecord(nested);
        if (!t) continue;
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
    const t = asRecord(item);
    if (!t) continue;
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
    fetchTasksPayload(true),
    lifeOn ? fetchLifeProjects() : Promise.resolve<LifeResult>({ configured: false, ok: false }),
  ]);

  const notionOn = notionConfigured();
  const notionStatus: "ok" | "unconfigured" | "error" =
    notionRes.status === "rejected" ? "error" : notionOn ? "ok" : "unconfigured";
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
    { headers: { "Cache-Control": "no-store" } }
  );
}

export async function POST(req: Request) {
  const denied = await requireAuth();
  if (denied) return denied;

  let body: Record<string, unknown>;
  try {
    body = (await req.json()) as Record<string, unknown>;
  } catch {
    return Response.json({ error: "Invalid JSON" }, { status: 400 });
  }

  const type = body.type === "project" || body.type === "task" ? body.type : null;
  const data = asRecord(body.data);
  if (!type || !data) {
    return Response.json({ error: "type ('project' | 'task') and data object are required" }, { status: 400 });
  }

  if (type === "project") {
    const name = typeof data.name === "string" ? data.name.trim() : "";
    if (!name || name.length > 160) {
      return Response.json({ error: "Project name is required (1-160 chars)" }, { status: 400 });
    }
    const category = typeof data.category === "string" ? data.category.trim().slice(0, 48) : "Work";
    const colorRaw = typeof data.color === "string" ? data.color.trim().toLowerCase() : "purple";
    const color = VALID_COLORS.has(colorRaw) ? colorRaw : "purple";
    const status = typeof data.status === "string" && VALID_STATUSES.has(data.status) ? data.status : "Active";

    if (isLifeConfigured()) {
      const res = await lifePost<{ id?: string; project?: { id?: string } }>("/life/projects", {
        type: "project",
        name,
        category,
        color,
        status,
        sync_caldav: true,
      });
      if (!res.ok) {
        return Response.json(
          { error: res.error ?? "Life API create project failed" },
          { status: res.status && res.status >= 400 && res.status < 500 ? res.status : 502 }
        );
      }
      const id = res.data?.id ?? res.data?.project?.id ?? `dav-${Date.now()}`;
      return Response.json({ id, source: "dav", sync_caldav: true });
    }

    if (!notionConfigured()) {
      return Response.json(
        { configured: false, error: "Set LIFE_API_TOKEN or Notion credentials to create projects" },
        { status: 503 }
      );
    }

    const createRes = await fetch("https://api.notion.com/v1/pages", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${process.env.NOTION_TOKEN}`,
        "Notion-Version": "2022-06-28",
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        parent: { database_id: process.env.NOTION_DATABASE_ID_PROJECTS },
        properties: {
          Name: { title: [{ text: { content: name } }] },
          Status: { select: { name: status } },
          Color: { select: { name: color } },
          is_public: { checkbox: Boolean(data.is_public) },
          ...(category ? { Category: { select: { name: category } } } : {}),
        },
      }),
    });
    if (!createRes.ok) {
      return Response.json({ error: `Notion returned ${createRes.status}` }, { status: 502 });
    }
    const created = (await createRes.json()) as { id?: string; url?: string };
    return Response.json({ id: created.id, url: created.url ?? "", source: "notion" });
  }

  // type === "task"
  const title = typeof data.title === "string" ? data.title.trim() : "";
  if (!title || title.length > 240) {
    return Response.json({ error: "Task title is required (1-240 chars)" }, { status: 400 });
  }
  const project = typeof data.project === "string" ? data.project.trim().slice(0, 160) : "";
  const priority = typeof data.priority === "string" ? data.priority.trim().slice(0, 32) : "Medium";
  const status = typeof data.status === "string" && VALID_STATUSES.has(data.status) ? data.status : "Todo";
  const deadline = typeof data.deadline === "string" && data.deadline.trim() ? data.deadline.trim() : null;

  if (isLifeConfigured()) {
    const res = await lifePost<{ id?: string; task?: { id?: string } }>("/life/projects", {
      type: "task",
      title,
      project,
      priority,
      status,
      ...(deadline ? { deadline } : {}),
      sync_caldav: true,
    });
    if (!res.ok) {
      return Response.json(
        { error: res.error ?? "Life API create task failed" },
        { status: res.status && res.status >= 400 && res.status < 500 ? res.status : 502 }
      );
    }
    const id = res.data?.id ?? res.data?.task?.id ?? `dav-task-${Date.now()}`;
    return Response.json({ id, source: "dav", sync_caldav: true });
  }

  if (!notionConfigured()) {
    return Response.json(
      { configured: false, error: "Set LIFE_API_TOKEN or Notion credentials to create tasks" },
      { status: 503 }
    );
  }

  const createRes = await fetch("https://api.notion.com/v1/pages", {
    method: "POST",
    headers: {
      Authorization: `Bearer ${process.env.NOTION_TOKEN}`,
      "Notion-Version": "2022-06-28",
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      parent: { database_id: process.env.NOTION_DATABASE_ID_TASKS },
      properties: {
        Title: { title: [{ text: { content: title } }] },
        Status: { select: { name: status } },
        Priority: { select: { name: priority } },
        Project: { rich_text: [{ text: { content: project } }] },
        is_public: { checkbox: Boolean(data.is_public) },
        ...(deadline ? { Deadline: { date: { start: deadline } } } : {}),
      },
    }),
  });
  if (!createRes.ok) {
    return Response.json({ error: `Notion returned ${createRes.status}` }, { status: 502 });
  }
  const created = (await createRes.json()) as { id?: string; url?: string };
  return Response.json({ id: created.id, url: created.url ?? "", source: "notion" });
}

export async function PATCH(req: Request) {
  const denied = await requireAuth();
  if (denied) return denied;

  let body: Record<string, unknown>;
  try {
    body = (await req.json()) as Record<string, unknown>;
  } catch {
    return Response.json({ error: "Invalid JSON" }, { status: 400 });
  }

  const id = typeof body.id === "string" ? body.id.trim() : "";
  const status = typeof body.status === "string" ? body.status.trim() : "";
  const source = body.source === "dav" ? "dav" : body.source === "notion" ? "notion" : null;

  if (!id || !status || !VALID_STATUSES.has(status)) {
    return Response.json({ error: "Valid id and status are required" }, { status: 400 });
  }

  if (source === "dav" || (!source && isLifeConfigured())) {
    const res = await lifePatch("/life/projects", { id, status, sync_caldav: true });
    if (!res.ok) {
      return Response.json(
        { error: res.error ?? "Life API task update failed" },
        { status: res.status && res.status >= 400 && res.status < 500 ? res.status : 502 }
      );
    }
    return Response.json({ ok: true, id, status, source: "dav" });
  }

  if (!notionConfigured()) {
    return Response.json(
      { configured: false, error: "Notion credentials not configured" },
      { status: 503 }
    );
  }

  const res = await fetch(`https://api.notion.com/v1/pages/${encodeURIComponent(id)}`, {
    method: "PATCH",
    headers: {
      Authorization: `Bearer ${process.env.NOTION_TOKEN}`,
      "Notion-Version": "2022-06-28",
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      properties: { Status: { select: { name: status } } },
    }),
    cache: "no-store",
  });
  if (!res.ok) {
    return Response.json({ error: `Notion returned ${res.status}` }, { status: 502 });
  }
  const updated = (await res.json()) as { id?: string };
  return Response.json({ ok: true, id: updated.id ?? id, status, source: "notion" });
}
