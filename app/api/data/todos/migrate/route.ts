import { db } from "@/lib/supabase-server";
import { NO_STORE, requireUid } from "@/lib/auth";
import { validateMigrateSuggestions, type MigrateSuggestion } from "@/lib/todos-widget";
import AnthropicBedrock from "@anthropic-ai/bedrock-sdk";

export const dynamic = "force-dynamic";

const NOTION_TIMEOUT_MS = 6000;

function getBedrockClient() {
  return new AnthropicBedrock({
    awsAccessKey: process.env.AWS_ACCESS_KEY_ID as string,
    awsSecretKey: process.env.AWS_SECRET_ACCESS_KEY as string,
    awsRegion: process.env.AWS_REGION ?? "eu-west-1",
  });
}

async function fetchProjects(): Promise<{ id: string; name: string }[]> {
  const token = process.env.NOTION_TOKEN;
  const db_id = process.env.NOTION_DATABASE_ID_PROJECTS;
  if (!token || !db_id) return [];
  try {
    const res = await fetch(`https://api.notion.com/v1/databases/${db_id}/query`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${token}`,
        "Notion-Version": "2022-06-28",
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        filter: { property: "Status", select: { does_not_equal: "Done" } },
        page_size: 50,
      }),
      cache: "no-store",
      signal: AbortSignal.timeout(NOTION_TIMEOUT_MS),
    });
    if (!res.ok) return [];
    const data = await res.json();
    return (data.results ?? []).map((p: { id: string; properties: { Name?: { title?: { plain_text: string }[] } } }) => ({
      id: p.id,
      name: (p.properties.Name?.title ?? []).map((t) => t.plain_text).join("") || "",
    })).filter((p: { id: string; name: string }) => p.name);
  } catch { return []; }
}

async function matchTodosToProjects(
  todos: { id: string; text: string }[],
  projects: { id: string; name: string }[]
): Promise<MigrateSuggestion[]> {
  if (!projects.length || !todos.length) {
    return todos.map((t) => ({ todoId: t.id, todoText: t.text, project: null }));
  }

  const projectNames = projects.map((p) => p.name);
  const todoList = todos.map((t, i) => `${i + 1}. ${t.text}`).join("\n");

  try {
    const response = await getBedrockClient().messages.create({
      model: "eu.anthropic.claude-3-haiku-20240307-v1:0",
      max_tokens: 500,
      system: `You match a list of todos to projects. Return ONLY a valid JSON array with no extra text or markdown, in the format: [{"index": 1, "project": "exact project name"}, {"index": 2, "project": null}, ...]. Use JSON null (not the string "null") when no project fits.`,
      messages: [{
        role: "user",
        content: `Projects: ${projectNames.join(", ")}\n\nTodos:\n${todoList}`,
      }],
    });

    let text = response.content[0]?.type === "text" ? response.content[0].text.trim() : "[]";
    // Strip markdown code blocks if present
    text = text.replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/, "").trim();
    const parsed: { index: number; project: string | null }[] = JSON.parse(text);

    return todos.map((todo, i) => {
      const match = parsed.find((p) => p.index === i + 1);
      // Treat the string "null" as no match in case the model returns it literally
      const projectName = (match?.project === "null" ? null : match?.project) ?? null;
      // Verify the returned name is actually in the projects list
      const verified = projectName
        ? (projectNames.find((p) => p.toLowerCase() === projectName.toLowerCase()) ?? null)
        : null;
      return { todoId: todo.id, todoText: todo.text, project: verified };
    });
  } catch (e) {
    console.error("Bedrock migrate error:", e);
    return todos.map((t) => ({ todoId: t.id, todoText: t.text, project: null }));
  }
}

async function createNotionTask(
  title: string,
  projectName: string,
): Promise<{ ok: true } | { ok: false; error: string }> {
  const token = process.env.NOTION_TOKEN;
  const tasksDb = process.env.NOTION_DATABASE_ID_TASKS;
  if (!token || !tasksDb) {
    return { ok: false, error: "Notion tasks database not configured" };
  }
  try {
    const res = await fetch("https://api.notion.com/v1/pages", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${token}`,
        "Notion-Version": "2022-06-28",
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        parent: { database_id: tasksDb },
        properties: {
          Title: { title: [{ text: { content: title } }] },
          Status: { select: { name: "Todo" } },
          Priority: { select: { name: "Medium" } },
          Project: { rich_text: [{ text: { content: projectName } }] },
          is_public: { checkbox: false },
        },
      }),
      cache: "no-store",
      signal: AbortSignal.timeout(NOTION_TIMEOUT_MS),
    });
    if (!res.ok) {
      return { ok: false, error: `Notion HTTP ${res.status}` };
    }
    return { ok: true };
  } catch {
    return { ok: false, error: "Notion request failed" };
  }
}

