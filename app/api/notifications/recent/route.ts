import { NextRequest, NextResponse } from "next/server";
import { db } from "@/lib/supabase-server";
import { NO_STORE, requireAuth } from "@/lib/auth";
import { parseSinceParam } from "@/lib/notifications";

export const dynamic = "force-dynamic";
export const revalidate = 0;

export async function GET(req: NextRequest) {
  const deny = await requireAuth();
  if (deny) return deny;

  const sinceResult = parseSinceParam(req.nextUrl.searchParams.get("since"));
  if (!sinceResult.ok) {
    return NextResponse.json({ error: sinceResult.error }, { status: 400, headers: NO_STORE });
  }

  let query = db
    .from("notifications")
    .select("id, title, body, source, created_at")
    .order("created_at", { ascending: true })
    .limit(20);

  if (sinceResult.sinceMs !== null) {
    query = query.gt("created_at", new Date(sinceResult.sinceMs).toISOString());
  }

  const { data, error } = await query;
  if (error) {
    return NextResponse.json({ error: error.message }, { status: 500, headers: NO_STORE });
  }

  return NextResponse.json({ notifications: data ?? [] }, { headers: NO_STORE });
}
