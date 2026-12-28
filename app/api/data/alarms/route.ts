import { db } from "@/lib/supabase-server";
import { NO_STORE, requireUid } from "@/lib/auth";
import {
  parseAlarmEntries,
  parseAlarmEntry,
  validateCreateAlarmPayload,
  validateDeleteAlarmPayload,
  validateUpdateAlarmPayload,
} from "@/lib/alarms";

export const dynamic = "force-dynamic";

const bad = (error: string, status: number) =>
  Response.json({ error }, { status, headers: NO_STORE });

async function readJsonBody(req: Request): Promise<{ ok: true; body: unknown } | { ok: false }> {
  try {
    return { ok: true, body: await req.json() };
  } catch {
    return { ok: false };
  }
}

export async function GET() {
  const result = await requireUid();
  if (result instanceof Response) return result;
  const { uid } = result;
  const { data, error } = await db
    .from("alarms")
    .select("id, time, label, enabled")
    .eq("user_id", uid)
    .order("time", { ascending: true });
  if (error) return bad(error.message, 500);
  return Response.json({ alarms: parseAlarmEntries(data) }, { headers: NO_STORE });
}

export async function POST(req: Request) {
  const result = await requireUid();
  if (result instanceof Response) return result;
  const { uid } = result;

  const json = await readJsonBody(req);
  if (!json.ok) return bad("Invalid JSON", 400);
  const parsed = validateCreateAlarmPayload(json.body);
  if (!parsed.ok) return bad(parsed.error, 400);

  const { data, error } = await db
    .from("alarms")
    .insert({ time: parsed.payload.time, label: parsed.payload.label, user_id: uid })
    .select("id, time, label, enabled")
    .single();
  if (error) return bad(error.message, 500);
  const alarm = parseAlarmEntry(data);
  if (!alarm) return bad("Invalid alarm record returned", 500);
  return Response.json({ alarm }, { headers: NO_STORE });
}

export async function PUT(req: Request) {
  const result = await requireUid();
  if (result instanceof Response) return result;
  const { uid } = result;

  const json = await readJsonBody(req);
  if (!json.ok) return bad("Invalid JSON", 400);
  const parsed = validateUpdateAlarmPayload(json.body);
  if (!parsed.ok) return bad(parsed.error, 400);

  const { data, error } = await db
    .from("alarms")
    .update({ enabled: parsed.payload.enabled })
    .eq("id", parsed.payload.id)
    .eq("user_id", uid)
    .select("id, time, label, enabled")
    .maybeSingle();
  if (error) return bad(error.message, 500);
  if (!data) return bad("Alarm not found", 404);
  return Response.json({ ok: true, alarm: parseAlarmEntry(data) ?? data }, { headers: NO_STORE });
}

export async function DELETE(req: Request) {
  const result = await requireUid();
  if (result instanceof Response) return result;
  const { uid } = result;

  const json = await readJsonBody(req);
  if (!json.ok) return bad("Invalid JSON", 400);
  const parsed = validateDeleteAlarmPayload(json.body);
  if (!parsed.ok) return bad(parsed.error, 400);

  const { data, error } = await db
    .from("alarms")
    .delete()
    .eq("id", parsed.payload.id)
    .eq("user_id", uid)
    .select("id")
    .maybeSingle();
  if (error) return bad(error.message, 500);
  if (!data) return bad("Alarm not found", 404);
  return Response.json({ ok: true }, { headers: NO_STORE });
}