// POST /api/data/todos/migrate
// Body: { analyze: true } → returns suggestions
// Body: { confirm: true, suggestions: MigrateSuggestion[] } → creates tasks, deletes only succeeded owner todos
export async function POST(req: Request) {
  const auth = await requireUid();
  if (auth instanceof Response) return auth;
  const { uid } = auth;

  let body: { analyze?: unknown; confirm?: unknown; suggestions?: unknown };
  try {
    body = await req.json();
  } catch {
    return Response.json({ error: "Invalid JSON" }, { status: 400, headers: NO_STORE });
  }

  if (body?.analyze) {
    const { data: todosData, error } = await db
      .from("todos")
      .select("id, text")
      .eq("user_id", uid)
      .eq("done", false);
    if (error) return Response.json({ error: error.message }, { status: 500, headers: NO_STORE });
    if (!todosData?.length) return Response.json({ suggestions: [] }, { headers: NO_STORE });

    const projects = await fetchProjects();
    const suggestions = await matchTodosToProjects(todosData, projects);
    return Response.json({ suggestions }, { headers: NO_STORE });
  }

  if (body?.confirm) {
    const suggestions = validateMigrateSuggestions(body.suggestions);
    const matched = suggestions.filter((s) => s.project !== null);
    if (!matched.length) {
      return Response.json({ moved: 0, movedIds: [], failedIds: [] }, { headers: NO_STORE });
    }

    if (!process.env.NOTION_TOKEN || !process.env.NOTION_DATABASE_ID_TASKS) {
      return Response.json(
        {
          error: "Notion tasks database not configured",
          moved: 0,
          movedIds: [],
          failedIds: matched.map((m) => m.todoId),
        },
        { status: 503, headers: NO_STORE },
      );
    }

    // Verify ownership and canonical text before writing to Notion
    const { data: ownedRows, error: lookupError } = await db
      .from("todos")
      .select("id, text")
      .in("id", matched.map((m) => m.todoId))
      .eq("user_id", uid);
    if (lookupError) {
      return Response.json({ error: lookupError.message }, { status: 500, headers: NO_STORE });
    }
    const ownedMap = new Map<string, string>(
      ((ownedRows ?? []) as { id: string; text: string }[]).map((r) => [r.id, r.text]),
    );
    const validTargets = matched.filter((m) => ownedMap.has(m.todoId));
    if (!validTargets.length) {
      return Response.json(
        { moved: 0, movedIds: [], failedIds: matched.map((m) => m.todoId) },
        { status: 404, headers: NO_STORE },
      );
    }

    const results = await Promise.all(
      validTargets.map(async (s) => ({
        todoId: s.todoId,
        result: await createNotionTask(ownedMap.get(s.todoId) ?? s.todoText, s.project!),
      })),
    );

    const movedIds = results.filter((r) => r.result.ok).map((r) => r.todoId);
    const movedSet = new Set(movedIds);
    const failedIds = matched.map((m) => m.todoId).filter((id) => !movedSet.has(id));

    if (!movedIds.length) {
      return Response.json(
        {
          error: "Failed to create Notion tasks",
          moved: 0,
          movedIds: [],
          failedIds,
        },
        { status: 502, headers: NO_STORE },
      );
    }

    // Delete only the owner's todos whose Notion tasks were actually created
    const { error: deleteError } = await db
      .from("todos")
      .delete()
      .in("id", movedIds)
      .eq("user_id", uid);
    if (deleteError) {
      return Response.json(
        {
          error: "Notion tasks created, but failed to clear local todos",
          createdCount: movedIds.length,
          moved: 0,
          movedIds: [],
          failedIds: matched.map((m) => m.todoId),
        },
        { status: 500, headers: NO_STORE },
      );
    }

    return Response.json(
      {
        moved: movedIds.length,
        movedIds,
        failedIds,
        ...(failedIds.length > 0 ? { error: `${failedIds.length} todo(s) could not be migrated` } : {}),
      },
      { headers: NO_STORE },
    );
  }

  return Response.json({ error: "Unknown action" }, { status: 400, headers: NO_STORE });
}
