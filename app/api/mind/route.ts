import { db } from "@/lib/supabase-server";
import { requireSensitive, NO_STORE } from "@/lib/auth";
import { bondsSnapshot } from "@/lib/bonds";
import {
  MAX_MIND_TEXT_LENGTH,
  validateCreateMindPayload,
  validateDeleteMindPayload,
  validatePatchMindPayload,
} from "@/lib/mind";
import { nextRepeat, parseRepeat, parseWhen, type Repeat } from "@/lib/when";

export const dynamic = "force-dynamic";

const COLS = "id, kind, text, person, bonds_contact_id, due_at, done, created_at, repeat";
const bad = (error: string, status = 400) => Response.json({ error }, { status, headers: NO_STORE });

async function readJson(req: Request): Promise<{ ok: true; body: unknown } | { ok: false }> {
  try {
    return { ok: true, body: await req.json() };
  } catch {
    return { ok: false };
  }
}

/** Everything on your mind: your own items + live Bonds tasks/reminders. PIN-gated. */
export async function GET() {
  const g = await requireSensitive();
  if (g instanceof Response) return g;
  const [{ data, error }, bonds] = await Promise.all([
    db.from("mind_items").select(COLS).eq("user_id", g.uid).eq("done", false).order("created_at", { ascending: false }),
    bondsSnapshot(),
  ]);
  if (error) return bad(error.message, 500);
  return Response.json({ items: data ?? [], bonds }, { headers: NO_STORE });
}

/**
 * Add an item. { kind, text, person?, repeat?, bonds_contact_id? }
 * For reminders, a date phrase in the text ("journal tomorrow") sets due_at.
 */
export async function POST(req: Request) {
  const g = await requireSensitive();
  if (g instanceof Response) return g;
  const raw = await readJson(req);
  if (!raw.ok) return bad("Invalid JSON");
  const parsed = validateCreateMindPayload(raw.body);
  if (!parsed.ok) return bad(parsed.error);

  const { kind, person, bonds_contact_id } = parsed.value;
  let { text, repeat } = parsed.value;
  let due_at: string | null = null;
  if (kind === "reminder") {
    const r = parseRepeat(text);
    text = r.text;
    repeat = r.repeat ?? repeat;
    const p = parseWhen(text);
    if (p.due) {
      text = p.text;
      due_at = p.due.toISOString();
    } else if (repeat) {
      due_at = nextRepeat(null, repeat).toISOString();
    }
  } else {
    repeat = null;
  }
  if (!text || text.length > MAX_MIND_TEXT_LENGTH) return bad("text required (≤2000 chars)");
  const { data, error } = await db.from("mind_items")
    .insert({ user_id: g.uid, kind, text, person, due_at, done: false, bonds_contact_id, ...(repeat ? { repeat } : {}) })
    .select(COLS).single();
  if (error) return bad(error.message, 500);
  return Response.json({ item: data }, { headers: NO_STORE });
}

/** { id, done?, text?, person? }. Ticking off a repeating reminder moves it to its next time instead. */
export async function PATCH(req: Request) {
  const g = await requireSensitive();
  if (g instanceof Response) return g;
  const raw = await readJson(req);
  if (!raw.ok) return bad("Invalid JSON");
  const parsed = validatePatchMindPayload(raw.body);
  if (!parsed.ok) return bad(parsed.error);

  const { id, done, text, person } = parsed.value;
  const u: Record<string, unknown> = { updated_at: new Date().toISOString() };
  if (done === true) {
    const { data: cur, error: readError } = await db
      .from("mind_items")
      .select("due_at, repeat")
      .eq("id", id)
      .eq("user_id", g.uid)
      .maybeSingle();
    if (readError) return bad(readError.message, 500);
    if (!cur) return bad("Not found", 404);
    const row = cur as { due_at: string | null; repeat: Repeat | null };
    if (row.repeat === "daily" || row.repeat === "weekly") {
      u.due_at = nextRepeat(row.due_at, row.repeat).toISOString();
    } else {
      u.done = true;
    }
  } else if (done === false) {
    u.done = false;
  }
  if (text !== undefined) u.text = text;
  if (person !== undefined) u.person = person;

  const { data: updated, error } = await db
    .from("mind_items")
    .update(u)
    .eq("id", id)
    .eq("user_id", g.uid)
    .select("id")
    .maybeSingle();
  if (error) return bad(error.message, 500);
  if (!updated) return bad("Not found", 404);
  return Response.json({ ok: true, ...(u.due_at ? { due_at: u.due_at } : {}) }, { headers: NO_STORE });
}

export async function DELETE(req: Request) {
  const g = await requireSensitive();
  if (g instanceof Response) return g;
  const raw = await readJson(req);
  if (!raw.ok) return bad("Invalid JSON");
  const parsed = validateDeleteMindPayload(raw.body);
  if (!parsed.ok) return bad(parsed.error);

  const { data: deleted, error } = await db
    .from("mind_items")
    .delete()
    .eq("id", parsed.value.id)
    .eq("user_id", g.uid)
    .select("id")
    .maybeSingle();
  if (error) return bad(error.message, 500);
  if (!deleted) return bad("Not found", 404);
  return Response.json({ ok: true }, { headers: NO_STORE });
}
