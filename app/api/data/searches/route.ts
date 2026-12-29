import { db } from "@/lib/supabase-server";
import { getUid, NO_STORE, requireUid } from "@/lib/auth";
import { MAX_SEARCH_HISTORY, parseSearchHistory, validateSearchQuery } from "@/lib/searches";

export const dynamic = "force-dynamic";

export async function GET() {
  const uid = await getUid();
  if (!uid) {
    return Response.json({ searches: [] }, { headers: NO_STORE });
  }
  const { data, error } = await db
    .from("searches")
    .select("query, created_at")
    .eq("user_id", uid)
    .order("created_at", { ascending: false })
    .limit(MAX_SEARCH_HISTORY);
  if (error) {
    return Response.json({ error: error.message }, { status: 500, headers: NO_STORE });
  }
  return Response.json({ searches: parseSearchHistory(data) }, { headers: NO_STORE });
}

export async function POST(req: Request) {
  const result = await requireUid();
  if (result instanceof Response) return result;
  const { uid } = result;

  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return Response.json({ error: "Invalid JSON" }, { status: 400, headers: NO_STORE });
  }

  if (!body || typeof body !== "object" || Array.isArray(body)) {
    return Response.json({ error: "Request body must be an object" }, { status: 400, headers: NO_STORE });
  }

  const validated = validateSearchQuery((body as Record<string, unknown>).query);
  if (!validated.ok) {
    return Response.json({ error: validated.error }, { status: 400, headers: NO_STORE });
  }

  const { error } = await db.from("searches").insert({ query: validated.query, user_id: uid });
  if (error) {
    return Response.json({ error: error.message }, { status: 500, headers: NO_STORE });
  }
  return Response.json({ ok: true, query: validated.query }, { headers: NO_STORE });
}
