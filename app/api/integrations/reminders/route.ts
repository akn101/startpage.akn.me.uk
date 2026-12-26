import { NextResponse } from "next/server";
import { NO_STORE, requireAuth } from "@/lib/auth";
import { fetchReminders, createReminder, toggleReminder } from "@/lib/caldav";

export const dynamic = "force-dynamic";
export const revalidate = 0;

export async function GET(req: Request) {
  const denied = await requireAuth();
  if (denied) return denied;

  const params = new URL(req.url).searchParams;
  const includeCompleted = params.get("includeCompleted") === "true" || params.get("includeCompleted") === "1";
  const rawLimit = Number(params.get("limit") ?? 100);
  const limit = Number.isFinite(rawLimit) ? Math.min(Math.max(Math.floor(rawLimit), 1), 250) : 100;

  const { status, body } = await fetchReminders({ includeCompleted, limit });
  return NextResponse.json(body, { status, headers: NO_STORE });
}

export async function POST(req: Request) {
  const denied = await requireAuth();
  if (denied) return denied;

  let body: Record<string, unknown>;
  try {
    body = (await req.json()) as Record<string, unknown>;
  } catch {
    return NextResponse.json({ error: "Invalid JSON" }, { status: 400, headers: NO_STORE });
  }

  if (typeof body?.summary !== "string" || !body.summary.trim()) {
    return NextResponse.json({ error: "summary is required" }, { status: 400, headers: NO_STORE });
  }

  const priority =
    body.priority === undefined || body.priority === null
      ? null
      : typeof body.priority === "number" && Number.isFinite(body.priority)
        ? body.priority
        : NaN;
  if (Number.isNaN(priority)) {
    return NextResponse.json({ error: "priority must be a number" }, { status: 400, headers: NO_STORE });
  }

  const result = await createReminder({
    summary: body.summary,
    due: typeof body.due === "string" ? body.due : null,
    priority,
    notes: typeof body.notes === "string" ? body.notes : null,
    calendarUrl: typeof body.calendarUrl === "string" ? body.calendarUrl : null,
  });

  if (!result.ok) {
    return NextResponse.json({ error: result.error }, { status: result.status, headers: NO_STORE });
  }
  return NextResponse.json({ reminder: result.reminder }, { status: result.status, headers: NO_STORE });
}

export async function PATCH(req: Request) {
  const denied = await requireAuth();
  if (denied) return denied;

  let body: Record<string, unknown>;
  try {
    body = (await req.json()) as Record<string, unknown>;
  } catch {
    return NextResponse.json({ error: "Invalid JSON" }, { status: 400, headers: NO_STORE });
  }

  if (typeof body?.href !== "string" || !body.href.trim() || typeof body?.completed !== "boolean") {
    return NextResponse.json(
      { error: "href (string) and completed (boolean) are required" },
      { status: 400, headers: NO_STORE }
    );
  }

  const result = await toggleReminder({
    href: body.href,
    etag: typeof body.etag === "string" ? body.etag : null,
    completed: body.completed,
  });

  if (!result.ok) {
    return NextResponse.json({ error: result.error }, { status: result.status, headers: NO_STORE });
  }
  return NextResponse.json({ reminder: result.reminder }, { status: result.status, headers: NO_STORE });
}
