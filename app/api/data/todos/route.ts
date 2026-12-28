import { db } from "@/lib/supabase-server";
import { getUid, NO_STORE, requireOwner, requireUid } from "@/lib/auth";
import { listTodos } from "@/lib/todos";
import { bondsConfigured, bondsSnapshot, setBondsTaskDone } from "@/lib/bonds";
import { parseBondsTodoId } from "@/lib/todo-sync";
import { validateTodoIds, validateTodoText } from "@/lib/todos-widget";

export const dynamic = "force-dynamic";

/**
 * { todos } as before (startpage rows), plus Bonds vault tasks for the owner:
 * { bonds: [...] } when readable, { bondsLocked: true } on a TV that needs the PIN.
 * Bonds is only consulted when it is configured.
 */
export async function GET() {
  const uid = await getUid();
  const [{ data, error }, bonds] = await Promise.all([listTodos(uid), uid ? ownerBonds() : null]);
  if (error) return Response.json({ error: error.message }, { status: 500, headers: NO_STORE });
  return Response.json({ todos: data ?? [], ...(bonds ?? {}) }, { headers: NO_STORE });
}

async function ownerBonds(): Promise<{ bonds?: unknown[]; bondsLocked?: boolean; bondsError?: string } | null> {
  if (!bondsConfigured()) return null;
  const g = await requireOwner();
  if (g instanceof Response) return g.status === 423 ? { bondsLocked: true } : null;
  const snap = await bondsSnapshot();
  if (!snap) return null;
  return { bonds: snap.tasks, ...(snap.error ? { bondsError: "Bonds unavailable" } : {}) };
}

export async function POST(req: Request) {
  const result = await requireUid();
  if (result instanceof Response) return result;
  const { uid } = result;

  let body: { text?: unknown };
  try {
    body = await req.json();
  } catch {
    return Response.json({ error: "Invalid JSON" }, { status: 400, headers: NO_STORE });
  }

  const parsed = validateTodoText(body?.text);
  if (!parsed.ok) {
    return Response.json({ error: parsed.error }, { status: 400, headers: NO_STORE });
  }

  const { data, error } = await db.from("todos")
    .insert({ text: parsed.text, done: false, user_id: uid })
    .select("id, text, done, is_public, updated_at").single();
  if (error) return Response.json({ error: error.message }, { status: 500, headers: NO_STORE });
  return Response.json({ todo: data }, { headers: NO_STORE });
}

/** { id, done?, is_public? }. An id of "bonds:<n>" ticks the Bonds vault task instead. */
export async function PATCH(req: Request) {
  const result = await requireUid();
  if (result instanceof Response) return result;
  const { uid } = result;

  let body: { id?: unknown; done?: unknown; is_public?: unknown };
  try {
    body = await req.json();
  } catch {
    return Response.json({ error: "Invalid JSON" }, { status: 400, headers: NO_STORE });
  }

  const id = typeof body?.id === "string" ? body.id.trim() : "";
  if (!id) {
    return Response.json({ error: "id is required" }, { status: 400, headers: NO_STORE });
  }

  const bondsId = parseBondsTodoId(id);
  if (bondsId != null) {
    const g = await requireOwner();
    if (g instanceof Response) return g;
    if (typeof body.done !== "boolean") {
      return Response.json({ error: "done required" }, { status: 400, headers: NO_STORE });
    }
    try {
      await setBondsTaskDone(bondsId, body.done);
    } catch (e) {
      console.error("todos: bonds tick failed:", e instanceof Error ? e.message : e);
      return Response.json({ error: "bonds_failed" }, { status: 502, headers: NO_STORE });
    }
    return Response.json({ ok: true }, { headers: NO_STORE });
  }

  const updates: Record<string, unknown> = {};
  if (body.done !== undefined) {
    if (typeof body.done !== "boolean") {
      return Response.json({ error: "done must be a boolean" }, { status: 400, headers: NO_STORE });
    }
    updates.done = body.done;
  }
  if (body.is_public !== undefined) {
    if (typeof body.is_public !== "boolean") {
      return Response.json({ error: "is_public must be a boolean" }, { status: 400, headers: NO_STORE });
    }
    updates.is_public = body.is_public;
  }
  if (Object.keys(updates).length === 0) {
    return Response.json({ error: "No valid fields to update" }, { status: 400, headers: NO_STORE });
  }

  const { error } = await db.from("todos").update(updates).eq("id", id).eq("user_id", uid);
  if (error) return Response.json({ error: error.message }, { status: 500, headers: NO_STORE });
  return Response.json({ ok: true }, { headers: NO_STORE });
}

export async function DELETE(req: Request) {
  const result = await requireUid();
  if (result instanceof Response) return result;
  const { uid } = result;

  let body: { ids?: unknown };
  try {
    body = await req.json();
  } catch {
    return Response.json({ error: "Invalid JSON" }, { status: 400, headers: NO_STORE });
  }

  const parsed = validateTodoIds(body?.ids);
  if (!parsed.ok) {
    return Response.json({ error: parsed.error }, { status: 400, headers: NO_STORE });
  }

  const { error } = await db.from("todos").delete().in("id", parsed.ids).eq("user_id", uid);
  if (error) return Response.json({ error: error.message }, { status: 500, headers: NO_STORE });
  return Response.json({ ok: true }, { headers: NO_STORE });
}
