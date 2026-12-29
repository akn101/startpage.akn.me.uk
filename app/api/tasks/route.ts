import { NO_STORE, isAdmin, requireAuth } from "@/lib/auth";
import {
  fetchTasksResult,
  getNotionEnv,
  isNotionTasksConfigured,
  isPlainObject,
  isSafeNotionId,
  notionFetch,
  validateProjectInput,
  validateTaskInput,
} from "@/lib/notion-tasks";

export const dynamic = "force-dynamic";
export const revalidate = 0;

export async function GET() {
  const denied = await requireAuth();
  if (denied) return denied;

  const result = await fetchTasksResult(true);
  if (result.status === "error" && result.projects.length === 0 && result.tasks.length === 0) {
    return Response.json(
      { projects: [], tasks: [], error: "Could not reach Notion" },
      { status: 502, headers: NO_STORE }
    );
  }
  return Response.json(
    { projects: result.projects, tasks: result.tasks },
    { headers: NO_STORE }
  );
}

export async function POST(req: Request) {
  if (!(await isAdmin())) {
    return Response.json({ error: "Unauthorized" }, { status: 401, headers: NO_STORE });
  }

  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return Response.json({ error: "Invalid JSON" }, { status: 400, headers: NO_STORE });
  }
  if (!isPlainObject(body)) {
    return Response.json({ error: "Invalid request body" }, { status: 400, headers: NO_STORE });
  }

  const { type, data } = body;
  if (type !== "project" && type !== "task") {
    return Response.json({ error: "Unknown type" }, { status: 400, headers: NO_STORE });
  }

  if (!isNotionTasksConfigured()) {
    return Response.json(
      { configured: false, error: "Notion credentials not configured" },
      { status: 503, headers: NO_STORE }
    );
  }

  const { projectsDb, tasksDb } = getNotionEnv();

  if (type === "project") {
    const parsed = validateProjectInput(data);
    if ("error" in parsed) {
      return Response.json({ error: parsed.error }, { status: 400, headers: NO_STORE });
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
          ...(parsed.category ? { Category: { select: { name: parsed.category } } } : {}),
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

    const created = (await createRes.json().catch(() => null)) as { id?: string } | null;
    if (!created || typeof created.id !== "string") {
      return Response.json({ error: "Invalid Notion response" }, { status: 502, headers: NO_STORE });
    }
    return Response.json({ id: created.id }, { headers: NO_STORE });
  }

  const parsed = validateTaskInput(data);
  if ("error" in parsed) {
    return Response.json({ error: parsed.error }, { status: 400, headers: NO_STORE });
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

  const created = (await createRes.json().catch(() => null)) as { id?: string } | null;
  if (!created || typeof created.id !== "string") {
    return Response.json({ error: "Invalid Notion response" }, { status: 502, headers: NO_STORE });
  }
  return Response.json({ id: created.id }, { headers: NO_STORE });
}

export async function PATCH(req: Request) {
  if (!(await isAdmin())) {
    return Response.json({ error: "Unauthorized" }, { status: 401, headers: NO_STORE });
  }

  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return Response.json({ error: "Invalid JSON" }, { status: 400, headers: NO_STORE });
  }
  if (!isPlainObject(body)) {
    return Response.json({ error: "Invalid request body" }, { status: 400, headers: NO_STORE });
  }

  const { id, properties } = body;
  if (!isSafeNotionId(id) || !isPlainObject(properties)) {
    return Response.json(
      { error: "Valid id and properties object are required" },
      { status: 400, headers: NO_STORE }
    );
  }

  if (!getNotionEnv().token) {
    return Response.json(
      { configured: false, error: "Notion credentials not configured" },
      { status: 503, headers: NO_STORE }
    );
  }

  let res: Response;
  try {
    res = await notionFetch(`/pages/${encodeURIComponent(id.trim())}`, { properties }, "PATCH");
  } catch {
    return Response.json({ error: "Notion request failed" }, { status: 502, headers: NO_STORE });
  }

  if (!res.ok) {
    return Response.json(
      { error: `Notion returned ${res.status}` },
      { status: 502, headers: NO_STORE }
    );
  }

  const data = (await res.json().catch(() => null)) as { id?: string } | null;
  if (!data || typeof data.id !== "string") {
    return Response.json({ error: "Invalid Notion response" }, { status: 502, headers: NO_STORE });
  }
  return Response.json({ id: data.id }, { headers: NO_STORE });
}
